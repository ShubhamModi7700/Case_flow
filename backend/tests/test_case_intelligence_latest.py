"""Read-only endpoint for the stored case-intelligence snapshot (Sachverhalt tab).

``GET /cases/:id/assistant/intelligence/latest`` returns the latest stored
snapshot with its freshness and the audit-3.9 source check, or null. Unlike
``POST /cases/:id/assistant/intelligence`` it never starts an AI analysis:
the AI path is patched to fail, and no snapshot or ai_queries row is written.

``POST /cases/:id/assistant/intelligence`` starts an analysis and needs edit
rights on the case (``require_case_edit``), like the start button in the
Sachverhalt and Risiken tabs. A user who can only view gets 403 and nothing runs.
"""

from datetime import datetime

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
from app.routes import assistant
from app.services import ai_provider, case_intelligence
from app.services.case_intelligence_persistence import build_input_fingerprint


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
    models.AIQueryLog.__table__,
    models.AIQuerySourceLog.__table__,
    models.CaseIntelligenceSnapshot.__table__,
]

AI_CALLS: list[str] = []


def _forbidden(name):
    def call(*args, **kwargs):
        AI_CALLS.append(name)
        raise AssertionError(f"AI path called: {name}")
    return call


@pytest.fixture
def factory(monkeypatch):
    AI_CALLS.clear()
    for name in ("analyze_batches", "load_case_chunks", "create_ai_query_log"):
        monkeypatch.setattr(case_intelligence, name, _forbidden(name))
    monkeypatch.setattr(ai_provider.OpenAIProvider, "__init__", _forbidden("OpenAIProvider"))

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    with session_factory() as db:
        db.add(models.Case(id=1, title="Lieferstreit", company="Muster GmbH",
                           category="Vertragsrecht", status="In Progress", risk="Medium"))
        db.add(models.Document(id=1, case_id=1, file_name="vertrag.pdf", storage_path="documents/vertrag.pdf",
                               content_type="application/pdf", file_size=100, processing_status="Ready",
                               embedding_status="Ready", chunk_count=1))
        db.add(models.DocumentChunk(id=10, document_id=1, case_id=1, chunk_index=0, content="Vertrag",
                                    source_type="pdf", page_number=3, metadata_json={},
                                    embedding_model="test-embedding"))
        db.commit()
    yield session_factory
    engine.dispose()


MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Erika Muster")


def _client(factory, user: models.User = MANAGER) -> TestClient:
    app = FastAPI()
    app.include_router(assistant.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app, raise_server_exceptions=False)


def _current_fingerprint(db) -> str:
    case = db.get(models.Case, 1)
    tasks = db.query(models.Task).filter(models.Task.case_id == 1).all()
    documents = db.query(models.Document).filter(models.Document.case_id == 1).all()
    return build_input_fingerprint(case=case, tasks=tasks, documents=documents)


def _source(source_id, chunk_id, page):
    return {"source_id": source_id, "chunk_id": chunk_id, "document_id": 1,
            "filename": "vertrag.pdf", "page_number": page, "document_date": "01.11.2026"}


def _add_snapshot(db, *, snapshot_id, fingerprint, event, generated_at, sources=None):
    intelligence = schemas.AssistantCaseIntelligence(
        executive_summary=[schemas.AssistantEvidenceStatement(text="Lieferung ist streitig.", source_ids=["S1"])],
        key_events=[schemas.AssistantChronologyEvent(
            date="01.11.2026", event=event, significance="Beginn der Lieferpflicht.", source_ids=["S1"],
        )],
    )
    db.add(models.CaseIntelligenceSnapshot(
        id=snapshot_id, case_id=1, input_fingerprint=fingerprint,
        intelligence_json=intelligence.model_dump(mode="json"),
        work_status_json={"note": "alt"},
        sources_json=sources if sources is not None else [_source("S1", 10, 3)],
        source_document_ids=[1], generated_at=generated_at,
    ))
    db.commit()


def _row_counts(factory):
    with factory() as db:
        return (db.query(models.CaseIntelligenceSnapshot).count(), db.query(models.AIQueryLog).count())


def test_returns_stored_snapshot_as_current(factory):
    with factory() as db:
        _add_snapshot(db, snapshot_id=1, fingerprint=_current_fingerprint(db),
                      event="Vertrag geschlossen", generated_at=datetime(2026, 11, 28, 10, 0))
    before = _row_counts(factory)

    response = _client(factory).get("/cases/1/assistant/intelligence/latest")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["intelligence"]["key_events"] == [{
        "date": "01.11.2026", "event": "Vertrag geschlossen",
        "significance": "Beginn der Lieferpflicht.", "source_ids": ["S1"],
    }]
    assert body["intelligence"]["executive_summary"][0]["text"] == "Lieferung ist streitig."
    [source] = body["sources"]
    assert source["filename"] == "vertrag.pdf" and source["page_number"] == 3
    assert source["source_unavailable"] is False
    assert body["freshness"]["snapshot_id"] == 1
    assert body["freshness"]["status"] == "current"
    assert AI_CALLS == []
    assert _row_counts(factory) == before


