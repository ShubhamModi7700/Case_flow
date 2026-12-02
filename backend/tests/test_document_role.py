"""Drafts are not evidence (Schriftsatz prüfen, decision 1).

A document chosen for a draft review gets ``document_role = "draft"``.
Retrieval and case analysis for every other AI function leave it out:

1. ``retrieve_chunks`` (chat, KI-Assistent tasks incl. brief functions,
   report, management summary, document analysis): SQL predicate.
2. ``load_case_chunks`` (Sachverhalt / Risiken).
3. ``case_intelligence._case_inputs``: scope text and fingerprint.
4. ``query_case_assistant``: coverage.
5. ``_create_management_summary_record``: documents, newest-document
   chunks, confirmed suggestions.
6. ``analyze_document``: a draft is refused; confirmed context without
   draft suggestions.

OpenAI and embeddings are mocked; SQLite stands in for PostgreSQL. The real
pgvector query is on the staging checklist.
"""

import re
from datetime import datetime, timezone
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
from app.routes import ai, assistant, documents
from app.services import case_intelligence, intelligence_batches, retrieval
from app.services.case_intelligence_persistence import build_input_fingerprint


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
    models.AIQueryLog.__table__,
    models.AIQuerySourceLog.__table__,
    models.CaseIntelligenceSnapshot.__table__,
    models.AIDocumentSuggestion.__table__,
    models.CaseAISummary.__table__,
]

MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Erika Muster")
EVIDENCE_TEXT = "BELEG_TEXT Der Kaufvertrag regelt die Lieferung."
DRAFT_TEXT = "ENTWURF_TEXT Die Teilzahlung wurde geleistet."
DRAFT_NAME = "Entwurf_Stellungnahme.docx"


def _forbidden(name):
    def call(*args, **kwargs):
        raise AssertionError(f"AI path called: {name}")
    return call


@pytest.fixture
def factory():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    with session_factory() as db:
        db.add(models.User(id=1, email="m@example.test", full_name="Erika Muster",
                           hashed_password="x", role="Manager", is_active=True))
        db.add(models.Case(id=1, title="Lieferstreit", company="Muster GmbH",
                           category="Vertragsrecht", status="In Progress", risk="Medium"))
        db.add(models.Document(id=1, case_id=1, file_name="vertrag.pdf", storage_path="d/1.pdf",
                               content_type="application/pdf", file_size=100, processing_status="Ready",
                               embedding_status="Ready", chunk_count=1,
                               uploaded_at=datetime(2026, 11, 1, tzinfo=timezone.utc),
                               processed_at=datetime(2026, 11, 1, 10, tzinfo=timezone.utc)))
        # Uploaded last: without the role it would be the "newest document".
        db.add(models.Document(id=2, case_id=1, file_name=DRAFT_NAME, storage_path="d/2.docx",
                               content_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                               file_size=100, processing_status="Ready", embedding_status="Ready", chunk_count=1,
                               uploaded_at=datetime(2026, 11, 20, tzinfo=timezone.utc),
                               processed_at=datetime(2026, 11, 20, 10, tzinfo=timezone.utc),
                               document_role="draft"))
        db.add(models.DocumentChunk(id=10, document_id=1, case_id=1, chunk_index=0, content=EVIDENCE_TEXT,
                                    source_type="pdf", page_number=1, metadata_json={},
                                    embedding_model="test-embedding"))
        db.add(models.DocumentChunk(id=20, document_id=2, case_id=1, chunk_index=0, content=DRAFT_TEXT,
                                    source_type="docx", metadata_json={"docx_part": "body"},
                                    embedding_model="test-embedding"))
        for suggestion_id, document_id, summary in ((1, 1, "BELEG_SUGGESTION"), (2, 2, "ENTWURF_SUGGESTION")):
            db.add(models.AIDocumentSuggestion(
                id=suggestion_id, document_id=document_id, current_case_id=1, suggested_summary=summary,
                status="Approved", relevant_chunk_ids=[], relevant_document_ids=[],
                reviewed_at=datetime(2026, 11, 21, tzinfo=timezone.utc),
            ))
        db.commit()
    yield session_factory
    engine.dispose()


