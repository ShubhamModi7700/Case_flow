"""Draft text for the draft review, rebuilt from the stored chunks.

No storage download and no OCR: the review reads exactly the text the case
search sees. ``chunking.split_text`` cuts overlapping windows, so the
overlap between neighbouring chunks of one section is removed again.

Passages: for a DOCX one per line of the body (``split_text`` keeps one
paragraph per line), "Abs. n"; header and footer are left out. For a PDF one
per page, "S. n". Ids E1…En.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Iterable

MAX_DRAFT_CHARS = 60_000
# Shortest suffix/prefix match accepted as the overlap of two chunks. The real
# overlap is 100 tokens (about 400 characters) or 400 characters.
MIN_OVERLAP_CHARS = 20
DOCX_SKIPPED_PARTS = {"header", "footer"}


class DraftTooLongError(ValueError):
    pass


class DraftEmptyError(ValueError):
    pass


@dataclass
class DraftPassageText:
    passage_id: str
    paragraph: int | None
    page_number: int | None
    text: str
    chunk_ids: list[int] = field(default_factory=list)

    @property
    def label(self) -> str:
        if self.paragraph is not None:
            return f"Abs. {self.paragraph}"
        if self.page_number is not None:
            return f"S. {self.page_number}"
        return self.passage_id


@dataclass
class DraftText:
    passages: list[DraftPassageText]
    overlap_uncertain: bool

    @property
    def char_count(self) -> int:
        return sum(len(passage.text) for passage in self.passages)


def _metadata(chunk: Any) -> dict:
    value = getattr(chunk, "metadata_json", None)
    if value is None:
        value = getattr(chunk, "metadata", None)
    return value if isinstance(value, dict) else {}


def _section_key(chunk: Any) -> tuple:
    return (
        getattr(chunk, "page_number", None),
        getattr(chunk, "sheet_name", None),
        getattr(chunk, "email_section", None),
        _metadata(chunk).get("docx_part"),
    )


def merge_overlap(previous: str, following: str) -> tuple[str, bool]:
    """Join two neighbouring chunks without their shared overlap.

    Returns the joined text and whether an overlap was found. The overlap is
    the longest suffix of ``previous`` that equals a prefix of ``following``.
    Without a match of at least MIN_OVERLAP_CHARS (or the whole of a shorter
    ``following``), the two are joined with a line break.
    """
    longest = min(len(previous), len(following))
    for size in range(longest, 0, -1):
        if size < MIN_OVERLAP_CHARS and size < len(following):
            break
        if previous.endswith(following[:size]):
            return previous + following[size:], True
    return previous + "\n" + following, False


def _sections(chunks: Iterable[Any]) -> list[tuple[tuple, list[Any]]]:
    ordered = sorted(chunks, key=lambda chunk: getattr(chunk, "chunk_index", 0))
    sections: list[tuple[tuple, list[Any]]] = []
    for chunk in ordered:
        key = _section_key(chunk)
        if sections and sections[-1][0] == key:
            sections[-1][1].append(chunk)
        else:
            sections.append((key, [chunk]))
    return sections


def build_draft_text(chunks: Iterable[Any], *, is_pdf: bool, max_chars: int = MAX_DRAFT_CHARS) -> DraftText:
    """Rebuild the draft's passages. Raises DraftTooLongError above ``max_chars``."""
    passages: list[DraftPassageText] = []
    uncertain = False
    paragraph = 0
    for key, section_chunks in _sections(chunks):
        page_number, _sheet, _email, docx_part = key
        if not is_pdf and docx_part in DOCX_SKIPPED_PARTS:
            continue
        texts = [(getattr(c, "content", None) or "").strip() for c in section_chunks]
        chunk_ids = [int(c.id) for c in section_chunks if getattr(c, "id", None) is not None]
        text = ""
        for part in texts:
            if not part:
                continue
            if not text:
                text = part
                continue
            text, matched = merge_overlap(text, part)
            uncertain = uncertain or not matched
        if not text.strip():
            continue
        if is_pdf:
            passages.append(DraftPassageText("", None, page_number, text.strip(), chunk_ids))
        else:
            for line in text.splitlines():
                if line.strip():
                    paragraph += 1
                    passages.append(DraftPassageText("", paragraph, None, line.strip(), chunk_ids))

    for index, passage in enumerate(passages, start=1):
        passage.passage_id = f"E{index}"

    draft = DraftText(passages=passages, overlap_uncertain=uncertain)
    if not passages:
        raise DraftEmptyError("Der Entwurf enthält keinen prüfbaren Text.")
    if draft.char_count > max_chars:
        raise DraftTooLongError("Der Entwurf ist zu lang für die Prüfung.")
    return draft
