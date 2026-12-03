"""Phase 3 cleanup: Schriftsatzvorbereitung and Fallbericht removed.

The KI-Assistent tab is now the KI-Chat. Its former tasks brief_evidence,
brief_outline, brief_draft, brief_review (Schriftsatzvorbereitung) and report
(Fallbericht) are refused with 410 and a fixed German text, before any audit
row, retrieval or AI call. Their schema fields, prompts and the route
GET …/assistant/work-status are gone; CASE_ASSISTANT_PROMPT_VERSION is v24.

Guards that pass on the old code too, by design: old ai_queries rows and old
stored chat answers with the removed fields still load.

In-memory SQLite. Retrieval and the AI answer are stand-ins; the audit log is
the real one, so its rows can be counted.
"""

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
from app.prompts import case_assistant
from app.routes import assistant
from app.services import case_qa


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.AIQueryLog.__table__,
    models.AIQuerySourceLog.__table__,
    models.AssistantChatConversation.__table__,
    models.AssistantChatMessage.__table__,
]

REMOVED = ["brief_evidence", "brief_outline", "brief_draft", "brief_review", "report"]
REMOVED_DETAIL = (
    "Diese Funktion gibt es nicht mehr. Nutzen Sie die Reiter „Entwurf erstellen“, "
    "„Schriftsatz prüfen“, „Sachverhalt“, „Risiken & Widersprüche“ oder „Was ist zu tun?“."
)
REMOVED_FIELDS = {
    "report_finances", "report_deadlines", "report_tasks",
    "brief_evidence_package", "brief_outline", "brief_draft", "brief_review",
}
NEW_VERSION = "case-assistant-v24-without-brief-report"

# A chat answer stored before the cleanup: the old model answer had these keys.
OLD_STORED_RESPONSE = {
    "answer": "Die Rechnung ist belegt [S1].",
    "claims": [{"text": "Rechnung belegt", "source_ids": ["S1"]}],
    "contradictions": [], "missing_information": [], "unsupported_statements": [],
    "chronology": [], "evidence": [], "entities": [],
    "report_finances": [], "report_deadlines": [], "report_tasks": [],
    "brief_evidence_package": None, "brief_outline": None, "brief_draft": None, "brief_review": None,
    "intelligence": None, "coverage": None, "task_type": "question", "sources": [],
}


def _at(day: int) -> datetime:
    return datetime(2020, 1, day, 9, 0, tzinfo=timezone.utc)


