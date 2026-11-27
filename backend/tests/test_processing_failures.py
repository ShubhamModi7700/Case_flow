"""Unit tests for the failure classification of audit finding 4.3.

One case per row of the exception table in the plan: every exception that
can reach the job runner, its class (transient or permanent) and the German
message for documents.processing_error. Where possible the exception is
produced by the real raise site (pdf_vision wrapping, file parsers, provider
configuration), so a change there shows up here.

No network: OpenAI and storage are never called.
"""

from io import BytesIO
from types import SimpleNamespace

import httpx
import openai
import pytest
from sqlalchemy import exc as sa_exc

from app import storage
from app.errors import ConfigurationError, ConfigurationValueError
from app.services import ai_provider, pdf_vision
from app.services.ai_provider import IncompleteAIResponseError, OpenAIProvider
from app.services.document_extraction import extract_document
from app.services.pdf_vision import VisionPdfExtraction
from app.services.processing_failures import (
    AI_ANSWER_UNREADABLE_MESSAGE,
    AI_REQUEST_REJECTED_MESSAGE,
    CONFIGURATION_MESSAGE,
    UNREADABLE_FILE_MESSAGE,
    classify_processing_failure,
)
from app.storage import StorageDownloadError

REQUEST = httpx.Request("POST", "https://api.openai.test/v1/responses")
KEEP = object()  # the document message is str(exc), unchanged


def _caught(action):
    try:
        action()
    except BaseException as exc:  # noqa: BLE001 - the exception is the result
        return exc
    raise AssertionError("expected an exception")


def _status_error(status, *, code=None):
    body = {"code": code} if code else None
    return openai.APIStatusError(
        f"HTTP {status}", response=httpx.Response(status, request=REQUEST), body=body
    )


def _rate_limit(code=None):
    body = {"code": code} if code else None
    return openai.RateLimitError(
        "Rate limit", response=httpx.Response(429, request=REQUEST), body=body
    )


def _through_pdf_vision(monkeypatch, outcome):
    """Run the real pdf_vision call with a provider that raises or answers."""

    class Provider:
        def analysis_model(self):
            return "test-model"

        def structured_parse(self, **kwargs):
            if isinstance(outcome, BaseException):
                raise outcome
            return outcome

    monkeypatch.setattr(pdf_vision, "get_ai_provider", lambda: Provider())
    monkeypatch.setattr(pdf_vision, "time", SimpleNamespace(sleep=lambda seconds: None))
    return _caught(lambda: pdf_vision.extract_scanned_pdf_with_openai(b"%PDF-1.4", page_count=1))


def _storage_not_configured(monkeypatch):
    monkeypatch.setattr(storage, "SUPABASE_URL", "")
    return _caught(storage._require_configuration)


def _provider_without_key(monkeypatch):
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    return _caught(OpenAIProvider)


def _dimensions_not_numeric(monkeypatch):
    monkeypatch.setenv("OPENAI_EMBEDDING_DIMENSIONS", "viele")
    return _caught(OpenAIProvider().embedding_dimensions)


def _invalid_reasoning_effort(monkeypatch):
    monkeypatch.setenv("OPENAI_REASONING_EFFORT", "maximal")
    provider = OpenAIProvider()
    return _caught(lambda: provider.structured_parse(input=[], text_format=VisionPdfExtraction))


def _invalid_vision_timeout(monkeypatch):
    monkeypatch.setenv("OPENAI_VISION_TIMEOUT_SECONDS", "0")
    return _caught(OpenAIProvider)


def _unsupported_provider(monkeypatch):
    monkeypatch.setenv("AI_PROVIDER", "anderer")
    ai_provider.get_ai_provider.cache_clear()
    try:
        return _caught(ai_provider.get_ai_provider)
    finally:
        ai_provider.get_ai_provider.cache_clear()


def _corrupt(file_name):
    return lambda monkeypatch: _caught(
        lambda: extract_document(file_name=file_name, content=b"kaputt " * 40)
    )


def _incomplete_from_body(monkeypatch):
    return _caught(lambda: ai_provider._raise_if_unfinished(
        {"status": "incomplete", "incomplete_details": {"reason": "max_output_tokens"}}
    ))


