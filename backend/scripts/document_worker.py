import argparse
import logging
import time
import threading
import signal
import json
import re
import unicodedata
from uuid import uuid4
from app import models
from app.database import SessionLocal
from app.services.document_indexing import index_document
from app.services.document_jobs import claim, finish, needs_indexing, renew_lease
from app.services import auto_analysis, case_intelligence
from app.services.case_access import require_case_edit
from app.services.document_roles import is_draft
from app.services.processing_failures import classify_processing_failure
from app.services.processing_log import clock, failure_category, log_failure, log_phase, processing_trigger

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("caseflow.worker")
shutdown_requested = threading.Event()


def _request_shutdown(signum, frame):
    log.info("Shutdown requested (signal=%s); finishing current job", signum)
    shutdown_requested.set()



def _heartbeat(job_id: int, attempt: int, stop: threading.Event) -> None:
    """Renew using a separate DB session; never share the indexing session."""
    while not stop.wait(5 * 60):
        try:
            with SessionLocal() as db:
                if not renew_lease(db, job_id, attempt=attempt):
                    log.warning("Worker lease lost: job=%s attempt=%s", job_id, attempt)
                    return
        except Exception:
            log.exception("Failed to renew lease: job=%s", job_id)


AUTO_ASSIGN_CONFIDENCE = 0.95
AUTO_ASSIGN_SIMILARITY = 0.85
AUTO_ASSIGN_MARGIN = 0.08


def _normalized_words(value: str) -> set[str]:
    """Normalize umlauts/punctuation for conservative case-title corroboration."""
    value = unicodedata.normalize("NFKD", value.casefold())
    value = "".join(char for char in value if not unicodedata.combining(char))
    return set(re.findall(r"[a-z0-9]{4,}", value))


def _has_case_specific_evidence(document_text: str, title: str) -> bool:
    """Require a distinctive case-title term in the document, not similarity alone.

    Short generic words do not qualify. This is deliberately a high-precision
    automatic-assignment gate; otherwise the suggestion stays for human review.
    """
    ignored = {"projekt", "vertrag", "kunde", "fall", "sache", "vorgang",
               "rechnung", "dokument", "angebot", "unternehmen", "service",
               "strom", "versorgung", "stromversorgung", "betreff", "anfrage"}
    title_words = {word for word in _normalized_words(title) if word not in ignored}
    return bool(title_words and title_words.intersection(_normalized_words(document_text)))


def _auto_assignment_candidate(suggestion, candidates, document_text=None):
    if suggestion.decision != "existing_case" or suggestion.suggested_case_id is None:
        return None
    if suggestion.confidence < AUTO_ASSIGN_CONFIDENCE:
        return None
    ranked = sorted((c for c in candidates if c.similarity is not None),
                    key=lambda c: c.similarity, reverse=True)
    if not ranked or ranked[0].case_id != suggestion.suggested_case_id:
        return None
    if ranked[0].similarity < AUTO_ASSIGN_SIMILARITY:
        return None
    if document_text is not None and not _has_case_specific_evidence(document_text, ranked[0].title):
        return None
    if len(ranked) > 1 and ranked[0].similarity - ranked[1].similarity < AUTO_ASSIGN_MARGIN:
        return None
    return suggestion.suggested_case_id


def _analyze_document(document_id: int, job_id: int, attempt: int) -> None:
    """Automatic document analysis after indexing; never fails the job.

    Runs the analysis of the "KI analysieren" button once per text version
    for an indexed evidence document of a case, as the upload owner. A
    failure is stored as a Failed marker (no text) and logged without text.
    """
    started = None
    case_id = None
    try:
        with SessionLocal() as db:
            document = db.get(models.Document, document_id)
            if document is None or document.case_id is None:
                return  # no case: nothing to analyse for (no phase line)
            if is_draft(document) or document.embedding_status != "Ready":
                log_phase(document_id, "analysis", outcome="skipped")
                return
            case_id = document.case_id
            fingerprint = auto_analysis.text_fingerprint(db, document_id)
            owner = auto_analysis.upload_owner(db, document_id)
            if (
                fingerprint is None
                or not auto_analysis.may_run_for_case(db, owner, case_id)
                or auto_analysis.has_current_analysis(db, document, fingerprint)
            ):
                log_phase(document_id, "analysis", outcome="skipped")
                return
            from app.routes.ai import run_document_analysis

            started = clock()
            try:
                run_document_analysis(db, document, owner, trigger=auto_analysis.WORKER_TRIGGER)
            except Exception as exc:
                db.rollback()
                auto_analysis.record_failed_analysis(
                    db, document_id=document_id, case_id=case_id, user_id=owner.id,
                    fingerprint=fingerprint, category=failure_category(exc),
                )
                raise
            log_phase(document_id, "analysis", outcome="ok", started=started)
    except Exception as exc:
        log_phase(document_id, "analysis", outcome="failed", started=started, error=failure_category(exc))
        log_failure(
            log, exc,
            "Non-fatal document analysis failed: document=%s job=%s attempt=%s case=%s",
            document_id, job_id, attempt, case_id,
        )


