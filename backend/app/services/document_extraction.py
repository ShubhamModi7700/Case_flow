from __future__ import annotations

import logging
import re
import zipfile
from dataclasses import dataclass, field
from datetime import date, datetime, time
from decimal import ROUND_HALF_UP, Decimal
from email import policy
from email.parser import BytesParser
from io import BytesIO
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import extract_msg
from docx import Document as WordDocument
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml.parser import parse_xml
from openpyxl import load_workbook
from openpyxl.comments.comment_sheet import CommentSheet
from openpyxl.packaging.relationship import get_dependents, get_rels_path
from openpyxl.utils.cell import coordinate_to_tuple, get_column_letter
from openpyxl.worksheet.formula import ArrayFormula
from openpyxl.xml.constants import COMMENTS_NS
from openpyxl.xml.functions import fromstring
from pypdf import PdfReader, PdfWriter
from pypdf.generic import IndirectObject

from app.services import pdf_vision
from app.services.pdf_vision import extract_scanned_pdf_with_openai
from app.services.image_vision import extract_image_with_openai
from app.services.processing_log import log_failure, ocr_call

logger = logging.getLogger(__name__)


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
            with ocr_call():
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


_W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
_R_ID = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"
_MC_ALTERNATE_CONTENT = "{http://schemas.openxmlformats.org/markup-compatibility/2006}AlternateContent"
_MC_CHOICE = "{http://schemas.openxmlformats.org/markup-compatibility/2006}Choice"
_MATH = "{http://schemas.openxmlformats.org/officeDocument/2006/math}"
# Inline wrappers whose text is document text: tracked insertions and the
# target of a tracked move, links, smart tags, custom XML, simple fields.
# A tracked deletion (w:del) and the source of a move (w:moveFrom) are not.
_DOCX_INLINE_WRAPPERS = frozenset(
    _W + name
    for name in ("ins", "moveTo", "hyperlink", "smartTag", "customXml", "fldSimple", "dir", "bdo")
)
_DOCX_BLOCK_WRAPPERS = frozenset(_W + name for name in ("ins", "moveTo", "customXml"))
# Wrappers between a table and its rows or a row and its cells.
_DOCX_TABLE_WRAPPERS = frozenset(_W + name for name in ("sdt", "sdtContent", "customXml"))
# Run children that can hold a text box (DrawingML, VML, embedded object).
_DOCX_TEXTBOX_HOSTS = frozenset({_W + "drawing", _W + "pict", _W + "object", _MC_ALTERNATE_CONTENT})
_DOCX_NOTE_LABELS = {"footnote": ("Fn.", "Fußnote"), "endnote": ("En.", "Endnote")}
_DOCX_FALSE_VALUES = {"0", "false", "off"}


def _docx_children(element: Any, tag: str):
    """Direct children with ``tag``, also inside content controls and custom XML."""
    for child in element:
        if child.tag == tag:
            yield child
        elif child.tag in _DOCX_TABLE_WRAPPERS:
            yield from _docx_children(child, tag)


def _docx_textboxes(element: Any):
    """Outermost text box contents below ``element``.

    Of an mc:AlternateContent only mc:Choice is read: Word stores the same
    text box a second time as VML in mc:Fallback.
    """
    if element.tag == _W + "txbxContent":
        yield element
        return
    if element.tag == _MC_ALTERNATE_CONTENT:
        choice = element.find(_MC_CHOICE)
        if choice is not None:
            yield from _docx_textboxes(choice)
        return
    for child in element:
        yield from _docx_textboxes(child)


