"""Deadlines from the document analysis (step 25, part 3).

docs/plan.md, "Several deadlines per case (step 25)". The analysis returns
every deadline of a document with a verbatim quote. Before anything is
stored, ``vet_deadlines`` drops an item whose quote is not in the analysed
text or does not contain the date, and notes the drop. ``store_suggested_deadlines``
then adds each remaining item as a ``suggested`` row unless the case already
has a deadline with the same date and type (open, rejected or done): a
rejected deadline is never proposed again.
"""

from __future__ import annotations

import re
import unicodedata
from datetime import date
from typing import Iterable

from sqlalchemy.orm import Session

from app import models
from app.clock import format_calendar_date
from app.services.case_deadlines import (
    CONFIRMED,
    DONE,
    REJECTED,
    SUGGESTED,
    add_history,
    clean_description,
    default_lead_days,
    describe,
    sync_primary_deadline,
)

# A suggestion is not made again if the case has a deadline with the same
# date and type in one of these statuses (done: decision of 7 December).
BLOCKING_STATUSES = (SUGGESTED, CONFIRMED, REJECTED, DONE)

OUTCOME_SUGGESTED = "suggested"
OUTCOME_DUPLICATE = "duplicate"
OUTCOME_NO_CASE = "no_case"

HISTORY_CHANGE = "KI-Fristen vorgeschlagen"


# --- Text comparison ------------------------------------------------------

_TRANSLATION = str.maketrans({
    "­": "",  # soft hyphen
    " ": " ",
    "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-",
    "―": "-", "−": "-",
    "„": '"', "“": '"', "”": '"', "«": '"', "»": '"',
    "‚": "'", "‘": "'", "’": "'", "‹": "'", "›": "'",
})
_ZERO_WIDTH_RE = re.compile(r"[​‌‍⁠﻿]")
_LINE_BREAK_HYPHEN_RE = re.compile(r"-[ \t]*\n\s*")
_OUTER_QUOTES = "\"' .…"


def normalize_text(value: str | None, *, join_line_break_hyphens: bool = False) -> str:
    """Whitespace collapsed, case ignored, quotes and dashes unified."""
    text = unicodedata.normalize("NFKC", value or "").translate(_TRANSLATION)
    text = _ZERO_WIDTH_RE.sub("", text)
    if join_line_break_hyphens:
        text = _LINE_BREAK_HYPHEN_RE.sub("", text)
    return " ".join(text.split()).casefold()


def _normalized_quote(quote: str | None) -> str:
    # The model may wrap the quote in quotation marks or end it with "...".
    return normalize_text(quote).strip(_OUTER_QUOTES)


def _text_variants(text: str) -> tuple[str, str]:
    return normalize_text(text), normalize_text(text, join_line_break_hyphens=True)


# --- Dates in German text ---------------------------------------------------

_MONTH_NAMES = {
    1: ("januar", "jänner", "jan"),
    2: ("februar", "feb", "febr"),
    3: ("märz", "maerz", "mär", "mrz"),
    4: ("april", "apr"),
    5: ("mai",),
    6: ("juni", "jun"),
    7: ("juli", "jul"),
    8: ("august", "aug"),
    9: ("september", "sept", "sep"),
    10: ("oktober", "okt"),
    11: ("november", "nov"),
    12: ("dezember", "dez"),
}


def date_pattern(value: date) -> re.Pattern[str]:
    """The forms a German text uses for ``value``, on normalized text.

    15.01.2027, 15.1.2027, 15.01.27 (also with spaces after the dots),
    15. Januar 2027, 15. Jan. 2027 and 2027-01-15.
    """
    day = rf"0?{value.day}" if value.day < 10 else str(value.day)
    month = rf"0?{value.month}" if value.month < 10 else str(value.month)
    year = f"{value.year:04d}"
    years = rf"(?:{year}|{year[2:]})"
    names = "|".join(
        rf"{re.escape(name)}\.?" for name in sorted(_MONTH_NAMES[value.month], key=len, reverse=True)
    )
    forms = [
        rf"{day}\.\s?{month}\.\s?{years}",
        rf"{day}\.?\s?(?:{names})\s?{year}",
        rf"{year}-{value.month:02d}-{value.day:02d}",
    ]
    return re.compile(rf"(?<!\d)(?:{'|'.join(forms)})(?!\d)")


def contains_date(text: str, value: date) -> bool:
    return date_pattern(value).search(normalize_text(text)) is not None


# --- Vetting -----------------------------------------------------------------

def _label(deadline_type: str, due: date) -> str:
    return f"{deadline_type} am {format_calendar_date(due)}"


