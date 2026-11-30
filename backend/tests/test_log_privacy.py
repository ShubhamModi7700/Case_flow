"""Regression tests: no personal data in backend log lines.

Older log calls wrote file names, attachment names, warning and note texts,
sheet titles and full tracebacks. A traceback carries the exception message,
which can repeat a storage path, a file name or SQL parameters with document
or summary text. Each test triggers one changed log call with marker strings
in the file name, the storage path, the attachment name and the document text.
For exception sites, the mocked failure repeats the markers in its message,
as a database, storage or AI error does. The test then checks that no marker
reaches any log record: not the message, not an extra field, and not the
formatted record, which would include a traceback.

Each test also checks that the line is still written, so it cannot pass
because nothing was logged. The module imports no symbol introduced by the
change; on the old code the tests fail on their assertions.

SQLite in memory or a MagicMock session. Storage, embeddings, OCR and AI are
mocked. No network, no real database, no real OpenAI.
"""

import logging
import sys
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from openpyxl import Workbook
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.exc import DataError
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.auth import get_current_user
from app.database import Base, get_db
from app.routes import ai, cron_processing, documents, tasks
from app.services import (
    document_case_routing,
    document_extraction,
    document_indexing,
    document_jobs,
    image_vision,
    pdf_vision,
)
from app.services.image_vision import VisionImageExtraction
from app.services.pdf_vision import VisionPdfExtraction, VisionPdfPage
from app.storage import StorageDownloadError
from scripts import document_worker


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Task.__table__,
    models.History.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.DocumentProcessingJob.__table__,
    models.DocumentCaseRoutingEvent.__table__,
    models.DocumentUploadBatch.__table__,
    models.DocumentUploadBatchItem.__table__,
]

MARKER_FILE = "MARKERFILE_Schmidt_Kuendigung"
MARKER_ATTACHMENT = "MARKERATTACH_Mueller"
MARKER_BODY = "MARKERBODY Kontonummer DE001234"
MARKER_SHEET = "MARKERSHEET Mueller"
MARKERS = ("MARKERFILE", "MARKERATTACH", "MARKERBODY", "MARKERSHEET")

DOCUMENT_ID = 7
FILE_NAME = f"{MARKER_FILE}.eml"
STORAGE_PATH = f"documents/{MARKER_FILE}.eml"
TEXT_CONTENT = f"Vermerk zur Besprechung am Montag. {MARKER_BODY}. Die Unterlagen liegen vor.".encode()
SCANNED_PDF = (Path(__file__).parent / "fixtures" / "audit" / "q1_scanned_3p.pdf").read_bytes()
MANAGER = models.User(id=1, role="Manager", full_name="Erika Muster", is_active=True)

# Attributes every LogRecord has; anything else is an extra field.
_STANDARD_ATTRIBUTES = set(vars(logging.LogRecord("x", logging.INFO, "x", 1, "x", None, None))) | {
    "message", "asctime",
}


def _leak(cls=RuntimeError):
    """An error whose text repeats file name, storage path, attachment and content."""
    return cls(f"failed for {STORAGE_PATH} ({MARKER_ATTACHMENT}.pdf): {MARKER_BODY}")


def _data_error() -> DataError:
    """A database error; its text includes the SQL parameters."""
    return DataError(
        "INSERT INTO document_chunks (content, file_name) VALUES (%(content)s, %(file_name)s)",
        {"content": MARKER_BODY, "file_name": FILE_NAME, "attachment": MARKER_ATTACHMENT},
        Exception("value too long for type character varying(200)"),
    )


def _naive_utc_now() -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None)


# --- Checks -------------------------------------------------------------------


def _record_text(record: logging.LogRecord) -> str:
    extras = {key: value for key, value in vars(record).items() if key not in _STANDARD_ATTRIBUTES}
    return "\n".join((record.getMessage(), repr(extras), logging.Formatter().format(record)))


def _assert_no_markers(caplog) -> None:
    assert caplog.records, "no log records captured"
    for record in caplog.records:
        text = _record_text(record)
        for marker in MARKERS:
            assert marker not in text, f"{marker!r} leaked into a log record of {record.name}: {text!r}"


def _line(caplog, logger_name: str, contains: str, level: int) -> logging.LogRecord:
    """The one matching line; first checks that no record carries a marker."""
    _assert_no_markers(caplog)
    found = [
        record for record in caplog.records
        if record.name == logger_name and record.levelno == level and contains in record.getMessage()
    ]
    assert len(found) == 1, (
        f"expected one {logging.getLevelName(level)} line with {contains!r} on {logger_name}, "
        f"got {[(r.name, r.levelname, r.getMessage()) for r in caplog.records]}"
    )
    return found[0]


