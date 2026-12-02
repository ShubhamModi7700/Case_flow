from __future__ import annotations

from sqlalchemy.orm import Session

from app import models, schemas
from app.services.ai_audit import create_ai_query_log, mark_ai_query_completed, mark_ai_query_failed, record_ai_query_sources
from app.services.case_intelligence_persistence import (
    build_input_fingerprint,
    latest_snapshot,
    persist_snapshot,
    response_from_snapshot,
)
from app.services.case_qa import CASE_ASSISTANT_PROMPT_VERSION, build_sources, public_sources
from app.services.document_roles import evidence_only
from app.services.evidence_coverage import mark_incomplete_sources
from app.services.intelligence_batches import load_case_chunks, analyze_batches
from app.services.case_access import require_case_view
from app.services.case_work_status import build_case_work_status
from app.services.openai_client import analysis_model

INTELLIGENCE_REQUEST = (
    "Erstelle eine konsolidierte Fall-Intelligence-Übersicht mit Schlüsseltatsachen, "
    "Chronologie, Beteiligten und Rollen, dokumentierten Verpflichtungen, Beweiszuordnung, Widersprüchen, "
    "Informationslücken und offenen Tatsachen-/Prüffragen."
)


def _case_inputs(db: Session, *, case_id: int) -> tuple[list[models.Task], list[models.Document]]:
    tasks = (
        db.query(models.Task)
        .filter(models.Task.case_id == case_id)
        .order_by(models.Task.due_date.asc(), models.Task.created_at.desc())
        .all()
    )
    # Evidence documents only: a draft under review is not part of the
    # analysis, its scope text or its fingerprint (document_roles.py).
    documents = (
        evidence_only(db.query(models.Document).filter(models.Document.case_id == case_id))
        .order_by(models.Document.id.asc())
        .all()
    )
    return tasks, documents


def latest_case_intelligence(
    *,
    db: Session,
    user: models.User,
    case: models.Case,
) -> schemas.AssistantCaseIntelligenceResponse | None:
    """The latest stored snapshot with its freshness, or None.

    Read-only: never starts an AI analysis, never writes (Sachverhalt tab).
    """
    require_case_view(db, user, case.id)
    snapshot = latest_snapshot(db, case_id=case.id)
    if snapshot is None:
        return None
    tasks, documents = _case_inputs(db, case_id=case.id)
    return response_from_snapshot(
        snapshot,
        current_fingerprint=build_input_fingerprint(case=case, tasks=tasks, documents=documents),
        current_work_status=build_case_work_status(case=case, tasks=tasks),
    )


def build_case_intelligence(
    *,
    db: Session,
    user: models.User,
    case: models.Case,
    force_refresh: bool = False,
) -> schemas.AssistantCaseIntelligenceResponse:
    require_case_view(db, user, case.id)
    tasks, documents = _case_inputs(db, case_id=case.id)
    work_status = build_case_work_status(case=case, tasks=tasks)
    fingerprint = build_input_fingerprint(case=case, tasks=tasks, documents=documents)

    snapshot = latest_snapshot(db, case_id=case.id)
    if snapshot is not None and not force_refresh:
        return response_from_snapshot(
            snapshot,
            current_fingerprint=fingerprint,
            current_work_status=work_status,
        )

    query = create_ai_query_log(
        db=db,
        user_id=user.id,
        case_id=case.id,
        task_type="intelligence",
        question=INTELLIGENCE_REQUEST,
        model_name=analysis_model(),
        prompt_version=CASE_ASSISTANT_PROMPT_VERSION,
    )
    try:
        chunks = load_case_chunks(db, user, case.id)
        sources = mark_incomplete_sources(build_sources(chunks), documents)
        record_ai_query_sources(db=db, query=query, chunks=chunks, sources=sources)
        result = analyze_batches(INTELLIGENCE_REQUEST, sources, documents)
        mark_ai_query_completed(db=db, query_id=query.id, result=result)

        intelligence = result.intelligence or schemas.AssistantCaseIntelligence(
            information_gaps=["Aus den freigegebenen Dokumenten konnte keine strukturierte Fall-Intelligence erzeugt werden."]
        )
        public = public_sources(sources)
        stored = persist_snapshot(
            db,
            case_id=case.id,
            generated_by=user.id,
            ai_query_id=query.id,
            input_fingerprint=fingerprint,
            intelligence=intelligence,
            work_status=work_status,
            sources=public,
        )
        return schemas.AssistantCaseIntelligenceResponse(
            intelligence=intelligence,
            work_status=work_status,
            sources=public,
            freshness=schemas.AssistantCaseIntelligenceFreshness(
                snapshot_id=stored.id,
                status="current",
                generated_at=stored.generated_at,
                generated_by=stored.generated_by,
                can_refresh=True,
            ),
        )
    except Exception as exc:
        db.rollback()
        try:
            mark_ai_query_failed(db=db, query_id=query.id, error=exc)
        except Exception:
            db.rollback()
        raise
