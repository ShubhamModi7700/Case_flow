"""KI-Chat conversations ("Gespräche").

Each user has their own conversations per case. They can list them (newest
activity first, with a search over titles and messages), load one, send a
message into one (a new one is created when none is given, titled with the
first question), and delete one. Follow-up context and the search text of a
message come only from its own conversation. Another user's conversation, or
one of another case, is answered with 404 and never changed.

In-memory SQLite. Retrieval, the AI answer and the audit log are stand-ins,
so there is no OpenAI call; they record the question they were given.
"""

from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from fastapi import FastAPI, HTTPException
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
from app.services import case_qa


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.AssistantChatConversation.__table__,
    models.AssistantChatMessage.__table__,
]


def _at(day: int) -> datetime:
    return datetime(2020, 1, day, 9, 0, tzinfo=timezone.utc)


@pytest.fixture
def env(monkeypatch):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    with factory() as db:
        for case_id in (1, 2):
            db.add(models.Case(id=case_id, title=f"Fall {case_id}", company="Muster GmbH",
                               category="Vertragsrecht", status="In Progress", risk="Medium"))
        conversations = [
            # id, case, user, title, updated day
            (1, 1, 1, "Lieferfrist", 2),
            (2, 1, 1, "Rechnung Oktober", 3),
            (3, 1, 2, "Fremdes Gespräch", 5),
            (4, 2, 1, "Anderer Fall", 4),
        ]
        for cid, case_id, user_id, title, day in conversations:
            db.add(models.AssistantChatConversation(id=cid, case_id=case_id, user_id=user_id, title=title,
                                                    created_at=_at(1), updated_at=_at(day)))
        messages = [
            # id, conversation, case, user, role, content
            (1, 1, 1, 1, "user", "Wann ist die Lieferfrist?"),
            (2, 1, 1, 1, "assistant", "Am 19.12.2026 laut Vertrag."),
            (3, 2, 1, 1, "user", "Welche Rechnung ist offen?"),
            (4, 2, 1, 1, "assistant", "Die Rechnung mit 100% Aufschlag der Nordwerk GmbH."),
            (5, 3, 1, 2, "user", "Lieferfrist geheim?"),
            (6, 4, 2, 1, "user", "Lieferfrist im anderen Fall?"),
        ]
        for mid, cid, case_id, user_id, role, content in messages:
            db.add(models.AssistantChatMessage(id=mid, conversation_id=cid, case_id=case_id, user_id=user_id,
                                               role=role, content=content, created_at=_at(1)))
        db.commit()

    calls = {"retrieve": [], "answer": []}

    def retrieve(**kwargs):
        calls["retrieve"].append(kwargs["question"])
        return []

    def answer(**kwargs):
        calls["answer"].append(kwargs["question"])
        if calls.get("fail"):
            raise RuntimeError("KI nicht erreichbar")
        return schemas.CaseAssistantModelAnswer(answer="Antwort des Assistenten")

    monkeypatch.setattr(assistant, "create_ai_query_log", lambda **kwargs: SimpleNamespace(id=1))
    monkeypatch.setattr(assistant, "record_ai_query_sources", lambda **kwargs: None)
    monkeypatch.setattr(assistant, "mark_ai_query_completed", lambda **kwargs: None)
    monkeypatch.setattr(assistant, "mark_ai_query_failed", lambda **kwargs: None)
    monkeypatch.setattr(assistant, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(assistant, "retrieve_case_evidence", retrieve)
    monkeypatch.setattr(assistant, "answer_case_question", answer)

    app = FastAPI()
    app.include_router(assistant.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    user = {"id": 1}
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: models.User(
        id=user["id"], role="Viewer", is_active=True, full_name="Erika Muster")
    yield SimpleNamespace(client=TestClient(app, raise_server_exceptions=False), factory=factory,
                          calls=calls, user=user)
    engine.dispose()


def _ids(env, q=None, case_id=1):
    params = {"q": q} if q is not None else None
    response = env.client.get(f"/cases/{case_id}/assistant/conversations", params=params)
    assert response.status_code == 200, response.text
    return [row["id"] for row in response.json()]


def _counts(env):
    with env.factory() as db:
        return (db.query(models.AssistantChatConversation).count(),
                db.query(models.AssistantChatMessage).count())


# --- list -----------------------------------------------------------------

def test_list_has_only_own_conversations_of_the_case_newest_activity_first(env):
    response = env.client.get("/cases/1/assistant/conversations")
    assert response.status_code == 200
    rows = response.json()
    assert [(row["id"], row["title"]) for row in rows] == [(2, "Rechnung Oktober"), (1, "Lieferfrist")]
    assert rows[0]["updated_at"] == "2020-01-03T09:00:00Z"
    assert rows[0]["created_at"] == "2020-01-01T09:00:00Z"


def test_other_user_sees_only_their_own(env):
    env.user["id"] = 2
    assert _ids(env) == [3]


def test_search_matches_the_title_ignoring_case(env):
    assert _ids(env, "oktober") == [2]
    assert _ids(env, "LIEFERFRIST") == [1]  # not user 2's conversation, not case 2


def test_search_matches_questions_and_answers(env):
    assert _ids(env, "offen") == [2]      # in a question
    assert _ids(env, "Nordwerk") == [2]   # in an answer
    assert _ids(env, "vertrag") == [1]


def test_search_needs_every_word(env):
    assert _ids(env, "lieferfrist vertrag") == [1]  # title and answer
    assert _ids(env, "rechnung vertrag") == []      # in two different conversations


def test_search_treats_percent_and_underscore_literally(env):
    assert _ids(env, "%") == [2]
    assert _ids(env, "100%") == [2]
    assert _ids(env, "_") == []


def test_empty_search_lists_all(env):
    assert _ids(env, "  ") == [2, 1]


# --- messages -------------------------------------------------------------

def test_messages_of_one_conversation_only(env):
    response = env.client.get("/cases/1/assistant/conversations/1/messages")
    assert response.status_code == 200
    assert [(row["id"], row["content"]) for row in response.json()] == [
        (1, "Wann ist die Lieferfrist?"), (2, "Am 19.12.2026 laut Vertrag."),
    ]


def test_messages_returns_the_newest_200_in_chronological_order(env):
    with env.factory() as db:
        db.add(models.AssistantChatConversation(id=5, case_id=1, user_id=1, title="Langes Gespräch",
                                                created_at=_at(1), updated_at=_at(6)))
        for mid in range(1001, 1206):  # 205 messages
            db.add(models.AssistantChatMessage(id=mid, conversation_id=5, case_id=1, user_id=1,
                                               role="user" if mid % 2 else "assistant",
                                               content=f"Nachricht {mid}", created_at=_at(1)))
        db.commit()
    response = env.client.get("/cases/1/assistant/conversations/5/messages")
    assert response.status_code == 200, response.text
    assert [row["id"] for row in response.json()] == list(range(1006, 1206))


@pytest.mark.parametrize("path", [
    "/cases/1/assistant/conversations/3/messages",    # another user's
    "/cases/1/assistant/conversations/4/messages",    # own, but of case 2
    "/cases/1/assistant/conversations/999/messages",  # unknown
])
def test_messages_of_a_foreign_conversation_are_not_found(env, path):
    response = env.client.get(path)
    assert response.status_code == 404
    assert response.json()["detail"] == "Gespräch nicht gefunden"


# --- send -----------------------------------------------------------------

def test_send_without_conversation_creates_one_titled_with_the_question(env):
    response = env.client.post("/cases/1/assistant/chat", json={"message": "  Wie hoch   ist die\n Forderung?  "})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["answer"] == "Antwort des Assistenten"
    new_id = body["conversation_id"]
    assert new_id not in (1, 2, 3, 4)

    with env.factory() as db:
        conversation = db.get(models.AssistantChatConversation, new_id)
        assert (conversation.case_id, conversation.user_id) == (1, 1)
        assert conversation.title == "Wie hoch ist die Forderung?"
        rows = db.query(models.AssistantChatMessage).filter_by(conversation_id=new_id).order_by(models.AssistantChatMessage.id).all()
        assert [(r.role, r.content) for r in rows] == [
            ("user", "  Wie hoch   ist die\n Forderung?  "), ("assistant", "Antwort des Assistenten"),
        ]
    assert _ids(env)[0] == new_id


def test_long_first_question_is_shortened_at_a_word(env):
    message = "Bitte prüfen Sie " + "sehr " * 30 + "genau die Frist?"
    body = env.client.post("/cases/1/assistant/chat", json={"message": message}).json()
    with env.factory() as db:
        title = db.get(models.AssistantChatConversation, body["conversation_id"]).title
    assert title.endswith("…")
    assert len(title) <= 81
    shortened = title[:-1]
    collapsed = " ".join(message.split())
    assert collapsed.startswith(shortened)
    assert collapsed[len(shortened)] == " "  # cut between two words


def test_conversation_title_helper():
    assert assistant.conversation_title("Kurz?") == "Kurz?"
    assert assistant.conversation_title("x" * 80) == "x" * 80
    assert assistant.conversation_title("x" * 81) == "x" * 80 + "…"


def test_send_into_a_conversation_adds_to_it_and_moves_it_to_the_top(env):
    response = env.client.post("/cases/1/assistant/chat", json={"message": "Gilt das noch?", "conversation_id": 1})
    assert response.status_code == 200, response.text
    assert response.json()["conversation_id"] == 1
    with env.factory() as db:
        assert db.get(models.AssistantChatConversation, 1).title == "Lieferfrist"
        contents = [r.content for r in db.query(models.AssistantChatMessage).filter_by(conversation_id=1)
                    .order_by(models.AssistantChatMessage.id)]
    assert contents[-2:] == ["Gilt das noch?", "Antwort des Assistenten"]
    assert _ids(env) == [1, 2]


@pytest.mark.parametrize("conversation_id", [3, 4, 999])
def test_send_into_a_foreign_conversation_is_not_found_and_costs_no_ai_call(env, conversation_id):
    before = _counts(env)
    response = env.client.post("/cases/1/assistant/chat", json={"message": "Und warum?", "conversation_id": conversation_id})
    assert response.status_code == 404
    assert response.json()["detail"] == "Gespräch nicht gefunden"
    assert env.calls == {"retrieve": [], "answer": []}
    assert _counts(env) == before


def test_follow_up_uses_only_its_own_conversation(env):
    # Conversation 2 has the newer messages; a follow-up in conversation 1 must not see them.
    env.client.post("/cases/1/assistant/chat", json={"message": "Und warum?", "conversation_id": 1})
    for question in (env.calls["retrieve"][-1], env.calls["answer"][-1]):
        assert "Lieferfrist" in question and "Vertrag" in question
        assert "Rechnung" not in question and "Nordwerk" not in question
        assert "geheim" not in question  # never another user's messages
        assert question.endswith("Aktuelle Frage: Und warum?")


def test_follow_up_search_text_includes_the_previous_question_of_the_conversation(env, monkeypatch):
    # The real retrieval; only the embedding and the vector search are stand-ins.
    search_texts = []

    def embed(text):
        search_texts.append(text)
        return [0.0]

    monkeypatch.setattr(assistant, "retrieve_case_evidence", case_qa.retrieve_case_evidence)
    monkeypatch.setattr(case_qa, "create_query_embedding", embed)
    monkeypatch.setattr(case_qa, "retrieve_chunks", lambda **kwargs: [])

    follow_up = "Und was bedeutet das für die Verjährung?"
    response = env.client.post("/cases/1/assistant/chat", json={"message": follow_up, "conversation_id": 1})
    assert response.status_code == 200, response.text

    search_text = search_texts[0]
    assert search_text.startswith(follow_up)
    assert "Vorherige Nutzerfrage: Wann ist die Lieferfrist?" in search_text
    assert "Rechnung" not in search_text and "geheim" not in search_text
    assert "\\n" not in env.calls["answer"][-1]  # real line breaks, no literal backslash-n


def test_follow_up_in_a_new_conversation_has_no_earlier_context(env):
    env.client.post("/cases/1/assistant/chat", json={"message": "Und warum?"})
    assert env.calls["retrieve"][-1] == "Und warum?"
    assert env.calls["answer"][-1] == "Und warum?"


def test_failed_answer_creates_no_conversation(env):
    env.calls["fail"] = True
    before = _counts(env)
    response = env.client.post("/cases/1/assistant/chat", json={"message": "Wie hoch ist die Forderung?"})
    assert response.status_code == 502
    assert _counts(env) == before


# --- delete ---------------------------------------------------------------

def test_delete_removes_own_conversation_and_its_messages_only(env):
    response = env.client.delete("/cases/1/assistant/conversations/1")
    assert response.status_code == 204
    with env.factory() as db:
        assert db.get(models.AssistantChatConversation, 1) is None
        assert sorted(r.id for r in db.query(models.AssistantChatMessage)) == [3, 4, 5, 6]
        assert sorted(r.id for r in db.query(models.AssistantChatConversation)) == [2, 3, 4]
    assert _ids(env) == [2]


@pytest.mark.parametrize("path", [
    "/cases/1/assistant/conversations/3",    # another user's
    "/cases/1/assistant/conversations/4",    # own, but of case 2
    "/cases/1/assistant/conversations/999",
])
def test_delete_of_a_foreign_conversation_is_not_found_and_changes_nothing(env, path):
    before = _counts(env)
    response = env.client.delete(path)
    assert response.status_code == 404
    assert _counts(env) == before


def test_whole_history_routes_are_gone(env):
    before = _counts(env)
    assert env.client.get("/cases/1/assistant/chat").status_code in (404, 405)
    assert env.client.delete("/cases/1/assistant/chat").status_code in (404, 405)
    assert _counts(env) == before


# --- rights ---------------------------------------------------------------

def test_every_route_checks_case_access(env, monkeypatch):
    def forbidden(db, user, case_id):
        raise HTTPException(status_code=403, detail="Sie haben keinen Zugriff auf diesen Fall")

    monkeypatch.setattr(assistant, "require_case_view", forbidden)
    before = _counts(env)
    client = env.client
    assert client.get("/cases/1/assistant/conversations").status_code == 403
    assert client.get("/cases/1/assistant/conversations/1/messages").status_code == 403
    assert client.delete("/cases/1/assistant/conversations/1").status_code == 403
    assert client.post("/cases/1/assistant/chat", json={"message": "Wann?", "conversation_id": 1}).status_code == 403
    assert client.post("/cases/1/assistant/chat", json={"message": "Wann?"}).status_code == 403
    assert env.calls == {"retrieve": [], "answer": []}
    assert _counts(env) == before
