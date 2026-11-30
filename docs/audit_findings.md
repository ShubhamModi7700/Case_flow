# Anhang – Technische Details und Testnachweise CaseFlow-Audit (24.11.2026)

Teil A enthält die vollständigen technischen Detailbefunde, Teil B die Testnachweise. Alle Werte in Teil B stammen unverändert aus `04_outputs/`.

> Source: `docs/Anhang_Testnachweise.pdf`. Each finding of Teil A has its own section with the matching test evidence from Teil B. Findings that are fixed in code are marked "Status: fixed in code" with the commit. The source gives its Lösungsvorschläge per group, not per finding, and names no test IDs for findings 5.1–5.12; both were assigned to single findings during conversion.

# Kennzeichen (Teil A)

Pfade beziehen sich auf `backend/app/`, sofern nicht anders angegeben. Die Zeilennummern entsprechen dem geprüften Stand (HEAD `e8697cb` einschließlich lokaler Änderungen).

- **bestätigt** – durch einen Test gegen den echten Anwendungscode nachgewiesen. Externe Dienste waren dabei gemockt.
- **Sim. OCR-Mock** – die KI-Texterkennung wurde durch einen Mock ersetzt. Geprüft ist nur die Anwendungslogik rund um die OCR, nicht die OCR-Qualität.
- **Sim. MSG-Fake** – statt echter `.msg`-Dateien wurde ein Fake-Objekt für `extract_msg.Message` verwendet. Das Verhalten mit echten Dateien ist nicht verifiziert.
- **LLM-Mock** – die KI-Antwort wurde durch einen Mock ersetzt.
- **Risiko (Code)** – aus dem Quellcode abgeleitet, nicht getestet.
- **n. v.** – nicht verifizierbar.

# Kennzeichen (Teil B)

**Status:** **bestaetigt** = Schwachstelle bestätigt · **widerlegt** = Verdacht nicht bestätigt bzw. Funktion korrekt · **info** = Mess- oder Zählwert · **nicht_verifiziert** = nicht aussagekräftig ausführbar. **Testart:** **echt** = echter Anwendungscode mit synthetischen Dateien; Embeddings und Storage sind in Indexierungstests gemockt · **Sim. OCR-Mock** = KI-Texterkennung durch Mock ersetzt, geprüft wird nur die Anwendungslogik · **Sim. MSG-Fake** = Fake-`extract_msg.Message` statt echter .msg-Datei · **LLM-Mock** = KI-Antwort durch Mock ersetzt.

# A1 Dokumente (Frage 1)

## 1.1

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.1 + 1.9: 5–7 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_pdf`
- **Zeile:** 70–79
- **Status / Test:** bestätigt; Sim. OCR-Mock (Q1-02, 0 Vision-Aufrufe)

**Schwachstelle:** Scan-Seiten in Misch-PDFs werden ignoriert. Vision-OCR startet nur, wenn das gesamte PDF weniger als 50 Zeichen Textlayer hat.

**Lösungsvorschlag:**
- **Seitenweise OCR:** Seiten ohne Textlayer einzeln erkennen, z. B. nach dem Rendern mit pypdfium2. Gelingt das nicht, das Dokument als `Partial` mit Warnung markieren.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-02 | Sim. OCR-Mock | Misch-PDF (Seite 1 Text, Seiten 2-3 nur Scan): gescannte Seiten werden per Vision-OCR erfasst | Vision-Aufruf fuer Seiten 2-3 oder Warnung; Marker P2/P3 vorhanden | Vision-Aufrufe=0, fehlende Marker=['MK_MIX_P2', 'MK_MIX_P3'], Warnungen=[] | bestaetigt |

## 1.2

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.2/1.3: 1 (P2)
- **Datei:** `services/pdf_vision.py`
- **Funktion:** `extract_scanned_pdf_with_openai`
- **Zeile:** 128–153
- **Status / Test:** Sim. OCR-Mock (Q1-03)

**Schwachstelle:** Die Seitenanzahl der Vision-Antwort wird nicht mit `page_count` abgeglichen. Fehlende Seiten fallen nicht auf.

**Lösungsvorschlag:**
- **Prüfung der Vision-Antwort:**
  - Seitenanzahl abgleichen
  - doppelte Seiten zusammenführen statt verwerfen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-03 | Sim. OCR-Mock | Scan-PDF 3 Seiten, Vision-Antwort ohne Seite 2: Abgleich Seitenzahl | Fehler/Warnung 'Seite 2 fehlt' | Vision-Aufrufe=1 (ganzes PDF in 1 Aufruf, Input 629515 Zeichen), page_count=3, Marker={'MK_SCAN_P1': True, 'MK_SCAN_P2': False, 'MK_SCAN_P3': True}, Warnungen=[] | bestaetigt |

## 1.3

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.2/1.3: 1 (P2)
- **Datei:** `services/pdf_vision.py`
- **Funktion:** `extract_scanned_pdf_with_openai`
- **Zeile:** 135–138
- **Status / Test:** Sim. OCR-Mock (Q1-04)

**Schwachstelle:** Bei doppelter Seitennummer bleibt nur der längere Text erhalten.

**Lösungsvorschlag:**
- **Prüfung der Vision-Antwort:**
  - Seitenanzahl abgleichen
  - doppelte Seiten zusammenführen statt verwerfen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-04 | Sim. OCR-Mock | Vision-Antwort mit doppelter Seitennummer | Beide Texte erhalten oder Warnung | Marker={'MK_SCAN_P1': False, 'MK_SCAN_P2': True, 'MK_SCAN_P3': True}, Warnungen=[] | bestaetigt |

## 1.4

**Status: fixed in code** (commit d316ed6)

- **Priorität:** 1.4: 3–5 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_docx`
- **Zeile:** 112–121
- **Status / Test:** bestätigt (Q1-05)

**Schwachstelle:** DOCX: Folgendes fehlt im Ergebnis, und Tabellen werden an das Textende gehängt: Kopf- und Fußzeile, verschachtelte Tabelle, Inhaltssteuerelement (`w:sdt`), nachverfolgte Einfügung (`w:ins`), Textfeld, Kommentar.

**Lösungsvorschlag:**
- **DOCX:** Den XML-Body in Dokumentreihenfolge durchlaufen, einschließlich `w:sdt`, `w:ins` und `txbxContent`. Zusätzlich Kopf- und Fußzeilen, Kommentare und Fußnoten auslesen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-05 | echt (lokal) | DOCX mit Kopf-/Fusszeile, verschachtelter Tabelle, Inhaltssteuerelement, Aenderungsverfolgung, Textfeld, Kommentar | alle Marker vorhanden, Tabelle an Originalposition | fehlend=['MK_DOCX_HEADER', 'MK_DOCX_FOOTER', 'MK_DOCX_NESTED', 'MK_DOCX_SDT', 'MK_DOCX_INS', 'MK_DOCX_TEXTBOX', 'MK_DOCX_COMMENT']; Reihenfolge korrekt=False {'MK_DOCX_BEFORE': 0, 'MK_DOCX_TABLE': 97, 'MK_DOCX_AFTER': 38}; Warnungen=[] | bestaetigt |

## 1.5

**Status: fixed in code** (commit d316ed6)

