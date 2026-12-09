"""Regression tests for gate finding "Two separate priority calculations".

/cases?sort=priority used a SQL score, the dashboard worklist separate Python
rules with task rows next to case rows. Heute wichtig, Diese Woche and Alle
Vorgänge now share one case-level ranking (services/case_ranking.py).

This module only talks to the HTTP routes, so it also runs against the old
code: there /dashboard/today and /dashboard/week do not exist and /cases
orders by the SQL score. SQLite in memory; no network, no real database.
"""

from datetime import date, datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.auth import get_current_user
from app.database import Base, get_db
from app.routes import cases, dashboard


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

TODAY = date(2026, 11, 18)
OLD = datetime(2026, 1, 1, tzinfo=timezone.utc)
MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Test")


def d(offset: int) -> date:
    return TODAY + timedelta(days=offset)


def new_case(title, **changes):
    values = dict(
        title=title, category="Other", status="In Progress", risk="Low",
        responsible_person="Anna", next_action=f"{title} bearbeiten",
        created_at=OLD, updated_at=OLD,
    )
    values.update(changes)
    return models.Case(**values)


def document(case_id, uploaded_at):
    return models.Document(
        case_id=case_id, file_name="eingang.pdf", storage_path="x/eingang.pdf",
        content_type="application/pdf", file_size=1, uploaded_at=uploaded_at,
    )


class World:
    def __init__(self, monkeypatch):
        monkeypatch.setattr(cases, "berlin_today", lambda: TODAY)
        monkeypatch.setattr(dashboard, "berlin_today", lambda: TODAY)
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        Base.metadata.create_all(self.engine, tables=TABLES)
        self.factory = sessionmaker(
            bind=self.engine, class_=Session, autoflush=False, expire_on_commit=False
        )
        self.user = MANAGER
        app = FastAPI()
        app.include_router(cases.router)
        app.include_router(dashboard.router)

        def override_db():
            db = self.factory()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_db
        app.dependency_overrides[get_current_user] = lambda: self.user
        self.client = TestClient(app)
        self.ids: dict[str, int] = {}

    def add(self, *rows):
        with self.factory() as db:
            db.add_all(rows)
            db.commit()
            for row in rows:
                if isinstance(row, models.Case):
                    self.ids[row.title] = row.id

    def names(self, items, field="id"):
        by_id = {value: key for key, value in self.ids.items()}
        return [by_id[item[field]] for item in items]

    def get(self, path, **params):
        response = self.client.get(path, params=params)
        assert response.status_code == 200, response.text
        return response.json()


@pytest.fixture
def world(monkeypatch):
    world = World(monkeypatch)
    yield world
    world.engine.dispose()


@pytest.fixture
def mixed(world):
    """Open, closed and archived cases covering every Einstufung."""
    world.add(
        new_case("Alpha", primary_deadline=d(20)),
        # Beta and Kappa are identical except id; Kappa was edited later.
        new_case("Beta", follow_up_date=d(2), next_action="Akte beobachten"),
        new_case("Gamma"),
        new_case("Delta", primary_deadline=d(1)),
        new_case("Epsilon", status="Completed", primary_deadline=d(-3)),
        new_case("Zeta", is_archived=True, primary_deadline=d(-2)),
        new_case("Eta"),
        new_case("Theta", risk="High"),
        new_case("Iota", responsible_person=None),
        new_case("Kappa", follow_up_date=d(2), next_action="Akte beobachten",
                 updated_at=datetime(2026, 11, 17, tzinfo=timezone.utc)),
        new_case("Lambda", primary_deadline=d(9)),
    )
    gamma = world.ids["Gamma"]
    world.add(
        models.Task(case_id=gamma, title="Gutachten anfordern", due_date=d(10), status="Open"),
        models.Task(case_id=gamma, title="Zeugen befragen", due_date=d(5), status="Open"),
        models.Task(case_id=gamma, title="Vergleich entwerfen", due_date=d(12), status="Open"),
        models.Task(case_id=gamma, title="Erledigt", due_date=d(-5), status="Completed"),
        document(world.ids["Eta"], datetime(2026, 11, 18, 8, 0, tzinfo=timezone.utc)),
        document(world.ids["Lambda"], datetime(2026, 11, 13, 8, 0, tzinfo=timezone.utc)),
    )
    return world


