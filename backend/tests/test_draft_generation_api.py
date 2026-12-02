"""Draft generation endpoints (Entwurf erstellen).

``POST /cases/:id/draft-generations`` needs edit rights. Order: audit row,
evidence search, AI call, validation, DOCX, upload, then one commit with the
document (role "draft"), the generation row and the completed audit row,
then the document is queued. Any failure before that commit returns a fixed
502 text, removes the uploaded object (best effort) and stores nothing.
``GET …/draft-generations/latest`` returns the newest generation or null and
never calls the AI.

OpenAI, embeddings, vector retrieval and storage are mocked; SQLite stands
in for PostgreSQL.
"""

from datetime import datetime, timezone
from io import BytesIO
from types import SimpleNamespace

import pytest
from docx import Document as WordDocument
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app import models, schemas
from app.auth import get_current_user
from app.database import Base, get_db
from app.routes import draft_generation as route
from app.services import ai_provider, case_intelligence, draft_generation
from app.services.case_intelligence_persistence import build_input_fingerprint
from app.services.case_qa import EVIDENCE_SEARCH_TEXTS
from app.services.document_jobs import enqueue as real_enqueue
from app.services.draft_review import case_documents_fingerprint, evidence_documents
from app.services.retrieval import merge_evidence_hits


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Task.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.DocumentProcessingJob.__table__,
    models.AIQueryLog.__table__,
    models.AIQuerySourceLog.__table__,
    models.DraftGeneration.__table__,
]

MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Erika Muster")
VIEWER_WITH_ACCESS = models.User(id=2, role="User", is_active=True, full_name="Nur Lesen")
SHAREHOLDER = models.User(id=3, role="Shareholder", is_active=True, full_name="Gesellschafter")
USER_WITHOUT_ACCESS = models.User(id=4, role="User", is_active=True, full_name="Ohne Zugriff")
EDITOR = models.User(id=5, role="User", is_active=True, full_name="Bearbeiter")

OLD_DRAFT_ID = 3
STRATEGY = "Forderung bestreiten; Teilzahlung nicht anerkennen."
# 13:30 UTC = 14:30 in Berlin (CET).
NOW = datetime(2026, 12, 2, 13, 30, tzinfo=timezone.utc)
FILE_NAME = "KI-Entwurf_Stellungnahme_2026-12-02_1430.docx"
REQUEST = {"document_type": "Stellungnahme", "recipient": "Gegenseite", "strategy": STRATEGY,
           "tone": "Sachlich und bestimmt"}

AI_INPUTS: list = []
EMBEDDED: list = []
RETRIEVALS: list = []
UPLOADS: list = []
DELETES: list = []


def _document(db, document_id, file_name, *, case_id=1, role="evidence", status="Ready", embedding="Ready"):
    db.add(models.Document(id=document_id, case_id=case_id, file_name=file_name, storage_path=f"d/{document_id}",
                           content_type="application/octet-stream", file_size=10, processing_status=status,
                           embedding_status=embedding, chunk_count=1, document_role=role,
                           processed_at=datetime(2026, 11, 20, tzinfo=timezone.utc),
                           uploaded_at=datetime(2026, 11, 1, tzinfo=timezone.utc)))


def _chunk(db, chunk_id, document_id, content, *, index=0, page=None, case_id=1):
    db.add(models.DocumentChunk(id=chunk_id, document_id=document_id, case_id=case_id, chunk_index=index,
                                content=content, source_type="pdf", page_number=page, metadata_json={},
                                embedding_model="test-embedding"))


def _hit(chunk_id, document_id, similarity, page=1, file_name="vertrag.pdf"):
    return dict(chunk_id=chunk_id, document_id=document_id, case_id=1, file_name=file_name,
                content=f"Beleg {chunk_id}: Kaufvertrag vom 1. März.", source_type="pdf",
                page_number=page, sheet_name=None, email_section=None, metadata={}, similarity=similarity)


def _paragraph(kind, text, source_ids=()):
    return schemas.DraftGenerationModelParagraph(kind=kind, text=text, source_ids=list(source_ids))


