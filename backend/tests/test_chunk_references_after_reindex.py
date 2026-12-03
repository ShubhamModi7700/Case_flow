"""Regression tests for audit finding 3.9, option A (audit test Q3-10).

3.9: re-indexing deletes a document's chunks and stores new ones with new
ids. Chunk ids stored before (``relevant_chunk_ids`` of AI suggestions,
``document_fact_sources`` and ``relevant_chunk_ids`` of management summaries,
the sources of case-intelligence snapshots and of chat answers) then point to
chunks that no longer exist, and the API returned them as valid sources with
file, page and date.

Fix (option A, no schema change, re-indexing unchanged): every response that
returns a stored chunk reference checks it on read. A reference to a missing
chunk is returned as unavailable (reason ``reprocessed``, or
``document_deleted`` if the document is gone), without its location fields;
references to existing chunks are returned unchanged.

Documents are indexed and re-indexed with the real ``index_document`` on
in-memory SQLite. Storage and the embedding API are mocked; no OpenAI call
is made.
"""

from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models, schemas
from app.auth import get_current_user
from app.database import Base, get_db
from app.routes import ai, assistant
from app.services import document_indexing


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.DocumentProcessingJob.__table__,
    models.DocumentCaseRoutingEvent.__table__,
    models.Task.__table__,
    models.AIDocumentSuggestion.__table__,
    models.CaseAISummary.__table__,
    models.CaseIntelligenceSnapshot.__table__,
    models.AssistantChatConversation.__table__,
    models.AssistantChatMessage.__table__,
]

CONTENT = {
    "documents/vertrag.txt": "\n\n".join(
        f"Vertrag Absatz {n}: Lieferung MK_VERTRAG_{n}. " + "Inhalt " * 400 for n in range(1, 5)
    ),
    "documents/rechnung.txt": "Rechnung MK_RECHNUNG über 12.000 EUR, fällig am 15.12.2026.",
}


@pytest.fixture
def factory(monkeypatch):
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine, tables=TABLES)
    monkeypatch.setattr(document_indexing, "download_object", lambda path: CONTENT[path].encode("utf-8"))
    monkeypatch.setattr(document_indexing, "create_embeddings", lambda texts: [[0.0] * 1536 for _ in texts])
    monkeypatch.setattr(document_indexing, "embedding_model", lambda: "test-embedding")
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    session_factory.engine = engine
    yield session_factory
    engine.dispose()


