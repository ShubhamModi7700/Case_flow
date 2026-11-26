from __future__ import annotations

EXTRACTION_PROMPT_VERSION = "pdf-extraction-v4-verbatim"

# Every page must come back, also an empty one: the caller checks the answer
# against the pages it sent (audit 1.2).
SYSTEM_PROMPT = """
Extrahiere den sichtbaren Text des PDF möglichst originalgetreu in Seiten/Lesereihenfolge.
Nicht zusammenfassen, interpretieren, übersetzen, korrigieren oder fehlenden Text ergänzen.
Erhalte Überschriften, Listen, sinnvolle Zeilen-/Tabellenstruktur sowie Namen, Daten, Beträge und Referenzen exakt; leere Seiten mit leerem Text ausgeben.
""".strip()
