"""Login attempt limiting (step 31).

POST /auth/login used to accept unlimited attempts. Now 5 failed attempts for
one email within 15 minutes, or ``MAX_FAILURES_PER_IP`` from one IP (the IP
tests patch it to ``TEST_IP_LIMIT``), block further attempts for
15 minutes with 429 and a fixed German text, the same for unknown emails. A
successful login resets the email counter. Failed and blocked attempts are
logged without password, email or IP.

The module imports nothing introduced by the change at module level
(``app.services.login_throttle`` and ``models.LoginThrottle`` are looked up
lazily), so on the old code the tests fail on their assertions.

SQLite in memory, real password hashing, time patched through
``login_throttle.now``. No network, no real database.
"""

import importlib
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool
from starlette.middleware.sessions import SessionMiddleware
from starlette.requests import Request

from app import auth as app_auth
from app import models
from app.database import Base, get_db
from app.routes import auth as auth_routes

LIMIT_TEXT = "Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen."
WRONG_TEXT = "E-Mail-Adresse oder Passwort ist falsch"

EMAIL = "anna.anwalt@example.com"
PASSWORD = "Richtig-Passwort-123"
WRONG_PASSWORD = "MARKERPW-falsch-987"
UNKNOWN_EMAIL = "niemand.markerunknown@example.com"
INACTIVE_EMAIL = "ina.inaktiv@example.com"
IP_A = "203.0.113.77"
IP_B = "198.51.100.9"

T0 = datetime(2026, 12, 8, 9, 0, tzinfo=timezone.utc)

# Patched into login_throttle.MAX_FAILURES_PER_IP by the ``ip_limit`` fixture:
# above the per-email limit and far below the deployed value.
TEST_IP_LIMIT = 7

# Attributes every LogRecord has; anything else is an extra field.
_STANDARD_ATTRIBUTES = set(vars(logging.LogRecord("x", logging.INFO, "x", 1, "x", None, None))) | {
    "message", "asctime",
}


def _throttle():
    try:
        return importlib.import_module("app.services.login_throttle")
    except ImportError:  # old code
        return None


def _require_throttle():
    module = _throttle()
    if module is None:
        pytest.fail("app.services.login_throttle is missing")
    return module


def _throttle_model():
    model = getattr(models, "LoginThrottle", None)
    if model is None:
        pytest.fail("models.LoginThrottle is missing")
    return model


class World:
    def __init__(self, monkeypatch):
        self.monkeypatch = monkeypatch
        self.engine = create_engine(
            "sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool
        )
        tables = [models.User.__table__]
        throttle_model = getattr(models, "LoginThrottle", None)
        if throttle_model is not None:
            tables.append(throttle_model.__table__)
        Base.metadata.create_all(self.engine, tables=tables)
        self.factory = sessionmaker(bind=self.engine, class_=Session, autoflush=False, expire_on_commit=False)

        self.now = T0
        module = _throttle()
        if module is not None:
            monkeypatch.setattr(module, "now", lambda: self.now)
        monkeypatch.delenv("VERCEL", raising=False)

        app = FastAPI()
        app.add_middleware(SessionMiddleware, secret_key="test-session-secret")
        app.include_router(auth_routes.router)

        def override_db():
            db = self.factory()
            try:
                yield db
            finally:
                db.close()

        app.dependency_overrides[get_db] = override_db
        self.client = TestClient(app)

        with self.factory() as db:
            db.add_all([
                models.User(id=1, email=EMAIL, full_name="Anna Anwalt", role="User", is_active=True,
                            hashed_password=app_auth.hash_password(PASSWORD)),
                models.User(id=2, email=INACTIVE_EMAIL, full_name="Ina Inaktiv", role="User", is_active=False,
                            hashed_password=app_auth.hash_password(PASSWORD)),
            ])
            db.commit()

    def on_vercel(self):
        self.monkeypatch.setenv("VERCEL", "1")

    def login(self, email=EMAIL, password=PASSWORD, ip=None, headers=None):
        all_headers = dict(headers or {})
        if ip is not None:
            all_headers["x-vercel-forwarded-for"] = ip
        self.client.cookies.clear()
        return self.client.post("/auth/login", json={"email": email, "password": password}, headers=all_headers)

    def fail(self, times, email=EMAIL, **kwargs):
        for _ in range(times):
            response = self.login(email=email, password=WRONG_PASSWORD, **kwargs)
            assert response.status_code == 401, response.text
            assert response.json()["detail"] == WRONG_TEXT

    def rows(self, scope=None):
        model = _throttle_model()
        with self.factory() as db:
            query = select(model)
            if scope is not None:
                query = query.where(model.scope == scope)
            return list(db.execute(query).scalars())


