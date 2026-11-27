"""One ranking at case level for Heute wichtig, Diese Woche and Alle Vorgänge.

One row per case: a case's open tasks feed into its row instead of appearing as
separate rows. Each row carries rank, Einstufung (Hoch, Mittel, Im Blick,
Geplant), the German reasons for it, the next step and the next relevant date.

The classification rule is provisional (docs/plan.md, "Provisional ranking
rule"). Every threshold and weight sits in the marked block below; callers only
use ``load_ranking``, ``rank_cases`` and ``week_groups``.
"""

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta, timezone

from sqlalchemy import func
from sqlalchemy.orm import Session

from app import models
from app.clock import BERLIN, berlin_today
from app.services.case_access import scope_case_query


def format_calendar_date(value: date) -> str:
    """Format years including legacy years 0001-0999 without ambiguity."""
    return f"{value.day:02d}.{value.month:02d}.{value.year:04d}"


@dataclass(frozen=True)
class DatedEntry:
    """One relevant date of a case: its deadline, follow-up or an open task."""

    day: date
    kind: str  # "deadline" | "task" | "follow_up"
    step: str
    task_id: int | None = None


@dataclass(frozen=True)
class CaseSignals:
    """Everything the rule may look at for one case, already reduced to facts."""

    today: date
    status: str
    risk: str
    deadline: date | None
    follow_up: date | None
    first_task_due: date | None
    has_high_priority_task: bool
    has_owner: bool
    has_next_action: bool
    new_documents: int
    next_date: date | None


# =====================================================================
# === PROVISIONAL RANKING RULE: replace here only (docs/plan.md) ===
# =====================================================================
HOCH, MITTEL, IM_BLICK, GEPLANT = "Hoch", "Mittel", "Im Blick", "Geplant"
CLASS_ORDER = {HOCH: 0, MITTEL: 1, IM_BLICK: 2, GEPLANT: 3}

HIGH_DAYS = 3  # deadline / task due within today..today+3 (or overdue) -> Hoch
WATCH_DAYS = 7  # deadline / task due in 4..7 days -> Mittel; follow-up in 1..7 days -> Im Blick
NEW_DOCUMENT_DAYS = 3  # documents uploaded on the last 3 Berlin calendar days -> Mittel

# Tie-break inside a class and date; the weights of the former SQL score.
SCORE_WEIGHTS = {
    "overdue": 100,
    "risk_high": 50,
    "critical": 40,
    "no_next_action": 20,
    "no_owner": 15,
    "risk_medium": 10,
}


def _deadline_reason(day: date, today: date) -> str:
    delta = (day - today).days
    if delta < 0:
        return f"Frist überfällig seit {format_calendar_date(day)}"
    if delta == 0:
        return "Frist heute"
    if delta == 1:
        return "Frist morgen"
    return f"Frist am {format_calendar_date(day)}"


def _task_reason(day: date, today: date) -> str:
    delta = (day - today).days
    if delta < 0:
        return f"Aufgabe überfällig seit {format_calendar_date(day)}"
    if delta == 0:
        return "Aufgabe heute fällig"
    if delta == 1:
        return "Aufgabe morgen fällig"
    return f"Aufgabe fällig am {format_calendar_date(day)}"


def _date_class(day: date, today: date) -> str | None:
    delta = (day - today).days
    if delta <= HIGH_DAYS:
        return HOCH
    if delta <= WATCH_DAYS:
        return MITTEL
    return None


