"""Deadlines without a fixed date (follow-up to step 25, part 3).

docs/plan.md, "Part 3 follow-up: deadlines without a fixed date". Before,
dropped deadline items and relative deadlines ("innerhalb von 14 Tagen nach
Zugang") went only into ``uncertainty_notes``, which KI-Prüfung does not show.
Now:
- the analysis returns relative deadlines as their own list, with the same
  quote check;
- relative deadlines and dropped items are kept as structured items in
  ``raw_response["undated_deadlines"]``;
- ``GET /cases/{id}/undated-deadlines`` lists them for the latest analysis of
  each document;
- ``POST /cases/{id}/deadlines`` with ``source_suggestion_id`` and
  ``source_item`` ("Als Frist anlegen") takes document, page and passage from
  the stored item and marks the item as created.

SQLite in memory; embeddings, retrieval and the AI call are mocked. No
network, no real database, no real OpenAI.
"""

from datetime import date, datetime, timezone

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
from app.routes import ai, deadlines as deadline_routes
from app.services.case_deadlines import DEADLINE_TYPES


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


OLD = datetime(2026, 1, 1, tzinfo=timezone.utc)
MANAGER_ID = 1
USER_ID = 2
CASE_ID = 1
OTHER_CASE_ID = 2

RELATIVE_QUOTE = "Bitte nehmen Sie innerhalb von 14 Tagen nach Zugang dieses Schreibens Stellung."
MONTH_QUOTE = "Die Zahlung ist binnen eines Monats fällig."
YEAR_QUOTE = "Antwort bis 15.01.0027."
WRONG_DATE_QUOTE = "Bitte zahlen Sie bis zum 20.02.2027."
INVENTED_QUOTE = "Die Berufung ist bis 28.02.2027 zu begründen."

PAGES = {
    1: f"Sehr geehrte Damen und Herren, {RELATIVE_QUOTE} {MONTH_QUOTE}",
    2: f"{YEAR_QUOTE} {WRONG_DATE_QUOTE}",
}


def _relative(deadline_type, quote, trigger=None, description="Kurze Beschreibung", page=9):
    return schemas.RelativeDeadline(
        deadline_type=deadline_type, description=description, source_quote=quote,
        trigger_event=trigger, page=page,
    )


def _dated(deadline_type, due, quote, description="Kurze Beschreibung"):
    return schemas.ExtractedDeadline(
        deadline_type=deadline_type, due_date=due, description=description, source_quote=quote, page=9,
    )


FULL_ANSWER = {
    "deadlines": [
        _dated("Antwortfrist", "0027-01-15", YEAR_QUOTE),           # year incomplete
        _dated("Gerichtsfrist", "2027-02-28", INVENTED_QUOTE),      # quote not in the text
        _dated("Zahlungsfrist", "2027-03-01", WRONG_DATE_QUOTE),    # quote without the date
    ],
    "relative_deadlines": [
        _relative("Antwortfrist", RELATIVE_QUOTE, "Zugang dieses Schreibens", "Stellung nehmen"),
        _relative("Zahlungsfrist", MONTH_QUOTE),
        _relative("Antwortfrist", f"„{RELATIVE_QUOTE}“"),          # the same item twice
        _relative("Sonstige", "Widerspruch ist binnen einer Woche möglich."),  # invented
    ],
}


