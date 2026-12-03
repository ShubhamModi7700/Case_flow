"""GET /cases/{id}/assistant/conversations/{cid}/messages returns when each
message was written.

The KI-Chat shows the relative time and date (Berlin) of its messages.
The column ``assistant_chat_messages.created_at`` always existed, but the
response left it out. It is now returned as ISO time with a UTC offset, also
when the database hands back a value without zone (SQLite here), so the
browser never reads it as local time. In-memory SQLite, no OpenAI call.
"""

from datetime import datetime, timezone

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
from app.routes import assistant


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


URL = "/cases/1/assistant/conversations/1/messages"


@pytest.fixture
def client():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    with factory() as db:
        db.add(models.Case(id=1, title="Lieferstreit", company="Muster GmbH",
                           category="Vertragsrecht", status="In Progress", risk="Medium"))
        db.add(models.AssistantChatConversation(id=1, case_id=1, user_id=1, title="Wann ist die Frist?"))
        db.add(models.AssistantChatMessage(
            id=1, case_id=1, user_id=1, conversation_id=1, role="user", content="Wann ist die Frist?",
            created_at=datetime(2026, 12, 1, 9, 30, tzinfo=timezone.utc)))
        db.add(models.AssistantChatMessage(
            id=2, case_id=1, user_id=1, conversation_id=1, role="assistant", content="Am 19.12.2026.",
            response_json={"answer": "Am 19.12.2026.", "sources": []},
            created_at=datetime(2026, 12, 1, 9, 30, 20, tzinfo=timezone.utc)))
        db.commit()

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
    yield TestClient(app, raise_server_exceptions=False)
    engine.dispose()


def test_chat_history_returns_created_at_with_utc_offset(client):
    response = client.get(URL)
    assert response.status_code == 200
    rows = response.json()
    assert [row["created_at"] for row in rows] == ["2026-12-01T09:30:00Z", "2026-12-01T09:30:20Z"]
    for row in rows:
        assert datetime.fromisoformat(row["created_at"]).utcoffset() is not None


def test_chat_history_other_fields_unchanged(client):
    rows = client.get(URL).json()
    assert [(row["id"], row["role"], row["content"]) for row in rows] == [
        (1, "user", "Wann ist die Frist?"), (2, "assistant", "Am 19.12.2026."),
    ]
    assert rows[0]["response"] is None
    assert rows[1]["response"]["answer"] == "Am 19.12.2026."
