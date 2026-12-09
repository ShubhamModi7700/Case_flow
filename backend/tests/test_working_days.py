"""Working days for the preparation start (docs/plan.md, "Preparation start
skips public holidays"). Pure date logic; no database, no network."""

from datetime import date

import pytest

from app.services import working_days
from app.services.working_days import (
    buss_und_bettag,
    easter_sunday,
    is_non_working_day,
    working_day_before,
)


@pytest.mark.parametrize(
    ("year", "expected"),
    [
        (2026, date(2026, 4, 5)),
        (2027, date(2027, 3, 28)),
        (2028, date(2028, 4, 16)),
        (2029, date(2029, 4, 1)),
        (2030, date(2030, 4, 21)),
    ],
)
def test_easter_sunday(year, expected):
    assert easter_sunday(year) == expected


def test_buss_und_bettag():
    assert buss_und_bettag(2026) == date(2026, 11, 18)
    assert buss_und_bettag(2027) == date(2027, 11, 17)


HOLIDAYS = {
    2026: {
        # Nationwide
        "Neujahr": date(2026, 1, 1),
        "Karfreitag": date(2026, 4, 3),
        "Ostermontag": date(2026, 4, 6),
        "Tag der Arbeit": date(2026, 5, 1),
        "Christi Himmelfahrt": date(2026, 5, 14),
        "Pfingstmontag": date(2026, 5, 25),
        "Tag der Deutschen Einheit": date(2026, 10, 3),
        "1. Weihnachtstag": date(2026, 12, 25),
        "2. Weihnachtstag": date(2026, 12, 26),
        # Bavaria
        "Heilige Drei Könige": date(2026, 1, 6),
        "Fronleichnam": date(2026, 6, 4),
        "Mariä Himmelfahrt": date(2026, 8, 15),
        "Allerheiligen": date(2026, 11, 1),
        # Other Bundesländer
        "Frauentag": date(2026, 3, 8),
        "Weltkindertag": date(2026, 9, 20),
        "Reformationstag": date(2026, 10, 31),
        "Buß- und Bettag": date(2026, 11, 18),
        # Firm practice
        "Heiligabend": date(2026, 12, 24),
        "Silvester": date(2026, 12, 31),
    },
    2027: {
        "Neujahr": date(2027, 1, 1),
        "Karfreitag": date(2027, 3, 26),
        "Ostermontag": date(2027, 3, 29),
        "Tag der Arbeit": date(2027, 5, 1),
        "Christi Himmelfahrt": date(2027, 5, 6),
        "Pfingstmontag": date(2027, 5, 17),
        "Tag der Deutschen Einheit": date(2027, 10, 3),
        "1. Weihnachtstag": date(2027, 12, 25),
        "2. Weihnachtstag": date(2027, 12, 26),
        "Heilige Drei Könige": date(2027, 1, 6),
        "Fronleichnam": date(2027, 5, 27),
        "Mariä Himmelfahrt": date(2027, 8, 15),
        "Allerheiligen": date(2027, 11, 1),
        "Frauentag": date(2027, 3, 8),
        "Weltkindertag": date(2027, 9, 20),
        "Reformationstag": date(2027, 10, 31),
        "Buß- und Bettag": date(2027, 11, 17),
        "Heiligabend": date(2027, 12, 24),
        "Silvester": date(2027, 12, 31),
    },
}


@pytest.mark.parametrize(
    ("name", "day"),
    [(f"{name} {year}", day) for year, days in HOLIDAYS.items() for name, day in days.items()],
)
def test_every_holiday_and_firm_day_off_is_non_working(name, day):
    assert is_non_working_day(day), name
    # Not only because it falls on a weekend: it is in the holiday set itself.
    assert day in working_days.non_working_dates(day.year), name


@pytest.mark.parametrize("year", [2026, 2027, 2028])
def test_augsburger_friedensfest_is_not_counted(year):
    # 08.08. is a Saturday in 2026 and a Sunday in 2027, so it is checked
    # against the holiday set; in 2028 it is a Tuesday and a working day.
    assert date(year, 8, 8) not in working_days.non_working_dates(year)
    assert not is_non_working_day(date(2028, 8, 8))


@pytest.mark.parametrize("day", [date(2026, 12, 9), date(2027, 12, 23), date(2027, 8, 9)])
def test_plain_weekdays_are_working_days(day):
    assert not is_non_working_day(day)


def test_weekends_are_non_working():
    assert is_non_working_day(date(2026, 12, 12))  # Saturday
    assert is_non_working_day(date(2026, 12, 13))  # Sunday


@pytest.mark.parametrize(
    ("day", "expected"),
    [
        (date(2026, 11, 21), date(2026, 11, 20)),  # Saturday -> Friday
        (date(2026, 12, 24), date(2026, 12, 23)),  # Heiligabend -> 23.12.
        (date(2026, 4, 6), date(2026, 4, 2)),  # Ostermontag -> Gründonnerstag
        (date(2027, 9, 20), date(2027, 9, 17)),  # Weltkindertag (Mon) -> Fri
        # Chain over Christmas to New Year 2026/27 (24.12.-01.01., then 06.01.).
        (date(2026, 12, 28), date(2026, 12, 23)),  # 27., 26., 25., 24. skipped
        (date(2027, 1, 1), date(2026, 12, 30)),  # across the year boundary
        (date(2027, 1, 4), date(2026, 12, 30)),  # 03., 02., 01.01., 31.12. skipped
        (date(2027, 1, 7), date(2027, 1, 5)),  # Heilige Drei Könige skipped
        (date(2026, 12, 10), date(2026, 12, 9)),  # plain weekday
    ],
)
def test_working_day_before(day, expected):
    assert working_day_before(day) == expected
    assert not is_non_working_day(expected)


def test_other_states_group_can_be_switched_off(monkeypatch):
    working_days.non_working_dates.cache_clear()
    monkeypatch.setattr(working_days, "INCLUDE_OTHER_STATES", False)
    try:
        # Reformationstag (Fri 31.10.2025) and Buß- und Bettag are then working days.
        assert not is_non_working_day(date(2025, 10, 31))
        assert not is_non_working_day(date(2026, 11, 18))
        # Nationwide, Bavaria and the firm days off still count.
        assert date(2026, 10, 3) in working_days.non_working_dates(2026)
        assert is_non_working_day(date(2026, 1, 6))
        assert is_non_working_day(date(2026, 12, 24))
    finally:
        working_days.non_working_dates.cache_clear()
