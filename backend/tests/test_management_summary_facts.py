"""Regression tests for audit finding 3.7 (audit test Q3-07).

``_clean_result`` cut the document facts to six without notice and removed
empty facts *after* the model had assigned ``fact_index`` values, so every
citation behind an empty fact moved to the next fact (the source of
MK_FACT_2 landed on MK_FACT_3; MK_FACT_7 and its source vanished).
``_create_management_summary_record`` dropped invalid document and chunk
references silently, and approving a summary with an edited fact list kept
the old ``fact_index`` values.

Fix: all facts are kept, citations are re-indexed with their fact, invalid
references are never attached to a fact but counted and listed in the review
notes (``uncertainty_notes``, as in 4.6), and approval re-indexes sources.
The AI provider and the database session are mocked.
"""

from datetime import datetime, timezone
from types import SimpleNamespace
from unittest.mock import MagicMock

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app import models, schemas
from app.auth import get_current_user
from app.database import get_db
from app.routes import ai
from app.services import management_summary

FACTS = [""] + [f"MK_FACT_{i} Zahlung über {i}.000 EUR ist belegt." for i in range(1, 8)]
CHUNK_IDS = list(range(101, 109))


def _fake_db(results: dict) -> MagicMock:
    queries: dict = {}

    def query(model, *_columns):  # db.query(A.id, A.x) is keyed by its first column
        if model not in queries:
            q = MagicMock()
            q.filter.return_value = q
            q.order_by.return_value = q
            q.limit.return_value = q
            q.first.return_value = results.get(model, {}).get("first")
            q.all.return_value = results.get(model, {}).get("all", [])
            q.update.return_value = 0
            queries[model] = q
        return queries[model]

    def refresh(obj):
        if getattr(obj, "id", None) is None:
            obj.id = 1
        if hasattr(obj, "created_at") and obj.created_at is None:
            obj.created_at = datetime.now(timezone.utc)

    db = MagicMock()
    db.query.side_effect = query
    db.refresh.side_effect = refresh
    return db


def _client(db) -> TestClient:
    app = FastAPI()
    app.include_router(ai.router)
    app.dependency_overrides[get_current_user] = lambda: models.User(id=7, role="User", full_name="Erika Muster")
    app.dependency_overrides[get_db] = lambda: db
    return TestClient(app, raise_server_exceptions=False)


def _case() -> models.Case:
    return models.Case(id=3, title="Lieferstreit", company="Muster GmbH",
                       category="Vertragsrecht", status="In Progress", risk="Medium")


def _documents():
    return [
        SimpleNamespace(id=n, file_name=f"beleg{n}.pdf", uploaded_at=datetime(2026, 11, n, tzinfo=timezone.utc),
                        description=None, processing_status="Ready")
        for n in (2, 1)
    ]


def _chunks():
    return [dict(chunk_id=c, document_id=1 if c <= 104 else 2, case_id=3, content=f"Beleg {c}",
                 page_number=1, email_section=None, metadata={}, similarity=0.9) for c in CHUNK_IDS]


def _generate(monkeypatch, *, citations, **extra):
    """Run POST /cases/3/management-summary; only the model answer is a fixture."""
    analysis = schemas.ManagementSummaryAnalysis(
        short_case_summary="Lieferstreit ist offen.",
        document_facts=list(FACTS),
        document_fact_citations=[schemas.ManagementFactCitation(fact_index=i, supporting_chunk_ids=ids)
                                 for i, ids in citations],
        suggested_risk=schemas.RiskLevel.MEDIUM,
        risk_comment="Zahlung steht aus.",
        suggested_status=schemas.CaseStatus.IN_PROGRESS,
        status_reason="Zahlung steht aus.",
        **extra,
    )
    provider = SimpleNamespace(structured_parse=lambda **kwargs: SimpleNamespace(output_parsed=analysis))
    monkeypatch.setattr(management_summary, "get_ai_provider", lambda: provider)
    monkeypatch.setattr(ai, "require_case_edit", lambda db, user, case_id: None)
    monkeypatch.setattr(ai, "create_query_embedding", lambda text: [0.1, 0.2])
    monkeypatch.setattr(ai, "retrieve_chunks", lambda **kwargs: _chunks())
    monkeypatch.setattr(ai, "analysis_model", lambda: "test-model")

    db = _fake_db({models.Case: {"first": _case()}, models.Document: {"all": _documents()}})
    response = _client(db).post("/cases/3/management-summary")
    assert response.status_code == 200, response.text
    summaries = [c.args[0] for c in db.add.call_args_list if isinstance(c.args[0], models.CaseAISummary)]
    assert len(summaries) == 1
    return summaries[0]