def classify(s: CaseSignals) -> tuple[str, list[str]]:
    """Return the Einstufung and every matching reason, most severe first."""
    hits: list[tuple[str, str]] = []
    if s.deadline is not None and (level := _date_class(s.deadline, s.today)):
        hits.append((level, _deadline_reason(s.deadline, s.today)))
    if s.first_task_due is not None and (level := _date_class(s.first_task_due, s.today)):
        hits.append((level, _task_reason(s.first_task_due, s.today)))
    if s.status == "Critical":
        hits.append((HOCH, "Kritischer Fallstatus"))
    if s.risk == "High":
        hits.append((HOCH, "Hohes Fallrisiko"))
    if s.new_documents:
        noun = "Dokument" if s.new_documents == 1 else "Dokumente"
        hits.append((MITTEL, f"Neuer Eingang ({s.new_documents} {noun})"))
    if s.follow_up is not None:
        delta = (s.follow_up - s.today).days
        if delta <= 0:
            hits.append((MITTEL, "Wiedervorlage fällig"))
        elif delta <= WATCH_DAYS:
            hits.append((IM_BLICK, f"Wiedervorlage am {format_calendar_date(s.follow_up)}"))
    if s.has_high_priority_task:
        hits.append((MITTEL, "Hohe Aufgabenpriorität"))
    if not s.has_owner:
        hits.append((MITTEL, "Verantwortung offen"))
    if not s.has_next_action:
        hits.append((MITTEL, "Nächste Maßnahme offen"))
    if not hits:
        if s.next_date is None:
            return GEPLANT, ["Kein Termin hinterlegt"]
        return GEPLANT, [f"Nächster Termin am {format_calendar_date(s.next_date)}"]
    hits.sort(key=lambda hit: CLASS_ORDER[hit[0]])  # stable: keeps rule order inside a class
    return hits[0][0], [reason for _, reason in hits]


def score(s: CaseSignals) -> int:
    dates = [day for day in (s.deadline, s.first_task_due) if day is not None]
    total = 0
    if any(day < s.today for day in dates):
        total += SCORE_WEIGHTS["overdue"]
    if s.risk == "High":
        total += SCORE_WEIGHTS["risk_high"]
    if s.status == "Critical":
        total += SCORE_WEIGHTS["critical"]
    if not s.has_next_action:
        total += SCORE_WEIGHTS["no_next_action"]
    if not s.has_owner:
        total += SCORE_WEIGHTS["no_owner"]
    if s.risk == "Medium":
        total += SCORE_WEIGHTS["risk_medium"]
    return total


def order_key(classification: str, next_date: date | None, case_score: int, case_id: int):
    """Class, then next relevant date (none last), then score, then case id."""
    return (CLASS_ORDER[classification], next_date or date.max, -case_score, case_id)
# =====================================================================
# === END OF PROVISIONAL RANKING RULE ===
# =====================================================================


FALLBACK_NEXT_STEP = "Nächste Maßnahme festlegen"
NEW_DOCUMENT_NEXT_STEP = "Neuen Eingang prüfen"
_KIND_ORDER = {"deadline": 0, "task": 1, "follow_up": 2}


@dataclass
class RankedCase:
    case_id: int
    classification: str
    reasons: list[str]
    next_step: str
    next_date: date | None
    next_date_kind: str | None
    score: int
    entries: tuple[DatedEntry, ...] = ()
    rank: int = 0
    case: object = field(default=None, compare=False, repr=False)


def _text(value) -> str:
    return (value or "").strip()


def _evaluate(case, open_tasks: list, new_documents: int, today: date) -> RankedCase:
    next_action = _text(case.next_action)
    case_step = next_action or (NEW_DOCUMENT_NEXT_STEP if new_documents else FALLBACK_NEXT_STEP)
    entries = []
    if case.primary_deadline is not None:
        entries.append(DatedEntry(case.primary_deadline, "deadline", case_step))
    if case.follow_up_date is not None:
        entries.append(DatedEntry(case.follow_up_date, "follow_up", case_step))
    for task in open_tasks:
        if task.due_date is not None:
            entries.append(DatedEntry(task.due_date, "task", _text(task.title) or case_step, task.id))
    entries.sort(key=lambda entry: (entry.day, _KIND_ORDER[entry.kind], entry.task_id or 0))
    first = entries[0] if entries else None
    task_dates = [entry.day for entry in entries if entry.kind == "task"]

    signals = CaseSignals(
        today=today,
        status=case.status,
        risk=case.risk,
        deadline=case.primary_deadline,
        follow_up=case.follow_up_date,
        first_task_due=task_dates[0] if task_dates else None,
        has_high_priority_task=any(task.priority == "High" for task in open_tasks),
        has_owner=bool(_text(case.responsible_person)),
        has_next_action=bool(next_action),
        new_documents=new_documents,
        next_date=first.day if first else None,
    )
    classification, reasons = classify(signals)
    return RankedCase(
        case_id=case.id,
        classification=classification,
        reasons=reasons,
        next_step=first.step if first else case_step,
        next_date=first.day if first else None,
        next_date_kind=first.kind if first else None,
        score=score(signals),
        entries=tuple(entries),
        case=case,
    )


