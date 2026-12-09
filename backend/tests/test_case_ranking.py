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
    # Step 25 part 2: a Hauptfrist counts as "Sonstige" (3 working days lead) and
    # ranks on its preparation start: 22.11. (Sun) -> 18.11., 25.11. -> 20.11.
    # (Hoch since then), 26.11. -> 23.11. (Mittel; was Geplant).
    ({"primary_deadline": d(4)}, [], 0, "Hoch", ["Frist am 22.11.2026"]),
    ({"primary_deadline": d(7)}, [], 0, "Hoch", ["Frist am 25.11.2026"]),
    ({"primary_deadline": d(8)}, [], 0, "Mittel", ["Frist am 26.11.2026"]),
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
    ({"primary_deadline": d(13)}, [], 0, "Geplant", ["Nächster Termin am 01.12.2026"]),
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
    # The deadline on 24.11. starts its preparation on 19.11., before the task
    # on 23.11., so it sets the next date (step 25 part 2; was the task).
    item = one({"primary_deadline": d(6), "follow_up_date": d(20)}, tasks)
    assert (item.next_date, item.next_date_kind, item.next_step) == (d(6), "deadline", "Akte prüfen")
    item = one({"primary_deadline": d(13), "follow_up_date": d(20)}, tasks)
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
    # Step 25 part 2: a fourth query for the open deadlines (was three).
    assert len(statements) == 4
    for sql in statements:
        assert "cases.id = 42" in sql
        assert "cases.status != 'Completed'" in sql
        assert "cases.is_archived IS false" in sql
    assert "tasks.status = 'Open'" in statements[1]
    # Berlin midnight of 16.11.2026 (CET) is 15.11.2026 23:00 UTC.
    assert "documents.uploaded_at >= '2026-11-15 23:00:00+00:00'" in statements[2]
    assert "FROM case_deadlines" in statements[3]
    assert "case_deadlines.status IN ('suggested', 'confirmed')" in statements[3]


# --- Step 25, part 2: every open deadline, ranked on its preparation start ---

def deadline(id=1, case_id=1, due=None, type="Sonstige", lead=3, status="confirmed"):
    return SimpleNamespace(id=id, case_id=case_id, due_date=due, deadline_type=type,
                           preparation_lead_days=lead, status=status)


def ranked(cases, deadlines, tasks=()):
    return rank_cases(cases=list(cases), tasks=list(tasks), new_document_counts={},
                      today=TODAY, deadlines=list(deadlines))


def single(deadlines, tasks=(), **changes):
    return ranked([case(**changes)], deadlines, tasks)[0]


@pytest.mark.parametrize("due,type,lead,preparation,expected_class,expected_reasons", [
    # Verjährung due in 15 days: 20 working days back (Buß- und Bettag 18.11.
    # skipped) is 04.11., so Hoch now.
    (d(15), "Verjährung", 20, date(2026, 11, 4), "Hoch", ["Frist am 03.12.2026"]),
    (d(15), "Gerichtsfrist", 10, d(1), "Hoch", ["Frist am 03.12.2026"]),
    (d(19), "Gerichtsfrist", 10, d(5), "Mittel", ["Frist am 07.12.2026"]),
    (d(21), "Gerichtsfrist", 10, d(7), "Mittel", ["Frist am 09.12.2026"]),
    (d(22), "Gerichtsfrist", 10, d(8), "Geplant", ["Nächster Termin am 10.12.2026"]),
    # Lead 0: the start is the due date, or the working day before it when the
    # due date is not a working day (Sat 21.11. -> Fri 20.11.).
    (d(3), "Sonstige", 0, d(2), "Hoch", ["Frist am 21.11.2026"]),
    (d(5), "Sonstige", 0, d(5), "Mittel", ["Frist am 23.11.2026"]),
])
def test_preparation_start_sets_the_class(due, type, lead, preparation, expected_class, expected_reasons):
    item = single([deadline(due=due, type=type, lead=lead)])
    assert item.deadline.preparation_start == preparation
    assert (item.classification, item.reasons) == (expected_class, expected_reasons)
    assert item.next_date == due and item.next_date_kind == "deadline"


