"""The calendar day the firm works in.

Every decision whether a deadline, task or follow-up date is overdue, due today
or upcoming uses ``berlin_today()``, never ``date.today()``: the server clock is
UTC in production, so between Berlin midnight and 01:00 (CET) / 02:00 (CEST)
the two dates differ. Timestamps that record when something happened stay UTC.
"""

from datetime import date, datetime
from zoneinfo import ZoneInfo

BERLIN = ZoneInfo("Europe/Berlin")


def berlin_today(now: datetime | None = None) -> date:
    return (now or datetime.now(BERLIN)).astimezone(BERLIN).date()


def format_calendar_date(value: date) -> str:
    """Format years including legacy years 0001-0999 without ambiguity."""
    return f"{value.day:02d}.{value.month:02d}.{value.year:04d}"
