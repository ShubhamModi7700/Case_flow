"""Regression tests for audit findings 3.3, 3.4, 3.8 and 4.8.

3.3: ``approve_suggestion`` read ``suggestion.proposed_tasks`` and
``payload.selected_task_indexes``, which exist in neither the model nor the
schema, so ``POST /ai-suggestions/{id}/approve`` always returned HTTP 500.

3.4: ``_build_management_context`` read ``item.new_facts`` on confirmed
suggestions, so ``POST /cases/{id}/management-summary`` returned HTTP 500 as
soon as one approved document suggestion existed.

3.8: AI values longer than their ``CaseAISummary`` column (e.g.
``responsible_role`` String(200)) made the whole summary fail on insert.

4.8: ``create_management_summary`` returned the exception name and SQL text
to the client.

The AI provider and the database session are mocked.
"""

import logging
from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy.exc import DataError

from app import models, schemas
from app.auth import get_current_user
from app.database import get_db
from app.routes import ai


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


def _client(db, user) -> TestClient:
    app = FastAPI()
    app.include_router(ai.router)
    app.dependency_overrides[get_current_user] = lambda: user
    app.dependency_overrides[get_db] = lambda: db
    return TestClient(app, raise_server_exceptions=False)


def _case() -> models.Case:
    return models.Case(
        id=3,
        title="Lieferstreit",
        company="Muster GmbH",
        category="Vertragsrecht",
        status="In Progress",
        risk="Medium",
    )