def _answer(title="Stellungnahme zur Forderung vom 16.11.2026", sections=None, open_issues=None):
    if sections is None:
        sections = [
            schemas.DraftGenerationModelSection(heading="Sachverhalt", paragraphs=[
                _paragraph("fact", "Der Kaufvertrag wurde am 1. März geschlossen [S1].", ["S1"]),
                _paragraph("fact", "Die Zahlung ist nicht eingegangen."),
                # S7 (listed) and S9 (inline) are not case sources.
                _paragraph("fact", "Die Gegenseite behauptet eine Teilzahlung [S9].", ["S7"]),
            ]),
            schemas.DraftGenerationModelSection(heading="Rechtliche Würdigung", paragraphs=[
                _paragraph("argument", "Die Forderung ist unbegründet."),
                _paragraph("request", "Wir weisen die Forderung zurück."),
                _paragraph("formal", "Mit freundlichen Grüßen"),
            ]),
        ]
    return schemas.DraftGenerationModelAnswer(
        title=title, sections=sections,
        open_issues=["Zahlungseingang beim Mandanten erfragen."] if open_issues is None else open_issues)


@pytest.fixture
def factory(monkeypatch):
    for log in (AI_INPUTS, EMBEDDED, RETRIEVALS, UPLOADS, DELETES):
        log.clear()
    monkeypatch.setattr(ai_provider.OpenAIProvider, "__init__", _forbidden("OpenAIProvider"))
    monkeypatch.setattr(route, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(route, "utc_now", lambda: NOW)

    def embed(text):
        EMBEDDED.append(text)
        return [0.5, 0.5]

    monkeypatch.setattr(draft_generation, "create_query_embedding", embed)

    def retrieve(**kwargs):
        RETRIEVALS.append(kwargs)
        # A hit of an earlier draft is dropped even if retrieval returned one.
        return [_hit(10, 1, 0.9), _hit(11, 1, 0.7, page=2), _hit(30, OLD_DRAFT_ID, 0.99, file_name="alter_entwurf.docx")]

    monkeypatch.setattr(draft_generation, "retrieve_chunks", retrieve)
    monkeypatch.setattr(route, "upload_object", lambda path, content, content_type: UPLOADS.append(
        SimpleNamespace(path=path, content=content, content_type=content_type)))
    monkeypatch.setattr(route, "delete_object", lambda path: DELETES.append(path))
    _set_answer(monkeypatch, _answer())

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)

    with session_factory() as db:
        db.add(models.Case(id=1, title="Lieferstreit", company="Muster GmbH", category="Vertragsrecht",
                           external_contact="Kanzlei Gegner", status="In Progress", risk="Medium"))
        db.add(models.Case(id=2, title="Anderer Fall", company="Andere GmbH",
                           category="Vertragsrecht", status="New", risk="Low"))
        db.add(models.CaseAccess(case_id=1, user_id=2, can_edit=False))
        db.add(models.CaseAccess(case_id=1, user_id=5, can_edit=True))
        _document(db, 1, "vertrag.pdf")
        _chunk(db, 10, 1, "Vertrag Seite 1", page=1)
        _chunk(db, 11, 1, "Vertrag Seite 2", index=1, page=2)
        _document(db, OLD_DRAFT_ID, "alter_entwurf.docx", role="draft")
        _chunk(db, 30, OLD_DRAFT_ID, "Alter Entwurf")
        _document(db, 6, "fremd.pdf", case_id=2)
        db.commit()
    yield session_factory
    engine.dispose()


def _forbidden(name):
    def call(*args, **kwargs):
        AI_INPUTS.append(name)
        raise AssertionError(f"AI path called: {name}")
    return call


def _set_answer(monkeypatch, answer=None, error=None, parsed_none=False):
    def parse(**kwargs):
        AI_INPUTS.append(kwargs)
        if error is not None:
            raise error
        return SimpleNamespace(output_parsed=None if parsed_none else answer)

    monkeypatch.setattr(draft_generation, "get_ai_provider", lambda: SimpleNamespace(structured_parse=parse))


def _client(factory, user=MANAGER) -> TestClient:
    app = FastAPI()
    app.include_router(route.router)

    def override_db():
        db = factory()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = lambda: user
    return TestClient(app, raise_server_exceptions=False)


