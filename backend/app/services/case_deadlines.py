"""Several deadlines per case (step 25; docs/plan.md, "Several deadlines per case").

A deadline is ``suggested`` (from a document, shown as "unbestätigt"),
``confirmed``, ``rejected`` or ``done``. ``cases.primary_deadline`` stays as
the "Hauptfrist" that risk, filters and the timeline read: it is the earliest
confirmed deadline of an open case, written by ``sync_primary_deadline`` after
every change. The ranking (services/case_ranking.py, step 25 part 2) reads
every open deadline with its ``preparation_start`` instead.

Only Managers change deadlines (decision of 7 December 2026, provisional).
"""

from __future__ import annotations

from datetime import date

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app import models
from app.clock import format_calendar_date
from app.services.working_days import is_non_working_day, working_day_before

SUGGESTED, CONFIRMED, REJECTED, DONE = "suggested", "confirmed", "rejected", "done"
DEADLINE_STATUSES = (SUGGESTED, CONFIRMED, REJECTED, DONE)
OPEN_STATUSES = (SUGGESTED, CONFIRMED)

OTHER_TYPE = "Sonstige"
DEADLINE_TYPES = (
    "Antwortfrist",
    "Zahlungsfrist",
    "Gerichtsfrist",
    "Gerichtstermin",
    "Vertragsfrist",
    "Verjährung",
    OTHER_TYPE,
)


# =====================================================================
# === PROVISIONAL PREPARATION LEAD: replace here only (docs/plan.md) ===
# =====================================================================
# Working days before the due date on which preparation starts. A working day
# is Monday to Friday without public holidays (all Bundesländer) and firm days
# off; see services/working_days.py. The values are an open decision.
DEFAULT_LEAD_DAYS = {
    "Antwortfrist": 3,
    "Zahlungsfrist": 3,
    "Gerichtsfrist": 10,
    "Gerichtstermin": 10,
    "Vertragsfrist": 10,
    "Verjährung": 20,
    OTHER_TYPE: 3,
}
MAX_LEAD_DAYS = 60  # also the upper bound of case_deadlines_lead_check
# =====================================================================
# === END OF PROVISIONAL PREPARATION LEAD ===
# =====================================================================


DESCRIPTION_MAX = 500  # case_deadlines.description VARCHAR(500)


def clean_description(value: str | None) -> str | None:
    return (value or "").strip()[:DESCRIPTION_MAX] or None


def default_lead_days(deadline_type: str) -> int:
    return DEFAULT_LEAD_DAYS[deadline_type]


def preparation_start(due: date, lead_days: int) -> date:
    """The day ``lead_days`` working days before ``due`` (services/working_days:
    Mon-Fri without public holidays of all Bundesländer and firm days off).

    Always a working day: with lead 0 a due date on a non-working day moves to
    the working day before. The due date itself is never moved.
    """
    day = due
    for _ in range(lead_days):
        day = working_day_before(day)
    if is_non_working_day(day):
        day = working_day_before(day)
    return day


def primary_deadline_for(case: models.Case, deadlines) -> date | None:
    """The Hauptfrist: earliest confirmed deadline; none for a completed case."""
    if case.status == "Completed":
        return None
    dates = [item.due_date for item in deadlines if item.status == CONFIRMED]
    return min(dates) if dates else None


def case_deadlines(db: Session, case_id: int) -> list[models.CaseDeadline]:
    return db.query(models.CaseDeadline).filter(models.CaseDeadline.case_id == case_id).all()


LEGACY_DESCRIPTION = "Bisherige Hauptfrist"  # also in sql/case_deadlines.sql


def _adopt_legacy_primary_deadline(db: Session, case: models.Case) -> models.CaseDeadline:
    """The SQL backfill for one case: a Hauptfrist written without a row
    (e.g. by the old backend after the SQL ran) becomes a confirmed deadline."""
    now = models.utc_now()
    row = models.CaseDeadline(
        case_id=case.id,
        due_date=case.primary_deadline,
        deadline_type=OTHER_TYPE,
        description=LEGACY_DESCRIPTION,
        preparation_lead_days=default_lead_days(OTHER_TYPE),
        status=CONFIRMED,
        created_at=now,
        confirmed_at=now,
    )
    db.add(row)
    db.flush()
    return row


