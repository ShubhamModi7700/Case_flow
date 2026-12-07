"""Deadlines of a case (step 25): list for everyone who may view the case;
add, edit, confirm, reject and done for Managers with edit rights."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app import models, schemas
from app.auth import get_current_user, require_manager
from app.database import get_db
from app.services import case_deadlines as deadlines
from app.services.auto_analysis import FAILED as AUTO_ANALYSIS_FAILED
from app.services.case_access import require_case_edit, require_case_view
from app.services.document_roles import evidence_only
from app.services.risk import refresh_risk_suggestion

router = APIRouter(
    tags=["Deadlines"],
    dependencies=[Depends(get_current_user)],
)


def _case_or_404(db: Session, case_id: int) -> models.Case:
    case = db.query(models.Case).filter(models.Case.id == case_id).first()
    if case is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Fall nicht gefunden")
    return case


def _deadline_or_404(db: Session, deadline_id: int) -> models.CaseDeadline:
    deadline = db.query(models.CaseDeadline).filter(models.CaseDeadline.id == deadline_id).first()
    if deadline is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Frist nicht gefunden")
    return deadline


def _responses(db: Session, rows: list[models.CaseDeadline]) -> list[schemas.CaseDeadlineResponse]:
    """Response rows; users and documents are loaded in one query each."""
    user_ids = {
        user_id
        for row in rows
        for user_id in (row.created_by, row.confirmed_by, row.closed_by)
        if user_id is not None
    }
    document_ids = {row.source_document_id for row in rows if row.source_document_id is not None}
    names = (
        dict(db.query(models.User.id, models.User.full_name).filter(models.User.id.in_(user_ids)).all())
        if user_ids
        else {}
    )
    files = (
        dict(
            db.query(models.Document.id, models.Document.file_name)
            .filter(models.Document.id.in_(document_ids))
            .all()
        )
        if document_ids
        else {}
    )
    return [
        schemas.CaseDeadlineResponse(
            id=row.id,
            case_id=row.case_id,
            due_date=row.due_date,
            deadline_type=row.deadline_type,
            description=row.description,
            preparation_lead_days=row.preparation_lead_days,
            preparation_start=deadlines.preparation_start(row.due_date, row.preparation_lead_days),
            status=row.status,
            source_document_id=row.source_document_id,
            source_file_name=files.get(row.source_document_id),
            source_page=row.source_page,
            source_passage=row.source_passage,
            source_suggestion_id=row.source_suggestion_id,
            created_by_name=names.get(row.created_by),
            created_at=row.created_at,
            confirmed_by_name=names.get(row.confirmed_by),
            confirmed_at=row.confirmed_at,
            closed_by_name=names.get(row.closed_by),
            closed_at=row.closed_at,
        )
        for row in rows
    ]


def _ordered(rows: list[models.CaseDeadline]) -> list[models.CaseDeadline]:
    """Open deadlines by due date, then closed ones, latest due date first."""
    open_rows = sorted(
        (row for row in rows if row.status in deadlines.OPEN_STATUSES),
        key=lambda row: (row.due_date, row.id),
    )
    closed_rows = sorted(
        (row for row in rows if row.status not in deadlines.OPEN_STATUSES),
        key=lambda row: (row.due_date, row.id),
        reverse=True,
    )
    return open_rows + closed_rows


def _finish(db: Session, case: models.Case, deadline: models.CaseDeadline) -> schemas.CaseDeadlineResponse:
    deadlines.sync_primary_deadline(db, case)
    refresh_risk_suggestion(case)
    db.commit()
    db.refresh(deadline)
    return _responses(db, [deadline])[0]


@router.get("/cases/{case_id}/deadlines", response_model=list[schemas.CaseDeadlineResponse])
def list_deadlines(
    case_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    _case_or_404(db, case_id)
    require_case_view(db, current_user, case_id)
    return _responses(db, _ordered(deadlines.case_deadlines(db, case_id)))


def _latest_analyses(db: Session, case_id: int) -> list[tuple[models.AIDocumentSuggestion, models.Document]]:
    """The latest analysis of each evidence document that is still in the case.

    Failure markers of the automatic analysis are not analyses. Rejected
    analyses count, so a deadline without a fixed date is not lost.
    """
    rows = (
        evidence_only(
            db.query(models.AIDocumentSuggestion, models.Document)
            .join(models.Document, models.Document.id == models.AIDocumentSuggestion.document_id)
            .filter(
                models.AIDocumentSuggestion.current_case_id == case_id,
                models.Document.case_id == case_id,
                models.AIDocumentSuggestion.status != AUTO_ANALYSIS_FAILED,
            )
        )
        .order_by(models.AIDocumentSuggestion.document_id, models.AIDocumentSuggestion.id.desc())
        .all()
    )
    latest: dict[int, tuple[models.AIDocumentSuggestion, models.Document]] = {}
    for suggestion, document in rows:
        latest.setdefault(document.id, (suggestion, document))
    return list(latest.values())


def _undated_item(
    suggestion: models.AIDocumentSuggestion, document: models.Document, item: dict, handled: dict[str, int]
) -> schemas.UndatedDeadlineItem | None:
    if item.get("deadline_type") not in deadlines.DEADLINE_TYPES or item.get("kind") not in ("relative", "dropped"):
        return None
    return schemas.UndatedDeadlineItem(
        suggestion_id=suggestion.id,
        item_key=item["key"],
        document_id=document.id,
        file_name=document.file_name,
        kind=item["kind"],
        deadline_type=item["deadline_type"],
        description=item.get("description"),
        source_quote=item.get("source_quote"),
        quote_found=bool(item.get("quote_found")),
        source_page=item.get("source_page"),
        trigger_event=item.get("trigger_event"),
        reason=item.get("reason"),
        ai_due_date=item.get("ai_due_date"),
        created_deadline_id=handled.get(item["key"]),
    )


@router.get("/cases/{case_id}/undated-deadlines", response_model=list[schemas.UndatedDeadlineItem])
def list_undated_deadlines(
    case_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Deadlines without a fixed date in the latest analysis of each document
    (follow-up to step 25, part 3): relative deadlines and dropped items."""
    _case_or_404(db, case_id)
    require_case_view(db, current_user, case_id)
    result: list[schemas.UndatedDeadlineItem] = []
    for suggestion, document in _latest_analyses(db, case_id):
        handled = suggestion.undated_handled
        for item in suggestion.undated_deadlines:
            entry = _undated_item(suggestion, document, item, handled)
            if entry is not None:
                result.append(entry)
    return result


