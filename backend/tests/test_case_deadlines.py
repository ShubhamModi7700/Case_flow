"""Several deadlines per case (step 25, part 1).

A case has a list of deadlines (suggested, confirmed, rejected, done); the
Hauptfrist (cases.primary_deadline) is the earliest confirmed one of an open
case. Only Managers change deadlines. Every former writer of primary_deadline
goes through the list, so a later approved deadline no longer overwrites an
earlier one.

SQLite in memory; no network, no real database, no AI call.
"""

from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import get_args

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
from app.routes import ai, cases, documents


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TODAY = date(2026, 11, 18)  # a Wednesday
OLD = datetime(2026, 1, 1, tzinfo=timezone.utc)
MANAGER = models.User(id=1, role="Manager", full_name="Maria Manager", email="m@example.com", is_active=True)
EDITOR = models.User(id=2, role="User", full_name="Uwe User", email="u@example.com", is_active=True)
VIEWER = models.User(id=3, role="Viewer", full_name="Vera Viewer", email="v@example.com", is_active=True)


def d(offset: int) -> date:
    return TODAY + timedelta(days=offset)


def _deadlines_module():
    from app.routes import deadlines  # noqa: PLC0415  (absent on the old code)

    return deadlines


class World:
    def __init__(self, monkeypatch):
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        Base.metadata.create_all(self.engine)
        self.factory = sessionmaker(bind=self.engine, class_=Session, autoflush=False, expire_on_commit=False)
        self.user = MANAGER
        monkeypatch.setattr(ai, "refresh_case_embedding", lambda **kwargs: None)
        monkeypatch.setattr(ai, "_create_management_summary_record", lambda *args, **kwargs: None)
        monkeypatch.setattr(documents, "refresh_case_embedding", lambda **kwargs: None)

        app = FastAPI()
        app.include_router(cases.router)
        app.include_router(ai.router)
        app.include_router(documents.router)
        try:
            app.include_router(_deadlines_module().router)
        except ImportError:
            pass  # old code: the deadline routes answer 404

        def override_db():
            db = self.factory()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[get_current_user] = lambda: self.user
        self.client = TestClient(app)
        with self.factory() as db:
            db.add_all([
                models.User(id=u.id, role=u.role, full_name=u.full_name, email=u.email,
                            hashed_password="x", is_active=True)
                for u in (MANAGER, EDITOR, VIEWER)
            ])
            db.commit()

    def add(self, *rows):
        with self.factory() as db:
            db.add_all(rows)
            db.commit()
            return [row.id for row in rows]

    def new_case(self, **changes) -> int:
        values = dict(
            title="Nordwerk", category="Other", status="In Progress", risk="Low",
            responsible_person="Maria Manager", next_action="Antwort vorbereiten",
            created_at=OLD, updated_at=OLD,
        )
        values.update(changes)
        [case_id] = self.add(models.Case(**values))
        self.add(models.CaseAccess(case_id=case_id, user_id=EDITOR.id, can_edit=True))
        return case_id

    def deadline_row(self, case_id, due, status="suggested", **changes) -> int:
        values = dict(case_id=case_id, due_date=due, deadline_type="Antwortfrist",
                      preparation_lead_days=3, status=status, created_at=OLD)
        values.update(changes)
        return self.add(models.CaseDeadline(**values))[0]

    def as_user(self, user):
        self.user = user
        return self

    def get(self, path):
        response = self.client.get(path)
        assert response.status_code == 200, response.text
        return response.json()

    def primary(self, case_id):
        return self.get(f"/cases/{case_id}")["primary_deadline"]

    def deadlines(self, case_id):
        return self.get(f"/cases/{case_id}/deadlines")

    def history(self, case_id):
        with self.factory() as db:
            return [
                (row.change, row.note)
                for row in db.query(models.History).filter(models.History.case_id == case_id).order_by(models.History.id)
            ]


@pytest.fixture
def world(monkeypatch):
    world = World(monkeypatch)
    yield world
    world.engine.dispose()


# --- preparation lead -------------------------------------------------------


