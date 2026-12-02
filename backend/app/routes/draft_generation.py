"""Entwurf erstellen: generate a draft DOCX, read the latest generation.

POST starts a paid AI run: editors only. Order: rights, case, audit row,
evidence search, AI call, validation, DOCX, upload; then one commit with the
document (role "draft"), the generation row and the completed audit row;
then the document is queued for processing. A failure before that commit
removes the uploaded object (best effort), marks the audit row Failed,
stores nothing and returns a fixed text. GET returns the latest stored
generation or null and never calls the AI.
"""

import logging
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app import models, schemas
from app.auth import get_current_user
from app.database import get_db
from app.models import utc_now
from app.prompts.draft_generation import DRAFT_GENERATION_PROMPT_VERSION, build_case_facts
from app.routes.documents import _safe_storage_filename
from app.services.ai_audit import (
    create_ai_query_log,
    mark_ai_query_completed,
    mark_ai_query_failed,
    record_ai_query_sources,
)
from app.services.case_access import require_case_edit, require_case_view
from app.services.case_qa import build_sources, public_sources
from app.services.chunk_references import mark_assistant_sources
from app.services.document_jobs import enqueue
from app.services.document_roles import DRAFT
from app.services.draft_docx import DOCX_CONTENT_TYPE, DRAFT_LABEL, build_draft_docx, draft_file_name
from app.services.draft_generation import (
    generate_draft,
    generation_response,
    retrieve_generation_evidence,
)
from app.services.draft_review import case_documents_fingerprint, evidence_documents
from app.services.evidence_coverage import mark_incomplete_sources
from app.services.openai_client import analysis_model
from app.services.processing_log import log_failure
from app.storage import delete_object, upload_object

router = APIRouter(tags=["Draft Generation"], dependencies=[Depends(get_current_user)])

logger = logging.getLogger(__name__)

GENERATION_FAILED = "Der Entwurf konnte nicht erstellt werden. Bitte später erneut versuchen."
AUDIT_FAILED = "Die KI-Anfrage konnte nicht revisionssicher protokolliert werden."


def _case_or_404(db: Session, case_id: int) -> models.Case:
    case = db.query(models.Case).filter(models.Case.id == case_id).first()
    if case is None:
        raise HTTPException(status_code=404, detail="Fall nicht gefunden")
    return case


def _with_marked_sources(db: Session, response: schemas.DraftGenerationResponse) -> schemas.DraftGenerationResponse:
    # A stored draft can cite chunks of a document re-processed since (audit 3.9).
    response.sources = mark_assistant_sources(db, response.sources)
    return response


def _audit_question(payload: schemas.DraftGenerationRequest) -> str:
    lines = [
        f"Entwurf erstellen: {payload.document_type} an {payload.recipient}",
        f"Strategie: {payload.strategy}",
        f"Ton: {payload.tone}",
    ]
    if payload.additional_instructions:
        lines.append(f"Zusätzliche Vorgabe: {payload.additional_instructions}")
    return "\n".join(lines)


def _remove_upload(path: str, case_id: int) -> None:
    try:
        delete_object(path)
    except Exception as exc:
        log_failure(logger, exc, "Draft generation: removing the uploaded draft failed for case %s", case_id)


