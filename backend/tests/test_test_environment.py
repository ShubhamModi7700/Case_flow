"""Guard: the test process must never carry production configuration.

Importing ``app.database`` used to load ``backend/.env``, so every test run had
the production DATABASE_URL, Supabase key and OpenAI key in its environment
and the SQLAlchemy engine pointed at the production host. ``tests/conftest.py``
now sets dummy values and skips ``.env``; these tests fail if that is lost.

The expected values are deliberately repeated here instead of imported from
conftest, so this file still detects the problem when conftest is missing.
"""

import os

import app.database as database

LOOPBACK_HOST = "127.0.0.1"
DUMMY_OPENAI_API_KEY = "test-dummy-openai-key"


# Compare first, assert on the boolean: pytest's assertion introspection would
# otherwise print the real host/key into the failure output.


def test_database_engine_points_to_loopback() -> None:
    is_loopback = database.engine.url.host == LOOPBACK_HOST
    assert is_loopback, "Database engine host is not 127.0.0.1 during tests"


def test_openai_key_is_dummy() -> None:
    is_dummy = os.environ.get("OPENAI_API_KEY") == DUMMY_OPENAI_API_KEY
    assert is_dummy, "OPENAI_API_KEY is not the test dummy during tests"


def test_env_file_not_loaded() -> None:
    assert database.loaded is False