def test_approve_suggestion_returns_200_and_marks_approved(monkeypatch):
    case = _case()
    document = SimpleNamespace(id=21, case_id=None, file_name="vergleich.pdf")
    # Real ORM instance: a missing attribute fails exactly as in production.
    suggestion = models.AIDocumentSuggestion(
        id=9,
        document_id=21,
        current_case_id=None,
        suggested_case_id=3,
        status="Pending",
        suggested_summary="Vergleichsentwurf liegt vor",
    )
    db = _fake_db({
        models.AIDocumentSuggestion: {"first": suggestion},
        models.Case: {"first": case},
        models.Document: {"first": document},
    })
    user = models.User(id=7, role="User", full_name="Erika Muster")

    refresh_embedding = MagicMock()
    create_summary = MagicMock()
    monkeypatch.setattr(ai, "refresh_case_embedding", refresh_embedding)
    monkeypatch.setattr(ai, "_create_management_summary_record", create_summary)

    response = _client(db, user).post(
        "/ai-suggestions/9/approve",
        json={
            "selected_case_id": 3,
            "summary": "Vergleichsentwurf liegt vor",
            "latest_development": "Gegenseite hat Entwurf übersandt",
            "next_action": "Entwurf prüfen",
        },
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body == {
        "status": "approved",
        "case_id": 3,
        "management_summary_created": True,
        "case_search_index_update_failed": False,
    }

    assert suggestion.status == "EditedAndApproved"
    assert suggestion.reviewed_by == 7
    assert suggestion.reviewed_at is not None
    assert suggestion.suggested_latest_development == "Gegenseite hat Entwurf übersandt"
    assert document.case_id == 3

    history = [
        call.args[0]
        for call in db.add.call_args_list
        if isinstance(call.args[0], models.History)
    ]
    assert len(history) == 1
    assert history[0].change == "KI-Dokumentanalyse bestätigt"
    assert "vergleich.pdf" in history[0].note
    db.commit.assert_called()
    db.rollback.assert_not_called()
    refresh_embedding.assert_called_once()
    create_summary.assert_called_once()


def test_management_summary_succeeds_with_approved_suggestion(monkeypatch):
    case = _case()
    approved = models.AIDocumentSuggestion(
        id=5,
        document_id=20,
        current_case_id=3,
        status="Approved",
        suggested_summary="Vergleich unterzeichnet",
        suggested_latest_development="Beide Parteien haben unterschrieben",
        suggested_risk="Medium",
        reviewed_at=datetime(2026, 11, 20, tzinfo=timezone.utc),
    )
    db = _fake_db({
        models.Case: {"first": case},
        models.AIDocumentSuggestion: {"all": [approved]},
    })
    user = models.User(id=7, role="User", full_name="Erika Muster")

    result = schemas.ManagementSummaryAnalysis(
        short_case_summary="Der Streit ist durch Vergleich weitgehend geregelt.",
        document_facts=["Vergleich wurde unterzeichnet."],
        suggested_risk=schemas.RiskLevel.MEDIUM,
        risk_comment="Restrisiko bis zur Erfüllung.",
        suggested_status=schemas.CaseStatus.IN_PROGRESS,
        status_reason="Erfüllung steht noch aus.",
    )
    generate = MagicMock(return_value=result)
    monkeypatch.setattr(ai, "require_case_edit", lambda db, user, case_id: None)
    monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
    monkeypatch.setattr(ai, "retrieve_chunks", lambda **kwargs: [])
    monkeypatch.setattr(ai, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(ai, "generate_management_summary", generate)

    response = _client(db, user).post("/cases/3/management-summary")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["case_id"] == 3
    assert body["status"] == "Pending"
    assert body["short_case_summary"] == result.short_case_summary

    summaries = [
        call.args[0]
        for call in db.add.call_args_list
        if isinstance(call.args[0], models.CaseAISummary)
    ]
    assert len(summaries) == 1
    assert summaries[0].status == "Pending"

    generate.assert_called_once()
    context = generate.call_args.args[0]
    assert "Vergleich unterzeichnet" in context


def _mock_management_summary_dependencies(monkeypatch, result):
    monkeypatch.setattr(ai, "require_case_edit", lambda db, user, case_id: None)
    monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
    monkeypatch.setattr(ai, "retrieve_chunks", lambda **kwargs: [])
    monkeypatch.setattr(ai, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(
        ai, "generate_management_summary", MagicMock(return_value=result)
    )


def _summary_result(**overrides) -> schemas.ManagementSummaryAnalysis:
    values = {
        "short_case_summary": "Lieferstreit ist offen.",
        "document_facts": ["Rechnung ist unbezahlt."],
        "suggested_risk": schemas.RiskLevel.MEDIUM,
        "risk_comment": "Zahlung steht aus.",
        "suggested_status": schemas.CaseStatus.IN_PROGRESS,
        "status_reason": "Zahlung steht aus.",
    }
    values.update(overrides)
    return schemas.ManagementSummaryAnalysis(**values)


def test_management_summary_error_hides_exception_and_sql(monkeypatch, caplog):
    db = _fake_db({models.Case: {"first": _case()}})
    db.commit.side_effect = DataError(
        "INSERT INTO case_ai_summaries (responsible_role) "
        "VALUES (%(responsible_role)s)",
        {"responsible_role": "R" * 300},
        Exception("value too long for type character varying(200)"),
    )
    user = models.User(id=7, role="User", full_name="Erika Muster")
    _mock_management_summary_dependencies(monkeypatch, _summary_result())

    with caplog.at_level(logging.ERROR, logger=ai.logger.name):
        response = _client(db, user).post("/cases/3/management-summary")

    assert response.status_code == 500
    body = response.text
    for leaked in (
        "DataError",
        "Debug",
        "INSERT",
        "case_ai_summaries",
        "character varying",
        "SQL",
        "value too long",
    ):
        assert leaked not in body, f"{leaked!r} leaked to client: {body}"
    assert response.json()["detail"].startswith(
        "Die Management-Zusammenfassung konnte nicht erstellt werden."
    )
    db.rollback.assert_called()

    # The failure is still logged server-side, by type and category; the
    # exception text (SQL and parameters) stays out of the log too.
    errors = [
        record
        for record in caplog.records
        if record.levelno == logging.ERROR and getattr(record, "error_type", None)
    ]
    assert errors
    assert errors[0].error_type == "DataError"
    assert errors[0].error_category == "database"


def test_management_summary_truncates_long_responsible_role(monkeypatch):
    db = _fake_db({models.Case: {"first": _case()}})
    user = models.User(id=7, role="User", full_name="Erika Muster")
    long_role = "Rechtsabteilung " + "R" * 284
    assert len(long_role) == 300
    _mock_management_summary_dependencies(
        monkeypatch, _summary_result(responsible_role=long_role)
    )

    response = _client(db, user).post("/cases/3/management-summary")

    assert response.status_code == 200, response.text
    column_length = models.CaseAISummary.__table__.c.responsible_role.type.length
    assert column_length == 200

    summaries = [
        call.args[0]
        for call in db.add.call_args_list
        if isinstance(call.args[0], models.CaseAISummary)
    ]
    assert len(summaries) == 1
    assert summaries[0].responsible_role == long_role[:column_length]
    assert response.json()["responsible_role"] == long_role[:column_length]
    db.commit.assert_called()
