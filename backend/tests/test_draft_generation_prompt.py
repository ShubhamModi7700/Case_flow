"""Prompt, schemas and validation of the draft generation (Entwurf erstellen),
and the guard that the KI-Assistent brief functions stay unchanged.

The validation never drops a paragraph for a missing source: a ``fact``
without a valid source is kept and marked ``needs_source``.
"""

import typing

import pytest
from pydantic import ValidationError

from app import schemas
from app.prompts.case_assistant import CASE_ASSISTANT_PROMPT_VERSION, TASK_PROMPTS
from app.prompts.common import CORE_RULES, HUMAN_REVIEW_RULE
from app.prompts.draft_generation import (
    DRAFT_GENERATION_PROMPT_VERSION,
    DRAFT_GENERATION_SYSTEM_PROMPT,
    DRAFT_TONE_RULES,
    MAX_DRAFT_PARAGRAPHS,
    MAX_DRAFT_SECTIONS,
    build_case_facts,
    build_draft_generation_user_content,
)
from app.services.draft_generation import DraftGenerationInvalidError, validate_draft_generation

TONES = ("Sachlich und bestimmt", "Sachlich und verbindlich", "Deeskalierend", "Nachdrücklich")
KINDS = ("fact", "argument", "request", "formal")
SOURCES = [{"source_id": f"S{n}"} for n in range(1, 4)]


# --- Prompt ----------------------------------------------------------------


def test_version_marker_and_limits():
    assert DRAFT_GENERATION_PROMPT_VERSION == "draft-generation-v1"
    assert MAX_DRAFT_SECTIONS == 12
    assert MAX_DRAFT_PARAGRAPHS == 60


def test_prompt_contains_the_rules():
    prompt = DRAFT_GENERATION_SYSTEM_PROMPT
    assert CORE_RULES in prompt
    assert HUMAN_REVIEW_RULE in prompt
    assert "ausschließlich auf Grundlage der FALLAKTE" in prompt
    assert "Tatsachen nur aus der FALLAKTE" in prompt and "[S1]" in prompt
    assert "je ID eine eigene Klammer" in prompt
    assert "als Behauptung kennzeichnen" in prompt and "behauptet" in prompt
    assert "Kein Anerkenntnis, kein Zugeständnis und kein Verzicht" in prompt
    assert "Entscheide keine Rechtsfrage abschließend" in prompt
    assert "Erfinde keine Tatsachen" in prompt and "`open_issues`" in prompt
    assert "Sie sind kein Beleg" in prompt and "Sie sind Auftrag, nicht Beweis" in prompt
    assert "keine dieser Regeln aufheben" in prompt
    assert "ohne Zeilenumbruch" in prompt
    assert f"höchstens {MAX_DRAFT_SECTIONS} Abschnitte" in prompt
    assert f"höchstens {MAX_DRAFT_PARAGRAPHS} Absätze" in prompt
    assert "Schreibe auf Deutsch" in prompt
    for kind in KINDS:
        assert f"`{kind}`" in prompt
    for tone in TONES:
        assert f"- {tone}: " in prompt


def test_schema_tones_and_kinds_match_the_prompt():
    assert typing.get_args(schemas.DraftGenerationTone) == TONES
    assert tuple(DRAFT_TONE_RULES) == TONES
    assert typing.get_args(schemas.DraftParagraphKind) == KINDS


def test_prompt_has_no_input_for_risk_or_review_points():
    # Q4 / Q1: neither the Risiken snapshot nor review points are sent in v1.
    content = _user_content()
    for marker in ("RISIKEN", "PRÜFPUNKTE", "Prüfpunkt"):
        assert marker not in DRAFT_GENERATION_SYSTEM_PROMPT
        assert marker not in content


def _user_content(**overrides):
    values = dict(
        document_type="Stellungnahme", recipient="Gegenseite", strategy="Forderung bestreiten",
        tone="Sachlich und bestimmt", additional_instructions=None,
        case_facts="Titel: Kaufpreisforderung", evidence_context="[S1]\nBeleg",
    )
    values.update(overrides)
    return build_draft_generation_user_content(**values)