# Step 25 part 2: Lambda's Hauptfrist 27.11. starts its preparation on 24.11.
# (3 working days), so it is Mittel after Gamma (was Geplant before Alpha).
EXPECTED_ORDER = ["Delta", "Theta", "Gamma", "Lambda", "Iota", "Eta", "Beta", "Kappa", "Alpha"]
EXPECTED_CLASS = {
    "Delta": "Hoch", "Theta": "Hoch", "Gamma": "Mittel", "Lambda": "Mittel", "Iota": "Mittel",
    "Eta": "Mittel", "Beta": "Im Blick", "Kappa": "Im Blick", "Alpha": "Geplant",
}


def test_case_list_priority_order_ranks_and_classes(mixed):
    body = mixed.get("/cases/", sort="priority")
    assert mixed.names(body) == EXPECTED_ORDER + ["Epsilon"]
    assert [item["rank"] for item in body] == list(range(1, 10)) + [None]
    assert {mixed.names([item])[0]: item["classification"] for item in body[:9]} == EXPECTED_CLASS
    closed = body[-1]
    assert closed["classification"] is None and closed["classification_reasons"] == []
    delta = body[0]
    assert delta["classification_reasons"] == ["Frist morgen"]
    assert delta["next_step"] == "Delta bearbeiten"
    assert delta["next_date"] == d(1).isoformat() and delta["next_date_kind"] == "deadline"
    eta = next(item for item in body if item["id"] == mixed.ids["Eta"])
    assert eta["classification_reasons"] == ["Neuer Eingang (1 Dokument)"]


@pytest.mark.parametrize("limit", [1, 3, 5, 9, 50])
def test_dashboard_today_equals_first_n_of_case_list(mixed, limit):
    ranked = mixed.get("/cases/", sort="priority")
    today = mixed.get("/dashboard/today", limit=limit)
    assert today["today"] == TODAY.isoformat()
    assert today["total_open_cases"] == 9
    assert mixed.names(today["items"], "case_id") == mixed.names(ranked)[:min(limit, 9)]
    for home, row in zip(today["items"], ranked):
        for key in ("rank", "classification", "classification_reasons",
                    "next_step", "next_date", "next_date_kind"):
            assert home[key] == row[key]


def test_dashboard_today_defaults_to_three(mixed):
    body = mixed.get("/dashboard/today")
    assert mixed.names(body["items"], "case_id") == EXPECTED_ORDER[:3]
    assert body["total_open_cases"] == 9


def test_case_with_three_open_tasks_appears_once(mixed):
    gamma = mixed.ids["Gamma"]
    rows = [item for item in mixed.get("/cases/", sort="priority") if item["id"] == gamma]
    assert len(rows) == 1
    home = [item for item in mixed.get("/dashboard/today", limit=100)["items"]
            if item["case_id"] == gamma]
    assert len(home) == 1
    week = [item for group in mixed.get("/dashboard/week")["groups"]
            for item in group["items"] if item["case_id"] == gamma]
    assert len(week) == 1
    for item in (rows[0], home[0]):
        # The earliest open task sets the date and the next step; the completed one is ignored.
        assert item["next_step"] == "Zeugen befragen"
        assert item["next_date"] == d(5).isoformat()
        assert item["next_date_kind"] == "task"
        assert item["classification"] == "Mittel"


def test_ties_are_broken_by_case_id_not_edit_time(mixed):
    ids = [mixed.ids["Beta"], mixed.ids["Kappa"]]
    for _ in range(3):
        ranked = [item["id"] for item in mixed.get("/cases/", sort="priority") if item["id"] in ids]
        assert ranked == ids
        home = [item["case_id"] for item in mixed.get("/dashboard/today", limit=50)["items"]
                if item["case_id"] in ids]
        assert home == ids