def _post(factory, user=MANAGER, case_id=1, **payload):
    return _client(factory, user).post(f"/cases/{case_id}/draft-generations", json={**REQUEST, **payload})


def _latest(factory, user=MANAGER):
    response = _client(factory, user).get("/cases/1/draft-generations/latest")
    assert response.status_code == 200, response.text
    return response.json()


def _state(factory):
    with factory() as db:
        return (db.query(models.DraftGeneration).count(), db.query(models.AIQueryLog).count(),
                db.query(models.Document).count())


def _ai_calls():
    return [item for item in AI_INPUTS if isinstance(item, dict)]


def _assert_nothing_ran():
    assert AI_INPUTS == [] and EMBEDDED == [] and RETRIEVALS == []
    assert UPLOADS == [] and DELETES == []


# --- rights and refusals -------------------------------------------------


@pytest.mark.parametrize("user", [VIEWER_WITH_ACCESS, SHAREHOLDER, USER_WITHOUT_ACCESS], ids=lambda u: u.full_name)
def test_view_only_users_get_403_and_nothing_runs(factory, user):
    response = _post(factory, user)

    assert response.status_code == 403, response.text
    _assert_nothing_ran()
    assert _state(factory) == (0, 0, 3)


def test_user_with_edit_access_can_generate(factory):
    response = _post(factory, EDITOR)

    assert response.status_code == 200, response.text
    with factory() as db:
        assert db.query(models.DraftGeneration).one().created_by == EDITOR.id
        assert db.query(models.Document).filter_by(file_name=FILE_NAME).one().uploaded_by == "Bearbeiter"


def test_unknown_case_is_404(factory):
    assert _post(factory, case_id=99).status_code == 404
    assert _client(factory).get("/cases/99/draft-generations/latest").status_code == 404
    _assert_nothing_ran()
    assert _state(factory) == (0, 0, 3)


@pytest.mark.parametrize("payload", [
    {"tone": "Freundlich"},
    {"strategy": None},
    {"strategy": " "},
    {"document_type": "x" * 201},
    {"recipient": "   "},
], ids=["tone", "no-strategy", "blank-strategy", "long-type", "blank-recipient"])
def test_invalid_requests_are_422_and_nothing_runs(factory, payload):
    body = {**REQUEST, **payload}
    body = {key: value for key, value in body.items() if value is not None}

    response = _client(factory).post("/cases/1/draft-generations", json=body)

    assert response.status_code == 422
    _assert_nothing_ran()
    assert _state(factory) == (0, 0, 3)


# --- the stored result ---------------------------------------------------


def test_generation_is_stored_as_a_draft_document_and_audited(factory):
    response = _post(factory, additional_instructions="Auf Fristen achten.")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["prompt_version"] == "draft-generation-v1"
    assert body["settings"] == {**REQUEST, "additional_instructions": "Auf Fristen achten."}
    assert body["title"] == "Stellungnahme zur Forderung vom 16.11.2026"
    assert body["document_filename"] == FILE_NAME
    assert body["document_processing_status"] == "Uploaded" and body["embedding_status"] == "Pending"
    assert body["created_by"] == MANAGER.id
    assert body["open_issues"] == ["Zahlungseingang beim Mandanten erfragen."]
    assert body["freshness"] == {"status": "current", "reasons": []}
    assert [s["source_id"] for s in body["sources"]] == ["S1", "S2"]

    [upload] = UPLOADS
    with factory() as db:
        document = db.get(models.Document, body["document_id"])
        assert document.case_id == 1
        assert document.document_role == "draft"
        assert document.file_name == FILE_NAME
        assert document.description == "KI-Entwurf · nicht bestätigt · Stellungnahme an Gegenseite"
        assert document.uploaded_by == "Erika Muster"
        assert document.content_type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        assert document.file_size == len(upload.content)
        assert (document.processing_status, document.embedding_status) == ("Uploaded", "Pending")
        assert document.storage_path == upload.path
        assert upload.path.startswith("documents/generated/") and upload.path.endswith("_" + FILE_NAME)
        assert upload.content_type == document.content_type

        [generation] = db.query(models.DraftGeneration).all()
        [query] = db.query(models.AIQueryLog).all()
        assert generation.id == body["id"] and generation.document_id == document.id
        assert generation.ai_query_id == query.id
        assert generation.case_documents_fingerprint == case_documents_fingerprint(evidence_documents(db, 1))
        assert (query.task_type, query.status, query.prompt_version, query.model_name) == (
            "draft_generation", "Completed", "draft-generation-v1", "test-model")
        assert "Stellungnahme an Gegenseite" in query.question and STRATEGY in query.question
        assert query.output_json["title"] == "Stellungnahme zur Forderung vom 16.11.2026"
        # Case sources only; only the cited one counts as used.
        used = {s.source_id: (s.document_id, s.chunk_id, s.used_in_output) for s in query.sources}
        assert used == {"S1": (1, 10, True), "S2": (1, 11, False)}


