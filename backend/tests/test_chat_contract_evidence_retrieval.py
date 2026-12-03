"""Chat questions on legal assessment get acceptance and rejection evidence.

plan.md, "KI-Chat: acceptance and rejection evidence for legal questions".
Retrieval and embeddings are mocked: no OpenAI, no database.
"""

import re
from unittest.mock import patch

import pytest

from app.services import case_qa
from app.services.case_qa import retrieve_case_evidence
from app.services.chunking import count_tokens
from app.services.evidence_coverage import select_prompt_chunks

PRODUCTION_QUESTION = "siehst du rechtlich einen Ansatzpunkt um die Rechnungen abzuwehren?"
NEVER = re.compile(r"(?!)")


def is_acceptance(text):
    return all(word in text for word in ("Bestätigung", "Annahme", "Zustimmung", "Freigabe", "einverstanden", "Auftrag"))


def is_rejection(text):
    return all(word in text for word in ("Widerspruch", "Ablehnung", "Kündigung"))


def kind(text):
    if is_acceptance(text):
        return "acceptance"
    if is_rejection(text):
        return "rejection"
    return "base"


def hit(chunk_id, document_id, similarity, content="Beleg"):
    return {"chunk_id": chunk_id, "document_id": document_id,
            "similarity": similarity, "content": content}


CONFIRMATION = hit(990, 99, 0.31, "Hiermit bestätigen wir den Auftrag, 06.10.")


def run(question, base, acceptance=(), rejection=(), limit=None, failing=()):
    """Run the chat retrieval; the embedding mock returns the text itself.

    ``base`` are the hit lists of the base searches in call order;
    ``failing`` names the searches that raise ("base", "acceptance",
    "rejection"). Returns (result, embedded texts, retrieve_chunks calls).
    """
    base_lists = [list(hits) for hits in base]
    calls = []

    def retrieve(**kwargs):
        search = kind(kwargs["query_embedding"])
        calls.append(kwargs)
        if search in failing:
            raise RuntimeError("Vektorsuche fehlgeschlagen")
        if search == "acceptance":
            return list(acceptance)
        if search == "rejection":
            return list(rejection)
        return base_lists.pop(0) if base_lists else []

    with patch("app.services.case_qa.create_query_embedding", side_effect=lambda text: text) as embed, \
         patch("app.services.case_qa.retrieve_chunks", side_effect=retrieve):
        result = retrieve_case_evidence(db=None, user=None, case_id=1, question=question,
                                        task_type="question", limit=limit)
    return result, [c.args[0] for c in embed.call_args_list], calls


def run_without_feature(question, base, **kwargs):
    with patch.object(case_qa, "LEGAL_ASSESSMENT_PATTERN", NEVER, create=True):
        return run(question, base, **kwargs)


def ids(rows):
    return [int(row["chunk_id"]) for row in rows]


def base_hits(start, document_start, count, top=0.80):
    return [hit(start + i, document_start + i, top - i * 0.01) for i in range(count)]


# ---- Which questions get the extra searches ----

def test_production_question_runs_two_extra_searches():
    result, embedded, calls = run(PRODUCTION_QUESTION, [base_hits(1, 1, 16)], acceptance=[CONFIRMATION])

    # Cost: 1 -> 3 embedding requests, 1 -> 3 vector queries.
    assert len(embedded) == 3
    assert len(calls) == 3
    assert [kind(text) for text in embedded] == ["base", "acceptance", "rejection"]
    for call in calls[1:]:
        assert (call["threshold"], call["limit"], call["case_id"]) == (0.20, 8, 1)


@pytest.mark.parametrize("question, searches", [
    (PRODUCTION_QUESTION, 3),
    ("Welche Einwendungen könnte die Gegenseite erheben, und wie stark sind sie?", 3),
    ("Und was bedeutet das für die Verjährung?", 3),
    ("Ist der Vertrag wirksam zustande gekommen?", 3),
    ("Hat die Gegenseite einen Anspruch?", 3),
    ("Wie können wir die Forderung abwehren?", 3),
    ("Welche Risiken bestehen?", 5),  # broad and legal: 3 -> 5
])
def test_legal_questions_add_exactly_two_searches(question, searches):
    _, embedded, calls = run(question, [])
    _, embedded_before, calls_before = run_without_feature(question, [])

    assert len(calls) == len(embedded) == searches
    assert len(calls) - len(calls_before) == 2
    assert len(embedded) - len(embedded_before) == 2
    assert [kind(text) for text in embedded[-2:]] == ["acceptance", "rejection"]