def _find_quote(quote: str, chunks: list[dict]) -> tuple[bool, int | None, bool]:
    """(found, page of the chunk that holds it, found in a single chunk)."""
    needle = _normalized_quote(quote)
    if not needle:
        return False, None, False
    for chunk in chunks:
        if any(needle in variant for variant in _text_variants(chunk.get("content") or "")):
            return True, chunk.get("page_number"), True
    joined = "\n".join(chunk.get("content") or "" for chunk in chunks)
    if any(needle in variant for variant in _text_variants(joined)):
        return True, None, False
    return False, None, False


def vet_deadlines(items: Iterable, own_chunks: list[dict]) -> tuple[list[dict], list[str]]:
    """Keep the deadlines whose quote is in the analysed text and contains the date.

    ``own_chunks``: the analysed document's own chunks that were in the
    context (dicts with ``content`` and ``page_number``); chunks of other
    documents do not count. Returns the kept items, as stored in
    ``raw_response["deadlines"]`` without the outcome, and one German note
    per dropped item for ``uncertainty_notes``.
    """
    kept: list[dict] = []
    notes: list[str] = []
    seen: set[tuple[date, str]] = set()
    for item in items:
        label = _label(item.deadline_type, item.due_date)
        if item.due_date.year < 1000:
            notes.append(f"Frist „{label}“ nicht übernommen: Das Jahr ist unvollständig.")
            continue
        found, page, single_chunk = _find_quote(item.source_quote, own_chunks)
        if not found:
            notes.append(
                f"Frist „{label}“ nicht übernommen: Das Zitat steht nicht wörtlich im analysierten Dokument."
            )
            continue
        if not contains_date(item.source_quote, item.due_date):
            notes.append(f"Frist „{label}“ nicht übernommen: Das Zitat enthält dieses Datum nicht.")
            continue
        key = (item.due_date, item.deadline_type)
        if key in seen:
            continue  # the same deadline twice in one answer
        seen.add(key)
        kept.append({
            "due_date": item.due_date.isoformat(),
            "deadline_type": item.deadline_type,
            "description": clean_description(item.description),
            "source_page": page if single_chunk else item.page,
            "source_passage": (item.source_quote or "").strip().strip("\"„“”"),
        })
    return kept, notes


# --- Storing -----------------------------------------------------------------

def store_suggested_deadlines(
    db: Session,
    case: models.Case,
    user: models.User | None,
    suggestion: models.AIDocumentSuggestion,
    kept: list[dict],
) -> list[dict]:
    """Add each kept deadline as a ``suggested`` row of the case.

    Skips a deadline when the case has one with the same date and type in a
    blocking status. Returns the items with their ``outcome``. Writes one
    history entry if a row was added. Does not commit.
    """
    if not kept:
        return []
    db.flush()
    existing = {
        (row.due_date, row.deadline_type)
        for row in db.query(models.CaseDeadline.due_date, models.CaseDeadline.deadline_type).filter(
            models.CaseDeadline.case_id == case.id,
            models.CaseDeadline.status.in_(BLOCKING_STATUSES),
        )
    }
    now = models.utc_now()
    results: list[dict] = []
    added: list[models.CaseDeadline] = []
    for item in kept:
        due = date.fromisoformat(item["due_date"])
        key = (due, item["deadline_type"])
        if key in existing:
            results.append({**item, "outcome": OUTCOME_DUPLICATE})
            continue
        existing.add(key)
        row = models.CaseDeadline(
            case_id=case.id,
            due_date=due,
            deadline_type=item["deadline_type"],
            description=clean_description(item.get("description")),
            preparation_lead_days=default_lead_days(item["deadline_type"]),
            source_document_id=suggestion.document_id,
            source_page=item.get("source_page"),
            source_passage=item.get("source_passage") or None,
            source_suggestion_id=suggestion.id,
            status=SUGGESTED,
            created_by=user.id if user is not None else None,
            created_at=now,
        )
        db.add(row)
        added.append(row)
        results.append({**item, "outcome": OUTCOME_SUGGESTED})
    if added:
        document = db.get(models.Document, suggestion.document_id)
        lines = [f"Quelle: {document.file_name}"] if document is not None else []
        lines += [describe(row) for row in added]
        add_history(db, case, user, HISTORY_CHANGE, "\n".join(f"• {line}" for line in lines))
        # As after every deadline change (part 1): a Hauptfrist without a row
        # is adopted; suggested rows do not change the Hauptfrist.
        sync_primary_deadline(db, case)
    return results