def test_date_thresholds_are_unchanged():
    # 3 days Hoch, 7 days Mittel. A preparation start of TODAY + 3 or + 4 is a
    # weekend here, so the boundary is checked on the date rule directly.
    from app.services.case_ranking import _date_class

    assert [_date_class(d(n), TODAY) for n in (3, 4, 7, 8)] == ["Hoch", "Mittel", "Mittel", None]


def test_overdue_and_today_still_go_by_the_due_date():
    item = single([deadline(due=d(-1), type="Antwortfrist")])
    assert (item.classification, item.reasons) == ("Hoch", ["Frist überfällig seit 17.11.2026"])
    assert item.score == 100
    item = single([deadline(due=d(0), type="Verjährung", lead=20)])
    assert (item.classification, item.reasons, item.score) == ("Hoch", ["Frist heute"], 0)
    assert single([deadline(due=d(1))]).reasons == ["Frist morgen"]


def test_suggested_deadline_ranks_like_a_confirmed_one_and_is_marked():
    cases = [case(id=1), case(id=2), case(id=3)]
    rows = [deadline(id=1, case_id=2, due=d(1), status="suggested"),
            deadline(id=2, case_id=1, due=d(1), status="confirmed")]
    result = ranked(cases, rows)
    assert [item.case_id for item in result] == [1, 2, 3]
    confirmed, suggested = result[0], result[1]
    assert confirmed.classification == suggested.classification == "Hoch"
    assert confirmed.reasons == ["Frist morgen"]
    assert suggested.reasons == ["Unbestätigte Frist morgen"]
    assert suggested.deadline.status == "suggested" and suggested.next_date == d(1)
    assert single([deadline(due=d(-2), status="suggested")]).reasons == [
        "Unbestätigte Frist überfällig seit 16.11.2026"]
    assert single([deadline(due=d(0), status="suggested")]).reasons == ["Unbestätigte Frist heute"]
    assert single([deadline(due=d(5), lead=0, status="suggested")]).reasons == [
        "Unbestätigte Frist am 23.11.2026"]


def test_switch_leaves_suggested_deadlines_out(monkeypatch):
    from app.services import case_ranking

    rows = [deadline(id=1, due=d(1), status="suggested")]
    assert single(rows).classification == "Hoch"
    monkeypatch.setattr(case_ranking, "RANK_SUGGESTED_DEADLINES", False)
    item = single(rows)
    assert (item.classification, item.reasons) == ("Geplant", ["Kein Termin hinterlegt"])
    assert item.deadline is None and item.next_date is None and item.entries == ()
    # A confirmed deadline still counts; the suggested one never decides.
    item = single(rows + [deadline(id=2, due=d(5), lead=0)])
    assert item.deadline.id == 2 and item.reasons == ["Frist am 23.11.2026"]
    _, groups = week_groups([item], TODAY)
    assert [(day, entry.deadline.id) for day, entries in groups for _, entry in entries] == [(d(5), 2)]


def test_deciding_deadline_among_several():
    # An overdue deadline decides, even against an earlier preparation start.
    item = single([deadline(id=1, due=d(10), type="Verjährung", lead=20),
                   deadline(id=2, due=d(-1), type="Antwortfrist")])
    assert item.deadline.id == 2
    assert (item.reasons, item.next_date) == (["Frist überfällig seit 17.11.2026"], d(-1))
    # Otherwise the earliest preparation start, not the earliest due date.
    item = single([deadline(id=1, due=d(6), type="Antwortfrist"),          # prep. 19.11.
                   deadline(id=2, due=d(14), type="Gerichtsfrist", lead=10)])  # prep. 18.11.
    assert item.deadline.id == 2
    assert (item.next_date, item.next_date_kind, item.reasons) == (d(14), "deadline", ["Frist am 02.12.2026"])
    # Same preparation start: earlier due date first.
    item = single([deadline(id=1, due=d(5), type="Antwortfrist"),  # 23.11., prep. 18.11.
                   deadline(id=2, due=d(0), lead=0)])
    assert item.deadline.id == 2
    # Same dates: confirmed before suggested, then the lower id.
    item = single([deadline(id=1, due=d(2), status="suggested"), deadline(id=2, due=d(2))])
    assert item.deadline.id == 2
    item = single([deadline(id=3, due=d(2)), deadline(id=2, due=d(2))])
    assert item.deadline.id == 2