def _client(factory, router) -> TestClient:
    app = FastAPI()
    app.include_router(router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: MANAGER
    return TestClient(app, raise_server_exceptions=False)


# --- default and API field ----------------------------------------------


def test_new_document_defaults_to_evidence(factory):
    with factory() as db:
        db.add(models.Document(id=3, case_id=1, file_name="neu.pdf", storage_path="d/3.pdf",
                               content_type="application/pdf", file_size=1))
        db.commit()
        assert db.get(models.Document, 3).document_role == "evidence"


def test_case_documents_list_returns_the_role(factory):
    response = _client(factory, documents.router).get("/cases/1/documents")

    assert response.status_code == 200, response.text
    roles = {item["id"]: item["document_role"] for item in response.json()}
    assert roles == {1: "evidence", 2: "draft"}


# --- 1. retrieve_chunks --------------------------------------------------


def test_retrieve_chunks_sql_leaves_out_drafts(monkeypatch):
    monkeypatch.setattr(retrieval, "require_case_view", lambda *args: None)
    captured = {}

    class _Db:
        def execute(self, statement, params):
            captured["sql"] = str(statement)
            return []

    retrieval.retrieve_chunks(db=_Db(), user=SimpleNamespace(id=1), query_embedding=[0.1], case_id=1)

    where = captured["sql"].split("where", 1)[1].split("select * from ranked", 1)[0]
    assert re.search(r"\bd\.document_role\s*<>\s*'draft'", where), captured["sql"]


# --- 2. load_case_chunks -------------------------------------------------


def test_case_analysis_chunks_leave_out_drafts(factory):
    with factory() as db:
        chunks = intelligence_batches.load_case_chunks(db, MANAGER, 1)

    assert [chunk["document_id"] for chunk in chunks] == [1]
    assert all(DRAFT_TEXT not in chunk["content"] for chunk in chunks)


# --- 3. case intelligence: scope and fingerprint ------------------------


def test_intelligence_documents_leave_out_drafts(factory, monkeypatch):
    captured = {}

    def analyze(question, sources, documents):
        captured["documents"] = [d.id for d in documents]
        captured["sources"] = [s["document_id"] for s in sources]
        return schemas.CaseAssistantModelAnswer(answer="ok", intelligence=schemas.AssistantCaseIntelligence())

    monkeypatch.setattr(case_intelligence, "analyze_batches", analyze)
    monkeypatch.setattr(case_intelligence, "analysis_model", lambda: "test-model")
    with factory() as db:
        case_intelligence.build_case_intelligence(db=db, user=MANAGER, case=db.get(models.Case, 1), force_refresh=True)

    assert captured == {"documents": [1], "sources": [1]}


def test_choosing_a_draft_makes_the_intelligence_snapshot_outdated(factory, monkeypatch):
    monkeypatch.setattr(case_intelligence, "analyze_batches", _forbidden("analyze_batches"))
    with factory() as db:
        draft = db.get(models.Document, 2)
        draft.document_role = "evidence"
        db.commit()
        # Snapshot made while the document was still evidence.
        case = db.get(models.Case, 1)
        fingerprint = build_input_fingerprint(case=case, tasks=[], documents=db.query(models.Document).all())
        db.add(models.CaseIntelligenceSnapshot(
            id=1, case_id=1, input_fingerprint=fingerprint, intelligence_json={},
            work_status_json={}, sources_json=[], source_document_ids=[1, 2],
        ))
        db.commit()
        assert case_intelligence.latest_case_intelligence(db=db, user=MANAGER, case=case).freshness.status == "current"

        draft.document_role = "draft"
        db.commit()
        assert case_intelligence.latest_case_intelligence(db=db, user=MANAGER, case=case).freshness.status == "outdated"


# --- 4. assistant coverage -----------------------------------------------


def test_assistant_coverage_leaves_out_drafts(factory, monkeypatch):
    chunk = dict(chunk_id=10, document_id=1, case_id=1, file_name="vertrag.pdf", content=EVIDENCE_TEXT,
                 source_type="pdf", page_number=1, sheet_name=None, email_section=None, metadata={}, similarity=0.9)
    monkeypatch.setattr(assistant, "retrieve_case_evidence", lambda **kwargs: [chunk])
    monkeypatch.setattr(assistant, "answer_case_question",
                        lambda **kwargs: schemas.CaseAssistantModelAnswer(answer="Antwort [S1]"))
    monkeypatch.setattr(assistant, "analysis_model", lambda: "test-model")

    response = _client(factory, assistant.router).post(
        "/cases/1/assistant/query", json={"question": "Was ist passiert?", "task_type": "question"})

    assert response.status_code == 200, response.text
    coverage = response.json()["coverage"]
    assert coverage["total_documents"] == 1
    assert coverage["omitted_documents"] == []


# --- 5. management summary -----------------------------------------------


class _Captured(Exception):
    pass


def test_management_summary_context_leaves_out_drafts(factory, monkeypatch):
    calls, captured = [], {}

    def retrieve(**kwargs):
        calls.append(kwargs.get("document_id"))
        return []

    def generate(context):
        captured["context"] = context
        raise _Captured()

    monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
    monkeypatch.setattr(ai, "retrieve_chunks", retrieve)
    monkeypatch.setattr(ai, "generate_management_summary", generate)
    with factory() as db, pytest.raises(_Captured):
        ai._create_management_summary_record(case=db.get(models.Case, 1), db=db, user=MANAGER, generated_by=1)

    context = captured["context"]
    assert EVIDENCE_TEXT in context  # newest evidence document's chunks
    assert "BELEG_SUGGESTION" in context
    assert DRAFT_TEXT not in context
    assert DRAFT_NAME not in context
    assert "ENTWURF_SUGGESTION" not in context
    assert 2 not in calls


# --- 6. document analysis ------------------------------------------------


def test_analyzing_a_draft_is_refused_without_ai_call(factory, monkeypatch):
    for name in ("create_query_embedding", "match_cases", "retrieve_chunks", "analyze_document_context"):
        monkeypatch.setattr(ai, name, _forbidden(name))

    response = _client(factory, ai.router).post("/documents/2/analyze")

    assert response.status_code == 409, response.text
    assert response.json()["detail"] == "Entwürfe werden nicht als Beleg analysiert."
    with factory() as db:
        assert db.query(models.AIDocumentSuggestion).count() == 2


def test_document_analysis_context_leaves_out_draft_suggestions(factory, monkeypatch):
    captured = {}

    def analyze(context):
        captured["context"] = context
        raise _Captured()

    monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1])
    monkeypatch.setattr(ai, "match_cases", lambda **kwargs: [])
    monkeypatch.setattr(ai, "retrieve_chunks", lambda **kwargs: [])
    monkeypatch.setattr(ai, "analyze_document_context", analyze)

    _client(factory, ai.router).post("/documents/1/analyze")

    assert "ENTWURF_SUGGESTION" not in captured["context"]