- **Priorität:** 1.5: 1,5–2,5 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_xlsx`
- **Zeile:** 128, 133
- **Status / Test:** bestätigt (Q1-06)¹

**Schwachstelle:** XLSX: `data_only=True` liefert für Formeln ohne gespeicherten Wert nichts. Kommentare werden nicht gelesen. `str(value)` verwirft Zahlen- und Datumsformate.

¹ Der fehlende Formelwert betrifft nur Dateien ohne gespeicherten Formelwert. Das synthetische Testfile wurde mit openpyxl erzeugt; Excel speichert den Wert in der Regel mit.

**Lösungsvorschlag:**
- **XLSX:**
  - Formeltext übernehmen, wenn kein gespeicherter Wert vorhanden ist
  - Kommentare auslesen
  - `number_format` anwenden

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-06 | echt (lokal) | XLSX: Blaetter, verstecktes Blatt, Formel (ohne Cache-Wert), Kommentar, Datums-/Waehrungsformat | alle Werte inkl. Formelergebnis und Kommentar; Formate erhalten | Marker={'MK_XLSX_S1': True, 'MK_XLSX_HIDDEN': True, 'MK_XLSX_FORMEL': False, 'MK_XLSX_COMMENT': False}; Datum als ['2026-03-15 00:00:00']; Betrag als ['1234.5']; Blaetter in Metadaten=['Daten', 'Intern'] | bestaetigt |

## 1.6

**Status: fixed in code** (commit d4a7cea)

- **Priorität:** 1.6: 1 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `_decode_text_attachment`
- **Zeile:** 145–151
- **Status / Test:** bestätigt (Q1-07)

**Schwachstelle:** UTF-16-Text wird über cp1252 fehldekodiert. Es entstehen NUL-Zeichen, eine Warnung gibt es nicht.

**Lösungsvorschlag:**
- **Textdekodierung:**
  - Kodierung über BOM bzw. charset-normalizer erkennen
  - NUL-Zeichen entfernen
  - bei Ersatzzeichen eine Warnung ausgeben

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-07 | echt (lokal) | UTF-16-Textanhang (vermerk.txt) | Text korrekt dekodiert (MK_E15_UTF16 lesbar) | Marker gefunden=False; gespeicherter Text beginnt mit `'ÿþM\x00K\x00_\x00E\x001\x005\x00_\x00U\x00T\x00F\x001\x006\x00 \x00P\x00r\x00ü\x00f\x00v\x00e\x00r\x00m\x00e\x00r\x00k\x00 \x00Z\x00e\x00u\x00g\x00'`; Warnungen=[] | bestaetigt |

## 1.7

**Status: fixed in code** (commit d316ed6)

- **Priorität:** 1.7: 0,5 (P2)
- **Datei:** `services/chunking.py`
- **Funktion:** `_encoding`
- **Zeile:** 12–16
- **Status / Test:** bestätigt (Q1-08)

**Schwachstelle:** Scheitert das Laden von tiktoken, wechselt das System ohne Log-Eintrag auf ein Zeichen-Chunking mit geschätzten Token.

**Lösungsvorschlag:**
- **tiktoken:** Das Encoding im Image vorhalten und einen Fallback protokollieren.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-08 | echt (lokal) | tiktoken nicht ladbar (z. B. Offline-Container): Fallback protokolliert? | Warnung im Log | Chunks normal=9 (Token je Chunk 700), Fallback=10 (geschaetzt 750); Log-Eintraege=0 | bestaetigt |

## 1.8

**Status: 1.8a fixed in code** (commit 04249d9); 1.8b open

- **Priorität:** 1.8a: 1 (P2) · 1.8b: 2–3 (P3)
- **Datei:** `routes/ai.py`; `services/retrieval.py`
- **Funktion:** `analyze_document`; `retrieve_chunks`
- **Zeile:** 398–429; 53, 130
- **Status / Test:** Risiko (Code)

**Schwachstelle:** Abdeckung der KI-Dokumentanalyse, siehe Präzisierung unten.

**Präzisierung zu Befund 1.8** (Quellcode `routes/ai.py`, `services/retrieval.py`):
- **Feste Chunks:** Die Analyse erhält immer die ersten 12 Chunks des Dokuments (Z. 398, 414–424), also höchstens 12 × 700 Token.
- **Zusätzliche Chunks per Vektorsuche:** Bis zu 12 Treffer werden abgefragt (Z. 406–412). Nach Entfernen von Duplikaten wird der Kontext auf 20 Chunks begrenzt (Z. 426–429). Damit kommen höchstens 8 weitere Chunks hinzu. Alle Chunks gehen in den Prompt (`_build_context`, Z. 258–263).
- **Grundlage der Suchanfrage:** Sie wird nur aus dem Text der ersten 12 Chunks gebildet, gekürzt auf 24.000 Zeichen (Z. 398–399). Der Ähnlichkeitsschwellwert beträgt 0,55 (Standardwert, `retrieval.py` Z. 53).
- **Suchraum ohne Fall:** Die Suche läuft nur innerhalb desselben Dokuments (Z. 410).
- **Suchraum mit Fall:** Die Suche läuft über alle Dokumente des Falls. Die Ergebnisse werden zuerst nach dem Rang innerhalb jedes Dokuments sortiert (`retrieval.py` Z. 130). Weitere Treffer stammen deshalb bevorzugt aus anderen Dokumenten.
- **Folge:** Spätere Abschnitte desselben Dokuments fließen nur ein, wenn sie den ersten 12 Chunks semantisch ähneln. Eine vollständige Abdeckung ist nicht sichergestellt.
- **Aktueller Stand:** Der Retrieval-Aufruf schlägt derzeit fehl (Befund 3.1), daher läuft die Analyse gar nicht.
- **Status:** Risiko (Code). Die Auswirkung auf die Analysequalität wurde nicht getestet.

**A6.3 Einstufung von Befund 1.8 (vollständige Dokumentanalyse):**

| Teil | Maßnahme | Priorität | Aufwand (h) | Begründung |
| --- | --- | --- | --- | --- |
| 1.8a | Im Analyseergebnis ausweisen, welche Chunks bzw. welcher Anteil des Dokuments ausgewertet wurde | **P2** | 1 | Betrifft unmittelbar Frage 1 (Vollständigkeit). Ohne Hinweis entsteht der Eindruck einer vollständigen Analyse. |
| 1.8b | Alle Chunks per Map-Reduce auswerten | **P3** | 2–3 | Ungetestetes Risiko. Der Endpunkt ist derzeit ohnehin nicht funktionsfähig (3.1). Map-Reduce verändert LLM-Kosten, Laufzeit und Ergebnisqualität und braucht eine fachliche Bewertung. |

**Keine Einstufung als P1:** Extraktion und Indexierung erfassen alle Chunks vollständig (Q3-01). Die Einschränkung betrifft nur die Auswahl des Kontexts für die KI-Analyse.

**Lösungsvorschlag:**
- **Abdeckung der Analyse:**
  - 1.8a: Im Analyseergebnis ausweisen, welche Chunks bzw. welcher Anteil des Dokuments berücksichtigt wurden.
  - 1.8b (optional): Vollständige Auswertung aller Chunks per Map-Reduce.

**Testnachweis (Teil B):** –

## 1.9

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.1 + 1.9: 5–7 (P1)
- **Datei:** `services/pdf_vision.py`; `routes/documents.py`
- **Funktion:** `extract_scanned_pdf_with_openai`; –
- **Zeile:** 40–43; 63
- **Status / Test:** Risiko (Code)

**Schwachstelle:** Das Vision-Limit liegt bei 49 MB, das Upload-Limit bei 100 MB. Ein Scan-PDF mit 49–100 MB scheitert.

**Lösungsvorschlag:**
- **Größenlimits:** Upload- und Vision-Limit angleichen.

**Testnachweis (Teil B):** –

## (1.10)

- **Priorität:** –
- **Datei:** `services/chunking.py`
- **Funktion:** `split_text`
- **Zeile:** 25
- **Status / Test:** bestätigt (Q1-09)

**Schwachstelle:** Das Chunking entfernt Leerzeilen und Einrückung. Auswirkung gering.

**Lösungsvorschlag:** –

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-09 | echt (lokal) | Chunking entfernt Leerzeilen/Einrueckung | Absatzstruktur bleibt erhalten | Ergebnis='Absatz 1 Zeile\nAbsatz 2\neingerueckt \| Spalte' | bestaetigt |

# A2 E-Mails (Frage 2)

## 2.1

**Status: fixed in code** (commit 52651c5)

- **Priorität:** 2.1: 1–1,5 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 214–215
- **Status / Test:** bestätigt, keine Warnung (Q2-01)

**Schwachstelle:** Der HTML-Teil wird nur genutzt, wenn kein Plain-Text-Teil existiert. Inhalte, die nur im HTML stehen, gehen verloren.

**Lösungsvorschlag:**
- **Body:** Plain- und HTML-Teil vergleichen bzw. beide dedupliziert übernehmen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-01 | echt (lokal) | multipart/alternative: Zusatzinhalt nur im HTML-Teil | Marker vollstaendig: ['MK_E1_PLAIN', 'MK_E1_HTML_ONLY'] | STILLER VERLUST - fehlend=['MK_E1_HTML_ONLY']; erkannt=0, uebernommen=[]; Warnungen=[] | bestaetigt |

## 2.2

**Status: fixed in code** (commit eb3cb6a)

- **Priorität:** 2.2: 2–3 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 196–198, 234–239
- **Status / Test:** bestätigt, keine Warnung (Q2-02, Q2-03, Q2-14)

**Schwachstelle:** `message/rfc822` wird nicht als Anhang behandelt (`is_multipart`), sondern über `walk()` mit der äußeren Mail verschmolzen. Kopfdaten der Originalnachricht fehlen, Provenienz und Tiefe sind falsch.

**Lösungsvorschlag:**
- **Weitergeleitete Nachrichten:** `message/rfc822` als eigene E-Mail rekursiv verarbeiten, mit Kopfdaten.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-02 | echt (lokal) | Weitergeleitete Nachricht (message/rfc822) inkl. Kopfdaten und Anhang | Marker vollstaendig: ['MK_E2_OUTER', 'MK_E2_INNER_SUBJECT', 'MK_E2_INNER_FROM', 'MK_E2_INNER_BODY', 'MK_E2_INNER_PDF'] | STILLER VERLUST - fehlend=['MK_E2_INNER_SUBJECT', 'MK_E2_INNER_FROM']; erkannt=1, uebernommen=['inner_anlage.pdf']; Warnungen=[] | bestaetigt |
| Q2-03 | echt (lokal) | Als Anlage weitergeleitete Nachricht (message/rfc822 mit Dateiname) | Marker vollstaendig: ['MK_E2B_OUTER', 'MK_E2_INNER_SUBJECT', 'MK_E2_INNER_FROM', 'MK_E2_INNER_BODY', 'MK_E2_INNER_PDF'] | STILLER VERLUST - fehlend=['MK_E2_INNER_SUBJECT', 'MK_E2_INNER_FROM']; erkannt=1, uebernommen=['inner_anlage.pdf']; Warnungen=[] | bestaetigt |
| Q2-14 | echt (lokal) | Provenienz: Anhang der weitergeleiteten Nachricht | parent=weitergeleitete Nachricht, Tiefe 2, Absender der Originalnachricht | parent=q2_e02_forward_rfc822.eml, Tiefe=1, sender=absender@example.test, subject=E2 WG: Originalnachricht | bestaetigt |

## 2.3

**Status: fixed in code** (commit 80f9b06)

- **Priorität:** 2.3/2.4: 2–2,5 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 197, 234–239
- **Status / Test:** bestätigt, keine Warnung (Q2-07, Q2-08)

**Schwachstelle:** Ein Teil ohne Dateinamen und ohne `Content-Disposition: attachment` wird weder als Body noch als Anhang erkannt, z. B. ein Inline-PDF oder `text/calendar`.

**Lösungsvorschlag:**
- **Anhänge erkennen:**
  - Alle Nicht-Body-Blätter als Anhang behandeln.
  - Fehlende Endung über `mimetypes` oder Magic Bytes ermitteln.
- **Neue Formate:**
  - ZIP mit Größen- und Tiefenlimit
  - TNEF, z. B. mit tnefparse
  - `text/calendar` als Text

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-07 | echt (lokal) | Inline-PDF ohne Dateinamen | Marker vollstaendig: ['MK_E6_BODY', 'MK_E6_INLINE'] | STILLER VERLUST - fehlend=['MK_E6_INLINE']; erkannt=0, uebernommen=[]; Warnungen=[] | bestaetigt |
| Q2-08 | echt (lokal) | Kalendereinladung text/calendar | Marker vollstaendig: ['MK_E7_BODY', 'MK_E7_ICS'] | STILLER VERLUST - fehlend=['MK_E7_ICS']; erkannt=0, uebernommen=[]; Warnungen=[] | bestaetigt |

## 2.4

**Status: fixed in code** (commit 80f9b06)

- **Priorität:** 2.3/2.4: 2–2,5 (P1)
- **Datei:** `services/document_extraction.py`; `services/document_indexing.py`
- **Funktion:** `extract_eml`; `_prepare_extracted_document`
- **Zeile:** 241; 137–146
- **Status / Test:** bestätigt, mit Warnung (Q2-04, Q2-05)

**Schwachstelle:** Das Format wird nur über die Dateiendung bestimmt, `content_type` bleibt ungenutzt. Betroffen sind Anhänge ohne Namen oder ohne Endung.

**Lösungsvorschlag:**
- **Anhänge erkennen:**
  - Alle Nicht-Body-Blätter als Anhang behandeln.
  - Fehlende Endung über `mimetypes` oder Magic Bytes ermitteln.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-04 | echt (lokal) | PDF-Anhang ohne Dateinamen (Content-Type application/pdf) | Marker vollstaendig: ['MK_E3_BODY', 'MK_E3_NONAME'] | VERLUST MIT WARNUNG - fehlend=['MK_E3_NONAME']; erkannt=1, uebernommen=['attachment-1']; Warnungen=['Anhang attachment-1: Format unbekannt wird nicht indexiert.'] | bestaetigt |
| Q2-05 | echt (lokal) | PDF-Anhang mit Namen ohne Dateiendung | Marker vollstaendig: ['MK_E4_BODY', 'MK_E4_NOEXT'] | VERLUST MIT WARNUNG - fehlend=['MK_E4_NOEXT']; erkannt=1, uebernommen=['Rechnung_2026_11']; Warnungen=['Anhang Rechnung_2026_11: Format unbekannt wird nicht indexiert.'] | bestaetigt |

## 2.5

- **Priorität:** 2.5: 3–4,5 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `_prepare_extracted_document`
- **Zeile:** 22–25, 142–146
- **Status / Test:** bestätigt, mit Warnung (Q2-09, Q2-10)²

**Schwachstelle:** Nicht unterstützt: ZIP, `winmail.dat` (TNEF), `.doc`, `.xls`, `.tif`, `.p7m`

² `winmail.dat` wurde synthetisch erzeugt (kein echter TNEF-Encoder verfügbar).

**Lösungsvorschlag:**
- **Neue Formate:**
  - ZIP mit Größen- und Tiefenlimit
  - TNEF, z. B. mit tnefparse
  - `text/calendar` als Text

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-09 | echt (lokal) | ZIP-Archiv mit PDF | Marker vollstaendig: ['MK_E8_BODY', 'MK_E8_ZIP'] | VERLUST MIT WARNUNG - fehlend=['MK_E8_ZIP']; erkannt=1, uebernommen=['Unterlagen.zip']; Warnungen=['Anhang Unterlagen.zip: Format .zip wird nicht indexiert.'] | bestaetigt |
| Q2-10 | echt (lokal) | winmail.dat (TNEF, synthetisch) | Marker vollstaendig: ['MK_E9_BODY', 'MK_E9_TNEF'] | VERLUST MIT WARNUNG - fehlend=['MK_E9_TNEF']; erkannt=1, uebernommen=['winmail.dat']; Warnungen=['Anhang winmail.dat: Format .dat wird nicht indexiert.'] | bestaetigt |

## 2.6

**Status: fixed in code** (commit 52651c5)

- **Priorität:** 2.6: 0,5 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 212–213
- **Status / Test:** bestätigt, keine Warnung (Q2-11)

**Schwachstelle:** Ein Textteil mit unbekanntem Zeichensatz wird stillschweigend übersprungen (`except … continue`).

**Lösungsvorschlag:**
- **Dekodierfehler:** `errors="replace"` verwenden und eine Warnung ausgeben.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-11 | echt (lokal) | Textteil mit unbekanntem Zeichensatz | Marker vollstaendig: ['MK_E11_OK', 'MK_E11_BADCHARSET'] | STILLER VERLUST - fehlend=['MK_E11_BADCHARSET']; erkannt=0, uebernommen=[]; Warnungen=[] | bestaetigt |

## 2.7

**Status: fixed in code** (commit c65571c)

- **Priorität:** 2.7/2.8: 1 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `should_ocr_image_attachment`
- **Zeile:** 50–52
- **Status / Test:** Sim. OCR-Mock (Q2-15)

**Schwachstelle:** Bilder mit Namen nach dem Muster `image<Ziffern>` werden pauschal als „dekorativ“ von der OCR ausgenommen.

**Lösungsvorschlag:**
- **Bildfilter:** Nach Größe, Abmessungen bzw. Content-ID filtern. Das Budget erst nach dem Filter belasten.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-15 | Sim. OCR-Mock | image001.png mit echtem Inhalt (127 KB) + gleiches Bild als Schadensfoto.png | beide Bilder per OCR verarbeitet | OCR-Aufrufe=1, verarbeitet=['Schadensfoto.png'], Warnungen=['Anhang image001.png: als dekoratives oder zu kleines Bild von OCR ausgenommen.'] | bestaetigt |

## 2.8

**Status: fixed in code** (commit c65571c)

- **Priorität:** 2.7/2.8: 1 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `_prepare_extracted_document`
- **Zeile:** 154–167
- **Status / Test:** bestätigt (Q2-16)

**Schwachstelle:** Das Anhangsbudget (200) wird belastet, bevor der Dekorationsfilter greift.

**Lösungsvorschlag:**
- **Bildfilter:** Nach Größe, Abmessungen bzw. Content-ID filtern. Das Budget erst nach dem Filter belasten.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-16 | echt (lokal) | 10 Logo-Bilder + 195 TXT-Anhaenge (Limit 200) | 195 TXT indexiert, Logos nicht auf Limit angerechnet | TXT indexiert=190/195, verworfen=['MK_E12_TXT191', 'MK_E12_TXT192', 'MK_E12_TXT193', 'MK_E12_TXT194', 'MK_E12_TXT195']; Limit-Warnungen=5 | bestaetigt |

## 2.9

- **Priorität:** 2.9/2.10: 3,5–5 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_msg_document`
- **Zeile:** 308
- **Status / Test:** Sim. MSG-Fake (Q2-17)

