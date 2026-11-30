"""Regression tests for audit findings 2.7 and 2.8 (audit tests Q2-15, Q2-16)
and the split of indexing messages into warnings and notes.

2.7: images named "image<digits>" were skipped by name, also a real 127 KB
scan attached as image001.png (Q2-15). Images are now decided by pixel size
(read from the file header), byte size and whether the HTML body references
them via "cid:"; never by name.

2.8: the attachment count budget was charged before the image filter, so ten
skipped logos took the place of five real text attachments (Q2-16). The
budget is now charged only for attachments that are processed.

Warnings vs. notes: only warnings (content may be missing or wrong) make a
document Partial and go into processing_error. Notes (nothing of value lost:
logo or signature file skipped) are kept in the chunk metadata
("processing_notes") and in the log.
"""

import logging
import struct
from email.message import EmailMessage
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.database import Base
from app.services import document_extraction, document_indexing
from app.services.document_indexing import prepare_document_chunks


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


FIXTURES = Path(__file__).parent / "fixtures" / "audit"
E10 = "q2_e10_image001_real_scan.eml"
E12 = "q2_e12_budget_logos.eml"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"
INDEXING_LOGGER = "app.services.document_indexing"


def _fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def _png(width: int, height: int, size: int) -> bytes:
    """PNG header with the given dimensions, padded to ``size`` bytes."""
    header = (
        PNG_MAGIC
        + struct.pack(">I", 13) + b"IHDR"
        + struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
        + b"\x00" * 4
    )
    return header + b"\x00" * max(0, size - len(header))


def _jpeg(width: int, height: int, *, sof: int = 0xC0) -> bytes:
    app0 = b"\xff\xe0" + struct.pack(">H", 16) + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    frame = bytes([0xFF, sof]) + struct.pack(">HBHHB", 11, 8, height, width, 1) + b"\x01\x11\x00"
    return b"\xff\xd8" + app0 + frame + b"\xff\xd9"


def _webp(chunk: bytes, data: bytes) -> bytes:
    body = b"WEBP" + chunk + struct.pack("<I", len(data)) + data
    return b"RIFF" + struct.pack("<I", len(body)) + body


def _text(prepared) -> str:
    return "\n".join(item["content"] for item in prepared)


def _mail_notes(prepared) -> list[str]:
    mail_chunk = next(item for item in prepared if not item["metadata"]["is_attachment"])
    return mail_chunk["metadata"].get("processing_notes", [])


@pytest.fixture
def ocr():
    """No real OpenAI call; OCR returns a marker, scanned-PDF vision must not run."""
    with patch(
        "app.services.document_extraction.extract_image_with_openai",
        return_value="MK_OCR_TEXT Bildinhalt",
    ) as image_ocr, patch(
        "app.services.document_extraction.extract_scanned_pdf_with_openai"
    ) as vision:
        yield image_ocr
        vision.assert_not_called()


# ---- Audit regressions ----


def test_q2_15_image001_with_real_content_is_ocr_indexed(ocr):
    prepared, warnings = prepare_document_chunks(file_name=E10, content=_fixture(E10))

    assert warnings == []
    assert _mail_notes(prepared) == []
    assert sorted(call.kwargs["file_name"] for call in ocr.call_args_list) == [
        "Schadensfoto.png", "image001.png",
    ]
    for name in ("image001.png", "Schadensfoto.png"):
        chunks = [
            item for item in prepared
            if item["metadata"].get("attachment_filename") == name
        ]
        assert chunks and chunks[0]["source_type"] == "image_ocr"
        assert "MK_OCR_TEXT" in _text(chunks)
    assert "MK_E10_BODY" in _text(prepared)


def test_q2_16_skipped_logos_do_not_use_the_attachment_budget(ocr):
    prepared, warnings = prepare_document_chunks(file_name=E12, content=_fixture(E12))

    assert warnings == []
    text = _text(prepared)
    missing = [f"MK_E12_TXT{number:03d}" for number in range(1, 196) if f"MK_E12_TXT{number:03d}" not in text]
    assert missing == []
    ocr.assert_not_called()
    assert _mail_notes(prepared) == [
        f"Anhang logo{number}.png: Bild nicht per OCR verarbeitet (zu klein, 40×40 px)."
        for number in range(10)
    ]


# ---- Notes do not make a document Partial ----