@pytest.mark.parametrize(
    ("due", "lead", "expected"),
    [
        (date(2026, 11, 13), 3, date(2026, 11, 10)),  # Fri - 3 working days = Tue
        (date(2026, 11, 23), 1, date(2026, 11, 20)),  # Mon - 1 = Fri before
        (date(2026, 11, 21), 1, date(2026, 11, 20)),  # Sat - 1 = Fri
        (date(2026, 11, 20), 0, date(2026, 11, 20)),  # lead 0 on a working day: the due date
        (date(2026, 11, 21), 0, date(2026, 11, 20)),  # lead 0 on Saturday: Fri before
        (date(2026, 11, 13), 10, date(2026, 10, 30)),  # two weekends skipped
        # Buß- und Bettag (Wed 18.11.2026) is not a working day.
        (date(2026, 11, 20), 3, date(2026, 11, 16)),
        (date(2026, 11, 27), 10, date(2026, 11, 12)),
        # Easter 2026: Ostermontag 06.04. and Karfreitag 03.04. skipped.
        (date(2026, 4, 8), 3, date(2026, 4, 1)),
        # January deadline, start in late December: 06.01., 01.01., 31.12. skipped.
        (date(2027, 1, 7), 3, date(2026, 12, 30)),
        # Over Christmas: 31.12., 26.-24.12. skipped.
        (date(2027, 1, 4), 2, date(2026, 12, 29)),
        (date(2026, 12, 30), 3, date(2026, 12, 23)),
    ],
)
def test_preparation_start_counts_back_working_days(due, lead, expected):
    from app.services.case_deadlines import preparation_start

    assert preparation_start(due, lead) == expected


def test_every_type_has_a_default_lead_and_the_types_match_the_api():
    from app.services import case_deadlines

    assert set(case_deadlines.DEFAULT_LEAD_DAYS) == set(case_deadlines.DEADLINE_TYPES)
    assert all(0 <= days <= case_deadlines.MAX_LEAD_DAYS for days in case_deadlines.DEFAULT_LEAD_DAYS.values())
    assert set(get_args(schemas.DeadlineType)) == set(case_deadlines.DEADLINE_TYPES)
    assert set(get_args(schemas.DeadlineStatus)) == set(case_deadlines.DEADLINE_STATUSES)
    assert case_deadlines.DEFAULT_LEAD_DAYS["Sonstige"] == 3


def test_hauptfrist_is_the_earliest_confirmed_deadline_of_an_open_case():
    from app.services.case_deadlines import primary_deadline_for

    rows = [
        SimpleNamespace(due_date=d(1), status="suggested"),
        SimpleNamespace(due_date=d(2), status="rejected"),
        SimpleNamespace(due_date=d(3), status="done"),
        SimpleNamespace(due_date=d(9), status="confirmed"),
        SimpleNamespace(due_date=d(5), status="confirmed"),
    ]
    assert primary_deadline_for(SimpleNamespace(status="In Progress"), rows) == d(5)
    assert primary_deadline_for(SimpleNamespace(status="Completed"), rows) is None
    assert primary_deadline_for(SimpleNamespace(status="New"), rows[:3]) is None


# --- API ----------------------------------------------------------------------


def test_manager_adds_a_confirmed_deadline_with_default_lead(world):
    case_id = world.new_case()
    response = world.client.post(
        f"/cases/{case_id}/deadlines",
        json={"due_date": "2026-11-20", "deadline_type": "Antwortfrist", "description": " Stellungnahme "},
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert body["status"] == "confirmed"
    assert body["description"] == "Stellungnahme"
    assert body["preparation_lead_days"] == 3
    assert body["preparation_start"] == "2026-11-16"  # Buß- und Bettag 18.11. skipped
    assert body["created_by_name"] == body["confirmed_by_name"] == "Maria Manager"
    assert body["confirmed_at"] is not None
    assert world.primary(case_id) == "2026-11-20"
    assert ("Frist angelegt", "Antwortfrist am 20.11.2026 – Stellungnahme") in world.history(case_id)


def test_api_preparation_start_skips_christmas_and_new_year(world):
    # Due Thu 07.01.2027, 3 working days: 06.01., 01.01., 31.12. and the
    # weekend are skipped, so preparation starts Wed 30.12.2026. The due date stays.
    case_id = world.new_case()
    response = world.client.post(
        f"/cases/{case_id}/deadlines", json={"due_date": "2027-01-07", "deadline_type": "Antwortfrist"}
    )
    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["due_date"], body["preparation_start"]) == ("2027-01-07", "2026-12-30")
    listed = world.client.get(f"/cases/{case_id}/deadlines").json()
    assert [(row["due_date"], row["preparation_start"]) for row in listed] == [("2027-01-07", "2026-12-30")]


