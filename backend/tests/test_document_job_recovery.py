"""Regression tests for audit findings 4.1 and 4.2 (audit tests Q4-01, Q4-02).

4.1: "Verarbeitung wiederholen" for a document in status Partial did nothing.
The worker (and the cron path) skip documents that are already Ready/Partial
with embedding_status Ready, so a user retry downloaded nothing and the job
simply became Ready. A user retry must force a full re-download/re-extraction.

4.2: When the lease of the final attempt expired, ``claim()`` marked only the
job Failed. The document stayed in "Extracting" and ``/process`` answered 409
forever. The document must become Failed (retryable) at the same moment.

The database is an in-memory SQLite engine (only the tables needed here);
Supabase storage and the embedding API are mocked. No network, no real DB.
"""

from datetime import datetime, timedelta, timezone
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
from app.routes import cron_processing, documents
from app.services import document_indexing, document_jobs
from scripts import document_worker


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.DocumentProcessingJob.__table__,
    models.DocumentCaseRoutingEvent.__table__,
    models.DocumentUploadBatch.__table__,
    models.DocumentUploadBatchItem.__table__,
]

NEW_TEXT = "Neu extrahierter Vermerk MK_RETRY_REEXTRACTED"
LEASE_EXPIRED_TEXT = (
    "Die Verarbeitung wurde abgebrochen, weil der letzte Verarbeitungsversuch "
    "nicht rechtzeitig abgeschlossen wurde. Bitte die Verarbeitung erneut starten."
)


def _naive_utc_now() -> datetime:
    # SQLite drops tzinfo on DateTime(timezone=True); keep comparisons consistent.
    return datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture
def factory(monkeypatch):
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(
        bind=engine, class_=Session, autoflush=False, expire_on_commit=False
    )
    monkeypatch.setattr(document_worker, "SessionLocal", session_factory)
    monkeypatch.setattr(cron_processing, "SessionLocal", session_factory)
    monkeypatch.setattr(document_jobs, "now", _naive_utc_now)
    yield session_factory
    engine.dispose()


@pytest.fixture
def storage(monkeypatch):
    """Mock Supabase download and the embedding API; record downloads."""
    calls = SimpleNamespace(downloads=[])

    def download_object(path):
        calls.downloads.append(path)
        return NEW_TEXT.encode("utf-8")

    monkeypatch.setattr(document_indexing, "download_object", download_object)
    monkeypatch.setattr(
        document_indexing, "create_embeddings", lambda texts: [[0.0] * 1536 for _ in texts]
    )
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    return calls


