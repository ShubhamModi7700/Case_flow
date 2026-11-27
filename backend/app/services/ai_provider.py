from __future__ import annotations

import os
from functools import lru_cache
from typing import Any, Literal, Protocol

import httpx
from openai import OpenAI

from app.errors import ConfigurationError, ConfigurationValueError
from app.services.chunking import count_tokens

CallPurpose = Literal["analysis", "vision"]


class IncompleteAIResponseError(RuntimeError):
    """The model stopped before finishing its answer (audit 4.5).

    A RuntimeError like the callers' own "unreadable answer" errors, and not
    an openai.APIError: retrying the same input would be cut off again.
    """


_INCOMPLETE_REASONS = {
    "max_output_tokens": "Ausgabelimit erreicht",
    "content_filter": "vom Inhaltsfilter abgebrochen",
}

# Explicit limits per call profile instead of the SDK default of 600 s and
# 2 retries (audit 5.5): (env prefix, timeout in s, max_retries).
_CALL_PROFILES: dict[str, tuple[str, float, int]] = {
    "vision": ("OPENAI_VISION", 300.0, 1),
    "analysis": ("OPENAI_ANALYSIS", 120.0, 1),
    "embedding": ("OPENAI_EMBEDDING", 60.0, 2),
}
_CONNECT_TIMEOUT_SECONDS = 5.0
_MAX_RETRIES_LIMIT = 5

# Per-request limits of the OpenAI embeddings endpoint (audit 5.6), as
# documented for the `input` parameter of Embeddings.create (openai SDK
# 2.44.0, generated from the API reference): at most 2,048 inputs and at
# most 300,000 tokens summed across all inputs. The token budget keeps
# headroom below 300,000 for differences between our count and the API's.
EMBEDDING_MAX_INPUTS_PER_REQUEST = 2048
EMBEDDING_MAX_TOKENS_PER_REQUEST = 250_000


def _timeout_seconds(name: str, default: float) -> float:
    value = os.getenv(name, "").strip()
    if not value:
        return default
    try:
        seconds = float(value)
    except ValueError:
        seconds = 0.0
    if not seconds > 0 or seconds == float("inf"):
        raise ConfigurationError(f"{name} must be a number of seconds greater than 0.")
    return seconds


def _max_retries(name: str, default: int) -> int:
    value = os.getenv(name, "").strip()
    if not value:
        return default
    try:
        retries = int(value)
    except ValueError:
        retries = -1
    if not 0 <= retries <= _MAX_RETRIES_LIMIT:
        raise ConfigurationError(f"{name} must be an integer from 0 to {_MAX_RETRIES_LIMIT}.")
    return retries


def _call_limits(purpose: str) -> tuple[httpx.Timeout, int]:
    prefix, default_timeout, default_retries = _CALL_PROFILES[purpose]
    seconds = _timeout_seconds(f"{prefix}_TIMEOUT_SECONDS", default_timeout)
    retries = _max_retries(f"{prefix}_MAX_RETRIES", default_retries)
    return httpx.Timeout(seconds, connect=min(_CONNECT_TIMEOUT_SECONDS, seconds)), retries


def _embedding_batches(texts: list[str]) -> list[list[str]]:
    """Consecutive batches within the per-request limits, in input order.

    A single text above the token budget gets a batch of its own.
    """
    batches: list[list[str]] = []
    batch: list[str] = []
    batch_tokens = 0
    for text in texts:
        tokens = count_tokens(text)
        if batch and (
            len(batch) >= EMBEDDING_MAX_INPUTS_PER_REQUEST
            or batch_tokens + tokens > EMBEDDING_MAX_TOKENS_PER_REQUEST
        ):
            batches.append(batch)
            batch, batch_tokens = [], 0
        batch.append(text)
        batch_tokens += tokens
    if batch:
        batches.append(batch)
    return batches


def _raise_if_unfinished(body: Any) -> None:
    """Reject a response the model did not finish (audit 4.5).

    Runs on the raw body, before the SDK parses the structured JSON: a
    response cut off mid-JSON would otherwise fail as a pydantic error.
    """
    if not isinstance(body, dict):
        return
    status = body.get("status")
    if status is None or status == "completed":
        return
    if status == "incomplete":
        details = body.get("incomplete_details") or {}
        reason = details.get("reason") if isinstance(details, dict) else None
        raise IncompleteAIResponseError(
            "Die KI-Antwort ist unvollständig: "
            + _INCOMPLETE_REASONS.get(reason, "Grund unbekannt")
        )
    raise IncompleteAIResponseError(
        f"Die KI-Antwort wurde nicht abgeschlossen (Status: {status})."
    )


