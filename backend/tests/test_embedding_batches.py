"""Regression tests for audit finding 5.6 (embeddings in batches).

index_document sent every chunk of a document in one embedding request.
The audit counted 600 inputs / 357,734 tokens for 300 pages; the OpenAI
embeddings endpoint accepts at most 2,048 inputs and 300,000 tokens summed
across all inputs per request (openai SDK 2.44.0, docstring of
Embeddings.create, generated from the API reference).

Fix: OpenAIProvider.create_embeddings splits the texts into consecutive
batches below those limits, one request each with the embedding timeout
and retries (audit 5.5), and returns the vectors in input order. A failing
batch fails the whole document; no chunks are stored.

OpenAI is mocked at the HTTP boundary: a real OpenAIProvider and SDK client
run against an httpx.MockTransport whose embeddings endpoint enforces the
documented limits like the real API (HTTP 400). The database is an
in-memory SQLite engine; storage is mocked. No network, no real DB.

This file imports no symbol introduced by the fix, so on the old code it
fails at the fake API's limit check (HTTP 400) or an assertion, not with an
import error. test_small_document_makes_one_request is a guard and passes
on the old code too.
"""

import functools
import json
import zlib
from pathlib import Path

import httpx
import pytest
import tiktoken
from openai import OpenAI
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models
from app.database import Base
from app.services import ai_provider, document_indexing, embeddings


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


FIXTURES = Path(__file__).parent / "fixtures" / "audit"
DIMENSIONS = 1536  # models.DocumentChunk.embedding is Vector(1536)

# Documented per-request limits of the OpenAI embeddings endpoint.
API_MAX_INPUTS = 2048
API_MAX_TOKENS = 300_000
# Budget the fix keeps below the API limit.
TOKEN_BUDGET = 250_000

_CL100K = tiktoken.get_encoding("cl100k_base")

TABLES = [
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
]


def _tokens(texts: list[str]) -> int:
    return sum(len(_CL100K.encode(text, disallowed_special=())) for text in texts)


def _vector_for(text: str) -> list[float]:
    """Distinct per text; small integers stay exact in float32 (pgvector)."""
    return [float(zlib.crc32(text.encode("utf-8")) % 1_000_000), float(len(text))] + [0.0] * (
        DIMENSIONS - 2
    )


class FakeEmbeddingsAPI:
    """HTTP stand-in for POST /embeddings; records every request.

    Rejects requests above the documented limits with HTTP 400 like OpenAI.
    ``reverse`` returns ``data`` in reverse order (with correct ``index``).
    ``fail_later_batches`` answers every request whose inputs differ from
    the first request's with HTTP 500.
    """

    def __init__(self, *, reverse: bool = False, fail_later_batches: bool = False):
        self.reverse = reverse
        self.fail_later_batches = fail_later_batches
        self.inputs: list[list[str]] = []
        self.timeouts: list[float] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.url.path.endswith("/embeddings")
        texts = json.loads(request.content)["input"]
        self.inputs.append(texts)
        self.timeouts.append(request.extensions["timeout"]["read"])

        if len(texts) > API_MAX_INPUTS or _tokens(texts) > API_MAX_TOKENS:
            return httpx.Response(400, json={"error": {
                "message": "Request exceeds the embedding input limits.",
                "type": "invalid_request_error",
                "param": "input",
                "code": None,
            }})
        if self.fail_later_batches and texts != self.inputs[0]:
            # retry-after-ms keeps the SDK's retry pause at 1 ms.
            return httpx.Response(
                500, json={"error": {"message": "boom"}}, headers={"retry-after-ms": "1"}
            )

        data = [
            {"object": "embedding", "index": index, "embedding": _vector_for(text)}
            for index, text in enumerate(texts)
        ]
        if self.reverse:
            data.reverse()
        return httpx.Response(200, json={
            "object": "list",
            "data": data,
            "model": "test-embedding",
            "usage": {"prompt_tokens": 1, "total_tokens": 1},
        })

    def distinct_batches(self) -> list[list[str]]:
        batches: list[list[str]] = []
        for texts in self.inputs:
            if not batches or batches[-1] != texts:
                batches.append(texts)
        return batches


@pytest.fixture(autouse=True)
def openai_env(monkeypatch):
    monkeypatch.setenv("OPENAI_API_KEY", "test-dummy-openai-key")
    monkeypatch.setenv("OPENAI_EMBEDDING_MODEL", "test-embedding")
    monkeypatch.setenv("OPENAI_EMBEDDING_DIMENSIONS", str(DIMENSIONS))
    monkeypatch.setenv("AI_EXTERNAL_PROCESSING_ENABLED", "true")
    for name in (
        "OPENAI_EMBEDDING_TIMEOUT_SECONDS",
        "OPENAI_EMBEDDING_MAX_RETRIES",
        "OPENAI_BASE_URL",
        "AI_PROVIDER",
    ):
        monkeypatch.delenv(name, raising=False)


