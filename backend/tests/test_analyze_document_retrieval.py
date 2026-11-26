"""Regression test for audit finding 3.1.

``analyze_document`` called ``retrieve_chunks()`` without the required
keyword-only ``user`` argument, so ``POST /documents/{id}/analyze`` always
failed with ``TypeError`` (HTTP 500) before the AI provider was reached.

The AI step is mocked to raise a sentinel so the test stops at the LLM
boundary. Code after the LLM call is still affected by finding 3.2 and is
deliberately not exercised here; once 3.2 is fixed this test can be
extended to return a real ``DocumentAIAnalysis`` and assert HTTP 200.
"""

from types import SimpleNamespace
from unittest.mock import MagicMock, create_autospec

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import models
from app.auth import get_current_user
from app.database import get_db
from app.routes import ai
from app.services import retrieval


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
