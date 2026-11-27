"""Regression test for audit finding 1.7 (audit test Q1-08).

If tiktoken could not load cl100k_base (e.g. in an offline container without
the cached encoding), chunking fell back to character-based estimates and
count_tokens to the UTF-8 byte length without any log entry. Every fallback
is now logged as a warning.
"""

import logging

from app.services import chunking
from app.services.chunking import count_tokens, split_text

CHUNKING_LOGGER = "app.services.chunking"
TEXT = "\n".join(f"Zeile {number}: Der Mandant schildert den Sachverhalt ausführlich." for number in range(600))


def _fallback_warnings(caplog) -> list[str]:
    return [
        record.getMessage()
        for record in caplog.records
        if record.name == CHUNKING_LOGGER and record.levelno == logging.WARNING
    ]


def _offline(monkeypatch):
    def unavailable(name):
        raise ConnectionError(f"offline, {name} not cached")

    monkeypatch.setattr(chunking.tiktoken, "get_encoding", unavailable)


def test_q1_08_tiktoken_fallback_in_chunking_is_logged(monkeypatch, caplog):
    _offline(monkeypatch)

    with caplog.at_level(logging.WARNING, logger=CHUNKING_LOGGER):
        chunks = split_text(TEXT)

    # The fallback itself is unchanged: character windows with estimated tokens.
    assert len(chunks) > 1
    assert all(chunk.token_count == len(chunk.content) // 4 for chunk in chunks)
    messages = _fallback_warnings(caplog)
    assert len(messages) == 1
    assert "cl100k_base" in messages[0]
    assert "ConnectionError: offline, cl100k_base not cached" in messages[0]
    assert "character-based" in messages[0]


def test_q1_08_tiktoken_fallback_in_count_tokens_is_logged(monkeypatch, caplog):
    _offline(monkeypatch)

    with caplog.at_level(logging.WARNING, logger=CHUNKING_LOGGER):
        assert count_tokens("Grüße") == len("Grüße".encode("utf-8"))

    assert len(_fallback_warnings(caplog)) == 1


def test_no_warning_when_tiktoken_loads(caplog):
    with caplog.at_level(logging.WARNING, logger=CHUNKING_LOGGER):
        chunks = split_text(TEXT)

    assert chunks and all(chunk.token_count <= 700 for chunk in chunks)
    assert _fallback_warnings(caplog) == []