def _install_api(monkeypatch, fake: FakeEmbeddingsAPI):
    http_client = httpx.Client(transport=httpx.MockTransport(fake))
    monkeypatch.setattr(ai_provider, "OpenAI", functools.partial(OpenAI, http_client=http_client))
    provider = ai_provider.OpenAIProvider()
    monkeypatch.setattr(embeddings, "get_ai_provider", lambda: provider)
    return provider


@pytest.fixture
def db():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(engine, tables=TABLES)
    session = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)()
    yield session
    session.close()
    engine.dispose()


def _index(monkeypatch, db, fixture_name: str):
    """Index a fixture through the real embedding path; return the document."""
    content = (FIXTURES / fixture_name).read_bytes()
    monkeypatch.setattr(document_indexing, "download_object", lambda path: content)
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    monkeypatch.setattr(document_indexing, "create_embeddings", embeddings.create_embeddings)
    document = models.Document(
        id=1,
        file_name=fixture_name,
        storage_path=f"documents/{fixture_name}",
        content_type="application/pdf",
        file_size=len(content),
        processing_status="Uploaded",
        embedding_status="Pending",
    )
    db.add(document)
    db.commit()
    document_indexing.index_document(document=document, db=db)
    return document


def _stored_chunks(db) -> list[models.DocumentChunk]:
    return (
        db.query(models.DocumentChunk)
        .filter_by(document_id=1)
        .order_by(models.DocumentChunk.chunk_index)
        .all()
    )


# ---- large document: several requests within the limits ----


def test_q5_06_large_document_is_split_into_several_requests(monkeypatch, db):
    fake = FakeEmbeddingsAPI()
    _install_api(monkeypatch, fake)

    document = _index(monkeypatch, db, "perf_text_300p.pdf")

    assert document.processing_status == "Ready"
    assert document.embedding_status == "Ready"
    assert len(fake.inputs) > 1, "300 pages must not go out in a single request"
    for texts in fake.inputs:
        assert len(texts) <= API_MAX_INPUTS
        assert _tokens(texts) <= TOKEN_BUDGET
    chunks = _stored_chunks(db)
    assert sum(len(texts) for texts in fake.inputs) == len(chunks) == document.chunk_count
    assert _tokens([chunk.content for chunk in chunks]) > API_MAX_TOKENS, (
        "the fixture must exceed one request's token limit"
    )


def test_vector_order_matches_chunk_order(monkeypatch, db):
    fake = FakeEmbeddingsAPI(reverse=True)
    _install_api(monkeypatch, fake)

    document = _index(monkeypatch, db, "perf_text_300p.pdf")

    assert document.processing_status == "Ready"
    assert len(fake.inputs) > 1
    chunks = _stored_chunks(db)
    assert [chunk.chunk_index for chunk in chunks] == list(range(len(chunks)))
    sent = [text for texts in fake.inputs for text in texts]
    assert sent == [chunk.content for chunk in chunks]
    for chunk in chunks:
        assert [float(value) for value in chunk.embedding] == _vector_for(chunk.content), (
            f"chunk {chunk.chunk_index} holds another chunk's vector"
        )


# ---- a failing batch fails the whole document ----


def test_failing_batch_stores_nothing(monkeypatch, db):
    fake = FakeEmbeddingsAPI(fail_later_batches=True)
    _install_api(monkeypatch, fake)

    with pytest.raises(Exception):
        _index(monkeypatch, db, "perf_text_300p.pdf")

    db.expire_all()
    document = db.get(models.Document, 1)
    assert document.processing_status == "Failed"
    assert document.embedding_status == "Failed"
    assert document.processing_error
    assert _stored_chunks(db) == []

    batches = fake.distinct_batches()
    assert len(batches) >= 2, "the document must be sent in several batches"
    first, second = batches[:2]
    # Batch 1 succeeds once; batch 2 is retried per batch (1 + 2 retries, audit 5.5).
    assert fake.inputs == [first, second, second, second]
    assert fake.timeouts == [60.0] * 4


# ---- small document: unchanged, one request ----


def test_small_document_makes_one_request(monkeypatch, db):
    fake = FakeEmbeddingsAPI()
    _install_api(monkeypatch, fake)

    document = _index(monkeypatch, db, "perf_text_10p.pdf")

    assert document.processing_status == "Ready"
    assert len(fake.inputs) == 1
    assert fake.inputs[0] == [chunk.content for chunk in _stored_chunks(db)]


# ---- input-count limit ----


def test_input_count_limit_splits_batches(monkeypatch):
    fake = FakeEmbeddingsAPI()
    provider = _install_api(monkeypatch, fake)
    texts = [f"Abschnitt {number}" for number in range(API_MAX_INPUTS + 1)]

    vectors = provider.create_embeddings(texts)

    assert [len(batch) for batch in fake.inputs] == [API_MAX_INPUTS, 1]
    assert vectors == [_vector_for(text) for text in texts]
