"""Regression tests for gate finding "Inconsistent today" (docs/plan.md).

The worklist decided deadline status on the Berlin calendar day, while the case
list filter, the dashboard summary, the risk calculation, the assistant's work
status and the timeline used ``date.today()`` / UTC. The production server
clock runs in UTC, so between Berlin midnight and 01:00 (CET) / 02:00 (CEST)
the same deadline was "überfällig" on one screen and not on another.

The clock is frozen at 23:30 UTC on a winter and on a summer date. Berlin is
already on the next day then. ``date.today()`` is frozen to the UTC date, which
is what the production server returns; the same test therefore runs against
the old and the new code. B below is the Berlin date.

Every case has an owner, a next action and risk Low, so only dates decide.
The database is an in-memory SQLite engine; no network, no real DB.
"""

import importlib
import importlib.util
from datetime import date, datetime, timedelta, timezone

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
from app.routes import cases, dashboard, timeline
from app.services.case_work_status import build_case_work_status
from app.services.risk import calculate_case_risk


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Task.__table__,
    models.History.__table__,
    models.Document.__table__,
    models.AIDocumentSuggestion.__table__,
    models.CaseAISummary.__table__,
    models.CaseDeadline.__table__,  # read by the ranking since step 25, part 2
]

# Every module that reads the clock to decide deadline status (old or new code).
CLOCK_MODULES = [
    "app.clock",
    "app.routes.cases",
    "app.routes.dashboard",
    "app.routes.timeline",
    "app.services.risk",
    "app.services.case_work_status",
    "app.services.case_ranking",
]

INSTANTS = {
    # 00:30 CET in Berlin.
    "winter": (datetime(2026, 1, 15, 23, 30, tzinfo=timezone.utc), date(2026, 1, 16)),
    # 01:30 CEST in Berlin.
    "summer": (datetime(2026, 7, 15, 23, 30, tzinfo=timezone.utc), date(2026, 7, 16)),
}


def _freeze_clock(monkeypatch, instant: datetime) -> None:
    class FrozenDate(date):
        @classmethod
        def today(cls):
            return instant.date()  # the server clock runs in UTC

    class FrozenDateTime(datetime):
        @classmethod
        def now(cls, tz=None):
            return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)

    for name in CLOCK_MODULES:
        if importlib.util.find_spec(name) is None:
            continue
        module = importlib.import_module(name)
        if hasattr(module, "date"):
            monkeypatch.setattr(module, "date", FrozenDate)
        if hasattr(module, "datetime"):
            monkeypatch.setattr(module, "datetime", FrozenDateTime)