def sync_primary_deadline(db: Session, case: models.Case) -> None:
    """Set the Hauptfrist from the deadline list. A Hauptfrist that has no row
    on its date is adopted first, so it is never dropped silently."""
    db.flush()
    rows = case_deadlines(db, case.id)
    if case.primary_deadline is not None and not any(row.due_date == case.primary_deadline for row in rows):
        rows.append(_adopt_legacy_primary_deadline(db, case))
    case.primary_deadline = primary_deadline_for(case, rows)


def describe(deadline: models.CaseDeadline) -> str:
    """German one-line description for the history."""
    text = f"{deadline.deadline_type} am {format_calendar_date(deadline.due_date)}"
    if deadline.description:
        text += f" – {deadline.description}"
    return text


def add_history(db: Session, case: models.Case, user: models.User | None, change: str, note: str) -> None:
    db.add(
        models.History(
            case_id=case.id,
            change=change,
            responsible_person=(user.full_name if user is not None else None) or case.responsible_person,
            note=note,
        )
    )


def add_confirmed_deadline(
    db: Session,
    case: models.Case,
    user: models.User,
    due_date: date,
    *,
    deadline_type: str = OTHER_TYPE,
    description: str | None = None,
    preparation_lead_days: int | None = None,
    source_document_id: int | None = None,
    source_page: int | None = None,
    source_passage: str | None = None,
    source_suggestion_id: int | None = None,
) -> models.CaseDeadline:
    """A deadline a person sets: confirmed at once.

    An open deadline of the case on the same date is confirmed instead of
    adding a second row for the same date. Does not commit.
    """
    now = models.utc_now()
    description = clean_description(description)
    db.flush()
    existing = (
        db.query(models.CaseDeadline)
        .filter(
            models.CaseDeadline.case_id == case.id,
            models.CaseDeadline.due_date == due_date,
            models.CaseDeadline.status.in_(OPEN_STATUSES),
        )
        .order_by(models.CaseDeadline.id)
        .first()
    )
    if existing is not None:
        if existing.status == SUGGESTED:
            existing.status = CONFIRMED
            existing.confirmed_by = user.id
            existing.confirmed_at = now
            add_history(db, case, user, "Frist bestätigt", describe(existing))
        return existing

    deadline = models.CaseDeadline(
        case_id=case.id,
        due_date=due_date,
        deadline_type=deadline_type,
        description=description,
        preparation_lead_days=(
            default_lead_days(deadline_type) if preparation_lead_days is None else preparation_lead_days
        ),
        source_document_id=source_document_id,
        source_page=source_page,
        source_passage=source_passage,
        source_suggestion_id=source_suggestion_id,
        status=CONFIRMED,
        created_by=user.id,
        created_at=now,
        confirmed_by=user.id,
        confirmed_at=now,
    )
    db.add(deadline)
    add_history(db, case, user, "Frist angelegt", describe(deadline))
    return deadline


# Action -> (statuses it is allowed from, new status, history text).
ACTIONS = {
    "confirm": ((SUGGESTED,), CONFIRMED, "Frist bestätigt"),
    "reject": ((SUGGESTED, CONFIRMED), REJECTED, "Frist verworfen"),
    "done": ((SUGGESTED, CONFIRMED), DONE, "Frist erledigt"),
}
ALREADY_HANDLED = "Diese Frist wurde bereits bearbeitet."


def apply_action(db: Session, case: models.Case, deadline: models.CaseDeadline, action: str, user: models.User) -> None:
    allowed, new_status, change = ACTIONS[action]
    if deadline.status not in allowed:
        raise HTTPException(status_code=409, detail=ALREADY_HANDLED)
    now = models.utc_now()
    deadline.status = new_status
    if new_status == CONFIRMED:
        deadline.confirmed_by = user.id
        deadline.confirmed_at = now
    else:
        deadline.closed_by = user.id
        deadline.closed_at = now
    add_history(db, case, user, change, describe(deadline))
