from datetime import timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import or_
from sqlalchemy.orm import Session

from app import models, schemas
from app.auth import get_current_user
from app.database import get_db
from app.services.case_access import require_case_edit, require_case_view
from app.services.document_roles import evidence_only
from app.services.evidence_coverage import mark_incomplete_sources, select_prompt_chunks, summarize_coverage
from app.services.ai_audit import (
    create_ai_query_log,
    mark_ai_query_completed,
    mark_ai_query_failed,
    record_ai_query_sources,
)
from app.services.openai_client import analysis_model
from app.services.case_work_status import build_case_work_status
from app.services.case_intelligence import build_case_intelligence, latest_case_intelligence
from app.services.chunk_references import mark_assistant_sources, mark_chat_responses
from app.services.case_qa import (
    CASE_ASSISTANT_PROMPT_VERSION,
    answer_case_question,
    build_sources,
    public_sources,
    retrieve_case_evidence,
    build_task_request_text,
)


router = APIRouter(tags=["Case Assistant"], dependencies=[Depends(get_current_user)])


@router.get(
    "/cases/{case_id}/assistant/work-status",
    response_model=schemas.AssistantCaseWorkStatus,
)
def get_case_work_status(
    case_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):

    require_case_view(db, current_user, case_id)

    case = db.query(models.Case).filter(models.Case.id == case_id).first()
    if case is None:
        raise HTTPException(status_code=404, detail="Fall nicht gefunden")

    tasks = (
        db.query(models.Task)
        .filter(models.Task.case_id == case_id)
        .order_by(models.Task.due_date.asc(), models.Task.created_at.desc())
        .all()
    )
    return build_case_work_status(case=case, tasks=tasks)


