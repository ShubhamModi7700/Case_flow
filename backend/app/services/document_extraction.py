from __future__ import annotations

import re
import zipfile
from dataclasses import dataclass, field
from email import policy
from email.parser import BytesParser
from io import BytesIO
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import extract_msg
from docx import Document as WordDocument
from openpyxl import load_workbook
from pypdf import PdfReader, PdfWriter
from pypdf.generic import IndirectObject

from app.services import pdf_vision
from app.services.pdf_vision import extract_scanned_pdf_with_openai
from app.services.image_vision import extract_image_with_openai


@dataclass
class ExtractedSection:
    text: str
    page_number: int | None = None
    sheet_name: str | None = None
    email_section: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


@dataclass
class ExtractedAttachment:
    """Raw email attachment that can be recursively extracted/indexed.

    Attachments remain part of the immutable parent email document in storage.
    The indexing pipeline extracts supported attachment contents into dedicated
    document chunks and preserves the parent/attachment provenance in metadata.
    """

    file_name: str
    content: bytes
    content_type: str | None = None
    # Part referenced from the HTML body via "cid:", with or without file name
    # (e.g. an Outlook signature logo "image001.png"). Indexing sends such an
    # image to OCR only if it is large (audit 2.7).
    embedded_image: bool = False


@dataclass
class ExtractedDocument:
    source_type: str
    sections: list[ExtractedSection]
    metadata: dict[str, Any] = field(default_factory=dict)
    attachments: list[ExtractedAttachment] = field(default_factory=list)


# A page whose text layer has fewer letters/digits than this needs OCR if it
# draws an image (audit 1.1). Same value as the former whole-document rule;
# counting letters/digits keeps stamps, page counters and fax headers of a
# scan below it.
MIN_TEXT_LAYER_CHARACTERS = 50
# Inline image operator ("BI /W ... ID <data> EI") in a page content stream.
_INLINE_IMAGE = re.compile(rb"(?:^|[\s\]>)}])BI\s*/")
_VISION_METADATA = {"vision_extraction": True, "extraction_provider": "openai"}


def _text_layer_characters(text: str) -> int:
    return sum(1 for character in text if character.isalnum())


def _xobjects_contain_image(resources: Any, seen: set[Any]) -> bool:
    """Search /XObject resources for an image, also inside Form XObjects."""
    if resources is None:
        return False
    xobjects = resources.get_object().get("/XObject")
    if xobjects is None:
        return False
    for reference in xobjects.get_object().values():
        xobject = reference.get_object()
        subtype = xobject.get("/Subtype")
        if subtype == "/Image":
            return True
        if subtype != "/Form":
            continue
        key = (
            (reference.idnum, reference.generation)
            if isinstance(reference, IndirectObject)
            else id(xobject)
        )
        if key in seen:
            continue
        seen.add(key)
        if _xobjects_contain_image(xobject.get("/Resources"), seen):
            return True
    return False


def _page_has_image(page: Any) -> bool:
    """True if the page draws an image; no image is decoded.

    A page that cannot be inspected counts as having one: one unnecessary
    OCR call is better than a scanned page lost without a warning.
    """
    try:
        if _xobjects_contain_image(page.get("/Resources"), set()):
            return True
        contents = page.get_contents()
        return bool(contents is not None and _INLINE_IMAGE.search(contents.get_data()))
    except Exception:
        return True


def _pages_label(page_numbers: list[int]) -> str:
    """German page label with compressed ranges: "Seite 2", "Seiten 2–4, 7"."""
    numbers = sorted(set(page_numbers))
    ranges: list[tuple[int, int]] = []
    for number in numbers:
        if ranges and number == ranges[-1][1] + 1:
            ranges[-1] = (ranges[-1][0], number)
        else:
            ranges.append((number, number))
    text = ", ".join(str(a) if a == b else f"{a}–{b}" for a, b in ranges)
    return f"Seite {text}" if len(numbers) == 1 else f"Seiten {text}"


def _megabytes(size: int) -> str:
    return f"{size / 1048576:.1f}".replace(".", ",").removesuffix(",0")