def _undated_source(db: Session, case_id: int, payload: schemas.CaseDeadlineCreate):
    """The analysis and item "Als Frist anlegen" refers to, checked."""
    if (payload.source_suggestion_id is None) != (payload.source_item is None):
        raise HTTPException(status_code=422, detail="Analyse und Eintrag müssen zusammen angegeben werden.")
    if payload.source_suggestion_id is None:
        return None, None
    suggestion = db.get(models.AIDocumentSuggestion, payload.source_suggestion_id)
    if suggestion is None or suggestion.current_case_id != case_id:
        raise HTTPException(status_code=422, detail="Die Dokumentanalyse gehört nicht zu diesem Fall.")
    item = next((entry for entry in suggestion.undated_deadlines if entry["key"] == payload.source_item), None)
    if item is None:
        raise HTTPException(status_code=422, detail="Dieser Eintrag ist in der Dokumentanalyse nicht vorhanden.")
    if payload.source_item in suggestion.undated_handled:
        raise HTTPException(status_code=409, detail=UNDATED_ALREADY_CREATED)
    return suggestion, item


UNDATED_ALREADY_CREATED = "Diese Frist wurde bereits angelegt."


@router.post(
    "/cases/{case_id}/deadlines",
    response_model=schemas.CaseDeadlineResponse,
    status_code=status.HTTP_201_CREATED,
)
def create_deadline(
    case_id: int,
    payload: schemas.CaseDeadlineCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_manager),
):
    case = _case_or_404(db, case_id)
    require_case_edit(db, current_user, case_id)
    suggestion, item = _undated_source(db, case_id, payload)
    source = {}
    if suggestion is not None:
        # From the stored item; a quote not found in the document is not
        # stored as the passage.
        found = bool(item.get("quote_found"))
        source = {
            "source_document_id": suggestion.document_id,
            "source_page": item.get("source_page") if found else None,
            "source_passage": (item.get("source_quote") or None) if found else None,
            "source_suggestion_id": suggestion.id,
        }
    deadline = deadlines.add_confirmed_deadline(
        db,
        case,
        current_user,
        payload.due_date,
        deadline_type=payload.deadline_type,
        description=payload.description,
        preparation_lead_days=payload.preparation_lead_days,
        **source,
    )
    if suggestion is not None:
        db.flush()
        # A new dict, so the JSON column is written.
        suggestion.raw_response = {
            **(suggestion.raw_response or {}),
            "undated_handled": {**suggestion.undated_handled, payload.source_item: deadline.id},
        }
    return _finish(db, case, deadline)