@pytest.fixture
def factory():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(
        engine, tables=[models.Case.__table__, models.Document.__table__, models.DocumentChunk.__table__]
    )
    yield sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    engine.dispose()


@pytest.fixture
def storage(monkeypatch):
    files = SimpleNamespace(payload=b"")
    monkeypatch.setattr(document_indexing, "download_object", lambda path: files.payload)
    monkeypatch.setattr(
        document_indexing, "create_embeddings", lambda texts: [[0.0] * 1536 for _ in texts]
    )
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    return files


def _outlook_mail_with_signature_logo_and_smime() -> bytes:
    message = EmailMessage()
    message["From"] = "kanzlei@example.test"
    message["To"] = "empfaenger@example.test"
    message["Subject"] = "Signierte Mail mit Logo"
    message.set_content("MK_NOTES_BODY Anbei unsere Stellungnahme.")
    message.add_alternative(
        "<html><body><p>MK_NOTES_BODY Anbei unsere Stellungnahme.</p>"
        '<img src="cid:image001.png@01DB3F2A.5C1E0B70"></body></html>',
        subtype="html",
    )
    html_part = message.get_payload()[1]
    # Outlook names its inline images image001.png; 400×150 px, 20 KB: a
    # medium-sized logo that only the "cid:" rule keeps away from OCR.
    html_part.add_related(
        _png(400, 150, 20_000), maintype="image", subtype="png",
        cid="<image001.png@01DB3F2A.5C1E0B70>", filename="image001.png",
    )
    message.add_attachment(
        b"0\x82\x01\x00" + b"\x01" * 64,
        maintype="application", subtype="pkcs7-signature", filename="smime.p7s",
    )
    return message.as_bytes()


def test_email_with_only_notes_is_ready_without_processing_error(factory, storage, ocr, caplog):
    storage.payload = _outlook_mail_with_signature_logo_and_smime()
    with factory() as db:
        db.add(models.Document(
            id=1, file_name="signiert.eml", storage_path="documents/signiert.eml",
            content_type="message/rfc822", file_size=100,
            processing_status="Pending", embedding_status="Pending", chunk_count=0,
        ))
        db.commit()
        with caplog.at_level(logging.INFO, logger=INDEXING_LOGGER):
            document_indexing.index_document(document=db.get(models.Document, 1), db=db)

    expected_notes = [
        "Anhang image001.png: Bild nicht per OCR verarbeitet "
        "(im E-Mail-Text eingebettet, 400×150 px, vermutlich Logo oder Signatur).",
        "Anhang smime.p7s: Signaturdatei wird nicht als Text indexiert.",
    ]
    with factory() as db:
        document = db.get(models.Document, 1)
        chunks = db.query(models.DocumentChunk).filter_by(document_id=1).all()
        assert document.processing_status == "Ready", document.processing_error
        assert document.processing_error is None
        assert chunks and all(chunk.metadata_json["processing_notes"] == expected_notes for chunk in chunks)
        assert "MK_NOTES_BODY" in chunks[0].content
    ocr.assert_not_called()
    note_logs = [
        record.getMessage() for record in caplog.records
        if record.name == INDEXING_LOGGER and record.levelno == logging.INFO
    ]
    # The log line counts the notes; the texts name attachments and stay in
    # the chunk metadata only (log privacy, see tests/test_log_privacy.py).
    assert note_logs == ["Document 1 indexed with 2 notes"]
    assert not [
        record for record in caplog.records
        if record.name == INDEXING_LOGGER and record.levelno >= logging.WARNING
    ]


def test_warning_still_makes_the_document_partial_next_to_a_note(ocr):
    message = EmailMessage()
    message["From"] = "kanzlei@example.test"
    message["Subject"] = "Gemischt"
    message.set_content("MK_MIXED_BODY")
    message.add_attachment(b"PK\x03\x04 kein office", maintype="application", subtype="zip", filename="akte.zip")
    message.add_attachment(_png(40, 40, 200), maintype="image", subtype="png", filename="icon.png")

    prepared, warnings = prepare_document_chunks(file_name="gemischt.eml", content=message.as_bytes())

    assert warnings == ["Anhang akte.zip: Format .zip wird nicht indexiert."]
    assert _mail_notes(prepared) == [
        "Anhang icon.png: Bild nicht per OCR verarbeitet (zu klein, 40×40 px)."
    ]