CASES = {
    # 1-2 database
    "db_connection_lost": (
        lambda m: sa_exc.OperationalError("SELECT 1", {}, Exception("server closed the connection")),
        True, KEEP),
    "db_interface": (lambda m: sa_exc.InterfaceError("SELECT 1", {}, Exception("closed")), True, KEEP),
    "db_integrity": (lambda m: sa_exc.IntegrityError("INSERT", {}, Exception("duplicate")), False, KEEP),
    "db_data": (lambda m: sa_exc.DataError("INSERT", {}, Exception("value too long")), False, KEEP),
    # 3 runner
    "document_deleted": (lambda m: RuntimeError("Document was deleted"), False, KEEP),
    # 4-6 storage
    "storage_not_configured": (_storage_not_configured, False, CONFIGURATION_MESSAGE),
    "storage_read_timeout": (lambda m: httpx.ReadTimeout("timed out", request=REQUEST), True, KEEP),
    "storage_connect_error": (lambda m: httpx.ConnectError("refused", request=REQUEST), True, KEEP),
    "storage_protocol_error": (
        lambda m: httpx.RemoteProtocolError("peer closed", request=REQUEST), True, KEEP),
    "builtin_connection_reset": (lambda m: ConnectionResetError("reset"), True, KEEP),
    "builtin_timeout": (lambda m: TimeoutError("timed out"), True, KEEP),
    "storage_503": (lambda m: StorageDownloadError("failed (503)", status_code=503), True, KEEP),
    "storage_429": (lambda m: StorageDownloadError("failed (429)", status_code=429), True, KEEP),
    "storage_408": (lambda m: StorageDownloadError("failed (408)", status_code=408), True, KEEP),
    "storage_404": (
        lambda m: StorageDownloadError("failed (404)", status_code=404), False,
        "Die Originaldatei konnte nicht aus dem Speicher geladen werden (HTTP 404)."),
    "storage_400": (
        lambda m: StorageDownloadError("failed (400)", status_code=400), False,
        "Die Originaldatei konnte nicht aus dem Speicher geladen werden (HTTP 400)."),
    "storage_401": (
        lambda m: StorageDownloadError("failed (401)", status_code=401), False,
        "Die Originaldatei konnte nicht aus dem Speicher geladen werden (HTTP 401)."),
    # 7 own extraction errors (German)
    "unsupported_format": (lambda m: _caught(
        lambda: extract_document(file_name="akte.xyz", content=b"\x00\x01\x02")), False, KEEP),
    "legacy_doc": (lambda m: _caught(
        lambda: extract_document(file_name="akte.doc", content=b"\x00\x01")), False, KEEP),
    "no_readable_text": (lambda m: ValueError("Kein lesbarer Text erkannt."), False, KEEP),
    # 8 corrupt files (raised inside a parser)
    "corrupt_pdf": (_corrupt("akte.pdf"), False, UNREADABLE_FILE_MESSAGE),
    "corrupt_docx": (_corrupt("akte.docx"), False, UNREADABLE_FILE_MESSAGE),
    "corrupt_xlsx": (_corrupt("akte.xlsx"), False, UNREADABLE_FILE_MESSAGE),
    "corrupt_msg": (_corrupt("akte.msg"), False, UNREADABLE_FILE_MESSAGE),
    # 9-11, 13, 14 OCR through the real pdf_vision wrapping
    "ocr_timeout": (
        lambda m: _through_pdf_vision(m, openai.APITimeoutError(request=REQUEST)), True, KEEP),
    "ocr_connection": (
        lambda m: _through_pdf_vision(m, openai.APIConnectionError(request=REQUEST)), True, KEEP),
    "ocr_rate_limit": (lambda m: _through_pdf_vision(m, _rate_limit()), True, KEEP),
    "ocr_quota_exhausted": (
        lambda m: _through_pdf_vision(m, _rate_limit("insufficient_quota")), False,
        CONFIGURATION_MESSAGE),
    "ocr_500": (lambda m: _through_pdf_vision(m, _status_error(500)), True, KEEP),
    "ocr_503": (lambda m: _through_pdf_vision(m, _status_error(503)), True, KEEP),
    "ocr_408": (lambda m: _through_pdf_vision(m, _status_error(408)), True, KEEP),
    "ocr_409": (lambda m: _through_pdf_vision(m, _status_error(409)), True, KEEP),
    "ocr_400": (
        lambda m: _through_pdf_vision(m, _status_error(400)), False, AI_REQUEST_REJECTED_MESSAGE),
    "ocr_413": (
        lambda m: _through_pdf_vision(m, _status_error(413)), False, AI_REQUEST_REJECTED_MESSAGE),
    "ocr_422": (
        lambda m: _through_pdf_vision(m, _status_error(422)), False, AI_REQUEST_REJECTED_MESSAGE),
    "ocr_401": (lambda m: _through_pdf_vision(m, _status_error(401)), False, CONFIGURATION_MESSAGE),
    "ocr_403": (lambda m: _through_pdf_vision(m, _status_error(403)), False, CONFIGURATION_MESSAGE),
    "ocr_404": (lambda m: _through_pdf_vision(m, _status_error(404)), False, CONFIGURATION_MESSAGE),
    "ocr_response_validation": (
        lambda m: _through_pdf_vision(m, openai.APIResponseValidationError(
            response=httpx.Response(200, request=REQUEST), body=None)),
        False, AI_ANSWER_UNREADABLE_MESSAGE),
    "ocr_schema_mismatch": (
        lambda m: _through_pdf_vision(m, _caught(
            lambda: VisionPdfExtraction.model_validate({"pages": "keine Liste"}))),
        False, AI_ANSWER_UNREADABLE_MESSAGE),
    "ocr_no_parsed_output": (
        lambda m: _through_pdf_vision(m, SimpleNamespace(output_parsed=None)), False, KEEP),
    # 12 incomplete answer
    "incomplete_answer": (_incomplete_from_body, False, KEEP),
    "incomplete_through_ocr": (
        lambda m: _through_pdf_vision(m, IncompleteAIResponseError("Die KI-Antwort ist unvollständig")),
        False, KEEP),
    # 15 AI configuration
    "ai_key_missing": (_provider_without_key, False, CONFIGURATION_MESSAGE),
    "ai_dimensions_not_numeric": (_dimensions_not_numeric, False, CONFIGURATION_MESSAGE),
    "ai_reasoning_effort_invalid": (_invalid_reasoning_effort, False, CONFIGURATION_MESSAGE),
    "ai_timeout_invalid": (_invalid_vision_timeout, False, CONFIGURATION_MESSAGE),
    "ai_provider_unsupported": (_unsupported_provider, False, CONFIGURATION_MESSAGE),
    # 16-18 embedding (raw SDK errors)
    "embedding_timeout": (lambda m: openai.APITimeoutError(request=REQUEST), True, KEEP),
    "embedding_rate_limit": (lambda m: _rate_limit(), True, KEEP),
    "embedding_server_error": (
        lambda m: openai.InternalServerError(
            "Server error", response=httpx.Response(502, request=REQUEST), body=None),
        True, KEEP),
    "embedding_too_many_tokens": (
        lambda m: openai.BadRequestError(
            "maximum context length", response=httpx.Response(400, request=REQUEST), body=None),
        False, AI_REQUEST_REJECTED_MESSAGE),
    "embedding_auth": (
        lambda m: openai.AuthenticationError(
            "invalid key", response=httpx.Response(401, request=REQUEST), body=None),
        False, CONFIGURATION_MESSAGE),
    "embedding_count_mismatch": (
        lambda m: RuntimeError("AI provider did not return one embedding per input text."),
        False, KEEP),
    "embedding_dimension_mismatch": (
        lambda m: ConfigurationError("Embedding dimension mismatch: expected 1536, received 3."),
        False, CONFIGURATION_MESSAGE),
    # 19 indexing
    "no_chunks": (lambda m: ValueError("Keine verwertbaren Textabschnitte gefunden."), False, KEEP),
    # 20 anything else
    "memory_error": (lambda m: MemoryError(), False, KEEP),
    "type_error": (lambda m: TypeError("unerwartet"), False, KEEP),
}


@pytest.mark.parametrize("name", list(CASES))
def test_classification_and_message(name, monkeypatch):
    make, transient, message = CASES[name]
    exc = make(monkeypatch)

    failure = classify_processing_failure(exc)

    assert failure.transient is transient, failure
    expected = (str(exc) or type(exc).__name__) if message is KEEP else message
    assert failure.message == expected


def test_pdf_vision_wraps_are_plain_runtime_errors(monkeypatch):
    """The chain walk is needed: the head is a plain RuntimeError."""
    exc = _through_pdf_vision(monkeypatch, _rate_limit())
    assert type(exc) is RuntimeError
    assert str(exc) == "OpenAI-Ratenlimit erreicht."
    assert isinstance(exc.__context__, openai.RateLimitError)


def test_typed_errors_keep_their_former_base_and_message():
    with pytest.raises(ValueError):
        raise ConfigurationValueError("Invalid OPENAI_REASONING_EFFORT setting")
    with pytest.raises(RuntimeError):
        raise ConfigurationError("OPENAI_API_KEY is not configured.")
    error = StorageDownloadError("Supabase Storage download failed (503): busy", status_code=503)
    assert isinstance(error, RuntimeError)
    assert str(error) == "Supabase Storage download failed (503): busy"
