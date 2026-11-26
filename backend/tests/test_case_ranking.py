"""Rule tests for the provisional case-level ranking (services/case_ranking.py).

One test per row of the rule table in docs/plan.md, the simulation's example
list (V5.2 p. 1 and p. 3, fictional date 18.11.2026), next step and date
derivation, and deterministic ordering. Pure functions; no database.
"""

import random
from datetime import date, timedelta
from types import SimpleNamespace

import pytest

from app.services.case_ranking import load_ranking, rank_cases, week_groups

TODAY = date(2026, 11, 18)


def d(offset: int) -> date:
    return TODAY + timedelta(days=offset)


def case(id=1, **changes):
    values = dict(id=id, title=f"Fall {id}", company=None, status="In Progress", is_archived=False,
                  risk="Low", responsible_person="Anna", next_action="Akte prüfen",
                  primary_deadline=None, follow_up_date=None)
    values.update(changes)
    return SimpleNamespace(**values)


def task(id=1, case_id=1, **changes):
    values = dict(id=id, case_id=case_id, title=f"Aufgabe {id}", status="Open",
                  priority="Medium", due_date=None)
    values.update(changes)
    return SimpleNamespace(**values)


def rank(cases, tasks=(), documents=None):
    return rank_cases(cases=list(cases), tasks=list(tasks),
                      new_document_counts=documents or {}, today=TODAY)


def one(changes=None, tasks=(), documents=0):
    return rank([case(**(changes or {}))], tasks, {1: documents} if documents else {})[0]


@pytest.mark.parametrize("changes,tasks,documents,expected_class,expected_reasons", [
    # Hoch
    ({"primary_deadline": d(-1)}, [], 0, "Hoch", ["Frist überfällig seit 17.11.2026"]),
    ({"primary_deadline": d(0)}, [], 0, "Hoch", ["Frist heute"]),
    ({"primary_deadline": d(1)}, [], 0, "Hoch", ["Frist morgen"]),
    ({"primary_deadline": d(3)}, [], 0, "Hoch", ["Frist am 21.11.2026"]),
    ({}, [task(due_date=d(-1))], 0, "Hoch", ["Aufgabe überfällig seit 17.11.2026"]),
    ({}, [task(due_date=d(2))], 0, "Hoch", ["Aufgabe fällig am 20.11.2026"]),
    ({"status": "Critical"}, [], 0, "Hoch", ["Kritischer Fallstatus"]),
    ({"risk": "High"}, [], 0, "Hoch", ["Hohes Fallrisiko"]),
    # Mittel
    ({}, [], 1, "Mittel", ["Neuer Eingang (1 Dokument)"]),
    ({}, [], 2, "Mittel", ["Neuer Eingang (2 Dokumente)"]),
    ({"primary_deadline": d(4)}, [], 0, "Mittel", ["Frist am 22.11.2026"]),
    ({"primary_deadline": d(7)}, [], 0, "Mittel", ["Frist am 25.11.2026"]),
    ({}, [task(due_date=d(6))], 0, "Mittel", ["Aufgabe fällig am 24.11.2026"]),
    ({"follow_up_date": d(0)}, [], 0, "Mittel", ["Wiedervorlage fällig"]),
    ({"follow_up_date": d(-3)}, [], 0, "Mittel", ["Wiedervorlage fällig"]),
    ({}, [task(priority="High")], 0, "Mittel", ["Hohe Aufgabenpriorität"]),
    ({"responsible_person": "  "}, [], 0, "Mittel", ["Verantwortung offen"]),
    ({"next_action": None}, [], 0, "Mittel", ["Nächste Maßnahme offen"]),
    # Im Blick
    ({"follow_up_date": d(1)}, [], 0, "Im Blick", ["Wiedervorlage am 19.11.2026"]),
    ({"follow_up_date": d(7)}, [], 0, "Im Blick", ["Wiedervorlage am 25.11.2026"]),
    # Geplant
    ({"follow_up_date": d(8)}, [], 0, "Geplant", ["Nächster Termin am 26.11.2026"]),
    ({"primary_deadline": d(8)}, [], 0, "Geplant", ["Nächster Termin am 26.11.2026"]),
    ({}, [task(due_date=d(30))], 0, "Geplant", ["Nächster Termin am 18.12.2026"]),
    ({}, [], 0, "Geplant", ["Kein Termin hinterlegt"]),
    # Several rows match: highest class wins, all reasons, most severe first.
    ({"risk": "High", "follow_up_date": d(2)}, [], 1, "Hoch",
     ["Hohes Fallrisiko", "Neuer Eingang (1 Dokument)", "Wiedervorlage am 20.11.2026"]),
])
def test_rule_table(changes, tasks, documents, expected_class, expected_reasons):
    item = one(changes, tasks, documents)
    assert item.classification == expected_class
    assert item.reasons == expected_reasons