**Schwachstelle:** MSG: Es wird nur `message.body` gelesen. Laut Quellcode von `extract_msg` 0.56 liefert `body` den Plain-Text- oder RTF-Inhalt, aber kein HTML.

**Lösungsvorschlag:**
- **MSG:**
  - `htmlBody` bzw. RTF als Fallback
  - eingebettete MSG rekursiv verarbeiten
  - mit echten `.msg`-Beispieldateien testen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-17 | Sim. MSG-Fake | MSG nur mit HTML-Body (extract_msg liefert body=None) [Unit-Simulation, nicht mit echter .msg verifiziert] | MK_M1_HTML vorhanden | Marker vorhanden=False; Warnungen=[]; Fehler=[] | bestaetigt |

## 2.10

- **Priorität:** 2.9/2.10: 3,5–5 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `_msg_attachment_bytes`; `extract_msg_document`
- **Zeile:** 279–291; 325–328
- **Status / Test:** Sim. MSG-Fake (Q2-18)

**Schwachstelle:** MSG: Bei einer eingebetteten MSG liefert `data` ein `MSGFile`-Objekt statt Bytes. Der Anhang wird mit Warnung übersprungen.

**Lösungsvorschlag:**
- **MSG:**
  - `htmlBody` bzw. RTF als Fallback
  - eingebettete MSG rekursiv verarbeiten
  - mit echten `.msg`-Beispieldateien testen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q2-18 | Sim. MSG-Fake | MSG mit eingebetteter MSG-Nachricht (data liefert MSGFile-Objekt) [Unit-Simulation, nicht mit echter .msg verifiziert] | MK_M2_EMBEDDED vorhanden | Marker vorhanden=False; Warnungen=['Anhang Weiterleitung.msg: MSG-Nutzdaten konnten nicht gelesen werden (ggf. eingebettete E-Mail).']; Fehler=['Anhang Weiterleitung.msg: MSG-Nutzdaten konnten nicht gelesen werden (ggf. eingebettete E-Mail).'] | bestaetigt |

