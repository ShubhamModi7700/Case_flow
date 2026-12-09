"""Working days for the preparation start (docs/plan.md, "Preparation start
skips public holidays").

A working day is Monday to Friday and neither a public holiday nor a firm day
off. Holidays of all Bundesländer count: the firm is in Munich, but
counterparties and courts in other states may be closed. Easter-based dates and
Buß- und Bettag are computed for any year, so lookups work across the year
boundary. The due date of a deadline is never moved (no §193 BGB); only the
preparation start uses this module.
"""

from __future__ import annotations

from datetime import date, timedelta
from functools import lru_cache

# =====================================================================
# === PUBLIC HOLIDAYS: NATIONWIDE ===
# =====================================================================
# (month, day): Neujahr, Tag der Arbeit, Tag der Deutschen Einheit,
# 1. und 2. Weihnachtstag.
NATIONWIDE_FIXED = ((1, 1), (5, 1), (10, 3), (12, 25), (12, 26))
# Days after Easter Sunday: Karfreitag, Ostermontag, Christi Himmelfahrt,
# Pfingstmontag.
NATIONWIDE_EASTER_OFFSETS = (-2, 1, 39, 50)

# =====================================================================
# === PUBLIC HOLIDAYS: BAVARIA ===
# =====================================================================
# Heilige Drei Könige, Mariä Himmelfahrt, Allerheiligen.
# The Augsburger Friedensfest (08.08., city of Augsburg only) is left out on purpose.
BAVARIA_FIXED = ((1, 6), (8, 15), (11, 1))
# Fronleichnam.
BAVARIA_EASTER_OFFSETS = (60,)

# =====================================================================
# === PUBLIC HOLIDAYS: OTHER BUNDESLÄNDER ===
# =====================================================================
# Set to False to stop counting this whole group.
INCLUDE_OTHER_STATES = True
# Frauentag, Weltkindertag, Reformationstag.
OTHER_STATES_FIXED = ((3, 8), (9, 20), (10, 31))
# Buß- und Bettag (Wednesday before 23 November).
OTHER_STATES_BUSS_UND_BETTAG = True

# =====================================================================
# === FIRM PRACTICE: DAYS OFF (not public holidays) ===
# =====================================================================
# Heiligabend and Silvester.
FIRM_DAYS_OFF = ((12, 24), (12, 31))
# =====================================================================


def easter_sunday(year: int) -> date:
    """Easter Sunday by the anonymous Gregorian algorithm."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7  # noqa: E741 (name from the algorithm)
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return date(year, month, day + 1)


def buss_und_bettag(year: int) -> date:
    """The Wednesday strictly before 23 November."""
    day = date(year, 11, 22)
    return day - timedelta(days=(day.weekday() - 2) % 7)


@lru_cache(maxsize=None)
def non_working_dates(year: int) -> frozenset[date]:
    """Public holidays of all groups and the firm days off in ``year``."""
    fixed = list(NATIONWIDE_FIXED) + list(BAVARIA_FIXED) + list(FIRM_DAYS_OFF)
    offsets = list(NATIONWIDE_EASTER_OFFSETS) + list(BAVARIA_EASTER_OFFSETS)
    extra: list[date] = []
    if INCLUDE_OTHER_STATES:
        fixed += list(OTHER_STATES_FIXED)
        if OTHER_STATES_BUSS_UND_BETTAG:
            extra.append(buss_und_bettag(year))
    easter = easter_sunday(year)
    days = {date(year, month, day) for month, day in fixed}
    days.update(easter + timedelta(days=offset) for offset in offsets)
    days.update(extra)
    return frozenset(days)


def is_non_working_day(day: date) -> bool:
    """Saturday, Sunday, a public holiday or a firm day off."""
    return day.weekday() >= 5 or day in non_working_dates(day.year)


def working_day_before(day: date) -> date:
    """The latest working day strictly before ``day``."""
    day -= timedelta(days=1)
    while is_non_working_day(day):
        day -= timedelta(days=1)
    return day