@router.get(
    "/cases/{case_id}/draft-generations/latest",
    response_model=schemas.DraftGenerationResponse | None,
)
def get_latest_draft_generation(
    case_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Latest stored generation or null. Never starts an AI run, never writes."""
    require_case_view(db, current_user, case_id)
    _case_or_404(db, case_id)
    generation = (
        db.query(models.DraftGeneration)
        .filter(models.DraftGeneration.case_id == case_id)
        .order_by(models.DraftGeneration.created_at.desc(), models.DraftGeneration.id.desc())
        .first()
    )
    if generation is None:
        return None
    return _with_marked_sources(db, generation_response(db, generation))


@router.post(
    "/cases/{case_id}/draft-generations",
    response_model=schemas.DraftGenerationResponse,
)
def create_draft_generation(
    case_id: int,
    payload: schemas.DraftGenerationRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    require_case_edit(db, current_user, case_id)
    case = _case_or_404(db, case_id)

    try:
        query = create_ai_query_log(
            db=db,
            user_id=current_user.id,
            case_id=case_id,
            task_type="draft_generation",
            question=_audit_question(payload),
            model_name=analysis_model(),
            prompt_version=DRAFT_GENERATION_PROMPT_VERSION,
        )
    except Exception as exc:
        db.rollback()
        log_failure(logger, exc, "Draft generation audit log failed for case %s", case_id)
        raise HTTPException(status_code=500, detail=AUDIT_FAILED) from exc
    query_id = query.id

    uploaded_path: str | None = None
    try:
        evidence = retrieve_generation_evidence(db=db, user=current_user, case_id=case_id, request=payload)
        documents = evidence_documents(db, case_id)
        sources = mark_incomplete_sources(build_sources(evidence), documents)
        record_ai_query_sources(db=db, query=query, chunks=evidence, sources=sources)

        outcome = generate_draft(
            request=payload,
            case_facts=build_case_facts(
                title=case.title,
                company=case.company,
                category=case.category,
                external_contact=case.external_contact,
            ),
            sources=sources,
        )

        created_at = utc_now()
        content = build_draft_docx(
            title=outcome.title,
            sections=outcome.sections,
            open_issues=outcome.open_issues,
            sources=sources,
            created_at=created_at,
        )
        file_name = draft_file_name(payload.document_type, created_at)
        path = f"documents/generated/{uuid4().hex}_{_safe_storage_filename(file_name)}"
        upload_object(path, content, DOCX_CONTENT_TYPE)
        uploaded_path = path

        # One commit: the document (a draft from creation, so its chunks are
        # never evidence), the generation and the completed audit row.
        document = models.Document(
            case_id=case_id,
            file_name=file_name,
            storage_path=path,
            content_type=DOCX_CONTENT_TYPE,
            file_size=len(content),
            description=f"{DRAFT_LABEL} · {payload.document_type} an {payload.recipient}",
            uploaded_by=current_user.full_name,
            uploaded_at=created_at,
            document_role=DRAFT,
        )
        db.add(document)
        db.flush()
        generation = models.DraftGeneration(
            case_id=case_id,
            document_id=document.id,
            document_filename=file_name,
            ai_query_id=query_id,
            created_by=current_user.id,
            created_at=created_at,
            prompt_version=DRAFT_GENERATION_PROMPT_VERSION,
            settings_json=schemas.DraftGenerationSettings(
                document_type=payload.document_type,
                recipient=payload.recipient,
                strategy=payload.strategy,
                tone=payload.tone,
                additional_instructions=payload.additional_instructions,
            ).model_dump(mode="json"),
            case_documents_fingerprint=case_documents_fingerprint(documents),
            result_json={
                "title": outcome.title,
                "sections": [section.model_dump(mode="json") for section in outcome.sections],
                "open_issues": outcome.open_issues,
                "needs_source_count": outcome.needs_source_count,
                "removed_source_ids_count": outcome.removed_source_ids_count,
            },
            sources_json=[source.model_dump(mode="json") for source in public_sources(sources)],
        )
        db.add(generation)
        mark_ai_query_completed(
            db=db,
            query_id=query_id,
            result=outcome.raw,
            used_source_ids=outcome.used_source_ids(),
            commit=False,
        )
        db.commit()
    except Exception as exc:
        db.rollback()
        log_failure(logger, exc, "Draft generation failed for case %s", case_id)
        if uploaded_path is not None:
            _remove_upload(uploaded_path, case_id)
        try:
            mark_ai_query_failed(db=db, query_id=query_id, error=exc)
        except Exception:
            db.rollback()
        raise HTTPException(status_code=502, detail=GENERATION_FAILED) from exc

    # Queued only after the commit (as in complete_direct_upload). If this
    # fails, the stored draft stays "Uploaded" and can be restarted from
    # Dokumente; the object is not removed, the document needs it.
    try:
        enqueue(db, document.id)
        db.commit()
    except Exception as exc:
        db.rollback()
        log_failure(logger, exc, "Draft generation: queueing document %s failed", document.id)

    db.refresh(generation)
    return _with_marked_sources(db, generation_response(db, generation))
