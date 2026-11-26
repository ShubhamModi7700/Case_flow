"""Regression tests for audit finding 4.7 (exceptions swallowed or only logged).

* ``confirm_document_case_route`` (create_new): a failed
  ``refresh_case_embedding`` was rolled back silently. It must be logged with
  document and case id and reported as ``case_search_index_update_failed``.
* ``approve_suggestion``: same, and the stale case embedding was deleted
  without a log entry; a failing cleanup turned the committed approval into
  HTTP 500.
* ``document_worker.run_once``: a non-fatal case-suggestion failure was
  logged with the document id only (no job, attempt or failing step).

What succeeds today must keep succeeding: the case is created / the approval
is committed, and the response stays HTTP 200.

Databases are in-memory SQLite or a MagicMock session; the embedding API and
the case-routing LLM are mocked. No network, no real DB.
"""

import logging
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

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
from app.routes import ai, documents
from app.services import document_case_routing, document_jobs
from scripts import document_worker


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Task.__table__,  # read by refresh_risk_suggestion
    models.History.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.DocumentProcessingJob.__table__,
    models.DocumentCaseRoutingEvent.__table__,
    models.DocumentUploadBatch.__table__,
    models.DocumentUploadBatchItem.__table__,
]

EMBEDDING_ERROR = "embedding service unavailable"
# By name, so the test also runs (and fails on the assertions) without the logger.
DOCUMENTS_LOGGER = "app.routes.documents"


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
    yield session_factory
    engine.dispose()


def _seed_document(factory, **overrides):
    values = dict(
        id=1,
        file_name="kuendigung.pdf",
        storage_path="documents/kuendigung.pdf",
        content_type="application/pdf",
        file_size=100,
        processing_status="Ready",
        embedding_status="Ready",
        chunk_count=1,
    )
    values.update(overrides)
    with factory() as db:
        db.add(models.Document(**values))
        db.add(models.DocumentChunk(
            document_id=values["id"],
            chunk_index=0,
            content="Kündigung des Liefervertrags Muster GmbH",
            source_type="text",
            metadata_json={},
            embedding_model="test-embedding",
        ))
        db.commit()


def _documents_client(factory) -> TestClient:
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
        id=1, role="Manager", full_name="Erika Muster", is_active=True
    )
    return TestClient(app, raise_server_exceptions=False)


def _confirm_new_case(factory):
    return _documents_client(factory).post(
        "/documents/1/confirm-case-route",
        json={
            "action": "create_new",
            "new_case": {"title": "Kündigung Liefervertrag", "category": "Contract"},
        },
    )


def _error_records(caplog, logger_name):
    return [
        record
        for record in caplog.records
        if record.name == logger_name
        and record.levelno == logging.ERROR
        and record.exc_info
    ]


# --- confirm_document_case_route --------------------------------------------


def test_confirm_new_case_reports_and_logs_failed_index_refresh(factory, monkeypatch, caplog):
    _seed_document(factory)

    def failing_refresh(*, case, db):
        raise RuntimeError(EMBEDDING_ERROR)

    monkeypatch.setattr(documents, "refresh_case_embedding", failing_refresh)

    with caplog.at_level(logging.ERROR, logger=DOCUMENTS_LOGGER):
        response = _confirm_new_case(factory)

    # What succeeded before still succeeds: case created, document assigned.
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["action"] == "created_new"
    case_id = body["case_id"]
    with factory() as db:
        assert db.get(models.Case, case_id).title == "Kündigung Liefervertrag"
        assert db.get(models.Document, 1).case_id == case_id

    # The failure is visible to the caller ...
    assert body["case_search_index_update_failed"] is True
    assert EMBEDDING_ERROR not in response.text

    # ... and logged with document and case id.
    errors = _error_records(caplog, DOCUMENTS_LOGGER)
    assert len(errors) == 1
    message = errors[0].getMessage()
    assert "document=1" in message
    assert f"case={case_id}" in message
    assert isinstance(errors[0].exc_info[1], RuntimeError)


def test_confirm_new_case_without_index_failure_keeps_flag_false(factory, monkeypatch, caplog):
    _seed_document(factory)
    refreshed = []
    monkeypatch.setattr(
        documents,
        "refresh_case_embedding",
        lambda *, case, db: refreshed.append(case.id),
    )

    with caplog.at_level(logging.ERROR, logger=DOCUMENTS_LOGGER):
        response = _confirm_new_case(factory)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["case_search_index_update_failed"] is False
    assert refreshed == [body["case_id"]]
    assert _error_records(caplog, DOCUMENTS_LOGGER) == []


# --- approve_suggestion ----------------------------------------------------


def _fake_db(results: dict) -> MagicMock:
    """Session mock: ``db.query(Model)...first()`` returns ``results[Model]``.

    Same pattern as ``tests/test_ai_suggestion_endpoints.py``.
    """
    queries: dict = {}

    def query(model):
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

    db = MagicMock()
    db.query.side_effect = query
    return db


def _ai_client(db, user) -> TestClient:
    app = FastAPI()
    app.include_router(ai.router)
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = lambda: db
    return TestClient(app, raise_server_exceptions=False)