def _failure_line(caplog, logger_name: str, contains: str, error_type: str) -> logging.LogRecord:
    record = _line(caplog, logger_name, contains, logging.ERROR)
    assert f"error_type={error_type}" in record.getMessage()
    return record


@pytest.fixture
def logs(caplog):
    caplog.set_level(logging.DEBUG)
    return caplog


# --- Fixtures -----------------------------------------------------------------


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
def storage(monkeypatch):
    state = SimpleNamespace(content=TEXT_CONTENT, download_error=None)

    def download_object(path):
        if state.download_error:
            raise state.download_error
        return state.content

    monkeypatch.setattr(document_indexing, "download_object", download_object)
    monkeypatch.setattr(document_indexing, "create_embeddings", lambda texts: [[0.0] * 1536 for _ in texts])
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    return state


def _seed(factory, *, job=True, owner=False, **document_fields):
    values = dict(
        id=DOCUMENT_ID, file_name=FILE_NAME, storage_path=STORAGE_PATH,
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
                id="item-1", batch_id="batch-1", filename=FILE_NAME,
                document_id=DOCUMENT_ID, upload_status="Uploaded",
            ))
        db.commit()


def _index(factory):
    with factory() as db:
        document_indexing.index_document(document=db.get(models.Document, DOCUMENT_ID), db=db)
    with factory() as db:
        return db.get(models.Document, DOCUMENT_ID)


def _email(attachment: bytes, *, subtype: str, extension: str) -> bytes:
    message = EmailMessage()
    message["From"] = "absender@example.test"
    message["To"] = "kanzlei@example.test"
    message["Subject"] = "Unterlagen"
    message.set_content(f"Sehr geehrte Damen und Herren, anbei die Unterlagen. {MARKER_BODY}")
    message.add_attachment(
        attachment, maintype="application", subtype=subtype,
        filename=f"{MARKER_ATTACHMENT}.{extension}",
    )
    return message.as_bytes()


# --- document_indexing: warning and note lines ----------------------------------


def test_indexing_warning_line_has_a_count_not_the_warning_texts(factory, storage, logs):
    storage.content = _email(b"\x00\x01binary", subtype="octet-stream", extension="xyz")
    _seed(factory, job=False, content_type="message/rfc822")

    document = _index(factory)

    assert document.processing_status == "Partial"
    assert MARKER_ATTACHMENT in document.processing_error  # still shown to the user
    line = _line(logs, "app.services.document_indexing", "indexed with", logging.WARNING)
    assert line.getMessage() == f"Document {DOCUMENT_ID} indexed with 1 warnings"


def test_indexing_note_line_has_a_count_not_the_note_texts(factory, storage, logs):
    storage.content = _email(b"0\x82\x01\x00" + b"\x01" * 64, subtype="pkcs7-signature", extension="p7s")
    _seed(factory, job=False, content_type="message/rfc822")

    document = _index(factory)

    assert document.processing_status == "Ready"
    with factory() as db:
        chunk = db.query(models.DocumentChunk).filter_by(document_id=DOCUMENT_ID).first()
        assert any(MARKER_ATTACHMENT in note for note in chunk.metadata_json["processing_notes"])
    line = _line(logs, "app.services.document_indexing", "indexed with", logging.INFO)
    assert line.getMessage() == f"Document {DOCUMENT_ID} indexed with 1 notes"


# --- OCR: completion lines ------------------------------------------------------


def test_pdf_vision_line_has_no_file_name(monkeypatch, logs):
    class Provider:
        def analysis_model(self):
            return "test-model"

        def structured_parse(self, **kwargs):
            return SimpleNamespace(output_parsed=VisionPdfExtraction(pages=[
                VisionPdfPage(page_number=number, text=f"{MARKER_BODY} Seite {number}") for number in (1, 2, 3)
            ]))

    monkeypatch.setattr(pdf_vision, "get_ai_provider", lambda: Provider())

    result = pdf_vision.extract_scanned_pdf_with_openai(SCANNED_PDF, file_name=f"{MARKER_FILE}.pdf", page_count=3)

    assert len(result.pages) == 3
    line = _line(logs, "app.services.pdf_vision", "PDF Vision completed", logging.INFO)
    assert (line.pages, line.model) == (3, "test-model")


