"""Regression tests for audit "Monitoring": one log line per processing phase.

Before, the worker logged only "Processed document N" and the synchronous
path logged no timing at all. Now every phase (download, extraction, OCR,
embedding, routing, plus a total line) writes one ``document_phase`` line
on the ``caseflow.processing`` logger with document id, phase, duration,
outcome and trigger. No file name, document text or error text.

The module imports no symbol introduced by the change, so on the old code it
fails on its assertions (no phase lines), not on an import error. The clock
of the new module is replaced by a fake clock that only the mocks advance,
so every duration is exact.

SQLite in memory; storage, embeddings, OCR and routing are mocked. No
network, no real database, no real OpenAI.
"""

import logging
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from types import SimpleNamespace

import openai
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

import httpx

from app import models
from app.auth import get_current_user
from app.database import Base, get_db
from app.routes import cron_processing, documents
from app.services import document_case_routing, document_indexing, document_jobs, pdf_vision
from app.services.document_case_routing import DocumentCaseRouteSuggestion
from app.services.pdf_vision import VisionPdfExtraction, VisionPdfPage
from app.storage import StorageDownloadError
from scripts import document_worker


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.DocumentProcessingJob.__table__,
    models.DocumentCaseRoutingEvent.__table__,
    models.DocumentUploadBatch.__table__,
    models.DocumentUploadBatchItem.__table__,
]

SCANNED_PDF = (Path(__file__).parent / "fixtures" / "audit" / "q1_scanned_3p.pdf").read_bytes()
OCR_TEXT = "Gescannter Seiteninhalt mit ausreichend Text für die Erkennung, Seite"
TEXT_CONTENT = "Vermerk zur Besprechung am Montag. Die Unterlagen liegen vollständig vor.".encode()
REQUEST = httpx.Request("POST", "https://api.openai.test/v1/responses")
MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Test")

# Markers for the privacy test: none of them may appear in a phase line.
MARKER_FILE = "MARKERFILE_Schmidt_Kuendigung"
MARKER_ATTACHMENT = "MARKERATTACH_Mueller"
MARKER_BODY = "MARKERBODY Kontonummer DE001234"
MARKER_ERROR = "MARKERERROR Geheimnis"

DOCUMENT_ID = 7


def _naive_utc_now() -> datetime:
    # SQLite drops tzinfo on DateTime(timezone=True); keep comparisons consistent.
    return datetime.now(timezone.utc).replace(tzinfo=None)


class FakeClock:
    """Stands in for perf_counter; time passes only when a mock says so."""

    def __init__(self):
        self.value = 1000.0

    def __call__(self) -> float:
        return self.value

    def advance(self, seconds: float) -> None:
        self.value += seconds


class Collect(logging.Handler):
    def __init__(self):
        super().__init__(logging.DEBUG)
        self.records: list[logging.LogRecord] = []

    def emit(self, record):
        self.records.append(record)

    def lines(self) -> list[dict]:
        return [dict(record.processing_phase) for record in self.records
                if hasattr(record, "processing_phase")]

    def phases(self) -> list[str]:
        return [line["phase"] for line in self.lines()]

    def line(self, phase: str) -> dict:
        found = [line for line in self.lines() if line["phase"] == phase]
        assert len(found) == 1, f"expected one {phase!r} line, got {self.lines()}"
        return found[0]


@pytest.fixture
def clock(monkeypatch):
    fake = FakeClock()
    try:
        from app.services import processing_log
    except ImportError:  # old code: no phase lines at all; the tests fail on their assertions
        return fake
    monkeypatch.setattr(processing_log, "perf_counter", fake)
    return fake


@pytest.fixture
def phase_log():
    logger = logging.getLogger("caseflow.processing")
    handler = Collect()
    previous_level = logger.level
    logger.addHandler(handler)
    logger.setLevel(logging.DEBUG)
    yield handler
    logger.removeHandler(handler)
    logger.setLevel(previous_level)


