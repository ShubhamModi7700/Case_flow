"""Regression tests for audit finding 4.4 (audit tests Q4-04, Q4-05).

4.4: ``index_document`` could run twice in parallel for the same document.
``POST /documents/{id}/process`` and ``POST /documents/{id}/suggest-case``
(when ``embedding_status != "Ready"``) called it synchronously, without the
queue and without a lock, while the worker/cron path could hold a lease for
the same document. Without a unique constraint this doubled the chunks
(Q4-04: 60 instead of 30); with ``UNIQUE(document_id, chunk_index)`` in
production the document ended up ``Failed`` although its data was stored
(Q4-05).

Fix: the synchronous endpoints take the document's job lease as a mutex and
answer 409 while another run holds a valid lease.

The parallel run is injected deterministically: the mocked storage download
of the first run (which already holds its lease) starts the second run.
In-memory SQLite (one connection, one thread) cannot reproduce real
Postgres row-lock blocking or the original UniqueViolation; see the plan.
Supabase storage, the embedding API and all OpenAI calls are mocked.
"""

from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import IntegrityError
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

DOCUMENT_TEXT = "\n\n".join(
    f"Absatz {number}: Vermerk zur Lieferung MK_MUTEX_{number}. " + "Inhalt " * 400
    for number in range(1, 6)
)
BUSY_DETAIL = (
    "Das Dokument wird bereits verarbeitet. Bitte warten Sie, "
    "bis die laufende Verarbeitung abgeschlossen ist."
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
def mocks(monkeypatch):
    """Mock storage, embeddings and every AI call; record what was called.

    ``mocks.during_download`` (if set) runs once inside the first download,
    i.e. while the first indexing run is in progress and holds its lease.
    """
    calls = SimpleNamespace(downloads=[], embedding_batches=0, ai_calls=[],
                            during_download=None, nested_result=None)

    def download_object(path):
        calls.downloads.append(path)
        nested, calls.during_download = calls.during_download, None
        if nested is not None:
            calls.nested_result = nested()
        return DOCUMENT_TEXT.encode("utf-8")

    def create_embeddings(texts):
        calls.embedding_batches += 1
        return [[0.0] * 1536 for _ in texts]

    def ai_call(name):
        def _call(*args, **kwargs):
            calls.ai_calls.append(name)
            raise AssertionError(f"{name} must not be called in this scenario")
        return _call

    monkeypatch.setattr(document_indexing, "download_object", download_object)
    monkeypatch.setattr(document_indexing, "create_embeddings", create_embeddings)
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    monkeypatch.setattr(documents, "create_query_embedding", ai_call("create_query_embedding"))
    monkeypatch.setattr(documents, "match_cases", ai_call("match_cases"))
    monkeypatch.setattr(documents, "suggest_document_case_route", ai_call("suggest_document_case_route"))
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


def _seed(factory, *, processing_status="Pending", embedding_status="Pending", job=None):
    with factory() as db:
        db.add(models.Document(
            id=1,
            file_name="vermerk.txt",
            storage_path="documents/vermerk.txt",
            content_type="text/plain",
            file_size=100,
            processing_status=processing_status,
            embedding_status=embedding_status,
            chunk_count=0,
        ))
        if job is not None:
            db.add(models.DocumentProcessingJob(document_id=1, **job))
        db.commit()


def _state(factory):
    with factory() as db:
        document = db.get(models.Document, 1)
        job = db.query(models.DocumentProcessingJob).filter_by(document_id=1).first()
        chunk_indexes = [
            row[0]
            for row in db.query(models.DocumentChunk.chunk_index)
            .filter(models.DocumentChunk.document_id == 1)
            .order_by(models.DocumentChunk.chunk_index)
        ]
        return document, job, chunk_indexes


def _expected_chunk_count() -> int:
    prepared, _ = document_indexing.prepare_document_chunks(
        file_name="vermerk.txt", content=DOCUMENT_TEXT.encode("utf-8")
    )
    assert len(prepared) > 1
    return len(prepared)


def _run_queue(runner):
    if runner == "worker":
        return document_worker.run_once()
    return cron_processing._process_one()


def _assert_single_clean_run(factory, mocks):
    document, job, chunk_indexes = _state(factory)
    assert mocks.downloads == ["documents/vermerk.txt"]
    assert mocks.embedding_batches == 1
    assert chunk_indexes == list(range(_expected_chunk_count()))
    assert document.processing_status == "Ready"
    assert document.embedding_status == "Ready"
    assert document.processing_error is None
    assert job.status == "Ready"
    assert job.lease_until is None


# --- Q4-04 / Q4-05: worker or cron holds the lease, sync endpoint collides ---


@pytest.mark.parametrize("runner", ["worker", "cron"])
def test_process_endpoint_is_refused_while_queue_run_holds_lease(
    factory, mocks, monkeypatch, runner
):
    # Collide right after claim(), before index_document commits 'Extracting':
    # the old processing_status check in /process cannot see this run yet.
    _seed(factory, job={"status": "Pending", "attempts": 0})
    client = _client(factory)
    module = document_worker if runner == "worker" else cron_processing
    original_needs_indexing = module.needs_indexing

    def needs_indexing_then_collide(document):
        mocks.nested_result = client.post("/documents/1/process")
        return original_needs_indexing(document)

    monkeypatch.setattr(module, "needs_indexing", needs_indexing_then_collide)

    _run_queue(runner)

    response = mocks.nested_result
    assert response.status_code == 409, response.text
    assert response.json()["detail"] == BUSY_DETAIL
    _assert_single_clean_run(factory, mocks)


def test_suggest_case_for_retried_document_is_refused_while_worker_runs(factory, mocks):
    # Since the fix for 4.1, a retried document waits with embedding 'Outdated',
    # which makes suggest-case index it synchronously.
    _seed(factory, processing_status="Partial", embedding_status="Ready",
          job={"status": "Ready", "attempts": 1})
    client = _client(factory)
    response = client.post("/documents/1/queue")
    assert response.status_code == 202
    assert response.json()["queued"] is True
    mocks.during_download = lambda: client.post("/documents/1/suggest-case")

    assert document_worker.run_once() is True

    response = mocks.nested_result
    assert response.status_code == 409, response.text
    assert response.json()["detail"] == BUSY_DETAIL
    assert mocks.ai_calls == []
    _assert_single_clean_run(factory, mocks)


# --- Reverse direction: the sync endpoint holds the lease -------------------


@pytest.mark.parametrize("runner", ["worker", "cron"])
def test_queue_run_skips_document_while_process_endpoint_holds_lease(factory, mocks, runner):
    _seed(factory, job={"status": "Pending", "attempts": 0})
    mocks.during_download = lambda: _run_queue(runner)

    response = _client(factory).post("/documents/1/process")

    assert response.status_code == 200, response.text
    assert response.json()["processing_status"] == "Ready"
    if runner == "worker":
        assert mocks.nested_result is False
    else:
        assert mocks.nested_result == {"status": "idle"}
    _assert_single_clean_run(factory, mocks)


# --- The lease is always released ----------------------------------------------


def test_failed_process_releases_lease_without_background_retry(factory, mocks, monkeypatch):
    _seed(factory, job={"status": "Pending", "attempts": 0})

    def failing_download(path):
        mocks.downloads.append(path)
        raise RuntimeError("Speicher nicht erreichbar")

    monkeypatch.setattr(document_indexing, "download_object", failing_download)
    client = _client(factory)

    response = client.post("/documents/1/process")
    assert response.status_code == 422
    assert response.json()["detail"] == "Speicher nicht erreichbar"

    document, job, _ = _state(factory)
    assert document.processing_status == "Failed"
    assert job.status == "Failed"
    assert job.lease_until is None
    assert job.last_error == "Speicher nicht erreichbar"
    with factory() as db:
        assert document_jobs.claim(db) is None

    response = client.post("/documents/1/process")
    assert response.status_code == 422  # tried again, not refused with 409
    assert len(mocks.downloads) == 2


# --- Valid vs. expired foreign lease ---------------------------------------------


@pytest.mark.parametrize("lease_valid", [True, False])
def test_process_respects_only_a_valid_foreign_lease(factory, mocks, lease_valid):
    offset = timedelta(minutes=10) if lease_valid else -timedelta(minutes=1)
    _seed(factory, job={"status": "Running", "attempts": 1,
                        "lease_until": _naive_utc_now() + offset})

    response = _client(factory).post("/documents/1/process")

    _, job, _ = _state(factory)
    if lease_valid:
        assert response.status_code == 409
        assert response.json()["detail"] == BUSY_DETAIL
        assert mocks.downloads == []
        assert job.status == "Running"
        assert job.attempts == 1
    else:
        assert response.status_code == 200, response.text
        assert mocks.downloads == ["documents/vermerk.txt"]
        assert job.status == "Ready"
        assert job.attempts == 2
        # The stale worker (attempt 1) can no longer finalize the job.
        with factory() as db:
            assert document_jobs.finish(db, job.id, "spaet", attempt=1) is False


# --- acquire_lease unit tests ---------------------------------------------------


def test_acquire_lease_creates_job_for_legacy_document(factory):
    _seed(factory)

    with factory() as db:
        lease = document_jobs.acquire_lease(db, 1)
    assert lease is not None

    _, job, _ = _state(factory)
    assert (job.id, job.attempts) == lease
    assert job.status == "Running"
    assert job.lease_until > _naive_utc_now()


def test_acquire_lease_returns_none_on_concurrent_job_insert(factory, monkeypatch):
    _seed(factory)

    with factory() as db:
        def conflicting_flush(*args, **kwargs):
            raise IntegrityError("INSERT", {}, Exception("duplicate document_id"))

        monkeypatch.setattr(db, "flush", conflicting_flush)
        assert document_jobs.acquire_lease(db, 1) is None

    _, job, _ = _state(factory)
    assert job is None
