"""Dokumente tab: the "Neuer Eingang" tag per document.

GET /cases/:id/documents marks a document as new with the same window and the
same server date (Berlin) as the ranking reason "Neuer Eingang"
(services/case_ranking.py, NEW_DOCUMENT_DAYS). The old code returns no flag.
SQLite in memory; no network, no real database.
"""

from datetime import date, datetime, timezone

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
from app.routes import dashboard, documents


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Task.__table__,
    models.Document.__table__,
    models.CaseDeadline.__table__,  # read by the ranking since step 25, part 2
]

TODAY = date(2026, 11, 18)
OLD = datetime(2026, 1, 1, tzinfo=timezone.utc)
MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Test")

# Window: the last three Berlin days, i.e. from 16.11. 00:00 CET = 15.11. 23:00 UTC.
WINDOW = [
    (datetime(2026, 11, 18, 9, 0, tzinfo=timezone.utc), True),
    (datetime(2026, 11, 15, 23, 0, tzinfo=timezone.utc), True),
    (datetime(2026, 11, 15, 22, 59, 59, tzinfo=timezone.utc), False),
    (datetime(2026, 11, 14, 8, 0, tzinfo=timezone.utc), False),
]


@pytest.fixture
def client(monkeypatch):
    # raising=False: the old routes.documents has no berlin_today, and the
    # tests should fail there on their assertions, not in this fixture.
    monkeypatch.setattr(documents, "berlin_today", lambda: TODAY, raising=False)
    monkeypatch.setattr(dashboard, "berlin_today", lambda: TODAY)
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine, tables=TABLES)
    factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    app = FastAPI()
    app.include_router(documents.router)
    app.include_router(dashboard.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: MANAGER
    test_client = TestClient(app)
    test_client.factory = factory
    yield test_client
    engine.dispose()


def add_case_with_documents(client, *uploaded_at_values) -> int:
    with client.factory() as db:
        case = models.Case(
            title="Eingang", category="Other", status="In Progress", risk="Low",
            responsible_person="Anna", next_action="Prüfen", created_at=OLD, updated_at=OLD,
        )
        db.add(case)
        db.flush()
        for index, uploaded_at in enumerate(uploaded_at_values):
            db.add(models.Document(
                case_id=case.id, file_name=f"eingang-{index}.pdf", storage_path=f"x/{index}.pdf",
                content_type="application/pdf", file_size=1, uploaded_at=uploaded_at,
            ))
        db.commit()
        return case.id


def get_json(client, path):
    response = client.get(path)
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("uploaded_at,is_new", WINDOW)
def test_flag_uses_the_ranking_window_and_the_berlin_server_date(client, uploaded_at, is_new):
    case_id = add_case_with_documents(client, uploaded_at)
    [item] = get_json(client, f"/cases/{case_id}/documents")
    assert item["is_new_incoming"] is is_new


@pytest.mark.parametrize("uploaded_at,is_new", WINDOW)
def test_flag_agrees_with_the_ranking_reason(client, uploaded_at, is_new):
    case_id = add_case_with_documents(client, uploaded_at)
    [item] = get_json(client, f"/cases/{case_id}/documents")
    [ranked] = get_json(client, "/dashboard/today")["items"]
    assert ("Neuer Eingang (1 Dokument)" in ranked["classification_reasons"]) is item["is_new_incoming"]


def test_each_document_gets_its_own_flag_in_upload_order(client):
    case_id = add_case_with_documents(client, WINDOW[3][0], WINDOW[0][0])
    items = get_json(client, f"/cases/{case_id}/documents")
    assert [(item["file_name"], item["is_new_incoming"]) for item in items] == [
        ("eingang-1.pdf", True),
        ("eingang-0.pdf", False),
    ]


def test_the_flag_follows_the_server_date(client, monkeypatch):
    case_id = add_case_with_documents(client, WINDOW[1][0])
    monkeypatch.setattr(documents, "berlin_today", lambda: date(2026, 11, 19))
    [item] = get_json(client, f"/cases/{case_id}/documents")
    assert item["is_new_incoming"] is False


def test_document_list_outside_the_case_is_unchanged(client):
    add_case_with_documents(client, WINDOW[0][0])
    [item] = get_json(client, "/documents")
    assert "is_new_incoming" not in item


def test_unknown_case_is_still_404(client):
    assert client.get("/cases/999/documents").status_code == 404
