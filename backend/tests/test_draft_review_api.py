"""Draft review endpoints (Schriftsatz prüfen).

``POST /cases/:id/draft-reviews`` reviews a DOCX/PDF draft of the case
against the case evidence and a required strategy. It needs edit rights,
marks the document as a draft (never evidence again), records the draft
chunks (D…) and the case sources (S…) in ``ai_queries``, validates the
model's points and stores the review. ``GET …/draft-reviews/latest`` returns
the newest stored review or null and never calls the AI.

OpenAI, embeddings and vector retrieval are mocked; SQLite stands in for
PostgreSQL.
"""

from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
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
from app.routes import draft_review as route
from app.services import ai_provider, draft_review
from app.services.draft_review import (
    case_documents_fingerprint,
    evidence_documents,
    retrieve_draft_evidence,
    spread_evenly,
    validate_draft_review,
)
from app.services.draft_text import DraftPassageText


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


TABLES = [
    models.User.__table__,
    models.Case.__table__,
    models.CaseAccess.__table__,
    models.Document.__table__,
    models.DocumentChunk.__table__,
    models.AIQueryLog.__table__,
    models.AIQuerySourceLog.__table__,
    models.DraftReview.__table__,
]

MANAGER = models.User(id=1, role="Manager", is_active=True, full_name="Erika Muster")
VIEWER_WITH_ACCESS = models.User(id=2, role="User", is_active=True, full_name="Nur Lesen")
SHAREHOLDER = models.User(id=3, role="Shareholder", is_active=True, full_name="Gesellschafter")
USER_WITHOUT_ACCESS = models.User(id=4, role="User", is_active=True, full_name="Ohne Zugriff")
EDITOR = models.User(id=5, role="User", is_active=True, full_name="Bearbeiter")

DRAFT_ID = 5
PARAGRAPHS = [
    "Der Kläger verlangt die Lieferung der Ware.",
    "Die Teilzahlung über 5.000 Euro wurde am 3. März geleistet.",
    "Die Beklagte hat die Lieferung grundlos verweigert.",
]
PROCESSED = datetime(2026, 11, 20, 10, 0, tzinfo=timezone.utc)
STRATEGY = "Klageabweisung; Teilzahlung bestreiten."

AI_INPUTS: list = []
RETRIEVALS: list = []


def _document(db, document_id, file_name, *, case_id=1, status="Ready", embedding="Ready", processed=PROCESSED):
    db.add(models.Document(id=document_id, case_id=case_id, file_name=file_name, storage_path=f"d/{document_id}",
                           content_type="application/octet-stream", file_size=10, processing_status=status,
                           embedding_status=embedding, chunk_count=1, processed_at=processed,
                           uploaded_at=datetime(2026, 11, 1, tzinfo=timezone.utc)))


def _chunk(db, chunk_id, document_id, content, *, index=0, page=None, part="body", case_id=1):
    db.add(models.DocumentChunk(id=chunk_id, document_id=document_id, case_id=case_id, chunk_index=index,
                                content=content, source_type="docx", page_number=page,
                                metadata_json={"docx_part": part} if part else {},
                                embedding_model="test-embedding"))


def _hit(chunk_id, document_id, similarity, page=1, file_name="vertrag.pdf"):
    return dict(chunk_id=chunk_id, document_id=document_id, case_id=1, file_name=file_name,
                content=f"Beleg {chunk_id}: Zahlung ist nicht eingegangen.", source_type="pdf",
                page_number=page, sheet_name=None, email_section=None, metadata={}, similarity=similarity)


def _answer(*points):
    return schemas.DraftReviewModelAnswer(points=[schemas.DraftReviewModelPoint(**p) for p in points])


DEFAULT_ANSWER = _answer(
    dict(kind="contradiction", title="Teilzahlung nicht belegt", explanation="Der Kontoauszug zeigt keinen Eingang.",
         impact="Hoch", draft_passage_id="E2",
         draft_quote="Die Teilzahlung über 5.000 Euro wurde am 3. März geleistet",
         supporting_source_ids=["S9"], contradicting_source_ids=["S1"]),
)