def _pdf_with_pages(reader: PdfReader, page_numbers: list[int]) -> bytes:
    writer = PdfWriter()
    for page_number in page_numbers:
        writer.add_page(reader.pages[page_number - 1])
    buffer = BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def _batches_within_limit(
    reader: PdfReader, page_numbers: list[int], warnings: list[str]
):
    """Yield (page numbers, PDF bytes) below the vision size limit.

    A batch above the limit is split in half; a single page above it gets a
    warning instead of a call (audit 1.9).
    """
    label = _pages_label(page_numbers)
    try:
        content = _pdf_with_pages(reader, page_numbers)
    except Exception as exc:
        warnings.append(
            f"OCR der {label} fehlgeschlagen (Seiten konnten nicht für die OCR "
            f"zusammengestellt werden: {exc}); ihr Inhalt fehlt im Text."
        )
        return
    limit = pdf_vision.MAX_VISION_PDF_BYTES
    if len(content) <= limit:
        yield page_numbers, content
        return
    if len(page_numbers) == 1:
        warnings.append(
            f"{label} ist mit {_megabytes(len(content))} MB größer als das OCR-Limit "
            f"von {_megabytes(limit)} MB und wurde nicht per OCR gelesen; "
            "ihr Inhalt fehlt im Text."
        )
        return
    middle = len(page_numbers) // 2
    yield from _batches_within_limit(reader, page_numbers[:middle], warnings)
    yield from _batches_within_limit(reader, page_numbers[middle:], warnings)


def _vision_batches(reader: PdfReader, page_numbers: list[int], warnings: list[str]):
    """Yield the OCR pages in page order, limited by page count and size."""
    size = pdf_vision.MAX_VISION_PAGES_PER_CALL
    for start in range(0, len(page_numbers), size):
        yield from _batches_within_limit(
            reader, page_numbers[start:start + size], warnings
        )


def extract_pdf(
    content: bytes,
    *,
    file_name: str = "document.pdf",
) -> ExtractedDocument:
    """Extract the text layer; OCR only the pages that need it (audit 1.1).

    A page needs OCR when its text layer is (nearly) empty and it draws an
    image; an empty page without image is blank. If the whole PDF has no
    usable text and no such page, every page goes to OCR as before. OCR runs
    in sequential batches; every answer is checked against the pages sent
    (audit 1.2, 1.3). A lost page becomes a German warning (Partial); the
    document fails only if it has no text page and nothing could be read.
    """
    reader = PdfReader(BytesIO(content))
    page_texts = [(page.extract_text() or "").strip() for page in reader.pages]
    page_count = len(page_texts)

    text_pages = {
        page_number
        for page_number, text in enumerate(page_texts, start=1)
        if _text_layer_characters(text) >= MIN_TEXT_LAYER_CHARACTERS
    }
    ocr_pages = [
        page_number
        for page_number in range(1, page_count + 1)
        if page_number not in text_pages
        and _page_has_image(reader.pages[page_number - 1])
    ]
    if not ocr_pages and sum(len(text) for text in page_texts) < MIN_TEXT_LAYER_CHARACTERS:
        # No usable text at all: OCR every page, as before.
        ocr_pages = list(range(1, page_count + 1))

    if not ocr_pages and page_count:
        return ExtractedDocument(
            "pdf",
            [
                ExtractedSection(
                    text=text,
                    page_number=page_number,
                    metadata={"vision_extraction": False},
                )
                for page_number, text in enumerate(page_texts, start=1)
                if text
            ],
            {
                "page_count": page_count,
                "vision_extraction": False,
            },
        )

    warnings: list[str] = []
    ocr_texts: dict[int, list[str]] = {}
    returned_pages: set[int] = set()
    unmapped_sections: list[ExtractedSection] = []
    first_error: Exception | None = None
    call_count = 0
    answered_calls = 0

    # Sequential on purpose (audit 5.3 is a separate measure).
    for batch, batch_content in _vision_batches(reader, ocr_pages, warnings):
        call_count += 1
        batch_label = _pages_label(batch)
        try:
            result = extract_scanned_pdf_with_openai(
                batch_content,
                file_name=file_name,
                page_count=len(batch),
            )
        except Exception as exc:
            first_error = first_error or exc
            warnings.append(
                f"OCR der {batch_label} fehlgeschlagen ({exc}); ihr Inhalt fehlt im Text."
            )
            continue
        answered_calls += 1

        unknown_numbers: list[int] = []
        for page in result.pages:
            text = page.text.strip()
            if 1 <= page.page_number <= len(batch):
                original_page = batch[page.page_number - 1]
                returned_pages.add(original_page)
                # Duplicate page numbers: keep every distinct text (audit 1.3).
                if text and text not in ocr_texts.get(original_page, []):
                    ocr_texts.setdefault(original_page, []).append(text)
                continue
            if page.page_number not in unknown_numbers:
                unknown_numbers.append(page.page_number)
            if text:
                unmapped_sections.append(
                    ExtractedSection(
                        text=text,
                        metadata={
                            **_VISION_METADATA,
                            "vision_unmapped_page_number": page.page_number,
                        },
                    )
                )
        if unknown_numbers:
            numbers = ", ".join(str(number) for number in unknown_numbers)
            described = (
                f"die unbekannte Seitennummer {numbers}"
                if len(unknown_numbers) == 1
                else f"die unbekannten Seitennummern {numbers}"
            )
            warnings.append(
                f"Die OCR-Antwort für die {batch_label} enthielt {described}; "
                "der Text wurde ohne Seitenzuordnung übernommen."
            )
        missing = [page_number for page_number in batch if page_number not in returned_pages]
        if missing:
            verb = "fehlt" if len(missing) == 1 else "fehlen"
            warnings.append(
                f"{_pages_label(missing)} {verb} in der OCR-Antwort; ihr Inhalt fehlt im Text."
            )

    if not text_pages:
        # Same outcome as before for a PDF without usable text: it fails.
        if answered_calls == 0:
            if first_error is not None:
                raise first_error
            # Every page above the size limit (or none could be written).
            raise ValueError(" ".join(warnings) or "Kein lesbarer Text erkannt.")
        ocr_character_count = sum(
            len(text) for texts in ocr_texts.values() for text in texts
        ) + sum(len(section.text) for section in unmapped_sections)
        if ocr_character_count < MIN_TEXT_LAYER_CHARACTERS:
            raise ValueError("Kein lesbarer Text erkannt.")

    sections: list[ExtractedSection] = []
    for page_number, text in enumerate(page_texts, start=1):
        if page_number in ocr_texts:
            sections.append(
                ExtractedSection(
                    text="\n\n".join(ocr_texts[page_number]),
                    page_number=page_number,
                    metadata=dict(_VISION_METADATA),
                )
            )
        elif text:
            # Text page, blank page with a short text layer, or an OCR page
            # that could not be read: the text layer is kept.
            sections.append(
                ExtractedSection(
                    text=text,
                    page_number=page_number,
                    metadata={"vision_extraction": False},
                )
            )
    sections.extend(unmapped_sections)

    vision_used = bool(ocr_texts or unmapped_sections)
    metadata: dict[str, Any] = {
        "page_count": page_count,
        "vision_extraction": vision_used,
        "vision_page_count": len(ocr_texts),
        "vision_call_count": call_count,
    }
    if vision_used:
        metadata["extraction_provider"] = "openai"
    if warnings:
        metadata["extraction_warnings"] = warnings
    return ExtractedDocument(
        "pdf" if text_pages else "pdf_vision",
        sections,
        metadata,
    )