def test_dashboard_week_groups_by_date_once_per_case(mixed):
    body = mixed.get("/dashboard/week")
    assert body["today"] == TODAY.isoformat() and body["through"] == d(7).isoformat()
    groups = {group["day"]: mixed.names(group["items"], "case_id") for group in body["groups"]}
    assert groups == {
        d(1).isoformat(): ["Delta"],
        d(2).isoformat(): ["Beta", "Kappa"],
        d(5).isoformat(): ["Gamma"],
        d(6).isoformat(): ["Lambda"],  # preparation start of 27.11. (step 25 part 2)
    }
    assert [group["day"] for group in body["groups"]] == sorted(groups)
    gamma = body["groups"][2]["items"][0]
    assert gamma["entry_kind"] == "task" and gamma["entry_step"] == "Zeugen befragen"
    beta = body["groups"][1]["items"][0]
    assert beta["classification"] == "Im Blick" and beta["entry_kind"] == "follow_up"


def test_week_lists_a_case_under_its_earliest_date_inside_the_window(world):
    # Deadline today (outside the window) and follow-up tomorrow (inside).
    world.add(new_case("Heute", primary_deadline=d(0), follow_up_date=d(1)),
              new_case("Spaeter", primary_deadline=d(8)))
    body = world.get("/dashboard/week")
    # Step 25 part 2: "Spaeter" (due 26.11.) is listed under its preparation start 23.11.
    assert [(group["day"], world.names(group["items"], "case_id")) for group in body["groups"]] == [
        (d(1).isoformat(), ["Heute"]),
        (d(5).isoformat(), ["Spaeter"]),
    ]
    item = body["groups"][0]["items"][0]
    assert item["next_date"] == d(0).isoformat() and item["entry_kind"] == "follow_up"


@pytest.mark.parametrize("uploaded_at,is_new", [
    # Window: the last three Berlin days, i.e. from 16.11. 00:00 CET = 15.11. 23:00 UTC.
    (datetime(2026, 11, 15, 23, 0, tzinfo=timezone.utc), True),
    (datetime(2026, 11, 15, 22, 59, 59, tzinfo=timezone.utc), False),
    (datetime(2026, 11, 14, 8, 0, tzinfo=timezone.utc), False),
])
def test_new_document_window_uses_berlin_calendar_days(world, uploaded_at, is_new):
    world.add(new_case("Eingang"))
    world.add(document(world.ids["Eingang"], uploaded_at))
    item = world.get("/dashboard/today")["items"][0]
    assert (item["classification"] == "Mittel") is is_new
    assert ("Neuer Eingang (1 Dokument)" in item["classification_reasons"]) is is_new


FILTERS = [
    {"search": "ta"}, {"status": "In Progress"}, {"status_group": "open"},
    {"status_group": "completed"}, {"risk": "High"}, {"category": "Other"},
    {"overdue": "true"}, {"upcoming": "true"}, {"missing_owner": "true"},
    {"missing_next_action": "true"}, {"include_archived": "true"},
]


@pytest.mark.parametrize("params", FILTERS, ids=lambda params: next(iter(params)))
def test_existing_filters_still_apply_with_priority_sort(mixed, params):
    reference = {item["id"] for item in mixed.get("/cases/", sort="caseAsc", **params)}
    ranked = mixed.get("/cases/", sort="priority", **params)
    assert {item["id"] for item in ranked} == reference
    global_rank = {item["id"]: item["rank"] for item in mixed.get("/cases/", sort="priority")}
    for item in ranked:
        assert item["rank"] == global_rank.get(item["id"])
    ranks = [item["rank"] for item in ranked if item["rank"] is not None]
    assert ranks == sorted(ranks)


