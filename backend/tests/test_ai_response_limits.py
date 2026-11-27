"""Regression tests for audit findings 4.5 and 5.5 (audit test Q4-06).

4.5: structured_parse did not check status / incomplete_details. A vision-OCR
answer cut off by max_output_tokens was accepted as complete (Q4-06). A
response cut off mid-JSON failed inside the SDK with a pydantic error before
the status could be seen.
Fix: structured_parse checks the raw body before the SDK parses it and raises
IncompleteAIResponseError; an incomplete OCR batch becomes the same German
warning as a failed batch.

5.5: the OpenAI client ran on the SDK defaults (600 s timeout, 2 retries).
Fix: explicit timeout and max_retries per call profile (vision, analysis,
embedding), configurable by environment variable.

OpenAI is mocked at the HTTP boundary: a real OpenAIProvider and a real SDK
client run against an httpx.MockTransport, so the SDK's own parsing and
retry logic is exercised without any network access.
"""

import functools
import json
from pathlib import Path

import httpx
import pytest
from openai import OpenAI
from pydantic import BaseModel

from app.services import ai_provider, pdf_vision
from app.services.document_extraction import extract_pdf
from app.services.pdf_vision import VisionPdfExtraction, extract_scanned_pdf_with_openai

FIXTURES = Path(__file__).parent / "fixtures" / "audit"
MIXED = "q1_mixed_1text_2scan.pdf"
SCANNED = "q1_scanned_3p.pdf"
OUTPUT_LIMIT = "Die KI-Antwort ist unvollständig: Ausgabelimit erreicht"

LIMIT_VARS = [
    f"OPENAI_{profile}_{setting}"
    for profile in ("VISION", "ANALYSIS", "EMBEDDING")
    for setting in ("TIMEOUT_SECONDS", "MAX_RETRIES")
]


class Answer(BaseModel):
    text: str