class AIProvider(Protocol):
    """Provider boundary for all externally processed AI operations."""

    @property
    def name(self) -> str: ...

    def analysis_model(self) -> str: ...

    def embedding_model(self) -> str: ...

    def embedding_dimensions(self) -> int: ...

    def structured_parse(
        self,
        *,
        input: Any,
        text_format: Any,
        model: str | None = None,
        purpose: CallPurpose = "analysis",
    ) -> Any: ...

    def create_embeddings(self, texts: list[str]) -> list[list[float]]: ...


class OpenAIProvider:
    name = "openai"

    def __init__(self) -> None:
        enabled = os.getenv("AI_EXTERNAL_PROCESSING_ENABLED", "true").strip().casefold()
        if enabled not in {"1", "true", "yes", "on"}:
            raise ConfigurationError("External AI processing is disabled by configuration.")

        api_key = os.getenv("OPENAI_API_KEY", "").strip()
        if not api_key:
            raise ConfigurationError("OPENAI_API_KEY is not configured.")

        limits = {purpose: _call_limits(purpose) for purpose in _CALL_PROFILES}

        base_url = os.getenv("OPENAI_BASE_URL", "").strip() or None
        timeout, max_retries = limits["analysis"]
        kwargs: dict[str, Any] = {
            "api_key": api_key,
            "timeout": timeout,
            "max_retries": max_retries,
        }
        if base_url:
            kwargs["base_url"] = base_url
        self._client = OpenAI(**kwargs)
        self._clients = {
            purpose: self._client.with_options(timeout=timeout, max_retries=max_retries)
            for purpose, (timeout, max_retries) in limits.items()
        }

    def analysis_model(self) -> str:
        model = os.getenv("OPENAI_ANALYSIS_MODEL", "").strip()
        if not model:
            raise ConfigurationError("OPENAI_ANALYSIS_MODEL is not configured.")
        return model

    def embedding_model(self) -> str:
        model = os.getenv("OPENAI_EMBEDDING_MODEL", "").strip()
        if not model:
            raise ConfigurationError("OPENAI_EMBEDDING_MODEL is not configured.")
        return model

    def embedding_dimensions(self) -> int:
        value = os.getenv("OPENAI_EMBEDDING_DIMENSIONS", "").strip()
        if not value:
            raise ConfigurationError("OPENAI_EMBEDDING_DIMENSIONS is not configured.")
        try:
            return int(value)
        except ValueError as exc:
            raise ConfigurationValueError(str(exc)) from exc

    def structured_parse(
        self,
        *,
        input: Any,
        text_format: Any,
        model: str | None = None,
        purpose: CallPurpose = "analysis",
    ) -> Any:
        options: dict[str, Any] = {}
        effort = os.getenv("OPENAI_REASONING_EFFORT", "").strip().lower()
        if effort:
            if effort not in {"minimal", "low", "medium", "high", "xhigh"}:
                raise ConfigurationValueError("Invalid OPENAI_REASONING_EFFORT setting")
            options["reasoning"] = {"effort": effort}
        raw = self._clients[purpose].responses.with_raw_response.parse(
            model=model or self.analysis_model(),
            input=input,
            text_format=text_format,
            **options,
        )
        _raise_if_unfinished(raw.http_response.json())
        return raw.parse()

    def create_embeddings(self, texts: list[str]) -> list[list[float]]:
        """One request per batch (audit 5.6); vectors in the order of ``texts``.

        Each batch is a separate request with the embedding timeout and
        retries (audit 5.5). The first failing batch raises, so callers never
        receive a partial set of vectors.
        """
        model = self.embedding_model()
        expected = self.embedding_dimensions()
        vectors: list[list[float]] = []
        for batch in _embedding_batches(texts):
            response = self._clients["embedding"].embeddings.create(
                model=model,
                input=batch,
                encoding_format="float",
                dimensions=expected,
            )
            batch_vectors = [
                item.embedding for item in sorted(response.data, key=lambda item: item.index)
            ]
            if len(batch_vectors) != len(batch):
                raise RuntimeError("AI provider did not return one embedding per input text.")
            invalid = [len(vector) for vector in batch_vectors if len(vector) != expected]
            if invalid:
                raise ConfigurationError(
                    f"Embedding dimension mismatch: expected {expected}, received {invalid[0]}."
                )
            vectors.extend(batch_vectors)
        return vectors


@lru_cache(maxsize=1)
def get_ai_provider() -> AIProvider:
    provider_name = os.getenv("AI_PROVIDER", "openai").strip().casefold()
    if provider_name == "openai":
        return OpenAIProvider()
    raise ConfigurationError(f"Unsupported AI_PROVIDER: {provider_name or '<empty>'}")


def configured_provider_name() -> str:
    return os.getenv("AI_PROVIDER", "openai").strip().casefold() or "openai"
