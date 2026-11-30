import hmac
import logging
import os
from fastapi import APIRouter, Header, HTTPException
from app import models
from app.database import SessionLocal
from app.services.document_jobs import claim, finish, needs_indexing
from app.services.document_indexing import index_document
from app.services.processing_failures import classify_processing_failure
from app.services.processing_log import log_failure, processing_trigger

router = APIRouter(prefix="/internal", tags=["internal"])
logger = logging.getLogger(__name__)


def _process_one():
    with processing_trigger("cron"):
        return _process_next_job()


def _process_next_job():
    with SessionLocal() as db:
        claimed = claim(db)
    if claimed is None:
        return {"status": "idle"}
    job_id, document_id, attempt = claimed
    error = None
    retry = True
    try:
        with SessionLocal() as db:
            document = db.get(models.Document, document_id)
            if document is None:
                raise RuntimeError("Document was deleted")
            if needs_indexing(document):
                index_document(document=document, db=db)
    except Exception as exc:
        error = str(exc) or type(exc).__name__
        # Only transient failures are retried (audit 4.3).
        failure = classify_processing_failure(exc)
        retry = failure.transient
        # The error text stays in the job (last_error); the log gets no message text.
        log_failure(
            logger, exc,
            "Scheduled processing failed for document %s (%s, %s, attempt %s)",
            document_id, "transient" if retry else "permanent", failure.category, attempt,
        )
    with SessionLocal() as db:
        finalized = finish(db, job_id, error, attempt=attempt, retry=retry)
    return {"status": "failed" if error else "processed",
            "document_id": document_id, "finalized": finalized}


def _authorize(authorization: str | None):
    secret = os.getenv("CRON_SECRET") or os.getenv("CASEFLOW_CRON_SECRET", "")
    if len(secret) < 32 or not authorization or not hmac.compare_digest(authorization, f"Bearer {secret}"):
        raise HTTPException(status_code=401, detail="Unauthorized")
    if os.getenv("ENABLE_SERVERLESS_DOCUMENT_PROCESSING", "false").lower() != "true":
        raise HTTPException(status_code=503, detail="Serverless processing disabled")


@router.get("/process-next-document", include_in_schema=False)
def cron_process_next_document(authorization: str | None = Header(default=None)):
    """GET supports Vercel Cron, which supplies Authorization: Bearer CRON_SECRET."""
    _authorize(authorization)
    return _process_one()


@router.post("/process-next-document", include_in_schema=False)
def process_next_document(authorization: str | None = Header(default=None)):
    """Retain existing authenticated POST integrations."""
    _authorize(authorization)
    return _process_one()