class _DocxText:
    """WordprocessingML text in document order (audit 1.4).

    Tracked insertions are document text; tracked deletions are left out and
    only counted. Comments, footnotes, endnotes and text boxes follow the
    paragraph that refers to them as labelled blocks.
    """

    def __init__(self) -> None:
        self.comments: dict[str | None, str] = {}
        self.notes: dict[str, dict[str | None, str]] = {"footnote": {}, "endnote": {}}
        self.note_numbers: dict[str, dict[str | None, int]] = {"footnote": {}, "endnote": {}}
        self.placed_comments: set[str | None] = set()
        self.deletions = 0

    def blocks(self, container: Any, *, in_table: bool = False) -> list[str]:
        """Blocks of a body, cell, header, footer, text box, comment or note."""
        result: list[str] = []
        for child in container:
            tag = child.tag
            if tag == _W + "p":
                result.extend(self.paragraph(child))
            elif tag == _W + "tbl":
                rows = self.table_rows(child)
                if rows and in_table:
                    result.append(f"[verschachtelte Tabelle: {'; '.join(rows)}]")
                elif rows:
                    result.append("\n".join(rows))
            elif tag == _W + "sdt":
                content = self._content_control(child)
                if content is not None:
                    result.extend(self.blocks(content, in_table=in_table))
            elif tag in _DOCX_BLOCK_WRAPPERS:
                result.extend(self.blocks(child, in_table=in_table))
            elif tag == _MC_ALTERNATE_CONTENT:
                choice = child.find(_MC_CHOICE)
                if choice is not None:
                    result.extend(self.blocks(choice, in_table=in_table))
        return result

    def paragraph(self, paragraph: Any) -> list[str]:
        parts: list[str] = []
        extras: list[str] = []
        self._inline(paragraph, parts, extras)
        text = "".join(parts).strip()
        return ([text] if text else []) + extras

    def table_rows(self, table: Any) -> list[str]:
        """One line per row, "Zelle | Zelle"; cells are read once (no merge duplicates)."""
        rows: list[str] = []
        for row in _docx_children(table, _W + "tr"):
            cells = [
                " ".join(" ".join(self.blocks(cell, in_table=True)).split())
                for cell in _docx_children(row, _W + "tc")
            ]
            if any(cells):
                rows.append(" | ".join(cells))
        return rows

    def _content_control(self, sdt: Any) -> Any:
        """The content of a w:sdt, or None while it only shows its placeholder."""
        properties = sdt.find(_W + "sdtPr")
        if properties is not None:
            placeholder = properties.find(_W + "showingPlcHdr")
            if placeholder is not None and (
                (placeholder.get(_W + "val") or "true").lower() not in _DOCX_FALSE_VALUES
            ):
                return None
        return sdt.find(_W + "sdtContent")

    def _count_deletion(self, deletion: Any) -> None:
        if any((text.text or "").strip() for text in deletion.iter(_W + "delText")):
            self.deletions += 1

    def _inline(self, element: Any, parts: list[str], extras: list[str]) -> None:
        for child in element:
            tag = child.tag
            if tag == _W + "r":
                self._run(child, parts, extras)
            elif tag in _DOCX_INLINE_WRAPPERS:
                self._inline(child, parts, extras)
            elif tag == _W + "sdt":
                content = self._content_control(child)
                if content is not None:
                    self._inline(content, parts, extras)
            elif tag == _W + "del":
                self._count_deletion(child)
            elif tag == _MC_ALTERNATE_CONTENT:
                choice = child.find(_MC_CHOICE)
                if choice is not None:
                    self._inline(choice, parts, extras)
            elif tag in (_MATH + "oMath", _MATH + "oMathPara"):
                parts.append("".join(text.text or "" for text in child.iter(_MATH + "t")))

    def _run(self, run: Any, parts: list[str], extras: list[str]) -> None:
        for child in run:
            tag = child.tag
            if tag == _W + "t":
                parts.append(child.text or "")
            elif tag in (_W + "tab", _W + "ptab"):
                parts.append("\t")
            elif tag in (_W + "br", _W + "cr"):
                parts.append("\n")
            elif tag == _W + "noBreakHyphen":
                parts.append("-")
            elif tag in (_W + "footnoteReference", _W + "endnoteReference"):
                kind = "footnote" if tag == _W + "footnoteReference" else "endnote"
                self._note_reference(kind, child.get(_W + "id"), parts, extras)
            elif tag == _W + "commentReference":
                comment_id = child.get(_W + "id")
                comment = self.comments.get(comment_id)
                if comment and comment_id not in self.placed_comments:
                    self.placed_comments.add(comment_id)
                    extras.append(comment)
            elif tag in _DOCX_TEXTBOX_HOSTS:
                for textbox in _docx_textboxes(child):
                    text = "\n".join(self.blocks(textbox)).strip()
                    if text:
                        extras.append(f"[Textfeld] {text}")
            # w:instrText (field code) and w:delText are not document text.

    def _note_reference(
        self, kind: str, note_id: str | None, parts: list[str], extras: list[str]
    ) -> None:
        numbers = self.note_numbers[kind]
        number = numbers.setdefault(note_id, len(numbers) + 1)
        short_label, label = _DOCX_NOTE_LABELS[kind]
        parts.append(f"[{short_label} {number}]")
        text = self.notes[kind].get(note_id)
        if text:
            extras.append(f"[{label} {number}] {text}")