# A3 Speicherung (Frage 3)

## 3.1

**Status: fixed in code** (commit 9cfb73f)

- **Priorität:** 3.1–3.4: 3–5 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `analyze_document`
- **Zeile:** 406
- **Status / Test:** bestätigt, LLM-Mock (Q3-05)

**Schwachstelle:** Beim Aufruf von `retrieve_chunks()` fehlt das Pflichtargument `user`. Der Endpunkt endet mit `TypeError` und HTTP 500.

**Lösungsvorschlag:**
- **Endpunkte:**
  - Argument `user` übergeben.
  - Die fehlenden Felder entweder entfernen oder konsistent in Schema, Modell und Migration anlegen.
  - Regressionstests für `/analyze`, `/approve` und `/management-summary` ergänzen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-05 | LLM-Mock + lokale DB | POST /documents/{id}/analyze (Dokumentanalyse speichern), LLM gemockt | HTTP 200, KI-Vorschlag gespeichert | HTTP 500, Vorschlaege vorher/nachher=0/0, LLM-Aufrufe=0, Ursache=TypeError: retrieve_chunks() missing 1 required keyword-only argument: 'user' @ `['\app\routes\ai.py:406 analyze_document']` | bestaetigt |

## 3.2

**Status: fixed in code** (commit 1d3a8d3)

- **Priorität:** 3.1–3.4: 3–5 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `analyze_document`
- **Zeile:** 509–513
- **Status / Test:** bestätigt, LLM-Mock (Q3-05b)³

**Schwachstelle:** `new_facts`, `proposed_tasks` und `created_task_ids` fehlen in Schema und Modell. Es kommt zu einem `AttributeError` nach dem LLM-Aufruf.

³ Für Q3-05b wurde das fehlende Argument `user` nur im Testprozess per Wrapper ergänzt. Ziel war, den Folgefehler sichtbar zu machen; der Anwendungscode wurde dafür nicht geändert.

**Lösungsvorschlag:**
- **Endpunkte:**
  - Argument `user` übergeben.
  - Die fehlenden Felder entweder entfernen oder konsistent in Schema, Modell und Migration anlegen.
  - Regressionstests für `/analyze`, `/approve` und `/management-summary` ergänzen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-05b | LLM-Mock + lokale DB | Wie Q3-05, fehlendes 'user'-Argument im Testprozess ergaenzt (Folgefehler sichtbar machen) | KI-Vorschlag gespeichert | LLM-Aufrufe=1, Ergebnis=AttributeError: 'DocumentAIAnalysis' object has no attribute 'new_facts' @ ['509 analyze_document'] | bestaetigt |

## 3.3

**Status: fixed in code** (commit 1d3a8d3)

- **Priorität:** 3.1–3.4: 3–5 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `approve_suggestion`
- **Zeile:** 596–597
- **Status / Test:** bestätigt (Q3-06)

**Schwachstelle:** `proposed_tasks` und `selected_task_indexes` fehlen. Die Übernahme eines Vorschlags endet immer mit HTTP 500.

**Lösungsvorschlag:**
- **Endpunkte:**
  - Argument `user` übergeben.
  - Die fehlenden Felder entweder entfernen oder konsistent in Schema, Modell und Migration anlegen.
  - Regressionstests für `/analyze`, `/approve` und `/management-summary` ergänzen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-06 | LLM-Mock + lokale DB | POST /ai-suggestions/{id}/approve (KI-Vorschlag uebernehmen) | HTTP 200, Status Approved | HTTP 500, Status in DB=Pending, Ursache=AttributeError: 'AIDocumentSuggestion' object has no attribute 'proposed_tasks' @ ['596 approve_suggestion'] | bestaetigt |

## 3.4

**Status: fixed in code** (commit 1d3a8d3)

- **Priorität:** 3.1–3.4: 3–5 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `_build_management_context`; `_build_context`
- **Zeile:** 331; 242
- **Status / Test:** bestätigt, LLM-Mock (Q3-09)

**Schwachstelle:** Es wird auf `item.new_facts` zugegriffen. Existiert ein bestätigter Vorschlag, endet die Management-Zusammenfassung mit HTTP 500.

**Lösungsvorschlag:**
- **Endpunkte:**
  - Argument `user` übergeben.
  - Die fehlenden Felder entweder entfernen oder konsistent in Schema, Modell und Migration anlegen.
  - Regressionstests für `/analyze`, `/approve` und `/management-summary` ergänzen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-09 | LLM-Mock + lokale DB | Management-Zusammenfassung, wenn bereits ein bestaetigter KI-Vorschlag existiert | HTTP 200, Zusammenfassung gespeichert | `HTTP 500, LLM-Aufrufe=0, Antwort='{"detail":"Management-Zusammenfassung konnte nicht erstellt werden. Debug: AttributeError: \'AIDocumentSuggestion\' object has no attribute \'new_facts\'"}'` | bestaetigt |

## 3.5

**Status: fixed in code** (commit e8b4bb2)

- **Priorität:** 3.5 + 3.11: 5–7 (P1)
- **Datei:** `services/document_indexing.py`; `backend/sql/ai_rag_improvements.sql`
- **Funktion:** `index_document`
- **Zeile:** 246, 257; SQL 31–42
- **Status / Test:** bestätigt lokal (Q3-03); Produktivschema n. v.

**Schwachstelle:** Der Status `Partial` verletzt `documents_processing_status_check`. Das Dokument wird `Failed`, 0 Chunks werden gespeichert.

**Lösungsvorschlag:**
- **Migration und Schema:**
  - `Partial` im Constraint ergänzen.
  - Das Produktivschema prüfen.
  - Nur noch einen Migrationsweg verwenden, z. B. Alembic.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-03 | echt, lokale DB | E-Mail mit S/MIME-Signatur (smime.p7s -> Warnung -> Status 'Partial') bei Schema inkl. sql/ai_rag_improvements.sql | Status Partial, Text + PDF-Anhang gespeichert, Warnung sichtbar | Status=Failed, gespeicherte Chunks=0, processing_error='(psycopg2.errors.CheckViolation) new row for relation "documents" violates check constraint "documents_processing_status_check"\nDETAIL: Failing row contains (3' | bestaetigt |

## 3.6

**Status: fixed in code** (commit d4a7cea)

- **Priorität:** 3.6: in 1.6 enthalten
- **Datei:** `services/document_indexing.py`
- **Funktion:** `index_document`
- **Zeile:** 228–257
- **Status / Test:** bestätigt (Q3-04)

**Schwachstelle:** NUL-Zeichen aus 1.6 lassen das gesamte Dokument scheitern.

**Lösungsvorschlag:**
- **Folgefehler ohne eigenen Aufwand:** 3.6 wird mit 1.6 behoben.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-04 | echt, lokale DB | UTF-16-Textanhang (falsch dekodiert -> NUL-Zeichen) speichern | Anhang korrekt dekodiert gespeichert oder Warnung, uebrige Mail gespeichert | Status=Failed, Chunks=0, processing_error='A string literal cannot contain NUL (0x00) characters.' | bestaetigt |

## 3.7

- **Priorität:** 3.7: 1,5–2 (P2)
- **Datei:** `services/management_summary.py`; `routes/ai.py`
- **Funktion:** `_clean_result`; `_create_management_summary_record`
- **Zeile:** 135–139; 948–971
- **Status / Test:** bestätigt, LLM-Mock (Q3-07)

**Schwachstelle:** Dokumentfakten werden auf 6 gekürzt. Durch das Filtern verschiebt sich `fact_index`, Quellen landen beim falschen Fakt.