@pytest.fixture(params=sorted(INSTANTS))
def world(request, monkeypatch):
    """Frozen clock plus one case per deadline position around Berlin today."""
    instant, berlin = INSTANTS[request.param]
    assert instant.date() == berlin - timedelta(days=1)
    _freeze_clock(monkeypatch, instant)

    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine, tables=TABLES)
    factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)

    def add_case(title, deadline=None, follow_up=None):
        return models.Case(
            title=title, category="Other", status="In Progress", risk="Low",
            responsible_person="Anna", next_action="Schriftsatz prüfen",
            primary_deadline=deadline, follow_up_date=follow_up,
        )

    with factory() as db:
        rows = {
            "heute": add_case("Heute", berlin, follow_up=berlin + timedelta(days=1)),
            "gestern": add_case("Gestern", berlin - timedelta(days=1)),
            "drei": add_case("Drei Tage", berlin + timedelta(days=3)),
            "sieben": add_case("Sieben Tage", berlin + timedelta(days=7)),
            "aufgabe": add_case("Aufgabe"),
        }
        db.add_all(rows.values())
        db.flush()
        db.add(models.Task(
            case_id=rows["aufgabe"].id, title="Stellungnahme", responsible_person="Anna",
            due_date=berlin - timedelta(days=1), status="Open",
        ))
        db.commit()
        ids = {key: row.id for key, row in rows.items()}

    app = FastAPI()
    for router in (cases.router, dashboard.router, timeline.router):
        app.include_router(router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: models.User(
        id=1, role="Manager", is_active=True, full_name="Test"
    )
    yield {
        "client": TestClient(app),
        "factory": factory,
        "ids": ids,
        "berlin": berlin,
        "season": request.param,
        "name": {value: key for key, value in ids.items()},
    }
    engine.dispose()


def _keys(world, items, field="id"):
    return [world["name"][item[field]] for item in items]


# Since step 25, part 2 the ranking orders deadlines by their preparation start
# (Sonstige: 3 working days before the due date). Winter: Berlin today is
# Fri 16.01.2026, so "drei" (due Mon 19.01.) starts on Wed 14.01., before the
# task overdue since 15.01. Summer: Thu 16.07.2026, "drei" (due Sun 19.07.)
# starts on Wed 15.07., the task's date; the overdue task wins on score.
RANKED = {
    "winter": ["gestern", "heute", "drei", "aufgabe", "sieben"],
    "summer": ["gestern", "heute", "aufgabe", "drei", "sieben"],
}


def test_case_list_filters_and_priority_use_berlin_today(world):
    client = world["client"]
    upcoming = client.get("/cases/", params={"upcoming": "true"}).json()
    assert set(_keys(world, upcoming)) == {"heute", "drei", "sieben"}

    overdue = client.get("/cases/", params={"overdue": "true"}).json()
    assert set(_keys(world, overdue)) == {"gestern", "aufgabe"}

    ranked = client.get("/cases/", params={"sort": "priority"}).json()
    assert _keys(world, ranked) == RANKED[world["season"]]


def test_dashboard_today_and_week_use_berlin_today(world):
    client = world["client"]
    ranked = client.get("/cases/", params={"sort": "priority"}).json()
    home = client.get("/dashboard/today", params={"limit": 5}).json()
    assert home["today"] == world["berlin"].isoformat()
    assert home["total_open_cases"] == 5
    assert _keys(world, home["items"], "case_id") == RANKED[world["season"]]
    assert _keys(world, home["items"], "case_id") == _keys(world, ranked)
    assert [item["classification"] for item in home["items"]] == ["Hoch"] * 4 + ["Mittel"]
    assert home["items"][1]["classification_reasons"] == ["Frist heute", "Wiedervorlage am "
        + (world["berlin"] + timedelta(days=1)).strftime("%d.%m.%Y")]

    week = client.get("/dashboard/week").json()
    assert week["today"] == world["berlin"].isoformat()
    groups = {group["day"]: _keys(world, group["items"], "case_id") for group in week["groups"]}
    assert groups == {
        (world["berlin"] + timedelta(days=1)).isoformat(): ["heute"],  # follow-up tomorrow
        (world["berlin"] + timedelta(days=3)).isoformat(): ["drei"],
        # Due on day 7 (Fri 23.01. / Thu 23.07.); preparation starts on day 4.
        (world["berlin"] + timedelta(days=4)).isoformat(): ["sieben"],
    }


def test_dashboard_summary_uses_berlin_today(world):
    body = world["client"].get("/dashboard/summary").json()
    assert body["overdue_deadlines"] == 1
    assert body["upcoming_deadlines"] == 3
    assert _keys(world, body["next_due_actions"], "case_id") == ["heute", "drei", "sieben"]
    assert _keys(world, body["attention_items"], "case_id") == ["gestern"]
    assert body["attention_items"][0]["reason"] == "Frist überfällig"


def test_risk_calculation_uses_berlin_today(world):
    with world["factory"]() as db:
        risk = {
            key: calculate_case_risk(db.get(models.Case, case_id))
            for key, case_id in world["ids"].items()
        }
    assert risk["heute"].level == "High"
    assert "innerhalb der nächsten drei Tage" in risk["heute"].reason
    assert risk["gestern"].level == "High"
    assert "Hauptfrist ist überschritten" in risk["gestern"].reason
    assert risk["drei"].level == "High"
    assert risk["sieben"].level == "Medium"
    assert "1 offene Aufgabe(n) sind überfällig" in risk["aufgabe"].reason
    assert risk["aufgabe"].level == "High"


def test_assistant_work_status_uses_berlin_today(world):
    with world["factory"]() as db:
        def status(key):
            case = db.get(models.Case, world["ids"][key])
            return build_case_work_status(case=case, tasks=list(case.tasks))

        assert status("gestern").primary_deadline_is_overdue is True
        assert status("heute").primary_deadline_is_overdue is False
        assert [task.is_overdue for task in status("aufgabe").open_tasks] == [True]


def test_timeline_upcoming_flag_uses_berlin_today(world):
    events = world["client"].get(f"/cases/{world['ids']['heute']}/timeline").json()
    flags = {event["title"]: event["is_future"] for event in events}
    assert flags["Hauptfrist"] is False  # due today in Berlin, not upcoming
    assert flags["Wiedervorlagetermin"] is True  # tomorrow in Berlin


@pytest.mark.parametrize("season", sorted(INSTANTS))
def test_berlin_today_after_utc_evening(season):
    from app.clock import berlin_today

    instant, berlin = INSTANTS[season]
    assert berlin_today(instant) == berlin
