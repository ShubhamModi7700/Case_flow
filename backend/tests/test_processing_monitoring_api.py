"""Regression tests for audit "Monitoring": read-only processing report.

``GET /monitoring/document-processing`` reports documents per status,
Partial and Failed rates for the last 7 and 30 days, stuck jobs and the
typical turnaround, from existing columns only. Managers only.

The tests use the real application from ``app.main`` (so the router must be
registered) with the database and the user replaced. On the old code the
endpoint does not exist and every test fails with 404.

SQLite in memory; no network, no real database.
"""

from datetime import datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.auth import get_current_user
from app.database import Base, get_db
from app.main import app
from app.services import document_jobs


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentProcessingJob.__table__,
]

URL = "/monitoring/document-processing"
# Naive UTC: SQLite drops tzinfo on DateTime(timezone=True).
NOW = datetime(2026, 11, 30, 12, 0, 0)


def ago(days=0, minutes=0):
    return NOW - timedelta(days=days, minutes=minutes)


def user(role):
    return models.User(id=1, role=role, is_active=True, full_name="Test")


# (id, status, uploaded days ago, seconds from upload to processed_at or None)
DOCUMENTS = [
    (1, "Ready", 1, 60),
    (2, "Failed", 2, None),
    (3, "Partial", 3, 600),
    (4, "Failed", 5, None),
    (5, "Uploaded", 0.1, None),
    (6, "Extracting", 6, None),
    (7, "Ready", 10, 300),
    (8, "Partial", 20, 1200),
    (9, "Partial", 25, 900),
    (10, "Ready", 40, 30),            # outside both windows and the turnaround
    (11, "Ready", 31, 2 * 86400),     # re-processed: only in the turnaround
]


@pytest.fixture
def world(monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine, tables=TABLES)
    factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    monkeypatch.setattr(document_jobs, "now", lambda: NOW)

    with factory() as db:
        db.add(models.Case(id=40, title="Nordwerk", category="Other", status="In Progress", risk="Low"))
        for document_id, status, days, seconds in DOCUMENTS:
            uploaded = ago(days=days)
            db.add(models.Document(
                id=document_id, case_id=40 if document_id == 6 else None,
                file_name=f"d{document_id}.pdf", storage_path=f"x/d{document_id}.pdf",
                content_type="application/pdf", file_size=1, uploaded_at=uploaded,
                processing_status=status,
                embedding_status="Ready" if status in {"Ready", "Partial"} else "Pending",
                processed_at=uploaded + timedelta(seconds=seconds) if seconds is not None else None,
            ))
        db.add_all([
            # Lease expired 10 minutes ago: stuck.
            models.DocumentProcessingJob(id=101, document_id=6, status="Running", attempts=1,
                                         available_at=ago(minutes=50), lease_until=ago(minutes=10)),
            # Due 45 minutes ago, never claimed: stuck (threshold 30).
            models.DocumentProcessingJob(id=102, document_id=5, status="Pending", attempts=0,
                                         available_at=ago(minutes=45)),
            # Backoff: due in 3 minutes, not stuck.
            models.DocumentProcessingJob(id=103, document_id=2, status="Pending", attempts=1,
                                         available_at=NOW + timedelta(minutes=3)),
            # Running with a valid lease: not stuck.
            models.DocumentProcessingJob(id=104, document_id=1, status="Running", attempts=1,
                                         available_at=ago(minutes=5), lease_until=NOW + timedelta(minutes=20)),
            models.DocumentProcessingJob(id=105, document_id=3, status="Ready", attempts=1,
                                         available_at=ago(days=3)),
            models.DocumentProcessingJob(id=106, document_id=4, status="Failed", attempts=3,
                                         available_at=ago(days=5)),
            # Due 20 minutes ago: stuck only with a threshold below 20.
            models.DocumentProcessingJob(id=107, document_id=9, status="Pending", attempts=0,
                                         available_at=ago(minutes=20)),
        ])
        db.commit()

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    current = {"user": user("Manager")}
    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: current["user"]
    yield TestClient(app), factory, current
    app.dependency_overrides.clear()
    engine.dispose()