def _client(factory) -> TestClient:
    app = FastAPI()
    app.include_router(ai.router)
    app.include_router(assistant.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: models.User(
        id=1, role="Manager", is_active=True, full_name="Erika Muster"
    )
    return TestClient(app, raise_server_exceptions=False)


def _chunk_ids(db, document_id):
    return [
        row[0]
        for row in db.query(models.DocumentChunk.id)
        .filter(models.DocumentChunk.document_id == document_id)
        .order_by(models.DocumentChunk.chunk_index)
    ]


def _index(db, document_id):
    document_indexing.index_document(document=db.get(models.Document, document_id), db=db)
    return _chunk_ids(db, document_id)


def _fact_source(fact_index, document_id, chunk_id, file_name, page):
    return {"fact_index": fact_index, "document_id": document_id, "chunk_id": chunk_id,
            "file_name": file_name, "page_number": page, "document_date": "01.11.2026",
            "sender": "Muster GmbH", "email_section": None}


def _assistant_source(source_id, document_id, chunk_id, filename, page):
    return {"source_id": source_id, "chunk_id": chunk_id, "document_id": document_id,
            "filename": filename, "page_number": page, "document_date": "01.11.2026"}


@pytest.fixture
def reindexed(factory):
    """Index A then B, store references to both, re-index A.

    B is indexed after A on purpose: SQLite hands out max(rowid)+1, so A's new
    chunks get ids above B's instead of reusing A's old ids (PostgreSQL never
    reuses sequence values).
    """
    with factory() as db:
        db.add(models.Case(id=1, title="Lieferstreit", company="Muster GmbH",
                           category="Vertragsrecht", status="In Progress", risk="Medium"))
        for doc_id, name in ((1, "vertrag.txt"), (2, "rechnung.txt")):
            db.add(models.Document(id=doc_id, case_id=1, file_name=name,
                                   storage_path=f"documents/{name}", content_type="text/plain",
                                   file_size=100, processing_status="Pending",
                                   embedding_status="Pending", chunk_count=0))
        db.commit()
        old_a = _index(db, 1)
        b = _index(db, 2)
        assert len(old_a) >= 2 and len(b) == 1

        now = datetime(2026, 11, 28, 10, 0)
        db.add(models.AIDocumentSuggestion(
            id=1, document_id=1, current_case_id=1, suggested_summary="Lieferung offen.",
            relevant_chunk_ids=[old_a[0], old_a[1], b[0]], relevant_document_ids=[1, 2],
            status="Pending", created_at=now,
        ))
        db.add(models.CaseAISummary(
            id=1, case_id=1, short_case_summary="Lieferstreit ist offen.",
            document_facts=["Lieferung vereinbart.", "Rechnung über 12.000 EUR."],
            document_fact_sources=[
                _fact_source(0, 1, old_a[0], "vertrag.txt", 2),
                _fact_source(1, 2, b[0], "rechnung.txt", 1),
            ],
            uncertainty_notes=[], relevant_document_ids=[1, 2],
            relevant_chunk_ids=[old_a[0], b[0]],
            status="Approved", created_at=now, reviewed_at=now,
        ))
        sources = [
            _assistant_source("S1", 1, old_a[1], "vertrag.txt", 3),
            _assistant_source("S2", 2, b[0], "rechnung.txt", 1),
        ]
        db.add(models.CaseIntelligenceSnapshot(
            id=1, case_id=1, input_fingerprint="alt",
            intelligence_json=schemas.AssistantCaseIntelligence(
                key_facts=[schemas.AssistantEvidenceStatement(text="Lieferung vereinbart.", source_ids=["S1", "S2"])]
            ).model_dump(mode="json"),
            work_status_json={"note": "alt"}, sources_json=sources,
            source_document_ids=[1, 2], generated_at=now,
        ))
        db.add(models.AssistantChatConversation(id=1, case_id=1, user_id=1, title="Lieferung",
                                                created_at=now, updated_at=now))
        db.add(models.AssistantChatMessage(
            id=1, case_id=1, user_id=1, conversation_id=1, role="assistant", content="Die Lieferung ist vereinbart [S1].",
            response_json={"answer": "Die Lieferung ist vereinbart [S1].", "sources": sources},
            created_at=now,
        ))
        db.commit()

        new_a = _index(db, 1)  # re-indexing itself is unchanged
        assert new_a and not set(new_a) & set(old_a)
        assert _chunk_ids(db, 2) == b
    return {"old_a": old_a, "new_a": new_a, "b": b}


def _assert_unavailable(source, *, name_key, name, reason="reprocessed"):
    assert source["source_unavailable"] is True
    assert source["unavailable_reason"] == reason
    assert source[name_key] == name
    for field in ("page_number", "document_date", "sender", "email_section"):
        assert source.get(field) is None


def _assert_unchanged(source, stored):
    assert {key: source[key] for key in stored} == stored
    assert source["source_unavailable"] is False
    assert source["unavailable_reason"] is None


def test_suggestion_after_reindex_lists_old_chunks_as_unavailable(factory, reindexed):
    response = _client(factory).get("/cases/1/ai-suggestions")

    assert response.status_code == 200, response.text
    [suggestion] = response.json()
    assert suggestion["relevant_chunk_ids"] == reindexed["b"]
    assert suggestion["unavailable_chunk_ids"] == reindexed["old_a"][:2]


@pytest.mark.parametrize("path", [
    "/cases/1/management-summaries/latest-approved",
    "/cases/1/management-summaries",
])
def test_approved_summary_after_reindex_marks_old_source(factory, reindexed, path):
    response = _client(factory).get(path)

    assert response.status_code == 200, response.text
    summary = response.json()
    summary = summary[0] if isinstance(summary, list) else summary
    old_source, kept_source = summary["document_fact_sources"]
    assert old_source["fact_index"] == 0 and old_source["document_id"] == 1
    _assert_unavailable(old_source, name_key="file_name", name="vertrag.txt")
    _assert_unchanged(kept_source, _fact_source(1, 2, reindexed["b"][0], "rechnung.txt", 1))
    assert summary["relevant_chunk_ids"] == reindexed["b"]
    assert summary["unavailable_chunk_ids"] == [reindexed["old_a"][0]]


def test_case_intelligence_snapshot_after_reindex_marks_old_source(factory, reindexed):
    response = _client(factory).post("/cases/1/assistant/intelligence")

    assert response.status_code == 200, response.text
    old_source, kept_source = response.json()["sources"]
    assert old_source["source_id"] == "S1"
    _assert_unavailable(old_source, name_key="filename", name="vertrag.txt")
    _assert_unchanged(kept_source, _assistant_source("S2", 2, reindexed["b"][0], "rechnung.txt", 1))


def test_chat_history_after_reindex_marks_old_source(factory, reindexed):
    response = _client(factory).get("/cases/1/assistant/conversations/1/messages")

    assert response.status_code == 200, response.text
    [message] = response.json()
    assert message["content"] == "Die Lieferung ist vereinbart [S1]."
    old_source, kept_source = message["response"]["sources"]
    _assert_unavailable(old_source, name_key="filename", name="vertrag.txt")
    assert kept_source == _assistant_source("S2", 2, reindexed["b"][0], "rechnung.txt", 1)


def test_stored_rows_are_not_changed_by_reading(factory, reindexed):
    client = _client(factory)
    client.get("/cases/1/ai-suggestions")
    client.get("/cases/1/management-summaries/latest-approved")

    with factory() as db:
        assert db.get(models.AIDocumentSuggestion, 1).relevant_chunk_ids == [
            *reindexed["old_a"][:2], reindexed["b"][0]
        ]
        assert db.get(models.CaseAISummary, 1).document_fact_sources[0]["page_number"] == 2


def test_source_of_deleted_document_is_marked_deleted(factory, reindexed):
    with factory() as db:
        db.query(models.DocumentChunk).filter(models.DocumentChunk.document_id == 1).delete()
        db.query(models.Document).filter(models.Document.id == 1).delete()
        db.commit()

    summary = _client(factory).get("/cases/1/management-summaries/latest-approved").json()

    _assert_unavailable(summary["document_fact_sources"][0], name_key="file_name",
                        name="vertrag.txt", reason="document_deleted")


def test_chunk_id_reused_by_another_document_is_not_a_valid_source(factory, reindexed):
    """A reference also records its document; an id now owned by another document does not count."""
    with factory() as db:
        summary = db.get(models.CaseAISummary, 1)
        summary.document_fact_sources = [_fact_source(0, 1, reindexed["b"][0], "vertrag.txt", 2)]
        db.commit()

    source = _client(factory).get("/cases/1/management-summaries/latest-approved").json()[
        "document_fact_sources"][0]

    _assert_unavailable(source, name_key="file_name", name="vertrag.txt")


def test_suggestion_list_query_count_does_not_grow(factory, reindexed):
    def count_queries(suggestion_count):
        with factory() as db:
            db.query(models.AIDocumentSuggestion).filter(models.AIDocumentSuggestion.id > 1).delete()
            for n in range(2, suggestion_count + 1):
                db.add(models.AIDocumentSuggestion(
                    id=n, document_id=1, current_case_id=1, status="Outdated",
                    relevant_chunk_ids=[reindexed["old_a"][0], reindexed["new_a"][0]],
                    relevant_document_ids=[1], created_at=datetime(2026, 11, 27, tzinfo=timezone.utc),
                ))
            db.commit()
        statements = []
        listener = lambda *args: statements.append(args[2])  # noqa: E731
        event.listen(factory.engine, "before_cursor_execute", listener)
        try:
            response = _client(factory).get("/cases/1/ai-suggestions")
        finally:
            event.remove(factory.engine, "before_cursor_execute", listener)
        assert response.status_code == 200
        assert len(response.json()) == suggestion_count
        return len(statements)

    assert count_queries(1) == count_queries(6)