def _docx_part_element(part: Any) -> Any:
    element = getattr(part, "element", None)
    return element if element is not None else parse_xml(part.blob)


def _docx_related_parts(document: Any, reltype: str) -> list[Any]:
    return [
        relationship.target_part
        for relationship in document.part.rels.values()
        if relationship.reltype == reltype and not relationship.is_external
    ]


def _load_docx_annotations(reader: _DocxText, document: Any) -> None:
    """Read comments, footnotes and endnotes before the body refers to them.

    A part that cannot be read is logged, not turned into a warning: DOCX
    extraction does not make a document Partial.
    """
    for part in _docx_related_parts(document, RT.COMMENTS):
        try:
            for comment in _docx_part_element(part).findall(_W + "comment"):
                text = "\n".join(reader.blocks(comment)).strip()
                if not text:
                    continue
                author = (comment.get(_W + "author") or "").strip()
                label = f"[Kommentar von {author}]" if author else "[Kommentar]"
                reader.comments[comment.get(_W + "id")] = f"{label} {text}"
        except Exception as exc:
            log_failure(logger, exc, "DOCX comments part could not be read", level=logging.WARNING)
    for kind, reltype in (("footnote", RT.FOOTNOTES), ("endnote", RT.ENDNOTES)):
        for part in _docx_related_parts(document, reltype):
            try:
                for note in _docx_part_element(part).findall(_W + kind):
                    # Separator and continuation notes are layout, not text.
                    if note.get(_W + "type") not in (None, "normal"):
                        continue
                    text = "\n".join(reader.blocks(note)).strip()
                    if text:
                        reader.notes[kind][note.get(_W + "id")] = text
            except Exception as exc:
                log_failure(
                    logger, exc, "DOCX %s part could not be read", kind, level=logging.WARNING,
                )


def _docx_header_footer_texts(
    reader: _DocxText, document: Any, reference_tag: str
) -> list[str]:
    """Distinct header or footer texts of all document sections, in order."""
    texts: list[str] = []
    seen_parts: set[int] = set()
    for section_properties in document.element.body.iter(_W + "sectPr"):
        for reference in section_properties.findall(_W + reference_tag):
            part = document.part.related_parts.get(reference.get(_R_ID))
            if part is None or id(part) in seen_parts:
                continue
            seen_parts.add(id(part))
            text = "\n\n".join(reader.blocks(_docx_part_element(part))).strip()
            if text and text not in texts:
                texts.append(text)
    return texts


def _tracked_deletion_note(count: int) -> str:
    deletions = "1 nachverfolgte Löschung" if count == 1 else f"{count} nachverfolgte Löschungen"
    return f"Dokument enthält {deletions}; der gelöschte Text wurde nicht übernommen."


def extract_docx(content: bytes) -> ExtractedDocument:
    """Extract a DOCX in document order (audit 1.4).

    Sections: one per distinct header ("[Kopfzeile] …"), the body, one per
    distinct footer ("[Fußzeile] …"). The body keeps tables at their place
    and includes content controls, tracked insertions, text boxes, comments,
    footnotes and endnotes. Tracked deletions are left out; their number is
    recorded as metadata and as a processing note (not a warning).
    """
    document = WordDocument(BytesIO(content))
    reader = _DocxText()
    _load_docx_annotations(reader, document)
    headers = _docx_header_footer_texts(reader, document, "headerReference")
    body_blocks = reader.blocks(document.element.body)
    footers = _docx_header_footer_texts(reader, document, "footerReference")
    # Comments without a reference in the document text go to the end.
    body_blocks.extend(
        text for comment_id, text in reader.comments.items()
        if comment_id not in reader.placed_comments
    )

    sections = [
        ExtractedSection(f"[Kopfzeile] {text}", metadata={"docx_part": "header"})
        for text in headers
    ]
    body = "\n\n".join(body_blocks).strip()
    if body:
        sections.append(ExtractedSection(body, metadata={"docx_part": "body"}))
    sections.extend(
        ExtractedSection(f"[Fußzeile] {text}", metadata={"docx_part": "footer"})
        for text in footers
    )
    if not sections:
        raise ValueError("Das DOCX-Dokument enthält keinen extrahierbaren Text.")
    metadata: dict[str, Any] = {"tracked_deletion_count": reader.deletions}
    if reader.deletions:
        metadata["extraction_notes"] = [_tracked_deletion_note(reader.deletions)]
    return ExtractedDocument("docx", sections, metadata)