def _refresh_related_cases(document_id: int, job_id: int, attempt: int, *, job_done: bool) -> None:
    """Refresh each related case once its last pending document is done.

    Debounce: a case is refreshed only when a refresh is due and no other
    job is pending or running for it (services/auto_analysis.py). A batch of
    20 uploads into one case therefore leads to one refresh, after the last
    document. Never fails the job.
    """
    try:
        with SessionLocal() as db:
            case_ids, batch_document_ids = auto_analysis.related_cases(db, document_id)
    except Exception as exc:
        log_failure(
            log, exc,
            "Non-fatal case refresh check failed: document=%s job=%s attempt=%s",
            document_id, job_id, attempt,
        )
        return
    for case_id in sorted(case_ids):
        _refresh_case(case_id, batch_document_ids, job_id, attempt, exclude_job_id=job_id if job_done else None)


def _refresh_case(case_id: int, batch_document_ids: list[int], job_id: int, attempt: int, *, exclude_job_id) -> None:
    stage = "check"
    try:
        with SessionLocal() as db:
            user = auto_analysis.case_refresh_user(db, case_id)
            if user is None or not auto_analysis.case_is_quiet(db, case_id, batch_document_ids, exclude_job_id):
                return
            case = db.get(models.Case, case_id)
            if case is None:
                return
            log.info("Automatic case refresh started: case=%s job=%s attempt=%s", case_id, job_id, attempt)
            # Each part is non-fatal on its own. A failed intelligence query is
            # recorded (ai_queries) and stops further automatic repeats.
            stage = "intelligence"
            try:
                case_intelligence.build_case_intelligence(db=db, user=user, case=case, force_refresh=True)
            except Exception as exc:
                db.rollback()
                log_failure(
                    log, exc,
                    "Non-fatal case refresh failed: case=%s job=%s attempt=%s stage=%s",
                    case_id, job_id, attempt, stage,
                )
            stage = "summary"
            from app.routes.ai import _create_management_summary_record

            _create_management_summary_record(
                case=db.get(models.Case, case_id), db=db, user=user, generated_by=user.id,
            )
            log.info("Automatic case refresh finished: case=%s job=%s attempt=%s", case_id, job_id, attempt)
    except Exception as exc:
        log_failure(
            log, exc,
            "Non-fatal case refresh failed: case=%s job=%s attempt=%s stage=%s",
            case_id, job_id, attempt, stage,
        )


def run_once() -> bool:
    with processing_trigger("worker"):
        return _run_once()


