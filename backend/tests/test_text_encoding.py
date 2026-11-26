"""Regression tests for audit findings 1.6 and 3.6 (audit tests Q1-07, Q3-04).

1.6: ``_decode_text_attachment`` tried utf-8-sig, utf-8, cp1252, latin-1.
UTF-16 text was decoded as cp1252 (or, if pure ASCII without BOM, as
UTF-8) without error, which produced NUL characters and no warning (Q1-07).

3.6: PostgreSQL rejects NUL in text and JSONB, so the whole document failed
with "A string literal cannot contain NUL (0x00) characters." (Q3-04).

Fix: encoding detection via BOM plus a UTF-16 heuristic, NUL removal with a
German warning at decode level, and a central NUL guard in
``prepare_document_chunks`` for every path that does not use the decoder
(EML/MSG bodies and headers, attachment names, PDF text).

In-memory SQLite accepts NUL, so a ``before_cursor_execute`` listener
rejects NUL in bound parameters the way PostgreSQL does. Storage and
embeddings are mocked; no OpenAI call is made.
"""

import base64
from email.message import EmailMessage
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.database import Base
from app.services import document_extraction, document_indexing
from app.services.document_extraction import _decode_text_attachment
from app.services.document_indexing import _remove_nul_characters, prepare_document_chunks


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


MARKER_TEXT = "MK_E15_UTF16 Prüfvermerk Zeugin Müller"
POSTGRES_NUL_ERROR = "A string literal cannot contain NUL (0x00) characters."
DECODE_NUL_WARNING = "NUL-Zeichen wurden entfernt"
GUARD_NUL_WARNING = "NUL-Zeichen wurden vor dem Speichern aus Text und Metadaten entfernt"


# --- 1.6: decoding ----------------------------------------------------------------


@pytest.mark.parametrize(
    "encoded",
    [
        pytest.param(b"\xef\xbb\xbf" + MARKER_TEXT.encode("utf-8"), id="utf-8-bom"),
        pytest.param(MARKER_TEXT.encode("utf-16"), id="utf-16-native-bom"),
        pytest.param(b"\xff\xfe" + MARKER_TEXT.encode("utf-16-le"), id="utf-16-le-bom"),
        pytest.param(b"\xfe\xff" + MARKER_TEXT.encode("utf-16-be"), id="utf-16-be-bom"),
        pytest.param(b"\xff\xfe\x00\x00" + MARKER_TEXT.encode("utf-32-le"), id="utf-32-le-bom"),
        pytest.param(b"\x00\x00\xfe\xff" + MARKER_TEXT.encode("utf-32-be"), id="utf-32-be-bom"),
        pytest.param(MARKER_TEXT.encode("utf-16-le"), id="utf-16-le-no-bom"),
        pytest.param(MARKER_TEXT.encode("utf-16-be"), id="utf-16-be-no-bom"),
    ],
)
def test_unicode_text_is_decoded_without_nul_or_warning(encoded):
    text, warnings = _decode_text_attachment(encoded)

    assert text == MARKER_TEXT
    assert "\x00" not in text
    assert warnings == []


@pytest.mark.parametrize("encoding", ["utf-16-le", "utf-16-be"])
def test_ascii_only_utf16_without_bom_is_not_taken_for_utf8(encoding):
    # Pure-ASCII UTF-16 is valid UTF-8; the old chain returned 'A\x00S\x00...'.
    text, warnings = _decode_text_attachment("ASCII only".encode(encoding))

    assert text == "ASCII only"
    assert warnings == []


def test_literal_nul_characters_are_removed_with_warning():
    text, warnings = _decode_text_attachment(b"Vermerk\x00 zur\x00\x00 Zeugin")

    assert text == "Vermerk zur Zeugin"
    assert len(warnings) == 1
    assert warnings[0].startswith(f"3 {DECODE_NUL_WARNING}")


def test_truncated_utf16_with_bom_warns_about_replacement_characters():
    content = b"\xff\xfe" + MARKER_TEXT.encode("utf-16-le") + b"\x41"  # odd length

    text, warnings = _decode_text_attachment(content)

    assert text.startswith(MARKER_TEXT)
    assert "\x00" not in text
    assert len(warnings) == 1
    assert "1 Zeichen wurden durch Ersatzzeichen" in warnings[0]