**Lösungsvorschlag:**
- **Dokumentfakten:**
  - nicht stillschweigend kürzen
  - Zitate nach dem Filtern neu indizieren

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-07 | LLM-Mock + lokale DB | Management-Zusammenfassung: 8 Fakten (einer leer), Zitate fuer Fakt 2 und 7 | 7 nicht-leere Fakten gespeichert; Quelle von MK_FACT_2 bleibt bei MK_FACT_2; MK_FACT_7 mit Quelle | HTTP 200; gespeicherte Fakten=6 (MK_FACT_7 vorhanden=False); Quellen-Zuordnung fact_index->Fakt={2: 'MK_FACT_3 Za'} | bestaetigt |

## 3.8

**Status: fixed in code** (commit 1090700)

- **Priorität:** 3.8: 1–1,5 (P1)
- **Datei:** `models.py`; `routes/ai.py`
- **Funktion:** `CaseAISummary`; `_create_management_summary_record`
- **Zeile:** 527; 1025, 1044
- **Status / Test:** bestätigt, LLM-Mock (Q3-08)

**Schwachstelle:** `responsible_role` (`String(200)`) wird ohne Kürzung gespeichert. Ist der Wert länger, wird die gesamte Zusammenfassung verworfen.

**Lösungsvorschlag:**
- **Spaltenlängen:** `max_length` in den Pydantic-Schemas an die Spaltenlängen koppeln.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-08 | LLM-Mock + lokale DB | Management-Zusammenfassung mit responsible_role > 200 Zeichen (Spalte String(200)) | Wert gekuerzt/validiert und gespeichert | `HTTP 500, Datensaetze vorher/nachher=1/1, Antwort='{"detail":"Management-Zusammenfassung konnte nicht erstellt werden. Debug: DataError: (psycopg2.errors.StringDataRightTruncation) value too long for type character varying(200)\n\n[SQL: INSERT INTO case_ai_summaries (cas'` | bestaetigt |

## 3.9

**Status: fixed in code (option A: stale references marked, not kept)** (not yet committed)

- **Priorität:** 3.9: 3–4 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `index_document`
- **Zeile:** 224–226
- **Status / Test:** bestätigt (Q3-10)

**Schwachstelle:** Bei der Re-Indexierung werden Chunks gelöscht und neu angelegt. Bestehende `relevant_chunk_ids` werden dadurch ungültig.

**Lösungsvorschlag:**
- **Chunks:** versionieren oder alte Referenzen invalidieren.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-10 | echt, lokale DB | Re-Indexierung eines Dokuments mit bestehendem KI-Vorschlag (relevant_chunk_ids) | Quellverweise bleiben gueltig | alte Chunk-IDs=3, danach ungueltig=3 | bestaetigt |

## 3.10

- **Priorität:** 3.10: 1,5–2 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `index_document`
- **Zeile:** 250
- **Status / Test:** bestätigt (Q3-12: 56/300)

**Schwachstelle:** Die Warnliste wird auf 4.000 Zeichen gekürzt.

**Lösungsvorschlag:**
- **Warnungen:** als JSONB-Liste speichern.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-12 | echt, lokale DB | 300 nicht unterstuetzte Anhaenge -> Warnliste in documents.processing_error | alle 300 Warnungen nachvollziehbar gespeichert | Status=Partial, Laenge=4000 Zeichen, Anhaenge in Warnliste=56/300 | bestaetigt |

## 3.11

**Status: fixed in code** (commit e8b4bb2)

- **Priorität:** 3.5 + 3.11: 5–7 (P1)
- **Datei:** `models.py`; `backend/sql/ai_rag.sql`
- **Funktion:** `DocumentChunk`
- **Zeile:** 347–365; 27
- **Status / Test:** bestätigt (Q3-13)

**Schwachstelle:** Das ORM-Modell hat kein `unique(document_id, chunk_index)`, `sql/ai_rag.sql` dagegen schon. Die Schemas laufen auseinander.

**Lösungsvorschlag:**
- **Migration und Schema:**
  - `Partial` im Constraint ergänzen.
  - Das Produktivschema prüfen.
  - Nur noch einen Migrationsweg verwenden, z. B. Alembic.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-13 | echt, lokale DB | Unique(document_id, chunk_index) im ORM-Modell vs. sql/ai_rag.sql | identische Constraints | ORM-Unique-Constraints=0; ai_rag.sql definiert unique(document_id, chunk_index) | bestaetigt |

# A4 Stille Fehler (Frage 4)

## 4.1

**Status: fixed in code** (commit a210533)

- **Priorität:** 4.1: 1,5–2 (P1)
- **Datei:** `backend/scripts/document_worker.py`
- **Funktion:** `run_once`
- **Zeile:** 97–98
- **Status / Test:** bestätigt (Q4-01)

**Schwachstelle:** Der Retry eines `Partial`-Dokuments bewirkt nichts. Der Worker überspringt es (Z. 97), der Job wird `Ready`.

**Lösungsvorschlag:**
- **Retry:** `force_reindex` einführen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q4-01 | echt, lokale DB | 'Verarbeitung wiederholen' fuer Dokument im Status Partial (Worker run_once) | Dokument wird erneut heruntergeladen und extrahiert | Status vorher=Partial; Downloads beim Retry=0; Job-Status danach=Ready | bestaetigt |

## 4.2

**Status: fixed in code** (commit a210533)

- **Priorität:** 4.2: 2–3 (P1)
- **Datei:** `services/document_jobs.py`; `routes/documents.py`
- **Funktion:** `claim`; `process_document`
- **Zeile:** 56–75; 759–760
- **Status / Test:** bestätigt (Q4-02)

**Schwachstelle:** Läuft die letzte Lease ab, wird nur der Job `Failed`. Das Dokument bleibt auf „Extracting“, `/process` antwortet mit 409.

**Lösungsvorschlag:**
- **Lease-Ablauf:**
  - das Dokument auf `Failed` setzen
  - eine Erkennung für hängende Dokumente einbauen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q4-02 | echt, lokale DB | Worker-Abbruch im letzten Versuch (Lease abgelaufen) -> Dokumentstatus | Dokument wird auf Failed gesetzt und ist erneut verarbeitbar | Job=Failed ('Processing lease expired after the final allowed attempt'); Dokument=Extracting/Processing; manuelles /process -> HTTP 409 {"detail":"Das Dokument wird bereits verarbeitet."} | bestaetigt |

## 4.3

**Status: fixed in code** (commit d4d7db5)

- **Priorität:** 4.3: 1–2 (P2)
- **Datei:** `services/document_jobs.py`
- **Funktion:** `finish`
- **Zeile:** 134–142
- **Status / Test:** bestätigt; Sim. OCR-Mock (Q4-03)

**Schwachstelle:** Auch deterministische Fehler werden dreimal wiederholt, einschließlich Download und OCR.

**Lösungsvorschlag:**
- **Fehlerklassifikation:** Zwischen vorübergehenden und dauerhaften Fehlern unterscheiden, dauerhafte nicht wiederholen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q4-03 | Sim. OCR-Mock | Deterministischer Fehler (Scan ohne lesbaren Text) im Worker | keine wiederholten kostenpflichtigen Vision-Aufrufe bei nicht behebbarem Fehler | Worker-Laeufe=3, Downloads=3, Vision-Aufrufe=3, Job=Failed/3, Fehler='Kein lesbarer Text erkannt.' | bestaetigt |

## 4.4

**Status: fixed in code** (commit 565d40c)

- **Priorität:** 4.4: 1,5–2 (P1)
- **Datei:** `routes/documents.py`; `services/document_indexing.py`
- **Funktion:** `process_document`; `index_document`
- **Zeile:** 761–762; 224–244
- **Status / Test:** bestätigt (Q4-04, Q4-05)

**Schwachstelle:** `/process` indexiert ohne Queue und ohne Sperre. Folge: doppelte Chunks oder Status `Failed`, obwohl Daten vorhanden sind.

**Lösungsvorschlag:**
- **`/process`:**
  - nur über die Queue ausführen oder per `SELECT … FOR UPDATE` sperren
  - der Unique-Constraint ist bereits Teil von 3.11

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q4-04 | echt, lokale DB | Parallele Indexierung desselben Dokuments (Worker + manuelles /process), Schema ohne Unique-Constraint | genau 30 Chunks, konsistenter Status | Chunks in DB=60 (chunk_count=30), Status=Ready, Fehler=[] | bestaetigt |
| Q4-05 | echt, lokale DB | Parallele Indexierung desselben Dokuments, Schema laut sql/ai_rag.sql (Unique-Constraint) | 30 Chunks und Status Ready | Chunks in DB=30, Status=Failed, processing_error='(psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint "document', Fehler=['IntegrityError: (psycopg2.errors.UniqueViolation) duplicate key value violates unique constraint "document_chunks_do'] | bestaetigt |

## 4.5

**Status: fixed in code** (commit d4d7db5)

- **Priorität:** 4.5: 1 (P2)
- **Datei:** `services/ai_provider.py`; `services/pdf_vision.py`
- **Funktion:** `structured_parse`; `extract_scanned_pdf_with_openai`
- **Zeile:** 70–75; 120–153
- **Status / Test:** Sim. OCR-Mock (Q4-06)

