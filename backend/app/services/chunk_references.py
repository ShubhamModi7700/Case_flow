"""Stored chunk references that outlived a re-indexing (audit 3.9, option A).

Re-indexing deletes a document's chunks and stores new ones with new ids, so
chunk ids stored with AI suggestions, management summaries, case-intelligence
snapshots and chat answers can point to chunks that no longer exist. The
stored rows are left as they are; every API response that returns such a
reference checks it on read and marks it as unavailable, so it is never shown
as a valid source.

A reference is available only if a chunk with its id exists and, where the
reference records a document, belongs to that document. Unavailable sources
keep their document id and file name (for the note) and lose every location
field (page, date, sender, section, sheet), which belonged to the old chunk.
"""

from __future__ import annotations

from typing import Any, Iterable

from sqlalchemy.orm import Session

from app import models, schemas
from app.services.summary_pending_analyses import pending_analysis_ids

REPROCESSED = "reprocessed"
DOCUMENT_DELETED = "document_deleted"

LOCATION_FIELDS = ("page_number", "document_date", "sender", "email_section", "sheet_name")


def _ints(values: Iterable[Any]) -> set[int]:
    result: set[int] = set()
    for value in values:
        try:
            result.add(int(value))
        except (TypeError, ValueError):
            continue
    return result


class ChunkState:
    """Which of the referenced chunks and documents exist right now."""

    def __init__(self, chunk_documents: dict[int, int], documents: set[int]):
        self._chunk_documents = chunk_documents
        self._documents = documents

    def is_available(self, chunk_id: Any, document_id: Any = None) -> bool:
        try:
            owner = self._chunk_documents.get(int(chunk_id))
        except (TypeError, ValueError):
            return False
        if owner is None:
            return False
        if document_id is None:
            return True
        try:
            return owner == int(document_id)
        except (TypeError, ValueError):
            return False

    def reason(self, document_id: Any) -> str:
        try:
            exists = int(document_id) in self._documents
        except (TypeError, ValueError):
            exists = False
        return REPROCESSED if exists else DOCUMENT_DELETED


def load_chunk_state(
    db: Session,
    chunk_ids: Iterable[Any],
    document_ids: Iterable[Any] = (),
) -> ChunkState:
    """Two queries at most, whatever the number of references."""
    ids = _ints(chunk_ids)
    chunk_documents: dict[int, int] = {}
    if ids:
        chunk_documents = {
            int(chunk_id): int(document_id)
            for chunk_id, document_id in db.query(
                models.DocumentChunk.id, models.DocumentChunk.document_id
            ).filter(models.DocumentChunk.id.in_(ids)).all()
        }
    doc_ids = _ints(document_ids)
    documents: set[int] = set()
    if doc_ids:
        documents = {
            int(row[0])
            for row in db.query(models.Document.id).filter(models.Document.id.in_(doc_ids)).all()
        }
    return ChunkState(chunk_documents, documents)


def _split(ids: Iterable[Any], state: ChunkState) -> tuple[list[int], list[int]]:
    available: list[int] = []
    unavailable: list[int] = []
    for value in ids or []:
        (available if state.is_available(value) else unavailable).append(int(value))
    return available, unavailable


def _mark_source(source: dict, state: ChunkState) -> dict:
    """Return the source unchanged if its chunk exists, otherwise marked."""
    if state.is_available(source.get("chunk_id"), source.get("document_id")):
        return source
    marked = {**source, "source_unavailable": True,
              "unavailable_reason": state.reason(source.get("document_id"))}
    for field in LOCATION_FIELDS:
        if field in marked:
            marked[field] = None
    return marked


def _source_keys(sources: Iterable[dict]) -> tuple[list[Any], list[Any]]:
    sources = list(sources)
    return (
        [source.get("chunk_id") for source in sources],
        [source.get("document_id") for source in sources],
    )


# --- AI document suggestions -------------------------------------------------

def suggestion_responses(
    db: Session, suggestions: Iterable[models.AIDocumentSuggestion]
) -> list[schemas.AISuggestionResponse]:
    suggestions = list(suggestions)
    state = load_chunk_state(
        db, [cid for item in suggestions for cid in (item.relevant_chunk_ids or [])]
    )
    responses = []
    for item in suggestions:
        response = schemas.AISuggestionResponse.model_validate(item)
        available, unavailable = _split(item.relevant_chunk_ids, state)
        response.relevant_chunk_ids = available
        response.unavailable_chunk_ids = unavailable
        responses.append(response)
    return responses


def suggestion_response(
    db: Session, suggestion: models.AIDocumentSuggestion
) -> schemas.AISuggestionResponse:
    return suggestion_responses(db, [suggestion])[0]


# --- Management summaries ----------------------------------------------------

def summary_responses(
    db: Session, summaries: Iterable[models.CaseAISummary]
) -> list[schemas.CaseAISummaryResponse]:
    summaries = list(summaries)
    sources = [source for item in summaries for source in (item.document_fact_sources or [])]
    chunk_ids, document_ids = _source_keys(sources)
    chunk_ids += [cid for item in summaries for cid in (item.relevant_chunk_ids or [])]
    state = load_chunk_state(db, chunk_ids, document_ids)
    pending = pending_analysis_ids(db, summaries)

    responses = []
    for item in summaries:
        response = schemas.CaseAISummaryResponse.model_validate(item)
        response.pending_analysis_ids = pending.get(item.id, [])
        available, unavailable = _split(item.relevant_chunk_ids, state)
        response.relevant_chunk_ids = available
        response.unavailable_chunk_ids = unavailable
        response.document_fact_sources = [
            schemas.ManagementFactSource.model_validate(_mark_source(source, state))
            for source in (item.document_fact_sources or [])
        ]
        responses.append(response)
    return responses


def summary_response(
    db: Session, summary: models.CaseAISummary | None
) -> schemas.CaseAISummaryResponse | None:
    if summary is None:
        return None
    return summary_responses(db, [summary])[0]


# --- Assistant sources (case-intelligence snapshots, chat history) -----------

def mark_assistant_sources(
    db: Session, sources: list[schemas.AssistantSource]
) -> list[schemas.AssistantSource]:
    dumped = [source.model_dump() for source in sources]
    state = load_chunk_state(db, *_source_keys(dumped))
    return [
        schemas.AssistantSource.model_validate(_mark_source(source, state))
        for source in dumped
    ]


def mark_chat_responses(db: Session, responses: list[dict | None]) -> list[dict | None]:
    """Mark the stored sources of chat answers; other response fields stay."""
    all_sources = [
        source
        for response in responses
        if isinstance(response, dict)
        for source in (response.get("sources") or [])
        if isinstance(source, dict)
    ]
    if not all_sources:
        return responses
    state = load_chunk_state(db, *_source_keys(all_sources))
    marked: list[dict | None] = []
    for response in responses:
        if not isinstance(response, dict) or not response.get("sources"):
            marked.append(response)
            continue
        marked.append({
            **response,
            "sources": [
                _mark_source(source, state) if isinstance(source, dict) else source
                for source in response["sources"]
            ],
        })
    return marked