# ---- XLSX (audit 1.5) ----

# A formula element (<f>, with or without namespace prefix) in sheet XML.
_XLSX_FORMULA_ELEMENT = re.compile(rb"<(?:[A-Za-z_][\w.-]*:)?f[\s/>]")
_XLSX_SCAN_BLOCK_BYTES = 1 << 20
_XLSX_COLOURS = frozenset(
    {"black", "blue", "cyan", "green", "magenta", "red", "white", "yellow"}
)
_XLSX_DIGIT_PLACEHOLDERS = frozenset("0#?")
# Excel's locale-dependent built-in formats 14 and 22: openpyxl reports the
# en-US codes; a German Excel shows the German form.
_XLSX_LOCALE_FORMATS = {"mm-dd-yy": "DD.MM.YYYY", "m/d/yy h:mm": "DD.MM.YYYY hh:mm"}
# Month and weekday names as a German Excel shows them.
_GERMAN_MONTHS = (
    "Januar", "Februar", "März", "April", "Mai", "Juni",
    "Juli", "August", "September", "Oktober", "November", "Dezember",
)
_GERMAN_MONTHS_SHORT = (
    "Jan", "Feb", "Mrz", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez",
)
_GERMAN_WEEKDAYS = (
    "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag",
)
_GERMAN_WEEKDAYS_SHORT = ("Mo", "Di", "Mi", "Do", "Fr", "Sa", "So")


def _xlsx_format_sections(number_format: str) -> list[str]:
    """Split a format code at ";" outside quotes and escapes."""
    sections: list[str] = []
    current: list[str] = []
    quoted = False
    index = 0
    while index < len(number_format):
        character = number_format[index]
        if character == "\\" and not quoted and index + 1 < len(number_format):
            current.append(number_format[index:index + 2])
            index += 2
            continue
        if character == '"':
            quoted = not quoted
        elif character == ";" and not quoted:
            sections.append("".join(current))
            current = []
            index += 1
            continue
        current.append(character)
        index += 1
    sections.append("".join(current))
    return sections


def _xlsx_format_tokens(section: str) -> list[tuple[str, str]] | None:
    """Tokens ("lit", text), ("char", c) or ("elapsed", "h"); None if unsupported."""
    tokens: list[tuple[str, str]] = []
    index = 0
    while index < len(section):
        character = section[index]
        if character == '"':
            end = section.find('"', index + 1)
            end = len(section) if end < 0 else end
            tokens.append(("lit", section[index + 1:end]))
            index = end + 1
        elif character == "\\":
            tokens.append(("lit", section[index + 1:index + 2]))
            index += 2
        elif character == "_":
            # Padding the width of the next character.
            tokens.append(("lit", " "))
            index += 2
        elif character == "*":
            # Repeat the next character to fill the cell width.
            index += 2
        elif character == "[":
            end = section.find("]", index)
            if end < 0:
                return None
            content = section[index + 1:end]
            lower = content.lower()
            if content.startswith("$"):
                # Currency and locale: "[$€-407]" -> "€", "[$-407]" -> "".
                tokens.append(("lit", content[1:].split("-", 1)[0]))
            elif lower in _XLSX_COLOURS or re.fullmatch(r"color\d+", lower):
                pass
            elif re.fullmatch(r"h+|m+|s+", lower):
                tokens.append(("elapsed", lower))
            else:
                # Conditions and other locale features.
                return None
            index = end + 1
        else:
            tokens.append(("char", character))
            index += 1
    return tokens


