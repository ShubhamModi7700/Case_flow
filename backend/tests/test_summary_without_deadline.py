"""Management summary without its own "Offene Frist".

Deadlines are kept in the case's deadline list (case_deadlines, step 25) and
confirmed in "Was ist zu tun?". The management summary no longer asks the
model for a deadline and no longer returns one; the status check reads the
case's Hauptfrist (the earliest confirmed deadline of the list) instead.
Approval and response tests: test_case_deadlines.py.

No network, no database, no AI call.
"""

from datetime import date

from app import models, schemas
from app.prompts import management
from app.routes import ai


def _result(**overrides) -> schemas.ManagementSummaryAnalysis:
    values = {
        "short_case_summary": "Der Streit ist durch Vergleich geregelt.",
        "suggested_risk": schemas.RiskLevel.HIGH,
        "risk_comment": "Restrisiko bis zur Erfüllung.",
        "suggested_status": schemas.CaseStatus.IN_PROGRESS,
        "status_reason": "Erfüllung steht aus.",
    }
    values.update(overrides)
    return schemas.ManagementSummaryAnalysis(**values)


def _evidence(text: str) -> models.AIDocumentSuggestion:
    return models.AIDocumentSuggestion(
        id=1, document_id=1, status="Approved", suggested_summary=text,
    )


def _case(primary_deadline: date | None) -> models.Case:
    return models.Case(id=3, title="Nordwerk", status="In Progress", risk="High",
                       primary_deadline=primary_deadline)


# --- what the model is asked for ---------------------------------------------


def test_the_summary_format_sent_to_the_model_has_no_deadline():
    properties = schemas.ManagementSummaryAnalysis.model_json_schema()["properties"]
    assert "open_deadline" not in properties
    assert "deadline_comment" not in properties


def test_the_prompt_points_to_the_deadline_list():
    prompt = management.SYSTEM_PROMPT
    assert "Eine nicht belastbar belegte Handlung oder Frist ist null." not in prompt
    assert "Fristenliste" in prompt


def test_response_and_approval_have_no_deadline_field():
    for model in (schemas.CaseAISummaryResponse, schemas.CaseAISummaryApproval):
        assert "open_deadline" not in model.model_fields, model.__name__
        assert "deadline_comment" not in model.model_fields, model.__name__


# --- status check reads the deadline list ------------------------------------


def test_settled_case_with_a_confirmed_deadline_stays_in_progress():
    result = _result()
    ai._normalize_management_current_state(
        case=_case(date(2026, 12, 20)), result=result,
        newest_confirmed=_evidence("Vergleich unterzeichnet."),
    )
    assert result.suggested_status == schemas.CaseStatus.IN_PROGRESS
    assert result.suggested_risk == schemas.RiskLevel.MEDIUM


def test_settled_case_without_a_deadline_is_completed():
    result = _result()
    ai._normalize_management_current_state(
        case=_case(None), result=result,
        newest_confirmed=_evidence("Vergleich unterzeichnet."),
    )
    assert result.suggested_status == schemas.CaseStatus.COMPLETED
    assert result.suggested_risk == schemas.RiskLevel.LOW


def test_live_escalation_with_a_confirmed_deadline_is_critical():
    result = _result()
    ai._normalize_management_current_state(
        case=_case(date(2026, 12, 20)), result=result,
        newest_confirmed=_evidence("Klage eingereicht."),
    )
    assert result.suggested_status == schemas.CaseStatus.CRITICAL
    assert result.suggested_risk == schemas.RiskLevel.HIGH


def test_live_escalation_without_a_deadline_is_not_critical():
    result = _result()
    ai._normalize_management_current_state(
        case=_case(None), result=result,
        newest_confirmed=_evidence("Klage eingereicht."),
    )
    assert result.suggested_status != schemas.CaseStatus.CRITICAL
    assert result.suggested_risk == schemas.RiskLevel.HIGH
