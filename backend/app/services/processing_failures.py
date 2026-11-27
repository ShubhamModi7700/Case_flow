"""Classify document processing failures as transient or permanent (audit 4.3).

Only transient failures (network, timeout, rate limit, server errors) are
worth a background retry. Everything else fails at once: repeating a
deterministic failure would repeat the download, the extraction and, for a
scanned PDF, every paid OCR call.

Transient is an allow-list; an unknown error is permanent. The user can still
restart a failed document with "Verarbeitung wiederholen".

The exception chain is followed through ``__cause__`` and ``__context__``
because pdf_vision and image_vision wrap OpenAI errors in a plain
RuntimeError ("Keine Verbindung zum OpenAI-Dienst.", "OpenAI-Ratenlimit
erreicht."). The first exception in the chain that matches a rule decides.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Iterator

import httpx
import openai
import pydantic
from sqlalchemy import exc as sa_exc

from app.errors import ConfigurationError
from app.services.ai_provider import IncompleteAIResponseError
from app.storage import StorageDownloadError

CONFIGURATION_MESSAGE = (
    "Die Dokumentverarbeitung ist nicht vollständig eingerichtet. "
    "Bitte die Administration informieren."
)
UNREADABLE_FILE_MESSAGE = (
    "Die Datei ist beschädigt, verschlüsselt oder hat ein ungültiges Format "
    "und konnte nicht gelesen werden."
)
AI_REQUEST_REJECTED_MESSAGE = "Die KI-Schnittstelle hat die Anfrage abgelehnt."
AI_ANSWER_UNREADABLE_MESSAGE = "Die KI-Antwort konnte nicht gelesen werden."
STORAGE_MESSAGE = (
    "Die Originaldatei konnte nicht aus dem Speicher geladen werden (HTTP {status})."
)

# HTTP statuses a later attempt can overcome; the OpenAI SDK retries the same.
_TRANSIENT_STATUSES = frozenset({408, 409, 429})
# Wrong key, missing permission or unknown model: a setting, not the document.
_CONFIGURATION_STATUSES = frozenset({401, 403, 404})
# File parsers: an exception raised inside them means the file is unreadable.
_PARSER_PACKAGES = frozenset({"pypdf", "docx", "openpyxl", "extract_msg", "olefile"})


@dataclass(frozen=True)
class ProcessingFailure:
    transient: bool
    category: str
    # German text for documents.processing_error. The technical text stays
    # in the job's last_error and in the log.
    message: str


def _chain(exc: BaseException) -> Iterator[BaseException]:
    seen: set[int] = set()
    current: BaseException | None = exc
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        yield current
        if current.__cause__ is not None:
            current = current.__cause__
        elif current.__suppress_context__:
            current = None
        else:
            current = current.__context__


def _is_transient_status(status: int) -> bool:
    return status in _TRANSIENT_STATUSES or status >= 500


def _raised_in_parser(exc: BaseException) -> bool:
    traceback = exc.__traceback__
    while traceback is not None:
        module = traceback.tb_frame.f_globals.get("__name__", "")
        if module.split(".", 1)[0] in _PARSER_PACKAGES:
            return True
        traceback = traceback.tb_next
    return False


def _match(exc: BaseException, own_message: str) -> ProcessingFailure | None:
    def transient(category: str) -> ProcessingFailure:
        return ProcessingFailure(True, category, own_message)

    def permanent(category: str, message: str | None = None) -> ProcessingFailure:
        return ProcessingFailure(False, category, message or own_message)

    if isinstance(exc, IncompleteAIResponseError):
        return permanent("incomplete_ai_answer")
    if isinstance(exc, ConfigurationError):
        return permanent("configuration", CONFIGURATION_MESSAGE)
    if isinstance(exc, StorageDownloadError):
        if _is_transient_status(exc.status_code):
            return transient("storage_unavailable")
        return permanent("storage", STORAGE_MESSAGE.format(status=exc.status_code))
    if isinstance(exc, openai.APIConnectionError):  # includes APITimeoutError
        return transient("network")
    if isinstance(exc, openai.APIStatusError):
        if exc.status_code == 429 and getattr(exc, "code", None) == "insufficient_quota":
            # Exhausted quota does not clear within the retry window.
            return permanent("configuration", CONFIGURATION_MESSAGE)
        if exc.status_code == 429:
            return transient("rate_limit")
        if _is_transient_status(exc.status_code):
            return transient("server_error")
        if exc.status_code in _CONFIGURATION_STATUSES:
            return permanent("configuration", CONFIGURATION_MESSAGE)
        return permanent("ai_request_rejected", AI_REQUEST_REJECTED_MESSAGE)
    if isinstance(exc, (openai.APIResponseValidationError, pydantic.ValidationError)):
        return permanent("ai_answer_unreadable", AI_ANSWER_UNREADABLE_MESSAGE)
    if isinstance(exc, (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError)):
        return transient("network")
    if isinstance(
        exc, (sa_exc.OperationalError, sa_exc.InterfaceError, sa_exc.DisconnectionError)
    ):
        return transient("database")
    if isinstance(exc, sa_exc.SQLAlchemyError):
        return permanent("database")
    if isinstance(exc, (ConnectionError, TimeoutError)):
        return transient("network")
    if _raised_in_parser(exc):
        return permanent("unreadable_file", UNREADABLE_FILE_MESSAGE)
    if isinstance(exc, ValueError):
        # Own extraction and indexing errors, already German.
        return permanent("invalid_content")
    return None


def classify_processing_failure(exc: BaseException) -> ProcessingFailure:
    """Return whether ``exc`` is worth a background retry, and its German text."""
    own_message = str(exc) or type(exc).__name__
    for link in _chain(exc):
        failure = _match(link, own_message)
        if failure is not None:
            return failure
    return ProcessingFailure(False, "unknown", own_message)
