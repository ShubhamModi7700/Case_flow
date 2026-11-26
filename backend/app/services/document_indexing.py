from __future__ import annotations

import os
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
from app.storage import download_object


MAX_ATTACHMENT_BYTES = int(os.getenv("MAX_ATTACHMENT_MB", "50")) * 1024 * 1024
MAX_ATTACHMENT_DEPTH = int(os.getenv("MAX_ATTACHMENT_DEPTH", "5"))
MAX_TOTAL_ATTACHMENT_BYTES = int(os.getenv("MAX_TOTAL_ATTACHMENT_MB", "250")) * 1024 * 1024
MAX_ATTACHMENT_COUNT = int(os.getenv("MAX_ATTACHMENT_COUNT", "200"))
SUPPORTED_ATTACHMENT_EXTENSIONS = {
    ".pdf", ".docx", ".xlsx", ".eml", ".msg", ".txt", ".csv", ".ics",
    ".png", ".jpg", ".jpeg", ".webp",
}
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}
DECORATIVE_IMAGE_WORDS = {
    "logo", "icon", "linkedin", "facebook", "instagram", "twitter",
    "signature", "email-signature", "profile", "avatar", "employee-photo",
}
MIN_OCR_IMAGE_BYTES = 15_000


def should_ocr_image_attachment(
    *, file_name: str, content: bytes, image_format: str | None = None
) -> bool:
    """Skip common email decoration while OCR-ing real image attachments.

    This is deliberately conservative for Outlook-style embedded images.
    PDFs are not filtered here; scanned PDFs keep using the existing PDF
    vision fallback in document_extraction.py. ``image_format`` is the
    detected format for names without an image extension.
    """
    name = Path(file_name).name.lower()
    extension = image_format or Path(name).suffix.lower()
    if extension not in IMAGE_EXTENSIONS:
        return False
    if not content or len(content) < MIN_OCR_IMAGE_BYTES:
        return False
    if any(word in name for word in DECORATIVE_IMAGE_WORDS):
        return False

    stem = Path(name).stem
    if stem.startswith("image") and stem[5:].isdigit():
        return False

    return True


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
    """
    prepared: list[dict[str, Any]] = []
    warnings: list[str] = []
    if budget is None:
        budget = {"count": 0, "bytes": 0}

    own_metadata = _document_level_metadata(extracted)
    warnings.extend(str(error) for error in own_metadata.get("attachment_errors", []))
    warning_prefix = f"Anhang {current_filename}: " if depth > 0 else ""
    warnings.extend(
        f"{warning_prefix}{warning}" for warning in own_metadata.get("extraction_warnings", [])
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
        return prepared, warnings

    if depth >= MAX_ATTACHMENT_DEPTH:
        warnings.append(
            f"Anhänge in {current_filename} wurden ab Tiefe {MAX_ATTACHMENT_DEPTH} nicht weiter verarbeitet."
        )
        return prepared, warnings

    for attachment in extracted.attachments:
        attachment_name = Path(attachment.file_name).name
        if attachment.embedded_image and len(attachment.content) < MIN_OCR_IMAGE_BYTES:
            # Small unnamed image referenced from the HTML body (signature
            # logo): decoration, listed in the email's "embedded_images"
            # metadata. No warning and no budget, as before audit 2.3.
            continue
        extension = Path(attachment_name).suffix.lower()
        # Names without a known extension: Content-Type and magic bytes (audit 2.4).
        document_format = detect_document_format(
            file_name=attachment_name,
            content=attachment.content,
            content_type=attachment.content_type,
        )
        if document_format == ".p7s":
            warnings.append(f"Anhang {attachment_name}: Signaturdatei wird nicht als Text indexiert.")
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
        if budget["count"] >= MAX_ATTACHMENT_COUNT or budget["bytes"] + attachment_size > MAX_TOTAL_ATTACHMENT_BYTES:
            warnings.append(
                f"Anhang {attachment_name}: Gesamtlimit für Anzahl oder Datenmenge erreicht."
            )
            continue
        budget["count"] += 1
        budget["bytes"] += attachment_size

        if document_format in IMAGE_EXTENSIONS and not should_ocr_image_attachment(
            file_name=attachment_name,
            content=attachment.content,
            image_format=document_format,
        ):
            warnings.append(f"Anhang {attachment_name}: als dekoratives oder zu kleines Bild von OCR ausgenommen.")
            continue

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

    return prepared, warnings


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


def index_document(*, document: models.Document, db: Session) -> None:
    document.processing_status = "Extracting"
    document.embedding_status = "Processing"
    document.processing_error = None
    db.commit()
    try:
        payload = download_object(document.storage_path)
        prepared, warnings = prepare_document_chunks(
            file_name=document.file_name,
            content=payload,
        )
        document.processing_status = "Chunking"
        db.commit()

        if not prepared:
            raise ValueError("Keine verwertbaren Textabschnitte gefunden.")

        document.processing_status = "Embedding"
        db.commit()
        vectors = create_embeddings([item["content"] for item in prepared])

        db.query(models.DocumentChunk).filter(
            models.DocumentChunk.document_id == document.id
        ).delete(synchronize_session=False)

        for index, item in enumerate(prepared):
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
                    metadata_json=item["metadata"],
                    token_count=item["token_count"],
                    embedding=vectors[index],
                    embedding_model=embedding_model(),
                )
            )

        document.processing_status = "Partial" if warnings else "Ready"
        document.embedding_status = "Ready"
        document.chunk_count = len(prepared)
        document.processed_at = utc_now()
        document.processing_error = " | ".join(warnings)[:4000] if warnings else None
        if warnings:
            import logging
            logging.getLogger(__name__).warning(
                "Document %s indexed with attachment warnings: %s",
                document.id, " | ".join(warnings[:20]),
            )
        db.commit()
    except Exception as exc:
        db.rollback()
        document.processing_status = "Failed"
        document.embedding_status = "Failed"
        document.processing_error = str(exc)
        db.add(document)
        db.commit()
        raise
