"""Automatic analysis after upload (docs/plan.md, "Automatische Analyse nach Upload").

After indexing, the worker runs the document analysis of the "KI analysieren"
button for a case document and stores the Pending suggestion. Once the last
pending document of a case is done, it refreshes the case once: the
Sachverhalt/Risiken snapshot and a Pending management summary. Nothing is
applied to the case.

Rules covered here:
- drafts, documents without a case and documents that already have an
  analysis for their current text are skipped (no AI call);
- one analysis per text version: worker retries and a re-index with the same
  text do not repeat it;
- a failing analysis or case refresh never fails the job, is stored without
  text and is not repeated automatically;
- a batch for one case leads to exactly one case refresh, after the last
  document;
- GET /cases/{id}/analysis-status reports pending, done and failed.

The module imports no symbol introduced by the change, so on the old code it
fails on its assertions (no analysis, 404 for the status endpoint).

SQLite in memory; storage, embeddings, retrieval and every AI call are
mocked. No network, no real database, no real OpenAI.
"""

import logging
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

from app import models, schemas
from app.auth import get_current_user
from app.database import Base, get_db
from app.routes import ai
from app.services import case_intelligence, document_case_routing, document_indexing, document_jobs
from app.services.document_case_routing import DocumentCaseRouteSuggestion
from scripts import document_worker


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Task.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.DocumentProcessingJob.__table__,
    models.DocumentCaseRoutingEvent.__table__,
    models.DocumentUploadBatch.__table__,
    models.DocumentUploadBatchItem.__table__,
    models.AIDocumentSuggestion.__table__,
    models.AIQueryLog.__table__,
    models.AIQuerySourceLog.__table__,
    models.CaseIntelligenceSnapshot.__table__,
    # Suggested deadlines of the analysis (step 25, part 3) and their history.
    models.CaseDeadline.__table__,
    models.History.__table__,
]

OWNER_ID = 5
SECRET = "MARKERTEXT Kontonummer DE001234 Vergleichsangebot"
TEXT_CONTENT = f"Schreiben der Gegenseite zum Lieferstreit. {SECRET}. Frist bis Monatsende.".encode()


def _naive_utc_now() -> datetime:
    # SQLite drops tzinfo on DateTime(timezone=True); keep comparisons consistent.
    return datetime.now(timezone.utc).replace(tzinfo=None)


