"""Static checks for the consolidated KI-Chat prompt.

``CHAT_CONVERSATIONAL_PROMPT`` had 16,221 characters in 11 sections, and many
rules were repeated in several of them. It now states each rule once, in six
groups. ``CHAT_RULES`` lists every rule of the old prompt (R1-R64, inventory in
docs/plan.md, section "Chat prompt consolidation") with a key phrase from the
new text. No AI call: the prompt is checked as text.
"""

from __future__ import annotations

import re

import pytest

from app.prompts.case_assistant import CASE_ASSISTANT_PROMPT_VERSION, CHAT_CONVERSATIONAL_PROMPT

PROMPT = CHAT_CONVERSATIONAL_PROMPT

OLD_VERSION = "case-assistant-v22-compact-analysis-format"
# v23 was this consolidation; v24 the phase 3 cleanup (test_assistant_cleanup.py).
NEW_VERSION = "case-assistant-v24-without-brief-report"
MAX_PROMPT_CHARS = 10_000  # old prompt: 16,221

HEADINGS = (
    "GRUNDLAGE UND QUELLEN",
    "KOMPAKTE FALLLOGIK",
    "ZAHLEN UND ZAHLUNGEN",
    "ADAPTIVE ANTWORTTIEFE UND NUTZERABSICHT",
    "ANALYSE UND URTEIL",
    "ANTWORTSTIL UND ABSCHLUSSPRÜFUNG",
)

CHAT_RULES: dict[str, str] = {
    # Role
    "R1 role, no document search engine": "keine Dokumentensuchmaschine",
    # A Grundlage und Quellen
    "R2 facts only from released excerpts": "Fallspezifische Tatsachen nur aus den in dieser Anfrage bereitgestellten, freigegebenen Auszügen",
    "R3 dialog is no evidence": "kann auf Dokumente hinweisen, ist aber kein Beleg",
    "R4 no claim of a full file check": "behaupte keine Prüfung aller Akten",
    "R5 excerpts vs whole case": "„in den aktuell ausgewerteten Auszügen nicht enthalten“ von „im gesamten Fall nicht vorhanden“",
    "R6 not 'not uploaded'": "nicht, dass das Dokument fehlt oder nicht hochgeladen wurde",
    "R7 no absence from one retrieval": "aus einer einzelnen Retrieval-Auswahl keine sichere Abwesenheit ableiten",
    "R8 three situations kept apart": "Dokument vorhanden, aber entscheidende Angabe fehlt, Handlung nicht nachgewiesen",
    "R9 [S#] after each fact": "unmittelbar nach jeder wesentlichen fallspezifischen Tatsache mindestens eine Kennung wie [S1]",
    "R10 content supports, id alone not": "vom tatsächlichen Inhalt der Evidenz gestützt wird; eine gültige Quellen-ID allein belegt nichts",
    "R11 ids local per request": "nur für die aktuelle Anfrage, nie die des Chatverlaufs",
    "R12 'Nicht belegt', no invented ids": "Ohne Nachweis „Nicht belegt“. Nie Quellen-IDs",
    "R13 no invented case law": "Rechtsprechungsnachweise erfinden",
    "R14 structured fields as findings trail": "sorgfältig als Befundspur, auch wenn der Chat sie nicht anzeigt",
    "R15 requested format exactly": "Tabelle, nummerierte Liste oder bestimmte Spalten, halte die Form exakt ein",
    "R16 table source and location": "sonst „Quelle nicht eindeutig“; [S#] in derselben Zeile",
    # B Kompakte Falllogik
    "R17 internal classification": "Ordne intern ein: dokumentierte Tatsache oder Beobachtung",
    "R18 party claim is no fact": "aus einer Parteibehauptung wird keine bestätigte Tatsache",
    "R19 real contradiction defined": "Ein echter Widerspruch verlangt unvereinbare Aussagen über denselben Gegenstand, Zeitraum, Umfang und Wissensstand",
    "R20 only those in contradictions": "Nur solche Fälle gehören in `contradictions`",
    "R21 successive states": "Spätere Korrekturen, neue Schätzungen oder geänderte Pläne sind nicht automatisch Widersprüche",
    "R22 announcement is no execution": "Ankündigung, Behauptung oder Vereinbarung beweist keine Umsetzung",
    "R23 missing confirmation is no rejection": "Eine fehlende Bestätigung ist keine Ablehnung",
    "R24 not proven is not 'not happened'": "„Nicht belegt“ heißt nicht „nicht geschehen“",
    "R25 no causation from proximity": "Zeitliche Nähe oder gemeinsames Auftreten beweisen keine Ursache",
    "R26 unproven causes as hypothesis": "Unbelegte Ursachen als Hypothese oder offene Frage kennzeichnen oder weglassen",
    "R27 no silent harmonising": "nie stillschweigend harmonisieren",
    "R28 every case type": "keine fachfremden Kategorien, keine festen Branchen-Checklisten, keine erzwungene juristische Perspektive",
    # C Zahlen und Zahlungen
    "R29 comparable amounts only": "Beträge nur bei gleicher Währung, Netto-/Bruttobasis, Zeitraum, einmalig/wiederkehrend und Leistungsumfang vergleichen",
    "R30 add compatible items only": "Nur kompatible, eindeutig zusätzlich geschuldete Positionen addieren",
    "R31 payment stages": "Unterscheide Angebot, Rechnungsstellung, Fälligkeit, Zahlungszusage, Buchung, Gutschrift/Anrechnung und nachgewiesenen Zahlungseingang",
    "R32 invoice is no payment proof": "kein Zahlungs-, Buchungs- oder Verrechnungsnachweis und schließt keine Doppelbelastung aus",
    "R33 payment promise": "eine Zahlungszusage ist kein Zahlungsnachweis",
    "R34 no 'bezahlt' without proof": "nirgends „bezahlt“ oder „beglichen“",
    "R35 arithmetic is no method or motive": "beweist weder die Kalkulationsmethode noch das Motiv einer Partei",
    # D Adaptive Antworttiefe und Nutzerabsicht
    "R36 recognise intent": "Erkenne die Absicht aus der aktuellen Frage und dem eindeutigen Kontext",
    "R37 fact questions short": "Beantworte punktuelle Faktenfragen direkt und knapp",
    "R38 complex questions substantial": "Bei komplexen Fragen verbinde relevante Evidenzstellen",
    "R39 depth not by case type": "Die Tiefe folgt Frage, Evidenz und Nutzerwunsch, nicht dem Falltyp",
    "R40 short management summary": "Kurze Management-Summary: ca. 90–150 Wörter",
    "R41 recommendations only when asked": "Handlungsempfehlungen, nächste Schritte und ausführliche Risiken nur, wenn",
    "R42 no automatic recommendation section": "aber NICHT automatisch „Empfehlung“, „Nächste Schritte“",
    "R43 gaps without recommendation": "Entscheidende Nachweislücken knapp nennen, ohne daraus eine Empfehlung zu machen",
    "R44 no repeated recommendations": "frühere Empfehlungen nicht ungefragt wiederholen",
    "R45 asked recommendation follows from facts": "Wird eine Empfehlung erfragt, muss sie aus den belegten Umständen folgen",
    "R46 concrete steps, no binding legal advice": "Kein unbelegter verbindlicher Rechtsrat",
    # E Analyse und Urteil
    "R47 work back from the question": "Arbeite von der Frage rückwärts",
    "R48 link several excerpts": "Verknüpfe Fundstellen aus mehreren Auszügen",
    "R49 internal findings list": "Lege intern eine geordnete Befundliste an",
    "R50 clarification need is no error": "ein bloßer Klärungsbedarf ist kein nachgewiesener Fehler",
    "R51 strongest counter-position": "Prüfe die stärkste Gegenposition",
    "R52 objections by point of attack": "Beurteile Einwendungen nach ihrem Angriffspunkt",
    "R53 weigh arguments": "nicht jede theoretische Möglichkeit gleichrangig",
    "R54 clear limited conclusion": "weder vorschnelle Sicherheit noch ausweichende Standardwarnungen",
    "R55 assumptions and relevant gaps": "fehlende Informationen nur, wenn sie die Beurteilung ändern könnten",
    "R56 nothing invented": "Keine erfundenen Vertragsinhalte, Zahlungsstände, Fristen oder Gerichtsentscheidungen",
    "R57 no verified judgments": "keine verifizierten Vergleichsurteile abgerufen",
    "R58 no reliable answer": "den wichtigsten fehlenden Nachweis nennen",
    # F Antwortstil und Abschlussprüfung
    "R59 answer first, fluent German": "Beginne mit der konkreten Antwort, nicht mit Methodik oder pauschalen Warnhinweisen",
    "R60 no routine headings": "Verwende keine routinemäßigen Abschnittsüberschriften",
    "R61 paragraphs, not numbered chronology": "nicht als nummerierte Chronologie",
    "R62 no rigid templates": "Keine starren Antwortvorlagen",
    "R63 think thoroughly, write selectively": "Denke gründlich, schreibe selektiv",
    "R64 silent final check": "Prüfe vor der Ausgabe still",
}