def test_a_later_deadline_keeps_the_earlier_hauptfrist(world):
    case_id = world.new_case()
    for due in ("2026-12-10", "2026-11-25"):
        assert world.client.post(f"/cases/{case_id}/deadlines", json={"due_date": due}).status_code == 201
    assert world.primary(case_id) == "2026-11-25"
    assert [row["due_date"] for row in world.deadlines(case_id)] == ["2026-11-25", "2026-12-10"]


def test_only_managers_change_deadlines_everyone_may_read(world):
    case_id = world.new_case()
    deadline_id = world.deadline_row(case_id, d(4))
    world.as_user(EDITOR)
    assert world.client.post(f"/cases/{case_id}/deadlines", json={"due_date": "2026-11-30"}).status_code == 403
    assert world.client.patch(f"/deadlines/{deadline_id}", json={"description": "x"}).status_code == 403
    for action in ("confirm", "reject", "done"):
        assert world.client.post(f"/deadlines/{deadline_id}/{action}").status_code == 403
    world.as_user(VIEWER)
    assert [row["status"] for row in world.deadlines(case_id)] == ["suggested"]


def test_a_suggested_deadline_is_listed_but_is_not_the_hauptfrist_until_confirmed(world):
    case_id = world.new_case()
    deadline_id = world.deadline_row(case_id, d(4), source_passage="bis zum 22.11.2026")
    world.as_user(VIEWER)
    [row] = world.deadlines(case_id)
    assert row["status"] == "suggested"
    assert row["source_passage"] == "bis zum 22.11.2026"
    assert world.primary(case_id) is None

    world.as_user(MANAGER)
    response = world.client.post(f"/deadlines/{deadline_id}/confirm")
    assert response.status_code == 200, response.text
    assert response.json()["confirmed_by_name"] == "Maria Manager"
    assert world.primary(case_id) == d(4).isoformat()
    assert world.history(case_id)[-1][0] == "Frist bestätigt"


def test_reject_and_done_close_a_deadline_and_the_next_one_becomes_hauptfrist(world):
    case_id = world.new_case()
    first = world.deadline_row(case_id, d(2), status="confirmed", confirmed_at=OLD)
    second = world.deadline_row(case_id, d(6), status="confirmed", confirmed_at=OLD)
    third = world.deadline_row(case_id, d(9), status="confirmed", confirmed_at=OLD)

    done = world.client.post(f"/deadlines/{first}/done").json()
    assert (done["status"], done["closed_by_name"]) == ("done", "Maria Manager")
    assert done["closed_at"] is not None
    assert world.primary(case_id) == d(6).isoformat()

    rejected = world.client.post(f"/deadlines/{second}/reject").json()
    assert (rejected["status"], rejected["closed_by_name"]) == ("rejected", "Maria Manager")
    assert world.primary(case_id) == d(9).isoformat()

    # Open first by due date, then closed ones, latest due date first.
    assert [row["id"] for row in world.deadlines(case_id)] == [third, second, first]
    changes = [change for change, _ in world.history(case_id)]
    assert changes[-2:] == ["Frist erledigt", "Frist verworfen"]