def test_filter_results_match_expectations(mixed):
    def names(**params):
        return set(mixed.names(mixed.get("/cases/", sort="priority", **params)))

    assert names(risk="High") == {"Theta"}
    assert names(upcoming="true") == {"Delta", "Gamma"}
    assert names(overdue="true") == set()  # Epsilon is completed, Zeta archived
    assert names(overdue="true", include_archived="true") == {"Zeta"}
    assert names(missing_owner="true") == {"Iota"}
    assert names(include_archived="true") == set(EXPECTED_ORDER) | {"Epsilon", "Zeta"}


def test_visibility_scope_is_applied_to_all_new_queries(mixed, monkeypatch):
    from app.services import case_access

    only = mixed.ids["Gamma"]

    def narrow(query, user):
        return query.filter(models.Case.id == only)

    # Patch the policy wherever it was imported, as a future access rule would apply.
    import sys
    original = case_access.scope_case_query
    for module in list(sys.modules.values()):
        if getattr(module, "scope_case_query", None) is original:
            monkeypatch.setattr(module, "scope_case_query", narrow)

    assert [item["id"] for item in mixed.get("/cases/", sort="priority")] == [only]
    today = mixed.get("/dashboard/today")
    assert [item["case_id"] for item in today["items"]] == [only]
    assert today["total_open_cases"] == 1
    week = mixed.get("/dashboard/week")
    assert [item["case_id"] for group in week["groups"] for item in group["items"]] == [only]


def _count_queries(world, path, **params):
    statements = []

    def record(conn, cursor, statement, *args):
        statements.append(statement)

    event.listen(world.engine, "before_cursor_execute", record)
    try:
        world.get(path, **params)
    finally:
        event.remove(world.engine, "before_cursor_execute", record)
    return len(statements)


@pytest.mark.parametrize("count", [10, 500])
def test_query_count_is_constant_for_dashboard_endpoints(world, count):
    world.add(*[new_case(f"Fall {index:03d}", primary_deadline=d(index % 15)) for index in range(count)])
    with world.factory() as db:
        case_ids = [case_id for (case_id,) in db.query(models.Case.id)]
    world.add(
        *[models.Task(case_id=case_id, title="Aufgabe", due_date=d(2), status="Open") for case_id in case_ids],
        *[document(case_id, datetime(2026, 11, 18, 8, 0, tzinfo=timezone.utc)) for case_id in case_ids],
        *[deadline(case_id, d(index % 20), status="suggested" if index % 2 else "confirmed")
          for index, case_id in enumerate(case_ids)],
    )
    # Step 25 part 2: four ranking queries (cases, tasks, documents, deadlines; was three).
    assert _count_queries(world, "/dashboard/today") == 4
    assert _count_queries(world, "/dashboard/week") == 4
    # /cases: 1 filtered query + 4 ranking queries + the existing per-case
    # load of access entries during serialization (manager: no edit check).
    assert _count_queries(world, "/cases/", sort="priority") == 5 + count
    world.user = models.User(id=2, role="User", is_active=True, full_name="Ben")
    # Non-manager: plus the existing per-case edit-permission query.
    assert _count_queries(world, "/cases/", sort="priority") == 5 + 2 * count


def deadline(case_id, due, type="Sonstige", lead=3, status="confirmed"):
    return models.CaseDeadline(case_id=case_id, due_date=due, deadline_type=type,
                               preparation_lead_days=lead, status=status, created_at=OLD)


