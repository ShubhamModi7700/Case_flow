"""One structured log line per document processing phase (audit "Monitoring").

Phases: download, extraction, ocr, embedding, routing, and total for the
whole indexing run. Each line carries the document id, the phase, the
outcome, the duration and the trigger (worker, cron, sync), plus counts.

Privacy: only ids, fixed words and counts are logged. Never a file name, a
storage path, a warning text, an exception message or document text. The
error of a failed phase is logged as its category from
``processing_failures`` (e.g. ``network``, ``invalid_content``).

The helpers only measure and log; they never change what is processed and
re-raise every exception unchanged.

The same rule holds for every backend log line: ``log_failure`` logs a
caught exception by its type, category and code locations, never by its
message or traceback text. Exception messages can repeat a storage path, a
file name or SQL parameters that contain document or summary text.
"""

from __future__ import annotations

import contextvars
import logging
from contextlib import contextmanager
from dataclasses import dataclass, field
from time import perf_counter
from typing import Any, Iterator

logger = logging.getLogger("caseflow.processing")

# Fields besides document_id, phase, outcome, duration_ms, trigger and error.
# Anything else passed to log_phase is dropped, so no free text can slip in.
ALLOWED_FIELDS = ("bytes", "chunks", "warnings", "calls", "failed_calls", "decision", "auto_assigned")

_trigger: contextvars.ContextVar[str] = contextvars.ContextVar("processing_trigger", default="direct")


def clock() -> float:
    """Seconds from a monotonic clock; tests replace ``perf_counter``."""
    return perf_counter()


@contextmanager
def processing_trigger(name: str) -> Iterator[None]:
    """Label every phase line inside the block with ``trigger=name``."""
    token = _trigger.set(name)
    try:
        yield
    finally:
        _trigger.reset(token)


def failure_category(exc: BaseException) -> str:
    # Imported here: processing_failures imports the AI provider and storage.
    from app.services.processing_failures import classify_processing_failure

    return classify_processing_failure(exc).category


# Modules whose frames count as "our code" for error_location.
_OWN_MODULE_PREFIXES = ("app.", "scripts.", "__main__")


def _frame_names(exc: BaseException) -> list[str]:
    """``module:line function`` per traceback frame; no source text, no locals."""
    names: list[str] = []
    traceback = exc.__traceback__
    while traceback is not None:
        frame = traceback.tb_frame
        module = frame.f_globals.get("__name__", "?")
        names.append(f"{module}:{traceback.tb_lineno} {frame.f_code.co_name}")
        traceback = traceback.tb_next
    return names


def exception_log_fields(exc: BaseException) -> dict[str, Any]:
    """Type, category and code locations of ``exc`` and its chain; never its message."""
    from app.services.processing_failures import _chain

    frames: list[str] = []
    for item in _chain(exc):
        frames.append(f"{type(item).__name__}: {' > '.join(_frame_names(item)) or '-'}")
    every = _frame_names(exc)
    own = [name for name in every if name.startswith(_OWN_MODULE_PREFIXES)]
    return {
        "error_type": type(exc).__name__,
        "error_category": failure_category(exc),
        "error_location": own[-1] if own else (every[-1] if every else "-"),
        "error_frames": frames,
    }


def log_failure(
    target: logging.Logger,
    exc: BaseException,
    message: str,
    *args: Any,
    level: int = logging.ERROR,
    extra: dict[str, Any] | None = None,
) -> None:
    """Log a caught exception without its message or traceback text.

    Type, category and location go into the message as well, because the
    API process prints only the message and drops extra fields.
    """
    fields = exception_log_fields(exc)
    target.log(
        level,
        message + " error_type=%s error_category=%s at=%s",
        *args,
        fields["error_type"],
        fields["error_category"],
        fields["error_location"],
        extra={**(extra or {}), **fields},
        stacklevel=2,  # file and line of the caller, not of this helper
    )


def _format(value: Any) -> str:
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value)


def log_phase(
    document_id: int,
    phase: str,
    *,
    outcome: str,
    started: float | None = None,
    duration_s: float | None = None,
    error: str | None = None,
    **fields: Any,
) -> None:
    """Write one ``document_phase`` line.

    The duration is taken from ``duration_s``, else from ``started`` (a
    ``clock()`` value) until now, else 0 (a skipped phase).
    """
    if duration_s is None:
        duration_s = clock() - started if started is not None else 0.0
    values: dict[str, Any] = {
        "document_id": document_id,
        "phase": phase,
        "outcome": outcome,
        "duration_ms": max(0, round(duration_s * 1000)),
        "trigger": _trigger.get(),
    }
    if error:
        values["error"] = error
    for name in ALLOWED_FIELDS:
        if fields.get(name) is not None:
            values[name] = fields[name]
    message = "document_phase " + " ".join(f"{key}={_format(value)}" for key, value in values.items())
    level = logging.WARNING if outcome == "failed" else logging.INFO
    logger.log(level, message, extra={"processing_phase": values})


@dataclass
class PhaseResult:
    """Set ``outcome`` and ``fields`` inside a ``timed_phase`` block."""

    outcome: str = "ok"
    fields: dict[str, Any] = field(default_factory=dict)


@contextmanager
def timed_phase(document_id: int, phase: str, **fields: Any) -> Iterator[PhaseResult]:
    """Time the block and log it; a raised exception logs ``failed`` and propagates."""
    result = PhaseResult(fields=dict(fields))
    started = clock()
    try:
        yield result
    except Exception as exc:
        log_phase(
            document_id, phase, outcome="failed", started=started,
            error=failure_category(exc), **result.fields,
        )
        raise
    log_phase(document_id, phase, outcome=result.outcome, started=started, **result.fields)


@dataclass
class _OcrTally:
    calls: int = 0
    failed_calls: int = 0
    seconds: float = 0.0


_ocr_tally: contextvars.ContextVar[_OcrTally | None] = contextvars.ContextVar("ocr_tally", default=None)


@contextmanager
def ocr_call() -> Iterator[None]:
    """Count one OCR call and its duration for the surrounding ``collect_ocr``."""
    tally = _ocr_tally.get()
    if tally is None:
        yield
        return
    started = clock()
    failed = False
    try:
        yield
    except Exception:
        failed = True
        raise
    finally:
        tally.calls += 1
        tally.failed_calls += int(failed)
        tally.seconds += clock() - started


@contextmanager
def collect_ocr(document_id: int) -> Iterator[None]:
    """Sum the OCR calls inside the block into one ``ocr`` line, if any ran.

    OCR runs inside extraction, once per batch of a scanned PDF and once per
    image, also in attachments. The line is ``failed`` if any call failed;
    the document may still be indexed (a lost batch makes it Partial).
    """
    tally = _OcrTally()
    token = _ocr_tally.set(tally)
    try:
        yield
    finally:
        _ocr_tally.reset(token)
        if tally.calls:
            log_phase(
                document_id, "ocr",
                outcome="failed" if tally.failed_calls else "ok",
                duration_s=tally.seconds,
                calls=tally.calls, failed_calls=tally.failed_calls,
            )
