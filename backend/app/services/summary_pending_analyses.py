"""Document analyses that were unconfirmed when a management summary was built.

The management summary uses confirmed document analyses only. A summary built
while analyses of the case still waited for review is therefore marked, so the
reviewer knows (docs/plan.md, "KI-Prüfung: Zusammenfassung trotz
unbestätigter Dokumentanalysen").

No schema change: derived on read from existing timestamps. An analysis S of
the case counts for a summary created at T when

- it is in the scope of ``GET /cases/{id}/ai-suggestions`` (current or
  suggested case, not a ``Failed`` marker of the automatic analysis),
- it existed at T (``created_at <= T``),
- it was not yet approved or rejected at T (``reviewed_at`` empty or after T),
- it was not yet outdated at T: no newer analysis of the same document was
  created up to T (a new analysis outdates the pending ones of its document).

Every way a summary is created (button, approval of an analysis, automatic
case refresh after upload) is covered, because nothing is stored.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Iterable

from sqlalchemy import or_
from sqlalchemy.orm import Session

from app import models

FAILED = "Failed"


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def _order(row: models.AIDocumentSuggestion) -> tuple[datetime, int]:
    return _utc(row.created_at), row.id


def pending_analysis_ids(
    db: Session, summaries: Iterable[models.CaseAISummary]
) -> dict[int, list[int]]:
    """Summary id -> ids of the analyses unconfirmed at its creation, oldest first."""
    summaries = [item for item in summaries if item.created_at is not None]
    if not summaries:
        return {}
    case_ids = {item.case_id for item in summaries}
    rows = (
        db.query(models.AIDocumentSuggestion)
        .filter(
            or_(
                models.AIDocumentSuggestion.current_case_id.in_(case_ids),
                models.AIDocumentSuggestion.suggested_case_id.in_(case_ids),
            ),
            models.AIDocumentSuggestion.status != FAILED,
        )
        .all()
    )
    rows = sorted((row for row in rows if row.created_at is not None), key=_order)
    by_document: dict[int, list[models.AIDocumentSuggestion]] = {}
    for row in rows:
        by_document.setdefault(row.document_id, []).append(row)

    result: dict[int, list[int]] = {}
    for summary in summaries:
        created = _utc(summary.created_at)
        pending: list[int] = []
        for row in rows:
            if summary.case_id not in (row.current_case_id, row.suggested_case_id):
                continue
            if _utc(row.created_at) > created:
                continue
            reviewed = _utc(row.reviewed_at)
            if reviewed is not None and reviewed <= created:
                continue
            superseded = any(
                _order(other) > _order(row) and _utc(other.created_at) <= created
                for other in by_document[row.document_id]
            )
            if superseded:
                continue
            pending.append(row.id)
        result[summary.id] = pending
    return result
