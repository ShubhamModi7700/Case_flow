"""Test-process isolation from production configuration.

This module is loaded by pytest before any test module, and therefore before
any ``app`` module is imported. It

* force-sets dummy values for every secret/endpoint the app reads at import
  time (a loopback database on port 1, so an accidental connect is refused
  immediately), and
* replaces ``dotenv.load_dotenv`` with a no-op, so ``backend/.env`` is never
  loaded into the test process (``app.database``, ``app.main`` and
  ``app.seed`` bind ``load_dotenv`` at their own import time).

``tests/test_test_environment.py`` fails if this isolation is lost.
"""

import os

import dotenv

DUMMY_ENV = {
    "DATABASE_URL": "postgresql+psycopg://caseflow_test:caseflow_test@127.0.0.1:1/caseflow_test",
    "SUPABASE_URL": "http://127.0.0.1:1",
    "SUPABASE_SERVICE_ROLE_KEY": "test-dummy-supabase-key",
    "OPENAI_API_KEY": "test-dummy-openai-key",
    "SESSION_SECRET_KEY": "test-dummy-session-secret",
}

# Force-set (not setdefault): values exported in the developer's shell must not win either.
os.environ.update(DUMMY_ENV)


def _skip_dotenv(*_args, **_kwargs) -> bool:
    return False


dotenv.load_dotenv = _skip_dotenv