def _group_thousands(digits: str) -> str:
    groups = []
    while len(digits) > 3:
        groups.insert(0, digits[-3:])
        digits = digits[:-3]
    return ".".join([digits, *groups]) if digits else ".".join(groups)


def _format_xlsx_number(value: int | float, number_format: str) -> str | None:
    """Render a number with German separators; None if the format is unsupported."""
    if number_format.strip().lower() in {"", "general", "@"}:
        return None
    sections = _xlsx_format_sections(number_format)
    number = Decimal(repr(value)) if isinstance(value, float) else Decimal(value)
    sign = ""
    if number < 0 and len(sections) >= 2:
        section, number = sections[1], -number
    elif number == 0 and len(sections) >= 3:
        section = sections[2]
    else:
        section = sections[0]
        if number < 0:
            sign, number = "-", -number
    if "general" in section.lower():
        return None
    tokens = _xlsx_format_tokens(section)
    if tokens is None:
        return None

    prefix: list[str] = []
    suffix: list[str] = []
    pattern = ""
    percent = 0
    for kind, text in tokens:
        if kind == "elapsed":
            return None
        if not text:
            continue
        if kind == "char" and text == "%":
            percent += 1
        if kind == "char" and (
            text in _XLSX_DIGIT_PLACEHOLDERS or (pattern and text in ".,")
        ):
            if suffix:
                # Literal between digits ("000-00-0000"): not supported.
                return None
            pattern += text
            continue
        if kind == "char" and (text in "@/" or (text in "Ee" and pattern)):
            # Text placeholder, fraction or scientific notation.
            return None
        (suffix if pattern else prefix).append(text)

    number_text = ""
    if pattern:
        scale = len(pattern) - len(pattern.rstrip(","))
        pattern = pattern.rstrip(",")
        integer_pattern, has_point, fraction_pattern = pattern.partition(".")
        max_decimals = sum(1 for c in fraction_pattern if c in _XLSX_DIGIT_PLACEHOLDERS)
        min_decimals = fraction_pattern.count("0")
        number = number * (Decimal(100) ** percent) / (Decimal(1000) ** scale)
        rounded = number.quantize(Decimal(1).scaleb(-max_decimals), rounding=ROUND_HALF_UP)
        integer_digits, _, fraction_digits = format(rounded, "f").partition(".")
        while len(fraction_digits) > min_decimals and fraction_digits.endswith("0"):
            fraction_digits = fraction_digits[:-1]
        min_integer = integer_pattern.count("0")
        if integer_digits == "0" and min_integer == 0:
            integer_digits = ""
        integer_digits = integer_digits.zfill(min_integer)
        if "," in integer_pattern:
            integer_digits = _group_thousands(integer_digits)
        number_text = integer_digits + ("," + fraction_digits if has_point else "")
    return (sign + "".join(prefix) + number_text + "".join(suffix)).strip()