@pytest.fixture
def world(monkeypatch):
    return World(monkeypatch)


def _assert_limited(response):
    assert response.status_code == 429, response.text
    assert response.json()["detail"] == LIMIT_TEXT


def test_limit_text_is_the_same_in_backend_and_frontend():
    throttle = _require_throttle()
    assert throttle.TOO_MANY_ATTEMPTS == LIMIT_TEXT
    frontend = Path(__file__).resolve().parents[2] / "Fronted" / "src" / "utils" / "userFacingErrors.ts"
    assert f'"{LIMIT_TEXT}"' in frontend.read_text(encoding="utf-8")


# --- Per email -----------------------------------------------------------------


def test_sixth_attempt_after_five_failures_is_refused_even_with_the_right_password(world):
    world.fail(5)

    _assert_limited(world.login())


def test_unknown_email_gets_the_same_answers_as_a_known_one(world):
    world.fail(5, email=UNKNOWN_EMAIL)

    _assert_limited(world.login(email=UNKNOWN_EMAIL))


def test_email_is_counted_case_insensitively(world):
    world.fail(3, email=EMAIL.upper())
    world.fail(2, email=EMAIL)

    _assert_limited(world.login())


def test_block_lasts_fifteen_minutes_from_the_fifth_failure(world):
    for second in range(5):
        world.now = T0 + timedelta(seconds=second)
        world.fail(1)
    fifth_failure = T0 + timedelta(seconds=4)

    world.now = fifth_failure + timedelta(minutes=14, seconds=59)
    _assert_limited(world.login())

    world.now = fifth_failure + timedelta(minutes=15)
    assert world.login().status_code == 200


def test_failures_spread_over_more_than_fifteen_minutes_do_not_block(world):
    for minute in (0, 4, 8, 12, 16):
        world.now = T0 + timedelta(minutes=minute)
        world.fail(1)

    world.now = T0 + timedelta(minutes=17)
    assert world.login().status_code == 200


def test_success_resets_the_email_counter_but_not_the_ip_counter(world):
    world.fail(4)
    assert world.login().status_code == 200
    world.fail(4)
    assert world.login().status_code == 200

    assert world.rows("email") == []
    [ip_row] = world.rows("ip")
    assert ip_row.failures == 8


def test_blocked_attempt_does_not_check_the_password(world, monkeypatch):
    world.fail(5)
    calls = []
    real_verify = app_auth.verify_password
    monkeypatch.setattr(app_auth, "verify_password", lambda *args: calls.append(1) or real_verify(*args))

    _assert_limited(world.login())
    assert calls == []


# --- Per IP ----------------------------------------------------------------------


@pytest.fixture
def ip_limit(monkeypatch):
    """Patch the IP limit to a small value, so the test needs few password hashes.

    The service reads the constant at call time, so the patched value is the
    limit the route applies. On the old code there is nothing to patch.
    """
    module = _throttle()
    if module is not None:
        monkeypatch.setattr(module, "MAX_FAILURES_PER_IP", TEST_IP_LIMIT)
    return TEST_IP_LIMIT


def test_ip_is_blocked_at_its_limit_and_only_that_ip(world, ip_limit):
    world.on_vercel()
    for number in range(ip_limit - 1):
        world.fail(1, email=f"person{number}@example.com", ip=IP_A)
    # One failure below the limit: not blocked (a success keeps the IP counter).
    assert world.login(ip=IP_A).status_code == 200

    world.fail(1, email="letzter@example.com", ip=IP_A)

    _assert_limited(world.login(ip=IP_A))
    assert world.login(ip=IP_B).status_code == 200


def test_forged_forwarding_headers_do_not_bypass_the_ip_limit_outside_vercel(world, ip_limit):
    for number in range(ip_limit):
        forged = f"10.0.{number}.1"
        world.fail(1, email=f"person{number}@example.com", headers={
            "x-forwarded-for": forged, "x-real-ip": forged, "x-vercel-forwarded-for": forged,
        })

    _assert_limited(world.login(headers={"x-forwarded-for": "10.9.9.9", "x-vercel-forwarded-for": "10.9.9.9"}))


