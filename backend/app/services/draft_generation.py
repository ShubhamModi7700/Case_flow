"""Draft generation (Entwurf erstellen): validation of the model answer.

Unlike ``case_qa.validate_answer_sources``, no paragraph is ever dropped for
a missing source: a ``fact`` without a valid source is kept and marked
``needs_source`` (shown in the DOCX as "[Fundstelle fehlt – prüfen]").
Legal argument, requests and formal parts may stand without a source.
Title and headings carry no [Sn] markers.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Any

from app import schemas
from app.services.case_qa import _remove_invalid_inline_citations, _valid_source_ids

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
    )