def _format_xlsx_date(value: date | time, number_format: str) -> str | None:
    """Render a date/time with its format code; None if the code is unsupported."""
    code = _XLSX_LOCALE_FORMATS.get(number_format.strip().lower(), number_format)
    tokens = _xlsx_format_tokens(_xlsx_format_sections(code)[0])
    if tokens is None:
        return None
    parts: list[tuple[str, Any]] = []
    index = 0
    while index < len(tokens):
        kind, text = tokens[index]
        if kind == "elapsed":
            return None
        if kind == "lit":
            parts.append(("lit", text))
            index += 1
            continue
        ahead = "".join(t for k, t in tokens[index:index + 5] if k == "char").upper()
        lower = text.lower()
        if ahead.startswith("AM/PM"):
            parts.append(("ampm", 2))
            index += 5
        elif ahead.startswith("A/P"):
            parts.append(("ampm", 1))
            index += 3
        elif lower in "ymdhs":
            end = index
            while end < len(tokens) and tokens[end][0] == "char" and tokens[end][1].lower() == lower:
                end += 1
            parts.append((lower, end - index))
            index = end
        elif text == "." and parts and parts[-1][0] == "s" and index + 1 < len(tokens) and tokens[index + 1] == ("char", "0"):
            end = index + 1
            while end < len(tokens) and tokens[end] == ("char", "0"):
                end += 1
            parts.append(("fraction", end - index - 1))
            index = end
        elif text.isalpha():
            # Era, Buddhist year and other locale letters.
            return None
        else:
            parts.append(("lit", text))
            index += 1

    # "m"/"mm" after hours or before seconds are minutes, otherwise months.
    fields = [i for i, (kind, _) in enumerate(parts) if kind != "lit"]
    for position, i in enumerate(fields):
        kind, count = parts[i]
        if kind != "m" or count > 2:
            continue
        before = parts[fields[position - 1]][0] if position > 0 else None
        after = parts[fields[position + 1]][0] if position + 1 < len(fields) else None
        if before == "h" or after == "s":
            parts[i] = ("minute", count)

    kinds = {kind for kind, _ in parts}
    if isinstance(value, time) and kinds & {"y", "m", "d"}:
        return None
    moment = value if isinstance(value, (datetime, time)) else datetime(value.year, value.month, value.day)
    twelve_hour = "ampm" in kinds
    output: list[str] = []
    for kind, count in parts:
        if kind == "lit":
            output.append(count)
        elif kind == "y":
            output.append(f"{moment.year % 100:02d}" if count <= 2 else f"{moment.year:04d}")
        elif kind == "m":
            month = moment.month
            output.append(
                {1: str(month), 2: f"{month:02d}", 3: _GERMAN_MONTHS_SHORT[month - 1]}.get(
                    count,
                    _GERMAN_MONTHS[month - 1][0] if count == 5 else _GERMAN_MONTHS[month - 1],
                )
            )
        elif kind == "d":
            if count <= 2:
                output.append(f"{moment.day:0{count}d}")
            else:
                names = _GERMAN_WEEKDAYS_SHORT if count == 3 else _GERMAN_WEEKDAYS
                output.append(names[moment.weekday()])
        elif kind == "h":
            hour = (moment.hour % 12 or 12) if twelve_hour else moment.hour
            output.append(f"{hour:0{min(count, 2)}d}")
        elif kind == "minute":
            output.append(f"{moment.minute:0{count}d}")
        elif kind == "s":
            output.append(f"{moment.second:0{min(count, 2)}d}")
        elif kind == "fraction":
            digits = f"{moment.microsecond:06d}"[:count]
            output.append("," + digits)
        elif kind == "ampm":
            label = "AM" if moment.hour < 12 else "PM"
            output.append(label if count == 2 else label[0])
    return "".join(output).strip()


def _xlsx_cell_text(value: Any, number_format: str | None) -> str:
    """Cell value as shown with its number format (audit 1.5).

    "General" and every format the renderer does not support keep the
    previous output, str(value).
    """
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    formatted = None
    try:
        if isinstance(value, (datetime, date, time)):
            formatted = _format_xlsx_date(value, number_format or "General")
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            formatted = _format_xlsx_number(value, number_format or "General")
    except Exception:
        formatted = None
    return str(value) if formatted is None else formatted


def _xlsx_sheet_has_formulas(worksheet: Any) -> bool:
    """Cheap scan of the sheet XML for a formula element; True if unsure."""
    try:
        with worksheet.parent._archive.open(worksheet._worksheet_path) as stream:
            tail = b""
            while block := stream.read(_XLSX_SCAN_BLOCK_BYTES):
                if _XLSX_FORMULA_ELEMENT.search(tail + block):
                    return True
                tail = block[-64:]
        return False
    except Exception:
        return True


def _xlsx_sheet_comments(worksheet: Any) -> dict[tuple[int, int], str]:
    """Cell comments of a read-only sheet (openpyxl skips them in read-only mode).

    An unreadable comments part is logged, not turned into a warning: XLSX
    extraction does not make a document Partial.
    """
    comments: dict[tuple[int, int], str] = {}
    try:
        archive = worksheet.parent._archive
        rels_path = get_rels_path(worksheet._worksheet_path)
        if rels_path not in archive.namelist():
            return comments
        for relationship in get_dependents(archive, rels_path).find(COMMENTS_NS):
            sheet = CommentSheet.from_tree(fromstring(archive.read(relationship.target)))
            for reference, comment in sheet.comments:
                text = " ".join((comment.text or "").split())
                if text:
                    comments[coordinate_to_tuple(reference)] = text
    except Exception as exc:
        # Sheet number, not the title: a sheet title is document content.
        log_failure(
            logger, exc, "XLSX comments of sheet %s could not be read",
            _xlsx_sheet_number(worksheet), level=logging.WARNING,
        )
    return comments


