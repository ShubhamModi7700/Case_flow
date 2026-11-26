"""Regression: Partial documents take part in the case analysis, marked incomplete.

A document with one unreadable page or one unsupported attachment is stored
as ``processing_status='Partial'`` with ``embedding_status='Ready'`` and all
its readable chunks. The case intelligence loaded only ``Ready`` documents and
the evidence coverage counted Partial as "sonstiger Status", so that content
was silently left out. Now it is analysed and marked as incomplete, with its
``processing_error`` text.
"""
from types import SimpleNamespace

import pytest
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models, schemas
from app.database import Base
from app.services import intelligence_batches
from app.services.case_qa import build_evidence_context, build_sources, public_sources
from app.services.evidence_coverage import select_prompt_chunks, summarize_coverage
from app.services.intelligence_batches import analyze_batches, load_case_chunks


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


WARNING = "Seite 3: Text nicht lesbar"

TABLES = [
    models.Case.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.AIQueryLog.__table__,
    models.AIQuerySourceLog.__table__,
]


@pytest.fixture
def factory():
    engine = create_engine(
        "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)
    with session_factory() as db:
        db.add(models.Case(id=1, title="Testfall", category="Legal"))
        for doc_id, name, status, embedding, error in [
            (1, "ready.pdf", "Ready", "Ready", None),
            (2, "partial.pdf", "Partial", "Ready", WARNING),
            (3, "failed.pdf", "Failed", "Failed", "Datei beschädigt"),
        ]:
            db.add(models.Document(
                id=doc_id, case_id=1, file_name=name, storage_path=f"documents/{name}",
                content_type="application/pdf", file_size=100,
                processing_status=status, embedding_status=embedding,
                processing_error=error, chunk_count=1,
            ))
            db.add(models.DocumentChunk(
                document_id=doc_id, case_id=1, chunk_index=0,
                content=f"Inhalt von {name}", source_type="pdf",
                page_number=1, metadata_json={}, embedding_model="test-embedding",
            ))
        db.commit()
    yield session_factory
    engine.dispose()


def _documents(factory):
    with factory() as db:
        return db.query(models.Document).order_by(models.Document.id).all()


def _incomplete_sources(sources, documents):
    from app.services.evidence_coverage import mark_incomplete_sources
    return mark_incomplete_sources(sources, documents)


def test_intelligence_input_includes_ready_and_partial_chunks(factory, monkeypatch):
    monkeypatch.setattr(intelligence_batches, "require_case_view", lambda *args, **kwargs: None)
    with factory() as db:
        chunks = load_case_chunks(db, SimpleNamespace(id=1), 1)

    # Both the Ready and the Partial document reach the intelligence input;
    # the Failed document does not.
    assert sorted({chunk["document_id"] for chunk in chunks}) == [1, 2]

    seen = []

    def analyze(**kwargs):
        seen.extend(kwargs["sources"])
        return schemas.CaseAssistantModelAnswer(answer="Test", intelligence=schemas.AssistantCaseIntelligence())

    sources = build_sources(chunks)
    result = analyze_batches("Test", sources, _documents(factory), analyze=analyze)
    assert sorted({source["document_id"] for source in seen}) == [1, 2]
    assert any("Inhalt von partial.pdf" in source["content"] for source in seen)
    assert "Nicht analysierte Dokumente: failed.pdf" in result.intelligence.information_gaps


def test_coverage_names_partial_document_as_incomplete(factory):
    documents = _documents(factory)
    rows = [dict(chunk_id=1, document_id=1, content="a"), dict(chunk_id=2, document_id=2, content="b")]
    coverage = summarize_coverage(documents, select_prompt_chunks(rows, "question"))

    assert coverage["ready_documents"] == 1
    assert coverage["partial_documents"] == 1
    assert coverage["failed_documents"] == 1
    assert coverage["other_documents"] == 0
    assert coverage["incomplete_documents"] == [
        dict(document_id=2, filename="partial.pdf", processing_error=WARNING, supplied=True)
    ]
    # The API schema keeps the marker.
    parsed = schemas.EvidenceCoverage.model_validate(coverage)
    assert parsed.incomplete_documents[0].processing_error == WARNING


def test_partial_sources_are_marked_and_intelligence_names_the_gap(factory, monkeypatch):
    monkeypatch.setattr(intelligence_batches, "require_case_view", lambda *args, **kwargs: None)
    documents = _documents(factory)
    with factory() as db:
        chunks = load_case_chunks(db, SimpleNamespace(id=1), 1)
    sources = _incomplete_sources(build_sources(chunks), documents)

    by_doc = {source["document_id"]: source for source in sources}
    assert by_doc[2]["document_incomplete"] is True
    assert by_doc[2]["document_warning"] == WARNING
    assert not by_doc[1].get("document_incomplete")

    # The model is told the document is incomplete.
    context = build_evidence_context(sources)
    assert f"Dokument nur teilweise verarbeitet ({WARNING})" in context

    # The public sources (API, snapshot JSON) keep the marker.
    public = {source.document_id: source for source in public_sources(sources)}
    assert public[2].document_incomplete is True
    assert public[2].document_warning == WARNING
    assert public[1].document_incomplete is False

    result = analyze_batches(
        "Test", sources, documents,
        analyze=lambda **kwargs: schemas.CaseAssistantModelAnswer(answer="Test", intelligence=schemas.AssistantCaseIntelligence()),
    )
    gaps = result.intelligence.information_gaps
    assert any(gap.startswith("Unvollständig verarbeitete Dokumente") and "partial.pdf" in gap and WARNING in gap
               for gap in gaps)
    assert not any("ready.pdf" in gap for gap in gaps if gap.startswith("Unvollständig"))


def test_assistant_query_reports_partial_document_as_incomplete(factory, monkeypatch):
    from app.routes import assistant
    from app.services import ai_audit

    def retrieve(**kwargs):
        with factory() as db:
            return [dict(chunk_id=row.id, document_id=row.document_id, file_name=None, content=row.content,
                         page_number=row.page_number, sheet_name=None, email_section=None,
                         metadata={}, similarity=0.9)
                    for row in db.query(models.DocumentChunk).filter(models.DocumentChunk.document_id.in_([1, 2]))]

    captured = {}

    def answer(**kwargs):
        captured["sources"] = kwargs["sources"]
        return schemas.CaseAssistantModelAnswer(answer="Antwort [S1]")

    monkeypatch.setattr(assistant, "require_case_view", lambda *args, **kwargs: None)
    monkeypatch.setattr(assistant, "retrieve_case_evidence", retrieve)
    monkeypatch.setattr(assistant, "answer_case_question", answer)
    monkeypatch.setattr(assistant, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(ai_audit, "configured_provider_name", lambda: "test")

    with factory() as db:
        response = assistant.query_case_assistant(
            1, schemas.CaseAssistantQueryRequest(question="Was ist belegt?", task_type="question"),
            db, models.User(id=1, role="Manager", is_active=True),
        )

    assert [doc.filename for doc in response.coverage.incomplete_documents] == ["partial.pdf"]
    assert response.coverage.incomplete_documents[0].processing_error == WARNING
    assert response.coverage.partial_documents == 1
    marked = {source.document_id: source.document_incomplete for source in response.sources}
    assert marked == {1: False, 2: True}
    assert any(source.get("document_incomplete") for source in captured["sources"])