def extract_docx(content: bytes) -> ExtractedDocument:
    document = WordDocument(BytesIO(content))
    sections: list[ExtractedSection] = []
    paragraphs = [p.text.strip() for p in document.paragraphs if p.text.strip()]
    if paragraphs:
        sections.append(ExtractedSection("\n\n".join(paragraphs)))
    for index, table in enumerate(document.tables):
        rows = [" | ".join(cell.text.strip() for cell in row.cells) for row in table.rows]
        table_text = "\n".join(row for row in rows if row.strip()).strip()
        if table_text:
            sections.append(
                ExtractedSection(table_text, metadata={"table_index": index})
            )
    if not sections:
        raise ValueError("Das DOCX-Dokument enthält keinen extrahierbaren Text.")
    return ExtractedDocument("docx", sections)


def extract_xlsx(content: bytes) -> ExtractedDocument:
    workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
    sections: list[ExtractedSection] = []
    for worksheet in workbook.worksheets:
        rows = []
        for row in worksheet.iter_rows(values_only=True):
            values = ["" if value is None else str(value) for value in row]
            if any(value.strip() for value in values):
                rows.append(" | ".join(values))
        if rows:
            sections.append(
                ExtractedSection("\n".join(rows), sheet_name=worksheet.title)
            )
    if not sections:
        raise ValueError("Die XLSX-Datei enthält keine verwertbaren Zellwerte.")
    return ExtractedDocument("xlsx", sections, {"sheet_count": len(workbook.sheetnames)})


_NUL = "\x00"
_REPLACEMENT_CHARACTER = "�"
# UTF-32 LE must be checked before UTF-16 LE: both start with FF FE.
_BYTE_ORDER_MARKS = (
    (b"\xff\xfe\x00\x00", "utf-32-le"),
    (b"\x00\x00\xfe\xff", "utf-32-be"),
    (b"\xef\xbb\xbf", "utf-8"),
    (b"\xff\xfe", "utf-16-le"),
    (b"\xfe\xff", "utf-16-be"),
)
_UTF16_SAMPLE_BYTES = 4096


def _guess_utf16_without_bom(content: bytes) -> str | None:
    """Recognise UTF-16 without BOM by NUL bytes at every other position.

    Latin-script UTF-16 has a NUL high byte for most characters; real
    single-byte or UTF-8 text practically never contains NUL bytes.
    """
    sample = content[:_UTF16_SAMPLE_BYTES]
    if len(sample) < 4:
        return None
    even, odd = sample[0::2], sample[1::2]
    even_nul_ratio = even.count(0) / len(even)
    odd_nul_ratio = odd.count(0) / len(odd)
    if odd_nul_ratio >= 0.3 and even_nul_ratio < 0.05:
        return "utf-16-le"
    if even_nul_ratio >= 0.3 and odd_nul_ratio < 0.05:
        return "utf-16-be"
    return None


