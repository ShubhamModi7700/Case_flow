"""Startup check: DATABASE_URL must use the psycopg 3 driver.

A plain ``postgresql://`` or ``postgres://`` URL makes SQLAlchemy load
psycopg2, which is not installed, so the backend used to fail at start with
an import error that was hard to read (incident on 3 December).
``get_database_url`` now refuses such a URL with a clear message and never
puts the URL into the message or the output.
"""

import pytest
from sqlalchemy import create_engine

import app.database as database

SECRET = "secretpw"
HOST = "db.example.invalid"


@pytest.mark.parametrize("scheme", ["postgresql://", "postgres://"])
def test_url_without_psycopg_driver_is_refused(scheme, monkeypatch, capsys) -> None:
    monkeypatch.setenv("DATABASE_URL", f"{scheme}u:{SECRET}@{HOST}:5432/x")

    # Same order as at module import: read the URL, then build the engine.
    with pytest.raises(RuntimeError, match=r"must start with postgresql\+psycopg://") as exc_info:
        create_engine(database.get_database_url())

    output = capsys.readouterr()
    texts = (str(exc_info.value), output.out, output.err)
    # Compare first, assert on the boolean: no URL parts in the failure output.
    leaks_url = any(SECRET in text or HOST in text for text in texts)
    assert not leaks_url, "DATABASE_URL parts appear in the error or output"


def test_psycopg_url_is_returned_unchanged(monkeypatch) -> None:
    url = f"postgresql+psycopg://u:{SECRET}@{HOST}:5432/x"
    monkeypatch.setenv("DATABASE_URL", url)

    is_unchanged = database.get_database_url() == url
    assert is_unchanged, "postgresql+psycopg:// URL was changed"
