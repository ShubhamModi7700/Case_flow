"""Static checks for the short output rules in the AI prompts.

Real outputs were too long for the new interface: the next action, the risk
reason, chronology entries and list items are now asked for in a short form.
No AI call: the prompts are checked as text, the retry path with a stub.
"""

from __future__ import annotations

from app import schemas
from app.prompts import case_assistant, document_analysis, management
from app.services import management_summary


SHORT_ACTION = "kurzer Befehl mit höchstens etwa 10 Wörtern"
ACTION_EXAMPLE = "„Jahresabschluss 2022 anfordern“"
RISK_FIRST_SENTENCE = (
    "Der erste Satz hat höchstens etwa 15 Wörter und benennt den kritischen Punkt; "
    "Einzelheiten folgen erst danach."
)


# ---- Rule 1: one short command as the next action ----


def test_management_next_action_is_one_short_command():
    prompt = management.SYSTEM_PROMPT
    assert f"Genau eine konkrete Handlung als {SHORT_ACTION}, z. B. {ACTION_EXAMPLE}." in prompt
    assert (
        "Keine Begründung, kein Hintergrund und keine Beträge in `next_required_action`; "
        "diese gehören in `action_justification`."
    ) in prompt
    assert (
        "Gründe, Hintergrund und Beträge zur Maßnahme stehen hier, nicht in `next_required_action`."
    ) in prompt


def test_management_outdated_justification_line_is_removed():
    prompt = management.SYSTEM_PROMPT
    assert "= erkläre knapp, welche belegten Tatsachen" not in prompt
    assert "Formuliere eine konkrete ausführbare Handlung." not in prompt


def test_document_analysis_next_action_is_one_short_command():
    prompt = document_analysis.SYSTEM_PROMPT
    assert f"Genau eine Handlung als {SHORT_ACTION}, z. B. {ACTION_EXAMPLE}." in prompt
    assert (
        "Keine Begründung, kein Hintergrund und keine Beträge in `proposed_next_action`"
    ) in prompt


# ---- Rule 4: risk reason starts with the critical point ----


def test_management_risk_comment_starts_with_short_critical_point():
    prompt = management.SYSTEM_PROMPT
    assert f"Aufbau von `risk_comment`: {RISK_FIRST_SENTENCE}" in prompt
    assert "Formuliere möglichst knapp, damit der Management-Blick" not in prompt


def test_document_analysis_risk_reason_starts_with_short_critical_point():
    assert f"Aufbau von `risk_reason`: {RISK_FIRST_SENTENCE}" in document_analysis.SYSTEM_PROMPT


# ---- Rules 2 and 3: case analysis (intelligence and report) ----


def test_analysis_format_rules_cover_chronology_and_lists():
    rules = case_assistant.ANALYSIS_FORMAT_RULES
    assert "`date` immer als TT.MM.JJJJ, nur wenn der genaue Tag belegt ist; sonst null." in rules
    assert "ist nur Monat oder Jahr belegt, ist `date` null" in rules
    assert "`event` ist ein kurzer Titel mit höchstens etwa 12 Wörtern." in rules
    assert "`significance` ist genau ein Satz." in rules
    assert (
        "Jeder Eintrag in `contradictions`, `information_gaps`, `unresolved_issues` und "
        "`missing_information` beginnt mit einer kurzen Aussage (höchstens etwa 15 Wörter); "
        "Einzelheiten folgen erst in einem zweiten Satz."
    ) in rules
    # Deadlines in the report keep the ISO format the frontend parses.
    assert "`date` in `report_deadlines` bleibt im ISO-Format YYYY-MM-DD." in rules


def test_analysis_format_rules_apply_to_intelligence_and_report_only():
    rules = case_assistant.ANALYSIS_FORMAT_RULES
    tasks = case_assistant.TASK_PROMPTS
    assert rules in tasks["intelligence"]
    assert rules in tasks["report"]
    for task, prompt in tasks.items():
        if task not in {"intelligence", "report"}:
            assert rules not in prompt, task
    assert rules not in case_assistant.CHAT_CONVERSATIONAL_PROMPT


# ---- Rule 5: prompt versions raised ----


def test_prompt_versions_raised():
    expected = {
        management.MANAGEMENT_PROMPT_VERSION: (
            "management-v19-short-action-risk",
            "management-v18-compact-critical-risk",
        ),
        document_analysis.DOCUMENT_ANALYSIS_PROMPT_VERSION: (
            "document-analysis-v10-short-action-risk",
            "document-analysis-v9-natural-german",
        ),
        # Raised again by the chat prompt consolidation (test_chat_prompt_consolidation.py).
        case_assistant.CASE_ASSISTANT_PROMPT_VERSION: (
            "case-assistant-v23-consolidated-chat",
            "case-assistant-v22-compact-analysis-format",
        ),
    }
    for version, (new, old) in expected.items():
        assert version == new
        assert version != old
        # prompt_version columns are String(50) (models.py).
        assert len(version) <= 50


# ---- Retry correction no longer asks for long fields ----


def test_management_retry_correction_keeps_action_short(monkeypatch):
    same_text = "Jahresabschluss 2022 beim Schuldner anfordern"
    first = schemas.ManagementSummaryAnalysis(
        short_case_summary="Forderung aus Lieferung gegen den Schuldner.",
        latest_development=same_text,
        next_required_action=same_text,
        suggested_risk="Medium",
        risk_comment="Zahlung ist nicht belegt.",
        suggested_status="In Progress",
        status_reason="Unterlagen fehlen.",
    )
    corrections: list[str | None] = []

    def fake_parse(context, *, correction=None):
        corrections.append(correction)
        return first.model_copy(deep=True)

    monkeypatch.setattr(management_summary, "_parse_management_summary", fake_parse)

    management_summary.generate_management_summary("Falldaten")

    assert len(corrections) == 2
    correction = corrections[1]
    assert correction is not None
    assert (
        "'next_required_action' bleibt ein kurzer Befehl; Gründe gehören in "
        "'action_justification'."
    ) in correction
    assert "kürze die Felder nicht künstlich" not in correction