def rank_cases(*, cases, tasks, new_document_counts: dict[int, int], today: date) -> list[RankedCase]:
    """Rank open, non-archived cases; pure function, ranks are 1..n."""
    open_cases = [case for case in cases if not case.is_archived and case.status != "Completed"]
    open_ids = {case.id for case in open_cases}
    tasks_by_case: dict[int, list] = defaultdict(list)
    for task in tasks:
        if task.case_id in open_ids and task.status == "Open":
            tasks_by_case[task.case_id].append(task)
    ranked = [
        _evaluate(case, tasks_by_case[case.id], new_document_counts.get(case.id, 0), today)
        for case in open_cases
    ]
    ranked.sort(key=lambda item: order_key(item.classification, item.next_date, item.score, item.case_id))
    for position, item in enumerate(ranked, start=1):
        item.rank = position
    return ranked


def new_document_cutoff(today: date) -> datetime:
    """Berlin midnight at the start of the new-document window, as UTC."""
    first_day = today - timedelta(days=NEW_DOCUMENT_DAYS - 1)
    return datetime.combine(first_day, time.min, tzinfo=BERLIN).astimezone(timezone.utc)


def load_ranking(db: Session, user: models.User, today: date | None = None) -> list[RankedCase]:
    """Rank every case the user may see; three queries regardless of case count."""
    today = today or berlin_today()
    visible = scope_case_query(db.query(models.Case), user).filter(
        models.Case.status != "Completed",
        models.Case.is_archived.is_(False),
    )
    cases = visible.all()
    visible_ids = visible.with_entities(models.Case.id).statement
    tasks = db.query(models.Task).filter(
        models.Task.case_id.in_(visible_ids),
        models.Task.status == "Open",
    ).all()
    counts = dict(
        db.query(models.Document.case_id, func.count(models.Document.id))
        .filter(
            models.Document.case_id.in_(visible_ids),
            models.Document.uploaded_at >= new_document_cutoff(today),
        )
        .group_by(models.Document.case_id)
        .all()
    )
    return rank_cases(cases=cases, tasks=tasks, new_document_counts=counts, today=today)


def ranking_fields(item: RankedCase | None) -> dict:
    """The optional ranking fields of a case response (empty for closed cases)."""
    if item is None:
        return {}
    return {
        "rank": item.rank,
        "classification": item.classification,
        "classification_reasons": list(item.reasons),
        "next_step": item.next_step,
        "next_date": item.next_date,
        "next_date_kind": item.next_date_kind,
    }


def ranked_item_fields(item: RankedCase) -> dict:
    """Fields of a dashboard row: ranking plus the case's name and owner."""
    case = item.case
    return {
        **ranking_fields(item),
        "case_id": item.case_id,
        "title": case.title,
        "company": case.company,
        "responsible_person": _text(case.responsible_person) or None,
    }


def week_groups(ranking: list[RankedCase], today: date, days: int = 7):
    """Cases with a relevant date in today+1..today+days, once each, under their
    earliest date in that window. Groups by date; items in rank order."""
    through = today + timedelta(days=days)
    groups: dict[date, list[tuple[RankedCase, DatedEntry]]] = defaultdict(list)
    for item in ranking:
        entry = next((entry for entry in item.entries if today < entry.day <= through), None)
        if entry is not None:
            groups[entry.day].append((item, entry))
    return through, sorted(groups.items(), key=lambda group: group[0])