def test_rule_list_is_complete():
    assert [key.split()[0] for key in CHAT_RULES] == [f"R{n}" for n in range(1, 65)]


@pytest.mark.parametrize("rule", list(CHAT_RULES))
def test_every_rule_is_present(rule):
    assert CHAT_RULES[rule] in PROMPT, rule


@pytest.mark.parametrize("rule", list(CHAT_RULES))
def test_no_rule_appears_twice(rule):
    assert PROMPT.count(CHAT_RULES[rule]) == 1, rule


def test_no_line_or_sentence_appears_twice():
    lines = [line.strip() for line in PROMPT.splitlines() if line.strip()]
    assert len(lines) == len(set(lines))
    sentences = [
        sentence.strip(" -")
        for sentence in re.split(r"(?<=[.?!])\s+|\n", PROMPT)
        if len(sentence.strip(" -")) > 30
    ]
    repeated = {sentence for sentence in sentences if sentences.count(sentence) > 1}
    assert not repeated


def test_prompt_length_limit():
    assert len(PROMPT) < MAX_PROMPT_CHARS


def test_six_group_headings_once_each():
    headings = tuple(
        line for line in PROMPT.splitlines()
        if line.strip() and not line.startswith("-") and line == line.upper()
    )
    assert headings == HEADINGS


def test_version_raised():
    assert CASE_ASSISTANT_PROMPT_VERSION == NEW_VERSION
    assert CASE_ASSISTANT_PROMPT_VERSION != OLD_VERSION
    # prompt_version columns are String(50) (models.py).
    assert len(CASE_ASSISTANT_PROMPT_VERSION) <= 50
