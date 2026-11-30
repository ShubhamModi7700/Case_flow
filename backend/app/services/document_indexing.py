from __future__ import annotations

import logging
import os
import struct
from pathlib import Path
from typing import Any

from sqlalchemy.orm import Session

from app import models
from app.models import utc_now
from app.services.chunking import split_text
from app.services.document_extraction import (
    ExtractedDocument,
    detect_document_format,
    extract_document,
)
from app.services.embeddings import create_embeddings
from app.services.openai_client import embedding_model
from app.services.processing_failures import classify_processing_failure
from app.services.processing_log import collect_ocr, timed_phase
from app.storage import download_object


logger = logging.getLogger(__name__)

MAX_ATTACHMENT_BYTES = int(os.getenv("MAX_ATTACHMENT_MB", "50")) * 1024 * 1024
MAX_ATTACHMENT_DEPTH = int(os.getenv("MAX_ATTACHMENT_DEPTH", "5"))
MAX_TOTAL_ATTACHMENT_BYTES = int(os.getenv("MAX_TOTAL_ATTACHMENT_MB", "250")) * 1024 * 1024
MAX_ATTACHMENT_COUNT = int(os.getenv("MAX_ATTACHMENT_COUNT", "200"))
SUPPORTED_ATTACHMENT_EXTENSIONS = {
    ".pdf", ".docx", ".xlsx", ".eml", ".msg", ".txt", ".csv", ".ics",
    ".png", ".jpg", ".jpeg", ".webp",
}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
# Image filter (audit 2.7): decided by size and "cid:" embedding, never by name.
MIN_OCR_IMAGE_BYTES = 15_000
MIN_OCR_IMAGE_SIDE = 100           # px, shorter side
MIN_OCR_IMAGE_PIXELS = 40_000      # px area, about 200 x 200
LARGE_IMAGE_PIXELS = 480_000       # px area, about 800 x 600: photo, scan, screenshot
MIN_EMBEDDED_OCR_SIDE = 250        # px, shorter side; medium cid image below: logo or banner

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
# SOF0-SOF15 carry the frame size; C4 (DHT), C8 (JPG) and CC (DAC) are no frames.
_JPEG_SOF_MARKERS = frozenset(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
# TEM and RST0-RST7 have no length field.
_JPEG_STANDALONE_MARKERS = frozenset({0x01, *range(0xD0, 0xD8)})


def _png_dimensions(content: bytes) -> tuple[int, int] | None:
    if content[12:16] != b"IHDR":
        return None
    return struct.unpack(">II", content[16:24])


def _jpeg_dimensions(content: bytes) -> tuple[int, int] | None:
    position = 2
    while position + 4 <= len(content):
        if content[position] != 0xFF:
            return None
        marker = content[position + 1]
        if marker == 0xFF:  # fill byte
            position += 1
            continue
        if marker in _JPEG_STANDALONE_MARKERS:
            position += 2
            continue
        if marker in {0xD9, 0xDA}:  # end of image or scan data before any frame header
            return None
        if marker in _JPEG_SOF_MARKERS:
            height, width = struct.unpack(">HH", content[position + 5:position + 9])
            return width, height
        (length,) = struct.unpack(">H", content[position + 2:position + 4])
        if length < 2:
            return None
        position += 2 + length
    return None


def _webp_dimensions(content: bytes) -> tuple[int, int] | None:
    if len(content) < 30:
        return None
    chunk = content[12:16]
    if chunk == b"VP8 ":  # lossy: start code, then 14-bit width and height
        if content[23:26] != b"\x9d\x01\x2a":
            return None
        width, height = struct.unpack("<HH", content[26:30])
        return width & 0x3FFF, height & 0x3FFF
    if chunk == b"VP8L":  # lossless: signature 0x2F, then 14 bits each, minus one
        if content[20] != 0x2F:
            return None
        bits = int.from_bytes(content[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if chunk == b"VP8X":  # extended: 24 bits each, minus one
        return (
            int.from_bytes(content[24:27], "little") + 1,
            int.from_bytes(content[27:30], "little") + 1,
        )
    return None


def _image_dimensions(content: bytes) -> tuple[int, int] | None:
    """Width and height in pixels from the file header, or None if unreadable.

    Only the header is read; the image is not decoded. The format is taken
    from the magic bytes, so a wrong file extension does not matter.
    """
    try:
        if content.startswith(_PNG_SIGNATURE):
            dimensions = _png_dimensions(content)
        elif content.startswith(b"\xff\xd8\xff"):
            dimensions = _jpeg_dimensions(content)
        elif content[:4] == b"RIFF" and content[8:12] == b"WEBP":
            dimensions = _webp_dimensions(content)
        else:
            return None
    except (struct.error, IndexError):
        return None
    if dimensions is None or dimensions[0] <= 0 or dimensions[1] <= 0:
        return None
    return dimensions


def image_ocr_skip_reason(*, content: bytes, embedded: bool) -> str | None:
    """Return why an image attachment is not sent to OCR, or None to OCR it.

    Decided by pixel size, byte size and whether the image is referenced from
    the HTML body via "cid:" (``embedded``), not by file name (audit 2.7):
    - too small to carry readable text: skipped;
    - large (photo, scan, screenshot): OCR, also when embedded;
    - medium and embedded in the body: skipped as logo or banner if the
      short side is below MIN_EMBEDDED_OCR_SIDE, else OCR (pasted screenshot);
    - medium attachment, or size unknown: OCR from MIN_OCR_IMAGE_BYTES.
    PDFs are not filtered here; scanned PDFs keep using the PDF vision
    fallback in document_extraction.py.
    """
    byte_size = f"{len(content)} Bytes"
    dimensions = _image_dimensions(content)
    if dimensions is None:
        if len(content) < MIN_OCR_IMAGE_BYTES:
            return f"{byte_size}, Abmessungen nicht lesbar"
        return None
    width, height = dimensions
    pixel_size = f"{width}×{height} px"
    if min(width, height) < MIN_OCR_IMAGE_SIDE or width * height < MIN_OCR_IMAGE_PIXELS:
        return f"zu klein, {pixel_size}"
    if width * height >= LARGE_IMAGE_PIXELS:
        return None
    if embedded:
        if min(width, height) < MIN_EMBEDDED_OCR_SIDE:
            return f"im E-Mail-Text eingebettet, {pixel_size}, vermutlich Logo oder Signatur"
        return None
    if len(content) < MIN_OCR_IMAGE_BYTES:
        return f"klein, {pixel_size}, {byte_size}"
    return None


def _document_level_metadata(extracted: ExtractedDocument) -> dict[str, Any]:
    """Keep useful provenance while excluding attachment payload objects."""
    return {
        key: value
        for key, value in (extracted.metadata or {}).items()
        if key not in {"attachments"}
    }


def _prepare_extracted_document(
    *,
    extracted: ExtractedDocument,
    current_filename: str,
    root_filename: str,
    parent_filename: str | None = None,
    depth: int = 0,
    inherited_email_metadata: dict[str, Any] | None = None,
    budget: dict[str, int] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Flatten an email and supported nested attachments into indexable chunks.

    Attachment contents are not written back to storage and no original file is
    modified. Every attachment chunk retains enough provenance to show the
    attachment filename and the parent/root email in citations.

    Returns the chunks and the warnings: events after which content may be
    missing or wrong; they make the document Partial. Notes (nothing of value
    was lost, e.g. a logo or a signature file skipped, or the extractor's
    "extraction_notes" such as tracked deletions left out of a DOCX) are not
    returned but stored as "processing_notes" in the metadata of this
    document's own chunks.
    """
    prepared: list[dict[str, Any]] = []
    warnings: list[str] = []
    notes: list[str] = []
    own_section_metadata: list[dict[str, Any]] = []
    if budget is None:
        budget = {"count": 0, "bytes": 0}

    own_metadata = _document_level_metadata(extracted)
    warnings.extend(str(error) for error in own_metadata.get("attachment_errors", []))
    warning_prefix = f"Anhang {current_filename}: " if depth > 0 else ""
    warnings.extend(
        f"{warning_prefix}{warning}" for warning in own_metadata.get("extraction_warnings", [])
    )
    # Extraction notes (e.g. tracked deletions left out of a DOCX) are notes.
    notes.extend(
        f"{warning_prefix}{note}" for note in own_metadata.get("extraction_notes", [])
    )
    email_metadata = dict(inherited_email_metadata or {})
    if extracted.source_type in {"eml", "msg"}:
        for key in ("sender", "recipient", "subject", "document_date"):
            if own_metadata.get(key):
                email_metadata[key] = own_metadata[key]

    is_attachment = depth > 0
    for section in extracted.sections:
        section_metadata = dict(email_metadata)
        section_metadata.update(own_metadata)
        section_metadata.update(section.metadata or {})
        section_metadata.update(
            {
                "source_filename": current_filename,
                "is_attachment": is_attachment,
                "attachment_depth": depth,
                "root_filename": root_filename,
            }
        )
        if parent_filename:
            section_metadata["parent_filename"] = parent_filename
        if is_attachment:
            section_metadata["attachment_filename"] = current_filename
            section_metadata["root_email_filename"] = root_filename
        own_section_metadata.append(section_metadata)

        for chunk in split_text(section.text):
            prepared.append(
                {
                    "content": chunk.content,
                    "token_count": chunk.token_count,
                    "page_number": section.page_number,
                    "sheet_name": section.sheet_name,
                    "email_section": section.email_section,
                    "metadata": section_metadata,
                    "source_type": extracted.source_type,
                }
            )

    if not extracted.attachments:
        _store_notes(own_section_metadata, notes)
        return prepared, warnings

    if depth >= MAX_ATTACHMENT_DEPTH:
        warnings.append(
            f"Anhänge in {current_filename} wurden ab Tiefe {MAX_ATTACHMENT_DEPTH} nicht weiter verarbeitet."
        )
        _store_notes(own_section_metadata, notes)
        return prepared, warnings

    for attachment in extracted.attachments:
        attachment_name = Path(attachment.file_name).name
        extension = Path(attachment_name).suffix.lower()
        # Names without a known extension: Content-Type and magic bytes (audit 2.4).
        document_format = detect_document_format(
            file_name=attachment_name,
            content=attachment.content,
            content_type=attachment.content_type,
        )
        if document_format == ".p7s":
            # A detached signature holds no content of the email: a note.
            notes.append(f"Anhang {attachment_name}: Signaturdatei wird nicht als Text indexiert.")
            continue
        if (
            attachment.embedded_image
            and document_format not in IMAGE_EXTENSIONS
            and (attachment.content_type or "").startswith("image/")
            and len(attachment.content) < MIN_OCR_IMAGE_BYTES
        ):
            # Small image in another format (e.g. GIF) inside the HTML body:
            # signature decoration, skipped silently before; now a note.
            notes.append(
                f"Anhang {attachment_name}: Bild nicht per OCR verarbeitet "
                f"(im E-Mail-Text eingebettet, {len(attachment.content)} Bytes)."
            )
            continue
        if document_format not in SUPPORTED_ATTACHMENT_EXTENSIONS:
            if extension:
                format_label = extension
            elif attachment.content_type:
                format_label = f"unbekannt ({attachment.content_type})"
            else:
                format_label = "unbekannt"
            warnings.append(
                f"Anhang {attachment_name}: Format {format_label} wird nicht indexiert."
            )
            continue
        attachment_size = len(attachment.content)
        if attachment_size > MAX_ATTACHMENT_BYTES:
            warnings.append(
                f"Anhang {attachment_name}: {attachment_size / 1048576:.1f} MB überschreitet "
                f"das konfigurierte Limit von {MAX_ATTACHMENT_BYTES / 1048576:.0f} MB."
            )
            continue
        # The image filter runs before the budget is charged, so a skipped
        # logo does not take the place of a real attachment (audit 2.8).
        if document_format in IMAGE_EXTENSIONS:
            skip_reason = image_ocr_skip_reason(
                content=attachment.content, embedded=attachment.embedded_image
            )
            if skip_reason:
                notes.append(
                    f"Anhang {attachment_name}: Bild nicht per OCR verarbeitet ({skip_reason})."
                )
                continue
        if budget["count"] >= MAX_ATTACHMENT_COUNT or budget["bytes"] + attachment_size > MAX_TOTAL_ATTACHMENT_BYTES:
            warnings.append(
                f"Anhang {attachment_name}: Gesamtlimit für Anzahl oder Datenmenge erreicht."
            )
            continue
        # Charged before extraction: a failing extraction has used the work too.
        budget["count"] += 1
        budget["bytes"] += attachment_size

        try:
            child = extract_document(
                file_name=attachment_name,
                content=attachment.content,
                content_type=attachment.content_type,
            )
        except Exception as exc:
            warnings.append(f"Anhang {attachment_name}: {exc}")
            continue

        child_prepared, child_warnings = _prepare_extracted_document(
            extracted=child,
            current_filename=attachment_name,
            root_filename=root_filename,
            parent_filename=current_filename,
            depth=depth + 1,
            inherited_email_metadata=email_metadata,
            budget=budget,
        )
        prepared.extend(child_prepared)
        warnings.extend(child_warnings)

    _store_notes(own_section_metadata, notes)
    return prepared, warnings


def _store_notes(own_section_metadata: list[dict[str, Any]], notes: list[str]) -> None:
    """Store the notes in the metadata of this document's own chunks."""
    if notes:
        for section_metadata in own_section_metadata:
            section_metadata["processing_notes"] = list(notes)


_NUL = "\x00"


def _strip_nul(value: Any, removed: list[int]) -> Any:
    """Return a copy of ``value`` without NUL characters in any string, at any depth."""
    if isinstance(value, str):
        count = value.count(_NUL)
        if not count:
            return value
        removed[0] += count
        return value.replace(_NUL, "")
    if isinstance(value, dict):
        return {_strip_nul(key, removed): _strip_nul(item, removed) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return type(value)(_strip_nul(item, removed) for item in value)
    return value


def _remove_nul_characters(
    prepared: list[dict[str, Any]], warnings: list[str]
) -> tuple[list[dict[str, Any]], list[str]]:
    """Central guard: PostgreSQL rejects NUL in text and JSONB (audit finding 3.6).

    Covers every path that does not go through the text decoder (EML/MSG
    bodies and headers, attachment names, PDF text layer, OCR). Metadata
    dicts shared by several chunks are cleaned and counted once. Chunk
    content is counted per chunk, so a NUL inside the chunk overlap is
    counted twice.
    """
    removed = [0]
    cleaned_metadata: dict[int, Any] = {}
    cleaned: list[dict[str, Any]] = []
    for item in prepared:
        item = dict(item)
        item["content"] = _strip_nul(item["content"], removed)
        item["sheet_name"] = _strip_nul(item.get("sheet_name"), removed)
        metadata = item.get("metadata")
        if id(metadata) not in cleaned_metadata:
            cleaned_metadata[id(metadata)] = _strip_nul(metadata, removed)
        item["metadata"] = cleaned_metadata[id(metadata)]
        if item["content"] and item["content"].strip():
            cleaned.append(item)

    # Warnings land in documents.processing_error; their text (e.g. attachment
    # names) is already counted through the content/metadata above.
    cleaned_warnings = [warning.replace(_NUL, "") for warning in warnings]
    if removed[0]:
        cleaned_warnings.append(
            f"{removed[0]} NUL-Zeichen wurden vor dem Speichern aus Text und Metadaten "
            "entfernt; betroffene Inhalte sind möglicherweise fehlerhaft dekodiert."
        )
    return cleaned, cleaned_warnings


def prepare_document_chunks(*, file_name: str, content: bytes) -> tuple[list[dict[str, Any]], list[str]]:
    """Pure extraction/chunk preparation helper used by indexing and tests."""
    extracted = extract_document(file_name=file_name, content=content)
    prepared, warnings = _prepare_extracted_document(
        extracted=extracted,
        current_filename=Path(file_name).name,
        root_filename=Path(file_name).name,
    )
    return _remove_nul_characters(prepared, warnings)


def _processing_notes(prepared: list[dict[str, Any]]) -> list[str]:
    """Notes from the chunk metadata; a metadata dict shared by chunks counts once."""
    notes: list[str] = []
    seen: set[int] = set()
    for item in prepared:
        metadata = item.get("metadata") or {}
        if id(metadata) in seen:
            continue
        seen.add(id(metadata))
        notes.extend(metadata.get("processing_notes", []))
    return notes


PROCESSING_ERROR_LIMIT = 4000
WARNING_SEPARATOR = " | "
# Key in the metadata of chunk 0 that holds the full warning list (audit 3.10).
PROCESSING_WARNINGS_KEY = "processing_warnings"


def _hidden_warnings_note(hidden: int, total: int, *, shortened: bool = False) -> str:
    where = "unter „Verarbeitungswarnungen“ des Dokuments abrufbar."
    if hidden == 0:
        return f"… (Warnung gekürzt). Der vollständige Text ist {where}"
    noun = "weitere Warnung" if hidden == 1 else "weitere Warnungen"
    first = "; erste Warnung gekürzt" if shortened else ""
    return f"… und {hidden} {noun} (insgesamt {total}{first}). Die vollständige Liste ist {where}"


def visible_warning_text(warnings: list[str], limit: int = PROCESSING_ERROR_LIMIT) -> str | None:
    """Short text for documents.processing_error (audit 3.10).

    Lists whole warnings while they fit. If not all fit, it ends with a German
    note on how many further warnings exist and where the full list is.
    """
    if not warnings:
        return None
    full = WARNING_SEPARATOR.join(warnings)
    if len(full) <= limit:
        return full
    total = len(warnings)
    shown: list[str] = []
    length = 0
    for warning in warnings:
        added = len(warning) + (len(WARNING_SEPARATOR) if shown else 0)
        note = _hidden_warnings_note(total - len(shown) - 1, total)
        if length + added + len(WARNING_SEPARATOR) + len(note) > limit:
            break
        shown.append(warning)
        length += added
    if not shown:
        # Not even the first warning fits whole: shorten it, the note follows.
        note = _hidden_warnings_note(total - 1, total, shortened=True)
        room = limit - len(WARNING_SEPARATOR) - len(note)
        return warnings[0][:room] + WARNING_SEPARATOR + note
    return WARNING_SEPARATOR.join(shown) + WARNING_SEPARATOR + _hidden_warnings_note(total - len(shown), total)


def index_document(*, document: models.Document, db: Session) -> None:
    """Index one document and log each phase plus a "total" line (audit "Monitoring")."""
    document_id = document.id
    with timed_phase(document_id, "total") as total:
        partial = _index_document(document=document, db=db, document_id=document_id)
        total.outcome = "warning" if partial else "ok"


def _index_document(*, document: models.Document, db: Session, document_id: int) -> bool:
    """Returns True if the document was stored as Partial."""
    document.processing_status = "Extracting"
    document.embedding_status = "Processing"
    document.processing_error = None
    db.commit()
    try:
        with timed_phase(document_id, "download") as download:
            payload = download_object(document.storage_path)
            download.fields["bytes"] = len(payload)
        with timed_phase(document_id, "extraction") as extraction, collect_ocr(document_id):
            prepared, warnings = prepare_document_chunks(
                file_name=document.file_name,
                content=payload,
            )
            extraction.fields.update(chunks=len(prepared), warnings=len(warnings))
            if warnings:
                extraction.outcome = "warning"
        document.processing_status = "Chunking"
        db.commit()

        if not prepared:
            raise ValueError("Keine verwertbaren Textabschnitte gefunden.")

        document.processing_status = "Embedding"
        db.commit()
        with timed_phase(document_id, "embedding", chunks=len(prepared)):
            vectors = create_embeddings([item["content"] for item in prepared])

        db.query(models.DocumentChunk).filter(
            models.DocumentChunk.document_id == document.id
        ).delete(synchronize_session=False)

        for index, item in enumerate(prepared):
            metadata = item["metadata"]
            if index == 0 and warnings:
                # Full warning list; processing_error holds only a short text (audit 3.10).
                # A copy: chunks of one section share their metadata dict.
                metadata = {**(metadata or {}), PROCESSING_WARNINGS_KEY: list(warnings)}
            db.add(
                models.DocumentChunk(
                    document_id=document.id,
                    case_id=document.case_id,
                    chunk_index=index,
                    content=item["content"],
                    source_type=item["source_type"],
                    page_number=item["page_number"],
                    sheet_name=item["sheet_name"],
                    email_section=item["email_section"],
                    metadata_json=metadata,
                    token_count=item["token_count"],
                    embedding=vectors[index],
                    embedding_model=embedding_model(),
                )
            )

        # Only warnings make a document Partial; notes go to the log only
        # (and stay in the chunk metadata).
        document.processing_status = "Partial" if warnings else "Ready"
        document.embedding_status = "Ready"
        document.chunk_count = len(prepared)
        document.processed_at = utc_now()
        document.processing_error = visible_warning_text(warnings)
        # Counts only: the texts name attachments; they stay in the chunk metadata.
        if warnings:
            logger.warning(
                "Document %s indexed with %s warnings", document.id, len(warnings),
            )
        notes = _processing_notes(prepared)
        if notes:
            logger.info(
                "Document %s indexed with %s notes", document.id, len(notes),
            )
        db.commit()
        return bool(warnings)
    except Exception as exc:
        db.rollback()
        document.processing_status = "Failed"
        document.embedding_status = "Failed"
        # German text; English library details stay in the job and the log (audit 4.3).
        document.processing_error = classify_processing_failure(exc).message
        db.add(document)
        db.commit()
        raise
