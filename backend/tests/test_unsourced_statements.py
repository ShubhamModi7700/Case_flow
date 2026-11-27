"""Regression tests for audit finding 4.6 (audit test Q4-07).

``consolidate_issues`` dropped issue statements (facts, party claims,
counterevidence) whose source IDs were all invalid, without any trace. In
the case analysis, ``analyze_batches`` also discarded each batch's
``unsupported_statements``, so every statement removed there vanished.

Fix: such statements are never kept as evidence (never shown as sourced),
but they are reported: in ``unsupported_statements`` of the answer and of
the case intelligence, counted in the coverage line ("Analyseumfang") and
in the Q&A coverage. No OpenAI call; the model answer is a fixture.
"""

from types import SimpleNamespace

from app import schemas
from app.services.case_qa import validate_answer_sources
from app.services.intelligence_batches import analyze_batches
from app.services.issue_consolidation import consolidate_issues

S = schemas.AssistantEvidenceStatement
INVALID_FACT = "MK_Q4_07 Vertrag wurde am 3. März gekündigt"
INVALID_KEY_FACT = "MK_Q4_07 Zahlung erfolgte vollständig"


def _sources(*ids):
    return [{"source_id": i, "chunk_id": n, "document_id": n, "filename": f"{i}.pdf", "content": "Beleg"}
            for n, i in enumerate(ids, start=1)]


def _all_sourced_texts(intelligence):
    texts = []
    for issue in intelligence.issues:
        for field in ("facts", "party_claims", "counterevidence"):
            texts.extend(item.text for item in getattr(issue, field))
    for field in ("executive_summary", "key_facts", "documented_obligations", "contradictions"):
        texts.extend(item.text for item in getattr(intelligence, field))
    texts.extend(item.event for item in intelligence.key_events)
    texts.extend(item.claim for item in intelligence.evidence_map)
    return texts


def test_q4_07_issue_statement_with_invalid_source_is_reported_not_sourced():
    result = schemas.CaseAssistantModelAnswer(
        answer="Übersicht",
        intelligence=schemas.AssistantCaseIntelligence(issues=[schemas.AssistantCaseIssue(
            title="Kündigung",
            facts=[S(text=INVALID_FACT, source_ids=["S99"])],
            party_claims=[S(text="MK_ISSUE_OK belegt", source_ids=["S1"])],
        )]),
    )

    validated = validate_answer_sources(result, _sources("S1"))

    assert INVALID_FACT not in _all_sourced_texts(validated.intelligence)
    assert INVALID_FACT in validated.unsupported_statements
    assert [c.text for c in validated.intelligence.issues[0].party_claims] == ["MK_ISSUE_OK belegt"]


def test_issue_with_only_invalid_statements_disappears_but_its_text_is_reported():
    result = schemas.CaseAssistantModelAnswer(
        answer="Übersicht",
        intelligence=schemas.AssistantCaseIntelligence(issues=[schemas.AssistantCaseIssue(
            title="Nur unbelegt", counterevidence=[S(text=INVALID_FACT, source_ids=["S7", "S8"])],
        )]),
    )

    validated = validate_answer_sources(result, _sources("S1"))

    assert validated.intelligence.issues == []
    assert INVALID_FACT in validated.unsupported_statements


def test_consolidate_issues_collects_dropped_texts_and_skips_empty_ones():
    dropped = []
    issues = [schemas.AssistantCaseIssue(title="Thema", facts=[
        S(text=f"  {INVALID_FACT} ", source_ids=["S9"]),
        S(text="   ", source_ids=["S9"]),
        S(text="belegt", source_ids=["S1", "S9"]),
    ])]

    result = consolidate_issues(issues, {"S1"}, dropped=dropped)

    assert dropped == [INVALID_FACT]
    assert [(f.text, f.source_ids) for f in result[0].facts] == [("belegt", ["S1"])]