@pytest.mark.parametrize("question", [
    "Worum geht es in diesem Fall, und wer sind die Beteiligten?",
    "Wann wurde der Vertrag geschlossen, und welche Fristen ergeben sich aus den Unterlagen?",
    "Wie hoch ist die Forderung, und wie setzt sie sich zusammen?",
    "Ist die Rechnung bezahlt?",
    "Gibt es Widersprüche zwischen den Dokumenten?",
    "Welche Nachweise fehlen uns noch?",
    "Was sollten wir als Nächstes tun?",
    "Erstelle eine Tabelle der Zahlungen mit Datum, Betrag, Quelldokument und Fundstelle.",
    "Fasse den Fall als kurze Management-Summary zusammen.",
    "Wann wurde der Vertrag geschlossen?",
    "Wann wurde die Rechnung erstellt?",
    "Welche Aussagen widersprechen sich tatsächlich?",
])
def test_other_questions_are_unchanged(question):
    base = [base_hits(1, 1, 16), base_hits(100, 20, 12), base_hits(200, 40, 12)]
    result, embedded, calls = run(question, base, acceptance=[CONFIRMATION], rejection=[CONFIRMATION])
    before, embedded_before, calls_before = run_without_feature(question, base)

    assert {kind(text) for text in embedded} == {"base"}
    assert len(calls) == len(calls_before) and len(embedded) == len(embedded_before)
    assert ids(result) == ids(before)


# ---- What the merged selection contains ----

def test_confirmation_missed_by_base_search_is_selected():
    base = [base_hits(1, 1, 16)]
    result, _, _ = run(PRODUCTION_QUESTION, base, acceptance=[CONFIRMATION])
    before, _, _ = run_without_feature(PRODUCTION_QUESTION, base)

    assert 990 not in ids(before)
    assert 990 in ids(result)
    assert ids(result)[:len(before)] == ids(before)  # primary anchors stay first
    assert 990 in ids(select_prompt_chunks(result, "question"))


def test_broad_legal_question_with_full_base_keeps_limits():
    question = "Welche Risiken bestehen, und wie stark ist unsere Rechtsposition?"
    base = [base_hits(1, 1, 16), base_hits(100, 20, 12), base_hits(200, 40, 12)]
    acceptance = [CONFIRMATION, hit(980, 98, 0.29), hit(970, 97, 0.28)]
    rejection = [hit(960, 96, 0.27), hit(950, 95, 0.26)]

    result, _, _ = run(question, base, acceptance=acceptance, rejection=rejection)
    before, _, _ = run_without_feature(question, base)

    assert len(before) == 18
    assert len(result) == 18
    extra = [chunk for chunk in ids(result) if chunk not in ids(before)]
    assert extra == [990, 980, 970, 960]  # 4 places, best similarity first
    assert ids(result)[:14] == ids(before)[:14]  # only the weakest tail gives way
    prompt = select_prompt_chunks(result, "question")
    assert len(prompt) == 18
    assert 990 in ids(prompt)


def test_explicit_limit_is_respected():
    acceptance = [hit(900 + i, 90 + i, 0.4 - i * 0.01) for i in range(6)]
    result, _, _ = run(PRODUCTION_QUESTION, [base_hits(1, 1, 16)], acceptance=acceptance, limit=8)

    assert len(result) == 8
    assert ids(result) == [1, 2, 3, 4, 900, 901, 902, 903]


def test_at_most_four_extra_chunks_and_no_duplicates():
    acceptance = [hit(900 + i, 90 + i, 0.4 - i * 0.01) for i in range(8)]
    rejection = [hit(900 + i, 90 + i, 0.3) for i in range(8)] + [CONFIRMATION]
    result, _, _ = run(PRODUCTION_QUESTION, [base_hits(1, 1, 10)], acceptance=acceptance, rejection=rejection)

    assert len(ids(result)) == len(set(ids(result)))
    assert len([chunk for chunk in ids(result) if chunk >= 900]) == 4
    assert len(result) == 14


def test_confirmation_already_in_base_is_not_added_twice():
    base = [base_hits(1, 1, 4) + [CONFIRMATION] + base_hits(5, 5, 11)]
    result, _, _ = run(PRODUCTION_QUESTION, base, acceptance=[CONFIRMATION], rejection=[CONFIRMATION])
    before, _, _ = run_without_feature(PRODUCTION_QUESTION, base)

    assert ids(result) == ids(before)
    assert ids(result).count(990) == 1


def test_failed_extra_searches_leave_the_base_selection():
    base = [base_hits(1, 1, 16)]
    before, _, _ = run_without_feature(PRODUCTION_QUESTION, base)

    result, _, calls = run(PRODUCTION_QUESTION, base, failing=("acceptance", "rejection"))
    assert len(calls) == 3  # both were tried
    assert ids(result) == ids(before)

    rejection_only, _, _ = run(PRODUCTION_QUESTION, base, rejection=[hit(960, 96, 0.27)],
                               failing=("acceptance",))
    assert ids(rejection_only) == ids(before) + [960]


def test_failed_primary_search_still_raises():
    with pytest.raises(RuntimeError):
        run(PRODUCTION_QUESTION, [], failing=("base",))


def test_extra_search_texts_are_short():
    # Cost bound per extra embedding request (one input each). count_tokens
    # falls back to the UTF-8 byte length without tiktoken, an upper bound.
    _, embedded, _ = run(PRODUCTION_QUESTION, [])
    extra = [text for text in embedded if kind(text) != "base"]
    assert len(extra) == 2
    for text in extra:
        assert count_tokens(text) <= 128