def _decode_with_encoding_detection(content: bytes) -> tuple[str, int]:
    """Return the decoded text and the number of replacement characters produced."""
    for byte_order_mark, encoding in _BYTE_ORDER_MARKS:
        if content.startswith(byte_order_mark):
            body = content[len(byte_order_mark):]
            try:
                return body.decode(encoding), 0
            except UnicodeDecodeError:
                text = body.decode(encoding, errors="replace")
                return text, text.count(_REPLACEMENT_CHARACTER)

    utf16_encoding = _guess_utf16_without_bom(content)
    if utf16_encoding:
        try:
            return content.decode(utf16_encoding), 0
        except UnicodeDecodeError:
            pass

    for encoding in ("utf-8", "cp1252", "latin-1"):
        try:
            return content.decode(encoding), 0
        except UnicodeDecodeError:
            continue
    text = content.decode("utf-8", errors="replace")
    return text, text.count(_REPLACEMENT_CHARACTER)


def _decode_text_attachment(content: bytes) -> tuple[str, list[str]]:
    """Decode a text file; return the text and German warnings for lossy decoding.

    NUL characters are always removed because PostgreSQL rejects them
    (audit findings 1.6 / 3.6).
    """
    text, replaced_count = _decode_with_encoding_detection(content)
    warnings: list[str] = []
    nul_count = text.count(_NUL)
    if nul_count:
        text = text.replace(_NUL, "")
        warnings.append(
            f"{nul_count} NUL-Zeichen wurden entfernt; der Text ist möglicherweise "
            "falsch dekodiert oder unvollständig."
        )
    if replaced_count:
        warnings.append(
            f"Zeichenkodierung nicht eindeutig erkannt; {replaced_count} Zeichen wurden "
            f"durch Ersatzzeichen ({_REPLACEMENT_CHARACTER}) ersetzt."
        )
    return text.strip(), warnings


def extract_text(content: bytes, *, source_type: str = "text") -> ExtractedDocument:
    text, warnings = _decode_text_attachment(content)
    if not text:
        raise ValueError("Die Textdatei enthält keinen extrahierbaren Inhalt.")
    metadata = {"extraction_warnings": warnings} if warnings else {}
    return ExtractedDocument(source_type, [ExtractedSection(text)], metadata)


# Formats extract_document can process; ".jpeg" is an alias of ".jpg".
SUPPORTED_DOCUMENT_FORMATS = frozenset(
    {".pdf", ".docx", ".xlsx", ".eml", ".msg", ".txt", ".csv", ".ics", ".png", ".jpg", ".jpeg", ".webp"}
)
# A file name with one of these extensions is routed by its extension alone.
_KNOWN_EXTENSIONS = SUPPORTED_DOCUMENT_FORMATS | {".p7s", ".doc", ".xls"}
_TEXT_CONTENT_TYPES = {"text/plain": ".txt", "text/csv": ".csv", "text/calendar": ".ics"}
_SIGNATURE_CONTENT_TYPES = {"application/pkcs7-signature", "application/x-pkcs7-signature"}
_FORWARDED_MESSAGE_TYPE = "message/rfc822"
_OLE_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
# Every Outlook MSG has this stream in its root storage (names are UTF-16LE).
_MSG_STREAM_MARKER = "__properties_version1.0".encode("utf-16-le")
_TEXT_SAMPLE_BYTES = 8192
_MAX_CONTROL_BYTE_RATIO = 0.05
_TEXT_CONTROL_BYTES = frozenset({9, 10, 12, 13})


def _sniff_zip_office_format(content: bytes) -> str | None:
    """DOCX and XLSX are ZIP archives; tell them apart from any other ZIP."""
    try:
        with zipfile.ZipFile(BytesIO(content)) as archive:
            names = set(archive.namelist())
    except Exception:
        return None
    if "word/document.xml" in names:
        return ".docx"
    if "xl/workbook.xml" in names:
        return ".xlsx"
    return None


def _sniff_magic(content: bytes) -> str | None:
    """Identify a supported binary format by its leading bytes."""
    if b"%PDF-" in content[:1024]:
        return ".pdf"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if content.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return ".webp"
    if content.startswith(b"PK\x03\x04"):
        return _sniff_zip_office_format(content)
    if content.startswith(_OLE_MAGIC) and _MSG_STREAM_MARKER in content:
        return ".msg"
    return None