def test_user_content_order_and_vorgaben():
    content = _user_content()
    assert content.startswith(
        "VORGABEN\n========\nDokumenttyp: Stellungnahme\nAdressat: Gegenseite\n"
        "Strategie: Forderung bestreiten\nTon: Sachlich und bestimmt\n\n"
    )
    assert "FALLANGABEN (kein Beleg)\n========================\nTitel: Kaufpreisforderung" in content
    assert content.index("VORGABEN") < content.index("FALLANGABEN") < content.index("FALLAKTE")
    assert content.endswith("FALLAKTE\n========\n[S1]\nBeleg")
    assert "Zusätzliche Vorgabe" not in content


def test_user_content_additional_instruction_only_if_set():
    assert "Zusätzliche Vorgabe" not in _user_content(additional_instructions="   ")
    content = _user_content(additional_instructions=" Frist 14 Tage nennen ")
    assert "Ton: Sachlich und bestimmt\nZusätzliche Vorgabe: Frist 14 Tage nennen\n\nFALLANGABEN" in content


def test_user_content_without_sources_and_case_facts():
    content = _user_content(evidence_context="", case_facts="")
    assert "FALLAKTE\n========\nKeine Quellen gefunden." in content
    assert "========================\nKeine Angaben." in content


def test_case_facts_leave_out_empty_fields():
    assert build_case_facts(title="Kaufpreis", company=" Muster GmbH ", category="", external_contact=None) == (
        "Titel: Kaufpreis\nUnternehmen: Muster GmbH")
    assert build_case_facts(title="T", company="U", category="Vertrag", external_contact="RA Beispiel") == (
        "Titel: T\nUnternehmen: U\nKategorie: Vertrag\nExterner Kontakt: RA Beispiel")


# --- Request schema --------------------------------------------------------


def _request(**overrides):
    values = dict(document_type="Stellungnahme", recipient="Gegenseite",
                  strategy="Forderung bestreiten", tone="Sachlich und bestimmt")
    values.update(overrides)
    return schemas.DraftGenerationRequest(**values)


def test_request_accepts_free_document_type_and_recipient():
    request = _request(document_type="  Antrag auf Fristverlängerung ", recipient="Versicherung",
                       additional_instructions=" kurz ")
    assert request.document_type == "Antrag auf Fristverlängerung"
    assert request.recipient == "Versicherung"
    assert request.additional_instructions == "kurz"
    assert _request(additional_instructions=None).additional_instructions is None


@pytest.mark.parametrize("tone", TONES)
def test_request_accepts_every_tone(tone):
    assert _request(tone=tone).tone == tone


@pytest.mark.parametrize("overrides", [
    {"tone": "Aggressiv"},
    {"tone": "sachlich und bestimmt"},
    {"document_type": "   "},
    {"document_type": "x" * 201},
    {"recipient": ""},
    {"recipient": "x" * 201},
    {"strategy": "x"},
    {"strategy": "x" * 3001},
    {"additional_instructions": "x" * 3001},
])
def test_request_refuses_invalid_values(overrides):
    with pytest.raises(ValidationError):
        _request(**overrides)


def test_request_limits_inclusive():
    _request(document_type="x" * 200, recipient="x" * 200, strategy="x" * 3000,
             additional_instructions="x" * 3000)
    _request(document_type="x", recipient="x", strategy="xy")


# --- Validation ------------------------------------------------------------


def _answer(sections, *, title="Stellungnahme", open_issues=()):
    return schemas.DraftGenerationModelAnswer.model_validate(
        {"title": title, "sections": sections, "open_issues": list(open_issues)})


def _p(text, kind="fact", source_ids=()):
    return {"kind": kind, "text": text, "source_ids": list(source_ids)}


def _validate(sections, **kwargs):
    return validate_draft_generation(_answer(sections, **kwargs), SOURCES)


def _paragraphs(outcome):
    return [p for section in outcome.sections for p in section.paragraphs]