@router.patch("/deadlines/{deadline_id}", response_model=schemas.CaseDeadlineResponse)
def update_deadline(
    deadline_id: int,
    payload: schemas.CaseDeadlineUpdate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_manager),
):
    deadline = _deadline_or_404(db, deadline_id)
    case = _case_or_404(db, deadline.case_id)
    require_case_edit(db, current_user, case.id)
    if deadline.status not in deadlines.OPEN_STATUSES:
        raise HTTPException(status_code=409, detail=deadlines.ALREADY_HANDLED)

    values = payload.model_dump(exclude_unset=True)
    for field in ("due_date", "deadline_type"):
        if field in values and values[field] is None:
            raise HTTPException(status_code=422, detail="Datum und Art der Frist sind Pflichtangaben.")
    before = deadlines.describe(deadline)
    new_type = values.get("deadline_type")
    if new_type is not None and new_type != deadline.deadline_type and values.get("preparation_lead_days") is None:
        # A new type brings its own default lead unless one is given.
        values["preparation_lead_days"] = deadlines.default_lead_days(new_type)
    if "preparation_lead_days" in values and values["preparation_lead_days"] is None:
        values["preparation_lead_days"] = deadlines.default_lead_days(values.get("deadline_type") or deadline.deadline_type)
    if "description" in values:
        values["description"] = deadlines.clean_description(values["description"])

    changed = False
    for field, value in values.items():
        if getattr(deadline, field) != value:
            setattr(deadline, field, value)
            changed = True
    if changed:
        deadlines.add_history(db, case, current_user, "Frist bearbeitet", f"{before} → {deadlines.describe(deadline)}")
    return _finish(db, case, deadline)


def _act(deadline_id: int, action: str, db: Session, user: models.User) -> schemas.CaseDeadlineResponse:
    deadline = _deadline_or_404(db, deadline_id)
    case = _case_or_404(db, deadline.case_id)
    require_case_edit(db, user, case.id)
    deadlines.apply_action(db, case, deadline, action, user)
    return _finish(db, case, deadline)


@router.post("/deadlines/{deadline_id}/confirm", response_model=schemas.CaseDeadlineResponse)
def confirm_deadline(
    deadline_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_manager),
):
    return _act(deadline_id, "confirm", db, current_user)


@router.post("/deadlines/{deadline_id}/reject", response_model=schemas.CaseDeadlineResponse)
def reject_deadline(
    deadline_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_manager),
):
    return _act(deadline_id, "reject", db, current_user)


@router.post("/deadlines/{deadline_id}/done", response_model=schemas.CaseDeadlineResponse)
def complete_deadline(
    deadline_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(require_manager),
):
    return _act(deadline_id, "done", db, current_user)