def test_image_vision_line_has_no_file_name(monkeypatch, logs):
    class Provider:
        def analysis_model(self):
            return "test-model"

        def structured_parse(self, **kwargs):
            return SimpleNamespace(output_parsed=VisionImageExtraction(text=f"{MARKER_BODY} lesbarer Text"))

    monkeypatch.setattr(image_vision, "get_ai_provider", lambda: Provider())

    text = image_vision.extract_image_with_openai(b"\x89PNG\r\n\x1a\n" + b"\x00" * 64, file_name=f"{MARKER_FILE}.png")

    assert MARKER_BODY in text
    line = _line(logs, "app.services.image_vision", "Image Vision completed", logging.INFO)
    assert line.characters == len(text)


# --- document_extraction: unreadable DOCX and XLSX parts -----------------------


def _unreadable_docx_part(monkeypatch, reltype):
    part = SimpleNamespace(partname=f"/word/{MARKER_FILE}.xml")
    monkeypatch.setattr(
        document_extraction, "_docx_related_parts",
        lambda document, wanted: [part] if wanted == reltype else [],
    )

    def unreadable(part):
        raise _leak(ValueError)

    monkeypatch.setattr(document_extraction, "_docx_part_element", unreadable)


def test_unreadable_docx_comments_part_is_logged_without_name_or_text(monkeypatch, logs):
    _unreadable_docx_part(monkeypatch, document_extraction.RT.COMMENTS)

    document_extraction._load_docx_annotations(SimpleNamespace(), SimpleNamespace())

    line = _line(logs, "app.services.document_extraction", "DOCX comments part", logging.WARNING)
    assert "error_type=ValueError" in line.getMessage()


def test_unreadable_docx_footnotes_part_is_logged_without_name_or_text(monkeypatch, logs):
    _unreadable_docx_part(monkeypatch, document_extraction.RT.FOOTNOTES)

    document_extraction._load_docx_annotations(SimpleNamespace(), SimpleNamespace())

    line = _line(logs, "app.services.document_extraction", "DOCX footnote part", logging.WARNING)
    assert "error_type=ValueError" in line.getMessage()


def test_unreadable_xlsx_comments_are_logged_by_sheet_number_not_title(monkeypatch, logs):
    workbook = Workbook()
    workbook.create_sheet("Deckblatt", 0)
    worksheet = workbook.create_sheet(MARKER_SHEET)
    worksheet._worksheet_path = "xl/worksheets/sheet2.xml"
    workbook._archive = SimpleNamespace(namelist=lambda: [])

    def unreadable(path):
        raise _leak(ValueError)

    monkeypatch.setattr(document_extraction, "get_rels_path", unreadable)

    assert document_extraction._xlsx_sheet_comments(worksheet) == {}

    line = _line(logs, "app.services.document_extraction", "XLSX comments", logging.WARNING)
    assert "of sheet 3 " in line.getMessage()
    assert "error_type=ValueError" in line.getMessage()


# --- routes/ai.py ---------------------------------------------------------------


def _fake_db(results: dict) -> MagicMock:
    """Session mock: ``db.query(Model)...first()`` returns ``results[Model]``."""
    queries: dict = {}

    def query(model, *_columns):
        if model not in queries:
            q = MagicMock()
            q.filter.return_value = q
            q.order_by.return_value = q
            q.limit.return_value = q
            q.first.return_value = results.get(model)
            q.all.return_value = []
            q.update.return_value = 0
            queries[model] = q
        return queries[model]

    def refresh(obj):
        if getattr(obj, "id", None) is None:
            obj.id = 1
        if hasattr(obj, "created_at") and obj.created_at is None:
            obj.created_at = datetime.now(timezone.utc)

    db = MagicMock()
    db.query.side_effect = query
    db.refresh.side_effect = refresh
    return db


def _ai_client(db) -> TestClient:
    app = FastAPI()
    app.include_router(ai.router)
    app.dependency_overrides[get_current_user] = lambda: MANAGER
    app.dependency_overrides[get_db] = lambda: db
    return TestClient(app, raise_server_exceptions=False)


def _case() -> models.Case:
    return models.Case(
        id=3, title=f"Lieferstreit {MARKER_BODY}", company="Muster GmbH",
        category="Contract", status="In Progress", risk="Medium",
    )