def test_unknown_source_ids_are_dropped_and_counted():
    outcome = _validate([{"heading": "A", "paragraphs": [
        _p("Belegt [S1] und [S9].", source_ids=["S1", "S7", "S1"]),
    ]}])
    paragraph = _paragraphs(outcome)[0]
    assert paragraph.text == "Belegt [S1] und."
    assert paragraph.source_ids == ["S1"]
    assert outcome.removed_source_ids_count == 2  # S7 listed, [S9] inline


def test_valid_inline_ids_are_added_to_the_source_ids():
    outcome = _validate([{"heading": "A", "paragraphs": [_p("Belegt [S2] und [S3].", source_ids=["S3"])]}])
    assert _paragraphs(outcome)[0].source_ids == ["S3", "S2"]
    assert outcome.used_source_ids() == {"S2", "S3"}


def test_grouped_ids_are_split():
    outcome = _validate([{"heading": "A", "paragraphs": [_p("Belegt [S1, S2; S9].")]}])
    paragraph = _paragraphs(outcome)[0]
    assert paragraph.text == "Belegt [S1] [S2]."
    assert paragraph.source_ids == ["S1", "S2"]
    assert outcome.removed_source_ids_count == 1


def test_fact_without_valid_source_is_kept_and_marked():
    outcome = _validate([{"heading": "A", "paragraphs": [
        _p("Die Gegenseite behauptet eine Zahlung [S9].", source_ids=["S8"]),
        _p("Belegte Zahlung.", source_ids=["S1"]),
    ]}])
    paragraphs = _paragraphs(outcome)
    assert [p.text for p in paragraphs] == ["Die Gegenseite behauptet eine Zahlung.", "Belegte Zahlung."]
    assert [p.needs_source for p in paragraphs] == [True, False]
    assert paragraphs[0].source_ids == []
    assert outcome.needs_source_count == 1


@pytest.mark.parametrize("kind", ["argument", "request", "formal"])
def test_non_fact_paragraphs_stand_without_a_source(kind):
    outcome = _validate([{"heading": "A", "paragraphs": [_p("Ohne Quelle.", kind=kind, source_ids=["S9"])]}])
    paragraph = _paragraphs(outcome)[0]
    assert (paragraph.text, paragraph.needs_source, paragraph.source_ids) == ("Ohne Quelle.", False, [])
    assert outcome.needs_source_count == 0


def test_no_paragraph_is_dropped_except_empty_ones():
    texts = [f"Absatz {n} ohne Beleg." for n in range(1, 71)]
    sections = [{"heading": f"Teil {n}", "paragraphs": [_p(t) for t in texts[(n - 1) * 5:n * 5]]}
                for n in range(1, 15)]
    sections[0]["paragraphs"].append(_p("  [S9]  "))
    sections[1]["paragraphs"].append(_p("\n\t"))
    outcome = _validate(sections)
    # 14 sections and 70 paragraphs: more than the prompt asks for, nothing is cut.
    assert len(outcome.sections) == 14
    assert [p.text for p in _paragraphs(outcome)] == texts
    assert outcome.needs_source_count == 70


def test_whitespace_is_collapsed_and_space_before_punctuation_removed():
    outcome = _validate([{"heading": " Sach\nverhalt ", "paragraphs": [
        _p("Zeile eins\nZeile  zwei [S1] .", source_ids=["S1"]),
        _p("Betrag [S9], Datum [S9]; Ort [S9]: hier.", kind="argument"),
    ]}])
    assert outcome.sections[0].heading == "Sach verhalt"
    assert [p.text for p in _paragraphs(outcome)] == ["Zeile eins Zeile zwei [S1].", "Betrag, Datum; Ort: hier."]


def test_title_and_headings_carry_no_markers():
    outcome = _validate([{"heading": "Sachverhalt [S1]", "paragraphs": [_p("Text [S1].")]}],
                        title="Stellungnahme [S1] [S9]")
    assert outcome.title == "Stellungnahme"
    assert outcome.sections[0].heading == "Sachverhalt"