def test_q4_07_case_analysis_counts_and_lists_statements_without_valid_source():
    # 13 sources: two batches (max 12 sources per batch).
    sources = _sources(*(f"S{i}" for i in range(1, 14)))
    documents = [SimpleNamespace(id=n, file_name=f"S{n}.pdf") for n in range(1, 14)]

    def analyze(**kwargs):
        batch_ids = [s["source_id"] for s in kwargs["sources"]]
        if "S1" in batch_ids:
            return schemas.CaseAssistantModelAnswer(answer="Teil 1", intelligence=schemas.AssistantCaseIntelligence(
                key_facts=[S(text="MK_BATCH1 belegt", source_ids=["S1"])],
            ))
        # Batch 2 cites S1, which belongs to batch 1: invalid in this batch.
        return schemas.CaseAssistantModelAnswer(answer="Teil 2", intelligence=schemas.AssistantCaseIntelligence(
            key_facts=[S(text=INVALID_KEY_FACT, source_ids=["S1"])],
            issues=[schemas.AssistantCaseIssue(title="Kündigung", facts=[S(text=INVALID_FACT, source_ids=["S1"])])],
        ))

    result = analyze_batches("Test", sources, documents, analyze=analyze, propose=lambda payload: None)
    intelligence = result.intelligence

    sourced = _all_sourced_texts(intelligence)
    assert INVALID_FACT not in sourced and INVALID_KEY_FACT not in sourced
    assert "MK_BATCH1 belegt" in sourced
    assert set(intelligence.unsupported_statements) == {INVALID_FACT, INVALID_KEY_FACT}
    assert intelligence.information_gaps[0].startswith("Analyseumfang: 13 von 13 Dokumenten")
    assert "2 KI-Aussagen ohne gültige Quelle wurden nicht als belegt übernommen" in intelligence.information_gaps[0]
    listed = [g for g in intelligence.information_gaps if g.startswith("KI-Aussagen ohne gültige Quelle")]
    assert len(listed) == 1 and INVALID_FACT in listed[0] and INVALID_KEY_FACT in listed[0]


def test_old_snapshot_without_the_new_field_still_loads():
    stored = schemas.AssistantCaseIntelligence(key_facts=[S(text="x", source_ids=["S1"])]).model_dump(mode="json")
    stored.pop("unsupported_statements", None)

    assert schemas.AssistantCaseIntelligence.model_validate(stored).unsupported_statements == []


def test_assistant_query_coverage_counts_unsupported_statements(monkeypatch):
    from app import models
    from app.routes import assistant

    chunks = [dict(chunk_id=1, document_id=1, file_name="a.pdf", content="Beleg", page_number=1,
                   sheet_name=None, email_section=None, metadata={}, similarity=0.9)]
    document = SimpleNamespace(id=1, file_name="a.pdf", processing_status="Ready",
                               embedding_status="Ready", processing_error=None)

    class FakeQuery:
        def filter(self, *args):
            return self

        def order_by(self, *args):
            return self

        def all(self):
            return [document]

        def first(self):
            return (1,)

    db = SimpleNamespace(query=lambda *args: FakeQuery(), rollback=lambda: None)
    monkeypatch.setattr(assistant, "require_case_view", lambda *args, **kwargs: None)
    monkeypatch.setattr(assistant, "create_ai_query_log", lambda **kwargs: SimpleNamespace(id=1))
    monkeypatch.setattr(assistant, "record_ai_query_sources", lambda **kwargs: None)
    monkeypatch.setattr(assistant, "mark_ai_query_completed", lambda **kwargs: None)
    monkeypatch.setattr(assistant, "retrieve_case_evidence", lambda **kwargs: chunks)
    monkeypatch.setattr(assistant, "analysis_model", lambda: "test-model")
    monkeypatch.setattr(assistant, "answer_case_question", lambda **kwargs: schemas.CaseAssistantModelAnswer(
        answer="Antwort [S1]", unsupported_statements=[INVALID_FACT, INVALID_KEY_FACT],
    ))

    response = assistant.query_case_assistant(
        1, schemas.CaseAssistantQueryRequest(question="Was ist belegt?", task_type="question"),
        db, models.User(id=1, role="Manager", is_active=True),
    )

    assert response.coverage.unsupported_statements == 2
    assert response.unsupported_statements == [INVALID_FACT, INVALID_KEY_FACT]