class World:
    def __init__(self, monkeypatch):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.factory = sessionmaker(bind=self.engine, class_=Session, autoflush=False, expire_on_commit=False)
        self.answer: dict = {}

        def analyze(context):
            return schemas.DocumentAIAnalysis(
                suggested_summary="Schreiben der Gegenseite",
                proposed_case=schemas.SuggestedCaseMatch(case_id=CASE_ID, confidence=0.9),
                deadlines=[item.model_copy() for item in self.answer.get("deadlines", [])],
                relative_deadlines=[item.model_copy() for item in self.answer.get("relative_deadlines", [])],
            )

        monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
        monkeypatch.setattr(ai, "match_cases", lambda **kwargs: [])
        monkeypatch.setattr(ai, "retrieve_chunks", lambda **kwargs: [])
        monkeypatch.setattr(ai, "analysis_model", lambda: "test-model")
        monkeypatch.setattr(ai, "analyze_document_context", analyze)
        monkeypatch.setattr(ai, "refresh_case_embedding", lambda **kwargs: None)
        monkeypatch.setattr(ai, "_create_management_summary_record", lambda *args, **kwargs: None)

        with self.factory() as db:
            db.add(models.User(id=MANAGER_ID, email="m@example.com", full_name="Maria Manager",
                               hashed_password="x", role="Manager", is_active=True))
            db.add(models.User(id=USER_ID, email="u@example.com", full_name="Uwe User",
                               hashed_password="x", role="User", is_active=True))
            for case_id in (CASE_ID, OTHER_CASE_ID):
                db.add(models.Case(id=case_id, title=f"Fall {case_id}", company="Muster GmbH", category="Other",
                                   status="In Progress", risk="Low", created_at=OLD, updated_at=OLD))
            db.add(models.CaseAccess(case_id=CASE_ID, user_id=USER_ID, can_edit=True))
            db.commit()
        self.add_document(1, PAGES)

        app = FastAPI()
        app.include_router(ai.router)
        app.include_router(deadline_routes.router)

        def override_db():
            db = self.factory()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_db
        self.app = app
        self.as_user(MANAGER_ID)
        self.client = TestClient(app)

    def as_user(self, user_id):
        with self.factory() as db:
            user = db.get(models.User, user_id)
        self.app.dependency_overrides[get_current_user] = lambda: user

    def add_document(self, document_id, pages, case_id=CASE_ID, role="evidence"):
        with self.factory() as db:
            db.add(models.Document(
                id=document_id, case_id=case_id, file_name=f"schreiben-{document_id}.pdf",
                storage_path=f"x/{document_id}.pdf", content_type="application/pdf", file_size=1,
                document_role=role, processing_status="Ready", embedding_status="Ready",
                chunk_count=len(pages), uploaded_at=OLD,
            ))
            for index, (page, text) in enumerate(sorted(pages.items())):
                db.add(models.DocumentChunk(
                    id=document_id * 100 + index, document_id=document_id, case_id=case_id, chunk_index=index,
                    content=text, source_type="pdf", page_number=page, metadata_json={},
                    embedding_model="test-embedding",
                ))
            db.commit()

    def analyze(self, document_id=1, answer=None):
        self.answer = FULL_ANSWER if answer is None else answer
        response = self.client.post(f"/documents/{document_id}/analyze")
        assert response.status_code == 200, response.text
        return response.json()["id"]

    def suggestion(self, suggestion_id):
        with self.factory() as db:
            return db.get(models.AIDocumentSuggestion, suggestion_id)

    def undated(self):
        response = self.client.get(f"/cases/{CASE_ID}/undated-deadlines")
        assert response.status_code == 200, response.text
        return response.json()

    def create(self, suggestion_id, key, due="2027-01-20", **extra):
        return self.client.post(f"/cases/{CASE_ID}/deadlines", json={
            "due_date": due, "deadline_type": "Antwortfrist", "description": "Stellung nehmen",
            "source_suggestion_id": suggestion_id, "source_item": key, **extra,
        })

    def rows(self):
        with self.factory() as db:
            return db.query(models.CaseDeadline).order_by(models.CaseDeadline.id).all()


@pytest.fixture
def world(monkeypatch):
    world = World(monkeypatch)
    yield world
    world.engine.dispose()


def _key(items, quote):
    return next(item["item_key"] for item in items if item["source_quote"] == quote)


# --- analysis ---------------------------------------------------------------------


def test_relative_deadlines_and_dropped_items_are_kept_as_structured_items(world):
    suggestion_id = world.analyze()

    stored = world.suggestion(suggestion_id)
    items = stored.raw_response["undated_deadlines"]
    assert [(item["key"], item["kind"], item["deadline_type"], item["source_quote"], item["quote_found"],
             item["source_page"]) for item in items] == [
        ("u0", "relative", "Antwortfrist", RELATIVE_QUOTE, True, 1),
        ("u1", "relative", "Zahlungsfrist", MONTH_QUOTE, True, 1),
        ("u2", "dropped", "Antwortfrist", YEAR_QUOTE, True, 2),
        ("u3", "dropped", "Gerichtsfrist", INVENTED_QUOTE, False, None),
        ("u4", "dropped", "Zahlungsfrist", WRONG_DATE_QUOTE, True, 2),
        ("u5", "dropped", "Sonstige", "Widerspruch ist binnen einer Woche möglich.", False, None),
    ]
    assert items[0]["trigger_event"] == "Zugang dieses Schreibens"
    assert items[0]["description"] == "Stellung nehmen"
    assert items[1]["trigger_event"] is None
    assert items[2]["reason"] == "Frist „Antwortfrist am 15.01.0027“ nicht übernommen: Das Jahr ist unvollständig."
    assert items[2]["ai_due_date"] == "0027-01-15"
    assert "nicht wörtlich" in items[3]["reason"]
    assert "enthält dieses Datum nicht" in items[4]["reason"]
    assert items[5]["reason"] == (
        "Frist „Sonstige ohne festes Datum“ nicht übernommen: "
        "Das Zitat steht nicht wörtlich im analysierten Dokument."
    )
    # The notes stay as before, one per dropped item.
    assert [note for note in stored.raw_response["uncertainty_notes"]] == [item["reason"] for item in items[2:]]
    # The model's own list is kept; nothing without a date enters the deadline list.
    assert len(stored.raw_response["relative_deadlines"]) == 4
    assert world.rows() == []
    assert stored.prompt_version == "document-analysis-v12-relative-deadlines"


