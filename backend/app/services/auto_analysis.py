"""Automatic analysis after upload (docs/plan.md, "Automatische Analyse nach Upload").

The worker analyses an indexed case document once per text version and
refreshes the case (Sachverhalt/Risiken snapshot and management summary)
once its last pending document is done. Everything stays a suggestion until a
person approves it.

No schema change: the state is derived from existing rows.

- A document analysis stores ``trigger`` and ``source_text_sha256`` (the
  document version) in ``ai_document_suggestions.raw_response``. A failed
  automatic analysis is a row with status ``Failed`` and no text.
- "Case refresh due": an automatic analysis of the case is newer than the
  newest snapshot, and no intelligence query failed since. A failed refresh is
  therefore never repeated automatically (cost guard).
- "Case quiet": no other pending or running job for an evidence document of
  the case or for a still unassigned document of the same upload batch.
"""

from __future__ import annotations

import hashlib
from datetime import datetime, timezone
from typing import Iterable

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app import models
from app.services.case_access import can_edit_case, normalized_role
from app.services.document_roles import DRAFT, evidence_only

WORKER_TRIGGER = "worker"
MANUAL_TRIGGER = "manual"
FAILED = "Failed"
UNFINISHED_JOB_STATUSES = ("Pending", "Running")
EDITOR_ROLES = {"Manager", "User"}


def text_fingerprint_from(texts: Iterable[str | None]) -> str | None:
    """SHA-256 over the chunk texts in order; None when there is no text."""
    digest = hashlib.sha256()
    count = 0
    for text in texts:
        digest.update((text or "").encode("utf-8"))
        digest.update(b"\x1e")
        count += 1
    return digest.hexdigest() if count else None


def text_fingerprint(db: Session, document_id: int) -> str | None:
    rows = (
        db.query(models.DocumentChunk.content)
        .filter(models.DocumentChunk.document_id == document_id)
        .order_by(models.DocumentChunk.chunk_index)
        .all()
    )
    return text_fingerprint_from(row[0] for row in rows)


def _raw(row) -> dict:
    return row.raw_response if isinstance(row.raw_response, dict) else {}


def _utc(value: datetime | None) -> datetime | None:
    if value is None:
        return None
    return value.replace(tzinfo=timezone.utc) if value.tzinfo is None else value


def has_current_analysis(db: Session, document: models.Document, fingerprint: str) -> bool:
    """True if the document already has an analysis (any status) for this text.

    Rows from before this change carry no fingerprint; such a row counts as
    current when it is newer than the last indexing run.
    """
    rows = (
        db.query(models.AIDocumentSuggestion)
        .filter(models.AIDocumentSuggestion.document_id == document.id)
        .all()
    )
    processed_at = _utc(document.processed_at)
    for row in rows:
        stored = _raw(row).get("source_text_sha256")
        if stored:
            if stored == fingerprint:
                return True
            continue
        if processed_at is not None and _utc(row.created_at) >= processed_at:
            return True
    return False


def record_failed_analysis(
    db: Session,
    *,
    document_id: int,
    case_id: int,
    user_id: int,
    fingerprint: str,
    category: str,
) -> None:
    """Store a failure marker: ids, the text version and the category only."""
    db.add(models.AIDocumentSuggestion(
        document_id=document_id,
        current_case_id=case_id,
        status=FAILED,
        relevant_chunk_ids=[],
        relevant_document_ids=[],
        raw_response={
            "trigger": WORKER_TRIGGER,
            "source_text_sha256": fingerprint,
            "failure_category": category,
        },
        created_by=user_id,
    ))
    db.commit()


def upload_owner(db: Session, document_id: int) -> models.User | None:
    """The active owner of the upload batch that holds the document."""
    item = (
        db.query(models.DocumentUploadBatchItem)
        .filter(models.DocumentUploadBatchItem.document_id == document_id)
        .first()
    )
    batch = db.get(models.DocumentUploadBatch, item.batch_id) if item else None
    owner = db.get(models.User, batch.owner_id) if batch else None
    return owner if owner is not None and owner.is_active else None


def may_run_for_case(db: Session, user: models.User | None, case_id: int) -> bool:
    """The same rights as the buttons: an active editor with edit access to the case."""
    return bool(
        user is not None
        and user.is_active
        and normalized_role(user) in EDITOR_ROLES
        and can_edit_case(db, user, case_id)
    )


def _newest_automatic_analysis(db: Session, case_id: int) -> models.AIDocumentSuggestion | None:
    rows = (
        db.query(models.AIDocumentSuggestion)
        .filter(
            models.AIDocumentSuggestion.current_case_id == case_id,
            models.AIDocumentSuggestion.status != FAILED,
        )
        .order_by(models.AIDocumentSuggestion.created_at.desc(), models.AIDocumentSuggestion.id.desc())
        .all()
    )
    return next((row for row in rows if _raw(row).get("trigger") == WORKER_TRIGGER), None)


def _latest_snapshot(db: Session, case_id: int) -> models.CaseIntelligenceSnapshot | None:
    return (
        db.query(models.CaseIntelligenceSnapshot)
        .filter(models.CaseIntelligenceSnapshot.case_id == case_id)
        .order_by(models.CaseIntelligenceSnapshot.generated_at.desc(), models.CaseIntelligenceSnapshot.id.desc())
        .first()
    )


def _failed_since(db: Session, case_id: int, since: datetime) -> bool:
    failed = (
        db.query(models.AIQueryLog)
        .filter(
            models.AIQueryLog.case_id == case_id,
            models.AIQueryLog.task_type == "intelligence",
            models.AIQueryLog.status == FAILED,
        )
        .order_by(models.AIQueryLog.started_at.desc())
        .first()
    )
    return failed is not None and _utc(failed.started_at) >= _utc(since)


