"""Draft generation (Entwurf erstellen): evidence, AI call, validation, freshness.

Unlike ``case_qa.validate_answer_sources``, no paragraph is ever dropped for
a missing source: a ``fact`` without a valid source is kept and marked
``needs_source`` (shown in the DOCX as "[Fundstelle fehlt – prüfen]").
Legal argument, requests and formal parts may stand without a source.
Title and headings carry no [Sn] markers.

No draft is ever a source: ``retrieve_chunks`` leaves out every document
with the role "draft", and the search drops draft documents by id as well.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from sqlalchemy.orm import Session

from app import models, schemas
from app.prompts.draft_generation import (
    DRAFT_GENERATION_SYSTEM_PROMPT,
    build_draft_generation_user_content,
)
from app.services.ai_provider import get_ai_provider
from app.services.case_qa import (
    EVIDENCE_SEARCH_TEXTS,
    _remove_invalid_inline_citations,
    _valid_source_ids,
    build_evidence_context,
)
from app.services.document_roles import draft_document_ids
from app.services.draft_review import case_documents_fingerprint, evidence_documents
from app.services.embeddings import create_query_embedding
from app.services.retrieval import merge_evidence_hits, retrieve_chunks

HITS_PER_QUERY = 10
EVIDENCE_THRESHOLD = 0.30
MAX_EVIDENCE_CHUNKS = 40
MAX_QUERY_TEXT_CHARS = 2000

_INLINE_ID = re.compile(r"\[(S\d+)\]")
# "[S1, S2]" or "[S1; S2]": several ids in one bracket.
_GROUPED_IDS = re.compile(r"\[(S\d+(?:\s*[,;]\s*S\d+)+)\]")
_SPACE_BEFORE_PUNCTUATION = re.compile(r"\s+([.,;:])")


class DraftGenerationInvalidError(ValueError):
    pass


@dataclass
class DraftGenerationOutcome:
    title: str
    sections: list[schemas.DraftGenerationSection]
    open_issues: list[str]
    needs_source_count: int
    removed_source_ids_count: int
    # The model answer before validation, kept in the audit row (as for p. 9).
    raw: schemas.DraftGenerationModelAnswer | None = None

    def used_source_ids(self) -> set[str]:
        return {
            source_id
            for section in self.sections
            for paragraph in section.paragraphs
            for source_id in paragraph.source_ids
        }


def _one_line(text: str) -> str:
    return " ".join((text or "").split())


def _plain_line(text: str) -> str:
    """Title and headings: one line without any [Sn] marker."""
    return _one_line(clean_text(text, set())[0])


def clean_text(text: str, valid_ids: set[str]) -> tuple[str, int]:
    """Text with grouped ids split, unknown inline ids removed, whitespace
    collapsed. Returns the text and the number of removed inline markers."""
    text = _GROUPED_IDS.sub(
        lambda match: " ".join(f"[{part.strip()}]" for part in re.split(r"[,;]", match.group(1))),
        text or "",
    )
    removed = sum(1 for source_id in _INLINE_ID.findall(text) if source_id not in valid_ids)
    text = _remove_invalid_inline_citations(text, valid_ids)
    text = _SPACE_BEFORE_PUNCTUATION.sub(r"\1", _one_line(text))
    return text, removed


def validate_draft_generation(
    answer: schemas.DraftGenerationModelAnswer,
    sources: list[dict[str, Any]],
) -> DraftGenerationOutcome:
    """Apply the generation rules (docs/plan.md, "Entwurf erstellen tab").

    Raises DraftGenerationInvalidError without a title or without any paragraph.
    """
    valid_ids = {source["source_id"] for source in sources}
    removed_total = 0

    title = _plain_line(answer.title)
    if not title:
        raise DraftGenerationInvalidError("Der Entwurf hat keinen Titel.")

    sections: list[schemas.DraftGenerationSection] = []
    seen_sections: set[tuple[str, tuple[str, ...]]] = set()
    for section in answer.sections:
        paragraphs: list[schemas.DraftGenerationParagraph] = []
        for paragraph in section.paragraphs:
            text, removed_inline = clean_text(paragraph.text, valid_ids)
            listed = _valid_source_ids(paragraph.source_ids, valid_ids)
            removed_total += removed_inline + sum(1 for i in paragraph.source_ids if i not in valid_ids)
            if not text:
                continue
            source_ids = list(dict.fromkeys(listed + _INLINE_ID.findall(text)))
            paragraphs.append(schemas.DraftGenerationParagraph(
                kind=paragraph.kind,
                text=text,
                source_ids=source_ids,
                needs_source=paragraph.kind == "fact" and not source_ids,
            ))
        if not paragraphs:
            continue
        heading = _plain_line(section.heading)
        key = (heading.casefold(), tuple(p.text.casefold() for p in paragraphs))
        if key in seen_sections:
            continue
        seen_sections.add(key)
        sections.append(schemas.DraftGenerationSection(heading=heading, paragraphs=paragraphs))

    if not sections:
        raise DraftGenerationInvalidError("Der Entwurf enthält keinen Absatz.")

    open_issues: list[str] = []
    seen_issues: set[str] = set()
    for issue in answer.open_issues:
        text, removed_inline = clean_text(issue, valid_ids)
        removed_total += removed_inline
        if not text or text.casefold() in seen_issues:
            continue
        seen_issues.add(text.casefold())
        open_issues.append(text)

    return DraftGenerationOutcome(
        title=title,
        sections=sections,
        open_issues=open_issues,
        needs_source_count=sum(p.needs_source for s in sections for p in s.paragraphs),
        removed_source_ids_count=removed_total,
        raw=answer,
    )


# --- Case evidence -------------------------------------------------------


def generation_query_texts(request: schemas.DraftGenerationRequest) -> list[str]:
    """The strategy; strategy + Dokumenttyp + Adressat; the additional
    instruction (if set); the three fixed evidence angles."""
    texts = [
        request.strategy,
        f"{request.strategy}\n{request.document_type}\n{request.recipient}",
    ]
    if request.additional_instructions:
        texts.append(request.additional_instructions)
    texts.extend(EVIDENCE_SEARCH_TEXTS)
    return [text[:MAX_QUERY_TEXT_CHARS] for text in texts]


def retrieve_generation_evidence(
    *,
    db: Session,
    user: models.User,
    case_id: int,
    request: schemas.DraftGenerationRequest,
) -> list[dict[str, Any]]:
    """Case chunks for the draft: top HITS_PER_QUERY per query text, merged
    by ``merge_evidence_hits`` (at most MAX_EVIDENCE_CHUNKS), drafts left out."""
    hit_lists = [
        retrieve_chunks(
            db=db, user=user, query_embedding=create_query_embedding(text), case_id=case_id,
            threshold=EVIDENCE_THRESHOLD, limit=HITS_PER_QUERY,
        )
        for text in generation_query_texts(request)
    ]
    # retrieve_chunks never returns a draft; the exclusion by id is a second guard.
    return merge_evidence_hits(
        hit_lists, limit=MAX_EVIDENCE_CHUNKS, exclude_document_ids=draft_document_ids(db, case_id),
    )


# --- AI call -------------------------------------------------------------


def generate_draft(
    *,
    request: schemas.DraftGenerationRequest,
    case_facts: str,
    sources: list[dict[str, Any]],
) -> DraftGenerationOutcome:
    response = get_ai_provider().structured_parse(
        input=[
            {"role": "system", "content": DRAFT_GENERATION_SYSTEM_PROMPT},
            {
                "role": "user",
                "content": build_draft_generation_user_content(
                    document_type=request.document_type,
                    recipient=request.recipient,
                    strategy=request.strategy,
                    tone=request.tone,
                    additional_instructions=request.additional_instructions,
                    case_facts=case_facts,
                    evidence_context=build_evidence_context(sources),
                ),
            },
        ],
        text_format=schemas.DraftGenerationModelAnswer,
    )
    if response.output_parsed is None:
        raise RuntimeError("Die strukturierte KI-Antwort konnte nicht gelesen werden.")
    return validate_draft_generation(response.output_parsed, sources)


# --- Stored result and freshness ----------------------------------------


def generation_freshness(db: Session, generation: models.DraftGeneration) -> schemas.DraftGenerationFreshness:
    reasons: list[str] = []
    document = db.get(models.Document, generation.document_id) if generation.document_id is not None else None
    if document is None or document.case_id != generation.case_id:
        reasons.append("document_deleted")
    if case_documents_fingerprint(evidence_documents(db, generation.case_id)) != generation.case_documents_fingerprint:
        reasons.append("case_documents_changed")
    return schemas.DraftGenerationFreshness(status="outdated" if reasons else "current", reasons=reasons)


def generation_response(db: Session, generation: models.DraftGeneration) -> schemas.DraftGenerationResponse:
    result = generation.result_json or {}
    document = db.get(models.Document, generation.document_id) if generation.document_id is not None else None
    if document is not None and document.case_id != generation.case_id:
        document = None
    return schemas.DraftGenerationResponse(
        id=generation.id,
        case_id=generation.case_id,
        document_id=generation.document_id,
        document_filename=generation.document_filename,
        document_processing_status=document.processing_status if document is not None else None,
        embedding_status=document.embedding_status if document is not None else None,
        created_at=generation.created_at,
        created_by=generation.created_by,
        prompt_version=generation.prompt_version,
        settings=schemas.DraftGenerationSettings.model_validate(generation.settings_json or {}),
        title=result.get("title") or "",
        sections=[schemas.DraftGenerationSection.model_validate(item) for item in result.get("sections", [])],
        open_issues=list(result.get("open_issues") or []),
        needs_source_count=int(result.get("needs_source_count") or 0),
        sources=[schemas.AssistantSource.model_validate(item) for item in (generation.sources_json or [])],
        freshness=generation_freshness(db, generation),
    )