def test_docx_is_uploaded_with_label_and_citations(factory):
    assert _post(factory).status_code == 200

    word = WordDocument(BytesIO(UPLOADS[0].content))
    label = "KI-Entwurf · nicht bestätigt · 02.12.2026"
    assert word.sections[0].header.paragraphs[0].text == label
    assert word.sections[0].footer.paragraphs[0].text == label
    body = [p.text for p in word.paragraphs]
    assert body[0] == "Stellungnahme zur Forderung vom 16.11.2026"
    assert "Der Kaufvertrag wurde am 1. März geschlossen (Fundstelle: vertrag.pdf, S. 1)." in body
    assert "Die Zahlung ist nicht eingegangen. [Fundstelle fehlt – prüfen]" in body
    assert "Die Forderung ist unbegründet." in body
    assert body[-2:] == ["Offene Punkte", "Zahlungseingang beim Mandanten erfragen."]


def test_prompt_gets_settings_case_facts_and_sources(factory):
    assert _post(factory, additional_instructions="Auf Fristen achten.").status_code == 200

    [call] = _ai_calls()
    assert call["text_format"] is schemas.DraftGenerationModelAnswer
    assert call["input"][0]["content"] == draft_generation.DRAFT_GENERATION_SYSTEM_PROMPT
    content = call["input"][1]["content"]
    for line in ("Dokumenttyp: Stellungnahme", "Adressat: Gegenseite", f"Strategie: {STRATEGY}",
                 "Ton: Sachlich und bestimmt", "Zusätzliche Vorgabe: Auf Fristen achten.",
                 "Titel: Lieferstreit", "Unternehmen: Muster GmbH", "Externer Kontakt: Kanzlei Gegner",
                 "[S1]", "[S2]", "Dokument: vertrag.pdf"):
        assert line in content


# --- order: queued only after the commit --------------------------------


def test_document_is_queued_only_after_the_commit(factory, monkeypatch):
    seen = []

    def checking_enqueue(db, document_id, **kwargs):
        with factory() as check:
            document = check.get(models.Document, document_id)
            seen.append((document.document_role if document else None,
                         check.query(models.DraftGeneration).filter_by(document_id=document_id).count(),
                         check.query(models.AIQueryLog).one().status))
        return real_enqueue(db, document_id, **kwargs)

    monkeypatch.setattr(route, "enqueue", checking_enqueue)

    body = _post(factory).json()

    assert seen == [("draft", 1, "Completed")]
    with factory() as db:
        [job] = db.query(models.DocumentProcessingJob).all()
        assert (job.document_id, job.status) == (body["document_id"], "Pending")


def test_queue_failure_keeps_the_stored_draft(factory, monkeypatch):
    def failing_enqueue(db, document_id, **kwargs):
        raise RuntimeError("geheimer Queue-Fehler")

    monkeypatch.setattr(route, "enqueue", failing_enqueue)

    response = _post(factory)

    assert response.status_code == 200, response.text
    assert DELETES == []
    with factory() as db:
        assert db.query(models.DraftGeneration).count() == 1
        assert db.query(models.DocumentProcessingJob).count() == 0
        document = db.get(models.Document, response.json()["document_id"])
        assert (document.document_role, document.processing_status) == ("draft", "Uploaded")
        assert db.query(models.AIQueryLog).one().status == "Completed"


# --- failures ------------------------------------------------------------


def _fail_ai(monkeypatch):
    _set_answer(monkeypatch, error=RuntimeError("geheimer interner Fehlertext"))