@pytest.fixture
def factory(monkeypatch):
    AI_INPUTS.clear()
    RETRIEVALS.clear()
    monkeypatch.setattr(ai_provider.OpenAIProvider, "__init__", _forbidden("OpenAIProvider"))
    monkeypatch.setattr(route, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(draft_review, "create_query_embedding", lambda text: [0.5, 0.5])

    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine, tables=TABLES)
    session_factory = sessionmaker(bind=engine, class_=Session, autoflush=False, expire_on_commit=False)

    def retrieve(**kwargs):
        with session_factory() as check:
            RETRIEVALS.append({**kwargs, "draft_role": check.get(models.Document, DRAFT_ID).document_role})
        # A draft hit is dropped even if retrieval returned one.
        return [_hit(10, 1, 0.9), _hit(11, 1, 0.7, page=2), _hit(51, DRAFT_ID, 0.99, file_name="x")]

    monkeypatch.setattr(draft_review, "retrieve_chunks", retrieve)
    _set_answer(monkeypatch, DEFAULT_ANSWER)

    with session_factory() as db:
        db.add(models.Case(id=1, title="Lieferstreit", company="Muster GmbH",
                           category="Vertragsrecht", status="In Progress", risk="Medium"))
        db.add(models.Case(id=2, title="Anderer Fall", company="Andere GmbH",
                           category="Vertragsrecht", status="New", risk="Low"))
        db.add(models.CaseAccess(case_id=1, user_id=2, can_edit=False))
        db.add(models.CaseAccess(case_id=1, user_id=5, can_edit=True))
        _document(db, 1, "vertrag.pdf")
        _chunk(db, 10, 1, "Vertrag Seite 1", page=1, part=None)
        _chunk(db, 11, 1, "Vertrag Seite 2", index=1, page=2, part=None)
        _document(db, DRAFT_ID, "Entwurf_Stellungnahme.docx")
        _chunk(db, 50, DRAFT_ID, "[Kopfzeile] Kanzlei Muster", part="header")
        _chunk(db, 51, DRAFT_ID, "\n".join(PARAGRAPHS), index=1)
        _document(db, 6, "fremd.docx", case_id=2)
        _chunk(db, 60, 6, "Fremder Fall", case_id=2)
        _document(db, 7, "tabelle.xlsx")
        _chunk(db, 70, 7, "Tabelle")
        _document(db, 8, "neu.docx", status="Processing", embedding="Pending", processed=None)
        _document(db, 9, "lang.docx")
        _chunk(db, 90, 9, "a" * 60_001)
        db.commit()
    yield session_factory
    engine.dispose()


def _forbidden(name):
    def call(*args, **kwargs):
        AI_INPUTS.append(name)
        raise AssertionError(f"AI path called: {name}")
    return call


def _set_answer(monkeypatch, answer=None, error=None):
    def parse(**kwargs):
        AI_INPUTS.append(kwargs)
        if error is not None:
            raise error
        return SimpleNamespace(output_parsed=answer)

    monkeypatch.setattr(draft_review, "get_ai_provider", lambda: SimpleNamespace(structured_parse=parse))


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


def _post(factory, user=MANAGER, **payload):
    body = {"document_id": DRAFT_ID, "strategy": STRATEGY, **payload}
    return _client(factory, user).post("/cases/1/draft-reviews", json=body)


def _state(factory, document_id=DRAFT_ID):
    with factory() as db:
        return (db.query(models.DraftReview).count(), db.query(models.AIQueryLog).count(),
                db.get(models.Document, document_id).document_role)


# --- rights and checks ---------------------------------------------------


@pytest.mark.parametrize("user", [VIEWER_WITH_ACCESS, SHAREHOLDER, USER_WITHOUT_ACCESS], ids=lambda u: u.full_name)
def test_view_only_users_get_403_and_nothing_runs(factory, user):
    response = _post(factory, user)

    assert response.status_code == 403, response.text
    assert AI_INPUTS == [] and RETRIEVALS == []
    assert _state(factory) == (0, 0, "evidence")


def test_user_with_edit_access_can_start_a_review(factory):
    assert _post(factory, EDITOR).status_code == 200