def test_counts_per_status(world):
    client, _, _ = world
    response = client.get(URL)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["documents_by_status"] == {
        "Uploaded": 1, "Extracting": 1, "Chunking": 0, "Embedding": 0,
        "Ready": 4, "Partial": 3, "Failed": 2,
    }
    assert body["jobs_by_status"] == {"Pending": 3, "Running": 2, "Ready": 1, "Failed": 1}
    assert datetime.fromisoformat(body["generated_at"]) == NOW


def test_partial_and_failed_rates_for_7_and_30_days(world):
    client, _, _ = world
    rates = {window["days"]: window for window in client.get(URL).json()["rates"]}

    assert rates[7] == {
        "days": 7, "uploaded": 6, "finished": 4, "in_progress": 2,
        "partial": 1, "failed": 2, "partial_rate": 0.25, "failed_rate": 0.5,
    }
    assert rates[30] == {
        "days": 30, "uploaded": 9, "finished": 7, "in_progress": 2,
        "partial": 3, "failed": 2, "partial_rate": 0.4286, "failed_rate": 0.2857,
    }


def test_rates_are_null_when_nothing_finished(world):
    client, factory, _ = world
    with factory() as db:
        db.query(models.DocumentProcessingJob).delete()
        db.query(models.Document).filter(models.Document.id != 5).delete()
        db.commit()

    week = client.get(URL).json()["rates"][0]

    assert (week["uploaded"], week["finished"], week["in_progress"]) == (1, 0, 1)
    assert (week["partial_rate"], week["failed_rate"]) == (None, None)


def test_turnaround_median_and_p90(world):
    client, _, _ = world
    turnaround = client.get(URL).json()["turnaround"]

    # 60, 300, 600, 900, 1200, 172800 s; nearest rank.
    assert turnaround == {"days": 30, "count": 6, "median_seconds": 600, "p90_seconds": 172800}


def test_expired_lease_and_long_wait_are_reported_as_stuck(world):
    client, _, _ = world
    stuck = client.get(URL).json()["stuck_jobs"]

    assert (stuck["waiting_threshold_minutes"], stuck["lease_minutes"], stuck["total"]) == (30, 30, 2)
    items = [
        (item["job_id"], item["document_id"], item["case_id"], item["reason"],
         item["status"], item["attempts"], item["minutes"])
        for item in stuck["items"]
    ]
    assert items == [
        (102, 5, None, "waiting", "Pending", 0, 45),
        (101, 6, 40, "lease_expired", "Running", 1, 10),
    ]
    # Only ids and numbers: no file names in the report.
    assert "d6.pdf" not in str(stuck)


def test_waiting_threshold_is_a_parameter(world):
    client, _, _ = world

    stuck = client.get(URL, params={"waiting_minutes": 15}).json()["stuck_jobs"]
    assert stuck["total"] == 3
    assert [item["job_id"] for item in stuck["items"]] == [102, 107, 101]

    stuck = client.get(URL, params={"waiting_minutes": 60}).json()["stuck_jobs"]
    assert [item["job_id"] for item in stuck["items"]] == [101]

    assert client.get(URL, params={"waiting_minutes": 0}).status_code == 422


def test_report_does_not_change_any_data(world):
    client, factory, _ = world

    def snapshot():
        with factory() as db:
            rows = [(job.id, job.status, job.attempts, job.available_at, job.lease_until,
                     job.updated_at, job.last_error)
                    for job in db.query(models.DocumentProcessingJob).order_by(models.DocumentProcessingJob.id)]
            rows += [(doc.id, doc.processing_status, doc.embedding_status, doc.processing_error,
                      doc.processed_at)
                     for doc in db.query(models.Document).order_by(models.Document.id)]
            return rows

    before = snapshot()
    assert client.get(URL).status_code == 200
    assert client.post(URL).status_code == 405
    assert snapshot() == before


@pytest.mark.parametrize("role", ["User", "Shareholder"])
def test_non_managers_get_403(world, role):
    client, _, current = world
    current["user"] = user(role)

    response = client.get(URL)

    assert response.status_code == 403


def test_admin_counts_as_manager(world):
    client, _, current = world
    current["user"] = user("Admin")

    assert client.get(URL).status_code == 200


def test_without_session_401(world):
    client, _, _ = world
    del app.dependency_overrides[get_current_user]

    assert client.get(URL).status_code == 401