def _approve_suggestion(monkeypatch, *, refresh=None, summary=None, embedding_record=None, cleanup_error=None):
    document = SimpleNamespace(id=21, case_id=None, file_name=FILE_NAME)
    suggestion = models.AIDocumentSuggestion(
        id=9, document_id=21, current_case_id=None, suggested_case_id=3, status="Pending",
    )
    db = _fake_db({
        models.AIDocumentSuggestion: suggestion,
        models.Case: _case(),
        models.Document: document,
        models.CaseEmbedding: embedding_record,
    })
    if cleanup_error is not None:
        commits = iter([None])  # the approval commit succeeds, the cleanup commit fails

        def commit():
            if next(commits, "fail") == "fail":
                raise cleanup_error

        db.commit.side_effect = commit
    monkeypatch.setattr(ai, "refresh_case_embedding", refresh or MagicMock())
    monkeypatch.setattr(ai, "_create_management_summary_record", summary or MagicMock())
    response = _ai_client(db).post(
        "/ai-suggestions/9/approve",
        json={"selected_case_id": 3, "summary": f"Vergleichsentwurf {MARKER_BODY}"},
    )
    assert response.status_code == 200, response.text
    return response


def test_suggestion_approval_embedding_failure_is_logged_without_exception_text(monkeypatch, logs):
    response = _approve_suggestion(monkeypatch, refresh=MagicMock(side_effect=_leak()))

    assert response.json()["case_search_index_update_failed"] is True
    _failure_line(logs, "app.routes.ai", "refresh failed after suggestion approval", "RuntimeError")


def test_stale_embedding_cleanup_failure_is_logged_without_exception_text(monkeypatch, logs):
    stale = models.CaseEmbedding(case_id=3, searchable_text=MARKER_BODY, embedding_model="m")

    _approve_suggestion(
        monkeypatch, refresh=MagicMock(side_effect=RuntimeError("refresh failed")),
        embedding_record=stale, cleanup_error=_data_error(),
    )

    _failure_line(logs, "app.routes.ai", "could not be deleted", "DataError")


def test_automatic_summary_failure_after_approval_is_logged_without_exception_text(monkeypatch, logs):
    response = _approve_suggestion(monkeypatch, summary=MagicMock(side_effect=_data_error()))

    assert response.json()["management_summary_created"] is False
    _failure_line(logs, "app.routes.ai", "management-summary generation failed", "DataError")


def test_management_summary_creation_failure_is_logged_without_sql_parameters(monkeypatch, logs):
    db = _fake_db({models.Case: _case()})
    monkeypatch.setattr(ai, "_create_management_summary_record", MagicMock(side_effect=_data_error()))

    response = _ai_client(db).post("/cases/3/management-summary")

    assert response.status_code == 500
    line = _failure_line(logs, "app.routes.ai", "Management-summary creation failed", "DataError")
    assert "case_id=3" in line.getMessage()
    assert line.error_category == "database"


def test_summary_approval_embedding_failure_is_logged_without_exception_text(monkeypatch, logs):
    summary = models.CaseAISummary(
        id=4, case_id=3, status="Pending", created_at=datetime.now(timezone.utc),
        short_case_summary=f"Lieferstreit {MARKER_BODY}",
        document_facts=[], document_fact_sources=[],
        uncertainty_notes=[], relevant_document_ids=[], relevant_chunk_ids=[],
    )
    db = _fake_db({models.CaseAISummary: summary, models.Case: _case()})
    monkeypatch.setattr(ai, "refresh_case_embedding", MagicMock(side_effect=_leak()))

    response = _ai_client(db).post("/case-ai-summaries/4/approve", json={})

    assert response.status_code == 200, response.text
    _failure_line(logs, "app.routes.ai", "refresh failed after management-summary approval", "RuntimeError")


# --- routes/documents.py --------------------------------------------------------


def test_new_case_embedding_failure_is_logged_without_exception_text(factory, monkeypatch, logs):
    _seed(factory, job=False, processing_status="Ready", embedding_status="Ready", chunk_count=1)
    with factory() as db:
        db.add(models.DocumentChunk(
            document_id=DOCUMENT_ID, chunk_index=0, content=TEXT_CONTENT.decode(),
            source_type="text", metadata_json={}, embedding_model="test-embedding",
        ))
        db.commit()
    monkeypatch.setattr(documents, "refresh_case_embedding", MagicMock(side_effect=_leak()))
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

    response = TestClient(app, raise_server_exceptions=False).post(
        f"/documents/{DOCUMENT_ID}/confirm-case-route",
        json={"action": "create_new", "new_case": {"title": "Kündigung Liefervertrag", "category": "Contract"}},
    )

    assert response.status_code == 200, response.text
    assert response.json()["case_search_index_update_failed"] is True
    _failure_line(logs, "app.routes.documents", "refresh failed after case creation", "RuntimeError")


# --- Background processing: cron and worker ------------------------------------


def _download_fails(storage):
    storage.download_error = StorageDownloadError(
        f"Supabase Storage download failed for {STORAGE_PATH} (404)", status_code=404
    )


