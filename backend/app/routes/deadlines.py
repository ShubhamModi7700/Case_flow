"""Deadlines of a case (step 25): list for everyone who may view the case;
add, edit, confirm, reject and done for Managers with edit rights."""

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app import models, schemas
from app.auth import get_current_user, require_manager
from app.database import get_db
from app.services import case_deadlines as deadlines
from app.services.case_access import require_case_edit, require_case_view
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
    deadline = deadlines.add_confirmed_deadline(
        db,
        case,
        current_user,
        payload.due_date,
        deadline_type=payload.deadline_type,
        description=payload.description,
        preparation_lead_days=payload.preparation_lead_days,
    )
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
