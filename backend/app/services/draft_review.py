"""Draft review (Schriftsatz prüfen): evidence, AI call, validation, freshness.

The draft is reviewed against the case evidence and the strategy. The draft
itself is never case evidence: ``retrieve_chunks`` leaves out every document
with the role "draft" (services/document_roles.py).
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Iterable

from sqlalchemy.orm import Session

from app import models, schemas
from app.prompts.draft_review import (
    DRAFT_REVIEW_SYSTEM_PROMPT,
    MAX_DRAFT_REVIEW_POINTS,
    build_draft_review_user_content,
)
from app.services.ai_provider import get_ai_provider
from app.services.case_qa import build_evidence_context
from app.services.document_roles import evidence_only
from app.services.draft_text import DraftPassageText
from app.services.embeddings import create_query_embedding
from app.services.retrieval import retrieve_chunks

MAX_QUERY_CHUNKS = 30
HITS_PER_QUERY = 6
MAX_EVIDENCE_CHUNKS = 40
EVIDENCE_THRESHOLD = 0.30


# --- Case evidence -------------------------------------------------------


def spread_evenly(items: list[Any], count: int) -> list[Any]:
    """At most ``count`` items, spread evenly over ``items`` (first and last kept)."""
    if len(items) <= count:
        return list(items)
    if count <= 1:
        return items[:count]
    step = (len(items) - 1) / (count - 1)
    return [items[round(index * step)] for index in range(count)]


def _embedding_list(value: Any) -> list[float] | None:
    if value is None:
        return None
    try:
        vector = [float(item) for item in value]
    except TypeError:
        return None
    return vector or None


def retrieve_draft_evidence(
    *,
    db: Session,
    user: models.User,
    case_id: int,
    draft_document_id: int,
    draft_chunks: list[Any],
    strategy: str,
) -> list[dict[str, Any]]:
    """Case chunks relevant to the draft and the strategy, without the draft.

    Queries: the stored embeddings of at most MAX_QUERY_CHUNKS draft chunks,
    spread over the draft, plus one new embedding of the strategy. Hits are
    merged by highest similarity and taken in turns per document.
    """
    vectors = [
        vector
        for vector in (_embedding_list(getattr(c, "embedding", None)) for c in draft_chunks)
        if vector is not None
    ]
    queries = spread_evenly(vectors, MAX_QUERY_CHUNKS)
    queries.append(create_query_embedding(strategy[:2000]))

    candidates: dict[int, dict[str, Any]] = {}
    for vector in queries:
        for hit in retrieve_chunks(
            db=db, user=user, query_embedding=vector, case_id=case_id,
            threshold=EVIDENCE_THRESHOLD, limit=HITS_PER_QUERY,
        ):
            # retrieve_chunks never returns a draft; the check by id is a second guard.
            if int(hit["document_id"]) == draft_document_id:
                continue
            key = int(hit["chunk_id"])
            previous = candidates.get(key)
            if previous is None or float(hit["similarity"]) > float(previous["similarity"]):
                candidates[key] = hit

    by_document: dict[int, list[dict[str, Any]]] = {}
    for hit in candidates.values():
        by_document.setdefault(int(hit["document_id"]), []).append(hit)
    for rows in by_document.values():
        rows.sort(key=lambda row: (-float(row["similarity"]), int(row["chunk_id"])))
    order = sorted(by_document, key=lambda doc: (-float(by_document[doc][0]["similarity"]), doc))

    selected: list[dict[str, Any]] = []
    while order and len(selected) < MAX_EVIDENCE_CHUNKS:
        for document_id in list(order):
            if len(selected) >= MAX_EVIDENCE_CHUNKS:
                break
            selected.append(by_document[document_id].pop(0))
            if not by_document[document_id]:
                order.remove(document_id)
    return selected


def draft_sources(document: models.Document, draft_chunks: list[Any]) -> list[dict[str, Any]]:
    """Audit sources D1…Dn for the draft chunks sent to the model."""
    return [
        {
            "source_id": f"D{index}",
            "chunk_id": int(chunk.id),
            "document_id": document.id,
            "filename": document.file_name,
            "page_number": getattr(chunk, "page_number", None),
            "sheet_name": getattr(chunk, "sheet_name", None),
            "email_section": getattr(chunk, "email_section", None),
        }
        for index, chunk in enumerate(draft_chunks, start=1)
    ]


# --- AI call and validation ---------------------------------------------


def build_draft_context(passages: list[DraftPassageText]) -> str:
    return "\n\n".join(f"[{p.passage_id}] ({p.label})\n{p.text}" for p in passages)


_QUOTE_CHARS = str.maketrans({
    "„": '"', "“": '"', "”": '"', "‟": '"', "«": '"', "»": '"',
    "‚": "'", "‘": "'", "’": "'", "‛": "'", "‹": "'", "›": "'",
    " ": " ",
})


def normalize_for_quote(text: str) -> str:
    """Whitespace and quote characters normalised; nothing else changes."""
    return re.sub(r"\s+", " ", text.translate(_QUOTE_CHARS)).strip()


def quote_is_verbatim(quote: str, passage_text: str) -> bool:
    needle = normalize_for_quote(quote)
    return bool(needle) and needle in normalize_for_quote(passage_text)


@dataclass
class DraftReviewOutcome:
    points: list[schemas.DraftReviewPoint]
    unsupported_points: int
    raw: schemas.DraftReviewModelAnswer

    def used_source_ids(self) -> set[str]:
        ids: set[str] = set()
        for point in self.points:
            ids.update(point.supporting_source_ids)
            ids.update(point.contradicting_source_ids)
        return ids


def validate_draft_review(
    answer: schemas.DraftReviewModelAnswer,
    passages: list[DraftPassageText],
    sources: list[dict[str, Any]],
) -> DraftReviewOutcome:
    """Apply the review rules.

    - Unknown passage id, or no title: the point is unsupported (not shown).
    - Quote not verbatim in its passage: the point is kept, the quote is null.
    - Source ids not among the case sources are dropped. A contradiction
      without a valid contradicting source is unsupported.
    - Duplicates (kind, passage, title) are removed; at most
      MAX_DRAFT_REVIEW_POINTS points are kept.
    """
    by_id = {passage.passage_id: passage for passage in passages}
    valid_ids = {source["source_id"] for source in sources}
    kept: list[schemas.DraftReviewPoint] = []
    seen: set[tuple[str, str, str]] = set()
    unsupported = 0
    for point in answer.points:
        passage_id = (point.draft_passage_id or "").strip()
        passage = by_id.get(passage_id)
        title = (point.title or "").strip()
        if passage is None or not title:
            unsupported += 1
            continue
        supporting = list(dict.fromkeys(i for i in point.supporting_source_ids if i in valid_ids))
        contradicting = list(dict.fromkeys(i for i in point.contradicting_source_ids if i in valid_ids))
        if point.kind == "contradiction" and not contradicting:
            unsupported += 1
            continue
        quote = (point.draft_quote or "").strip() or None
        if quote is not None and not quote_is_verbatim(quote, passage.text):
            quote = None
        key = (point.kind, passage_id, " ".join(title.split()).casefold())
        if key in seen:
            continue
        seen.add(key)
        kept.append(schemas.DraftReviewPoint(
            kind=point.kind,
            title=title,
            explanation=(point.explanation or "").strip(),
            impact=point.impact,
            draft_passage_id=passage_id,
            draft_quote=quote,
            supporting_source_ids=supporting,
            contradicting_source_ids=contradicting,
        ))
    return DraftReviewOutcome(points=kept[:MAX_DRAFT_REVIEW_POINTS], unsupported_points=unsupported, raw=answer)


def review_draft(
    *,
    passages: list[DraftPassageText],
    sources: list[dict[str, Any]],
    strategy: str,
    additional_instructions: str | None,
) -> DraftReviewOutcome:
    response = get_ai_provider().structured_parse(
        input=[
            {"role": "system", "content": DRAFT_REVIEW_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": build_draft_review_user_content(
                    draft_context=build_draft_context(passages),
                    evidence_context=build_evidence_context(sources),
                    strategy=strategy,
                    additional_instructions=additional_instructions,
                ),
            },
        ],
        text_format=schemas.DraftReviewModelAnswer,
    )
    if response.output_parsed is None:
        raise RuntimeError("Die strukturierte KI-Antwort konnte nicht gelesen werden.")
    return validate_draft_review(response.output_parsed, passages, sources)


def shown_passages(passages: list[DraftPassageText], points: list[schemas.DraftReviewPoint]) -> list[schemas.DraftPassage]:
    """The cited passages and the passage before each, in draft order."""
    index_by_id = {passage.passage_id: index for index, passage in enumerate(passages)}
    wanted: set[int] = set()
    for point in points:
        index = index_by_id.get(point.draft_passage_id)
        if index is None:
            continue
        wanted.add(index)
        if index > 0:
            wanted.add(index - 1)
    return [
        schemas.DraftPassage(
            passage_id=passages[i].passage_id,
            paragraph=passages[i].paragraph,
            page_number=passages[i].page_number,
            text=passages[i].text,
        )
        for i in sorted(wanted)
    ]


# --- Freshness -----------------------------------------------------------


def _utc_naive(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    if value.tzinfo is not None:
        value = value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def same_instant(first: datetime | None, second: datetime | None) -> bool:
    return _utc_naive(first) == _utc_naive(second)


def evidence_documents(db: Session, case_id: int) -> list[models.Document]:
    return (
        evidence_only(db.query(models.Document).filter(models.Document.case_id == case_id))
        .order_by(models.Document.id.asc())
        .all()
    )


def case_documents_fingerprint(documents: Iterable[models.Document]) -> str:
    """Ids and processed_at of the case's evidence documents (drafts excluded)."""
    payload = sorted(
        (int(document.id), (_utc_naive(document.processed_at) or datetime.min).isoformat())
        for document in documents
    )
    encoded = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def review_freshness(db: Session, review: models.DraftReview) -> schemas.DraftReviewFreshness:
    reasons: list[str] = []
    document = db.get(models.Document, review.document_id) if review.document_id is not None else None
    if document is None or document.case_id != review.case_id:
        reasons.append("draft_deleted")
    elif not same_instant(document.processed_at, review.draft_processed_at):
        reasons.append("draft_reprocessed")
    if case_documents_fingerprint(evidence_documents(db, review.case_id)) != review.case_documents_fingerprint:
        reasons.append("case_documents_changed")
    return schemas.DraftReviewFreshness(status="outdated" if reasons else "current", reasons=reasons)


def review_response(db: Session, review: models.DraftReview) -> schemas.DraftReviewResponse:
    result = review.result_json or {}
    strategy = review.strategy_json or {}
    return schemas.DraftReviewResponse(
        id=review.id,
        case_id=review.case_id,
        document_id=review.document_id,
        document_filename=review.document_filename,
        created_at=review.created_at,
        created_by=review.created_by,
        prompt_version=review.prompt_version,
        strategy=strategy.get("strategy") or "",
        additional_instructions=strategy.get("additional_instructions"),
        draft_incomplete=bool(review.draft_incomplete),
        draft_text_uncertain=bool(result.get("draft_text_uncertain")),
        points=[schemas.DraftReviewPoint.model_validate(item) for item in result.get("points", [])],
        passages=[schemas.DraftPassage.model_validate(item) for item in result.get("passages", [])],
        sources=[schemas.AssistantSource.model_validate(item) for item in (review.sources_json or [])],
        unsupported_points=int(result.get("unsupported_points") or 0),
        freshness=review_freshness(db, review),
    )
