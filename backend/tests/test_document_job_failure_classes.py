"""Regression tests for audit finding 4.3 (audit test Q4-03).

The worker and the cron runner retried every failure up to MAX_ATTEMPTS,
including permanent ones (unsupported format, corrupt file, incomplete AI
answer, missing configuration). Each retry downloaded and extracted again
and, for a scanned PDF, repeated every paid OCR call.

Now only transient failures (network, timeout, rate limit, 5xx) are retried;
a permanent failure fails the job at once and the document shows a German
message. Which documents become Partial does not change.

This file deliberately imports no symbol introduced by the fix, so it fails
on the old code with assertion errors, not import errors.

The database is an in-memory SQLite engine; storage, embeddings and the OCR
provider are mocked. No network, no real DB, no real OpenAI.
"""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import httpx
import openai
import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.database import Base
from app.routes import cron_processing
from app.services import ai_provider, document_indexing, document_jobs, pdf_vision
from app.services.ai_provider import IncompleteAIResponseError
from app.services.pdf_vision import VisionPdfExtraction, VisionPdfPage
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

SCANNED_PDF = (Path(__file__).parent / "fixtures" / "audit" / "q1_scanned_3p.pdf").read_bytes()
INCOMPLETE_MESSAGE = "Die KI-Antwort ist unvollständig: Ausgabelimit erreicht"
OCR_TEXT = "Gescannter Seiteninhalt mit ausreichend Text für die Erkennung, Seite"
REQUEST = httpx.Request("POST", "https://api.openai.test/v1/responses")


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
    """Mock the Supabase download and the embedding API; record downloads."""
    calls = SimpleNamespace(downloads=[], content=b"")

    def download_object(path):
        calls.downloads.append(path)
        return calls.content

    monkeypatch.setattr(document_indexing, "download_object", download_object)
    monkeypatch.setattr(
        document_indexing, "create_embeddings", lambda texts: [[0.0] * 1536 for _ in texts]
    )
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    return calls


@pytest.fixture
def fresh_provider():
    ai_provider.get_ai_provider.cache_clear()
    yield
    ai_provider.get_ai_provider.cache_clear()


class FakeOcr:
    """Stands in for the OpenAI vision call inside pdf_vision.

    ``outcomes`` is consumed per call: an exception is raised, a string is
    returned as the text of page 1 of the batch. The last outcome repeats.
    """

    def __init__(self, *outcomes):
        self.outcomes = list(outcomes)
        self.calls = 0

    def analysis_model(self) -> str:
        return "test-model"

    def structured_parse(self, *, input, text_format, model=None, purpose=None):
        outcome = self.outcomes[min(self.calls, len(self.outcomes) - 1)]
        self.calls += 1
        if isinstance(outcome, BaseException):
            raise outcome
        return SimpleNamespace(
            output_parsed=VisionPdfExtraction(
                pages=[VisionPdfPage(page_number=1, text=f"{outcome} {self.calls}")]
            )
        )


def _install_ocr(monkeypatch, fake: FakeOcr) -> FakeOcr:
    monkeypatch.setattr(pdf_vision, "get_ai_provider", lambda: fake)
    # pdf_vision sleeps 1 s and 2 s between rate-limit attempts.
    monkeypatch.setattr(pdf_vision, "time", SimpleNamespace(sleep=lambda seconds: None))
    return fake


def _seed(factory, *, file_name):
    with factory() as db:
        db.add(models.Document(
            id=1,
            file_name=file_name,
            storage_path=f"documents/{file_name}",
            content_type="application/octet-stream",
            file_size=100,
            processing_status="Uploaded",
            embedding_status="Pending",
        ))
        db.add(models.DocumentProcessingJob(
            document_id=1,
            status="Pending",
            attempts=0,
            available_at=_naive_utc_now() - timedelta(minutes=1),
            updated_at=_naive_utc_now(),
        ))
        db.commit()


def _state(factory):
    with factory() as db:
        document = db.get(models.Document, 1)
        job = db.query(models.DocumentProcessingJob).filter_by(document_id=1).first()
        return document, job


def _make_due(factory):
    """Skip the backoff: the next attempt is due now."""
    with factory() as db:
        job = db.query(models.DocumentProcessingJob).filter_by(document_id=1).first()
        job.available_at = _naive_utc_now() - timedelta(seconds=1)
        db.commit()


def _run(runner) -> bool:
    """One runner pass; True if it processed a job."""
    if runner == "worker":
        return document_worker.run_once()
    return cron_processing._process_one()["status"] != "idle"


RUNNERS = ["worker", "cron"]


# --- Permanent failures: no retry, German message ----------------------------


def _unsupported_format(monkeypatch, storage):
    storage.content = b"\x00\x01\x02\x03 binaere Daten ohne bekanntes Format"
    return "akte.xyz", "Das Format .xyz wird nicht unterstützt."


def _corrupt_pdf(monkeypatch, storage):
    storage.content = b"%PDF-1.4\n" + b"\x00 kaputt " * 50
    return "akte.pdf", (
        "Die Datei ist beschädigt, verschlüsselt oder hat ein ungültiges Format "
        "und konnte nicht gelesen werden."
    )


def _missing_configuration(monkeypatch, storage):
    storage.content = "Vermerk zur Akte mit ausreichend Text.".encode("utf-8")
    # The real embedding path: provider creation fails before any request.
    from app.services import embeddings

    monkeypatch.setattr(document_indexing, "create_embeddings", embeddings.create_embeddings)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    return "vermerk.txt", (
        "Die Dokumentverarbeitung ist nicht vollständig eingerichtet. "
        "Bitte die Administration informieren."
    )


