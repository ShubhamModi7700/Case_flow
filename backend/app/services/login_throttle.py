"""Login attempt limiting (step 31).

Failed logins are counted per email and per client IP in
``public.login_throttles`` (sql/login_throttles.sql), because the backend runs
as several Vercel function instances and an in-memory counter would not be
shared. A key is blocked for ``BLOCK`` once it reaches its limit within
``WINDOW``, counted from the first failure of the window. While a key is
blocked the password is not checked.

Keys are ``HMAC-SHA256(SESSION_SECRET_KEY, "login-throttle:<scope>:<value>")``:
the table and the log lines hold no email address and no IP. Rotating the
secret resets every counter.

Both rows of an attempt are locked (``SELECT ... FOR UPDATE``), the email row
first, then the IP row, so parallel attempts on one key are counted one after
the other and two attempts never lock in opposite order.
"""

import hashlib
import hmac
import ipaddress
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from fastapi import Request
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app import models

# --- Limits (step 31). Change here only. -------------------------------------
MAX_FAILURES_PER_EMAIL = 5
# Temporarily 200 for the first deploy: lower to 20 after the two-networks
# check (docs/plan.md, "To verify on staging") shows that the backend sees the
# browser's IP and not that of Vercel's proxy, which all users would share.
MAX_FAILURES_PER_IP = 200
WINDOW = timedelta(minutes=15)
BLOCK = timedelta(minutes=15)
# A row whose last change is older than this has neither an open window nor a
# block (both end at most 15 minutes after the last failure) and is deleted.
STALE_AFTER = timedelta(hours=1)
# -----------------------------------------------------------------------------

SCOPE_EMAIL = "email"
SCOPE_IP = "ip"
SCOPES = (SCOPE_EMAIL, SCOPE_IP)

TOO_MANY_ATTEMPTS = "Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen."

REF_LENGTH = 12

# Headers set by Vercel, which overwrites a value sent by the client.
# x-vercel-forwarded-for first: Vercel documents that x-forwarded-for (and
# x-real-ip, identical to it) can be overwritten by a proxy in front of the
# deployment, and the frontend's /api rewrite is such a proxy.
TRUSTED_IP_HEADERS = ("x-vercel-forwarded-for", "x-real-ip")

UNKNOWN_IP = "unknown"


def now() -> datetime:
    """Current time (UTC). Tests patch this function."""
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    # SQLite returns naive datetimes; every stored value is UTC.
    if value is None or value.tzinfo is not None:
        return value
    return value.replace(tzinfo=timezone.utc)


def normalize_email(email: str) -> str:
    """As ``get_user_by_email`` (app/auth.py) looks the user up."""
    return email.strip().lower()


def key_for(scope: str, value: str) -> str:
    secret = os.getenv("SESSION_SECRET_KEY", "").strip()
    if not secret:
        raise RuntimeError("SESSION_SECRET_KEY is missing")
    message = f"login-throttle:{scope}:{value}".encode("utf-8")
    return hmac.new(secret.encode("utf-8"), message, hashlib.sha256).hexdigest()


def ref(key: str) -> str:
    """Start of a stored key, for log lines."""
    return key[:REF_LENGTH]


def _on_vercel() -> bool:
    return os.getenv("VERCEL", "").strip() == "1"


def _parse_ip(value: str) -> str | None:
    first = value.split(",")[0].strip()
    try:
        return str(ipaddress.ip_address(first))
    except ValueError:
        return None


def client_ip(request: Request) -> str:
    """The client's IP. Forwarding headers count only on Vercel.

    Outside Vercel (local, tests) any forwarding header may come from the
    client itself, so only the socket address counts there.
    """
    if _on_vercel():
        for header in TRUSTED_IP_HEADERS:
            value = request.headers.get(header)
            if value:
                parsed = _parse_ip(value)
                if parsed:
                    return parsed

    host = request.client.host if request.client else ""
    if not host:
        return UNKNOWN_IP
    return _parse_ip(host) or host