**Schwachstelle:** `status` und `incomplete_details` der LLM-Antwort werden nicht geprüft.

**Lösungsvorschlag:**
- **LLM-Antwort:** In `structured_parse` zentral auf `incomplete` prüfen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q4-06 | Sim. OCR-Mock | LLM-Antwort mit status='incomplete' (max_output_tokens) bei Vision-OCR | Antwort abgelehnt oder Warnung | akzeptiert; Marker={'MK_SCAN_P1': True, 'MK_SCAN_P2': False, 'MK_SCAN_P3': False}; Warnungen=[] | bestaetigt |

## 4.6

- **Priorität:** 4.6: 1 (P2)
- **Datei:** `services/issue_consolidation.py`⁴
- **Funktion:** `consolidate_issues`
- **Zeile:** 17–19
- **Status / Test:** bestätigt (Q4-07)

**Schwachstelle:** Aussagen mit ungültiger Quellen-ID werden ohne Rückmeldung verworfen.

⁴ Die Datei ist neu und noch nicht versioniert.

**Lösungsvorschlag:**
- **Verworfene Aussagen:** als `unsupported_statements` zurückgeben.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q4-07 | echt, lokale DB | Fallanalyse: Aussage mit ungueltiger Quellen-ID in consolidate_issues | Aussage als 'nicht belegt' ausgewiesen | Rueckgabe enthaelt ['MK_ISSUE_OK belegt']; verworfene Aussage wird nirgends gemeldet (Funktion gibt nur Liste zurueck) | bestaetigt |

## 4.7

**Status: fixed in code** (commit d96e925)

- **Priorität:** 4.7/4.8: 1–1,5 (P1)
- **Datei:** `routes/documents.py`; `routes/ai.py`; `backend/scripts/document_worker.py`; `Fronted/src/pages/DocumentsPage.tsx`
- **Funktion:** `confirm_document_case_route`; `approve_suggestion`; `run_once`; `uploadDocument`
- **Zeile:** 1036–1037; 717–726; 161–162; 357
- **Status / Test:** Risiko (Code)

**Schwachstelle:** Ausnahmen werden verschluckt oder nur geloggt.

**Lösungsvorschlag:**
- **Ausnahmen:**
  - Logging und sichtbaren Fehlerstatus vorsehen
  - keine Debug-Details an den Client geben

**Testnachweis (Teil B):** –

## 4.8

**Status: fixed in code** (commit 1090700)

- **Priorität:** 4.7/4.8: 1–1,5 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `create_management_summary`
- **Zeile:** 1078–1083
- **Status / Test:** bestätigt (Antworten in Q3-08, Q3-09)

**Schwachstelle:** Fehlerdetails (SQL, Exception) werden an den Client ausgegeben.

**Lösungsvorschlag:**
- **Ausnahmen:**
  - Logging und sichtbaren Fehlerstatus vorsehen
  - keine Debug-Details an den Client geben

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q3-08 | LLM-Mock + lokale DB | Management-Zusammenfassung mit responsible_role > 200 Zeichen (Spalte String(200)) | Wert gekuerzt/validiert und gespeichert | `HTTP 500, Datensaetze vorher/nachher=1/1, Antwort='{"detail":"Management-Zusammenfassung konnte nicht erstellt werden. Debug: DataError: (psycopg2.errors.StringDataRightTruncation) value too long for type character varying(200)\n\n[SQL: INSERT INTO case_ai_summaries (cas'` | bestaetigt |
| Q3-09 | LLM-Mock + lokale DB | Management-Zusammenfassung, wenn bereits ein bestaetigter KI-Vorschlag existiert | HTTP 200, Zusammenfassung gespeichert | `HTTP 500, LLM-Aufrufe=0, Antwort='{"detail":"Management-Zusammenfassung konnte nicht erstellt werden. Debug: AttributeError: \'AIDocumentSuggestion\' object has no attribute \'new_facts\'"}'` | bestaetigt |

# A5 Performance (Frage 5)

(c) Vermutete Engpässe in Produktion (nicht gemessen, aus Code und Konfiguration):

The source table for 5.1–5.12 has no "Status / Test" column.

## 5.1

- **Priorität:** 5.1/5.2: 2–3 (P3)
- **Datei:** `backend/scripts/document_worker.py`; `backend/vercel.json`; `backend/Dockerfile`
- **Funktion:** `main`
- **Zeile:** 176–196; 7–8; 8

**Ursache:** 1 Worker-Instanz (fra1: 1), bearbeitet 1 Job gleichzeitig, Poll alle 10 s

**Lösungsvorschlag:**
- **Worker:** mehrere Worker einsetzen (SKIP LOCKED ist vorhanden) und das Routing als eigenen Job ausführen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-S-worker | statisch (Code/Konfig.) | Statischer Nachweis: worker | Konfiguration | `document_worker.py:29: while not stop.wait(5 * 60):; document_worker.py:82: def run_once() -> bool:; document_worker.py:116: from app.services.document_case_routing import suggest_for_indexed_document; document_worker.py:117: suggestion, candidates = suggest_for_indexed_document(document=document, db=db, user=owner); document_worker.py:179: parser.add_argument("--poll-seconds", type=int, default=10)` | info |
| Q5-S-dockerfile | statisch (Code/Konfig.) | Statischer Nachweis: dockerfile | Konfiguration | `Dockerfile:8: CMD ["python", "-m", "scripts.document_worker", "--loop", "--poll-seconds", "10"]` | info |
| Q5-S-vercel | statisch (Code/Konfig.) | Statischer Nachweis: vercel | Konfiguration | `vercel.json:7: "instances": {; vercel.json:8: "fra1": 1` | info |

## 5.2

- **Priorität:** 5.1/5.2: 2–3 (P3)
- **Datei:** `backend/scripts/document_worker.py`
- **Funktion:** `run_once`
- **Zeile:** 92–163

**Ursache:** Ablauf pro Job strikt nacheinander: Download, Extraktion, Embedding, Routing (Embedding + LLM bis 50.000 Zeichen)

**Lösungsvorschlag:**
- **Worker:** mehrere Worker einsetzen (SKIP LOCKED ist vorhanden) und das Routing als eigenen Job ausführen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-S-worker | statisch (Code/Konfig.) | Statischer Nachweis: worker | Konfiguration | `document_worker.py:29: while not stop.wait(5 * 60):; document_worker.py:82: def run_once() -> bool:; document_worker.py:116: from app.services.document_case_routing import suggest_for_indexed_document; document_worker.py:117: suggestion, candidates = suggest_for_indexed_document(document=document, db=db, user=owner); document_worker.py:179: parser.add_argument("--poll-seconds", type=int, default=10)` | info |

## 5.3

- **Priorität:** 5.3: 2–3 (P3)
- **Datei:** `services/pdf_vision.py`
- **Funktion:** `extract_scanned_pdf_with_openai`
- **Zeile:** 53–89

**Ursache:** Vision-OCR verarbeitet das ganze PDF in einem Aufruf, mit einer Antwort für alle Seiten

**Lösungsvorschlag:**
- **OCR:** nur Seiten ohne Text verarbeiten, diese parallel und mit Begrenzung.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-S-pdf_vision | statisch (Code/Konfig.) | Statischer Nachweis: pdf_vision | Konfiguration | `pdf_vision.py:49: for attempt in range(3):; pdf_vision.py:65: "type": "input_file",; pdf_vision.py:100: time.sleep(2 ** attempt)` | info |

## 5.4

**Status: addressed with 4.3** (d4d7db5): retries and backoff kept, shorter lease deferred, see docs/plan.md

- **Priorität:** 5.4/5.5: 1 (P2)
- **Datei:** `services/document_jobs.py`
- **Funktion:** `claim`; `finish`
- **Zeile:** 8–9, 104–106, 140–142

**Ursache:** 3 Versuche mit 2 bzw. 4 min Backoff; abgebrochene Jobs werden erst nach Ablauf der 30-min-Lease wieder freigegeben

**Lösungsvorschlag:** –

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-S-jobs | statisch (Code/Konfig.) | Statischer Nachweis: jobs | Konfiguration | `document_jobs.py:8: MAX_ATTEMPTS = 3; document_jobs.py:9: LEASE_MINUTES = 30; document_jobs.py:141: minutes=min(30, 2 ** job.attempts)` | info |

## 5.5

**Status: fixed in code** (commit d4d7db5)

- **Priorität:** 5.4/5.5: 1 (P2)
- **Datei:** `services/ai_provider.py`
- **Funktion:** `OpenAIProvider.__init__`
- **Zeile:** 43

**Ursache:** OpenAI-Client ohne Timeout: SDK-Standard 600 s und 2 Retries (installiertes SDK 2.44.0), dazu eigene 3er-Schleifen

**Lösungsvorschlag:**
- **OpenAI-Client:** `timeout` und `max_retries` explizit setzen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-S-ai_provider | statisch (Code/Konfig.) | Statischer Nachweis: ai_provider | Konfiguration | `ai_provider.py:43: self._client = OpenAI(**kwargs)` | info |
| Q5-S-openai_sdk_defaults | statisch (Code/Konfig.) | Statischer Nachweis: openai_sdk_defaults | Konfiguration | openai 2.44.0: DEFAULT_TIMEOUT=Timeout(connect=5.0, read=600, write=600, pool=600), DEFAULT_MAX_RETRIES=2 | info |