def _sources_by_fact(summary):
    result = {}
    for source in summary.document_fact_sources:
        result.setdefault(summary.document_facts[source["fact_index"]], []).append(source["chunk_id"])
    return result


Q3_07_CITATIONS = [(2, [102]), (7, [107])]


def test_q3_07_eight_facts_one_empty_all_kept(monkeypatch):
    summary = _generate(monkeypatch, citations=Q3_07_CITATIONS)

    assert summary.document_facts == FACTS[1:]


def test_q3_07_source_of_fact_2_stays_with_fact_2(monkeypatch):
    summary = _generate(monkeypatch, citations=Q3_07_CITATIONS)

    sources = _sources_by_fact(summary)
    assert sources[FACTS[2]] == [102]
    assert FACTS[3] not in sources


def test_q3_07_fact_7_keeps_its_source(monkeypatch):
    summary = _generate(monkeypatch, citations=Q3_07_CITATIONS)

    assert FACTS[7] in summary.document_facts
    assert _sources_by_fact(summary)[FACTS[7]] == [107]


def test_invalid_reference_is_reported_and_never_attached(monkeypatch):
    summary = _generate(
        monkeypatch,
        citations=Q3_07_CITATIONS + [(3, [999]), (0, [101]), (12, [103])],
        relevant_documents=[{"document_id": 77, "reason": "fremd"}],
        supporting_chunk_ids=[555],
    )

    attached = {s["chunk_id"] for s in summary.document_fact_sources}
    assert attached == {102, 107}  # 101 (empty fact), 103 (missing fact), 999 never attached
    assert _sources_by_fact(summary) == {FACTS[2]: [102], FACTS[7]: [107]}
    assert not {999, 555} & set(summary.relevant_chunk_ids)
    assert 77 not in summary.relevant_document_ids
    assert {s["document_id"] for s in summary.document_fact_sources} <= {1, 2}

    count, listing = summary.uncertainty_notes[:2]
    assert count.startswith("5 ungültige Quellenverweise der KI wurden nicht als Beleg übernommen")
    assert listing.startswith("Ungültige Quellenverweise (nicht als Beleg übernommen): ")
    for expected in ("Dokument-ID 77", "Textabschnitt 555", "Textabschnitt 999",
                     "KI-Fakt Nr. 1 leer oder nicht vorhanden): Textabschnitt 101",
                     "KI-Fakt Nr. 13 leer oder nicht vorhanden): Textabschnitt 103", "MK_FACT_3"):
        assert expected in listing
    assert "\n" not in listing


def test_approve_keeps_each_source_with_its_fact_after_review_edits(monkeypatch):
    def source(index, chunk_id):
        return {"fact_index": index, "document_id": 1, "chunk_id": chunk_id, "file_name": "beleg1.pdf"}

    summary = models.CaseAISummary(
        id=4, case_id=3, status="Pending", created_at=datetime.now(timezone.utc),
        short_case_summary="Lieferstreit ist offen.",
        document_facts=["Fakt A", "Fakt B", "Fakt C"],
        document_fact_sources=[source(1, 102), source(2, 103)],
        uncertainty_notes=[], relevant_document_ids=[], relevant_chunk_ids=[],
    )
    db = _fake_db({models.CaseAISummary: {"first": summary}, models.Case: {"first": _case()}})
    monkeypatch.setattr(ai, "refresh_case_embedding", MagicMock())

    # The reviewer deletes fact A and rewords fact C.
    response = _client(db).post("/case-ai-summaries/4/approve",
                                json={"document_facts": ["Fakt B", "Fakt C geändert"]})

    assert response.status_code == 200, response.text
    assert summary.document_facts == ["Fakt B", "Fakt C geändert"]
    assert [(s["fact_index"], s["chunk_id"]) for s in summary.document_fact_sources] == [(0, 102)]
    assert [(s["fact_index"], s["chunk_id"]) for s in response.json()["document_fact_sources"]] == [(0, 102)]