def _client(factory) -> TestClient:
    app = FastAPI()
    app.include_router(documents.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: models.User(
        id=1, role="Manager", is_active=True
    )
    return TestClient(app, raise_server_exceptions=False)


def _seed(factory, *, processing_status, embedding_status, processing_error=None, job=None):
    with factory() as db:
        db.add(models.Document(
            id=1,
            file_name="vermerk.txt",
            storage_path="documents/vermerk.txt",
            content_type="text/plain",
            file_size=100,
            processing_status=processing_status,
            embedding_status=embedding_status,
            processing_error=processing_error,
            chunk_count=1,
        ))
        db.add(models.DocumentChunk(
            document_id=1,
            chunk_index=0,
            content="Alter Text vor dem Retry",
            source_type="text",
            metadata_json={},
            embedding_model="old-embedding",
        ))
        if job is not None:
            db.add(models.DocumentProcessingJob(document_id=1, **job))
        db.commit()


def _state(factory):
    with factory() as db:
        document = db.get(models.Document, 1)
        job = db.query(models.DocumentProcessingJob).filter_by(document_id=1).first()
        chunks = [
            row[0]
            for row in db.query(models.DocumentChunk.content)
            .filter(models.DocumentChunk.document_id == 1)
            .order_by(models.DocumentChunk.chunk_index)
        ]
        return document, job, chunks


# --- Finding 4.1 (Q4-01) ---------------------------------------------------


@pytest.mark.parametrize("runner", ["worker", "cron"])
def test_retry_of_partial_document_redownloads_and_reextracts(factory, storage, runner):
    _seed(
        factory,
        processing_status="Partial",
        embedding_status="Ready",
        processing_error="Anhang smime.p7s: Signaturdatei wird nicht als Text indexiert.",
        job={"status": "Ready", "attempts": 1},
    )

    response = _client(factory).post("/documents/1/queue")
    assert response.status_code == 202
    assert response.json()["queued"] is True

    if runner == "worker":
        assert document_worker.run_once() is True
    else:
        assert cron_processing._process_one()["status"] == "processed"

    document, job, chunks = _state(factory)
    assert storage.downloads == ["documents/vermerk.txt"]
    assert document.processing_status == "Ready"
    assert document.embedding_status == "Ready"
    assert document.processing_error is None
    assert any("MK_RETRY_REEXTRACTED" in chunk for chunk in chunks)
    assert not any("Alter Text" in chunk for chunk in chunks)
    assert job.status == "Ready"


def test_automatic_enqueue_keeps_skip_for_already_indexed_document(factory, storage):
    _seed(factory, processing_status="Partial", embedding_status="Ready")

    with factory() as db:
        assert document_jobs.enqueue(db, 1) is True
        db.commit()
    assert document_worker.run_once() is True

    document, job, _ = _state(factory)
    assert storage.downloads == []
    assert document.processing_status == "Partial"
    assert document.embedding_status == "Ready"
    assert job.status == "Ready"


def test_retry_while_lease_is_active_does_not_mark_document_outdated(factory):
    _seed(
        factory,
        processing_status="Partial",
        embedding_status="Ready",
        job={
            "status": "Running",
            "attempts": 1,
            "lease_until": _naive_utc_now() + timedelta(minutes=10),
        },
    )

    response = _client(factory).post("/documents/1/queue")
    assert response.status_code == 202
    assert response.json()["queued"] is False

    document, job, _ = _state(factory)
    assert document.embedding_status == "Ready"
    assert job.status == "Running"


# --- Finding 4.2 (Q4-02) ---------------------------------------------------


def test_expired_final_lease_fails_document_and_allows_retry(factory, monkeypatch):
    _seed(
        factory,
        processing_status="Extracting",
        embedding_status="Processing",
        job={
            "status": "Running",
            "attempts": document_jobs.MAX_ATTEMPTS,
            "lease_until": _naive_utc_now() - timedelta(minutes=1),
        },
    )

    with factory() as db:
        assert document_jobs.claim(db) is None

    document, job, _ = _state(factory)
    assert job.status == "Failed"
    assert job.lease_until is None
    assert job.last_error == "Processing lease expired after the final allowed attempt"
    assert document.processing_status == "Failed"
    assert document.embedding_status == "Failed"
    assert document.processing_error == LEASE_EXPIRED_TEXT

    indexed = []
    monkeypatch.setattr(
        documents, "index_document", lambda *, document, db: indexed.append(document.id)
    )
    client = _client(factory)
    response = client.post("/documents/1/process")
    assert response.status_code == 200, response.text
    assert indexed == [1]

    response = client.post("/documents/1/queue")
    assert response.status_code == 202
    assert response.json()["queued"] is True
    _, job, _ = _state(factory)
    assert job.status == "Pending"
    assert job.attempts == 0


def test_expired_final_lease_keeps_already_completed_document(factory):
    _seed(
        factory,
        processing_status="Ready",
        embedding_status="Ready",
        job={
            "status": "Running",
            "attempts": document_jobs.MAX_ATTEMPTS,
            "lease_until": _naive_utc_now() - timedelta(minutes=1),
        },
    )

    with factory() as db:
        assert document_jobs.claim(db) is None

    document, job, chunks = _state(factory)
    assert job.status == "Failed"
    assert document.processing_status == "Ready"
    assert document.embedding_status == "Ready"
    assert document.processing_error is None
    assert chunks == ["Alter Text vor dem Retry"]
