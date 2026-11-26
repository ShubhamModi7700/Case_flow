from datetime import date, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app import models, schemas
from app.auth import get_current_user
from app.database import get_db
from app.clock import berlin_today
from app.services.case_access import scope_case_query
from app.services.case_ranking import load_ranking, ranked_item_fields, week_groups
from app.services.dashboard_worklist import build_worklist, preparation_lead_days

router = APIRouter(
    prefix="/dashboard",
    tags=["Dashboard"],
    dependencies=[
        Depends(get_current_user),
    ],
)


@router.get("/worklist", response_model=schemas.DashboardWorklist)
def dashboard_worklist(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    visible = scope_case_query(db.query(models.Case), current_user).filter(
        models.Case.status != "Completed",
        models.Case.is_archived.is_(False),
    )
    cases = visible.all()
    tasks = db.query(models.Task).filter(
        models.Task.case_id.in_(visible.with_entities(models.Case.id).statement),
        models.Task.status == "Open",
    ).all()
    return build_worklist(
        cases=cases, tasks=tasks, today=berlin_today(), lead_days=preparation_lead_days(),
    )


@router.get("/today", response_model=schemas.DashboardToday)
def dashboard_today(
    limit: int = Query(default=3, ge=1, le=100),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Heute wichtig: the first ``limit`` cases of the case-level ranking."""
    today = berlin_today()
    ranking = load_ranking(db, current_user, today)
    return schemas.DashboardToday(
        today=today,
        total_open_cases=len(ranking),
        items=[schemas.RankedCaseItem(**ranked_item_fields(item)) for item in ranking[:limit]],
    )


@router.get("/week", response_model=schemas.DashboardWeek)
def dashboard_week(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Diese Woche: cases with a relevant date in the next seven days, by date."""
    today = berlin_today()
    through, groups = week_groups(load_ranking(db, current_user, today), today, days=7)
    return schemas.DashboardWeek(
        today=today,
        through=through,
        groups=[
            schemas.DashboardWeekGroup(
                day=day,
                items=[
                    schemas.DashboardWeekItem(
                        **ranked_item_fields(item),
                        entry_kind=entry.kind,
                        entry_step=entry.step,
                    )
                    for item, entry in entries
                ],
            )
            for day, entries in groups
        ],
    )


@router.get("/summary")
def dashboard_summary(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    today = berlin_today()
    next_seven_days = today + timedelta(days=7)

    active_case_filters = (
        models.Case.status != "Completed",
        models.Case.is_archived.is_(False),
    )

    def visible_cases():
        return scope_case_query(db.query(models.Case), current_user)


    open_cases = (
        visible_cases()
        .filter(*active_case_filters)
        .count()
    )

    completed_cases = (
        visible_cases()
        .filter(
            models.Case.status == "Completed",
            models.Case.is_archived.is_(False),
        )
        .count()
    )

    low_risk_cases = (
        visible_cases()
        .filter(
            models.Case.risk == "Low",
            *active_case_filters,
        )
        .count()
    )

    medium_risk_cases = (
        visible_cases()
        .filter(
            models.Case.risk == "Medium",
            *active_case_filters,
        )
        .count()
    )

    high_risk_cases = (
        visible_cases()
        .filter(
            models.Case.risk == "High",
            *active_case_filters,
        )
        .count()
    )

    visible_case_ids = visible_cases().with_entities(models.Case.id).subquery()

    overdue_deadlines = (
        visible_cases()
        .filter(
            *active_case_filters,
            models.Case.primary_deadline.isnot(None),
            models.Case.primary_deadline < today,
        )
        .count()
    )

    upcoming_deadlines = (
        visible_cases()
        .filter(
            *active_case_filters,
            models.Case.primary_deadline.isnot(None),
            models.Case.primary_deadline >= today,
            models.Case.primary_deadline <= next_seven_days,
        )
        .count()
    )

    cases_without_responsible = (
        visible_cases()
        .filter(
            *active_case_filters,
            or_(
                models.Case.responsible_person.is_(None),
                models.Case.responsible_person == "",
            ),
        )
        .count()
    )

    cases_without_next_action = (
        visible_cases()
        .filter(
            *active_case_filters,
            or_(
                models.Case.next_action.is_(None),
                models.Case.next_action == "",
            ),
        )
        .count()
    )

    pending_ai_suggestions = (
        db.query(models.AIDocumentSuggestion)
        .filter(
            models.AIDocumentSuggestion.status == "Pending",
            models.AIDocumentSuggestion.current_case_id.in_(visible_case_ids),
        )
        .count()
    )

    pending_management_summaries = (
        db.query(models.CaseAISummary)
        .filter(
            models.CaseAISummary.status == "Pending",
            models.CaseAISummary.case_id.in_(visible_case_ids),
        )
        .count()
    )

    documents_ready_for_ai = (
        db.query(models.Document)
        .filter(
            models.Document.embedding_status == "Ready",
            models.Document.case_id.in_(visible_case_ids),
        )
        .count()
    )

    next_actions = (
        visible_cases()
        .filter(
            *active_case_filters,
            models.Case.primary_deadline.isnot(None),
            models.Case.primary_deadline >= today,
            models.Case.primary_deadline <= next_seven_days,
            models.Case.next_action.isnot(None),
            models.Case.next_action != "",
        )
        .order_by(models.Case.primary_deadline.asc())
        .limit(5)
        .all()
    )

    attention_candidates = (
        visible_cases()
        .filter(*active_case_filters)
        .all()
    )

    def attention_priority(case):
        is_overdue = bool(case.primary_deadline and case.primary_deadline < today)
        missing_owner = not (case.responsible_person or "").strip()
        missing_action = not (case.next_action or "").strip()
        high_risk = case.risk == "High"

        if is_overdue:
            return (0, case.primary_deadline or date.max, case.id)
        if high_risk:
            return (1, case.primary_deadline or date.max, case.id)
        if missing_owner:
            return (2, case.primary_deadline or date.max, case.id)
        if missing_action:
            return (3, case.primary_deadline or date.max, case.id)
        return (9, case.primary_deadline or date.max, case.id)

    attention_cases = [
        case
        for case in attention_candidates
        if (
            case.risk == "High"
            or (case.primary_deadline and case.primary_deadline < today)
            or not (case.responsible_person or "").strip()
            or not (case.next_action or "").strip()
        )
    ]
    attention_cases.sort(key=attention_priority)
    attention_cases = attention_cases[:10]

    def attention_reason(case):
        reasons = []
        if case.primary_deadline and case.primary_deadline < today:
            reasons.append("Frist überfällig")
        if case.risk == "High":
            reasons.append("Hohes Risiko")
        if not (case.responsible_person or "").strip():
            reasons.append("Verantwortung offen")
        if not (case.next_action or "").strip():
            reasons.append("Nächste Maßnahme offen")
        return " · ".join(reasons)

    pending_action_case_ids = set()
    if attention_cases:
        ids = [case.id for case in attention_cases if not (case.next_action or "").strip()]
        if ids:
            pending_action_case_ids.update(
                case_id for (case_id,) in db.query(models.CaseAISummary.case_id)
                .filter(models.CaseAISummary.case_id.in_(ids),
                        models.CaseAISummary.status == "Pending",
                        models.CaseAISummary.next_required_action.isnot(None),
                        models.CaseAISummary.next_required_action != "")
                .all()
            )
            pending_action_case_ids.update(
                case_id for (case_id,) in db.query(models.AIDocumentSuggestion.current_case_id)
                .filter(models.AIDocumentSuggestion.current_case_id.in_(ids),
                        models.AIDocumentSuggestion.status == "Pending",
                        models.AIDocumentSuggestion.suggested_next_action.isnot(None),
                        models.AIDocumentSuggestion.suggested_next_action != "")
                .all()
            )

    return {
        "open_cases": open_cases,
        "completed_cases": completed_cases,
        "low_risk_cases": low_risk_cases,
        "medium_risk_cases": medium_risk_cases,
        "high_risk_cases": high_risk_cases,
        "overdue_deadlines": overdue_deadlines,
        "upcoming_deadlines": upcoming_deadlines,
        "cases_without_responsible": cases_without_responsible,
        "cases_without_next_action": cases_without_next_action,
        "pending_ai_suggestions": pending_ai_suggestions,
        "pending_management_summaries": pending_management_summaries,
        "documents_ready_for_ai": documents_ready_for_ai,
        "next_due_actions": [
            {
                "case_id": item.id,
                "title": item.title,
                "next_action": item.next_action,
                "deadline": item.primary_deadline,
            }
            for item in next_actions
        ],
        "attention_items": [
            {
                "case_id": item.id,
                "title": item.title,
                "reason": attention_reason(item),
                "risk": item.risk,
                "next_action": item.next_action,
                "has_pending_ai_action": item.id in pending_action_case_ids,
                "responsible_person": item.responsible_person,
                "deadline": item.primary_deadline,
            }
            for item in attention_cases
        ],
    }
