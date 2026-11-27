"""Regression tests for audit finding 3.10 (audit test Q3-12).

``index_document`` stored ``" | ".join(warnings)[:4000]`` in
``documents.processing_error``. With 300 unsupported attachments only 56
warnings survived, and nothing said that the others were missing.

Fix: processing_error stays a short visible text of whole warnings. If not
all fit, it ends with a German note that names how many further warnings
exist and where the full list is. The full list is stored in the JSONB
metadata of chunk 0 (no schema change) and served by
``GET /documents/{id}/processing-warnings``.

In-memory SQLite; storage and embeddings are mocked. No network, no real DB.
"""

import re
from email.message import EmailMessage
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.auth import get_current_user
from app.database import Base, get_db
from app.routes import documents
from app.services import document_indexing


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


LIMIT = 4000
ATTACHMENTS = 300
NOTE = re.compile(
    r"… und (\d+) weitere Warnung(?:en)? \(insgesamt (\d+)(; erste Warnung gekürzt)?\)\. "
    r"Die vollständige Liste ist unter „Verarbeitungswarnungen“ des Dokuments abrufbar\.$"
)


def _attachment_name(index: int) -> str:
    return f"anlage_{index:03d}_unbekanntes_format.xyz"


def _email(count: int) -> bytes:
    message = EmailMessage()
    message["From"] = "kanzlei@example.test"
    message["To"] = "empfaenger@example.test"
    message["Subject"] = "Q3-12 viele Anhänge"
    message["Date"] = "Tue, 24 Nov 2026 10:00:00 +0100"
    message.set_content("MK_Q3_12_BODY Anbei die Unterlagen.")
    for index in range(count):
        message.add_attachment(
            b"opaque binary content", maintype="application", subtype="octet-stream",
            filename=_attachment_name(index),
        )
    return message.as_bytes()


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


def _index(factory, storage, *, count: int, case_id=None):
    storage.payload = _email(count)
    with factory() as db:
        if case_id is not None:
            db.add(models.Case(id=case_id, title="Testfall", category="Legal"))
        db.add(models.Document(
            id=1, case_id=case_id, file_name="q3_12.eml", storage_path="documents/q3_12.eml",
            content_type="message/rfc822", file_size=100,
            processing_status="Pending", embedding_status="Pending", chunk_count=0,
        ))
        db.commit()
        document_indexing.index_document(document=db.get(models.Document, 1), db=db)
    with factory() as db:
        document = db.get(models.Document, 1)
        chunks = db.query(models.DocumentChunk).filter_by(document_id=1).order_by(
            models.DocumentChunk.chunk_index
        ).all()
        return document, [chunk.metadata_json for chunk in chunks]


def _client(factory, role: str) -> TestClient:
    app = FastAPI()
    app.include_router(documents.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: models.User(id=1, role=role, is_active=True)
    return TestClient(app, raise_server_exceptions=False)


def test_q3_12_all_300_warnings_stay_available_and_the_text_says_how_many_are_hidden(factory, storage):
    document, metadata = _index(factory, storage, count=ATTACHMENTS)

    assert document.processing_status == "Partial"
    text = document.processing_error
    assert len(text) <= LIMIT

    # The visible text ends with the German note; its count matches what is left out.
    match = NOTE.search(text)
    assert match, text[-300:]
    hidden, total = int(match.group(1)), int(match.group(2))
    assert total == ATTACHMENTS
    shown = [name for name in map(_attachment_name, range(ATTACHMENTS)) if name in text]
    assert shown, "the visible text still lists the first warnings"
    assert hidden == ATTACHMENTS - len(shown)
    assert hidden > 0
    # Only whole warnings are shown.
    assert all(f"Anhang {name}: Format .xyz wird nicht indexiert." in text for name in shown)

    # Every warning is stored, once, in the metadata of chunk 0 only.
    stored = metadata[0][document_indexing.PROCESSING_WARNINGS_KEY]
    assert len(stored) == ATTACHMENTS
    for index in range(ATTACHMENTS):
        assert f"Anhang {_attachment_name(index)}: Format .xyz wird nicht indexiert." in stored
    assert all(document_indexing.PROCESSING_WARNINGS_KEY not in item for item in metadata[1:])


def test_few_warnings_keep_the_old_visible_text_without_note(factory, storage):
    document, metadata = _index(factory, storage, count=2)

    assert document.processing_status == "Partial"
    assert document.processing_error == (
        f"Anhang {_attachment_name(0)}: Format .xyz wird nicht indexiert. | "
        f"Anhang {_attachment_name(1)}: Format .xyz wird nicht indexiert."
    )
    assert "weitere Warnung" not in document.processing_error
    assert len(metadata[0][document_indexing.PROCESSING_WARNINGS_KEY]) == 2


def test_single_overlong_warning_is_shortened_with_note():
    long_warning = "Anhang riesig.bin: " + "x" * 5000
    text = document_indexing.visible_warning_text([long_warning, "Anhang b.xyz: Format .xyz wird nicht indexiert."])
    assert len(text) <= LIMIT
    assert text.startswith("Anhang riesig.bin: xxx")
    match = NOTE.search(text)
    assert match, text[-200:]
    assert (match.group(1), match.group(2)) == ("1", "2") and match.group(3)

    only = document_indexing.visible_warning_text([long_warning])
    assert len(only) <= LIMIT
    assert only.endswith(
        "… (Warnung gekürzt). Der vollständige Text ist unter „Verarbeitungswarnungen“ des Dokuments abrufbar."
    )


def test_processing_warnings_endpoint_returns_every_warning(factory, storage):
    _index(factory, storage, count=ATTACHMENTS, case_id=7)

    response = _client(factory, "Mitarbeiter").get("/documents/1/processing-warnings")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["processing_status"] == "Partial"
    assert body["total"] == ATTACHMENTS
    assert len(body["warnings"]) == ATTACHMENTS
    assert f"Anhang {_attachment_name(ATTACHMENTS - 1)}: Format .xyz wird nicht indexiert." in body["warnings"]


def test_processing_warnings_of_unassigned_document_need_global_access(factory, storage):
    _index(factory, storage, count=3)

    assert _client(factory, "Mitarbeiter").get("/documents/1/processing-warnings").status_code == 403
    response = _client(factory, "Manager").get("/documents/1/processing-warnings")
    assert response.status_code == 200
    assert response.json()["total"] == 3