def test_several_deadlines_still_give_one_row_per_case():
    rows = [deadline(id=index, case_id=1, due=d(index)) for index in range(1, 6)]
    rows += [deadline(id=10, case_id=2, due=d(3), status="suggested")]
    result = ranked([case(id=1), case(id=2)], rows)
    assert sorted(item.case_id for item in result) == [1, 2]
    first = next(item for item in result if item.case_id == 1)
    assert len([entry for entry in first.entries if entry.kind == "deadline"]) == 5
    assert first.reasons == ["Frist morgen"]


def test_closed_deadlines_are_ignored():
    item = single([deadline(id=1, due=d(0), status="done"), deadline(id=2, due=d(-1), status="rejected")])
    assert (item.classification, item.deadline, item.next_date) == ("Geplant", None, None)


def test_hauptfrist_without_a_row_counts_as_sonstige():
    from app.services.case_deadlines import preparation_start

    item = single([], primary_deadline=d(5))
    assert (item.deadline.deadline_type, item.deadline.status, item.deadline.id) == ("Sonstige", "confirmed", 0)
    assert item.deadline.preparation_start == preparation_start(d(5), 3)
    # With a row on that date, the row is used and nothing is added.
    item = single([deadline(id=7, due=d(5), type="Antwortfrist", lead=10)], primary_deadline=d(5))
    assert [entry.deadline.id for entry in item.entries if entry.kind == "deadline"] == [7]
    assert item.deadline.deadline_type == "Antwortfrist"
    # A closed row on that date does not count, so the Hauptfrist still does.
    item = single([deadline(id=7, due=d(5), status="done")], primary_deadline=d(5))
    assert item.deadline.id == 0


def test_cases_are_ordered_by_preparation_start():
    rows = [deadline(id=1, case_id=1, due=d(6), type="Antwortfrist"),             # prep. 19.11.
            deadline(id=2, case_id=2, due=d(25), type="Verjährung", lead=20),     # prep. 16.11.
            deadline(id=3, case_id=3, due=d(2), type="Zahlungsfrist")]            # prep. 17.11.
    result = ranked([case(id=1), case(id=2), case(id=3)], rows)
    assert [item.case_id for item in result] == [2, 3, 1]
    assert all(item.classification == "Hoch" for item in result)


def test_week_lists_a_deadline_under_its_preparation_start_or_due_date():
    rows = [
        # Preparation starts 25.11. (inside the window), due 09.12. (outside).
        deadline(id=1, case_id=1, due=d(21), type="Gerichtsfrist", lead=10),
        # Preparation started 16.11. (past), due 19.11.
        deadline(id=2, case_id=2, due=d(1), type="Antwortfrist", status="suggested"),
        # Preparation starts today (outside the window), due 21.11.
        deadline(id=3, case_id=3, due=d(3)),
        # Preparation starts 23.11., due 26.11.: both inside, the earlier counts.
        deadline(id=4, case_id=4, due=d(8)),
    ]
    _, groups = week_groups(ranked([case(id=index) for index in range(1, 5)], rows), TODAY)
    listed = [(day, item.case_id, entry.deadline.id) for day, entries in groups for item, entry in entries]
    assert listed == [(d(1), 2, 2), (d(3), 3, 3), (d(5), 4, 4), (d(7), 1, 1)]