@pytest.mark.parametrize(
    ("status", "action"),
    [("confirmed", "confirm"), ("rejected", "done"), ("done", "reject"), ("rejected", "confirm")],
)
def test_a_handled_deadline_cannot_be_changed_again(world, status, action):
    case_id = world.new_case()
    deadline_id = world.deadline_row(case_id, d(4), status=status)
    response = world.client.post(f"/deadlines/{deadline_id}/{action}")
    assert response.status_code == 409
    assert response.json()["detail"] == "Diese Frist wurde bereits bearbeitet."


def test_a_closed_deadline_cannot_be_edited(world):
    case_id = world.new_case()
    deadline_id = world.deadline_row(case_id, d(4), status="done")
    assert world.client.patch(f"/deadlines/{deadline_id}", json={"description": "neu"}).status_code == 409


def test_edit_changes_fields_keeps_status_and_a_new_type_brings_its_lead(world):
    case_id = world.new_case()
    deadline_id = world.deadline_row(case_id, d(4))

    body = world.client.patch(f"/deadlines/{deadline_id}", json={"deadline_type": "Gerichtsfrist"}).json()
    assert (body["deadline_type"], body["preparation_lead_days"], body["status"]) == ("Gerichtsfrist", 10, "suggested")

    body = world.client.patch(
        f"/deadlines/{deadline_id}", json={"deadline_type": "Zahlungsfrist", "preparation_lead_days": 7}
    ).json()
    assert body["preparation_lead_days"] == 7

    body = world.client.patch(f"/deadlines/{deadline_id}", json={"due_date": "2026-12-01", "description": "Rate"}).json()
    assert (body["due_date"], body["description"], body["preparation_lead_days"]) == ("2026-12-01", "Rate", 7)
    assert world.history(case_id)[-1][0] == "Frist bearbeitet"


def test_edit_of_a_confirmed_deadline_moves_the_hauptfrist(world):
    case_id = world.new_case()
    deadline_id = world.deadline_row(case_id, d(4), status="confirmed", confirmed_at=OLD)
    world.client.patch(f"/deadlines/{deadline_id}", json={"due_date": "2026-12-03"})
    assert world.primary(case_id) == "2026-12-03"


@pytest.mark.parametrize(
    "payload",
    [
        {"due_date": "0026-11-20"},
        {"due_date": "2026-11-20", "deadline_type": "Rechnungsdatum"},
        {"due_date": "2026-11-20", "preparation_lead_days": 61},
        {"due_date": "2026-11-20", "preparation_lead_days": -1},
    ],
)
def test_invalid_deadlines_are_refused(world, payload):
    case_id = world.new_case()
    assert world.client.post(f"/cases/{case_id}/deadlines", json=payload).status_code == 422


def test_edit_cannot_empty_date_or_type(world):
    case_id = world.new_case()
    deadline_id = world.deadline_row(case_id, d(4))
    assert world.client.patch(f"/deadlines/{deadline_id}", json={"due_date": None}).status_code == 422
    assert world.client.patch(f"/deadlines/{deadline_id}", json={"due_date": "0026-01-01"}).status_code == 422


# --- case routes --------------------------------------------------------------


def test_case_created_with_a_hauptfrist_gets_one_confirmed_deadline(world):
    world.as_user(EDITOR)  # as before: whoever creates the case sets its Hauptfrist
    response = world.client.post(
        "/cases/", json={"title": "Südwerk", "category": "Other", "primary_deadline": "2026-11-26"}
    )
    assert response.status_code == 201, response.text
    case_id = response.json()["id"]
    assert response.json()["primary_deadline"] == "2026-11-26"
    [row] = world.deadlines(case_id)
    assert (row["status"], row["deadline_type"], row["due_date"]) == ("confirmed", "Sonstige", "2026-11-26")
    assert row["created_by_name"] == row["confirmed_by_name"] == "Uwe User"