@pytest.fixture
def factory(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    monkeypatch.setattr(document_worker, "SessionLocal", session_factory)
    monkeypatch.setattr(document_jobs, "now", _naive_utc_now)
    with session_factory() as db:
        db.add(models.User(id=OWNER_ID, email="owner@example.test", full_name="Owner",
                           hashed_password="x", role="Manager", is_active=True))
        db.add(models.Case(id=1, title="Lieferstreit", company="Muster GmbH",
                           category="Vertragsrecht", status="In Progress", risk="Medium"))
        db.add(models.Case(id=2, title="Mietsache", company="Beispiel AG",
                           category="Vertragsrecht", status="In Progress", risk="Low"))
        db.add(models.DocumentUploadBatch(id="batch-1", owner_id=OWNER_ID))
        db.commit()
    yield session_factory
    engine.dispose()


@pytest.fixture
def storage(monkeypatch):
    state = SimpleNamespace(content=TEXT_CONTENT)
    monkeypatch.setattr(document_indexing, "download_object", lambda path: state.content)
    monkeypatch.setattr(document_indexing, "create_embeddings", lambda texts: [[0.0] * 1536 for _ in texts])
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    return state


@pytest.fixture
def ai_calls(monkeypatch):
    """Mock every AI call of the document analysis and of the case refresh.

    ``calls.analysis_error`` / ``calls.refresh_error`` make the next calls fail.
    The case refresh runs the real ``build_case_intelligence`` (ai_queries row,
    snapshot) with only the model call (``analyze_batches``) mocked.
    """
    calls = SimpleNamespace(analysis=[], refresh=0, summary=[], analysis_error=None, refresh_error=None)

    def analyze_document_context(context):
        calls.analysis.append(context)
        if calls.analysis_error:
            raise calls.analysis_error
        return schemas.DocumentAIAnalysis(
            suggested_summary="Gegenseite fordert Zahlung",
            latest_development="Schreiben eingegangen",
            proposed_next_action="Forderung prüfen",
            suggested_risk=schemas.RiskLevel.MEDIUM,
            risk_reason="Offene Forderung",
            proposed_case=schemas.SuggestedCaseMatch(case_id=1, confidence=0.9),
            supporting_chunk_ids=[],
        )

    def analyze_batches(question, sources, documents, **kwargs):
        calls.refresh += 1
        if calls.refresh_error:
            raise calls.refresh_error
        return schemas.CaseAssistantModelAnswer(
            answer="ok", intelligence=schemas.AssistantCaseIntelligence(),
        )

    def create_summary(*, case, db, user, generated_by):
        calls.summary.append((case.id, generated_by))

    monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
    monkeypatch.setattr(ai, "match_cases", lambda **kwargs: [])
    monkeypatch.setattr(ai, "retrieve_chunks", lambda **kwargs: [])
    monkeypatch.setattr(ai, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(ai, "analyze_document_context", analyze_document_context)
    monkeypatch.setattr(ai, "_create_management_summary_record", create_summary)
    monkeypatch.setattr(case_intelligence, "analyze_batches", analyze_batches)
    monkeypatch.setattr(case_intelligence, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(case_intelligence, "load_case_chunks", lambda db, user, case_id: [])
    return calls


def _seed(factory, document_id, *, case_id=1, indexed=True, batch="batch-1", role="evidence",
          text=None, job=True):
    """A document of the upload batch; ``indexed`` seeds a Ready document with one chunk."""
    with factory() as db:
        db.add(models.Document(
            id=document_id, case_id=case_id, file_name=f"dokument-{document_id}.txt",
            storage_path=f"documents/dokument-{document_id}.txt", content_type="text/plain",
            file_size=100, document_role=role,
            processing_status="Ready" if indexed else "Uploaded",
            embedding_status="Ready" if indexed else "Pending",
            chunk_count=1 if indexed else 0,
            processed_at=_naive_utc_now() - timedelta(hours=1) if indexed else None,
        ))
        if indexed:
            db.add(models.DocumentChunk(
                id=document_id * 10, document_id=document_id, case_id=case_id, chunk_index=0,
                content=text or f"Text des Dokuments {document_id}", source_type="text",
                page_number=None, metadata_json={}, embedding_model="test-embedding",
            ))
        if job:
            db.add(models.DocumentProcessingJob(
                document_id=document_id, status="Pending", attempts=0,
                available_at=_naive_utc_now() - timedelta(minutes=10) + timedelta(seconds=document_id),
                updated_at=_naive_utc_now(),
            ))
        if batch:
            db.add(models.DocumentUploadBatchItem(
                id=f"item-{document_id}", batch_id=batch, filename=f"dokument-{document_id}.txt",
                document_id=document_id, upload_status="Uploaded",
            ))
        db.commit()


def _suggestions(factory, document_id=None):
    with factory() as db:
        query = db.query(models.AIDocumentSuggestion)
        if document_id is not None:
            query = query.filter(models.AIDocumentSuggestion.document_id == document_id)
        return query.order_by(models.AIDocumentSuggestion.id).all()


def _job(factory, document_id):
    with factory() as db:
        return db.query(models.DocumentProcessingJob).filter_by(document_id=document_id).first()


def _requeue(factory, document_id):
    """The job is claimed again, as after a worker crash (expired lease)."""
    with factory() as db:
        job = db.query(models.DocumentProcessingJob).filter_by(document_id=document_id).first()
        job.status = "Pending"
        job.available_at = _naive_utc_now() - timedelta(seconds=1)
        db.commit()


def _snapshots(factory, case_id=1):
    with factory() as db:
        return db.query(models.CaseIntelligenceSnapshot).filter_by(case_id=case_id).count()


def _client(factory):
    app = FastAPI()
    app.include_router(ai.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    with factory() as db:
        owner = db.get(models.User, OWNER_ID)
    app.dependency_overrides[get_current_user] = lambda: owner
    return TestClient(app, raise_server_exceptions=False)


def _status(factory, case_id=1) -> dict:
    response = _client(factory).get(f"/cases/{case_id}/analysis-status")
    assert response.status_code == 200, response.text
    body = response.json()
    body["by_document"] = {item["document_id"]: item["status"] for item in body["documents"]}
    return body


def _route_to(monkeypatch, case_id):
    """Routing suggests ``case_id`` and the auto-assignment gate passes."""
    def suggest(*, document, db, user):
        return DocumentCaseRouteSuggestion(
            decision="existing_case" if case_id else "uncertain", suggested_case_id=case_id,
            confidence=0.99 if case_id else 0.0, reason="Test",
        ), []

    monkeypatch.setattr(document_case_routing, "suggest_for_indexed_document", suggest)
    monkeypatch.setattr(document_worker, "_auto_assignment_candidate", lambda *args: case_id)


# --- 1. Document analysis after indexing ------------------------------------


def test_worker_analyses_an_indexed_case_document_once(factory, storage, ai_calls):
    _seed(factory, 1, indexed=False)

    assert document_worker.run_once() is True

    assert len(ai_calls.analysis) == 1
    rows = _suggestions(factory, 1)
    assert len(rows) == 1
    assert rows[0].status == "Pending"
    assert rows[0].current_case_id == 1
    assert rows[0].created_by == OWNER_ID
    assert rows[0].raw_response["trigger"] == "worker"
    assert len(rows[0].raw_response["source_text_sha256"]) == 64
    assert _job(factory, 1).status == "Ready"

    # Re-index with the same text (retry button): same version, no new call.
    with factory() as db:
        document_jobs.enqueue(db, 1, retry=True)
        db.commit()
    assert document_worker.run_once() is True
    assert len(ai_calls.analysis) == 1
    assert len(_suggestions(factory, 1)) == 1
    assert ai_calls.refresh == 1

    # New text is a new version: analysed again.
    storage.content = "Neues Schreiben mit anderem Inhalt zum Lieferstreit.".encode()
    with factory() as db:
        document_jobs.enqueue(db, 1, retry=True)
        db.commit()
    assert document_worker.run_once() is True
    assert len(ai_calls.analysis) == 2


def test_worker_analysis_adds_the_document_deadlines_as_suggestions(factory, storage, ai_calls, monkeypatch):
    """Step 25, part 3: the automatic analysis fills the deadline list like the button."""
    storage.content = (
        "Mahnung zum Lieferstreit. Bitte zahlen Sie den offenen Betrag bis zum 15.01.2027. "
        "Rechnungsdatum: 02.11.2026."
    ).encode()

    def analyze_document_context(context):
        ai_calls.analysis.append(context)
        return schemas.DocumentAIAnalysis(
            suggested_summary="Mahnung",
            proposed_case=schemas.SuggestedCaseMatch(case_id=1, confidence=0.9),
            deadlines=[
                schemas.ExtractedDeadline(
                    deadline_type="Zahlungsfrist", due_date="2027-01-15", description="Betrag zahlen",
                    source_quote="Bitte zahlen Sie den offenen Betrag bis zum 15.01.2027.", page=None,
                ),
                # The invoice date with an invented quote: dropped by the code check.
                schemas.ExtractedDeadline(
                    deadline_type="Zahlungsfrist", due_date="2026-11-02", description="Rechnung",
                    source_quote="Zahlbar bis 02.11.2026.", page=None,
                ),
            ],
        )

    monkeypatch.setattr(ai, "analyze_document_context", analyze_document_context)
    _seed(factory, 1, indexed=False)

    assert document_worker.run_once() is True

    [suggestion] = _suggestions(factory, 1)
    assert suggestion.status == "Pending"
    with factory() as db:
        rows = db.query(models.CaseDeadline).filter_by(case_id=1).all()
    assert [(row.due_date.isoformat(), row.deadline_type, row.status) for row in rows] == [
        ("2027-01-15", "Zahlungsfrist", "suggested")
    ]
    assert rows[0].source_document_id == 1
    assert rows[0].source_suggestion_id == suggestion.id
    assert rows[0].created_by == OWNER_ID
    assert any("02.11.2026" in note for note in suggestion.raw_response["uncertainty_notes"])
    assert _job(factory, 1).status == "Ready"


def test_worker_analysis_keeps_deadlines_without_a_fixed_date(factory, storage, ai_calls, monkeypatch):
    """Follow-up to part 3: the automatic analysis keeps relative deadlines and
    dropped items as structured items for KI-Prüfung, like the button."""
    storage.content = (
        "Mahnung zum Lieferstreit. Bitte nehmen Sie innerhalb von 14 Tagen nach Zugang dieses "
        "Schreibens Stellung."
    ).encode()

    def analyze_document_context(context):
        ai_calls.analysis.append(context)
        return schemas.DocumentAIAnalysis(
            suggested_summary="Mahnung",
            proposed_case=schemas.SuggestedCaseMatch(case_id=1, confidence=0.9),
            deadlines=[
                schemas.ExtractedDeadline(
                    deadline_type="Zahlungsfrist", due_date="2026-11-02", description="Rechnung",
                    source_quote="Zahlbar bis 02.11.2026.", page=None,
                ),
            ],
            relative_deadlines=[
                schemas.RelativeDeadline(
                    deadline_type="Antwortfrist", description="Stellung nehmen",
                    source_quote="Bitte nehmen Sie innerhalb von 14 Tagen nach Zugang dieses Schreibens Stellung.",
                    trigger_event="Zugang dieses Schreibens", page=None,
                ),
            ],
        )

    monkeypatch.setattr(ai, "analyze_document_context", analyze_document_context)
    _seed(factory, 1, indexed=False)

    assert document_worker.run_once() is True

    [suggestion] = _suggestions(factory, 1)
    assert [(item["key"], item["kind"], item["deadline_type"], item["quote_found"])
            for item in suggestion.undated_deadlines] == [
        ("u0", "relative", "Antwortfrist", True),
        ("u1", "dropped", "Zahlungsfrist", False),
    ]
    assert suggestion.undated_deadlines[0]["trigger_event"] == "Zugang dieses Schreibens"
    with factory() as db:
        assert db.query(models.CaseDeadline).filter_by(case_id=1).count() == 0


def test_worker_retry_of_the_same_job_does_not_repeat_the_analysis(factory, ai_calls):
    _seed(factory, 1)

    document_worker.run_once()
    _requeue(factory, 1)
    document_worker.run_once()

    assert len(ai_calls.analysis) == 1
    assert len(_suggestions(factory, 1)) == 1
    assert ai_calls.refresh == 1
    assert len(ai_calls.summary) == 1


def test_worker_analyses_an_auto_assigned_document(factory, storage, ai_calls, monkeypatch):
    _route_to(monkeypatch, 1)
    _seed(factory, 1, case_id=None, indexed=False)

    document_worker.run_once()

    with factory() as db:
        assert db.get(models.Document, 1).case_id == 1
    rows = _suggestions(factory, 1)
    assert [row.status for row in rows] == ["Pending"]
    assert rows[0].current_case_id == 1
    assert len(ai_calls.analysis) == 1


@pytest.mark.parametrize("variant", ["draft", "unassigned", "same_text", "legacy_row", "no_upload_owner"])
def test_worker_skips_documents_that_need_no_analysis(factory, ai_calls, monkeypatch, variant):
    if variant == "draft":
        _seed(factory, 1, role="draft")
    elif variant == "unassigned":
        _route_to(monkeypatch, None)
        _seed(factory, 1, case_id=None)
    elif variant == "no_upload_owner":
        _seed(factory, 1, batch=None)
    else:
        _seed(factory, 1)
        # First analysis through the endpoint ("KI analysieren").
        assert _client(factory).post("/documents/1/analyze").status_code == 200
        if variant == "legacy_row":
            # A row from before this change: no text version stored.
            with factory() as db:
                row = db.query(models.AIDocumentSuggestion).one()
                row.raw_response = {"suggested_summary": "alt"}
                db.commit()
        ai_calls.analysis.clear()
    before = len(_suggestions(factory))

    document_worker.run_once()

    assert ai_calls.analysis == []
    assert len(_suggestions(factory)) == before
    assert _job(factory, 1).status == "Ready"
    assert ai_calls.refresh == 0


def test_manual_analysis_stores_trigger_and_text_version(factory, ai_calls):
    _seed(factory, 1, job=False)

    response = _client(factory).post("/documents/1/analyze")

    assert response.status_code == 200, response.text
    row = _suggestions(factory, 1)[0]
    assert row.raw_response["trigger"] == "manual"
    assert len(row.raw_response["source_text_sha256"]) == 64


# --- 2. Failures never fail the job -----------------------------------------


def test_failing_analysis_leaves_the_job_successful_and_logs_no_text(factory, ai_calls, caplog):
    _seed(factory, 1, text=f"Erstes Dokument. {SECRET}")
    _seed(factory, 2)
    ai_calls.analysis_error = RuntimeError(f"Modell lehnt ab: {SECRET}")
    caplog.set_level(logging.DEBUG)

    document_worker.run_once()
    ai_calls.analysis_error = None
    document_worker.run_once()

    assert _job(factory, 1).status == "Ready"
    assert _job(factory, 1).last_error is None
    with factory() as db:
        assert db.get(models.Document, 1).processing_status == "Ready"
    failed = _suggestions(factory, 1)
    assert [row.status for row in failed] == ["Failed"]
    assert set(failed[0].raw_response) == {"trigger", "source_text_sha256", "failure_category"}
    assert failed[0].suggested_summary is None
    # The other document of the batch is still analysed.
    assert [row.status for row in _suggestions(factory, 2)] == ["Pending"]
    assert SECRET not in caplog.text
    assert "Non-fatal document analysis failed" in caplog.text

    status = _status(factory)
    assert status["by_document"] == {1: "failed", 2: "done"}
    # The failure marker is not a suggestion for KI-Prüfung.
    listed = _client(factory).get("/cases/1/ai-suggestions").json()
    assert [item["document_id"] for item in listed] == [2]

    # Not repeated automatically on a later run of the same job.
    _requeue(factory, 1)
    document_worker.run_once()
    assert len(_suggestions(factory, 1)) == 1

    # The retry button calls the existing endpoint.
    assert _client(factory).post("/documents/1/analyze").status_code == 200
    assert _status(factory)["by_document"][1] == "done"


def test_failing_case_refresh_leaves_the_job_successful_and_is_not_repeated(factory, ai_calls, caplog):
    _seed(factory, 1)
    ai_calls.refresh_error = RuntimeError(f"Teilbestand: {SECRET}")
    caplog.set_level(logging.DEBUG)

    document_worker.run_once()

    assert _job(factory, 1).status == "Ready"
    assert ai_calls.refresh == 1
    assert len(ai_calls.summary) == 1  # the summary part runs on its own
    assert SECRET not in caplog.text
    assert "stage=intelligence" in caplog.text
    assert _status(factory)["case_status"] == "failed"

    _requeue(factory, 1)
    document_worker.run_once()
    assert ai_calls.refresh == 1
    assert len(ai_calls.summary) == 1


# --- 3. One case refresh per batch ------------------------------------------


def test_a_batch_for_one_case_triggers_exactly_one_refresh_after_the_last_document(factory, ai_calls, caplog):
    caplog.set_level(logging.INFO)
    for document_id in (1, 2, 3):
        _seed(factory, document_id)

    document_worker.run_once()
    document_worker.run_once()
    assert ai_calls.refresh == 0
    assert ai_calls.summary == []
    status = _status(factory)
    assert status["case_status"] == "running"
    assert status["by_document"] == {1: "done", 2: "done", 3: "pending"}

    document_worker.run_once()

    assert len(ai_calls.analysis) == 3
    assert ai_calls.refresh == 1
    assert ai_calls.summary == [(1, OWNER_ID)]
    assert _snapshots(factory) == 1
    status = _status(factory)
    assert status["case_status"] == "done"
    assert status["finished_at"] is not None
    assert status["by_document"] == {1: "done", 2: "done", 3: "done"}
    assert [record.getMessage() for record in caplog.records if record.levelno >= logging.WARNING] == []


def test_an_unassigned_document_of_the_batch_delays_the_refresh(factory, ai_calls, monkeypatch):
    _route_to(monkeypatch, 1)
    _seed(factory, 1)
    _seed(factory, 2, case_id=None)  # may still be routed into case 1

    document_worker.run_once()
    assert ai_calls.refresh == 0

    document_worker.run_once()  # auto-assigned to case 1, the last document

    assert ai_calls.refresh == 1
    assert ai_calls.summary == [(1, OWNER_ID)]


def test_a_batch_across_two_cases_refreshes_each_case_once(factory, ai_calls):
    _seed(factory, 1, case_id=1)
    _seed(factory, 2, case_id=2)
    _seed(factory, 3, case_id=1)

    for _ in range(3):
        document_worker.run_once()

    assert ai_calls.refresh == 2
    assert sorted(ai_calls.summary) == [(1, OWNER_ID), (2, OWNER_ID)]
    assert _snapshots(factory, 1) == 1
    assert _snapshots(factory, 2) == 1


def test_case_without_automatic_analysis_has_no_case_status(factory, ai_calls):
    _seed(factory, 1, job=False)

    status = _status(factory)

    assert status["case_status"] is None
    assert status["documents"] == []