def test_simulation_example_list_pages_1_and_3():
    # Ids deliberately not in simulation order, so the order comes from the rule.
    rows = [
        ("Hafenblick", 1, {}, [task(id=1, case_id=1, title="Antwortentwurf", due_date=date(2026, 12, 7))], 0),
        ("Rheinwerk", 2, {"follow_up_date": date(2026, 11, 25)}, [], 0),
        ("Komet", 3, {}, [task(id=3, case_id=3, title="Sachstand prüfen", due_date=date(2026, 11, 27))], 0),
        ("Südwerk", 4, {"next_action": "Eingang und Abweichungen prüfen"}, [], 1),
        ("Elbtor", 5, {"follow_up_date": date(2026, 12, 1)}, [], 0),
        ("Nordwerk", 6, {"primary_deadline": date(2026, 11, 19), "next_action": "Antwort vorbereiten"}, [], 0),
        ("Weitblick", 7, {"follow_up_date": date(2026, 12, 3)}, [], 0),
        ("Altstadt", 8, {}, [task(id=8, case_id=8, title="Rückmeldung", due_date=date(2026, 11, 26))], 0),
        ("Westpark", 9, {"follow_up_date": date(2026, 11, 24)}, [], 0),
        ("Bergland", 10, {"follow_up_date": date(2026, 11, 30)}, [], 0),
    ]
    cases = [case(id=case_id, title=name, **changes) for name, case_id, changes, _, _ in rows]
    tasks = [item for _, _, _, row_tasks, _ in rows for item in row_tasks]
    documents = {case_id: count for _, case_id, _, _, count in rows if count}
    names = {case_id: name for name, case_id, _, _, _ in rows}

    ranking = rank(cases, tasks, documents)
    assert [(item.rank, names[item.case_id], item.classification) for item in ranking] == [
        (1, "Nordwerk", "Hoch"),
        (2, "Südwerk", "Mittel"),
        (3, "Westpark", "Im Blick"),
        (4, "Rheinwerk", "Im Blick"),
        (5, "Altstadt", "Geplant"),
        (6, "Komet", "Geplant"),
        (7, "Bergland", "Geplant"),
        (8, "Elbtor", "Geplant"),
        (9, "Weitblick", "Geplant"),
        (10, "Hafenblick", "Geplant"),
    ]
    nordwerk, suedwerk = ranking[0], ranking[1]
    assert nordwerk.reasons == ["Frist morgen"] and nordwerk.next_step == "Antwort vorbereiten"
    assert suedwerk.reasons == ["Neuer Eingang (1 Dokument)"] and suedwerk.next_date is None
    # Page 1: three of ten; page 2: 19.11.-25.11.
    _, groups = week_groups(ranking, TODAY)
    assert [(day, [names[item.case_id] for item, _ in entries]) for day, entries in groups] == [
        (date(2026, 11, 19), ["Nordwerk"]),
        (date(2026, 11, 24), ["Westpark"]),
        (date(2026, 11, 25), ["Rheinwerk"]),
    ]


def test_next_step_and_date_come_from_the_earliest_relevant_date():
    tasks = [task(id=3, title="Später", due_date=d(9)), task(id=2, title="Früher", due_date=d(5)),
             task(id=4, title="Ohne Datum")]
    item = one({"primary_deadline": d(6), "follow_up_date": d(20)}, tasks)
    assert (item.next_date, item.next_date_kind, item.next_step) == (d(5), "task", "Früher")

    item = one({"primary_deadline": d(5)}, [task(due_date=d(5))])
    assert (item.next_date_kind, item.next_step) == ("deadline", "Akte prüfen")

    item = one({"follow_up_date": d(1), "next_action": None})
    assert (item.next_date_kind, item.next_step) == ("follow_up", "Nächste Maßnahme festlegen")

    assert one({"next_action": ""}, documents=1).next_step == "Neuen Eingang prüfen"
    assert one({"next_action": ""}).next_step == "Nächste Maßnahme festlegen"


def test_ai_proposals_are_ignored():
    item = one({"next_action": None, "suggested_next_action": "KI-Vorschlag",
                "suggested_deadline": d(0)})
    assert item.next_step == "Nächste Maßnahme festlegen" and item.next_date is None


def test_closed_cases_and_closed_tasks_are_left_out():
    ranking = rank(
        [case(id=1), case(id=2, status="Completed"), case(id=3, is_archived=True)],
        [task(id=1, case_id=1, due_date=d(-5), status="Completed"),
         task(id=2, case_id=2, due_date=d(0))],
    )
    assert [item.case_id for item in ranking] == [1]
    assert ranking[0].classification == "Geplant" and ranking[0].next_date is None


def test_ties_are_deterministic_and_independent_of_input_order():
    cases = [case(id=index, follow_up_date=d(index % 3 + 1)) for index in range(1, 13)]
    cases += [case(id=20, risk="High"), case(id=21, risk="High"), case(id=22, primary_deadline=d(-1)),
              case(id=23, primary_deadline=d(-1), risk="Medium")]
    tasks = [task(id=index, case_id=index, due_date=d(index)) for index in range(1, 13, 4)]
    reference = rank(cases, tasks)
    for seed in range(5):
        shuffled = cases[:]
        random.Random(seed).shuffle(shuffled)
        assert rank(shuffled, list(reversed(tasks))) == reference
    order = [item.case_id for item in reference]
    # Hoch: overdue first (same date: Medium risk +10 wins, then id), then the
    # task due tomorrow, then the undated High-risk cases by id.
    assert order[:5] == [23, 22, 1, 20, 21]
    assert [item.rank for item in reference] == list(range(1, len(cases) + 1))


def test_load_ranking_scopes_every_query_to_visible_open_cases(monkeypatch):
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.orm import Query, Session

    from app import models
    from app.services import case_ranking

    statements = []

    def read(query):
        statements.append(str(query.statement.compile(
            dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True},
        )))
        return []

    monkeypatch.setattr(Query, "all", read)
    monkeypatch.setattr(case_ranking, "scope_case_query",
                        lambda query, user: query.filter(models.Case.id == 42))
    assert load_ranking(Session(), models.User(id=7, role="User"), TODAY) == []
    assert len(statements) == 3
    for sql in statements:
        assert "cases.id = 42" in sql
        assert "cases.status != 'Completed'" in sql
        assert "cases.is_archived IS false" in sql
    assert "tasks.status = 'Open'" in statements[1]
    # Berlin midnight of 16.11.2026 (CET) is 15.11.2026 23:00 UTC.
    assert "documents.uploaded_at >= '2026-11-15 23:00:00+00:00'" in statements[2]
