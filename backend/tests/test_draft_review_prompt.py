"""Prompt of the draft review (Schriftsatz prüfen).

The draft review has its own prompt and version. The former KI-Assistent
task ``brief_review`` was removed in the phase 3 cleanup.
"""

import typing

from app import schemas
from app.prompts.common import CORE_RULES, HUMAN_REVIEW_RULE
from app.prompts.draft_review import (
    DRAFT_REVIEW_PROMPT_VERSION,
    DRAFT_REVIEW_SYSTEM_PROMPT,
    MAX_DRAFT_REVIEW_POINTS,
    MAX_QUOTE_CHARS,
    build_draft_review_user_content,
)
from app.services.draft_text import MAX_DRAFT_CHARS

KINDS = ("contradiction", "missing_evidence", "strategy_conflict", "legal_risk", "wording_risk")


def test_version_marker():
    assert DRAFT_REVIEW_PROMPT_VERSION == "draft-review-v1"


def test_prompt_contains_the_rules():
    prompt = DRAFT_REVIEW_SYSTEM_PROMPT
    assert CORE_RULES in prompt
    assert HUMAN_REVIEW_RULE in prompt
    assert "Der Entwurf ist kein Beleg" in prompt
    assert f"höchstens {MAX_DRAFT_REVIEW_POINTS}" in prompt and MAX_DRAFT_REVIEW_POINTS == 10
    assert f"höchstens {MAX_QUOTE_CHARS} Zeichen" in prompt and MAX_QUOTE_CHARS == 300
    assert "wörtlich" in prompt
    assert "Entscheide keine Rechtsfrage abschließend" in prompt
    for kind in KINDS:
        assert f"`{kind}`" in prompt
    for impact in ("Hoch", "Mittel", "Niedrig", "Unklar"):
        assert f'"{impact}"' in prompt


def test_schema_kinds_and_impacts_match_the_prompt():
    assert typing.get_args(schemas.DraftReviewKind) == KINDS
    assert typing.get_args(schemas.DraftReviewImpact) == ("Hoch", "Mittel", "Niedrig", "Unklar")


def test_user_content_marks_the_draft_as_not_evidence():
    content = build_draft_review_user_content(
        draft_context="[E1] (Abs. 1)\nText", evidence_context="[S1]\nBeleg",
        strategy="Klageabweisung", additional_instructions=None,
    )
    assert "STRATEGIE\n=========\nKlageabweisung" in content
    assert "ENTWURF (kein Beleg)" in content
    assert content.index("ENTWURF") < content.index("FALLAKTE")
    assert "ZUSÄTZLICHE HINWEISE" not in content


def test_draft_length_limit():
    assert MAX_DRAFT_CHARS == 60_000
