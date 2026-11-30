"""Read-only report on document processing for managers (audit "Monitoring").

Everything comes from existing columns; nothing is written. Limits:

* Partial and Failed rates use the documents' **current** status. A document
  that failed and was then retried successfully counts as Ready; rates per
  processing run would need new storage.
* The turnaround is ``processed_at - uploaded_at``: it includes the queue
  wait, and after a retry or re-processing it runs from the original upload.
  Failed documents have no ``processed_at``.
* The run time of one processing run and the time per phase cannot be
  derived (the job's start is not stored); they are in the phase log lines
  (``services/processing_log.py``).
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta

from sqlalchemy import and_, case, func, or_
from sqlalchemy.orm import Session

from app import models, schemas
from app.services import document_jobs

DOCUMENT_STATUSES = ("Uploaded", "Extracting", "Chunking", "Embedding", "Ready", "Partial", "Failed")
FINISHED_STATUSES = ("Ready", "Partial", "Failed")
JOB_STATUSES = ("Pending", "Running", "Ready", "Failed")
RATE_WINDOWS_DAYS = (7, 30)
TURNAROUND_DAYS = 30
STUCK_ITEM_LIMIT = 100


def _counts(rows) -> dict[str, int]:
    return {status: int(count) for status, count in rows}


def _zero_filled(counts: dict[str, int], known: tuple[str, ...]) -> dict[str, int]:
    result = {status: counts.get(status, 0) for status in known}
    # Unexpected values stay visible instead of disappearing.
    result.update({status: count for status, count in counts.items() if status not in result})
    return result


def _rate(part: int, whole: int) -> float | None:
    return round(part / whole, 4) if whole else None


def _rate_window(db: Session, now: datetime, days: int) -> schemas.ProcessingRateWindow:
    counts = _counts(
        db.query(models.Document.processing_status, func.count(models.Document.id))
        .filter(models.Document.uploaded_at >= now - timedelta(days=days))
        .group_by(models.Document.processing_status)
        .all()
    )
    uploaded = sum(counts.values())
    finished = sum(counts.get(status, 0) for status in FINISHED_STATUSES)
    partial = counts.get("Partial", 0)
    failed = counts.get("Failed", 0)
    return schemas.ProcessingRateWindow(
        days=days,
        uploaded=uploaded,
        finished=finished,
        in_progress=uploaded - finished,
        partial=partial,
        failed=failed,
        partial_rate=_rate(partial, finished),
        failed_rate=_rate(failed, finished),
    )


def _nearest_rank(sorted_values: list[float], fraction: float) -> int | None:
    if not sorted_values:
        return None
    index = max(0, math.ceil(fraction * len(sorted_values)) - 1)
    return round(sorted_values[index])


def _turnaround(db: Session, now: datetime) -> schemas.ProcessingTurnaround:
    rows = (
        db.query(models.Document.uploaded_at, models.Document.processed_at)
        .filter(
            models.Document.processing_status.in_(("Ready", "Partial")),
            models.Document.processed_at.isnot(None),
            models.Document.processed_at >= now - timedelta(days=TURNAROUND_DAYS),
        )
        .all()
    )
    seconds = sorted(
        max(0.0, (processed_at - uploaded_at).total_seconds())
        for uploaded_at, processed_at in rows
        if uploaded_at is not None
    )
    return schemas.ProcessingTurnaround(
        days=TURNAROUND_DAYS,
        count=len(seconds),
        median_seconds=_nearest_rank(seconds, 0.5),
        p90_seconds=_nearest_rank(seconds, 0.9),
    )


def _stuck_jobs(db: Session, now: datetime, waiting_minutes: int) -> schemas.StuckProcessingJobs:
    job = models.DocumentProcessingJob
    lease_expired = and_(job.status == "Running", job.lease_until.isnot(None), job.lease_until <= now)
    waiting = and_(job.status == "Pending", job.available_at <= now - timedelta(minutes=waiting_minutes))
    stuck = or_(lease_expired, waiting)
    since = case((job.status == "Running", job.lease_until), else_=job.available_at)

    total = db.query(func.count(job.id)).filter(stuck).scalar() or 0
    rows = (
        db.query(job, models.Document.case_id)
        .outerjoin(models.Document, models.Document.id == job.document_id)
        .filter(stuck)
        .order_by(since, job.id)
        .limit(STUCK_ITEM_LIMIT)
        .all()
    )
    items = []
    for stuck_job, case_id in rows:
        is_lease = stuck_job.status == "Running"
        started = stuck_job.lease_until if is_lease else stuck_job.available_at
        items.append(
            schemas.StuckProcessingJob(
                job_id=stuck_job.id,
                document_id=stuck_job.document_id,
                case_id=case_id,
                reason="lease_expired" if is_lease else "waiting",
                status=stuck_job.status,
                attempts=stuck_job.attempts,
                since=started,
                minutes=max(0, int((now - started).total_seconds() // 60)),
            )
        )
    return schemas.StuckProcessingJobs(
        waiting_threshold_minutes=waiting_minutes,
        lease_minutes=document_jobs.LEASE_MINUTES,
        total=int(total),
        items=items,
    )


def build_processing_report(db: Session, *, waiting_minutes: int) -> schemas.DocumentProcessingMonitoring:
    now = document_jobs.now()
    documents_by_status = _counts(
        db.query(models.Document.processing_status, func.count(models.Document.id))
        .group_by(models.Document.processing_status)
        .all()
    )
    jobs_by_status = _counts(
        db.query(models.DocumentProcessingJob.status, func.count(models.DocumentProcessingJob.id))
        .group_by(models.DocumentProcessingJob.status)
        .all()
    )
    return schemas.DocumentProcessingMonitoring(
        generated_at=now,
        documents_by_status=_zero_filled(documents_by_status, DOCUMENT_STATUSES),
        jobs_by_status=_zero_filled(jobs_by_status, JOB_STATUSES),
        rates=[_rate_window(db, now, days) for days in RATE_WINDOWS_DAYS],
        stuck_jobs=_stuck_jobs(db, now, waiting_minutes),
        turnaround=_turnaround(db, now),
    )