def test_case_form_cannot_change_the_hauptfrist_but_an_unchanged_value_saves(world):
    case_id = world.new_case()
    world.client.post(f"/cases/{case_id}/deadlines", json={"due_date": "2026-11-26"})

    response = world.client.patch(f"/cases/{case_id}", json={"primary_deadline": "2026-12-24"})
    assert response.status_code == 422
    assert response.json()["detail"] == "Fristen werden in der Fristenliste des Falls geändert."
    assert world.primary(case_id) == "2026-11-26"

    response = world.client.patch(f"/cases/{case_id}", json={"primary_deadline": "2026-11-26", "title": "Neu"})
    assert response.status_code == 200, response.text
    assert response.json()["title"] == "Neu"


def test_completing_a_case_empties_the_hauptfrist_and_reopening_restores_it(world):
    case_id = world.new_case()
    world.client.post(f"/cases/{case_id}/deadlines", json={"due_date": "2026-11-26"})

    # The older form sends no Hauptfrist with Completed.
    response = world.client.patch(f"/cases/{case_id}", json={"status": "Completed", "primary_deadline": None})
    assert response.status_code == 200, response.text
    assert response.json()["primary_deadline"] is None
    assert [row["status"] for row in world.deadlines(case_id)] == ["confirmed"]

    response = world.client.patch(f"/cases/{case_id}", json={"status": "In Progress"})
    assert response.json()["primary_deadline"] == "2026-11-26"


def test_a_hauptfrist_without_a_row_is_adopted_never_dropped(world):
    # E.g. written by the old backend after sql/case_deadlines.sql ran.
    case_id = world.new_case(primary_deadline=d(8))
    response = world.client.patch(f"/cases/{case_id}", json={"title": "Umbenannt"})
    assert response.status_code == 200, response.text
    assert response.json()["primary_deadline"] == d(8).isoformat()
    [row] = world.deadlines(case_id)
    assert (row["status"], row["deadline_type"], row["description"]) == ("confirmed", "Sonstige", "Bisherige Hauptfrist")
    assert row["created_by_name"] is None


# --- former writers of primary_deadline ----------------------------------------


def _document(world, case_id=None) -> int:
    return world.add(models.Document(
        case_id=case_id, file_name="schreiben.pdf", storage_path="x/schreiben.pdf",
        content_type="application/pdf", file_size=1, processing_status="Ready",
        embedding_status="Ready", chunk_count=1, uploaded_at=OLD,
    ))[0]


def test_approving_an_older_document_analysis_suggests_its_deadline(world):
    """Before step 25 the approval overwrote primary_deadline with the later date;
    in part 1 it added a confirmed deadline. Since part 3 approval confirms no
    deadline: the one date of an analysis from before prompt v11 becomes a
    suggested deadline, confirmed in the list (test_deadline_extraction.py)."""
    case_id = world.new_case(primary_deadline=d(5))
    document_id = _document(world, case_id)
    [suggestion_id] = world.add(models.AIDocumentSuggestion(
        document_id=document_id, current_case_id=case_id, suggested_case_id=case_id,
        suggested_summary="Mahnung", suggested_deadline=d(12),
        deadline_source="Zahlung bis 30.11.2026", status="Pending", created_at=OLD,
    ))

    response = world.client.post(
        f"/ai-suggestions/{suggestion_id}/approve",
        json={"selected_case_id": case_id, "summary": "Mahnung", "deadline": d(12).isoformat()},
    )
    assert response.status_code == 200, response.text
    assert world.primary(case_id) == d(5).isoformat()

    rows = {row["due_date"]: row for row in world.deadlines(case_id)}
    assert set(rows) == {d(5).isoformat(), d(12).isoformat()}
    new = rows[d(12).isoformat()]
    assert new["status"] == "suggested"
    assert new["deadline_type"] == "Sonstige"
    assert new["source_file_name"] == "schreiben.pdf"
    assert new["source_passage"] == "Zahlung bis 30.11.2026"
    assert new["source_suggestion_id"] == suggestion_id
    assert rows[d(5).isoformat()]["description"] == "Bisherige Hauptfrist"