def _xlsx_sheet_number(worksheet: Any) -> int | str:
    """1-based position of the sheet in its workbook, for log lines."""
    try:
        return worksheet.parent.worksheets.index(worksheet) + 1
    except Exception:
        return "?"


def _xlsx_formulas(worksheet: Any) -> dict[tuple[int, int], str]:
    """Formula text of every formula cell (workbook loaded with data_only=False)."""
    formulas: dict[tuple[int, int], str] = {}
    for row in worksheet.iter_rows():
        for cell in row:
            if getattr(cell, "data_type", None) != "f":
                continue
            value = cell.value
            text = value.text if isinstance(value, ArrayFormula) else value
            if isinstance(text, str) and text.strip():
                formulas[(cell.row, cell.column)] = text if text.startswith("=") else f"={text}"
    return formulas


def _xlsx_rows(
    worksheet: Any,
    comments: dict[tuple[int, int], str],
    formulas: dict[tuple[int, int], str],
) -> tuple[list[str], int]:
    """Row lines of a sheet and the number of formulas without stored value."""
    lines: list[str] = []
    formulas_without_value = 0
    placed_comments: set[tuple[int, int]] = set()
    # iter_rows() starts at A1 and fills gaps, so positions follow from the index.
    for row_number, row in enumerate(worksheet.iter_rows(), start=1):
        values: list[str] = []
        for column_number, cell in enumerate(row, start=1):
            position = (row_number, column_number)
            if cell.value is None and position in formulas:
                text = f"[Formel ohne gespeicherten Wert: {formulas[position]}]"
                formulas_without_value += 1
            else:
                text = _xlsx_cell_text(cell.value, getattr(cell, "number_format", None))
            comment = comments.get(position)
            if comment:
                placed_comments.add(position)
                text = f"{text} [Kommentar: {comment}]" if text else f"[Kommentar: {comment}]"
            values.append(text)
        if any(value.strip() for value in values):
            lines.append(" | ".join(values))
    for (row_number, column_number), comment in comments.items():
        if (row_number, column_number) not in placed_comments:
            lines.append(
                f"[Kommentar zu {get_column_letter(column_number)}{row_number}: {comment}]"
            )
    return lines, formulas_without_value


def extract_xlsx(content: bytes) -> ExtractedDocument:
    """Extract every sheet with formats, comments and formulas (audit 1.5).

    Stored values come from a read-only pass with data_only=True as before.
    A formula without stored value is shown as
    "[Formel ohne gespeicherten Wert: =…]", never as a result; a second
    read-only pass with data_only=False runs only for sheets with formulas.
    """
    workbook = load_workbook(BytesIO(content), read_only=True, data_only=True)
    formula_workbook = None
    try:
        sections: list[ExtractedSection] = []
        for worksheet in workbook.worksheets:
            formulas: dict[tuple[int, int], str] = {}
            if _xlsx_sheet_has_formulas(worksheet):
                if formula_workbook is None:
                    formula_workbook = load_workbook(
                        BytesIO(content), read_only=True, data_only=False
                    )
                formulas = _xlsx_formulas(formula_workbook[worksheet.title])
            rows, formulas_without_value = _xlsx_rows(
                worksheet, _xlsx_sheet_comments(worksheet), formulas
            )
            if rows:
                metadata = (
                    {"formula_cells_without_value": formulas_without_value}
                    if formulas_without_value else {}
                )
                sections.append(
                    ExtractedSection("\n".join(rows), sheet_name=worksheet.title, metadata=metadata)
                )
        if not sections:
            raise ValueError("Die XLSX-Datei enthält keine verwertbaren Zellwerte.")
        return ExtractedDocument("xlsx", sections, {"sheet_count": len(workbook.sheetnames)})
    finally:
        workbook.close()
        if formula_workbook is not None:
            formula_workbook.close()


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
    with ocr_call():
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