@pytest.fixture
def factory(monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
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
def storage(monkeypatch, clock):
    """Download takes 1.5 s, the embedding call 0.25 s (fake clock)."""
    state = SimpleNamespace(content=b"", download_error=None, embedding_error=None)

    def download_object(path):
        clock.advance(1.5)
        if state.download_error:
            raise state.download_error
        return state.content

    def create_embeddings(texts):
        clock.advance(0.25)
        if state.embedding_error:
            raise state.embedding_error
        return [[0.0] * 1536 for _ in texts]

    monkeypatch.setattr(document_indexing, "download_object", download_object)
    monkeypatch.setattr(document_indexing, "create_embeddings", create_embeddings)
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    return state


class FakeOcr:
    """OCR provider: each call takes 2 s and answers pages 1 to 3, or raises."""

    def __init__(self, clock, *outcomes):
        self.clock = clock
        self.outcomes = list(outcomes) or ["ok"]
        self.calls = 0

    def analysis_model(self) -> str:
        return "test-model"

    def structured_parse(self, *, input, text_format, model=None, purpose=None):
        outcome = self.outcomes[min(self.calls, len(self.outcomes) - 1)]
        self.calls += 1
        self.clock.advance(2.0)
        if isinstance(outcome, BaseException):
            raise outcome
        return SimpleNamespace(output_parsed=VisionPdfExtraction(pages=[
            VisionPdfPage(page_number=number, text=f"{OCR_TEXT} {number}") for number in (1, 2, 3)
        ]))


def _install_ocr(monkeypatch, fake):
    monkeypatch.setattr(pdf_vision, "get_ai_provider", lambda: fake)
    monkeypatch.setattr(pdf_vision, "time", SimpleNamespace(sleep=lambda seconds: None))
    return fake


def _seed(factory, *, file_name, job=True, owner=False, **document_fields):
    values = dict(
        id=DOCUMENT_ID, file_name=file_name, storage_path=f"documents/{file_name}",
        content_type="application/octet-stream", file_size=100,
        processing_status="Uploaded", embedding_status="Pending",
    )
    values.update(document_fields)
    with factory() as db:
        db.add(models.Document(**values))
        if job:
            db.add(models.DocumentProcessingJob(
                document_id=DOCUMENT_ID, status="Pending", attempts=0,
                available_at=_naive_utc_now() - timedelta(minutes=1),
                updated_at=_naive_utc_now(),
            ))
        if owner:
            db.add(models.User(
                id=5, email="owner@example.test", full_name="Owner",
                hashed_password="x", role="User", is_active=True,
            ))
            db.add(models.DocumentUploadBatch(id="batch-1", owner_id=5))
            db.add(models.DocumentUploadBatchItem(
                id="item-1", batch_id="batch-1", filename=file_name,
                document_id=DOCUMENT_ID, upload_status="Uploaded",
            ))
        db.commit()


def _document(factory):
    with factory() as db:
        return db.get(models.Document, DOCUMENT_ID)


def _route_suggestion(monkeypatch, clock, *, error=None):
    def suggest(*, document, db, user):
        clock.advance(0.5)
        if error:
            raise error
        return DocumentCaseRouteSuggestion(
            decision="uncertain", confidence=0.0, reason="Kein eindeutiger Fall."
        ), []

    monkeypatch.setattr(document_case_routing, "suggest_for_indexed_document", suggest)


def _api(factory):
    app = FastAPI()
    app.include_router(documents.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: MANAGER
    return TestClient(app)


def _email_with_unsupported_attachment() -> bytes:
    message = EmailMessage()
    message["From"] = "absender@example.test"
    message["To"] = "kanzlei@example.test"
    message["Subject"] = "Unterlagen"
    message.set_content(f"Sehr geehrte Damen und Herren, anbei die Unterlagen. {MARKER_BODY}")
    message.add_attachment(
        b"\x00\x01binary", maintype="application", subtype="octet-stream",
        filename=f"{MARKER_ATTACHMENT}.xyz",
    )
    return message.as_bytes()


# --- Worker and cron ----------------------------------------------------------


def test_worker_writes_one_line_per_phase_with_duration_and_outcome(
    factory, storage, clock, phase_log, monkeypatch
):
    _install_ocr(monkeypatch, FakeOcr(clock))
    _route_suggestion(monkeypatch, clock)
    storage.content = SCANNED_PDF
    _seed(factory, file_name="scan.pdf", owner=True)

    assert document_worker.run_once() is True

    assert _document(factory).processing_status == "Ready"
    assert phase_log.phases() == ["download", "ocr", "extraction", "embedding", "total", "routing"]
    for line in phase_log.lines():
        assert line["document_id"] == DOCUMENT_ID
        assert line["trigger"] == "worker"
        assert isinstance(line["duration_ms"], int) and line["duration_ms"] >= 0

    download = phase_log.line("download")
    assert (download["outcome"], download["duration_ms"], download["bytes"]) == ("ok", 1500, len(SCANNED_PDF))
    ocr = phase_log.line("ocr")
    assert (ocr["outcome"], ocr["duration_ms"], ocr["calls"], ocr["failed_calls"]) == ("ok", 2000, 1, 0)
    extraction = phase_log.line("extraction")
    assert (extraction["outcome"], extraction["duration_ms"], extraction["warnings"]) == ("ok", 2000, 0)
    assert extraction["chunks"] >= 1
    embedding = phase_log.line("embedding")
    assert (embedding["outcome"], embedding["duration_ms"]) == ("ok", 250)
    assert embedding["chunks"] == extraction["chunks"]
    total = phase_log.line("total")
    assert (total["outcome"], total["duration_ms"]) == ("ok", 3750)
    routing = phase_log.line("routing")
    assert (routing["outcome"], routing["duration_ms"]) == ("ok", 500)
    assert (routing["decision"], routing["auto_assigned"]) == ("uncertain", False)

    # The same fields are in the message, readable without a JSON formatter.
    message = next(r.getMessage() for r in phase_log.records if r.processing_phase["phase"] == "download")
    assert message.startswith("document_phase ")
    for part in (f"document_id={DOCUMENT_ID}", "phase=download", "outcome=ok", "duration_ms=1500", "trigger=worker"):
        assert part in message


def test_cron_runner_writes_the_phase_lines_with_its_trigger(factory, storage, clock, phase_log, monkeypatch):
    _install_ocr(monkeypatch, FakeOcr(clock))
    storage.content = SCANNED_PDF
    _seed(factory, file_name="scan.pdf")

    assert cron_processing._process_one()["status"] == "processed"

    assert phase_log.phases() == ["download", "ocr", "extraction", "embedding", "total"]
    assert {line["trigger"] for line in phase_log.lines()} == {"cron"}


def test_failed_download_logs_failed_with_category_and_stops(factory, storage, clock, phase_log):
    storage.download_error = StorageDownloadError("Supabase Storage download failed (404)", status_code=404)
    _seed(factory, file_name="vertrag.pdf")

    assert document_worker.run_once() is True

    # Processing outcome unchanged: document and job Failed (permanent).
    document = _document(factory)
    assert (document.processing_status, document.embedding_status) == ("Failed", "Failed")
    with factory() as db:
        assert db.query(models.DocumentProcessingJob).one().status == "Failed"

    assert phase_log.phases() == ["download", "total"]
    download = phase_log.line("download")
    assert (download["outcome"], download["error"], download["duration_ms"]) == ("failed", "storage", 1500)
    assert "bytes" not in download
    total = phase_log.line("total")
    assert (total["outcome"], total["error"]) == ("failed", "storage")
    failed_records = [r for r in phase_log.records if r.processing_phase["outcome"] == "failed"]
    assert {r.levelno for r in failed_records} == {logging.WARNING}


def test_extraction_with_warnings_and_partly_failed_ocr(factory, storage, clock, phase_log, monkeypatch):
    monkeypatch.setattr(pdf_vision, "MAX_VISION_PAGES_PER_CALL", 2)
    _install_ocr(monkeypatch, FakeOcr(clock, "ok", openai.APIConnectionError(request=REQUEST)))
    storage.content = SCANNED_PDF
    _seed(factory, file_name="scan.pdf")

    assert document_worker.run_once() is True

    assert _document(factory).processing_status == "Partial"
    ocr = phase_log.line("ocr")
    assert (ocr["outcome"], ocr["calls"], ocr["failed_calls"], ocr["duration_ms"]) == ("failed", 2, 1, 4000)
    extraction = phase_log.line("extraction")
    assert extraction["outcome"] == "warning"
    assert extraction["warnings"] >= 1
    assert phase_log.line("total")["outcome"] == "warning"


def test_worker_routing_is_skipped_without_an_active_upload_owner(factory, storage, clock, phase_log):
    storage.content = TEXT_CONTENT
    _seed(factory, file_name="vermerk.txt", owner=False)

    assert document_worker.run_once() is True

    routing = phase_log.line("routing")
    assert (routing["outcome"], routing["duration_ms"], routing["trigger"]) == ("skipped", 0, "worker")
    assert "ocr" not in phase_log.phases()


def test_worker_routing_failure_is_logged_as_failed(factory, storage, clock, phase_log, monkeypatch):
    _route_suggestion(monkeypatch, clock, error=RuntimeError(MARKER_ERROR))
    storage.content = TEXT_CONTENT
    _seed(factory, file_name="vermerk.txt", owner=True)

    assert document_worker.run_once() is True

    routing = phase_log.line("routing")
    assert (routing["outcome"], routing["error"], routing["duration_ms"]) == ("failed", "unknown", 500)
    # Non-fatal as before: the document stays Ready.
    assert _document(factory).processing_status == "Ready"


# --- Synchronous path ----------------------------------------------------------


def test_sync_process_writes_the_phase_lines(factory, storage, clock, phase_log):
    storage.content = TEXT_CONTENT
    _seed(factory, file_name="vermerk.txt", job=False)

    response = _api(factory).post(f"/documents/{DOCUMENT_ID}/process")

    assert response.status_code == 200, response.text
    assert response.json()["processing_status"] == "Ready"
    assert phase_log.phases() == ["download", "extraction", "embedding", "total"]
    assert {line["trigger"] for line in phase_log.lines()} == {"sync"}
    assert phase_log.line("download")["duration_ms"] == 1500
    assert phase_log.line("embedding")["duration_ms"] == 250


def test_sync_suggest_case_writes_a_routing_line(factory, clock, phase_log, monkeypatch):
    _seed(factory, file_name="vermerk.txt", job=False,
          processing_status="Ready", embedding_status="Ready", chunk_count=1)
    with factory() as db:
        db.add(models.DocumentChunk(
            document_id=DOCUMENT_ID, chunk_index=0, content=TEXT_CONTENT.decode(),
            source_type="txt", metadata_json={}, embedding_model="test-embedding",
        ))
        db.commit()

    def query_embedding(text):
        clock.advance(0.1)
        return [0.0] * 1536

    def route(*, document_context, candidates):
        clock.advance(0.4)
        return DocumentCaseRouteSuggestion(decision="uncertain", confidence=0.0, reason="Kein Fall.")

    monkeypatch.setattr(documents, "create_query_embedding", query_embedding)
    monkeypatch.setattr(documents, "match_cases", lambda **kwargs: [])
    monkeypatch.setattr(documents, "suggest_document_case_route", route)

    response = _api(factory).post(f"/documents/{DOCUMENT_ID}/suggest-case")

    assert response.status_code == 200, response.text
    assert phase_log.phases() == ["routing"]
    routing = phase_log.line("routing")
    assert (routing["outcome"], routing["duration_ms"], routing["trigger"]) == ("ok", 500, "sync")
    assert routing["decision"] == "uncertain"

    # A failing routing call: same 422 as before, plus a failed line.
    monkeypatch.setattr(
        documents, "suggest_document_case_route",
        lambda **kwargs: (_ for _ in ()).throw(RuntimeError(MARKER_ERROR)),
    )
    response = _api(factory).post(f"/documents/{DOCUMENT_ID}/suggest-case")
    assert response.status_code == 422
    failed = phase_log.lines()[-1]
    assert (failed["phase"], failed["outcome"], failed["error"]) == ("routing", "failed", "unknown")


# --- Privacy -------------------------------------------------------------------


def test_phase_lines_contain_no_file_name_content_or_error_text(factory, storage, clock, phase_log):
    # 1. An email whose attachment is not indexed: a warning naming the attachment.
    storage.content = _email_with_unsupported_attachment()
    _seed(factory, file_name=f"{MARKER_FILE}.eml")
    assert document_worker.run_once() is True
    assert _document(factory).processing_status == "Partial"
    extraction = phase_log.line("extraction")
    assert (extraction["outcome"], extraction["warnings"]) == ("warning", 1)

    # 2. The same document again, with an embedding failure carrying a message.
    with factory() as db:
        db.query(models.DocumentProcessingJob).delete()
        db.add(models.DocumentProcessingJob(
            document_id=DOCUMENT_ID, status="Pending", attempts=0,
            available_at=_naive_utc_now() - timedelta(minutes=1), updated_at=_naive_utc_now(),
        ))
        document = db.get(models.Document, DOCUMENT_ID)
        document.embedding_status = "Outdated"
        db.commit()
    storage.embedding_error = RuntimeError(MARKER_ERROR)
    assert document_worker.run_once() is True
    failed = [line for line in phase_log.lines() if line["outcome"] == "failed"]
    assert [line["phase"] for line in failed] == ["embedding", "total"]

    allowed = {"document_id", "phase", "outcome", "duration_ms", "trigger", "error",
               "bytes", "chunks", "warnings", "calls", "failed_calls", "decision", "auto_assigned"}
    assert len(phase_log.records) >= 8
    for record in phase_log.records:
        assert set(record.processing_phase) <= allowed
        text = record.getMessage() + repr(record.processing_phase)
        for marker in ("MARKERFILE", "MARKERATTACH", "MARKERBODY", "MARKERERROR", ".eml", "documents/"):
            assert marker not in text, f"{marker!r} leaked into {text!r}"