@pytest.mark.parametrize(("document_id", "status", "detail"), [
    (6, 404, "Dokument nicht gefunden"),
    (404, 404, "Dokument nicht gefunden"),
    (7, 422, "Als Entwurf können nur DOCX- und PDF-Dokumente geprüft werden."),
    (8, 409, "Der Entwurf ist noch nicht verarbeitet."),
    (9, 422, "Der Entwurf ist zu lang für die Prüfung."),
])
def test_refused_documents_change_nothing(factory, document_id, status, detail):
    response = _post(factory, document_id=document_id)

    assert response.status_code == status, response.text
    assert response.json()["detail"] == detail
    assert AI_INPUTS == [] and RETRIEVALS == []
    with factory() as db:
        assert db.query(models.DraftReview).count() == 0
        assert db.query(models.AIQueryLog).count() == 0
        assert {d.document_role for d in db.query(models.Document).all()} == {"evidence"}


@pytest.mark.parametrize("payload", [{"strategy": None}, {"strategy": "   "}, {"strategy": "x" * 3001}])
def test_strategy_is_required(factory, payload):
    body = {"document_id": DRAFT_ID, **payload}
    if body["strategy"] is None:
        del body["strategy"]

    response = _client(factory).post("/cases/1/draft-reviews", json=body)

    assert response.status_code == 422
    assert AI_INPUTS == []
    assert _state(factory) == (0, 0, "evidence")


def test_unknown_case_is_404(factory):
    response = _client(factory).post("/cases/99/draft-reviews", json={"document_id": DRAFT_ID, "strategy": STRATEGY})
    assert response.status_code == 404


# --- successful review ---------------------------------------------------


def test_review_is_stored_and_audited(factory):
    response = _post(factory, additional_instructions="Auf Fristen achten.")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["document_id"] == DRAFT_ID
    assert body["document_filename"] == "Entwurf_Stellungnahme.docx"
    assert body["prompt_version"] == "draft-review-v1"
    assert body["strategy"] == STRATEGY
    assert body["additional_instructions"] == "Auf Fristen achten."
    assert body["draft_incomplete"] is False
    assert body["freshness"] == {"status": "current", "reasons": []}
    [point] = body["points"]
    assert point["impact"] == "Hoch"
    assert point["supporting_source_ids"] == []  # S9 does not exist
    assert point["contradicting_source_ids"] == ["S1"]
    assert [(p["passage_id"], p["paragraph"], p["text"]) for p in body["passages"]] == [
        ("E1", 1, PARAGRAPHS[0]), ("E2", 2, PARAGRAPHS[1])]
    # Case sources only: the draft is never one of them.
    assert {s["document_id"] for s in body["sources"]} == {1}
    assert [s["source_id"] for s in body["sources"]] == ["S1", "S2"]

    with factory() as db:
        assert db.get(models.Document, DRAFT_ID).document_role == "draft"
        [review] = db.query(models.DraftReview).all()
        assert review.created_by == 1 and review.case_id == 1
        [query] = db.query(models.AIQueryLog).all()
        assert (query.task_type, query.status, query.prompt_version) == ("draft_review", "Completed", "draft-review-v1")
        assert review.ai_query_id == query.id
        used = {s.source_id: (s.document_id, s.chunk_id, s.used_in_output) for s in query.sources}
        assert used == {"S1": (1, 10, True), "S2": (1, 11, False),
                        "D1": (DRAFT_ID, 50, True), "D2": (DRAFT_ID, 51, True)}

    # The role was already "draft" when the case evidence was searched.
    assert RETRIEVALS and {r["draft_role"] for r in RETRIEVALS} == {"draft"}
    assert {r["case_id"] for r in RETRIEVALS} == {1}
    [call] = [item for item in AI_INPUTS if isinstance(item, dict)]
    assert call["text_format"] is schemas.DraftReviewModelAnswer
    user_content = call["input"][1]["content"]
    assert "[E2] (Abs. 2)\n" + PARAGRAPHS[1] in user_content
    assert "Kopfzeile" not in user_content
    assert STRATEGY in user_content and "Auf Fristen achten." in user_content
    assert "[S1]" in user_content