def _refreshed_since(db: Session, case_id: int, since: datetime) -> models.CaseIntelligenceSnapshot | None:
    snapshot = _latest_snapshot(db, case_id)
    if snapshot is not None and _utc(snapshot.generated_at) >= _utc(since):
        return snapshot
    return None


def case_refresh_user(db: Session, case_id: int) -> models.User | None:
    """The user to refresh the case as, if a refresh is due; else None.

    That is the creator (upload owner) of the newest automatic analysis. The
    refresh is due when that analysis is newer than the newest snapshot and no
    intelligence query of the case failed since.
    """
    newest = _newest_automatic_analysis(db, case_id)
    if newest is None or newest.created_by is None:
        return None
    if _refreshed_since(db, case_id, newest.created_at) or _failed_since(db, case_id, newest.created_at):
        return None
    user = db.get(models.User, newest.created_by)
    return user if may_run_for_case(db, user, case_id) else None


def _unfinished_jobs(db: Session):
    return (
        db.query(models.DocumentProcessingJob.id)
        .join(models.Document, models.Document.id == models.DocumentProcessingJob.document_id)
        .filter(
            models.DocumentProcessingJob.status.in_(UNFINISHED_JOB_STATUSES),
            models.Document.document_role != DRAFT,
        )
    )


def case_is_quiet(
    db: Session,
    case_id: int,
    batch_document_ids: list[int],
    exclude_job_id: int | None,
) -> bool:
    """No other unfinished job that may still add a document to the case."""
    scope = models.Document.case_id == case_id
    if batch_document_ids:
        scope = or_(
            scope,
            and_(models.Document.case_id.is_(None), models.Document.id.in_(batch_document_ids)),
        )
    query = _unfinished_jobs(db).filter(scope)
    if exclude_job_id is not None:
        query = query.filter(models.DocumentProcessingJob.id != exclude_job_id)
    return query.first() is None


def related_cases(db: Session, document_id: int) -> tuple[set[int], list[int]]:
    """The cases to check after a job, and the documents of its upload batch.

    The document's own case, plus the cases of every document in the same
    upload batch: the last document of a batch may land in another case.
    """
    document = db.get(models.Document, document_id)
    case_ids = {document.case_id} if document is not None and document.case_id else set()
    batch_ids = [
        row[0]
        for row in db.query(models.DocumentUploadBatchItem.batch_id)
        .filter(models.DocumentUploadBatchItem.document_id == document_id)
        .all()
    ]
    document_ids: list[int] = []
    if batch_ids:
        document_ids = [
            row[0]
            for row in db.query(models.DocumentUploadBatchItem.document_id)
            .filter(
                models.DocumentUploadBatchItem.batch_id.in_(batch_ids),
                models.DocumentUploadBatchItem.document_id.isnot(None),
            )
            .all()
        ]
        if document_ids:
            case_ids |= {
                row[0]
                for row in db.query(models.Document.case_id)
                .filter(models.Document.id.in_(document_ids), models.Document.case_id.isnot(None))
                .all()
            }
    return case_ids, document_ids


def document_states(db: Session, case_id: int) -> dict[int, str]:
    """``pending``, ``done`` or ``failed`` per evidence document of the case.

    pending: its job is still pending or running. Otherwise the newest analysis
    row decides: Failed is ``failed``, any other status is ``done``. A
    document without a job in progress and without an analysis has no state.
    """
    documents = evidence_only(
        db.query(models.Document.id).filter(models.Document.case_id == case_id)
    ).all()
    ids = [row[0] for row in documents]
    if not ids:
        return {}
    jobs = dict(
        db.query(models.DocumentProcessingJob.document_id, models.DocumentProcessingJob.status)
        .filter(models.DocumentProcessingJob.document_id.in_(ids))
        .all()
    )
    newest: dict[int, str] = {}
    rows = (
        db.query(models.AIDocumentSuggestion.document_id, models.AIDocumentSuggestion.status)
        .filter(models.AIDocumentSuggestion.document_id.in_(ids))
        .order_by(models.AIDocumentSuggestion.created_at.asc(), models.AIDocumentSuggestion.id.asc())
        .all()
    )
    for document_id, status in rows:
        newest[document_id] = status
    states: dict[int, str] = {}
    for document_id in ids:
        if jobs.get(document_id) in UNFINISHED_JOB_STATUSES:
            states[document_id] = "pending"
        elif document_id in newest:
            states[document_id] = "failed" if newest[document_id] == FAILED else "done"
    return states


def case_state(db: Session, case_id: int) -> tuple[str | None, datetime | None]:
    """(status, finished_at) of the automatic analysis of a case.

    running: a document job is unfinished, or a case refresh is due and can
    run. done: the newest snapshot is newer than the newest automatic
    analysis. failed: the intelligence query failed since. None: the case
    never had an automatic analysis.
    """
    unfinished = _unfinished_jobs(db).filter(models.Document.case_id == case_id).first()
    if unfinished is not None:
        return "running", None
    newest = _newest_automatic_analysis(db, case_id)
    if newest is None:
        return None, None
    snapshot = _refreshed_since(db, case_id, newest.created_at)
    if snapshot is not None:
        return "done", snapshot.generated_at
    if _failed_since(db, case_id, newest.created_at):
        return "failed", None
    if case_refresh_user(db, case_id) is not None:
        return "running", None
    return None, None