def _looks_like_text(content: bytes) -> bool:
    """True for BOM/UTF-16 text or bytes without NUL and with few control bytes."""
    if not content:
        return False
    if any(content.startswith(byte_order_mark) for byte_order_mark, _ in _BYTE_ORDER_MARKS):
        return True
    if _guess_utf16_without_bom(content):
        return True
    sample = content[:_TEXT_SAMPLE_BYTES]
    if 0 in sample:
        return False
    control_bytes = sum(
        1 for byte in sample if (byte < 32 and byte not in _TEXT_CONTROL_BYTES) or byte == 127
    )
    return control_bytes / len(sample) <= _MAX_CONTROL_BYTE_RATIO


def detect_document_format(
    *, file_name: str, content: bytes, content_type: str | None = None
) -> str | None:
    """Return the canonical extension of a document, or None if unknown (audit 2.4).

    A known file extension decides alone, so named files behave as before.
    Otherwise the magic bytes decide when they identify a format, also over a
    wrong or generic Content-Type (application/octet-stream). A declared
    binary type that the bytes do not confirm is rejected. Declared text
    types (text/plain, text/csv, text/calendar) are accepted only if the
    bytes look like text, so unknown binary data is never indexed as text.
    """
    extension = Path(file_name or "").suffix.lower()
    if extension in _KNOWN_EXTENSIONS:
        return extension
    sniffed = _sniff_magic(content)
    if sniffed:
        return sniffed
    declared = (content_type or "").split(";", 1)[0].strip().lower()
    text_format = _TEXT_CONTENT_TYPES.get(declared)
    if text_format and _looks_like_text(content):
        return text_format
    if declared == _FORWARDED_MESSAGE_TYPE:
        # Forwarded message serialised by extract_eml (audit 2.2).
        return ".eml"
    if declared in _SIGNATURE_CONTENT_TYPES:
        return ".p7s"
    return None