def _no_title(monkeypatch):
    _set_answer(monkeypatch, _answer(title="  [S1] "))


def _no_paragraph(monkeypatch):
    _set_answer(monkeypatch, _answer(sections=[schemas.DraftGenerationModelSection(
        heading="Leer", paragraphs=[_paragraph("fact", "  [S99] ")])]))


def _unreadable_answer(monkeypatch):
    _set_answer(monkeypatch, parsed_none=True)


def _fail_embedding(monkeypatch):
    def embed(text):
        raise RuntimeError("geheimer Embedding-Fehler")

    monkeypatch.setattr(draft_generation, "create_query_embedding", embed)


def _fail_upload(monkeypatch):
    def upload(path, content, content_type):
        UPLOADS.append(SimpleNamespace(path=path, content=content, content_type=content_type))
        raise RuntimeError("Supabase Storage upload failed (500): geheim")

    monkeypatch.setattr(route, "upload_object", upload)


@pytest.mark.parametrize(("break_it", "uploaded"), [
    (_fail_ai, False),
    (_no_title, False),
    (_no_paragraph, False),
    (_unreadable_answer, False),
    (_fail_embedding, False),
    (_fail_upload, True),
], ids=["ai-error", "no-title", "no-paragraph", "unreadable", "embedding-error", "upload-error"])
def test_failures_store_nothing_and_return_the_fixed_text(factory, monkeypatch, break_it, uploaded):
    break_it(monkeypatch)

    response = _post(factory)

    assert response.status_code == 502
    assert response.json() == {"detail": route.GENERATION_FAILED}
    assert "geheim" not in response.text
    assert bool(UPLOADS) is uploaded
    # Nothing was stored, so there is nothing to delete.
    assert DELETES == []
    with factory() as db:
        assert db.query(models.DraftGeneration).count() == 0
        assert db.query(models.Document).count() == 3
        assert db.query(models.DocumentProcessingJob).count() == 0
        [query] = db.query(models.AIQueryLog).all()
        assert query.status == "Failed"


def _break_the_final_commit(monkeypatch):
    # The fingerprint column is NOT NULL: storing fails after the upload.
    monkeypatch.setattr(route, "case_documents_fingerprint", lambda documents: None)


def test_storage_failure_after_upload_removes_the_object(factory, monkeypatch):
    _break_the_final_commit(monkeypatch)

    response = _post(factory)

    assert response.status_code == 502
    assert response.json() == {"detail": route.GENERATION_FAILED}
    [upload] = UPLOADS
    assert DELETES == [upload.path]
    with factory() as db:
        assert db.query(models.DraftGeneration).count() == 0
        assert db.query(models.Document).count() == 3
        assert db.query(models.DocumentProcessingJob).count() == 0
        [query] = db.query(models.AIQueryLog).all()
        assert query.status == "Failed"
        # The completed audit row belongs to the same commit: it never landed.
        assert query.output_json is None
        assert not any(source.used_in_output for source in query.sources)


def test_failed_removal_still_returns_the_fixed_text(factory, monkeypatch):
    _break_the_final_commit(monkeypatch)

    def delete(path):
        DELETES.append(path)
        raise RuntimeError("Supabase Storage delete failed (500): geheim")

    monkeypatch.setattr(route, "delete_object", delete)

    response = _post(factory)

    assert response.status_code == 502
    assert response.json() == {"detail": route.GENERATION_FAILED}
    assert len(DELETES) == 1
    with factory() as db:
        assert db.query(models.AIQueryLog).one().status == "Failed"


# --- validation in the response -----------------------------------------