@pytest.mark.parametrize(
    "content, expected",
    [
        ("Prüfung der Unterlagen".encode("utf-8"), "Prüfung der Unterlagen"),
        ("Prüfung der Unterlagen".encode("cp1252"), "Prüfung der Unterlagen"),
        (b"Betrag \x80 100", "Betrag € 100"),
    ],
)
def test_existing_single_byte_and_utf8_decoding_is_unchanged(content, expected):
    # Guard: same decoded text as before the fix (only the return type changed).
    text, warnings = _decode_text_attachment(content)

    assert text == expected
    assert warnings == []


# --- Q1-07: UTF-16 attachment in an e-mail ------------------------------------------


def _email_with_text_attachment(attachment: bytes, *, name: str = "vermerk.txt") -> bytes:
    message = EmailMessage()
    message["From"] = "kanzlei@example.test"
    message["To"] = "empfaenger@example.test"
    message["Subject"] = "E15 UTF-16-Anhang"
    message["Date"] = "Tue, 24 Nov 2026 10:00:00 +0100"
    message.set_content("MK_E15_BODY Anbei der Vermerk.")
    message.add_attachment(attachment, maintype="text", subtype="plain", filename=name)
    return message.as_bytes()


def test_q1_07_utf16_text_attachment_is_readable_after_extraction():
    payload = _email_with_text_attachment(MARKER_TEXT.encode("utf-16"))

    prepared, warnings = prepare_document_chunks(file_name="q2_e15_utf16_txt.eml", content=payload)

    attachment_chunks = [item for item in prepared if item["metadata"].get("attachment_filename") == "vermerk.txt"]
    assert len(attachment_chunks) == 1
    assert MARKER_TEXT in attachment_chunks[0]["content"]
    assert all("\x00" not in item["content"] for item in prepared)
    assert warnings == []


def test_nul_in_text_attachment_is_warned_once_not_twice():
    payload = _email_with_text_attachment(b"Vermerk\x00\x00 zur Zeugin")

    prepared, warnings = prepare_document_chunks(file_name="mail.eml", content=payload)

    assert warnings == [
        f"Anhang vermerk.txt: 2 {DECODE_NUL_WARNING}; der Text ist möglicherweise "
        "falsch dekodiert oder unvollständig."
    ]
    assert not any(GUARD_NUL_WARNING in warning for warning in warnings)
    assert any("Vermerk zur Zeugin" in item["content"] for item in prepared)


# --- Central NUL guard (unit) ------------------------------------------------------


def test_guard_cleans_nested_metadata_and_counts_shared_metadata_once():
    shared = {"subject": "Bet\x00reff", "attachment_errors": ["a\x00", {"name": "x\x00y"}]}
    prepared = [
        {"content": "Teil 1\x00", "sheet_name": None, "metadata": shared},
        {"content": "Teil 2", "sheet_name": "Bla\x00tt", "metadata": shared},
    ]

    cleaned, warnings = _remove_nul_characters(prepared, ["Anhang a\x00.zip: Format .zip"])

    assert [item["content"] for item in cleaned] == ["Teil 1", "Teil 2"]
    assert cleaned[1]["sheet_name"] == "Blatt"
    assert cleaned[0]["metadata"] == {
        "subject": "Betreff", "attachment_errors": ["a", {"name": "xy"}],
    }
    assert cleaned[0]["metadata"] is cleaned[1]["metadata"]
    # 1 content + 1 sheet name + 3 in the shared metadata (counted once).
    assert warnings == [
        "Anhang a.zip: Format .zip",
        f"5 {GUARD_NUL_WARNING}; betroffene Inhalte sind möglicherweise fehlerhaft dekodiert.",
    ]


def test_guard_leaves_clean_input_alone_and_drops_chunks_that_become_empty():
    prepared = [
        {"content": "sauber", "sheet_name": None, "metadata": {"a": 1}},
        {"content": "\x00\x00", "sheet_name": None, "metadata": {}},
    ]

    cleaned, warnings = _remove_nul_characters(prepared[:1], [])
    assert cleaned == prepared[:1]
    assert warnings == []

    cleaned, warnings = _remove_nul_characters(prepared, [])
    assert [item["content"] for item in cleaned] == ["sauber"]
    assert len(warnings) == 1 and warnings[0].startswith(f"2 {GUARD_NUL_WARNING}")


# --- Q3-04: storing documents (SQLite with PostgreSQL's NUL rule) -------------------


def _bound_values(parameters):
    # Single row, executemany rows or a flat insertmanyvalues batch.
    if isinstance(parameters, dict):
        parameters = list(parameters.values())
    if isinstance(parameters, (list, tuple)):
        for value in parameters:
            yield from _bound_values(value)
    else:
        yield parameters


