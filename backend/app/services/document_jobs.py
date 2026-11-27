from datetime import datetime, timedelta, timezone

from sqlalchemy import and_, or_
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import models

MAX_ATTEMPTS = 3
LEASE_MINUTES = 30
IN_PROGRESS_DOCUMENT_STATUSES = ("Extracting", "Chunking", "Embedding")
LEASE_EXPIRED_DOCUMENT_ERROR = (
    "Die Verarbeitung wurde abgebrochen, weil der letzte Verarbeitungsversuch "
    "nicht rechtzeitig abgeschlossen wurde. Bitte die Verarbeitung erneut starten."
)


def now():
    return datetime.now(timezone.utc)


def needs_indexing(document: models.Document) -> bool:
    """Shared skip rule for the worker and the cron path.

    Already indexed documents (Ready/Partial with Ready embeddings) are not
    re-indexed. A user retry marks embeddings 'Outdated' (see ``enqueue``),
    which forces a full re-download and re-extraction.
    """
    return document.embedding_status != "Ready" or document.processing_status not in {"Ready", "Partial"}


def enqueue(db: Session, document_id: int, *, retry: bool = False) -> bool:
    """Queue a document unless an active job already owns it.

    With ``retry=True`` (user-requested), an already indexed document is
    marked ``embedding_status='Outdated'`` so the worker re-indexes it fully.
    """
    current = now()
    job = (
        db.query(models.DocumentProcessingJob)
        .filter_by(document_id=document_id)
        .with_for_update()
        .first()
    )
    if job:
        if job.status == "Running" and job.lease_until and job.lease_until > current:
            return False
        if not retry and job.status in {"Pending", "Running", "Ready"}:
            return False
        job.status = "Pending"
        job.attempts = 0
        job.available_at = current
        job.lease_until = None
        job.last_error = None
        job.updated_at = current
    else:
        db.add(
            models.DocumentProcessingJob(
                document_id=document_id,
                status="Pending",
                available_at=current,
                updated_at=current,
            )
        )
    if retry:
        (
            db.query(models.Document)
            .filter(
                models.Document.id == document_id,
                models.Document.embedding_status == "Ready",
            )
            .update({models.Document.embedding_status: "Outdated"}, synchronize_session=False)
        )
    db.flush()
    return True


def claim(db: Session):
    """Claim one eligible job and expire exhausted, abandoned claims.

    Returns (job_id, document_id, attempt_number), or None.
    """
    current = now()

    expired = (
        db.query(models.DocumentProcessingJob)
        .filter(
            models.DocumentProcessingJob.status == "Running",
            models.DocumentProcessingJob.attempts >= MAX_ATTEMPTS,
            models.DocumentProcessingJob.lease_until.isnot(None),
            models.DocumentProcessingJob.lease_until <= current,
        )
        .with_for_update(skip_locked=True)
        .all()
    )
    for expired_job in expired:
        expired_job.status = "Failed"
        expired_job.lease_until = None
        expired_job.updated_at = current
        expired_job.last_error = "Processing lease expired after the final allowed attempt"
    if expired:
        # Same transaction: a document left mid-processing becomes Failed and
        # retryable. Documents that finished indexing keep their result.
        (
            db.query(models.Document)
            .filter(
                models.Document.id.in_([job.document_id for job in expired]),
                models.Document.processing_status.in_(IN_PROGRESS_DOCUMENT_STATUSES),
            )
            .update(
                {
                    models.Document.processing_status: "Failed",
                    models.Document.embedding_status: "Failed",
                    models.Document.processing_error: LEASE_EXPIRED_DOCUMENT_ERROR,
                },
                synchronize_session=False,
            )
        )
        db.flush()

    job = (
        db.query(models.DocumentProcessingJob)
        .filter(models.DocumentProcessingJob.attempts < MAX_ATTEMPTS)
        .filter(
            or_(
                and_(
                    models.DocumentProcessingJob.status == "Pending",
                    models.DocumentProcessingJob.available_at <= current,
                ),
                and_(
                    models.DocumentProcessingJob.status == "Running",
                    models.DocumentProcessingJob.lease_until.isnot(None),
                    models.DocumentProcessingJob.lease_until <= current,
                ),
            )
        )
        .order_by(
            models.DocumentProcessingJob.available_at,
            models.DocumentProcessingJob.id,
        )
        .with_for_update(skip_locked=True)
        .first()
    )
    if job is None:
        db.commit()
        return None

    job.status = "Running"
    job.attempts += 1
    job.lease_until = current + timedelta(minutes=LEASE_MINUTES)
    job.updated_at = current
    result = (job.id, job.document_id, job.attempts)
    db.commit()
    return result