@pytest.fixture
def env(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    with factory() as db:
        db.add(models.Case(id=1, title="Fall 1", company="Muster GmbH",
                           category="Vertragsrecht", status="In Progress", risk="Medium"))
        db.commit()

    calls = {"retrieve": 0, "answer": 0}

    def retrieve(**kwargs):
        calls["retrieve"] += 1
        return []

    def answer(**kwargs):
        calls["answer"] += 1
        return schemas.CaseAssistantModelAnswer(answer="Antwort des Assistenten")

    def no_provider():
        raise AssertionError("The AI provider must not be called.")

    monkeypatch.setattr(assistant, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(assistant, "retrieve_case_evidence", retrieve)
    monkeypatch.setattr(assistant, "answer_case_question", answer)
    monkeypatch.setattr(case_qa, "get_ai_provider", no_provider)

    app = FastAPI()
    app.include_router(assistant.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: models.User(
        id=1, role="Manager", is_active=True, full_name="Erika Muster")
    yield SimpleNamespace(client=TestClient(app, raise_server_exceptions=False), factory=factory, calls=calls)
    engine.dispose()


def _audit_rows(env) -> int:
    with env.factory() as db:
        return db.query(models.AIQueryLog).count()


# --- removed task types are refused -----------------------------------------

@pytest.mark.parametrize("task_type", REMOVED)
def test_removed_task_type_is_refused_with_the_fixed_german_text(env, task_type):
    response = env.client.post("/cases/1/assistant/query",
                               json={"question": "Bitte erstellen.", "task_type": task_type})
    assert response.status_code == 410, response.text
    assert response.json() == {"detail": REMOVED_DETAIL}
    assert _audit_rows(env) == 0
    assert env.calls == {"retrieve": 0, "answer": 0}


@pytest.mark.parametrize("task_type", ["brief_evidence", "brief_outline", "brief_draft", "brief_review"])
def test_removed_brief_task_with_its_old_auftrag_is_refused_too(env, task_type):
    # The old frontend sent brief_context with the brief tasks.
    response = env.client.post("/cases/1/assistant/query", json={
        "question": "Beweispaket erstellen.", "task_type": task_type,
        "brief_context": {"client": "Muster GmbH", "objective": "Forderung abwehren",
                          "document_type": "Schriftsatz"},
    })
    assert response.status_code == 410, response.text
    assert response.json() == {"detail": REMOVED_DETAIL}
    assert _audit_rows(env) == 0
    assert env.calls == {"retrieve": 0, "answer": 0}


def test_unknown_task_type_is_still_a_validation_error(env):
    response = env.client.post("/cases/1/assistant/query", json={"question": "Frage?", "task_type": "erfunden"})
    assert response.status_code == 422


def test_work_status_route_is_gone(env):
    # Its only caller was the Fallbericht button; the case analysis keeps work_status.
    assert env.client.get("/cases/1/assistant/work-status").status_code == 404


# --- what remains works -------------------------------------------------------

def test_question_query_still_answers_and_is_audited_with_the_new_version(env):
    response = env.client.post("/cases/1/assistant/query",
                               json={"question": "  Wie hoch ist die Forderung?  ", "task_type": "question"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["answer"] == "Antwort des Assistenten"
    assert body["task_type"] == "question"
    assert not REMOVED_FIELDS & set(body)
    with env.factory() as db:
        [row] = db.query(models.AIQueryLog).all()
        assert (row.task_type, row.question, row.prompt_version, row.status) == (
            "question", "Wie hoch ist die Forderung?", NEW_VERSION, "Completed")


def test_chat_answer_has_no_removed_fields(env):
    response = env.client.post("/cases/1/assistant/chat", json={"message": "Wie hoch ist die Forderung?"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["answer"] == "Antwort des Assistenten"
    assert not REMOVED_FIELDS & set(body)
    with env.factory() as db:
        stored = db.query(models.AssistantChatMessage).filter_by(role="assistant").one().response_json
    assert not REMOVED_FIELDS & set(stored)


# --- static: schema and prompts -------------------------------------------------

def test_model_answer_and_response_have_no_removed_fields():
    assert not REMOVED_FIELDS & set(schemas.CaseAssistantModelAnswer.model_fields)
    assert not REMOVED_FIELDS & set(schemas.CaseAssistantResponse.model_fields)
    assert "brief_context" not in schemas.CaseAssistantQueryRequest.model_fields
    for name in ("AssistantBriefContext", "AssistantBriefEvidencePackage", "AssistantBriefOutline",
                 "AssistantBriefDraft", "AssistantBriefReview", "AssistantReportFinancialItem",
                 "AssistantReportDeadline", "AssistantReportTask"):
        assert not hasattr(schemas, name), name


def test_removed_task_types_are_not_answer_task_types():
    with pytest.raises(ValueError):
        schemas.CaseAssistantResponse(answer="x", task_type="report")


def test_prompts_of_removed_tasks_are_gone_and_version_raised():
    assert set(case_assistant.TASK_PROMPTS) == {"question", "chronology", "evidence", "entities", "intelligence"}
    assert "report_deadlines" not in case_assistant.ANALYSIS_FORMAT_RULES
    assert "report_" not in case_assistant.TASK_PROMPTS["intelligence"]
    assert case_assistant.CASE_ASSISTANT_PROMPT_VERSION == NEW_VERSION
    assert len(NEW_VERSION) <= 50  # prompt_version columns are String(50)


# --- guards: old data still loads (pass on the old code too) -------------------

def test_old_audit_rows_with_removed_task_types_still_load(env):
    old_output = {**OLD_STORED_RESPONSE, "brief_draft": {"title": "Entwurf", "draft_label": "KI-ENTWURF",
                                                         "introduction": [], "sections": [], "conclusion": [],
                                                         "open_issues": [], "review_notes": []}}
    with env.factory() as db:
        for row_id, task_type in ((1, "brief_draft"), (2, "report")):
            db.add(models.AIQueryLog(id=row_id, user_id=1, case_id=1, task_type=task_type, question="alt",
                                     provider="openai", model_name="m", status="Completed",
                                     prompt_version="case-assistant-v23-consolidated-chat",
                                     output_json=old_output))
        db.commit()
    with env.factory() as db:
        rows = db.query(models.AIQueryLog).order_by(models.AIQueryLog.id).all()
        assert [(r.task_type, r.status) for r in rows] == [("brief_draft", "Completed"), ("report", "Completed")]
        assert rows[0].output_json["brief_draft"]["title"] == "Entwurf"
        assert rows[0].sources == []


def test_old_stored_chat_answer_with_removed_fields_still_loads(env):
    with env.factory() as db:
        db.add(models.AssistantChatConversation(id=1, case_id=1, user_id=1, title="Alt",
                                                created_at=_at(1), updated_at=_at(1)))
        db.add(models.AssistantChatMessage(id=1, conversation_id=1, case_id=1, user_id=1, role="user",
                                           content="Welche Rechnung?", created_at=_at(1)))
        db.add(models.AssistantChatMessage(id=2, conversation_id=1, case_id=1, user_id=1, role="assistant",
                                           content="Die Rechnung ist belegt [S1].",
                                           response_json=OLD_STORED_RESPONSE, created_at=_at(1)))
        db.commit()
    response = env.client.get("/cases/1/assistant/conversations/1/messages")
    assert response.status_code == 200, response.text
    rows = response.json()
    assert [(r["role"], r["content"]) for r in rows] == [
        ("user", "Welche Rechnung?"), ("assistant", "Die Rechnung ist belegt [S1]."),
    ]
    assert rows[1]["response"]["claims"] == OLD_STORED_RESPONSE["claims"]