def test_notes_of_a_forwarded_message_stay_on_its_own_chunks(ocr):
    inner = EmailMessage()
    inner["From"] = "mandant@example.test"
    inner["Subject"] = "Innen"
    inner.set_content("MK_INNER_BODY")
    inner.add_attachment(_png(16, 16, 100), maintype="image", subtype="png", filename="pixel.png")
    outer = EmailMessage()
    outer["From"] = "kanzlei@example.test"
    outer["Subject"] = "Aussen"
    outer.set_content("MK_OUTER_BODY")
    outer.add_attachment(inner)

    prepared, warnings = prepare_document_chunks(file_name="aussen.eml", content=outer.as_bytes())

    assert warnings == []
    assert _mail_notes(prepared) == []
    inner_chunk = next(item for item in prepared if "MK_INNER_BODY" in item["content"])
    assert inner_chunk["metadata"]["processing_notes"] == [
        "Anhang pixel.png: Bild nicht per OCR verarbeitet (zu klein, 16×16 px)."
    ]


def test_screenshot_pasted_into_the_body_is_ocr_indexed(ocr):
    # 700×450 px is below LARGE_IMAGE_PIXELS; it was skipped as a logo before
    # and the document still ended as Ready.
    message = EmailMessage()
    message["From"] = "mandant@example.test"
    message["Subject"] = "Fehlermeldung"
    message.set_content("MK_SCREENSHOT_BODY Siehe Screenshot.")
    message.add_alternative(
        '<p>MK_SCREENSHOT_BODY Siehe Screenshot.</p><img src="cid:image001.png@01DB">',
        subtype="html",
    )
    message.get_payload()[1].add_related(
        _png(700, 450, 40_000), maintype="image", subtype="png",
        cid="<image001.png@01DB>", filename="image001.png",
    )

    prepared, warnings = prepare_document_chunks(file_name="screenshot.eml", content=message.as_bytes())

    assert warnings == []
    assert _mail_notes(prepared) == []
    assert [call.kwargs["file_name"] for call in ocr.call_args_list] == ["image001.png"]
    chunks = [item for item in prepared if item["metadata"].get("attachment_filename") == "image001.png"]
    assert chunks and chunks[0]["source_type"] == "image_ocr"
    assert "MK_OCR_TEXT" in _text(chunks)


# ---- Image decision by size and cid (2.7) ----


@pytest.mark.parametrize(
    ("content", "embedded", "expected"),
    [
        (_png(40, 40, 132), False, "zu klein, 40×40 px"),
        (_png(1200, 80, 50_000), False, "zu klein, 1200×80 px"),
        (_png(1280, 800, 60_000), True, None),  # screenshot pasted into the body
        (_png(1240, 1754, 10_000), False, None),  # 1-bit A4 scan, few bytes
        (_png(300, 100, 12_000), True, "zu klein, 300×100 px"),  # signature logo
        (_png(600, 200, 45_000), True, "im E-Mail-Text eingebettet, 600×200 px, vermutlich Logo oder Signatur"),
        (_png(800, 249, 30_000), True, "im E-Mail-Text eingebettet, 800×249 px, vermutlich Logo oder Signatur"),
        (_png(800, 250, 30_000), True, None),  # short side at the limit: OCR
        (_png(700, 450, 40_000), True, None),  # screenshot pasted into the body
        (_png(400, 800, 40_000), True, None),  # phone screenshot pasted into the body
        (_png(700, 450, 8_000), True, None),  # flat screenshot: no byte rule for cid images
        (_png(600, 400, 30_000), False, None),
        (_png(400, 150, 8_000), False, "klein, 400×150 px, 8000 Bytes"),
        (PNG_MAGIC + b"\x00" * 20_000, True, None),  # header unreadable: byte rule
        (b"x" * 2_000, False, "2000 Bytes, Abmessungen nicht lesbar"),
    ],
    ids=[
        "tiny", "thin-banner", "large-cid-screenshot", "large-scan-few-bytes",
        "cid-signature-logo", "medium-cid-logo", "medium-cid-short-side-below-limit",
        "medium-cid-short-side-at-limit", "medium-cid-pasted-screenshot",
        "medium-cid-phone-screenshot", "medium-cid-screenshot-few-bytes",
        "medium-attachment", "medium-attachment-few-bytes",
        "unknown-dims-large", "unknown-dims-small",
    ],
)
def test_image_ocr_skip_reason(content, embedded, expected):
    assert document_indexing.image_ocr_skip_reason(content=content, embedded=embedded) == expected