def test_approval_by_a_user_role_does_not_add_a_deadline(world):
    case_id = world.new_case()
    document_id = _document(world, case_id)
    [suggestion_id] = world.add(models.AIDocumentSuggestion(
        document_id=document_id, current_case_id=case_id, status="Pending", created_at=OLD,
    ))
    world.as_user(EDITOR)
    response = world.client.post(
        f"/ai-suggestions/{suggestion_id}/approve",
        json={"selected_case_id": case_id, "deadline": d(12).isoformat()},
    )
    assert response.status_code == 200, response.text
    assert world.deadlines(case_id) == []
    assert world.primary(case_id) is None


def test_summary_approval_does_not_add_the_old_open_deadline(world):
    # Deadlines are confirmed in the deadline list only; the summary's former
    # "Offene Frist" of an older summary is kept in its row but not applied.
    case_id = world.new_case(primary_deadline=d(3))
    [summary_id] = world.add(models.CaseAISummary(
        case_id=case_id, short_case_summary="Kurz", open_deadline=d(9),
        deadline_comment="Klageerwiderung", status="Pending", created_at=OLD,
    ))
    response = world.client.post(f"/case-ai-summaries/{summary_id}/approve", json={})
    assert response.status_code == 200, response.text
    assert world.primary(case_id) == d(3).isoformat()
    assert [row["due_date"] for row in world.deadlines(case_id)] == [d(3).isoformat()]
    history = world.history(case_id)
    assert history, "the approval writes its history entry"
    assert not any("Offene Frist" in f"{change} {note}" for change, note in history)
    with world.factory() as db:
        stored = db.get(models.CaseAISummary, summary_id)
        assert stored.open_deadline == d(9)
        assert stored.deadline_comment == "Klageerwiderung"
        assert stored.status == "Approved"


def test_summary_approval_ignores_an_open_deadline_sent_by_an_old_tab(world):
    case_id = world.new_case()
    [summary_id] = world.add(models.CaseAISummary(
        case_id=case_id, short_case_summary="Kurz", status="Pending", created_at=OLD,
    ))
    response = world.client.post(
        f"/case-ai-summaries/{summary_id}/approve",
        json={"open_deadline": d(12).isoformat(), "deadline_comment": "Antwort"},
    )
    assert response.status_code == 200, response.text
    assert world.deadlines(case_id) == []
    assert world.primary(case_id) is None
    with world.factory() as db:
        assert db.get(models.CaseAISummary, summary_id).open_deadline is None


def test_summary_response_hides_the_old_open_deadline(world):
    case_id = world.new_case()
    world.add(models.CaseAISummary(
        case_id=case_id, short_case_summary="Kurz", open_deadline=d(9),
        deadline_comment="Klageerwiderung", status="Approved", created_at=OLD,
        reviewed_at=OLD,
    ))
    for body in (world.get(f"/cases/{case_id}/management-summaries")[0],
                 world.get(f"/cases/{case_id}/management-summaries/latest-approved")):
        assert "open_deadline" not in body
        assert "deadline_comment" not in body


def test_summary_approval_completing_the_case_keeps_the_deadlines(world):
    case_id = world.new_case()
    world.client.post(f"/cases/{case_id}/deadlines", json={"due_date": "2026-11-26"})
    [summary_id] = world.add(models.CaseAISummary(
        case_id=case_id, short_case_summary="Erledigt", status="Pending", created_at=OLD,
    ))
    response = world.client.post(f"/case-ai-summaries/{summary_id}/approve", json={"status": "Completed"})
    assert response.status_code == 200, response.text
    assert world.primary(case_id) is None
    assert [row["status"] for row in world.deadlines(case_id)] == ["confirmed"]


def test_case_created_from_a_document_gets_its_deadline_with_the_source(world):
    document_id = _document(world)
    response = world.client.post(
        f"/documents/{document_id}/confirm-case-route",
        json={
            "action": "create_new",
            "new_case": {"title": "Westpark", "category": "Contract", "primary_deadline": "2026-11-24"},
        },
    )
    assert response.status_code == 200, response.text
    case_id = response.json()["case_id"]
    assert world.primary(case_id) == "2026-11-24"
    [row] = world.deadlines(case_id)
    assert (row["status"], row["source_file_name"]) == ("confirmed", "schreiben.pdf")