## 5.6

**Status: fixed in code** (commit 0a6494e)

- **Priorität:** 5.6: 1–2 (P2)
- **Datei:** `services/document_indexing.py`; `services/ai_provider.py`
- **Funktion:** `index_document`; `create_embeddings`
- **Zeile:** 222; 77–83

**Ursache:** Ein Embedding-Request mit über 300.000 Token liegt über dem dokumentierten OpenAI-Limit; das Limit selbst ist n. v.

**Lösungsvorschlag:**
- **Embeddings:**
  - in Batches senden (≤ 2.048 Inputs, mit Token-Budget)
  - Query-Embeddings bündeln
  - Abfragen je Dokument zusammenfassen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-M1-perf_text_10p.pdf | echt (lokal) | Extraktion+Chunking lokal (perf_text_10p.pdf) | Messwert | Median 0.036s (5x), 20 Chunks, 11892 Token -> 1 Embedding-Request mit 20 Inputs | info |
| Q5-M1-perf_text_100p.pdf | echt (lokal) | Extraktion+Chunking lokal (perf_text_100p.pdf) | Messwert | Median 0.367s (5x), 200 Chunks, 119084 Token -> 1 Embedding-Request mit 200 Inputs | info |
| Q5-M1-perf_text_300p.pdf | echt (lokal) | Extraktion+Chunking lokal (perf_text_300p.pdf) | Messwert | Median 1.039s (3x), 600 Chunks, 357734 Token -> 1 Embedding-Request mit 600 Inputs (>300000 Token) | info |
| Q5-M1-perf_text_1000p.pdf | echt (lokal) | Extraktion+Chunking lokal (perf_text_1000p.pdf) | Messwert | Median 4.207s (1x), 2000 Chunks, 1192488 Token -> 1 Embedding-Request mit 2000 Inputs (>300000 Token) | info |
| Q5-M1-perf_eml_20_pdf_attachments.eml | echt (lokal) | Extraktion+Chunking lokal (perf_eml_20_pdf_attachments.eml) | Messwert | Median 0.640s (5x), 201 Chunks, 119452 Token -> 1 Embedding-Request mit 201 Inputs | info |
| Q5-M1-perf_xlsx_10k_rows.xlsx | echt (lokal) | Extraktion+Chunking lokal (perf_xlsx_10k_rows.xlsx) | Messwert | Median 1.060s (3x), 555 Chunks, 388030 Token -> 1 Embedding-Request mit 555 Inputs (>300000 Token) | info |
| Q5-M2-perf_text_100p.pdf | echt, lokale DB | index_document gegen lokale DB (perf_text_100p.pdf), Embeddings gemockt | Messwert | 1.18s gesamt, 200 Chunks, Commits=4, Embedding-Requests=1 mit [200] Inputs | info |
| Q5-M2-perf_text_300p.pdf | echt, lokale DB | index_document gegen lokale DB (perf_text_300p.pdf), Embeddings gemockt | Messwert | 3.32s gesamt, 600 Chunks, Commits=4, Embedding-Requests=1 mit [600] Inputs | info |

**Lokale Laufzeitmessungen** (`timings.csv`; KI/Storage gemockt, keine Produktionswerte)

| messung | datei | bytes | wiederholungen | median_s | chunks | token_summe | embedding_requests | inputs_pro_request | ueber_openai_limit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| extraktion+chunking | perf_text_10p.pdf | 17767 | 5 | 0.036 | 20 | 11892 | 1 | 20 | - |
| extraktion+chunking | perf_text_100p.pdf | 170829 | 5 | 0.367 | 200 | 119084 | 1 | 200 | - |
| extraktion+chunking | perf_text_300p.pdf | 511180 | 3 | 1.039 | 600 | 357734 | 1 | 600 | >300000 Token |
| extraktion+chunking | perf_text_1000p.pdf | 1705221 | 1 | 4.207 | 2000 | 1192488 | 1 | 2000 | >300000 Token |
| extraktion+chunking | perf_eml_20_pdf_attachments.eml | 260816 | 5 | 0.64 | 201 | 119452 | 1 | 201 | - |
| extraktion+chunking | perf_xlsx_10k_rows.xlsx | 391975 | 3 | 1.06 | 555 | 388030 | 1 | 555 | >300000 Token |
| index_document lokal (Embeddings gemockt) | perf_text_100p.pdf | 170829 | 1 | 1.181 | 200 |  | 1 | 200 |  |
| index_document lokal (Embeddings gemockt) | perf_text_300p.pdf | 511180 | 1 | 3.324 | 600 |  | 1 | 600 |  |

## 5.7

- **Priorität:** 5.7: 3–4,5 (P3)
- **Datei:** `services/retrieval.py`
- **Funktion:** `retrieve_chunks`
- **Zeile:** 78–131

**Ursache:** Retrieval ohne Indexnutzung: Vollscan, der mit der Datenmenge wächst (Produktionsplan n. v.)

**Lösungsvorschlag:**
- **Retrieval:**
  - zuerst KNN über den Index, danach filtern
  - `EXPLAIN` in Produktion prüfen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-C3 | echt, lokale DB | Nutzt die Vektorsuche (retrieve_chunks) den HNSW-Index? (EXPLAIN, enable_seqscan=off, lokale DB) | Index-Scan auf ix_document_chunks_embedding | App-Abfrage nutzt HNSW=False; einfache ORDER-BY-LIMIT-Abfrage nutzt HNSW=True; 1020 Chunks lokal (Indiz, Produktionsplan nicht geprueft) | bestaetigt |

**EXPLAIN Vektorsuche** (lokal, `enable_seqscan=off`) – `t_q5_explain.txt`

The vector literal is cut off in the source PDF.

```
== retrieve_chunks (App-Abfrage)
Limit  (cost=444.23..444.26 rows=12 width=2102)
  ->  Sort  (cost=444.23..444.85 rows=249 width=2102)
        Sort Key: ranked.similarity DESC, ranked.chunk_id
        ->  Subquery Scan on ranked  (cost=27.42..438.52 rows=249 width=2102)
              ->  WindowAgg  (cost=27.42..436.03 rows=249 width=2102)
                    InitPlan 1 (returns $0)
                      ->  Index Scan using ix_users_id on users u  (cost=0.14..8.16 rows=1 width=0)
                            Index Cond: (id = 1)
                            Filter: (is_active AND (lower((COALESCE(role, ''::character varying))::text) = ANY ('{manager,shareholder,admin}'::text[])))
                    ->  Incremental Sort  (cost=19.26..421.02 rows=249 width=2104)
                          Sort Key: dc.document_id, ((dc.embedding <=>
'[0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0
dc.id
                          Presorted Key: dc.document_id
                          ->  Nested Loop  (cost=0.30..413.11 rows=249 width=2104)
                                ->  Index Scan using ix_document_chunks_document on document_chunks dc  (cost=0.15..289.10 rows=340 width=1576)
                                      Filter: ((embedding IS NOT NULL) AND (('1'::double precision - (embedding <=>
'[0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0
>= '0.55'::double precision))
                                ->  Memoize  (cost=0.15..8.48 rows=1 width=524)
                                      Cache Key: dc.document_id
                                      Cache Mode: logical
                                      ->  Index Scan using ix_documents_id on documents d  (cost=0.14..8.47 rows=1 width=524)
                                            Index Cond: (id = dc.document_id)
                                            Filter: ($0 OR ((case_id IS NOT NULL) AND (hashed SubPlan 3)))
                                            SubPlan 3
                                              ->  Bitmap Heap Scan on case_access ca  (cost=4.23..14.79 rows=10 width=4)
                                                    Recheck Cond: (user_id = 1)
                                                    ->  Bitmap Index Scan on ix_case_access_user_id  (cost=0.00..4.23 rows=10 width=0)
                                                          Index Cond: (user_id = 1)

== einfache KNN-Abfrage
Limit  (cost=183.47..198.87 rows=12 width=16)
  ->  Index Scan using ix_document_chunks_embedding on document_chunks  (cost=183.47..1492.40 rows=1020 width=16)
        Order By: (embedding <=>
'[0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0.001,0
```

## 5.8

- **Priorität:** 5.8: 3,5–5 (P3)
- **Datei:** `services/case_qa.py`; `routes/ai.py`
- **Funktion:** `retrieve_case_evidence`; `_create_management_summary_record`
- **Zeile:** 61–63, 98–101, 161–164; 838–848

**Ursache:** Sequenzielle Query-Embeddings und Abfragen; 1 + N Abfragen pro Management-Zusammenfassung