def test_cron_processing_failure_is_logged_without_exception_text(factory, storage, logs):
    _download_fails(storage)
    _seed(factory)

    assert cron_processing._process_one()["status"] == "failed"

    with factory() as db:
        job = db.query(models.DocumentProcessingJob).one()
        assert job.status == "Failed"
        assert MARKER_FILE in job.last_error  # the job keeps the technical text
    line = _failure_line(logs, "app.routes.cron_processing", "Scheduled processing failed", "StorageDownloadError")
    assert line.error_category == "storage"


def test_worker_processing_failure_is_logged_without_exception_text(factory, storage, logs):
    _download_fails(storage)
    _seed(factory)

    assert document_worker.run_once() is True

    with factory() as db:
        assert db.query(models.DocumentProcessingJob).one().status == "Failed"
    line = _failure_line(logs, "caseflow.worker", "Processing document 7 failed", "StorageDownloadError")
    assert line.error_category == "storage"


def test_worker_suggestion_failure_is_logged_without_exception_text(factory, storage, monkeypatch, logs):
    _seed(factory, owner=True, content_type="text/plain", file_name=f"{MARKER_FILE}.txt")

    def failing_suggestion(*, document, db, user):
        raise _leak()

    monkeypatch.setattr(document_case_routing, "suggest_for_indexed_document", failing_suggestion)

    assert document_worker.run_once() is True

    with factory() as db:
        assert db.query(models.DocumentProcessingJob).one().status == "Ready"
    line = _failure_line(logs, "caseflow.worker", "Non-fatal case suggestion failed", "RuntimeError")
    assert "stage=suggest" in line.getMessage()


def test_worker_iteration_failure_is_logged_without_exception_text(monkeypatch, logs):
    def failing_run_once():
        raise _leak()

    monkeypatch.setattr(document_worker, "run_once", failing_run_once)
    monkeypatch.setattr(sys, "argv", ["document_worker"])
    monkeypatch.setattr(document_worker, "signal", SimpleNamespace(signal=lambda *args: None, SIGTERM=15, SIGINT=2))
    document_worker.shutdown_requested.clear()

    with pytest.raises(RuntimeError):
        document_worker.main()

    _failure_line(logs, "caseflow.worker", "Worker iteration failed", "RuntimeError")


# --- routes/tasks.py ------------------------------------------------------------


def _tasks_client(factory) -> TestClient:
    app = FastAPI()
    app.include_router(tasks.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: MANAGER
    return TestClient(app, raise_server_exceptions=False)


@pytest.fixture
def task_db(factory, monkeypatch):
    with factory() as db:
        db.add(models.User(
            id=1, email="manager@example.test", full_name="Erika Muster",
            hashed_password="x", role="Manager", is_active=True,
        ))
        db.add(models.Case(id=3, title="Lieferstreit", company="Muster GmbH",
                           category="Contract", status="In Progress", risk="Medium"))
        db.add(models.Task(id=11, case_id=3, title=f"Frist prüfen {MARKER_BODY}",
                           priority="High", status="Open"))
        db.commit()

    def failing_refresh(case):
        raise _data_error()

    monkeypatch.setattr(tasks, "refresh_risk_suggestion", failing_refresh)
    return factory


def test_task_creation_database_error_is_logged_without_sql_parameters(task_db, logs):
    response = _tasks_client(task_db).post("/cases/3/tasks", json={"title": f"Neue Frist {MARKER_BODY}"})

    assert response.status_code == 500
    assert response.json()["detail"] == "Die Aufgabe konnte nicht erstellt werden."
    line = _failure_line(logs, "app.routes.tasks", "creating task", "DataError")
    assert "case=3" in line.getMessage()


def test_task_completion_database_error_is_logged_without_sql_parameters(task_db, logs):
    response = _tasks_client(task_db).patch("/tasks/11/complete")

    assert response.status_code == 500
    assert response.json()["detail"] == "Die Aufgabe konnte nicht abgeschlossen werden."
    line = _failure_line(logs, "app.routes.tasks", "completing task", "DataError")
    assert "task=11" in line.getMessage()


def test_task_deletion_database_error_is_logged_without_sql_parameters(task_db, logs):
    response = _tasks_client(task_db).delete("/tasks/11")

    assert response.status_code == 500
    assert response.json()["detail"] == "Die Aufgabe konnte nicht gelöscht werden."
    line = _failure_line(logs, "app.routes.tasks", "deleting task", "DataError")
    assert "task=11 case=3" in line.getMessage()