def test_validation_rules_in_the_response(factory):
    body = _post(factory).json()

    paragraphs = [(s["heading"], p["kind"], p["text"], p["source_ids"], p["needs_source"])
                  for s in body["sections"] for p in s["paragraphs"]]
    # No paragraph is dropped for a missing source.
    assert paragraphs == [
        ("Sachverhalt", "fact", "Der Kaufvertrag wurde am 1. März geschlossen [S1].", ["S1"], False),
        ("Sachverhalt", "fact", "Die Zahlung ist nicht eingegangen.", [], True),
        ("Sachverhalt", "fact", "Die Gegenseite behauptet eine Teilzahlung.", [], True),
        ("Rechtliche Würdigung", "argument", "Die Forderung ist unbegründet.", [], False),
        ("Rechtliche Würdigung", "request", "Wir weisen die Forderung zurück.", [], False),
        ("Rechtliche Würdigung", "formal", "Mit freundlichen Grüßen", [], False),
    ]
    assert body["needs_source_count"] == 2
    with factory() as db:
        result = db.query(models.DraftGeneration).one().result_json
        assert result["removed_source_ids_count"] == 2
        assert result["needs_source_count"] == 2


# --- GET latest ----------------------------------------------------------


def _store_generation(db, generation_id, *, created_at, document_id=None, fingerprint=None, sources=None):
    db.add(models.DraftGeneration(
        id=generation_id, case_id=1, document_id=document_id, document_filename=f"Entwurf_{generation_id}.docx",
        created_by=1, created_at=created_at, prompt_version="draft-generation-v1",
        settings_json={**REQUEST, "strategy": f"Strategie {generation_id}"},
        case_documents_fingerprint=fingerprint or case_documents_fingerprint(evidence_documents(db, 1)),
        result_json={"title": f"Titel {generation_id}", "sections": [], "open_issues": [], "needs_source_count": 0},
        sources_json=sources if sources is not None else [],
    ))
    db.commit()


def test_latest_is_null_without_generation_and_calls_no_ai(factory):
    assert _latest(factory) is None
    _assert_nothing_ran()
    assert _state(factory) == (0, 0, 3)


@pytest.mark.parametrize("user", [MANAGER, SHAREHOLDER, USER_WITHOUT_ACCESS], ids=lambda u: u.full_name)
def test_latest_returns_the_newest_generation_with_view_rights(factory, user):
    with factory() as db:
        _store_generation(db, 1, created_at=datetime(2026, 11, 20, tzinfo=timezone.utc), document_id=1)
        _store_generation(db, 2, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc), document_id=1)

    body = _latest(factory, user)

    assert body["id"] == 2 and body["title"] == "Titel 2"
    assert body["settings"]["strategy"] == "Strategie 2"
    _assert_nothing_ran()
    assert _state(factory) == (2, 0, 3)


def test_latest_reads_the_document_status_live(factory):
    document_id = _post(factory).json()["document_id"]
    with factory() as db:
        document = db.get(models.Document, document_id)
        document.processing_status, document.embedding_status = "Ready", "Ready"
        db.commit()

    body = _latest(factory)

    assert (body["document_processing_status"], body["embedding_status"]) == ("Ready", "Ready")


def test_stored_generation_is_current_on_read(factory):
    posted = _post(factory).json()

    body = _latest(factory)

    assert body["freshness"] == {"status": "current", "reasons": []}
    assert body == posted


# --- freshness -----------------------------------------------------------


def test_outdated_when_document_deleted(factory):
    document_id = _post(factory).json()["document_id"]
    with factory() as db:
        db.delete(db.get(models.Document, document_id))
        db.commit()

    body = _latest(factory)

    assert body["freshness"] == {"status": "outdated", "reasons": ["document_deleted"]}
    assert body["document_filename"] == FILE_NAME
    assert body["document_processing_status"] is None and body["embedding_status"] is None


def test_outdated_when_document_link_is_null(factory):
    with factory() as db:
        _store_generation(db, 1, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc), document_id=None)

    assert _latest(factory)["freshness"] == {"status": "outdated", "reasons": ["document_deleted"]}


def test_outdated_when_case_documents_changed_but_not_by_another_draft(factory):
    assert _post(factory).status_code == 200
    with factory() as db:
        _document(db, 20, "zweiter_entwurf.docx", role="draft")
        db.commit()
    assert _latest(factory)["freshness"]["status"] == "current"

    with factory() as db:
        _document(db, 21, "neuer_beleg.pdf")
        db.commit()
    assert _latest(factory)["freshness"] == {"status": "outdated", "reasons": ["case_documents_changed"]}