**Lösungsvorschlag:**
- **Embeddings:**
  - in Batches senden (≤ 2.048 Inputs, mit Token-Budget)
  - Query-Embeddings bündeln
  - Abfragen je Dokument zusammenfassen

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-C1 | LLM-Mock + lokale DB | Management-Zusammenfassung fuer Fall mit 10 Dokumenten: Anzahl Vektorabfragen/KI-Aufrufe | Zaehlwert | HTTP 200; retrieve_chunks-Aufrufe=11 (1 + 1 je Dokument), Query-Embeddings=1, LLM-Aufrufe=1, lokal 0.32s | info |
| Q5-C2-evidence | echt, lokale DB | retrieve_case_evidence(task_type=evidence): sequentielle Embedding-Requests | Zaehlwert | Embedding-Requests=3 (je 1 Input), Vektorabfragen=3 - nacheinander statt gebuendelt | info |
| Q5-C2-report | echt, lokale DB | retrieve_case_evidence(task_type=report): sequentielle Embedding-Requests | Zaehlwert | Embedding-Requests=5 (je 1 Input), Vektorabfragen=5 - nacheinander statt gebuendelt | info |
| Q5-C2-question | echt, lokale DB | retrieve_case_evidence(task_type=question): sequentielle Embedding-Requests | Zaehlwert | Embedding-Requests=3 (je 1 Input), Vektorabfragen=3 - nacheinander statt gebuendelt | info |

## 5.9

- **Priorität:** 5.9: 1,5 (P3)
- **Datei:** `database.py`
- **Funktion:** –
- **Zeile:** 68–76

**Ursache:** NullPool mit `sslmode=require`: jede Session baut eine neue TLS-Verbindung auf

**Lösungsvorschlag:**
- **Verbindungen:** Connection-Pool bzw. Supabase-Pooler nutzen.

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-M3 | echt, lokale DB | Worker run_once fuer 1 Dokument: neue DB-Verbindungen (NullPool) | Messwert | 7 neue DB-Verbindungen fuer 1 Job (0.64s lokal); produktiv jeweils mit TLS-Handshake (sslmode=require) - Latenz nicht gemessen | info |

## 5.10

- **Priorität:** 5.10–5.12: 4–6 (P3)
- **Datei:** `Fronted/src/components/case-detail/KITab.tsx`
- **Funktion:** `generateSummary`
- **Zeile:** 246–257

**Ursache:** Die Frontend-KI-Analyse arbeitet Dokumente nacheinander ab (`/process` + Analyse, je bis zu 120 s)

**Lösungsvorschlag:**
- **Frontend:**
  - Queue statt synchroner Kette
  - Status per Polling oder SSE

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-S-kitab | statisch (Code/Konfig.) | Statischer Nachweis: kitab | Konfiguration | `KITab.tsx:246: for (const document of pendingDocuments) {; KITab.tsx:249: await processDocument(document.id);; KITab.tsx:251: await requestDocumentAnalysis(document.id);; KITab.tsx:257: await generateManagementSummary(caseItem.id);; KITab.tsx:339: await processDocument(document.id);; KITab.tsx:341: await requestDocumentAnalysis(document.id);` | info |
| Q5-S-frontend_timeouts | statisch (Code/Konfig.) | Statischer Nachweis: frontend_timeouts | Konfiguration | `ai.ts:10: const AI_TIMEOUT_MS = 120_000;; ai.ts:68: { timeout: AI_TIMEOUT_MS },; ai.ts:80: { timeout: AI_TIMEOUT_MS },; ai.ts:103: { timeout: AI_TIMEOUT_MS },; ai.ts:125: { timeout: AI_TIMEOUT_MS },; ai.ts:157: { timeout: AI_TIMEOUT_MS },; ai.ts:229: { timeout: AI_TIMEOUT_MS },; ai.ts:242: { timeout: AI_TIMEOUT_MS },; ai.ts:412: { params: { refresh }, timeout: AI_TIMEOUT_MS },; ai.ts:470: { timeout: AI_TIMEOUT_MS },; ai.ts:483: const { data } = await api.post(/cases/${caseId}/assistant/chat, { message }, { timeo; api.ts:5: timeout: 15000,` | info |

## 5.11

- **Priorität:** 5.10–5.12: 4–6 (P3)
- **Datei:** `Fronted/src/pages/DocumentsPage.tsx`
- **Funktion:** `loadData`; `refreshBatches`
- **Zeile:** 145, 207–244

**Ursache:** Kein Status-Polling: Fortschritt wird erst nach manuellem Neuladen sichtbar

**Lösungsvorschlag:**
- **Frontend:**
  - Queue statt synchroner Kette
  - Status per Polling oder SSE

**Testnachweis (Teil B):**

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q5-S-frontend_polling_files | statisch (Code/Konfig.) | Statischer Nachweis: frontend_polling_files | Konfiguration | keine Treffer | info |

## 5.12

- **Priorität:** 5.10–5.12: 4–6 (P3)
- **Datei:** `routes/documents.py`
- **Funktion:** `process_document`; `suggest_case_for_document`
- **Zeile:** 761–762; 832–836

**Ursache:** Synchrone Indexierung im Request, parallel zum Worker

**Lösungsvorschlag:**
- **Frontend:**
  - Queue statt synchroner Kette
  - Status per Polling oder SSE

**Testnachweis (Teil B):** –

# Ohne Befundnummer

## Funktioniert (widerlegt)

**A2 E-Mails:**
- Dateinamen nach RFC 2231 und RFC 2047 mit Umlauten (Q2-06)
- angehängte `.eml`-Datei (Q2-12)
- Inline-PDF mit Dateinamen (Q2-13)

**A3 Speicherung:** Text-PDF und E-Mail mit verschachtelten Anhängen werden vollständig gespeichert: Chunks, Seitenzahlen, Herkunftsangaben und Embeddings (Q3-01, Q3-02). Ist das Schema nur über `scripts/migrate.py` angelegt, wird `Partial` korrekt gespeichert (Q3-11).

## Testnachweise ohne zugeordneten Befund

| ID | Testart | Test | erwartet | tatsächlich | Status |
| --- | --- | --- | --- | --- | --- |
| Q1-01 | echt (lokal) | Text-PDF mit 30 Seiten: alle Seitenmarker in Chunks | 30/30 Marker | 30/30 Marker, 30 Chunks, Warnungen=0 | widerlegt |
| Q2-06 | echt (lokal) | Dateinamen RFC 2231 / RFC 2047 mit Umlauten | Marker vollstaendig: ['MK_E5_BODY', 'MK_E5_RFC2231', 'MK_E5_RFC2047'] | fehlend=[]; erkannt=2, uebernommen=['Prüfbericht_Größe_ä.pdf', 'Kündigung_Müller.pdf']; Warnungen=[] | widerlegt |
| Q2-12 | echt (lokal) | Kontrolle: .eml-Datei als application/octet-stream | Marker vollstaendig: ['MK_E13_BODY', 'MK_E2_INNER_SUBJECT', 'MK_E2_INNER_FROM', 'MK_E2_INNER_BODY', 'MK_E2_INNER_PDF'] | fehlend=[]; erkannt=1, uebernommen=['original.eml']; Warnungen=[] | widerlegt |
| Q2-13 | echt (lokal) | Kontrolle: Inline-PDF mit Dateinamen | Marker vollstaendig: ['MK_E14_BODY', 'MK_E14_INLINE_NAMED'] | fehlend=[]; erkannt=1, uebernommen=['Protokoll.pdf']; Warnungen=[] | widerlegt |
| Q2-19 | Sim. MSG-Fake | MSG-Anhang ohne Dateinamen [Unit-Simulation, nicht mit echter .msg verifiziert] | MK_M3_NONAME vorhanden | Marker vorhanden=False; Warnungen=['Anhang attachment-1: Format unbekannt wird nicht indexiert.']; Fehler=[] | bestaetigt |
| Q3-01 | echt, lokale DB | Text-PDF (30 S.) speichern: Chunks, Seitenzahlen, Metadaten, Embeddings, Status | Status Ready, 30 Marker in DB, Metadaten und Embeddings vollstaendig | Status=Ready/Ready, chunk_count=30, DB-Chunks=30, fehlende Seiten=[], Metadaten ok=True, Embeddings=30/30, Fehler=None | widerlegt |
| Q3-02 | echt, lokale DB | E-Mail mit verschachtelten Anhaengen (eml -> pdf) speichern: Provenienz in metadata | Status Ready, Anhang-Provenienz gespeichert | Status=Ready, Chunks=3, Provenienz=[('', 0), ('inner_anlage.pdf', 2), ('original.eml', 1)], Fehler=None | widerlegt |
| Q3-11 | echt, lokale DB | Gegenprobe: gleiche signierte E-Mail bei Schema nur aus scripts/migrate.py (create_all, ohne SQL-Constraint) | Status Partial, Chunks gespeichert | Status=Partial, Chunks=2, processing_error='Anhang smime.p7s: Signaturdatei wird nicht als Text indexiert.' | info |

## Monitoring (A5 Lösungsvorschläge)

**Status: backend in code; interface open** (commit 97e1a4e)

- **Monitoring:** Laufzeitmetriken je Phase, Partial-/Failed-Quoten, hängende Jobs.