def test_named_cid_image_is_flagged_embedded_and_plain_attachment_is_not():
    message = EmailMessage()
    message["From"] = "kanzlei@example.test"
    message.set_content("MK_BODY")
    message.add_alternative('<p>MK_BODY</p><img src="cid:image001.png@01DB">', subtype="html")
    message.get_payload()[1].add_related(
        _png(200, 60, 3_000), maintype="image", subtype="png",
        cid="<image001.png@01DB>", filename="image001.png",
    )
    message.add_attachment(_png(200, 60, 3_000), maintype="image", subtype="png", filename="image002.png")

    extracted = document_extraction.extract_eml(message.as_bytes())

    flags = {attachment.file_name: attachment.embedded_image for attachment in extracted.attachments}
    assert flags == {"image001.png": True, "image002.png": False}
    # Listing unchanged: named inline images stay in "Anhänge".
    assert extracted.metadata["attachments"] == ["image001.png", "image002.png"]


@pytest.mark.parametrize(
    ("content", "expected"),
    [
        (_png(1240, 600, 100), (1240, 600)),
        (_jpeg(1024, 768), (1024, 768)),
        (_jpeg(640, 480, sof=0xC2), (640, 480)),  # progressive
        (_webp(b"VP8 ", b"\x00\x00\x00\x9d\x01\x2a" + struct.pack("<HH", 800, 600) + b"\x00" * 8), (800, 600)),
        (_webp(b"VP8L", b"\x2f" + ((300 - 1) | ((200 - 1) << 14)).to_bytes(4, "little") + b"\x00" * 8), (300, 200)),
        (_webp(b"VP8X", b"\x00" * 4 + (2000 - 1).to_bytes(3, "little") + (1500 - 1).to_bytes(3, "little")), (2000, 1500)),
        (_png(1240, 600, 100)[:20], None),  # truncated
        (_jpeg(1024, 768)[:12], None),  # truncated before the frame header
        (PNG_MAGIC + b"\x00" * 100, None),  # no IHDR
        (b"GIF89a\x10\x00\x10\x00", None),  # not a supported image format
    ],
    ids=[
        "png", "jpeg", "jpeg-progressive", "webp-vp8", "webp-vp8l", "webp-vp8x",
        "png-truncated", "jpeg-truncated", "png-without-ihdr", "gif",
    ],
)
def test_image_dimensions_from_header(content, expected):
    assert document_indexing._image_dimensions(content) == expected


# ---- MSG: "cid:" check against the HTML body (best effort) ----


class _FakeMsg:
    html_body: object = None

    def __init__(self, stream):
        self.sender = "kanzlei@example.test"
        self.to = "empfaenger@example.test"
        self.subject = "MSG mit Logo"
        self.date = None
        self.body = "MK_MSG_BODY"
        self.attachments = [
            SimpleNamespace(longFilename="image001.png", data=_png(200, 60, 3_000),
                            mimetype="image/png", cid="image001.png@01DB"),
            SimpleNamespace(longFilename="Gutachten.png", data=_png(200, 60, 3_000),
                            mimetype="image/png", cid=None),
        ]

    @property
    def htmlBody(self):
        if isinstance(self.html_body, Exception):
            raise self.html_body
        return self.html_body

    def close(self):
        pass


def _msg_flags(monkeypatch, html_body) -> dict[str, bool]:
    fake = type("FakeMsg", (_FakeMsg,), {"html_body": html_body})
    monkeypatch.setattr(document_extraction, "extract_msg", SimpleNamespace(Message=fake))
    extracted = document_extraction.extract_msg_document(b"fake msg")
    return {attachment.file_name: attachment.embedded_image for attachment in extracted.attachments}


def test_msg_attachment_referenced_from_html_body_is_embedded(monkeypatch):
    html = b'<html><body>MK_MSG_BODY<img src="cid:image001.png@01DB"></body></html>'

    assert _msg_flags(monkeypatch, html) == {"image001.png": True, "Gutachten.png": False}


def test_msg_unreadable_html_body_falls_back_to_size_rules(monkeypatch):
    assert _msg_flags(monkeypatch, ValueError("RTF kaputt")) == {
        "image001.png": False, "Gutachten.png": False,
    }