@dataclass
class LoginAttempt:
    email_key: str
    ip_key: str
    email_row: models.LoginThrottle
    ip_row: models.LoginThrottle

    @property
    def email_ref(self) -> str:
        return ref(self.email_key)

    @property
    def ip_ref(self) -> str:
        return ref(self.ip_key)


def _insert_if_missing(db: Session, key: str, scope: str, at: datetime) -> None:
    dialect = db.get_bind().dialect.name
    if dialect == "postgresql":
        from sqlalchemy.dialects.postgresql import insert
    elif dialect == "sqlite":
        from sqlalchemy.dialects.sqlite import insert
    else:  # pragma: no cover - only PostgreSQL and SQLite (tests) are used
        raise RuntimeError(f"unsupported database dialect: {dialect}")

    db.execute(
        insert(models.LoginThrottle)
        .values(key_hash=key, scope=scope, failures=0, updated_at=at)
        .on_conflict_do_nothing(index_elements=["key_hash"])
    )


def _locked_row(db: Session, key: str, scope: str, at: datetime) -> models.LoginThrottle:
    _insert_if_missing(db, key, scope, at)
    return db.execute(
        select(models.LoginThrottle)
        .where(models.LoginThrottle.key_hash == key)
        .with_for_update()
    ).scalar_one()


def begin_attempt(db: Session, email: str, ip: str) -> LoginAttempt:
    """Lock the email row, then the IP row (created when missing)."""
    at = now()
    email_key = key_for(SCOPE_EMAIL, normalize_email(email))
    ip_key = key_for(SCOPE_IP, ip)
    email_row = _locked_row(db, email_key, SCOPE_EMAIL, at)
    ip_row = _locked_row(db, ip_key, SCOPE_IP, at)
    return LoginAttempt(email_key=email_key, ip_key=ip_key, email_row=email_row, ip_row=ip_row)


def blocked_scope(attempt: LoginAttempt) -> str | None:
    """``"email"`` or ``"ip"`` while that key is blocked, else None."""
    at = now()
    for scope, row in ((SCOPE_EMAIL, attempt.email_row), (SCOPE_IP, attempt.ip_row)):
        blocked_until = _aware(row.blocked_until)
        if blocked_until is not None and blocked_until > at:
            return scope
    return None


def _count_failure(row: models.LoginThrottle, limit: int, at: datetime) -> None:
    window_started_at = _aware(row.window_started_at)
    if window_started_at is None or window_started_at + WINDOW <= at:
        row.failures = 1
        row.window_started_at = at
    else:
        row.failures = (row.failures or 0) + 1
    if row.failures >= limit:
        # The window started at or before this failure, so it has ended by the
        # time the block ends; the next failure then starts a new window.
        row.blocked_until = at + BLOCK
    row.updated_at = at


def _delete_stale_rows(db: Session, at: datetime) -> None:
    # SKIP LOCKED: never wait for a row another login holds, so the cleanup
    # cannot deadlock with it. SQLite ignores the locking clause.
    stale = (
        select(models.LoginThrottle.key_hash)
        .where(models.LoginThrottle.updated_at < at - STALE_AFTER)
        .with_for_update(skip_locked=True)
    )
    db.execute(
        delete(models.LoginThrottle)
        .where(models.LoginThrottle.key_hash.in_(stale))
        .execution_options(synchronize_session=False)
    )


def record_failure(db: Session, attempt: LoginAttempt) -> None:
    at = now()
    _count_failure(attempt.email_row, MAX_FAILURES_PER_EMAIL, at)
    _count_failure(attempt.ip_row, MAX_FAILURES_PER_IP, at)
    db.flush()
    _delete_stale_rows(db, at)


def record_success(db: Session, attempt: LoginAttempt) -> None:
    """Reset the email counter. The IP counter stays, so that logging in to an
    account of one's own does not reset the limit for an IP."""
    db.delete(attempt.email_row)
    db.flush()
