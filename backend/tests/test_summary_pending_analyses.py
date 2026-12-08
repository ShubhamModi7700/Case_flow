"""Management summary built while document analyses were unconfirmed.

The summary uses confirmed analyses only (CF-0007: a summary built while
analyses were pending recommended "Bestätigung fehlt" and was approved). The
response lists the analyses that were unconfirmed when the summary was
created, derived from timestamps (no schema change). That covers the button,
the approval of an analysis and the automatic case refresh alike.

SQLite stands in for PostgreSQL; no AI call is made.
"""

from datetime import datetime, timedelta, timezone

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
from app.routes import ai


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.AIDocumentSuggestion.__table__,
    models.CaseAISummary.__table__,
]

MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Erika Muster")
T = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def _at(minutes: int) -> datetime:
    return T + timedelta(minutes=minutes)


@pytest.fixture
def factory():
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    with session_factory() as db:
        db.add(models.User(id=1, email="m@example.test", full_name="Erika Muster",
                           hashed_password="x", role="Manager", is_active=True))
        for case_id in (1, 2):
            db.add(models.Case(id=case_id, title=f"Fall {case_id}", company="Muster GmbH",
                               category="Vertragsrecht", status="In Progress", risk="Medium"))
        for document_id, case_id in ((1, 1), (2, 1), (3, 1), (4, 1), (5, 1), (6, 1), (7, 2)):
            db.add(models.Document(id=document_id, case_id=case_id, file_name=f"dokument-{document_id}.pdf",
                                   storage_path=f"d/{document_id}.pdf", content_type="application/pdf",
                                   file_size=100, processing_status="Ready", embedding_status="Ready",
                                   chunk_count=1, uploaded_at=_at(-120)))
        db.commit()
    yield session_factory
    engine.dispose()


def _suggestion(db, id, document_id, status, created, reviewed=None, case_id=1):
    db.add(models.AIDocumentSuggestion(
        id=id, document_id=document_id, current_case_id=case_id, suggested_case_id=case_id,
        status=status, relevant_chunk_ids=[], relevant_document_ids=[],
        created_at=created, reviewed_at=reviewed,
    ))


def _summary(db, id, created, status="Pending"):
    db.add(models.CaseAISummary(
        id=id, case_id=1, short_case_summary="Lieferstreit offen.", document_facts=[],
        document_fact_sources=[], uncertainty_notes=[], relevant_document_ids=[],
        relevant_chunk_ids=[], status=status, created_at=created,
    ))


def _list(factory) -> dict[int, list[int]]:
    app = FastAPI()
    app.include_router(ai.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: MANAGER
    response = TestClient(app).get("/cases/1/management-summaries")
    assert response.status_code == 200, response.text
    return {item["id"]: item["pending_analysis_ids"] for item in response.json()}


def test_lists_the_analyses_that_were_unconfirmed_when_the_summary_was_built(factory):
    with factory() as db:
        # Still pending: counts.
        _suggestion(db, 1, 1, "Pending", _at(-30))
        # Approved before the summary: was confirmed evidence, does not count.
        _suggestion(db, 2, 2, "EditedAndApproved", _at(-30), reviewed=_at(-10))
        # Approved after the summary: was pending at that moment, counts.
        _suggestion(db, 3, 3, "Approved", _at(-30), reviewed=_at(10))
        # Rejected after the summary: was pending at that moment, counts.
        _suggestion(db, 4, 4, "Rejected", _at(-30), reviewed=_at(5))
        # Outdated before the summary by a newer analysis of the same document:
        # only the newer one counts.
        _suggestion(db, 5, 5, "Outdated", _at(-40))
        _suggestion(db, 6, 5, "Pending", _at(-20))
        # Failure marker of the automatic analysis: not an analysis.
        _suggestion(db, 7, 6, "Failed", _at(-30))
        # Created after the summary: does not count.
        _suggestion(db, 8, 6, "Pending", _at(20))
        # Another case's analysis: does not count.
        _suggestion(db, 9, 7, "Pending", _at(-30), case_id=2)
        _summary(db, 1, T)
        db.commit()

    assert _list(factory) == {1: [1, 3, 4, 6]}


def test_an_analysis_outdated_only_after_the_summary_still_counts(factory):
    with factory() as db:
        _suggestion(db, 1, 1, "Outdated", _at(-30))
        _suggestion(db, 2, 1, "Pending", _at(30))
        _summary(db, 1, T)
        db.commit()

    assert _list(factory) == {1: [1]}


def test_each_summary_gets_its_own_moment_and_an_approved_summary_keeps_the_hint(factory):
    with factory() as db:
        _suggestion(db, 1, 1, "Approved", _at(-30), reviewed=_at(30))
        _summary(db, 1, T, status="Approved")        # built while #1 was pending
        _summary(db, 2, _at(60), status="Pending")   # built after #1 was approved
        db.commit()

    assert _list(factory) == {1: [1], 2: []}


def test_no_hint_when_every_analysis_was_confirmed(factory):
    with factory() as db:
        _suggestion(db, 1, 1, "Approved", _at(-30), reviewed=_at(-5))
        _summary(db, 1, T)
        db.commit()

    assert _list(factory) == {1: []}
