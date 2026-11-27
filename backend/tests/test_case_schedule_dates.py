"""Calendar dates of a case: Berlin "today", reason format and date validation.

Moved unchanged from the former test_dashboard_worklist.py when the old
dashboard worklist was removed; the code under test is still in use.
"""

from datetime import date, datetime, timezone

import pytest

from app import schemas
from app.clock import berlin_today
from app.services.case_ranking import format_calendar_date


TODAY = date(2026, 11, 17)


@pytest.mark.parametrize("instant,expected", [
    (datetime(2026, 11, 16, 23, 30, tzinfo=timezone.utc), TODAY),
    (datetime(2026, 7, 1, 22, 30, tzinfo=timezone.utc), date(2026, 7, 2)),
    (datetime(2026, 11, 16, 22, 30, tzinfo=timezone.utc), date(2026, 11, 16)),
])
def test_berlin_midnight_including_daylight_saving(instant, expected):
    assert berlin_today(instant) == expected


@pytest.mark.parametrize("year", [1, 26, 999, 2026])
def test_reason_year_format_is_unambiguous_across_platforms(year):
    assert format_calendar_date(date(year, 12, 31)) == f"31.12.{year:04d}"


@pytest.mark.parametrize("schema", [schemas.CaseCreate, schemas.CaseUpdate])
@pytest.mark.parametrize("field", ["primary_deadline", "follow_up_date"])
@pytest.mark.parametrize("value", ["0026-12-31", "31.12.26", "26-12-31"])
def test_case_schedule_writes_reject_accidental_short_years_and_non_iso_dates(schema, field, value):
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        schema.model_validate({"title": "Test", "category": "Other", field: value})


@pytest.mark.parametrize("schema", [schemas.CaseCreate, schemas.CaseUpdate])
@pytest.mark.parametrize("value", ["2026-12-31", "2026-11-30", None])
def test_case_schedule_writes_preserve_valid_iso_dates_and_null(schema, value):
    result = schema.model_validate({"title": "Test", "category": "Other", "follow_up_date": value})
    assert result.model_dump(mode="json")["follow_up_date"] == value


def test_legacy_short_year_case_response_remains_readable():
    result = schemas.CaseResponse.model_validate({
        "id": 8, "title": "Test", "category": "Other", "is_archived": False,
        "created_at": "2026-11-18T10:00:00Z", "updated_at": "2026-11-18T10:00:00Z",
        "follow_up_date": "0026-12-31",
    })
    assert result.model_dump(mode="json")["follow_up_date"] == "0026-12-31"