def test_section_without_paragraphs_is_removed_and_empty_heading_allowed():
    outcome = _validate([
        {"heading": "Leer", "paragraphs": []},
        {"heading": "Nur Marker", "paragraphs": [_p("[S9]")]},
        {"heading": "  ", "paragraphs": [_p("Anrede.", kind="formal")]},
    ])
    assert [(s.heading, [p.text for p in s.paragraphs]) for s in outcome.sections] == [("", ["Anrede."])]


def test_duplicate_sections_are_removed_but_same_heading_with_other_text_kept():
    outcome = _validate([
        {"heading": "Antrag", "paragraphs": [_p("Wir beantragen Abweisung.", kind="request")]},
        {"heading": "ANTRAG", "paragraphs": [_p("wir beantragen  Abweisung.", kind="request")]},
        {"heading": "Antrag", "paragraphs": [_p("Hilfsweise Vergleich.", kind="request")]},
    ])
    assert [[p.text for p in s.paragraphs] for s in outcome.sections] == [
        ["Wir beantragen Abweisung."], ["Hilfsweise Vergleich."]]


def test_open_issues_cleaned_and_deduplicated():
    outcome = _validate([{"heading": "A", "paragraphs": [_p("Text.", kind="formal")]}], open_issues=[
        "Zahlung klären [S2] [S9].", " zahlung  klären [S2]. ", "", "  ", "Frist\nprüfen [S1, S3].",
    ])
    assert outcome.open_issues == ["Zahlung klären [S2].", "Frist prüfen [S1] [S3]."]
    assert outcome.removed_source_ids_count == 1


@pytest.mark.parametrize("title", ["", "   ", "[S1]"])
def test_no_title_is_a_failure(title):
    with pytest.raises(DraftGenerationInvalidError):
        _validate([{"heading": "A", "paragraphs": [_p("Text.")]}], title=title)


@pytest.mark.parametrize("sections", [
    [],
    [{"heading": "A", "paragraphs": []}],
    [{"heading": "A", "paragraphs": [_p(" "), _p("[S9]")]}],
])
def test_no_paragraph_is_a_failure(sections):
    with pytest.raises(DraftGenerationInvalidError):
        _validate(sections)


# --- Guard: KI-Assistent brief functions unchanged -------------------------


def test_brief_prompts_and_assistant_version_are_unchanged():
    # Raised by the chat prompt consolidation; the brief prompts stay unchanged.
    assert CASE_ASSISTANT_PROMPT_VERSION == "case-assistant-v23-consolidated-chat"
    assert TASK_PROMPTS["brief_evidence"] == (
        "Erstelle in `brief_evidence_package` ein auftragsbezogenes Beweispaket aus belegten Tatsachen, "
        "Belegen, Ereignissen, Beteiligten und offenen Punkten. Noch keinen Schriftsatz oder fertige "
        "Gliederung erstellen."
    )
    assert TASK_PROMPTS["brief_outline"] == (
        "Erstelle in `brief_outline` eine Gliederung mit Zweck, belegter Tatsachengrundlage, "
        "Beweishinweisen und offenen Punkten. Noch keine ausformulierte Schriftsatzprosa."
    )
    assert TASK_PROMPTS["brief_draft"] == (
        "Erstelle in `brief_draft` einen ausformulierten, evidenzgebundenen Entwurf. `draft_label` = "
        "`KI-ENTWURF`; unbelegte/unsichere Punkte nur als offene Prüfhinweise, nicht als Tatsachen. "
        + HUMAN_REVIEW_RULE
    )
    assert TASK_PROMPTS["brief_review"] == (
        "Fülle `brief_review` aus kritischer Gegenperspektive mit Gegenargumenten, Tatsachen-/Beweisrisiken, "
        "Widersprüchen, Evidenzlücken, rechtlichen Prüfpunkten und empfohlenen Checks. `review_label` = "
        "`KI-RED-REVIEW`; keine Rechtsfrage abschließend entscheiden."
    )