def test_validation_rules(factory, monkeypatch):
    base = dict(explanation="Erklärung.", impact="Mittel")
    _set_answer(monkeypatch, _answer(
        # kept, quote verbatim after whitespace normalisation
        dict(kind="wording_risk", title="Zu weit", draft_passage_id="E2",
             draft_quote="Die  Teilzahlung\nüber 5.000 Euro", **base),
        # kept, quote not verbatim -> null
        dict(kind="missing_evidence", title="Verweigerung unbelegt", draft_passage_id="E3",
             draft_quote="Die Beklagte verweigerte die Lieferung", supporting_source_ids=["S2"], **base),
        # duplicate of the first -> removed
        dict(kind="wording_risk", title="zu  weit", draft_passage_id="E2", **base),
        # unknown passage -> unsupported
        dict(kind="strategy_conflict", title="Passt nicht", draft_passage_id="E99", **base),
        # contradiction without valid contradicting source -> unsupported
        dict(kind="contradiction", title="Widerspruch", draft_passage_id="E1",
             contradicting_source_ids=["S7"], **base),
    ))

    body = _post(factory).json()

    assert [(p["kind"], p["draft_passage_id"], p["draft_quote"]) for p in body["points"]] == [
        ("wording_risk", "E2", "Die  Teilzahlung\nüber 5.000 Euro"),
        ("missing_evidence", "E3", None),
    ]
    assert body["points"][1]["supporting_source_ids"] == ["S2"]
    assert body["unsupported_points"] == 2
    assert [p["passage_id"] for p in body["passages"]] == ["E1", "E2", "E3"]


def test_at_most_ten_points_are_kept():
    passages = [DraftPassageText(f"E{i}", i, None, f"Absatz {i}") for i in range(1, 13)]
    answer = _answer(*[dict(kind="legal_risk", title=f"Risiko {i}", explanation="x", draft_passage_id=f"E{i}")
                       for i in range(1, 13)])

    outcome = validate_draft_review(answer, passages, [])

    assert [p.draft_passage_id for p in outcome.points] == [f"E{i}" for i in range(1, 11)]


def test_ai_failure_stores_nothing_and_hides_the_error(factory, monkeypatch):
    _set_answer(monkeypatch, error=RuntimeError("geheimer interner Fehlertext"))

    response = _post(factory)

    assert response.status_code == 502
    assert response.json()["detail"] == route.REVIEW_FAILED
    assert "geheim" not in response.text
    with factory() as db:
        assert db.query(models.DraftReview).count() == 0
        [query] = db.query(models.AIQueryLog).all()
        assert query.status == "Failed"
        # Chosen as a draft: stays a draft although the review failed.
        assert db.get(models.Document, DRAFT_ID).document_role == "draft"


# --- case evidence -------------------------------------------------------


def test_evidence_uses_spread_draft_embeddings_and_the_strategy(monkeypatch):
    calls = []

    def retrieve(**kwargs):
        calls.append(kwargs)
        n = len(calls)
        return [_hit(1000 + n, 1 + n % 3, 0.5 + n / 1000), _hit(2000, 1, 0.4 + n / 100),
                _hit(3000 + n, DRAFT_ID, 0.99)]

    monkeypatch.setattr(draft_review, "retrieve_chunks", retrieve)
    monkeypatch.setattr(draft_review, "create_query_embedding", lambda text: [9.0])
    chunks = [SimpleNamespace(id=i, embedding=[float(i)]) for i in range(50)] + [SimpleNamespace(id=99, embedding=None)]

    hits = retrieve_draft_evidence(db=None, user=MANAGER, case_id=1, draft_document_id=DRAFT_ID,
                                   draft_chunks=chunks, strategy=STRATEGY)

    assert len(calls) == 31
    assert calls[0]["query_embedding"] == [0.0] and calls[29]["query_embedding"] == [49.0]
    assert calls[30]["query_embedding"] == [9.0]
    assert {c["limit"] for c in calls} == {6} and {c["case_id"] for c in calls} == {1}
    assert DRAFT_ID not in {h["document_id"] for h in hits}
    assert len(hits) <= 40
    assert len({h["chunk_id"] for h in hits}) == len(hits)
    shared = [h for h in hits if h["chunk_id"] == 2000]
    assert shared and shared[0]["similarity"] == pytest.approx(0.4 + 31 / 100)  # highest kept
    # Taken in turns per document.
    assert len({h["document_id"] for h in hits[:3]}) == 3