def test_snapshot_is_outdated_when_case_changed_since(factory):
    with factory() as db:
        _add_snapshot(db, snapshot_id=1, fingerprint="vor-der-aenderung",
                      event="Vertrag geschlossen", generated_at=datetime(2026, 11, 28, 10, 0))

    response = _client(factory).get("/cases/1/assistant/intelligence/latest")

    assert response.status_code == 200, response.text
    assert response.json()["freshness"]["status"] == "outdated"
    assert AI_CALLS == []


def test_returns_the_newest_snapshot(factory):
    with factory() as db:
        _add_snapshot(db, snapshot_id=1, fingerprint="a", event="Alt",
                      generated_at=datetime(2026, 11, 20, 10, 0))
        _add_snapshot(db, snapshot_id=2, fingerprint="b", event="Neu",
                      generated_at=datetime(2026, 11, 28, 10, 0))

    response = _client(factory).get("/cases/1/assistant/intelligence/latest")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["freshness"]["snapshot_id"] == 2
    assert body["intelligence"]["key_events"][0]["event"] == "Neu"


def test_returns_null_without_snapshot_and_starts_no_analysis(factory):
    response = _client(factory).get("/cases/1/assistant/intelligence/latest")

    assert response.status_code == 200, response.text
    assert response.json() is None
    assert AI_CALLS == []
    assert _row_counts(factory) == (0, 0)


def test_missing_chunk_is_marked_unavailable(factory):
    with factory() as db:
        _add_snapshot(db, snapshot_id=1, fingerprint="x", event="Vertrag geschlossen",
                      generated_at=datetime(2026, 11, 28, 10, 0),
                      sources=[_source("S1", 999, 7), _source("S2", 10, 3)])

    response = _client(factory).get("/cases/1/assistant/intelligence/latest")

    assert response.status_code == 200, response.text
    missing, kept = response.json()["sources"]
    assert missing["source_unavailable"] is True
    assert missing["unavailable_reason"] == "reprocessed"
    assert missing["filename"] == "vertrag.pdf"
    assert missing["page_number"] is None and missing["document_date"] is None
    assert kept["source_unavailable"] is False and kept["page_number"] == 3
    with factory() as db:  # reading changes no stored row
        stored = db.get(models.CaseIntelligenceSnapshot, 1).sources_json
        assert stored[0]["page_number"] == 7


def test_unknown_case_is_404(factory):
    response = _client(factory).get("/cases/99/assistant/intelligence/latest")

    assert response.status_code == 404
    assert response.json()["detail"] == "Fall nicht gefunden"
    assert AI_CALLS == []


# --- POST /cases/:id/assistant/intelligence needs edit rights ---------------


def _user(factory, user_id, role, *, access=None) -> models.User:
    """Stored user; ``access`` None = no case_access row, else its can_edit."""
    with factory() as db:
        db.add(models.User(id=user_id, email=f"u{user_id}@example.test", full_name=f"Nutzer {user_id}",
                           hashed_password="x", role=role, is_active=True))
        if access is not None:
            db.add(models.CaseAccess(case_id=1, user_id=user_id, can_edit=access))
        db.commit()
    return models.User(id=user_id, role=role, is_active=True, full_name=f"Nutzer {user_id}")


@pytest.mark.parametrize("role, access", [
    ("Shareholder", None),   # global read access, no edit rights
    ("User", None),          # no access row
    ("User", False),         # access row with view rights only
])
def test_view_only_user_cannot_start_an_analysis(factory, role, access):
    user = _user(factory, 2, role, access=access)
    before = _row_counts(factory)

    for refresh in ("false", "true"):
        response = _client(factory, user).post(f"/cases/1/assistant/intelligence?refresh={refresh}")
        assert response.status_code == 403, response.text
        assert response.json()["detail"] == "Sie haben keine Bearbeitungsberechtigung für diesen Fall"

    assert AI_CALLS == []
    assert _row_counts(factory) == before == (0, 0)


def test_user_with_edit_rights_may_start_an_analysis(factory, monkeypatch):
    user = _user(factory, 3, "User", access=True)
    started = []

    def fake_build(*, db, user, case, force_refresh):
        started.append((user.id, case.id, force_refresh))
        return schemas.AssistantCaseIntelligenceResponse(
            intelligence=schemas.AssistantCaseIntelligence(),
            work_status=schemas.AssistantCaseWorkStatus(note=""),
        )

    monkeypatch.setattr(assistant, "build_case_intelligence", fake_build)

    response = _client(factory, user).post("/cases/1/assistant/intelligence?refresh=true")

    assert response.status_code == 200, response.text
    assert started == [(3, 1, True)]
