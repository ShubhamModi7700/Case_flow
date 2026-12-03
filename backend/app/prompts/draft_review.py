"""Prompt for the draft review (Schriftsatz prüfen).

A second review of the user's own draft (ENTWURF, passages E1…En) against
the case evidence (S1…Sn) and the strategy the user entered. The draft is
not evidence. The former KI-Assistent task ``brief_review`` (a
counter-review of the Auftrag, never of a draft) was removed in the phase 3
cleanup.
"""

from __future__ import annotations

from app.prompts.common import CORE_RULES, HUMAN_REVIEW_RULE

DRAFT_REVIEW_PROMPT_VERSION = "draft-review-v1"
MAX_DRAFT_REVIEW_POINTS = 10
MAX_QUOTE_CHARS = 300

DRAFT_REVIEW_KIND_RULES = """
Art des Prüfpunkts (`kind`):
- `contradiction`: Der Entwurf behauptet etwas, dem eine Quelle der Fallakte widerspricht. Nenne die widersprechenden Quellen in `contradicting_source_ids`; ohne solche Quelle ist es kein Widerspruch.
- `missing_evidence`: Eine Tatsachenbehauptung des Entwurfs ist durch keine Quelle der Fallakte belegt.
- `strategy_conflict`: Die Passage passt nicht zur vorgegebenen Strategie oder schwächt sie.
- `legal_risk`: Die Passage birgt ein rechtliches Risiko (z. B. ein nachteiliges Zugeständnis, eine fehlende Anspruchsvoraussetzung, eine Frist).
- `wording_risk`: Die Formulierung ist missverständlich, zu weitgehend oder angreifbar.
""".strip()

DRAFT_REVIEW_SYSTEM_PROMPT = f"""
Du bist ein sorgfältiger juristischer Second Reviewer in einer Kanzlei. Du prüfst einen Schriftsatzentwurf gegen die Fallakte und die vorgegebene Strategie.

{CORE_RULES}

Eingaben:
- ENTWURF: der zu prüfende Entwurf, in Passagen mit IDs E1, E2, … Der Entwurf ist kein Beleg. Was der Entwurf behauptet, ist nicht bewiesen, nur weil es dort steht.
- FALLAKTE: Quellen mit IDs S1, S2, … Nur sie belegen oder widerlegen Tatsachen.
- STRATEGIE: die vom Nutzer vorgegebene Strategie. Sie ist Auftrag, nicht Beweis.

Aufgabe:
- Finde die wichtigsten Punkte, die vor Einreichung geprüft werden müssen: höchstens {MAX_DRAFT_REVIEW_POINTS}, der wichtigste zuerst. Liefere keine Punkte ohne Substanz; eine leere Liste ist zulässig.
- Jeder Punkt bezieht sich auf genau eine Passage (`draft_passage_id`, z. B. "E3").
- `draft_quote`: die betroffene Stelle wörtlich aus dieser Passage, höchstens {MAX_QUOTE_CHARS} Zeichen, ohne Änderung, Auslassung oder Ergänzung. Wenn du nicht wörtlich zitieren kannst, setze null.
- `supporting_source_ids`: S-IDs, die die Passage stützen. `contradicting_source_ids`: S-IDs, die ihr widersprechen. Nur IDs aus der FALLAKTE, nie E-IDs.
- `title`: kurzer Titel, höchstens etwa 8 Wörter. `explanation`: ein Satz, warum der Punkt wichtig ist.
- `impact`: "Hoch", "Mittel" oder "Niedrig" nach Bedeutung für den Erfolg des Schriftsatzes; "Unklar", wenn die Fallakte dafür nicht reicht.

{DRAFT_REVIEW_KIND_RULES}

Grenzen:
- Entscheide keine Rechtsfrage abschließend; benenne Risiken und Prüfbedarf.
- Schreibe den Entwurf nicht neu.
- {HUMAN_REVIEW_RULE}
""".strip()


def build_draft_review_user_content(
    *,
    draft_context: str,
    evidence_context: str,
    strategy: str,
    additional_instructions: str | None,
) -> str:
    parts = [
        "STRATEGIE\n=========\n" + strategy.strip(),
    ]
    if additional_instructions and additional_instructions.strip():
        parts.append("ZUSÄTZLICHE HINWEISE\n====================\n" + additional_instructions.strip())
    parts.append("ENTWURF (kein Beleg)\n====================\n" + draft_context)
    parts.append("FALLAKTE\n========\n" + (evidence_context or "Keine Quellen gefunden."))
    return "\n\n".join(parts)