@pytest.mark.parametrize("runner", RUNNERS)
@pytest.mark.parametrize(
    "case", [_unsupported_format, _corrupt_pdf, _missing_configuration],
    ids=["unsupported_format", "corrupt_pdf", "missing_configuration"],
)
def test_permanent_failure_is_not_retried_and_document_fails_with_message(
    factory, storage, fresh_provider, monkeypatch, runner, case
):
    file_name, message = case(monkeypatch, storage)
    _seed(factory, file_name=file_name)

    assert _run(runner) is True

    document, job = _state(factory)
    assert job.status == "Failed"
    assert job.attempts == 1
    assert job.lease_until is None
    assert job.last_error  # technical detail kept for operators
    assert document.processing_status == "Failed"
    assert document.embedding_status == "Failed"
    assert document.processing_error == message
    assert storage.downloads == [f"documents/{file_name}"]

    _make_due(factory)
    assert _run(runner) is False
    assert len(storage.downloads) == 1


@pytest.mark.parametrize("runner", RUNNERS)
def test_incomplete_ai_response_is_permanent(factory, storage, monkeypatch, runner):
    storage.content = SCANNED_PDF
    ocr = _install_ocr(monkeypatch, FakeOcr(IncompleteAIResponseError(INCOMPLETE_MESSAGE)))
    _seed(factory, file_name="scan.pdf")

    assert _run(runner) is True

    document, job = _state(factory)
    assert job.status == "Failed"
    assert job.attempts == 1
    assert document.processing_status == "Failed"
    assert document.processing_error == INCOMPLETE_MESSAGE

    _make_due(factory)
    assert _run(runner) is False
    assert ocr.calls == 1  # the paid OCR call is not repeated
    assert len(storage.downloads) == 1


# --- Transient failures: retried up to MAX_ATTEMPTS ---------------------------


def _ocr_timeout(monkeypatch, storage):
    storage.content = SCANNED_PDF
    return _install_ocr(monkeypatch, FakeOcr(openai.APITimeoutError(request=REQUEST))), 1


def _ocr_rate_limit(monkeypatch, storage):
    storage.content = SCANNED_PDF
    error = openai.RateLimitError(
        "Rate limit reached", response=httpx.Response(429, request=REQUEST), body=None
    )
    # pdf_vision itself tries 3 times on a rate limit.
    return _install_ocr(monkeypatch, FakeOcr(error)), 3


def _ocr_server_error(monkeypatch, storage):
    storage.content = SCANNED_PDF
    error = openai.InternalServerError(
        "Internal server error", response=httpx.Response(500, request=REQUEST), body=None
    )
    return _install_ocr(monkeypatch, FakeOcr(error)), 1


def _download_network_error(monkeypatch, storage):
    counter = SimpleNamespace(calls=0)

    def download_object(path):
        counter.calls += 1
        storage.downloads.append(path)
        raise httpx.ConnectError("Verbindung abgelehnt", request=REQUEST)

    monkeypatch.setattr(document_indexing, "download_object", download_object)
    return counter, 1


@pytest.mark.parametrize("runner", RUNNERS)
@pytest.mark.parametrize(
    "case",
    [_ocr_timeout, _ocr_rate_limit, _ocr_server_error, _download_network_error],
    ids=["ocr_timeout", "ocr_rate_limit", "ocr_5xx", "download_network"],
)
def test_transient_failure_is_retried_up_to_the_limit(
    factory, storage, monkeypatch, runner, case
):
    counter, calls_per_attempt = case(monkeypatch, storage)
    _seed(factory, file_name="scan.pdf")

    for attempt in range(1, document_jobs.MAX_ATTEMPTS):
        assert _run(runner) is True
        document, job = _state(factory)
        assert job.status == "Pending"
        assert job.attempts == attempt
        assert job.available_at > _naive_utc_now()  # backoff, not immediately
        assert document.processing_status == "Failed"
        assert _run(runner) is False  # not due before the backoff ends
        _make_due(factory)

    assert _run(runner) is True
    document, job = _state(factory)
    assert job.status == "Failed"
    assert job.attempts == document_jobs.MAX_ATTEMPTS
    assert document.processing_status == "Failed"

    _make_due(factory)
    assert _run(runner) is False
    assert counter.calls == document_jobs.MAX_ATTEMPTS * calls_per_attempt
    assert len(storage.downloads) == document_jobs.MAX_ATTEMPTS


# --- Partial rule unchanged ---------------------------------------------------


@pytest.mark.parametrize("runner", RUNNERS)
def test_partial_rule_unchanged_when_one_ocr_batch_fails_permanently(
    factory, storage, monkeypatch, runner
):
    storage.content = SCANNED_PDF
    monkeypatch.setattr(pdf_vision, "MAX_VISION_PAGES_PER_CALL", 1)
    ocr = _install_ocr(
        monkeypatch,
        FakeOcr(OCR_TEXT, IncompleteAIResponseError(INCOMPLETE_MESSAGE), OCR_TEXT),
    )
    _seed(factory, file_name="scan.pdf")

    assert _run(runner) is True

    document, job = _state(factory)
    assert document.processing_status == "Partial"
    assert document.embedding_status == "Ready"
    assert document.processing_error == (
        f"OCR der Seite 2 fehlgeschlagen ({INCOMPLETE_MESSAGE}); ihr Inhalt fehlt im Text."
    )
    assert job.status == "Ready"
    assert ocr.calls == 3

    _make_due(factory)
    assert _run(runner) is False
    assert ocr.calls == 3