@router.get(
    "/cases/{case_id}/assistant/intelligence/latest",
    response_model=schemas.AssistantCaseIntelligenceResponse | None,
)
def get_latest_case_intelligence(
    case_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Latest stored snapshot or null. Never starts an AI analysis."""
    require_case_view(db, current_user, case_id)
    case = db.query(models.Case).filter(models.Case.id == case_id).first()
    if case is None:
        raise HTTPException(status_code=404, detail="Fall nicht gefunden")
    response = latest_case_intelligence(db=db, user=current_user, case=case)
    if response is None:
        return None
    # A stored snapshot can cite chunks of a document re-processed since (audit 3.9).
    response.sources = mark_assistant_sources(db, response.sources)
    return response


@router.post(
    "/cases/{case_id}/assistant/intelligence",
    response_model=schemas.AssistantCaseIntelligenceResponse,
)
def get_case_intelligence(
    case_id: int,
    refresh: bool = Query(False, description="Generate and persist a fresh Case-Intelligence snapshot"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    # Starts a (paid) AI analysis and stores a snapshot: editors only, like
    # the button in the Sachverhalt and Risiken tabs.
    require_case_edit(db, current_user, case_id)
    case = db.query(models.Case).filter(models.Case.id == case_id).first()
    if case is None:
        raise HTTPException(status_code=404, detail="Fall nicht gefunden")
    try:
        response = build_case_intelligence(db=db, user=current_user, case=case, force_refresh=refresh)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"Die Fall-Intelligence konnte nicht erstellt werden: {exc}") from exc
    # A stored snapshot can cite chunks of a document re-processed since (audit 3.9).
    response.sources = mark_assistant_sources(db, response.sources)
    return response


@router.post(
    "/cases/{case_id}/assistant/query",
    response_model=schemas.CaseAssistantResponse,
)
def query_case_assistant(
    case_id: int,
    payload: schemas.CaseAssistantQueryRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    require_case_view(db, current_user, case_id)

    case_exists = db.query(models.Case.id).filter(models.Case.id == case_id).first()
    if case_exists is None:
        raise HTTPException(status_code=404, detail="Fall nicht gefunden")

    if payload.task_type in {"brief_evidence", "brief_outline", "brief_draft", "brief_review"} and payload.brief_context is None:
        raise HTTPException(
            status_code=422,
            detail="Für die Schriftsatzvorbereitung werden Mandant/Partei und Ziel benötigt.",
        )

    audit_request_text = build_task_request_text(
        question=payload.question,
        task_type=payload.task_type,
        brief_context=payload.brief_context,
    )


    try:
        audit_query = create_ai_query_log(
            db=db,
            user_id=current_user.id,
            case_id=case_id,
            task_type=payload.task_type,
            question=audit_request_text,
            model_name=analysis_model(),
            prompt_version=CASE_ASSISTANT_PROMPT_VERSION,
        )
        audit_query_id = audit_query.id
    except Exception as exc:
        db.rollback()
        raise HTTPException(
            status_code=500,
            detail="Die KI-Anfrage konnte nicht revisionssicher protokolliert werden.",
        ) from exc

    try:
        chunks = retrieve_case_evidence(
            db=db,
            user=current_user,
            case_id=case_id,
            question=audit_request_text,
            task_type=payload.task_type,
        )
        chunks = select_prompt_chunks(chunks, payload.task_type)
        # Evidence documents only: a draft is not "omitted evidence" (document_roles.py).
        documents = evidence_only(db.query(models.Document).filter(models.Document.case_id == case_id)).order_by(models.Document.id).all()
        coverage = summarize_coverage(documents, chunks)
        sources = mark_incomplete_sources(build_sources(chunks), documents)

        record_ai_query_sources(
            db=db,
            query=audit_query,
            chunks=chunks,
            sources=sources,
        )

        result = answer_case_question(
            question=payload.question,
            sources=sources,
            task_type=payload.task_type,
            brief_context=payload.brief_context,
        )
        mark_ai_query_completed(db=db, query_id=audit_query_id, result=result)
        # Count of AI statements without a valid source, next to the coverage (audit 4.6).
        coverage["unsupported_statements"] = len(result.unsupported_statements)
    except HTTPException as exc:
        db.rollback()
        try:
            mark_ai_query_failed(db=db, query_id=audit_query_id, error=exc.detail)
        except Exception:
            db.rollback()
        raise
    except Exception as exc:
        db.rollback()
        try:
            mark_ai_query_failed(db=db, query_id=audit_query_id, error=exc)
        except Exception:
            db.rollback()
        raise HTTPException(
            status_code=502,
            detail=f"Die KI-Anfrage konnte nicht verarbeitet werden: {exc}",
        ) from exc

    return schemas.CaseAssistantResponse(
        **result.model_dump(),
        task_type=payload.task_type,
        sources=public_sources(sources),
        coverage=coverage,
    )


class ChatTurnRequest(BaseModel):
    message: str = Field(min_length=2, max_length=5000)
    # None starts a new conversation with this message.
    conversation_id: int | None = None


CHAT_TITLE_MAX_LENGTH = 80


def conversation_title(message: str) -> str:
    """Title of a new conversation: its first question on one line, at most
    80 characters, cut at a word boundary and ended with "…" when longer."""
    text = " ".join(message.split())
    if len(text) <= CHAT_TITLE_MAX_LENGTH:
        return text
    cut = text[:CHAT_TITLE_MAX_LENGTH]
    space = cut.rfind(" ")
    if space >= CHAT_TITLE_MAX_LENGTH // 2:
        cut = cut[:space]
    return cut.rstrip(" ,.;:-") + "…"


def _utc(value):
    # Stored as UTC; a value without zone (SQLite) is UTC too, so the client
    # always gets an offset and can show Berlin time.
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _like_pattern(term: str) -> str:
    escaped = term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _own_conversation(db: Session, user: models.User, case_id: int, conversation_id: int) -> models.AssistantChatConversation:
    """The user's own conversation in this case. Anything else is 404, so the
    answer never tells whether another user's conversation exists."""
    conversation = (db.query(models.AssistantChatConversation)
                    .filter_by(id=conversation_id, case_id=case_id, user_id=user.id).first())
    if conversation is None:
        raise HTTPException(status_code=404, detail="Gespräch nicht gefunden")
    return conversation


@router.get("/cases/{case_id}/assistant/conversations", response_model=list[schemas.ChatConversationPublic])
def list_chat_conversations(
    case_id: int,
    q: str | None = Query(None, max_length=500, description="Every word must appear in the title or in a message"),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    require_case_view(db, current_user, case_id)
    Conversation = models.AssistantChatConversation
    Message = models.AssistantChatMessage
    query = db.query(Conversation).filter_by(case_id=case_id, user_id=current_user.id)
    for term in (q or "").split():
        pattern = _like_pattern(term)
        in_messages = (db.query(Message.conversation_id)
                       .filter(Message.case_id == case_id, Message.user_id == current_user.id,
                               Message.content.ilike(pattern, escape="\\")))
        query = query.filter(or_(Conversation.title.ilike(pattern, escape="\\"),
                                 Conversation.id.in_(in_messages)))
    rows = query.order_by(Conversation.updated_at.desc(), Conversation.id.desc()).all()
    return [schemas.ChatConversationPublic(id=r.id, title=r.title,
                                           created_at=_utc(r.created_at), updated_at=_utc(r.updated_at))
            for r in rows]


@router.get("/cases/{case_id}/assistant/conversations/{conversation_id}/messages",
            response_model=list[schemas.ChatMessagePublic])
def get_chat_conversation_messages(
    case_id: int,
    conversation_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    require_case_view(db, current_user, case_id)
    conversation = _own_conversation(db, current_user, case_id, conversation_id)
    rows = (db.query(models.AssistantChatMessage)
            .filter_by(case_id=case_id, user_id=current_user.id, conversation_id=conversation.id)
            .order_by(models.AssistantChatMessage.id.desc()).limit(200).all())
    rows.reverse()  # the newest 200, oldest first
    # Stored answers can cite chunks of a document re-processed since (audit 3.9).
    responses = mark_chat_responses(db, [r.response_json for r in rows])
    return [schemas.ChatMessagePublic(
                id=r.id, role=r.role, content=r.content, response=response, created_at=_utc(r.created_at))
            for r, response in zip(rows, responses)]


@router.delete("/cases/{case_id}/assistant/conversations/{conversation_id}", status_code=204)
def delete_chat_conversation(
    case_id: int,
    conversation_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    require_case_view(db, current_user, case_id)
    conversation = _own_conversation(db, current_user, case_id, conversation_id)
    # Explicit, not only by the foreign key cascade: SQLite does not enforce it.
    (db.query(models.AssistantChatMessage)
     .filter_by(conversation_id=conversation.id).delete(synchronize_session=False))
    db.delete(conversation)
    db.commit()


def build_chat_context(message: str, previous: list) -> str:
    """Bounded conversational context; older answers are not case evidence."""
    import re

    current = message.strip()
    if not previous:
        return current

    followup = bool(re.match(
        r"^(und |aber |dazu |davon |warum |wieso |wie (sieht|ist|wäre)|"
        r"was (ist|wäre|bedeutet)|kannst du (das|dies)|"
        r"erkläre (das|dies)|bitte (das|dies)|"
        r"what about|why |how about|and |but |this |that )",
        current, flags=re.IGNORECASE,
    ))
    if not followup:
        return current

    selected = []
    seen = set()
    budget = 1800
    for row in previous:  # newest first
        if row.role not in {"user", "assistant"}:
            continue
        normalized = " ".join(row.content.lower().split())
        if normalized in seen:
            continue
        seen.add(normalized)
        excerpt = row.content.strip()[:700 if row.role == "assistant" else 450]
        if not excerpt:
            continue
        if len(excerpt) > budget:
            excerpt = excerpt[:budget]
        selected.append(f"{row.role}: {excerpt}")
        budget -= len(excerpt)
        if budget <= 0 or len(selected) >= 3:
            break
    if not selected:
        return current
    context = "\n".join(reversed(selected))
    return (
        "Bisheriger Dialog (nur zum Verständnis von Verweisen, keine "
        "Tatsachenbelege):\n" + context + "\n\nAktuelle Frage: " + current
    )


@router.post("/cases/{case_id}/assistant/chat", response_model=schemas.ChatTurnResponse)
def chat_case_assistant(case_id: int, payload: ChatTurnRequest, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    require_case_view(db, current_user, case_id)

    # Checked before the AI call: a foreign or unknown id costs no AI query.
    conversation_id = None
    previous = []
    if payload.conversation_id is not None:
        conversation_id = _own_conversation(db, current_user, case_id, payload.conversation_id).id
        # Follow-up context and search text come from this conversation only.
        previous = (db.query(models.AssistantChatMessage)
                    .filter_by(case_id=case_id, user_id=current_user.id, conversation_id=conversation_id)
                    .order_by(models.AssistantChatMessage.id.desc()).limit(16).all())
    contextual_question = build_chat_context(payload.message, previous)

    result = query_case_assistant(case_id, schemas.CaseAssistantQueryRequest(question=contextual_question, task_type="question"), db, current_user)
    # Created only after a successful answer, so a failed call leaves no empty conversation.
    if conversation_id is None:
        conversation = models.AssistantChatConversation(
            case_id=case_id, user_id=current_user.id, title=conversation_title(payload.message))
        db.add(conversation)
        db.flush()
    else:
        conversation = _own_conversation(db, current_user, case_id, conversation_id)
    conversation.updated_at = models.utc_now()
    db.add(models.AssistantChatMessage(case_id=case_id, user_id=current_user.id, conversation_id=conversation.id, role="user", content=payload.message))
    db.add(models.AssistantChatMessage(case_id=case_id, user_id=current_user.id, conversation_id=conversation.id, role="assistant", content=result.answer, response_json=result.model_dump(mode="json")))
    db.commit()
    return schemas.ChatTurnResponse(**result.model_dump(), conversation_id=conversation.id)