def _request(headers: dict[str, str], client=("192.0.2.10", 5000)) -> Request:
    return Request({
        "type": "http",
        "method": "POST",
        "path": "/auth/login",
        "headers": [(name.encode(), value.encode()) for name, value in headers.items()],
        "client": client,
    })


def test_client_ip_trusts_vercel_headers_only_on_vercel(monkeypatch):
    throttle = _require_throttle()
    both = {"x-vercel-forwarded-for": IP_A, "x-real-ip": IP_B, "x-forwarded-for": "10.1.1.1"}

    monkeypatch.delenv("VERCEL", raising=False)
    assert throttle.client_ip(_request(both)) == "192.0.2.10"

    monkeypatch.setenv("VERCEL", "1")
    assert throttle.client_ip(_request(both)) == IP_A
    assert throttle.client_ip(_request({"x-real-ip": IP_B, "x-forwarded-for": "10.1.1.1"})) == IP_B
    assert throttle.client_ip(_request({"x-vercel-forwarded-for": f"{IP_A}, 10.0.0.1"})) == IP_A
    assert throttle.client_ip(_request({"x-vercel-forwarded-for": "kein-ip", "x-real-ip": IP_B})) == IP_B
    assert throttle.client_ip(_request({"x-vercel-forwarded-for": "kein-ip"})) == "192.0.2.10"
    # A plain x-forwarded-for is never used.
    assert throttle.client_ip(_request({"x-forwarded-for": IP_A})) == "192.0.2.10"


# --- Storage -----------------------------------------------------------------


def test_failure_is_stored_although_the_request_answers_401(world):
    world.on_vercel()
    world.fail(1, ip=IP_A)

    rows = {row.scope: row for row in world.rows()}
    assert set(rows) == {"email", "ip"}
    for row in rows.values():
        assert row.failures == 1
        assert len(row.key_hash) == 64
        # Neither the email nor the IP is stored in plain text.
        assert "anna" not in row.key_hash and IP_A not in row.key_hash


def test_stale_rows_are_deleted_on_the_next_failure(world):
    world.fail(1, email="alt@example.com")
    world.now = T0 + timedelta(minutes=61)
    world.fail(1)

    throttle = _require_throttle()
    [email_row] = world.rows("email")
    assert email_row.key_hash == throttle.key_for("email", EMAIL)


# --- Timing ------------------------------------------------------------------


@pytest.mark.parametrize("email", [UNKNOWN_EMAIL, INACTIVE_EMAIL])
def test_unknown_or_inactive_account_still_checks_a_password_hash(world, monkeypatch, email):
    calls = []
    real_verify = app_auth.verify_password
    monkeypatch.setattr(app_auth, "verify_password", lambda *args: calls.append(1) or real_verify(*args))

    response = world.login(email=email)

    assert response.status_code == 401
    assert response.json()["detail"] == WRONG_TEXT
    assert calls == [1]


# --- Logging -----------------------------------------------------------------


def _record_text(record: logging.LogRecord) -> str:
    extras = {key: value for key, value in vars(record).items() if key not in _STANDARD_ATTRIBUTES}
    return "\n".join((record.getMessage(), repr(extras), logging.Formatter().format(record)))


def test_failed_and_blocked_attempts_are_logged_without_password_email_or_ip(world, caplog):
    world.on_vercel()
    caplog.set_level(logging.WARNING, logger="caseflow.auth")

    world.fail(1, email=UNKNOWN_EMAIL, ip=IP_A)
    world.fail(5, ip=IP_A)
    _assert_limited(world.login(ip=IP_A))

    records = [record for record in caplog.records if record.name == "caseflow.auth"]
    messages = [record.getMessage() for record in records]
    assert len(records) == 7, messages
    assert all(record.levelno == logging.WARNING for record in records)

    assert "login failed:" in messages[0]
    assert "reason=unknown_email" in messages[0] and "user_id=-" in messages[0]
    assert "reason=wrong_password" in messages[1] and "user_id=1" in messages[1]
    assert "email_failures=5" in messages[5]
    assert "login blocked:" in messages[6]
    assert "scope=email" in messages[6] and "user_id=1" in messages[6]

    throttle = _require_throttle()
    email_ref = throttle.key_for("email", EMAIL)[:12]
    assert f"email_ref={email_ref}" in messages[6]

    for record in records:
        text = _record_text(record).lower()
        for marker in ("markerpw", PASSWORD.lower(), "anna.anwalt", "example.com", "markerunknown", IP_A):
            assert marker not in text, (marker, record.getMessage())