def test_missing_source_chunk_is_marked_unavailable(factory):
    sources = [
        {"source_id": "S1", "chunk_id": 999, "document_id": 1, "filename": "vertrag.pdf", "page_number": 7},
        {"source_id": "S2", "chunk_id": 10, "document_id": 1, "filename": "vertrag.pdf", "page_number": 1},
    ]
    with factory() as db:
        _store_generation(db, 1, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc), document_id=1,
                          sources=sources)

    marked = {s["source_id"]: s["source_unavailable"] for s in _latest(factory)["sources"]}

    assert marked == {"S1": True, "S2": False}


# --- guards --------------------------------------------------------------


def test_search_queries_and_merge(factory, monkeypatch):
    calls = []

    def retrieve(**kwargs):
        calls.append(kwargs)
        n = len(calls)
        return [_hit(1000 + n, 1 + n % 2, 0.5 + n / 1000), _hit(2000, 1, 0.4 + n / 100),
                _hit(3000 + n, OLD_DRAFT_ID, 0.99)]

    monkeypatch.setattr(draft_generation, "retrieve_chunks", retrieve)
    request = schemas.DraftGenerationRequest(**{**REQUEST, "strategy": "S" * 2500},
                                             additional_instructions="Auf Fristen achten.")

    with factory() as db:
        hits = draft_generation.retrieve_generation_evidence(db=db, user=MANAGER, case_id=1, request=request)

    assert EMBEDDED == ["S" * 2000, ("S" * 2500 + "\nStellungnahme\nGegenseite")[:2000],
                        "Auf Fristen achten.", *EVIDENCE_SEARCH_TEXTS]
    assert len(calls) == 6
    assert {c["limit"] for c in calls} == {10}
    assert {c["threshold"] for c in calls} == {0.30}
    assert {c["case_id"] for c in calls} == {1}
    assert OLD_DRAFT_ID not in {h["document_id"] for h in hits}
    assert len({h["chunk_id"] for h in hits}) == len(hits) <= 40
    [shared] = [h for h in hits if h["chunk_id"] == 2000]
    assert shared["similarity"] == pytest.approx(0.4 + 6 / 100)  # highest kept
    # Taken in turns per document.
    assert [h["document_id"] for h in hits[:2]] in ([1, 2], [2, 1])


def test_search_without_additional_instruction_has_five_queries(factory):
    with factory() as db:
        draft_generation.retrieve_generation_evidence(
            db=db, user=MANAGER, case_id=1, request=schemas.DraftGenerationRequest(**REQUEST))

    assert EMBEDDED == [STRATEGY, f"{STRATEGY}\nStellungnahme\nGegenseite", *EVIDENCE_SEARCH_TEXTS]
    assert len(RETRIEVALS) == 5


def test_merge_evidence_hits():
    first = dict(_hit(1, 1, 0.8), marker="first")
    tie = dict(_hit(1, 1, 0.8), marker="second")
    hits = merge_evidence_hits(
        [[first, _hit(2, 1, 0.6), _hit(3, 2, 0.7), _hit(9, 9, 0.99)], [tie, _hit(4, 2, 0.75)]],
        limit=3, exclude_document_ids={9},
    )

    assert [(h["document_id"], h["chunk_id"]) for h in hits] == [(1, 1), (2, 4), (1, 2)]
    assert hits[0]["marker"] == "first"  # the first hit wins a tie


def test_a_draft_is_never_a_source(factory):
    body = _post(factory).json()

    assert {s["document_id"] for s in body["sources"]} == {1}
    with factory() as db:
        assert {s.document_id for s in db.query(models.AIQueryLog).one().sources} == {1}
        assert {d.document_id for d in db.query(models.DraftGeneration).all()} == {body["document_id"]}
    content = _ai_calls()[0]["input"][1]["content"]
    assert "alter_entwurf" not in content and "Beleg 30" not in content


def test_sachverhalt_fingerprint_is_unchanged_by_a_generation(factory):
    def fingerprint():
        with factory() as db:
            tasks, documents = case_intelligence._case_inputs(db, case_id=1)
            return build_input_fingerprint(case=db.get(models.Case, 1), tasks=tasks, documents=documents)

    before = fingerprint()
    assert _post(factory).status_code == 200
    with factory() as db:
        assert db.query(models.Document).count() == 4  # the new draft exists

    assert fingerprint() == before
