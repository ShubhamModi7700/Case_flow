"""Schriftsatz prüfen: start a draft review, read the latest one.

POST starts a paid AI review and stores it: editors only. GET returns the
latest stored review or null and never calls the AI.
"""

import logging
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app import models, schemas
from app.auth import get_current_user
from app.database import get_db
from app.prompts.draft_review import DRAFT_REVIEW_PROMPT_VERSION
from app.services.ai_audit import (
    create_ai_query_log,
    mark_ai_query_completed,
    mark_ai_query_failed,
    record_ai_query_sources,
)
from app.services.case_access import require_case_edit, require_case_view
from app.services.case_qa import build_sources, public_sources
from app.services.chunk_references import mark_assistant_sources
from app.services.document_roles import DRAFT
from app.services.draft_review import (
    case_documents_fingerprint,
    draft_sources,
    evidence_documents,
    retrieve_draft_evidence,
    review_draft,
    review_response,
    shown_passages,
)
from app.services.draft_text import DraftEmptyError, DraftTooLongError, build_draft_text
from app.services.evidence_coverage import mark_incomplete_sources
from app.services.openai_client import analysis_model
from app.services.processing_log import log_failure

router = APIRouter(tags=["Draft Review"], dependencies=[Depends(get_current_user)])

logger = logging.getLogger(__name__)

DRAFT_EXTENSIONS = {".docx", ".pdf"}
READY_STATUSES = {"Ready", "Partial"}
REVIEW_FAILED = "Die Schriftsatzprüfung konnte nicht erstellt werden. Bitte später erneut versuchen."


def _case_or_404(db: Session, case_id: int) -> models.Case:
    case = db.query(models.Case).filter(models.Case.id == case_id).first()
    if case is None:
        raise HTTPException(status_code=404, detail="Fall nicht gefunden")
    return case


def _with_marked_sources(db: Session, response: schemas.DraftReviewResponse) -> schemas.DraftReviewResponse:
    # A stored review can cite chunks of a document re-processed since (audit 3.9).
    response.sources = mark_assistant_sources(db, response.sources)
    return response


@router.get(
    "/cases/{case_id}/draft-reviews/latest",
    response_model=schemas.DraftReviewResponse | None,
)
def get_latest_draft_review(
    case_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Latest stored review or null. Never starts an AI review, never writes."""
    require_case_view(db, current_user, case_id)
    _case_or_404(db, case_id)
    review = (
        db.query(models.DraftReview)
        .filter(models.DraftReview.case_id == case_id)
        .order_by(models.DraftReview.created_at.desc(), models.DraftReview.id.desc())
        .first()
    )
    if review is None:
        return None
    return _with_marked_sources(db, review_response(db, review))


@router.post(
    "/cases/{case_id}/draft-reviews",
    response_model=schemas.DraftReviewResponse,
)
def create_draft_review(
    case_id: int,
    payload: schemas.DraftReviewRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    require_case_edit(db, current_user, case_id)
    _case_or_404(db, case_id)

    document = db.query(models.Document).filter(models.Document.id == payload.document_id).first()
    if document is None or document.case_id != case_id:
        raise HTTPException(status_code=404, detail="Dokument nicht gefunden")
    suffix = Path(document.file_name or "").suffix.lower()
    if suffix not in DRAFT_EXTENSIONS:
        raise HTTPException(status_code=422, detail="Als Entwurf können nur DOCX- und PDF-Dokumente geprüft werden.")

    draft_chunks = []
    if document.processing_status in READY_STATUSES and document.embedding_status == "Ready":
        draft_chunks = (
            db.query(models.DocumentChunk)
            .filter(models.DocumentChunk.document_id == document.id)
            .order_by(models.DocumentChunk.chunk_index.asc())
            .all()
        )
    if not draft_chunks:
        raise HTTPException(status_code=409, detail="Der Entwurf ist noch nicht verarbeitet.")

    try:
        draft = build_draft_text(draft_chunks, is_pdf=suffix == ".pdf")
    except (DraftTooLongError, DraftEmptyError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    # Chosen as a draft: from now on no other AI function treats it as
    # evidence (document_roles.py). Committed together with the audit row.
    document.document_role = DRAFT
    db.add(document)
    try:
        query = create_ai_query_log(
            db=db,
            user_id=current_user.id,
            case_id=case_id,
            task_type="draft_review",
            question=f"Schriftsatzprüfung: {document.file_name}\nStrategie: {payload.strategy}",
            model_name=analysis_model(),
            prompt_version=DRAFT_REVIEW_PROMPT_VERSION,
        )
    except Exception as exc:
        db.rollback()
        log_failure(logger, exc, "Draft review audit log failed for case %s", case_id)
        raise HTTPException(
            status_code=500,
            detail="Die KI-Anfrage konnte nicht revisionssicher protokolliert werden.",
        ) from exc
    query_id = query.id

    try:
        evidence = retrieve_draft_evidence(
            db=db,
            user=current_user,
            case_id=case_id,
            draft_document_id=document.id,
            draft_chunks=draft_chunks,
            strategy=payload.strategy,
        )
        documents = evidence_documents(db, case_id)
        sources = mark_incomplete_sources(build_sources(evidence), documents)
        drafts = draft_sources(document, draft_chunks)
        record_ai_query_sources(db=db, query=query, chunks=evidence, sources=sources + drafts)

        outcome = review_draft(
            passages=draft.passages,
            sources=sources,
            strategy=payload.strategy,
            additional_instructions=payload.additional_instructions,
        )
        # The whole draft was reviewed: its chunks count as used; case
        # sources only when a point cites them.
        used = outcome.used_source_ids() | {source["source_id"] for source in drafts}
        mark_ai_query_completed(db=db, query_id=query_id, result=outcome.raw, used_source_ids=used)

        review = models.DraftReview(
            case_id=case_id,
            document_id=document.id,
            document_filename=document.file_name,
            ai_query_id=query_id,
            created_by=current_user.id,
            prompt_version=DRAFT_REVIEW_PROMPT_VERSION,
            strategy_json={
                "strategy": payload.strategy,
                "additional_instructions": payload.additional_instructions,
            },
            draft_processed_at=document.processed_at,
            draft_incomplete=document.processing_status == "Partial",
            case_documents_fingerprint=case_documents_fingerprint(documents),
            result_json={
                "points": [point.model_dump(mode="json") for point in outcome.points],
                "passages": [p.model_dump(mode="json") for p in shown_passages(draft.passages, outcome.points)],
                "unsupported_points": outcome.unsupported_points,
                "draft_text_uncertain": draft.overlap_uncertain,
            },
            sources_json=[source.model_dump(mode="json") for source in public_sources(sources)],
        )
        db.add(review)
        db.commit()
        db.refresh(review)
        return _with_marked_sources(db, review_response(db, review))
    except Exception as exc:
        db.rollback()
        log_failure(logger, exc, "Draft review failed for case %s", case_id)
        try:
            mark_ai_query_failed(db=db, query_id=query_id, error=exc)
        except Exception:
            db.rollback()
        raise HTTPException(status_code=502, detail=REVIEW_FAILED) from exc