def _run_once() -> bool:
    with SessionLocal() as db:
        claimed = claim(db)
    if claimed is None:
        return False
    job_id, document_id, attempt = claimed
    error = None
    retry = True
    stop = threading.Event()
    heartbeat = threading.Thread(target=_heartbeat, args=(job_id, attempt, stop), daemon=True)
    heartbeat.start()
    try:
        with SessionLocal() as db:
            document = db.get(models.Document, document_id)
            if document is None:
                raise RuntimeError("Document was deleted")
            if needs_indexing(document):
                index_document(document=document, db=db)
        # Context for the non-fatal failure log below (audit finding 4.7).
        stage = "load"
        suggested_case_id = None
        routing_started = None
        try:
            with SessionLocal() as db:
                document = db.get(models.Document, document_id)
                if document is not None and document.case_id is None and document.embedding_status == "Ready":
                    existing = db.query(models.DocumentCaseRoutingEvent.id).filter(
                        models.DocumentCaseRoutingEvent.document_id == document_id,
                        models.DocumentCaseRoutingEvent.event_type == "suggestion",
                    ).first()
                    if existing is None:
                        batch_item = db.query(models.DocumentUploadBatchItem).filter(
                            models.DocumentUploadBatchItem.document_id == document_id
                        ).first()
                        batch = db.get(models.DocumentUploadBatch, batch_item.batch_id) if batch_item else None
                        owner = db.get(models.User, batch.owner_id) if batch else None
                        if owner is None or not owner.is_active:
                            log.info("Skipping case suggestion without an active upload owner: document=%s", document_id)
                            log_phase(document_id, "routing", outcome="skipped")
                        else:
                            from app.services.document_case_routing import suggest_for_indexed_document
                            stage = "suggest"
                            routing_started = clock()
                            auto_assigned = False
                            suggestion, candidates = suggest_for_indexed_document(document=document, db=db, user=owner)
                            suggested_case_id = suggestion.suggested_case_id
                            stage = "record_suggestion"
                            db.add(models.DocumentCaseRoutingEvent(
                                id=str(uuid4()), document_id=document_id, actor_id=owner.id,
                                event_type="suggestion", decision=suggestion.decision,
                                suggested_case_id=suggestion.suggested_case_id,
                                confidence=suggestion.confidence, reason=suggestion.reason,
                                details=json.dumps({
                                    "candidates": [candidate.model_dump() for candidate in candidates],
                                    "new_case": suggestion.new_case.model_dump(mode="json") if suggestion.new_case else None,
                                    "generated_by": "document_worker",
                                }, ensure_ascii=False, default=str),
                            ))
                            db.commit()
                            stage = "auto_assign"
                            document_text = "\n".join(
                                row[0] for row in db.query(models.DocumentChunk.content)
                                .filter(models.DocumentChunk.document_id == document_id)
                                .order_by(models.DocumentChunk.chunk_index).all()
                            )
                            case_id = _auto_assignment_candidate(suggestion, candidates, document_text)
                            if case_id is not None:
                                try:
                                    require_case_edit(db, owner, case_id)
                                    changed = db.query(models.Document).filter(
                                        models.Document.id == document_id,
                                        models.Document.case_id.is_(None),
                                    ).update({"case_id": case_id}, synchronize_session=False)
                                    if changed:
                                        db.query(models.DocumentChunk).filter(
                                            models.DocumentChunk.document_id == document_id
                                        ).update({"case_id": case_id}, synchronize_session=False)
                                        db.add(models.DocumentCaseRoutingEvent(
                                            id=str(uuid4()), document_id=document_id, actor_id=owner.id,
                                            event_type="auto_assignment", decision="assign_existing",
                                            suggested_case_id=case_id, assigned_case_id=case_id,
                                            confidence=suggestion.confidence,
                                            reason="Automatische Zuordnung nach strengen Konfidenz- und Ähnlichkeitsprüfungen.",
                                            details=json.dumps({"generated_by": "document_worker", "similarity": next((c.similarity for c in candidates if c.case_id == case_id), None)}),
                                        ))
                                        db.commit()
                                        auto_assigned = True
                                        log.info("Automatically assigned document=%s case=%s", document_id, case_id)
                                except Exception:
                                    db.rollback()
                                    log.exception("Automatic assignment skipped: document=%s case=%s", document_id, case_id)
                            log.info("Case suggestion prepared: document=%s decision=%s", document_id, suggestion.decision)
                            log_phase(
                                document_id, "routing", outcome="ok", started=routing_started,
                                decision=suggestion.decision, auto_assigned=auto_assigned,
                            )
        except Exception as exc:
            if routing_started is not None:
                log_phase(
                    document_id, "routing", outcome="failed", started=routing_started,
                    error=failure_category(exc),
                )
            log_failure(
                log, exc,
                "Non-fatal case suggestion failed: document=%s job=%s attempt=%s stage=%s suggested_case=%s",
                document_id, job_id, attempt, stage, suggested_case_id,
            )
        _analyze_document(document_id, job_id, attempt)
        log.info("Processed document %s", document_id)
        _refresh_related_cases(document_id, job_id, attempt, job_done=True)
    except Exception as exc:
        error = str(exc) or type(exc).__name__
        # Only transient failures are retried (audit 4.3).
        failure = classify_processing_failure(exc)
        retry = failure.transient
        # The error text stays in the job (last_error); the log gets no message text.
        log_failure(
            log, exc,
            "Processing document %s failed (%s, %s, attempt %s)",
            document_id, "transient" if retry else "permanent", failure.category, attempt,
        )
        # The last document of a batch may fail; its case is still refreshed.
        # A job that will be retried still counts as unfinished.
        _refresh_related_cases(document_id, job_id, attempt, job_done=not retry)
    finally:
        stop.set()
        heartbeat.join(timeout=5)
    with SessionLocal() as db:
        if not finish(db, job_id, error, attempt=attempt, retry=retry):
            log.warning("Stale job completion ignored: job=%s attempt=%s", job_id, attempt)
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--loop", action="store_true")
    parser.add_argument("--poll-seconds", type=int, default=10)
    args = parser.parse_args()
    if threading.current_thread() is threading.main_thread():
        signal.signal(signal.SIGTERM, _request_shutdown)
        signal.signal(signal.SIGINT, _request_shutdown)
    log.info("Document worker started (loop=%s, poll=%ss)", args.loop, args.poll_seconds)
    while not shutdown_requested.is_set():
        try:
            did_work = run_once()
        except Exception as exc:
            log_failure(log, exc, "Worker iteration failed; will retry")
            did_work = False
            if not args.loop:
                raise
        if not args.loop:
            break
        if not did_work:
            shutdown_requested.wait(timeout=max(1, args.poll_seconds))


if __name__ == "__main__":
    main()