def _approve(monkeypatch, *, embedding_record, cleanup_fails=False):
    case = models.Case(
        id=3, title="Lieferstreit", company="Muster GmbH",
        category="Contract", status="In Progress", risk="Medium",
    )
    document = SimpleNamespace(id=21, case_id=None, file_name="vergleich.pdf")
    suggestion = models.AIDocumentSuggestion(
        id=9,
        document_id=21,
        current_case_id=None,
        suggested_case_id=3,
        status="Pending",
    )
    db = _fake_db({
        models.AIDocumentSuggestion: suggestion,
        models.Case: case,
        models.Document: document,
        models.CaseEmbedding: embedding_record,
    })
    if cleanup_fails:
        commits = iter([None])  # the approval commit succeeds, the cleanup commit fails

        def commit():
            if next(commits, "fail") == "fail":
                raise RuntimeError("database connection lost")

        db.commit.side_effect = commit

    def failing_refresh(*, case, db):
        raise RuntimeError(EMBEDDING_ERROR)

    monkeypatch.setattr(ai, "refresh_case_embedding", failing_refresh)
    monkeypatch.setattr(ai, "_create_management_summary_record", MagicMock())
    user = models.User(id=7, role="User", full_name="Erika Muster")
    response = _ai_client(db, user).post(
        "/ai-suggestions/9/approve",
        json={"selected_case_id": 3, "summary": "Vergleichsentwurf liegt vor"},
    )
    return response, db, suggestion


def test_approve_reports_and_logs_failed_index_refresh(monkeypatch, caplog):
    stale = models.CaseEmbedding(case_id=3, searchable_text="alt", embedding_model="m")

    with caplog.at_level(logging.WARNING, logger=ai.logger.name):
        response, db, suggestion = _approve(monkeypatch, embedding_record=stale)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "approved"
    assert body["case_search_index_update_failed"] is True
    assert suggestion.status == "EditedAndApproved"
    db.delete.assert_called_once_with(stale)

    errors = _error_records(caplog, ai.logger.name)
    assert len(errors) == 1
    message = errors[0].getMessage()
    assert "document=21" in message and "case=3" in message
    assert isinstance(errors[0].exc_info[1], RuntimeError)

    warnings = [
        record for record in caplog.records
        if record.name == ai.logger.name and record.levelno == logging.WARNING
    ]
    assert len(warnings) == 1
    assert "deleted" in warnings[0].getMessage()
    assert "document=21" in warnings[0].getMessage()
    assert "case=3" in warnings[0].getMessage()


def test_approve_keeps_committed_approval_when_embedding_cleanup_fails(monkeypatch, caplog):
    stale = models.CaseEmbedding(case_id=3, searchable_text="alt", embedding_model="m")

    with caplog.at_level(logging.ERROR, logger=ai.logger.name):
        response, db, suggestion = _approve(
            monkeypatch, embedding_record=stale, cleanup_fails=True
        )

    assert response.status_code == 200, response.text
    assert response.json()["case_search_index_update_failed"] is True
    assert suggestion.status == "EditedAndApproved"

    messages = [record.getMessage() for record in _error_records(caplog, ai.logger.name)]
    assert any("refresh failed" in m and "document=21" in m and "case=3" in m for m in messages)
    assert any("could not be deleted" in m and "document=21" in m and "case=3" in m for m in messages)


# --- document_worker.run_once ----------------------------------------------


def test_worker_logs_case_suggestion_failure_with_context(factory, monkeypatch, caplog):
    _seed_document(factory)
    with factory() as db:
        db.add(models.User(
            id=5, email="owner@example.test", full_name="Owner",
            hashed_password="x", role="User", is_active=True,
        ))
        db.add(models.DocumentUploadBatch(id="batch-1", owner_id=5))
        db.add(models.DocumentUploadBatchItem(
            id="item-1", batch_id="batch-1", filename="kuendigung.pdf",
            document_id=1, upload_status="Uploaded",
        ))
        db.add(models.DocumentProcessingJob(document_id=1, status="Pending", attempts=0))
        db.commit()

    def failing_suggestion(*, document, db, user):
        raise RuntimeError("routing model unavailable")

    monkeypatch.setattr(
        document_case_routing, "suggest_for_indexed_document", failing_suggestion
    )
    # SQLite drops tzinfo on DateTime(timezone=True); keep comparisons consistent.
    monkeypatch.setattr(
        document_jobs, "now",
        lambda: datetime.now(timezone.utc).replace(tzinfo=None),
    )

    with caplog.at_level(logging.ERROR, logger=document_worker.log.name):
        assert document_worker.run_once() is True

    # Non-fatal: the job still completes, no suggestion is recorded.
    with factory() as db:
        job = db.query(models.DocumentProcessingJob).filter_by(document_id=1).one()
        assert job.status == "Ready"
        assert db.query(models.DocumentCaseRoutingEvent).count() == 0

    errors = _error_records(caplog, document_worker.log.name)
    assert len(errors) == 1
    message = errors[0].getMessage()
    assert "document=1" in message
    assert f"job={job.id}" in message
    assert "attempt=1" in message
    assert "stage=suggest" in message
    assert isinstance(errors[0].exc_info[1], RuntimeError)
