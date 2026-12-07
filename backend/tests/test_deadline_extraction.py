"""Deadline extraction from the document analysis (step 25, part 3).

docs/plan.md, "Several deadlines per case (step 25)". The analysis returns
every deadline of a document; each is stored as a ``suggested`` row of the
case unless
- its quote is not in the analysed document's text or does not contain the
  date (dropped and noted in ``uncertainty_notes``), or
- the case already has a deadline with the same date and type that is open,
  rejected or done (no new suggestion; a rejected one is never proposed again).
A new analysis outdates only earlier analyses of the same document. Approving
an analysis confirms no deadline; deadlines are confirmed in the list.

The traps below are mocked AI answers: an invoice date, an instalment date
and an expired offer, each with a quote that is not in the text or names
another date; a quote missing from the text; a quote from another document;
duplicates within one answer and against the case's open, rejected and done
deadlines. The code check cannot recognise a correctly quoted date that is not
a deadline; keeping those out is the prompt's part (tested as text here,
checked on real documents on staging).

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
from app.routes import ai
from app.services.case_deadlines import DEADLINE_TYPES


@compiles(JSONB, "sqlite")
def _jsonb_as_sqlite_json(element, compiler, **kw):  # test-only DDL shim
    return "JSON"


OLD = datetime(2026, 1, 1, tzinfo=timezone.utc)
MANAGER_ID = 1
CASE_ID = 1

# The analysed letter, one chunk per page.
PAGES = {
    1: (
        "Sehr geehrte Damen und Herren, Rechnungsdatum: 02.11.2026. Wir haben die Ware "
        "im Lieferzeitraum 01.10.2026 bis 10.10.2026 geliefert."
    ),
    2: (
        "Bitte nehmen Sie bis zum 15. Januar 2027 zu unserer Forderung Stellung. Den offenen "
        "Betrag zahlen Sie bitte bis 15.1.27 auf unser Konto. Die Raten sind jeweils zum "
        "01.03.2027 fällig."
    ),
    3: (
        "Unser Angebot vom 01.09.2026 galt bis zum 30.09.2026. Erfolgt keine Zahlung, reichen "
        "wir spätestens am 20.02.2027 Klage ein."
    ),
}
OTHER_DOCUMENT_TEXT = "Die Gegenseite muss bis 31.03.2027 antworten."

RESPONSE_DEADLINE = ("Antwortfrist", "2027-01-15", "Bitte nehmen Sie bis zum 15. Januar 2027 zu unserer Forderung Stellung.")
PAYMENT_DEADLINE = ("Zahlungsfrist", "2027-01-15", "Den offenen Betrag zahlen Sie bitte bis 15.1.27 auf unser Konto.")
LAWSUIT_DEADLINE = ("Sonstige", "2027-02-20", "Erfolgt keine Zahlung, reichen wir spätestens am 20.02.2027 Klage ein.")

TRAPS = [
    # Invoice date with an invented payment quote.
    ("Zahlungsfrist", "2026-11-02", "Zahlbar bis 02.11.2026."),
    # Instalment date under another date than the quoted one.
    ("Zahlungsfrist", "2027-04-01", "Die Raten sind jeweils zum 01.03.2027 fällig."),
    # Offer expired at the document date, paraphrased.
    ("Vertragsfrist", "2026-09-30", "Das Angebot gilt bis 30.09.2026."),
    # Quote missing from the text.
    ("Gerichtsfrist", "2027-02-28", "Die Berufung ist bis 28.02.2027 zu begründen."),
    # Quote from another document of the case (it is in the context).
    ("Antwortfrist", "2027-03-31", OTHER_DOCUMENT_TEXT),
]


def _item(deadline_type, due, quote, page=9, description="Kurze Beschreibung"):
    return schemas.ExtractedDeadline(
        deadline_type=deadline_type, due_date=due, description=description, source_quote=quote, page=page,
    )


class World:
    def __init__(self, monkeypatch):
        self.engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(self.engine)
        self.factory = sessionmaker(bind=self.engine, class_=Session, autoflush=False, expire_on_commit=False)
        self.answer: list[schemas.ExtractedDeadline] = []
        self.contexts: list[str] = []

        def analyze(context):
            self.contexts.append(context)
            return schemas.DocumentAIAnalysis(
                suggested_summary="Mahnung der Gegenseite",
                proposed_case=schemas.SuggestedCaseMatch(case_id=CASE_ID, confidence=0.9),
                deadlines=[item.model_copy() for item in self.answer],
            )

        def retrieve(**kwargs):
            # A chunk of another document of the case is part of the context.
            return [{
                "chunk_id": 900, "document_id": 2, "case_id": CASE_ID,
                "content": OTHER_DOCUMENT_TEXT, "page_number": 1, "similarity": 0.8,
            }]

        monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
        monkeypatch.setattr(ai, "match_cases", lambda **kwargs: [])
        monkeypatch.setattr(ai, "retrieve_chunks", retrieve)
        monkeypatch.setattr(ai, "analysis_model", lambda: "test-model")
        monkeypatch.setattr(ai, "analyze_document_context", analyze)
        monkeypatch.setattr(ai, "refresh_case_embedding", lambda **kwargs: None)
        monkeypatch.setattr(ai, "_create_management_summary_record", lambda *args, **kwargs: None)

        with self.factory() as db:
            db.add(models.User(id=MANAGER_ID, email="m@example.com", full_name="Maria Manager",
                               hashed_password="x", role="Manager", is_active=True))
            db.add(models.Case(id=CASE_ID, title="Lieferstreit", company="Muster GmbH", category="Other",
                               status="In Progress", risk="Low", created_at=OLD, updated_at=OLD))
            db.commit()
        self.add_document(1, PAGES)
        self.add_document(2, {1: OTHER_DOCUMENT_TEXT})

        app = FastAPI()
        app.include_router(ai.router)

        def override_db():
            db = self.factory()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_db
        with self.factory() as db:
            manager = db.get(models.User, MANAGER_ID)
        app.dependency_overrides[get_current_user] = lambda: manager
        self.client = TestClient(app)

    def add_document(self, document_id, pages, case_id=CASE_ID):
        with self.factory() as db:
            db.add(models.Document(
                id=document_id, case_id=case_id, file_name=f"schreiben-{document_id}.pdf",
                storage_path=f"x/{document_id}.pdf", content_type="application/pdf", file_size=1,
                processing_status="Ready", embedding_status="Ready", chunk_count=len(pages), uploaded_at=OLD,
            ))
            for index, (page, text) in enumerate(sorted(pages.items())):
                db.add(models.DocumentChunk(
                    id=document_id * 100 + index, document_id=document_id, case_id=case_id, chunk_index=index,
                    content=text, source_type="pdf", page_number=page, metadata_json={},
                    embedding_model="test-embedding",
                ))
            db.commit()

    def add_deadline(self, deadline_type, due, status, **changes):
        with self.factory() as db:
            row = models.CaseDeadline(
                case_id=CASE_ID, due_date=date.fromisoformat(due), deadline_type=deadline_type,
                preparation_lead_days=3, status=status, created_at=OLD, **changes,
            )
            db.add(row)
            db.commit()
            return row.id

    def analyze(self, document_id=1):
        response = self.client.post(f"/documents/{document_id}/analyze")
        assert response.status_code == 200, response.text
        return response.json()

    def rows(self):
        with self.factory() as db:
            return db.query(models.CaseDeadline).order_by(models.CaseDeadline.id).all()

    def suggestions(self):
        with self.factory() as db:
            return db.query(models.AIDocumentSuggestion).order_by(models.AIDocumentSuggestion.id).all()

    def history(self):
        with self.factory() as db:
            return [(row.change, row.note) for row in db.query(models.History).order_by(models.History.id)]


@pytest.fixture
def world(monkeypatch):
    world = World(monkeypatch)
    yield world
    world.engine.dispose()


def _keys(rows):
    return [(row.due_date.isoformat(), row.deadline_type, row.status) for row in rows]


# --- extraction and the code check --------------------------------------------


def test_every_real_deadline_is_suggested_and_the_traps_are_dropped_with_a_note(world):
    world.answer = [
        _item(*RESPONSE_DEADLINE, description="Zur Forderung Stellung nehmen"),
        _item(*PAYMENT_DEADLINE),
        _item(*LAWSUIT_DEADLINE),
        _item(*LAWSUIT_DEADLINE),  # the same deadline twice in one answer
        *[_item(*trap) for trap in TRAPS],
    ]

    body = world.analyze()

    rows = world.rows()
    assert _keys(rows) == [
        ("2027-01-15", "Antwortfrist", "suggested"),
        ("2027-01-15", "Zahlungsfrist", "suggested"),
        ("2027-02-20", "Sonstige", "suggested"),
    ]
    [suggestion] = world.suggestions()
    first = rows[0]
    assert first.source_document_id == 1
    assert first.source_page == 2  # from the chunk, not the model's page 9
    assert first.source_passage == RESPONSE_DEADLINE[2]
    assert first.source_suggestion_id == suggestion.id
    assert first.description == "Zur Forderung Stellung nehmen"
    assert first.created_by == MANAGER_ID
    assert first.confirmed_at is None
    assert first.preparation_lead_days == 3  # default of Antwortfrist
    assert rows[2].source_page == 3
    assert rows[2].preparation_lead_days == 3  # default of Sonstige

    notes = suggestion.raw_response["uncertainty_notes"]
    for _, due, _ in TRAPS:
        label = date.fromisoformat(due).strftime("%d.%m.%Y")
        assert sum(label in note for note in notes) == 1, (label, notes)
    assert any("nicht wörtlich" in note for note in notes)
    assert any("enthält dieses Datum nicht" in note for note in notes)

    assert [(item["deadline_type"], item["due_date"], item["source_page"], item["outcome"])
            for item in body["extracted_deadlines"]] == [
        ("Antwortfrist", "2027-01-15", 2, "suggested"),
        ("Zahlungsfrist", "2027-01-15", 2, "suggested"),
        ("Sonstige", "2027-02-20", 3, "suggested"),
    ]
    # The earliest kept deadline stays in the single fields (management context).
    assert body["suggested_deadline"] == "2027-01-15"
    assert body["deadline_source"] == RESPONSE_DEADLINE[2]
    # The model's own list is kept for traceability.
    assert len(suggestion.raw_response["ai_deadlines"]) == 4 + len(TRAPS)
    assert suggestion.prompt_version == "document-analysis-v12-relative-deadlines"

    [(change, note)] = world.history()
    assert change == "KI-Fristen vorgeschlagen"
    assert "schreiben-1.pdf" in note
    assert "Antwortfrist am 15.01.2027" in note
    assert "Sonstige am 20.02.2027" in note


def test_no_deadline_found_adds_no_row_and_no_history(world):
    world.answer = [_item(*TRAPS[0])]

    body = world.analyze()

    assert world.rows() == []
    assert world.history() == []
    assert body["extracted_deadlines"] == []
    assert body["suggested_deadline"] is None


# --- duplicates ---------------------------------------------------------------


def test_open_rejected_and_done_deadlines_with_the_same_date_and_type_are_not_suggested_again(world):
    world.add_deadline("Antwortfrist", "2027-01-15", "confirmed")
    rejected_id = world.add_deadline(
        "Zahlungsfrist", "2027-01-15", "rejected", closed_by=MANAGER_ID, closed_at=OLD,
    )
    world.add_deadline("Sonstige", "2027-02-20", "done", closed_by=MANAGER_ID, closed_at=OLD)
    world.answer = [
        _item(*RESPONSE_DEADLINE),
        _item(*PAYMENT_DEADLINE),
        _item(*LAWSUIT_DEADLINE),
        # Same date as the confirmed Antwortfrist, other type: a new suggestion.
        _item("Vertragsfrist", *RESPONSE_DEADLINE[1:]),
    ]

    body = world.analyze()

    assert _keys(world.rows()) == [
        ("2027-01-15", "Antwortfrist", "confirmed"),
        ("2027-01-15", "Zahlungsfrist", "rejected"),
        ("2027-02-20", "Sonstige", "done"),
        ("2027-01-15", "Vertragsfrist", "suggested"),
    ]
    rejected = next(row for row in world.rows() if row.id == rejected_id)
    assert rejected.closed_by == MANAGER_ID and rejected.source_suggestion_id is None
    assert [item["outcome"] for item in body["extracted_deadlines"]] == [
        "duplicate", "duplicate", "duplicate", "suggested",
    ]
    [(_, note)] = world.history()
    assert "Vertragsfrist" in note and "Antwortfrist" not in note


def test_a_second_analysis_of_the_same_document_adds_no_duplicate(world):
    world.answer = [_item(*RESPONSE_DEADLINE), _item(*PAYMENT_DEADLINE)]

    world.analyze()
    second = world.analyze()

    assert len(world.rows()) == 2
    assert [item["outcome"] for item in second["extracted_deadlines"]] == ["duplicate", "duplicate"]
    assert len(world.history()) == 1


def test_a_rejected_suggestion_is_never_proposed_again(world):
    world.answer = [_item(*RESPONSE_DEADLINE)]
    world.analyze()
    [row] = world.rows()
    with world.factory() as db:
        db.get(models.CaseDeadline, row.id).status = "rejected"
        db.commit()

    world.analyze()

    assert _keys(world.rows()) == [("2027-01-15", "Antwortfrist", "rejected")]


# --- outdating ----------------------------------------------------------------


def test_a_new_analysis_outdates_only_analyses_of_the_same_document(world):
    world.answer = [_item(*RESPONSE_DEADLINE)]
    first = world.analyze(1)
    world.answer = []
    other = world.analyze(2)

    status = {row.id: row.status for row in world.suggestions()}
    assert status == {first["id"]: "Pending", other["id"]: "Pending"}
    # The deadline of document 1 stays in the list.
    assert _keys(world.rows()) == [("2027-01-15", "Antwortfrist", "suggested")]

    again = world.analyze(1)
    status = {row.id: row.status for row in world.suggestions()}
    assert status == {first["id"]: "Outdated", other["id"]: "Pending", again["id"]: "Pending"}


# --- approval -------------------------------------------------------------------


def test_approving_an_analysis_confirms_no_deadline(world):
    world.answer = [_item(*RESPONSE_DEADLINE), _item(*PAYMENT_DEADLINE)]
    suggestion = world.analyze()

    response = world.client.post(
        f"/ai-suggestions/{suggestion['id']}/approve",
        # An older browser tab still sends the single deadline field.
        json={"selected_case_id": CASE_ID, "summary": "Mahnung", "deadline": "2027-01-15"},
    )

    assert response.status_code == 200, response.text
    assert _keys(world.rows()) == [
        ("2027-01-15", "Antwortfrist", "suggested"),
        ("2027-01-15", "Zahlungsfrist", "suggested"),
    ]
    with world.factory() as db:
        assert db.get(models.Case, CASE_ID).primary_deadline is None
        stored = db.get(models.AIDocumentSuggestion, suggestion["id"])
        assert stored.status == "EditedAndApproved"
        assert stored.suggested_deadline == date(2027, 1, 15)
    approval_note = next(note for change, note in world.history() if change == "KI-Dokumentanalyse bestätigt")
    assert "Frist" not in approval_note

    listed = world.client.get(f"/cases/{CASE_ID}/ai-suggestions").json()
    assert [item["outcome"] for item in listed[0]["extracted_deadlines"]] == ["suggested", "suggested"]


def test_an_older_analysis_without_a_list_suggests_its_single_deadline_once(world):
    world.add_deadline("Sonstige", "2027-01-20", "rejected")
    with world.factory() as db:
        old = models.AIDocumentSuggestion(
            document_id=1, current_case_id=CASE_ID, suggested_summary="Mahnung",
            suggested_deadline=date(2027, 1, 20), deadline_source="Zahlung bis 20.01.2027",
            status="Pending", created_at=OLD, raw_response={"suggested_summary": "Mahnung"},
        )
        db.add(old)
        db.commit()
        old_id = old.id

    response = world.client.post(f"/ai-suggestions/{old_id}/approve", json={"selected_case_id": CASE_ID})

    assert response.status_code == 200, response.text
    # The rejected deadline with the same date and type is not proposed again.
    assert _keys(world.rows()) == [("2027-01-20", "Sonstige", "rejected")]
    with world.factory() as db:
        stored = db.get(models.AIDocumentSuggestion, old_id)
        assert [item["outcome"] for item in stored.raw_response["deadlines"]] == ["duplicate"]


# --- document without a case ----------------------------------------------------


def test_a_document_without_a_case_stores_no_rows(world):
    world.add_document(3, {1: PAGES[2]}, case_id=None)
    world.answer = [_item(*RESPONSE_DEADLINE)]

    body = world.analyze(3)

    assert world.rows() == []
    assert [item["outcome"] for item in body["extracted_deadlines"]] == ["no_case"]


# --- prompt -----------------------------------------------------------------------


def test_prompt_v11_defines_deadlines_and_names_the_exclusions():
    from app.prompts import document_analysis

    prompt = document_analysis.SYSTEM_PROMPT
    assert document_analysis.DOCUMENT_ANALYSIS_PROMPT_VERSION == "document-analysis-v12-relative-deadlines"
    assert "Nur eindeutig noch offene Fristen übernehmen; sonst null." not in prompt
    for phrase in (
        "Eine Frist ist ein Datum, bis zu dem jemand im Fall handeln muss",
        "oder ab dem eine rechtliche Folge eintritt",
        "das Datum des Dokuments oder Schreibens",
        "Rechnungsdaten",
        "Leistungs- und Lieferzeiträume",
        "Raten-, Abrechnungs- und Zahlungszeiträume",
        "Daten, die nur den bisherigen Verlauf beschreiben",
        "Angebote oder Fristen, die zum Datum des Dokuments bereits abgelaufen waren",
        "wörtliches Zitat aus dem neuen Dokument",
        "Das Datum muss im Dokument ausdrücklich genannt sein.",
        "gib eine leere Liste zurück",
    ):
        assert phrase in prompt, phrase

    schema = schemas.DocumentAIAnalysis.model_json_schema()
    assert "deadlines" in schema["properties"]
    assert "recognized_deadline" not in schema["properties"]
    item = schema["$defs"]["ExtractedDeadline"]
    assert set(item["required"]) >= {"deadline_type", "due_date", "description", "source_quote"}
    assert item["properties"]["deadline_type"]["enum"] == list(DEADLINE_TYPES)


# --- pure functions ------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "bis 15.01.2027", "bis 15.1.2027", "bis 15.01.27", "bis 15. 01. 2027",
        "bis zum 15. Januar 2027", "bis 15. Jan. 2027", "bis 15 januar 2027", "am 2027-01-15",
    ],
)
def test_contains_date_recognises_german_forms(text):
    from app.services.deadline_extraction import contains_date

    assert contains_date(text, date(2027, 1, 15))


@pytest.mark.parametrize("text", ["bis 15.01.2028", "bis 115.01.2027", "bis 15.01.20271", "bis 16. Januar 2027", "Januar 2027"])
def test_contains_date_rejects_other_dates(text):
    from app.services.deadline_extraction import contains_date

    assert not contains_date(text, date(2027, 1, 15))


def test_march_is_matched_with_and_without_umlaut():
    from app.services.deadline_extraction import contains_date

    assert contains_date("bis 3. März 2027", date(2027, 3, 3))
    assert contains_date("bis 3. Maerz 2027", date(2027, 3, 3))


def test_quote_comparison_ignores_spacing_case_quotes_dashes_and_line_break_hyphens():
    from app.services.deadline_extraction import vet_deadlines

    chunks = [{"content": "Die Zah-\nlung  ist bis\nzum 15.01.2027 – spätestens – „fällig“.", "page_number": 4}]
    quote = '"die Zahlung ist bis zum 15.01.2027 - spätestens - "fällig"."'
    kept, notes = vet_deadlines([_item("Zahlungsfrist", "2027-01-15", quote, page=None)], chunks)
    assert notes == []
    assert kept[0]["source_page"] == 4


def test_a_quote_across_two_chunks_is_kept_with_the_model_page():
    from app.services.deadline_extraction import vet_deadlines

    chunks = [
        {"content": "Bitte antworten Sie", "page_number": 1},
        {"content": "bis zum 15.01.2027.", "page_number": 2},
    ]
    kept, notes = vet_deadlines([_item("Antwortfrist", "2027-01-15", "Bitte antworten Sie bis zum 15.01.2027.", page=1)], chunks)
    assert notes == []
    assert kept[0]["source_page"] == 1


def test_an_incomplete_year_is_dropped_with_a_note():
    from app.services.deadline_extraction import vet_deadlines

    chunks = [{"content": "Antwort bis 15.01.0027.", "page_number": 1}]
    kept, notes = vet_deadlines([_item("Antwortfrist", "0027-01-15", "Antwort bis 15.01.0027.")], chunks)
    assert kept == []
    assert notes == ["Frist „Antwortfrist am 15.01.0027“ nicht übernommen: Das Jahr ist unvollständig."]
