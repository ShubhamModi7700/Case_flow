from __future__ import annotations

import re
from dataclasses import dataclass, field
from email import policy
from email.parser import BytesParser
from io import BytesIO
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

import extract_msg
from docx import Document as WordDocument
from openpyxl import load_workbook
from pypdf import PdfReader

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


@dataclass
class ExtractedDocument:
    source_type: str
    sections: list[ExtractedSection]
    metadata: dict[str, Any] = field(default_factory=dict)
    attachments: list[ExtractedAttachment] = field(default_factory=list)


def extract_pdf(
    content: bytes,
    *,
    file_name: str = "document.pdf",
) -> ExtractedDocument:
    reader = PdfReader(BytesIO(content))
    sections: list[ExtractedSection] = []

    for page_number, page in enumerate(reader.pages, start=1):
        text = (page.extract_text() or "").strip()
        if text:
            sections.append(
                ExtractedSection(
                    text=text,
                    page_number=page_number,
                    metadata={"vision_extraction": False},
                )
            )

    extracted_character_count = sum(len(section.text) for section in sections)
    if extracted_character_count >= 50:
        return ExtractedDocument(
            "pdf",
            sections,
            {
                "page_count": len(reader.pages),
                "vision_extraction": False,
            },
        )

    vision_result = extract_scanned_pdf_with_openai(
        content,
        file_name=file_name,
    )
    vision_sections = [
        ExtractedSection(
            text=page.text.strip(),
            page_number=page.page_number,
            metadata={
                "vision_extraction": True,
                "extraction_provider": "openai",
            },
        )
        for page in vision_result.pages
        if page.text.strip()
    ]

    return ExtractedDocument(
        "pdf_vision",
        vision_sections,
        {
            "page_count": len(reader.pages),
            "vision_extraction": True,
            "extraction_provider": "openai",
        },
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


def extract_eml(content: bytes) -> ExtractedDocument:
    message = BytesParser(policy=policy.default).parsebytes(content)
    body_parts: list[str] = []
    html_parts: list[str] = []
    extraction_warnings: list[str] = []
    for part in message.walk():
        if part.is_multipart() or part.get_filename() or part.get_content_disposition() == "attachment":
            continue
        content_type = part.get_content_type()
        if content_type not in {"text/plain", "text/html"}:
            continue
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
    attachment_errors: list[str] = []
    attachment_parts = [
        part for part in message.walk()
        if not part.is_multipart() and (
            part.get_filename() or part.get_content_disposition() == "attachment"
        )
    ]
    for index, part in enumerate(attachment_parts, start=1):
        file_name = Path(part.get_filename() or f"attachment-{index}").name
        try:
            payload = part.get_payload(decode=True)
        except Exception:
            payload = None
        if not isinstance(payload, (bytes, bytearray)):
            attachment_errors.append(f"Anhang {file_name}: MIME-Nutzdaten konnten nicht gelesen werden.")
            continue
        attachment_names.append(file_name)
        attachments.append(
            ExtractedAttachment(
                file_name=file_name,
                content=bytes(payload),
                content_type=part.get_content_type(),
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
        "attachment_detected_count": len(attachment_parts),
        "attachment_errors": attachment_errors,
        "sender": sender,
        "recipient": recipient,
        "subject": subject,
        "document_date": document_date,
    }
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
            attachment_names.append(file_name)
            attachments.append(
                ExtractedAttachment(
                    file_name=file_name,
                    content=payload,
                    content_type=getattr(attachment, "mimetype", None),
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


def extract_document(*, file_name: str, content: bytes) -> ExtractedDocument:
    extension = Path(file_name).suffix.lower()
    if extension == ".pdf":
        return extract_pdf(content, file_name=file_name)
    if extension in {".png", ".jpg", ".jpeg", ".webp"}:
        return extract_image(content, file_name=file_name)
    if extension == ".docx":
        return extract_docx(content)
    if extension == ".xlsx":
        return extract_xlsx(content)
    if extension == ".eml":
        return extract_eml(content)
    if extension == ".msg":
        return extract_msg_document(content)
    if extension == ".txt":
        return extract_text(content, source_type="txt")
    if extension == ".csv":
        return extract_text(content, source_type="csv")
    if extension in {".doc", ".xls"}:
        raise ValueError(
            "Legacy-DOC/XLS muss vor der KI-Verarbeitung in DOCX/XLSX umgewandelt werden."
        )
    raise ValueError(f"Das Format {extension or 'unbekannt'} wird nicht unterstützt.")