def _reject_nul_like_postgres(conn, cursor, statement, parameters, context, executemany):
    for value in _bound_values(parameters):
        # Text columns reject "\x00"; JSON is serialised first, so JSONB sees "\u0000".
        if isinstance(value, str) and ("\x00" in value or "\\u0000" in value):
            raise ValueError(POSTGRES_NUL_ERROR)


@pytest.fixture
def factory():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(
        engine, tables=[models.Case.__table__, models.Document.__table__, models.DocumentChunk.__table__]
    )
    event.listen(engine, "before_cursor_execute", _reject_nul_like_postgres)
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


def _index(factory, *, file_name: str):
    with factory() as db:
        db.add(models.Document(
            id=1, file_name=file_name, storage_path=f"documents/{file_name}",
            content_type="application/octet-stream", file_size=100,
            processing_status="Pending", embedding_status="Pending", chunk_count=0,
        ))
        db.commit()
        document = db.get(models.Document, 1)
        document_indexing.index_document(document=document, db=db)
    with factory() as db:
        document = db.get(models.Document, 1)
        chunks = [
            row.content
            for row in db.query(models.DocumentChunk).filter_by(document_id=1).order_by(models.DocumentChunk.chunk_index)
        ]
        return document, chunks


def test_q3_04_email_with_utf16_attachment_is_stored_not_failed(factory, storage):
    storage.payload = _email_with_text_attachment(MARKER_TEXT.encode("utf-16"))

    document, chunks = _index(factory, file_name="q2_e15_utf16_txt.eml")

    assert document.processing_status == "Ready", document.processing_error
    assert document.processing_error is None
    assert document.chunk_count == len(chunks) == 2
    assert any("MK_E15_BODY" in chunk for chunk in chunks)
    assert any(MARKER_TEXT in chunk for chunk in chunks)


def test_q3_04_email_with_nul_text_attachment_is_stored_as_partial(factory, storage):
    storage.payload = _email_with_text_attachment(b"MK_NUL_TXT Vermerk\x00 zur Zeugin")

    document, chunks = _index(factory, file_name="mail.eml")

    assert document.processing_status == "Partial"
    assert document.processing_error.startswith(f"Anhang vermerk.txt: 1 {DECODE_NUL_WARNING}")
    assert GUARD_NUL_WARNING not in document.processing_error
    assert any("MK_NUL_TXT Vermerk zur Zeugin" in chunk for chunk in chunks)


def test_nul_in_email_body_and_header_is_stored_as_partial(factory, storage):
    # The body is decoded by the email package, not by _decode_text_attachment
    # (finding 2.6, unchanged); only the central guard catches it.
    body = base64.b64encode("MK_NUL_BODY Vermerk\x00\x00 zur Zeugin".encode()).decode()
    subject = "=?utf-8?b?" + base64.b64encode("Betreff\x00MK".encode()).decode() + "?="
    storage.payload = (
        "From: a@example.test\r\nTo: b@example.test\r\n"
        f"Subject: {subject}\r\nDate: Tue, 24 Nov 2026 10:00:00 +0100\r\n"
        "MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n"
        f"Content-Transfer-Encoding: base64\r\n\r\n{body}\r\n"
    ).encode()

    document, chunks = _index(factory, file_name="mail.eml")

    assert document.processing_status == "Partial", document.processing_error
    # 2 in the body, the subject once in the chunk text and once in the metadata.
    assert document.processing_error == (
        f"4 {GUARD_NUL_WARNING}; betroffene Inhalte sind möglicherweise fehlerhaft dekodiert."
    )
    assert chunks and "MK_NUL_BODY Vermerk zur Zeugin" in chunks[0]
    assert "Betreff: BetreffMK" in chunks[0]


def test_nul_in_pdf_text_layer_is_stored_as_partial(factory, storage, monkeypatch):
    page_text = "MK_PDF_NUL Seite eins mit\x00 Textlayer und genug Zeichen fuer keine OCR."

    class FakeReader:
        def __init__(self, stream):
            self.pages = [SimpleNamespace(extract_text=lambda: page_text)]

    def no_vision(*args, **kwargs):
        raise AssertionError("Vision-OCR must not be called for a text PDF")

    monkeypatch.setattr(document_extraction, "PdfReader", FakeReader)
    monkeypatch.setattr(document_extraction, "extract_scanned_pdf_with_openai", no_vision)
    storage.payload = b"%PDF-1.7 fake"

    document, chunks = _index(factory, file_name="scan.pdf")

    assert document.processing_status == "Partial", document.processing_error
    assert document.processing_error.startswith(f"1 {GUARD_NUL_WARNING}")
    assert chunks == [page_text.replace("\x00", "")]