@pytest.fixture(autouse=True)
def openai_env(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-dummy-openai-key")
    monkeypatch.setenv("OPENAI_ANALYSIS_MODEL", "test-model")
    monkeypatch.setenv("OPENAI_EMBEDDING_MODEL", "test-embedding")
    monkeypatch.setenv("OPENAI_EMBEDDING_DIMENSIONS", "3")
    monkeypatch.setenv("AI_EXTERNAL_PROCESSING_ENABLED", "true")
    for name in [*LIMIT_VARS, "OPENAI_BASE_URL", "OPENAI_REASONING_EFFORT"]:
        monkeypatch.delenv(name, raising=False)


class FakeOpenAI:
    """HTTP stand-in for the OpenAI API; records every request it receives."""

    def __init__(self, responder=None):
        self.responder = responder
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.responder(request)

    def timeouts(self) -> list[float]:
        return [request.extensions["timeout"]["read"] for request in self.requests]


def _provider(monkeypatch, fake: FakeOpenAI):
    http_client = httpx.Client(transport=httpx.MockTransport(fake))
    monkeypatch.setattr(ai_provider, "OpenAI", functools.partial(OpenAI, http_client=http_client))
    provider = ai_provider.OpenAIProvider()
    monkeypatch.setattr(pdf_vision, "get_ai_provider", lambda: provider)
    return provider


def _response(text: str, *, status: str = "completed", reason: str | None = None) -> httpx.Response:
    return httpx.Response(200, json={
        "id": "resp_test",
        "object": "response",
        "created_at": 0,
        "model": "test-model",
        "status": status,
        "incomplete_details": {"reason": reason} if reason else None,
        "output": [{
            "type": "message",
            "id": "msg_test",
            "role": "assistant",
            "status": "completed" if status == "completed" else "incomplete",
            "content": [{"type": "output_text", "text": text, "annotations": []}],
        }],
        "parallel_tool_calls": True,
        "tool_choice": "auto",
        "tools": [],
    })


def _ocr_json(*pages: tuple[int, str]) -> str:
    return json.dumps(
        {"pages": [{"page_number": number, "text": text} for number, text in pages]}
    )


def _embedding_response() -> httpx.Response:
    return httpx.Response(200, json={
        "object": "list",
        "data": [{"object": "embedding", "index": 0, "embedding": [0.1, 0.2, 0.3]}],
        "model": "test-embedding",
        "usage": {"prompt_tokens": 1, "total_tokens": 1},
    })


def _server_error(request: httpx.Request) -> httpx.Response:
    # retry-after-ms keeps the SDK's retry pause at 1 ms.
    return httpx.Response(500, json={"error": {"message": "boom"}}, headers={"retry-after-ms": "1"})


def _parse(provider, text_format=Answer):
    return provider.structured_parse(
        input=[{"role": "user", "content": "Test"}], text_format=text_format
    )


# ---- 4.5: incomplete responses are rejected centrally ----


def test_q4_06_incomplete_response_with_parseable_json_is_rejected(monkeypatch):
    fake = FakeOpenAI(lambda request: _response(
        _ocr_json((1, "MK_SCAN_P1 Gescannter Seiteninhalt.")),
        status="incomplete", reason="max_output_tokens",
    ))
    provider = _provider(monkeypatch, fake)

    with pytest.raises(RuntimeError) as caught:
        _parse(provider, VisionPdfExtraction)

    assert isinstance(caught.value, ai_provider.IncompleteAIResponseError)
    assert str(caught.value) == OUTPUT_LIMIT
    assert len(fake.requests) == 1, "an incomplete answer is not retried"


def test_incomplete_response_cut_mid_json_raises_specific_error(monkeypatch):
    fake = FakeOpenAI(lambda request: _response(
        '{"pages": [{"page_number": 1, "text": "MK_SCAN_P1 Gescannter Seiten',
        status="incomplete", reason="max_output_tokens",
    ))
    provider = _provider(monkeypatch, fake)

    with pytest.raises(RuntimeError) as caught:
        _parse(provider, VisionPdfExtraction)

    assert isinstance(caught.value, ai_provider.IncompleteAIResponseError)
    assert str(caught.value) == OUTPUT_LIMIT


def test_content_filter_reason_is_named(monkeypatch):
    fake = FakeOpenAI(lambda request: _response(
        '{"text": "abgebrochen"}', status="incomplete", reason="content_filter"
    ))
    provider = _provider(monkeypatch, fake)

    with pytest.raises(RuntimeError) as caught:
        _parse(provider)

    assert isinstance(caught.value, ai_provider.IncompleteAIResponseError)
    assert str(caught.value) == "Die KI-Antwort ist unvollständig: vom Inhaltsfilter abgebrochen"


def test_unfinished_status_is_rejected(monkeypatch):
    fake = FakeOpenAI(lambda request: _response('{"text": "x"}', status="failed"))
    provider = _provider(monkeypatch, fake)

    with pytest.raises(RuntimeError) as caught:
        _parse(provider)

    assert isinstance(caught.value, ai_provider.IncompleteAIResponseError)
    assert str(caught.value) == "Die KI-Antwort wurde nicht abgeschlossen (Status: failed)."


def test_completed_response_is_parsed_as_before(monkeypatch):
    fake = FakeOpenAI(lambda request: _response('{"text": "Vollständige Antwort"}'))
    provider = _provider(monkeypatch, fake)

    response = _parse(provider)

    assert response.output_parsed == Answer(text="Vollständige Antwort")
    assert response.status == "completed"


# ---- 4.5 / Q4-06: an incomplete OCR batch is a failed batch ----


def test_q4_06_incomplete_ocr_batch_becomes_failed_batch_warning(monkeypatch):
    source = (FIXTURES / MIXED).read_bytes()
    fake = FakeOpenAI(lambda request: _response(
        _ocr_json((1, "MK_MIX_P2 Gescannter Seiteninhalt mit genug Text fuer die Erkennung.")),
        status="incomplete", reason="max_output_tokens",
    ))
    _provider(monkeypatch, fake)

    document = extract_pdf(source, file_name=MIXED)

    assert len(fake.requests) == 1, "pages 2-3 are sent in one call, not retried"
    assert document.metadata.get("extraction_warnings") == [
        f"OCR der Seiten 2–3 fehlgeschlagen ({OUTPUT_LIMIT}); ihr Inhalt fehlt im Text."
    ]
    assert [section.page_number for section in document.sections] == [1]
    assert "MK_MIX_P1" in document.sections[0].text
    assert "MK_MIX_P2" not in "\n".join(section.text for section in document.sections)


def test_q4_06_scanned_pdf_incomplete_first_batch_keeps_later_batch(monkeypatch):
    source = (FIXTURES / SCANNED).read_bytes()
    monkeypatch.setattr(pdf_vision, "MAX_VISION_PAGES_PER_CALL", 2, raising=False)
    answers = iter([
        # Q4-06 shape: cut off after page 1 of the batch.
        _response(
            _ocr_json((1, "MK_SCAN_P1 Gescannter Seiteninhalt mit genug Text fuer die Erkennung.")),
            status="incomplete", reason="max_output_tokens",
        ),
        _response(
            _ocr_json((1, "MK_SCAN_P3 Gescannter Seiteninhalt mit genug Text fuer die Erkennung.")),
        ),
    ])
    fake = FakeOpenAI(lambda request: next(answers))
    _provider(monkeypatch, fake)

    document = extract_pdf(source, file_name=SCANNED)

    assert len(fake.requests) == 2
    assert document.metadata.get("extraction_warnings") == [
        f"OCR der Seiten 1–2 fehlgeschlagen ({OUTPUT_LIMIT}); ihr Inhalt fehlt im Text."
    ]
    assert [section.page_number for section in document.sections] == [3]
    assert "MK_SCAN_P3" in document.sections[0].text
    assert "MK_SCAN_P1" not in document.sections[0].text


# ---- 5.5: explicit timeout and retries per call profile ----


def _vision_call():
    pdf = (FIXTURES / SCANNED).read_bytes()
    return extract_scanned_pdf_with_openai(pdf, file_name=SCANNED, page_count=3)


def test_each_call_profile_sends_explicit_timeout(monkeypatch):
    def respond(request):
        if request.url.path.endswith("/embeddings"):
            return _embedding_response()
        return _response(_ocr_json((1, "Text")))

    fake = FakeOpenAI(respond)
    provider = _provider(monkeypatch, fake)

    _vision_call()
    _parse(provider, VisionPdfExtraction)
    provider.create_embeddings(["Text"])

    assert fake.timeouts() == [300.0, 120.0, 60.0]
    assert {request.extensions["timeout"]["connect"] for request in fake.requests} == {5.0}


def test_each_call_profile_limits_sdk_retries(monkeypatch):
    fake = FakeOpenAI(_server_error)
    provider = _provider(monkeypatch, fake)

    with pytest.raises(RuntimeError, match="OpenAI API Fehler"):
        _vision_call()
    vision_requests = len(fake.requests)

    with pytest.raises(Exception):
        _parse(provider)
    analysis_requests = len(fake.requests) - vision_requests

    with pytest.raises(Exception):
        provider.create_embeddings(["Text"])
    embedding_requests = len(fake.requests) - vision_requests - analysis_requests

    assert (vision_requests, analysis_requests, embedding_requests) == (2, 2, 3)


def test_timeout_and_retries_are_configurable(monkeypatch):
    monkeypatch.setenv("OPENAI_VISION_TIMEOUT_SECONDS", "42")
    monkeypatch.setenv("OPENAI_VISION_MAX_RETRIES", "0")
    monkeypatch.setenv("OPENAI_ANALYSIS_TIMEOUT_SECONDS", "7.5")
    fake = FakeOpenAI(_server_error)
    provider = _provider(monkeypatch, fake)

    with pytest.raises(RuntimeError):
        _vision_call()
    assert fake.timeouts() == [42.0], "vision: one attempt, 42 s"

    with pytest.raises(Exception):
        _parse(provider)
    assert fake.timeouts()[1:] == [7.5, 7.5], "analysis: default 1 retry, 7.5 s"


@pytest.mark.parametrize(
    ("name", "value"),
    [
        ("OPENAI_VISION_TIMEOUT_SECONDS", "0"),
        ("OPENAI_ANALYSIS_TIMEOUT_SECONDS", "abc"),
        ("OPENAI_EMBEDDING_TIMEOUT_SECONDS", "-5"),
        ("OPENAI_ANALYSIS_MAX_RETRIES", "9"),
        ("OPENAI_EMBEDDING_MAX_RETRIES", "zwei"),
    ],
)
def test_invalid_limit_setting_fails_at_construction(monkeypatch, name, value):
    monkeypatch.setenv(name, value)

    with pytest.raises(RuntimeError, match=name):
        _provider(monkeypatch, FakeOpenAI())