class _EmailHTMLText(HTMLParser):
    """Convert HTML-only mail bodies into searchable plain text without scripts."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.suppressed = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style", "head"}:
            self.suppressed += 1
        elif not self.suppressed and tag in {"p", "div", "br", "li", "tr", "h1", "h2", "h3"}:
            self.parts.append("\n")
        elif not self.suppressed and tag in {"td", "th"}:
            # Keep adjacent table cells apart ("<td>A</td><td>B</td>" -> "A B").
            self.parts.append(" ")

    def handle_endtag(self, tag):
        if tag in {"script", "style", "head"}:
            self.suppressed = max(0, self.suppressed - 1)
        elif not self.suppressed and tag in {"p", "div", "li", "tr"}:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.suppressed:
            self.parts.append(data)


def _html_to_text(value: str) -> str:
    parser = _EmailHTMLText()
    parser.feed(value)
    return "\n".join(line.strip() for line in "".join(parser.parts).splitlines() if line.strip())


_HTML_SUPPLEMENT_HEADING = "Zusätzlich nur in der HTML-Fassung:"
_ZERO_WIDTH_CHARACTERS = re.compile("[​‌‍﻿]")
_QUOTE_MARKERS = re.compile(r"^[\s>]+", re.MULTILINE)


def _normalise_for_comparison(value: str) -> str:
    """Casefold and collapse every whitespace run (incl. line breaks) to one space."""
    return " ".join(_ZERO_WIDTH_CHARACTERS.sub("", value).casefold().split())


def _html_lines_missing_from_plain(plain_parts: list[str], html_parts: list[str]) -> list[str]:
    """Return HTML lines whose content does not occur in the plain-text body (audit 2.1).

    Each HTML line is searched in the whole plain body joined into one
    whitespace-normalised string, not compared with single plain lines, so
    different line wrapping in the two versions does not produce false
    "missing" lines. The match is padded with spaces so that a short line
    (e.g. "Ja") is not found inside a longer word (e.g. "Januar").
    """
    plain_text = _QUOTE_MARKERS.sub("", "\n".join(plain_parts))
    plain_blob = f" {_normalise_for_comparison(plain_text)} "
    missing: list[str] = []
    seen: set[str] = set()
    for html_text in html_parts:
        for line in html_text.splitlines():
            normalised = _normalise_for_comparison(line)
            if not any(character.isalnum() for character in normalised):
                continue
            if normalised in seen or f" {normalised} " in plain_blob:
                continue
            seen.add(normalised)
            missing.append(line.strip())
    return missing


def _decode_email_body_fallback(part: Any) -> tuple[str | None, str]:
    """Decode a body part whose charset is unknown or broken (audit 2.6).

    Returns the text decoded as UTF-8 with replacement characters, or None
    if the payload cannot be read, plus a German warning in both cases.
    """
    try:
        payload = part.get_payload(decode=True)
    except Exception:
        payload = None
    if not isinstance(payload, (bytes, bytearray)):
        return None, "Ein Textteil der E-Mail konnte nicht gelesen werden und fehlt im Text."
    text = bytes(payload).decode("utf-8", errors="replace")
    charset = part.get_param("charset") or "unbekannt"
    warning = (
        f'Textteil der E-Mail mit unbekanntem oder fehlerhaftem Zeichensatz "{charset}" '
        "wurde ersatzweise als UTF-8 gelesen; Sonderzeichen können fehlerhaft sein."
    )
    replaced_count = text.count(_REPLACEMENT_CHARACTER)
    if replaced_count:
        warning += (
            f" {replaced_count} Zeichen wurden durch Ersatzzeichen "
            f"({_REPLACEMENT_CHARACTER}) ersetzt."
        )
    return text, warning


_CID_REFERENCE = re.compile(r"cid:([^\"'\s>)]+)", re.IGNORECASE)


def _is_body_part(part: Any) -> bool:
    """A leaf text/plain or text/html part without file name that is not an attachment."""
    return (
        not part.is_multipart()
        and not part.get_filename()
        and part.get_content_disposition() != "attachment"
        and part.get_content_type() in {"text/plain", "text/html"}
    )


def _content_id(part: Any) -> str | None:
    value = str(part.get("Content-ID", "") or "").strip().strip("<>").strip()
    return value.casefold() or None


def _referenced_content_ids(raw_html_parts: list[str]) -> set[str]:
    return {
        unquote(match).strip("<>").casefold()
        for html in raw_html_parts
        for match in _CID_REFERENCE.findall(html)
    }


def _generated_attachment_name(
    part: Any, index: int, payload: bytes, referenced_content_ids: set[str]
) -> tuple[str, bool]:
    """Readable name for a part without file name (audit 2.3).

    Returns the name and whether the part is an image embedded in the HTML
    body via "cid:" (typically a signature logo).
    """
    content_type = part.get_content_type()
    extension = detect_document_format(
        file_name="", content=payload, content_type=content_type
    ) or ""
    if content_type == "text/calendar":
        return f"Kalendereinladung_{index}{extension}", False
    content_id = _content_id(part)
    if part.get_content_maintype() == "image" and content_id in referenced_content_ids:
        return f"Eingebettetes_Bild_{index}{extension}", True
    return f"Anhang_ohne_Namen_{index}{extension}", False


def _is_forwarded_message(part: Any) -> bool:
    return part.get_content_type() == _FORWARDED_MESSAGE_TYPE


def _walk_outer_message(part: Any):
    """Like Message.walk(), but a forwarded message is one leaf (audit 2.2).

    walk() descends into message/rfc822 parts, which merged the body of a
    forwarded message into the outer mail and attributed its attachments to
    the outer mail. The forwarded message is handed over as an attachment
    instead and extracted recursively by extract_eml.
    """
    yield part
    if part.is_multipart() and not _is_forwarded_message(part):
        for subpart in part.get_payload():
            yield from _walk_outer_message(subpart)


_FILE_NAME_FORBIDDEN = re.compile(r'[\x00-\x1f\x7f\\/:*?"<>|]')
_MAX_FORWARDED_NAME_LENGTH = 80


def _forwarded_message_name(inner: Any, index: int) -> str:
    """Readable file name for a forwarded message without file name (audit 2.2)."""
    subject = str(inner.get("Subject", "") or "")
    stem = " ".join(_FILE_NAME_FORBIDDEN.sub(" ", subject).split()).strip(" .")
    stem = stem[:_MAX_FORWARDED_NAME_LENGTH].rstrip(" .")
    return f"{stem or f'Weitergeleitete_Nachricht_{index}'}.eml"


def _forwarded_message_bytes(part: Any) -> tuple[Any, bytes] | None:
    """Return the inner message and its serialised bytes, or None if unreadable."""
    try:
        inner = part.get_payload(0)
        return inner, inner.as_bytes()
    except Exception:
        return None


def extract_eml(content: bytes) -> ExtractedDocument:
    message = BytesParser(policy=policy.default).parsebytes(content)
    body_parts: list[str] = []
    html_parts: list[str] = []
    raw_html_parts: list[str] = []
    extraction_warnings: list[str] = []
    for part in _walk_outer_message(message):
        if not _is_body_part(part):
            continue
        content_type = part.get_content_type()
        try:
            value = part.get_content()
        except (UnicodeError, ValueError, TypeError, LookupError):
            value, warning = _decode_email_body_fallback(part)
            if value is None or value.strip():
                extraction_warnings.append(warning)
        if not isinstance(value, str) or not value.strip():
            continue
        if content_type == "text/plain":
            body_parts.append(value.strip())
        else:
            raw_html_parts.append(value)
            converted = _html_to_text(value)
            if converted:
                html_parts.append(converted)
    html_supplement: list[str] = []
    if not body_parts:
        body_parts = html_parts
    else:
        html_supplement = _html_lines_missing_from_plain(body_parts, html_parts)

    sender = str(message.get("From", "") or "").strip() or None
    recipient = str(message.get("To", "") or "").strip() or None
    subject = str(message.get("Subject", "") or "").strip() or None
    document_date = str(message.get("Date", "") or "").strip() or None

    header = "\n".join(
        [
            f"Von: {sender or ''}",
            f"An: {recipient or ''}",
            f"Betreff: {subject or ''}",
            f"Datum: {document_date or ''}",
        ]
    )

    attachments: list[ExtractedAttachment] = []
    attachment_names: list[str] = []
    embedded_image_names: list[str] = []
    attachment_errors: list[str] = []
    # Every leaf part that is not body text is an attachment, also without
    # file name or "Content-Disposition: attachment" (audit 2.3). A forwarded
    # message is an attachment that is itself an email (audit 2.2).
    attachment_parts = [
        part for part in _walk_outer_message(message)
        if (not part.is_multipart() or _is_forwarded_message(part))
        and not _is_body_part(part)
    ]
    referenced_content_ids = _referenced_content_ids(raw_html_parts)
    for index, part in enumerate(attachment_parts, start=1):
        original_name = part.get_filename()
        if _is_forwarded_message(part):
            forwarded = _forwarded_message_bytes(part)
            if forwarded is None:
                label = (
                    Path(original_name).name if original_name
                    else f"Weitergeleitete_Nachricht_{index}.eml"
                )
                attachment_errors.append(
                    f"Anhang {label}: Weitergeleitete Nachricht konnte nicht gelesen werden."
                )
                continue
            inner, payload = forwarded
            file_name = (
                Path(original_name).name if original_name
                else _forwarded_message_name(inner, index)
            )
            attachment_names.append(file_name)
            attachments.append(
                ExtractedAttachment(
                    file_name=file_name,
                    content=payload,
                    content_type=_FORWARDED_MESSAGE_TYPE,
                )
            )
            continue
        try:
            payload = part.get_payload(decode=True)
        except Exception:
            payload = None
        if not isinstance(payload, (bytes, bytearray)):
            label = Path(original_name).name if original_name else f"Anhang_ohne_Namen_{index}"
            attachment_errors.append(f"Anhang {label}: MIME-Nutzdaten konnten nicht gelesen werden.")
            continue
        payload = bytes(payload)
        unnamed_embedded_image = False
        if original_name:
            file_name = Path(original_name).name
        else:
            file_name, unnamed_embedded_image = _generated_attachment_name(
                part, index, payload, referenced_content_ids
            )
        if unnamed_embedded_image:
            embedded_image_names.append(file_name)
        else:
            attachment_names.append(file_name)
        attachments.append(
            ExtractedAttachment(
                file_name=file_name,
                content=payload,
                content_type=part.get_content_type(),
                # Named parts too: Outlook names its inline images (audit 2.7).
                embedded_image=_content_id(part) in referenced_content_ids,
            )
        )

    text = f"{header}\n\n" + "\n\n".join(body_parts)
    if html_supplement:
        text += f"\n\n{_HTML_SUPPLEMENT_HEADING}\n" + "\n".join(html_supplement)
    if attachment_names:
        text += "\n\nAnhänge: " + ", ".join(attachment_names)

    metadata: dict[str, Any] = {
        "attachments": attachment_names,
        "attachment_count": len(attachment_names),
        "attachment_detected_count": len(attachment_parts) - len(embedded_image_names),
        "attachment_errors": attachment_errors,
        "sender": sender,
        "recipient": recipient,
        "subject": subject,
        "document_date": document_date,
    }
    if embedded_image_names:
        metadata["embedded_images"] = embedded_image_names
    if extraction_warnings:
        metadata["extraction_warnings"] = extraction_warnings

    return ExtractedDocument(
        "eml",
        [ExtractedSection(text.strip(), email_section="message")],
        metadata,
        attachments,
    )


def _msg_attachment_bytes(attachment: Any) -> bytes | None:
    """Best-effort byte extraction for extract-msg attachment variants."""
    try:
        data = getattr(attachment, "data", None)
        if callable(data):
            data = data()
        if isinstance(data, bytearray):
            return bytes(data)
        if isinstance(data, bytes):
            return data
    except Exception:
        return None
    return None


def _msg_attachment_content_id(attachment: Any) -> str | None:
    try:
        value = getattr(attachment, "cid", None)
    except Exception:
        return None
    value = str(value or "").strip().strip("<>").strip()
    return value.casefold() or None


def _msg_html_content_ids(message: Any) -> set[str]:
    """Content IDs referenced from the HTML body of an MSG; empty if unreadable."""
    try:
        html = message.htmlBody
    except Exception:
        return set()
    if isinstance(html, (bytes, bytearray)):
        # "cid:" references are ASCII, so the exact HTML encoding does not matter.
        html = bytes(html).decode("latin-1")
    if not isinstance(html, str):
        return set()
    return _referenced_content_ids([html])


def extract_msg_document(content: bytes) -> ExtractedDocument:
    message = extract_msg.Message(BytesIO(content))
    try:
        sender = str(message.sender or "").strip() or None
        recipient = str(message.to or "").strip() or None
        subject = str(message.subject or "").strip() or None
        document_date = str(message.date or "").strip() or None
        text = "\n".join(
            [
                f"Von: {sender or ''}",
                f"An: {recipient or ''}",
                f"Betreff: {subject or ''}",
                f"Datum: {document_date or ''}",
                "",
                message.body or "",
            ]
        ).strip()
        if not text:
            raise ValueError("Die MSG-Datei enthält keinen extrahierbaren Inhalt.")

        attachments: list[ExtractedAttachment] = []
        attachment_names: list[str] = []
        attachment_errors: list[str] = []
        msg_attachments = list(getattr(message, "attachments", []) or [])
        # Read only when needed: htmlBody may be generated from RTF.
        referenced_content_ids: set[str] | None = None
        for index, attachment in enumerate(msg_attachments, start=1):
            file_name = (
                getattr(attachment, "longFilename", None)
                or getattr(attachment, "shortFilename", None)
                or f"attachment-{index}"
            )
            file_name = Path(str(file_name)).name
            payload = _msg_attachment_bytes(attachment)
            if payload is None:
                attachment_errors.append(f"Anhang {file_name}: MSG-Nutzdaten konnten nicht gelesen werden (ggf. eingebettete E-Mail).")
                continue
            content_id = _msg_attachment_content_id(attachment)
            if content_id and referenced_content_ids is None:
                referenced_content_ids = _msg_html_content_ids(message)
            attachment_names.append(file_name)
            attachments.append(
                ExtractedAttachment(
                    file_name=file_name,
                    content=payload,
                    content_type=getattr(attachment, "mimetype", None),
                    embedded_image=bool(content_id) and content_id in (referenced_content_ids or set()),
                )
            )

        if attachment_names:
            text += "\n\nAnhänge: " + ", ".join(attachment_names)

        return ExtractedDocument(
            "msg",
            [ExtractedSection(text, email_section="message")],
            {
                "attachments": attachment_names,
                "attachment_count": len(attachment_names),
                "attachment_detected_count": len(msg_attachments),
                "attachment_errors": attachment_errors,
                "sender": sender,
                "recipient": recipient,
                "subject": subject,
                "document_date": document_date,
            },
            attachments,
        )
    finally:
        try:
            message.close()
        except Exception:
            pass



def extract_image(content: bytes, *, file_name: str) -> ExtractedDocument:
    """OCR a case-relevant standalone/attached image via OpenAI vision."""
    text = extract_image_with_openai(content, file_name=file_name)
    metadata = {
        "ocr": True,
        "vision_extraction": True,
        "extraction_provider": "openai",
    }
    return ExtractedDocument(
        "image_ocr",
        [ExtractedSection(text=text, metadata=dict(metadata))],
        metadata,
    )


def extract_document(
    *, file_name: str, content: bytes, content_type: str | None = None
) -> ExtractedDocument:
    extension = Path(file_name).suffix.lower()
    document_format = detect_document_format(
        file_name=file_name, content=content, content_type=content_type
    )
    if document_format == ".pdf":
        return extract_pdf(content, file_name=file_name)
    if document_format in {".png", ".jpg", ".jpeg", ".webp"}:
        # The vision call derives the MIME type from the name, so a name
        # without image extension gets the detected one for that call only.
        vision_name = file_name if extension == document_format else f"{file_name}{document_format}"
        return extract_image(content, file_name=vision_name)
    if document_format == ".docx":
        return extract_docx(content)
    if document_format == ".xlsx":
        return extract_xlsx(content)
    if document_format == ".eml":
        return extract_eml(content)
    if document_format == ".msg":
        return extract_msg_document(content)
    if document_format == ".txt":
        return extract_text(content, source_type="txt")
    if document_format == ".csv":
        return extract_text(content, source_type="csv")
    if document_format == ".ics":
        return extract_text(content, source_type="ics")
    if document_format in {".doc", ".xls"}:
        raise ValueError(
            "Legacy-DOC/XLS muss vor der KI-Verarbeitung in DOCX/XLSX umgewandelt werden."
        )
    raise ValueError(f"Das Format {extension or 'unbekannt'} wird nicht unterstützt.")