def test_dashboard_rows_show_the_deciding_deadline(world):
    world.add(new_case("Fristen"), new_case("Ohne"), new_case("Alt", primary_deadline=d(9)))
    fristen = world.ids["Fristen"]
    world.add(
        # Suggested Antwortfrist due Sun 22.11., 3 working days: 20., 19. and
        # (Buß- und Bettag 18.11. skipped) Tue 17.11.
        deadline(fristen, d(4), "Antwortfrist", status="suggested"),
        deadline(fristen, d(30), "Gerichtsfrist", lead=10),
        deadline(fristen, d(-1), status="done"),
        deadline(fristen, d(-2), status="rejected"),
    )
    expected = {"due_date": d(4).isoformat(), "deadline_type": "Antwortfrist",
                "preparation_start": d(-1).isoformat(), "status": "suggested"}

    items = {world.names([item], "case_id")[0]: item for item in world.get("/dashboard/today", limit=10)["items"]}
    row = items["Fristen"]
    assert row["deadline"] == expected
    assert row["classification"] == "Hoch"
    assert row["classification_reasons"] == ["Unbestätigte Frist am 22.11.2026"]
    assert (row["next_date"], row["next_date_kind"]) == (d(4).isoformat(), "deadline")
    assert items["Ohne"]["deadline"] is None
    # A Hauptfrist without a row: "Sonstige", confirmed, 3 working days.
    assert items["Alt"]["deadline"] == {"due_date": d(9).isoformat(), "deadline_type": "Sonstige",
                                        "preparation_start": d(6).isoformat(), "status": "confirmed"}

    week = world.get("/dashboard/week")
    listed = {(group["day"], world.names([item], "case_id")[0]): item
              for group in week["groups"] for item in group["items"]}
    assert set(listed) == {(d(4).isoformat(), "Fristen"), (d(6).isoformat(), "Alt")}
    card = listed[(d(4).isoformat(), "Fristen")]
    assert card["entry_kind"] == "deadline" and card["entry_deadline"] == expected
    assert card["deadline"] == expected

    # The case list keeps its fields; the deadline is a dashboard field only.
    assert all("deadline" not in item for item in world.get("/cases/", sort="priority"))


def test_dashboard_preparation_start_skips_christmas_and_new_year(world, monkeypatch):
    # Today Mon 28.12.2026. Antwortfrist due Thu 07.01.2027: 3 working days back,
    # skipping 06.01., 01.01., 31.12. and the weekend, is Wed 30.12.2026.
    today = date(2026, 12, 28)
    monkeypatch.setattr(dashboard, "berlin_today", lambda: today)
    world.add(new_case("Januar"))
    world.add(deadline(world.ids["Januar"], date(2027, 1, 7), "Antwortfrist"))

    row = world.get("/dashboard/today", limit=10)["items"][0]
    assert row["deadline"] == {"due_date": "2027-01-07", "deadline_type": "Antwortfrist",
                               "preparation_start": "2026-12-30", "status": "confirmed"}
    assert row["classification"] == "Hoch"  # was Mittel with the start on 04.01.

    week = world.get("/dashboard/week")
    assert [(group["day"], world.names(group["items"], "case_id")) for group in week["groups"]] == [
        ("2026-12-30", ["Januar"])
    ]


def test_later_suggested_deadline_with_near_preparation_raises_a_case(world):
    world.add(new_case("Erste", primary_deadline=d(10)), new_case("Zweite", primary_deadline=d(10)))
    with world.factory() as db:
        for name in ("Erste", "Zweite"):
            db.add(deadline(world.ids[name], d(10)))
        # Verjährung due 18.12., 20 working days back: preparation from 20.11.
        db.add(deadline(world.ids["Zweite"], d(30), "Verjährung", lead=20, status="suggested"))
        db.commit()
    items = world.get("/dashboard/today", limit=10)["items"]
    assert [(world.names([item], "case_id")[0], item["classification"]) for item in items] == [
        ("Zweite", "Hoch"), ("Erste", "Mittel"),
    ]
    assert items[0]["deadline"]["deadline_type"] == "Verjährung"
    assert items[0]["deadline"]["status"] == "suggested"
    assert items[0]["classification_reasons"] == ["Unbestätigte Frist am 18.12.2026"]


def test_old_task_worklist_endpoint_is_removed():
    # The old dashboard was its only caller; Heute wichtig and Diese Woche use
    # /dashboard/today and /dashboard/week (docs/plan.md, "Old dashboard").
    assert "/dashboard/worklist" not in {route.path for route in dashboard.router.routes}
    app = FastAPI()
    app.include_router(dashboard.router)
    app.dependency_overrides[get_current_user] = lambda: models.User(
        id=1, role="Manager", is_active=True, full_name="Test"
    )
    assert TestClient(app).get("/dashboard/worklist").status_code == 404