def acquire_lease(db: Session, document_id: int):
    """Take the document's job lease for a synchronous (in-request) indexing run.

    The lease is the per-document mutex shared with ``claim()``: it is stored
    data, so it survives the several commits inside ``index_document`` (a row
    lock or transaction-level advisory lock would not). Returns
    (job_id, attempt) or None while another run holds a valid lease. The
    caller must release it with ``finish(..., attempt=attempt)``.
    """
    current = now()
    job = (
        db.query(models.DocumentProcessingJob)
        .filter_by(document_id=document_id)
        .with_for_update()
        .first()
    )
    if job is None:
        job = models.DocumentProcessingJob(
            document_id=document_id,
            status="Running",
            attempts=1,
            available_at=current,
            lease_until=current + timedelta(minutes=LEASE_MINUTES),
            updated_at=current,
        )
        db.add(job)
        try:
            # A concurrent insert collides on unique(document_id).
            db.flush()
        except IntegrityError:
            db.rollback()
            return None
    else:
        if job.status == "Running" and job.lease_until and job.lease_until > current:
            db.rollback()
            return None
        job.status = "Running"
        # New fencing token: a stale holder can no longer finish/renew.
        job.attempts += 1
        job.lease_until = current + timedelta(minutes=LEASE_MINUTES)
        job.last_error = None
        job.updated_at = current
    result = (job.id, job.attempts)
    db.commit()
    return result


def finish(
    db: Session, job_id: int, error: str | None, *, attempt: int, retry: bool = True
) -> bool:
    """Finalize only a current, unexpired claim; reject stale workers.

    ``retry=False`` marks a failed job Failed at once instead of scheduling a
    background retry. Synchronous runs pass it (the user already got the
    error), and so do the worker and cron runners for a permanent failure
    (audit 4.3, ``processing_failures.classify_processing_failure``). Only
    transient failures use MAX_ATTEMPTS and the 2/4-minute backoff.
    """
    job = (
        db.query(models.DocumentProcessingJob)
        .filter_by(id=job_id)
        .with_for_update()
        .first()
    )
    current = now()
    if (
        job is None
        or job.status != "Running"
        or job.attempts != attempt
        or job.lease_until is None
        or job.lease_until <= current
    ):
        db.rollback()
        return False

    job.lease_until = None
    job.updated_at = current
    if error:
        job.last_error = error[:4000]
        if not retry or job.attempts >= MAX_ATTEMPTS:
            job.status = "Failed"
        else:
            job.status = "Pending"
            job.available_at = current + timedelta(
                minutes=min(30, 2 ** job.attempts)
            )
    else:
        job.status = "Ready"
        job.last_error = None
    db.commit()
    return True


def renew_lease(db: Session, job_id: int, *, attempt: int) -> bool:
    """Extend a running claim only if this exact attempt still owns it."""
    current = now()
    updated = (
        db.query(models.DocumentProcessingJob)
        .filter(
            models.DocumentProcessingJob.id == job_id,
            models.DocumentProcessingJob.status == "Running",
            models.DocumentProcessingJob.attempts == attempt,
            models.DocumentProcessingJob.lease_until > current,
        )
        .update(
            {
                models.DocumentProcessingJob.lease_until: current + timedelta(minutes=LEASE_MINUTES),
                models.DocumentProcessingJob.updated_at: current,
            },
            synchronize_session=False,
        )
    )
    db.commit()
    return updated == 1