def test_an_analysis_without_such_deadlines_stores_an_empty_list(world):
    suggestion_id = world.analyze(answer={})

    assert world.suggestion(suggestion_id).raw_response["undated_deadlines"] == []
    assert world.undated() == []


# --- list -------------------------------------------------------------------------


def test_the_list_shows_the_latest_analysis_of_each_document_only(world):
    world.analyze()
    latest = world.analyze(answer={"relative_deadlines": [_relative("Zahlungsfrist", MONTH_QUOTE)]})
    world.add_document(2, {1: RELATIVE_QUOTE})
    other = world.analyze(2, answer={"relative_deadlines": [_relative("Antwortfrist", RELATIVE_QUOTE)]})
    # A failure marker of the automatic analysis is not an analysis.
    with world.factory() as db:
        db.add(models.AIDocumentSuggestion(document_id=1, current_case_id=CASE_ID, status="Failed",
                                           created_at=OLD, raw_response={}))
        db.commit()

    items = world.undated()

    assert [(item["suggestion_id"], item["document_id"], item["file_name"], item["kind"], item["source_quote"])
            for item in items] == [
        (latest, 1, "schreiben-1.pdf", "relative", MONTH_QUOTE),
        (other, 2, "schreiben-2.pdf", "relative", RELATIVE_QUOTE),
    ]
    assert items[0]["created_deadline_id"] is None


def test_a_rejected_latest_analysis_still_lists_its_items(world):
    suggestion_id = world.analyze()
    assert world.client.post(f"/ai-suggestions/{suggestion_id}/reject").status_code == 200

    assert len(world.undated()) == 6


def test_drafts_and_documents_moved_to_another_case_are_not_listed(world):
    world.add_document(2, {1: RELATIVE_QUOTE}, role="draft")
    world.add_document(3, {1: RELATIVE_QUOTE})
    answer = {"relative_deadlines": [_relative("Antwortfrist", RELATIVE_QUOTE)]}
    with world.factory() as db:
        for document_id in (2, 3):
            db.add(models.AIDocumentSuggestion(
                document_id=document_id, current_case_id=CASE_ID, status="Pending", created_at=OLD,
                raw_response={"undated_deadlines": [{
                    "key": "u0", "kind": "relative", "deadline_type": "Antwortfrist",
                    "source_quote": RELATIVE_QUOTE, "quote_found": True, "source_page": 1,
                }]},
            ))
        db.commit()
        db.get(models.Document, 3).case_id = OTHER_CASE_ID
        db.commit()
    world.analyze(answer=answer)

    assert [item["document_id"] for item in world.undated()] == [1]


def test_users_without_the_manager_role_can_read_the_list(world):
    world.analyze()
    world.as_user(USER_ID)

    assert len(world.undated()) == 6


# --- "Als Frist anlegen" ------------------------------------------------------------


def test_creating_a_deadline_from_a_relative_item_takes_the_source_from_the_item(world):
    suggestion_id = world.analyze()
    key = _key(world.undated(), RELATIVE_QUOTE)

    # The client cannot set the passage.
    response = world.create(suggestion_id, key, source_passage="Erfunden")

    assert response.status_code == 201, response.text
    body = response.json()
    assert (body["due_date"], body["deadline_type"], body["status"]) == ("2027-01-20", "Antwortfrist", "confirmed")
    assert body["source_document_id"] == 1
    assert body["source_file_name"] == "schreiben-1.pdf"
    assert body["source_page"] == 1
    assert body["source_passage"] == RELATIVE_QUOTE
    assert body["source_suggestion_id"] == suggestion_id
    assert body["description"] == "Stellung nehmen"

    items = world.undated()
    created = next(item for item in items if item["item_key"] == key)
    assert created["created_deadline_id"] == body["id"]
    assert sum(item["created_deadline_id"] is None for item in items) == 5

    # A second time is refused and adds nothing.
    again = world.create(suggestion_id, key, due="2027-01-21")
    assert again.status_code == 409
    assert again.json()["detail"] == "Diese Frist wurde bereits angelegt."
    assert len(world.rows()) == 1


def test_a_quote_not_found_in_the_document_is_not_stored_as_the_passage(world):
    suggestion_id = world.analyze()
    key = _key(world.undated(), INVENTED_QUOTE)

    response = world.create(suggestion_id, key)

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["source_document_id"] == 1
    assert body["source_passage"] is None
    assert body["source_page"] is None


def test_a_dropped_item_with_a_found_quote_keeps_its_passage(world):
    suggestion_id = world.analyze()
    key = _key(world.undated(), WRONG_DATE_QUOTE)

    body = world.create(suggestion_id, key, due="2027-03-01").json()

    assert (body["source_passage"], body["source_page"]) == (WRONG_DATE_QUOTE, 2)


