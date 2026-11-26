"""Regression tests for audit findings 3.1, 3.2 and 3.4 (``/analyze`` part).

3.1: ``analyze_document`` called ``retrieve_chunks()`` without the required
keyword-only ``user`` argument, so ``POST /documents/{id}/analyze`` always
failed with ``TypeError`` (HTTP 500) before the AI provider was reached.

3.2/3.4: after the LLM call the endpoint read ``new_facts``/``proposed_tasks``
(not part of ``DocumentAIAnalysis``) and ``_build_context`` read
``item.new_facts`` on confirmed suggestions (not a model column), so the
endpoint returned HTTP 500 instead of storing a suggestion.

The AI provider and the database session are mocked.
"""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock, create_autospec

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import models, schemas
from app.auth import get_current_user
from app.database import get_db
from app.routes import ai
from app.services import retrieval


def _fake_db(results: dict) -> MagicMock:
    """Session mock that routes ``db.query(Model)`` to a per-model query mock.

    ``filter``/``order_by``/``limit`` return the same query mock, so any chain
    ends in ``first()``/``all()`` configured via ``results[Model]``.
    """
    queries: dict = {}

    def query(model):
        if model not in queries:
            q = MagicMock()
            q.filter.return_value = q
            q.order_by.return_value = q
            q.limit.return_value = q
            q.first.return_value = results.get(model, {}).get("first")
            q.all.return_value = results.get(model, {}).get("all", [])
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


class _StopAtLLM(Exception):
    """Raised by the mocked AI provider to end the request at the LLM step."""


def test_analyze_document_passes_current_user_to_retrieval(monkeypatch):
    document = SimpleNamespace(
        id=11,
        case_id=None,
        embedding_status="Ready",
        file_name="vertrag.pdf",
    )
    chunk = SimpleNamespace(
        id=101,
        document_id=11,
        case_id=None,
        content="Vertragstext",
        page_number=1,
    )
    db = MagicMock()
    db.query.return_value.filter.return_value.first.return_value = document
    db.query.return_value.filter.return_value.order_by.return_value.all.return_value = [chunk]

    user = models.User(id=7, role="User")
    query_vector = [0.1, 0.2, 0.3]

    retrieve = create_autospec(retrieval.retrieve_chunks, return_value=[])
    analyze_with_llm = MagicMock(side_effect=_StopAtLLM())
    monkeypatch.setattr(ai, "create_query_embedding", lambda text: query_vector)
    monkeypatch.setattr(ai, "match_cases", lambda **kwargs: [])
    monkeypatch.setattr(ai, "retrieve_chunks", retrieve)
    monkeypatch.setattr(ai, "analyze_document_context", analyze_with_llm)

    app = FastAPI()
    app.include_router(ai.router)
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = lambda: db

    TestClient(app, raise_server_exceptions=False).post("/documents/11/analyze")

    retrieve.assert_called_once_with(
        db=db,
        user=user,
        query_embedding=query_vector,
        case_id=None,
        document_id=11,
        limit=12,
    )
    analyze_with_llm.assert_called_once()


def test_analyze_document_returns_200_and_stores_suggestion(monkeypatch):
    document = SimpleNamespace(
        id=11,
        case_id=3,
        embedding_status="Ready",
        file_name="vertrag.pdf",
    )
    case = SimpleNamespace(
        id=3,
        title="Lieferstreit",
        company="Muster GmbH",
        category="Vertragsrecht",
        status="In Progress",
        risk="Medium",
        risk_reason=None,
        next_action=None,
        primary_deadline=None,
        responsible_person=None,
        management_summary=None,
        financial_amount=None,
    )
    chunk = SimpleNamespace(
        id=101,
        document_id=11,
        case_id=3,
        content="Vertragstext",
        page_number=1,
    )
    # Real ORM instance: a missing attribute fails exactly as in production.
    confirmed = models.AIDocumentSuggestion(
        id=5,
        document_id=20,
        current_case_id=3,
        status="Approved",
        suggested_summary="Mahnung vom Lieferanten erhalten",
    )
    db = _fake_db({
        models.Document: {"first": document},
        models.Case: {"first": case},
        models.DocumentChunk: {"all": [chunk]},
        models.AIDocumentSuggestion: {"all": [confirmed]},
    })

    analysis = schemas.DocumentAIAnalysis(
        suggested_summary="Lieferant fordert Zahlung bis 15.12.2026",
        latest_development="Zahlungsaufforderung eingegangen",
        proposed_next_action="Forderung prüfen",
        suggested_risk=schemas.RiskLevel.MEDIUM,
        risk_reason="Offene Forderung",
        proposed_case=schemas.SuggestedCaseMatch(case_id=3, confidence=0.9),
        supporting_chunk_ids=[101],
    )
    analyze_with_llm = MagicMock(return_value=analysis)
    monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
    monkeypatch.setattr(ai, "match_cases", lambda **kwargs: [])
    monkeypatch.setattr(ai, "retrieve_chunks", lambda **kwargs: [])
    monkeypatch.setattr(ai, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(ai, "analyze_document_context", analyze_with_llm)

    app = FastAPI()
    app.include_router(ai.router)
    app.dependency_overrides[get_current_user] = lambda: models.User(id=7, role="User")
    app.dependency_overrides[get_db] = lambda: db

    response = TestClient(app, raise_server_exceptions=False).post(
        "/documents/11/analyze"
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "Pending"
    assert body["suggested_summary"] == analysis.suggested_summary
    assert body["current_case_id"] == 3

    stored = [
        call.args[0]
        for call in db.add.call_args_list
        if isinstance(call.args[0], models.AIDocumentSuggestion)
    ]
    assert len(stored) == 1
    assert stored[0].status == "Pending"
    assert stored[0].suggested_summary == analysis.suggested_summary
    db.commit.assert_called_once()

    analyze_with_llm.assert_called_once()
    context = analyze_with_llm.call_args.args[0]
    assert "Mahnung vom Lieferanten erhalten" in context