def test_spread_evenly_keeps_first_and_last():
    assert spread_evenly(list(range(100)), 5) == [0, 25, 50, 74, 99]
    assert spread_evenly([1, 2], 30) == [1, 2]


# --- GET latest and freshness -------------------------------------------


def _store_review(db, review_id, *, created_at, fingerprint=None, processed=PROCESSED, sources=None, document_id=DRAFT_ID):
    # As in POST: the reviewed document is a draft before the fingerprint is taken.
    db.get(models.Document, DRAFT_ID).document_role = "draft"
    db.flush()
    db.add(models.DraftReview(
        id=review_id, case_id=1, document_id=document_id, document_filename="Entwurf_Stellungnahme.docx",
        created_by=1, created_at=created_at, prompt_version="draft-review-v1",
        strategy_json={"strategy": f"Strategie {review_id}"}, draft_processed_at=processed,
        case_documents_fingerprint=fingerprint or case_documents_fingerprint(evidence_documents(db, 1)),
        result_json={"points": [], "passages": [], "unsupported_points": 0},
        sources_json=sources if sources is not None else [],
    ))
    db.commit()


def _latest(factory, user=MANAGER):
    response = _client(factory, user).get("/cases/1/draft-reviews/latest")
    assert response.status_code == 200, response.text
    return response.json()


def test_latest_is_null_without_review_and_calls_no_ai(factory):
    assert _latest(factory) is None
    assert AI_INPUTS == [] and RETRIEVALS == []
    assert _state(factory) == (0, 0, "evidence")


@pytest.mark.parametrize("user", [MANAGER, SHAREHOLDER, USER_WITHOUT_ACCESS], ids=lambda u: u.full_name)
def test_latest_returns_the_newest_review_with_view_rights(factory, user):
    with factory() as db:
        _store_review(db, 1, created_at=datetime(2026, 11, 20, tzinfo=timezone.utc))
        _store_review(db, 2, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc))

    body = _latest(factory, user)

    assert body["id"] == 2 and body["strategy"] == "Strategie 2"
    assert body["freshness"] == {"status": "current", "reasons": []}
    assert AI_INPUTS == [] and RETRIEVALS == []
    with factory() as db:
        assert db.query(models.DraftReview).count() == 2 and db.query(models.AIQueryLog).count() == 0


def test_stored_review_from_post_is_current_on_read(factory):
    assert _post(factory).status_code == 200
    body = _latest(factory)
    assert body["freshness"] == {"status": "current", "reasons": []}
    assert len(body["points"]) == 1


def test_outdated_when_draft_reprocessed(factory):
    with factory() as db:
        _store_review(db, 1, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc))
        db.get(models.Document, DRAFT_ID).processed_at = datetime(2026, 11, 29, tzinfo=timezone.utc)
        db.commit()

    assert _latest(factory)["freshness"] == {"status": "outdated", "reasons": ["draft_reprocessed"]}


def test_outdated_when_draft_deleted(factory):
    with factory() as db:
        _store_review(db, 1, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc), document_id=None)

    body = _latest(factory)
    assert body["freshness"] == {"status": "outdated", "reasons": ["draft_deleted"]}
    assert body["document_filename"] == "Entwurf_Stellungnahme.docx"


def test_outdated_when_case_documents_changed_but_not_by_another_draft(factory):
    with factory() as db:
        _store_review(db, 1, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc))
        _document(db, 20, "zweiter_entwurf.docx")
        db.flush()
        db.get(models.Document, 20).document_role = "draft"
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
        _store_review(db, 1, created_at=datetime(2026, 11, 28, tzinfo=timezone.utc), sources=sources)

    marked = {s["source_id"]: s["source_unavailable"] for s in _latest(factory)["sources"]}

    assert marked == {"S1": True, "S2": False}