def test_an_open_deadline_on_the_same_date_is_confirmed_and_marked_as_created(world):
    suggestion_id = world.analyze()
    with world.factory() as db:
        row = models.CaseDeadline(case_id=CASE_ID, due_date=date(2027, 1, 20), deadline_type="Antwortfrist",
                                  preparation_lead_days=3, status="suggested", created_at=OLD)
        db.add(row)
        db.commit()
        row_id = row.id
    key = _key(world.undated(), RELATIVE_QUOTE)

    response = world.create(suggestion_id, key)

    assert response.status_code == 201, response.text
    assert response.json()["id"] == row_id
    assert response.json()["status"] == "confirmed"
    assert next(item for item in world.undated() if item["item_key"] == key)["created_deadline_id"] == row_id


@pytest.mark.parametrize(
    "change, detail",
    [
        ({"source_item": None}, "Analyse und Eintrag müssen zusammen angegeben werden."),
        ({"source_suggestion_id": None}, "Analyse und Eintrag müssen zusammen angegeben werden."),
        ({"source_item": "u99"}, "Dieser Eintrag ist in der Dokumentanalyse nicht vorhanden."),
        ({"source_suggestion_id": 999}, "Die Dokumentanalyse gehört nicht zu diesem Fall."),
    ],
)
def test_invalid_source_references_are_refused(world, change, detail):
    suggestion_id = world.analyze()
    payload = {"source_suggestion_id": suggestion_id, "source_item": "u0", **change}

    response = world.client.post(f"/cases/{CASE_ID}/deadlines", json={
        "due_date": "2027-01-20", "deadline_type": "Antwortfrist", **payload,
    })

    assert response.status_code == 422
    assert response.json()["detail"] == detail
    assert world.rows() == []


def test_an_analysis_of_another_case_is_refused(world):
    world.add_document(2, {1: RELATIVE_QUOTE}, case_id=OTHER_CASE_ID)
    with world.factory() as db:
        other = models.AIDocumentSuggestion(
            document_id=2, current_case_id=OTHER_CASE_ID, status="Pending", created_at=OLD,
            raw_response={"undated_deadlines": [{
                "key": "u0", "kind": "relative", "deadline_type": "Antwortfrist",
                "source_quote": RELATIVE_QUOTE, "quote_found": True, "source_page": 1,
            }]},
        )
        db.add(other)
        db.commit()
        other_id = other.id

    response = world.create(other_id, "u0")

    assert response.status_code == 422
    assert world.rows() == []


def test_only_managers_create_deadlines_from_an_item(world):
    suggestion_id = world.analyze()
    world.as_user(USER_ID)

    response = world.create(suggestion_id, "u0")

    assert response.status_code == 403
    assert world.rows() == []
    assert world.suggestion(suggestion_id).undated_handled == {}


# --- prompt and pure functions --------------------------------------------------------


def test_prompt_v12_asks_for_relative_deadlines_in_their_own_list():
    from app.prompts import document_analysis

    prompt = document_analysis.SYSTEM_PROMPT
    assert document_analysis.DOCUMENT_ANALYSIS_PROMPT_VERSION == "document-analysis-v12-relative-deadlines"
    assert "nenne sie stattdessen in `uncertainty_notes`" not in prompt
    for phrase in (
        "erfasse sie stattdessen in `relative_deadlines`",
        "Für `relative_deadlines` gelten folgende Regeln:",
        "Berechne kein Datum.",
        "das den Zeitraum enthält",
        "`trigger_event`: das Ereignis, mit dem die Frist beginnt",
    ):
        assert phrase in prompt, phrase

    schema = schemas.DocumentAIAnalysis.model_json_schema()
    assert "relative_deadlines" in schema["properties"]
    item = schema["$defs"]["RelativeDeadline"]
    assert set(item["properties"]) == {"deadline_type", "description", "source_quote", "trigger_event", "page"}
    assert set(item["required"]) >= {"deadline_type", "description", "source_quote"}
    assert item["properties"]["deadline_type"]["enum"] == list(DEADLINE_TYPES)


def test_relative_quotes_are_compared_like_dated_ones():
    from app.services.deadline_extraction import vet_relative_deadlines

    chunks = [{"content": "Bitte zah-\nlen Sie binnen\neines Monats.", "page_number": 3}]
    kept, dropped = vet_relative_deadlines(
        [_relative("Zahlungsfrist", '"Bitte zahlen Sie binnen eines Monats."', page=None)], chunks,
    )
    assert dropped == []
    assert kept[0]["source_page"] == 3
    assert kept[0]["source_quote"] == "Bitte zahlen Sie binnen eines Monats."
