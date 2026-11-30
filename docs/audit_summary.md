# CaseFlow – Technische Qualitätsprüfung

**Kurzbericht vom 24.11.2026** · Prüfgegenstand `C:\Case_flow\Case_flow` (HEAD `e8697cb` inkl. lokaler Änderungen) · reine Analyse ohne Codeänderung · Details und Testnachweise: `Anhang_Testnachweise.pdf`

> Source: `docs/CaseFlow_Audit_Kurzbericht.pdf`. Each finding has its own section, with its line from the findings table and the matching Lösungsvorschlag and test lines of its question. Findings that are fixed in code are marked "Status: fixed in code" with the commit. The source gives Lösungsvorschläge and tests per question, not per finding; they were assigned to single findings during conversion. Details and test evidence: `docs/audit_findings.md`.

# Management-Zusammenfassung

| Frage | Antwort | Wichtigste Befunde | Aufwand¹ (h) |
| --- | --- | --- | --- |
| 1. Werden Dokumente vollständig ausgelesen? | **Nein.** | Text-PDFs werden vollständig gelesen. Verloren gehen dagegen meist ohne Warnung: Scan-Seiten in Misch-PDFs, Kopf- und Fußzeilen sowie Textfelder in DOCX, XLSX-Formeln und -Kommentare, UTF-16-Text. | 15–21 |
| 2. Werden alle E-Mail-Anhänge erkannt? | **Nein.** | 10 von 13 Testmails werden unvollständig verarbeitet, 6 davon ohne Warnung. Betroffen sind HTML-Inhalte, weitergeleitete Mails, Anhänge ohne Namen, ZIP und winmail.dat. | 13–18 |
| 3. Wird vollständig und korrekt gespeichert? | **Teilweise.** | Chunks und Metadaten werden korrekt gespeichert. Die KI-Dokumentanalyse und die Übernahme von Vorschlägen scheitern dagegen immer (HTTP 500). Beim Schema aus den Repo-SQL-Dateien gehen bei Status `Partial` alle Chunks verloren. | 15–21,5 |
| 4. Gehen Informationen verloren oder treten Fehler unbemerkt auf? | **Ja.** | 14 Testfälle zeigen Verluste ohne Warnung. Dokumente bleiben hängen, „Wiederholen“ wirkt nicht, parallele Verarbeitung erzeugt Duplikate. | 9–12,5 |
| 5. Warum dauert die Verarbeitung lange? | **Ursache liegt nicht in der lokalen Rechenzeit.** | Gemessen: lokal 0,04–4,2 s für 10–1.000 Seiten. Vermutet (nicht gemessen): serielle Verarbeitung über nur einen Worker, OCR des ganzen PDFs in einem Aufruf, lange Timeouts und Retries, sequenzielle Frontend-Kette. | 21–30 |

**Aufwandsschätzung** (vorläufig, keine gemessenen Entwicklungszeiten):

| Priorität | Maßnahmen | Aufwand (h) |
| --- | --- | --- |
| P1 Kritische Fehlerbehebungen | 1.1, 1.6, 1.9, 2.1–2.4, 3.1–3.5, 3.8, 3.11, 4.1, 4.2, 4.4, 4.7, 4.8 | **29–42** |
| P2 Notwendige Qualitätsverbesserungen | 1.2–1.5, 1.7, 1.8a, 2.5–2.10, 3.7, 3.9, 3.10, 4.3, 4.5, 4.6, 5.4–5.6, Monitoring | **31–44** |
| P3 Optionale Optimierungen | 1.8b, 5.1–5.3, 5.7–5.12 | **20–29** |
| **Gesamt** |  | **80–115** |

¹ **Annahmen zur Aufwandsschätzung:**
- **Vorausgesetzt:** eine KI-gestützte Umsetzung mit anschließendem menschlichem Code-Review und praktischer Validierung.
- **Werte je Frage:** Implementierung, Regressionstests und Code-Review.
- **Prioritätssummen:** zusätzlich Staging-Validierung mit echten Diensten, Gesamt-Regressionslauf und Release, zusammen 7–12 h (P1 3–5, P2 2–4, P3 2–3).
- **Befund 1.8:** aufgeteilt in Abdeckungshinweis (1.8a, P2) und vollständige Analyse (1.8b, P3).
- **Herleitung:** Anhang A6.

**Wichtigste Maßnahmen (P1):** (1) KI-Endpunkte und Schema reparieren (3.1–3.5) · (2) stille Extraktionsverluste beheben (1.1, 2.1–2.3) · (3) hängende Dokumente beheben (4.1, 4.2). **Der Anwendungscode ist unverändert** (Hash-Vergleich am Ende).

# Prüfrahmen

**Methode:** Code-Analyse Upload → Extraktion → Chunking/Embeddings → Speicherung → Anzeige; bestehende Tests; 73 protokollierte Prüfungen mit synthetischen Dateien in isolierter Kopie (lokale Postgres-DB nur 127.0.0.1, Netzwerksperre, ohne `.env`; OpenAI und Supabase durch Mocks ersetzt).

**Bestehende Tests:** Backend 187/187 bestanden · Frontend 19/20 (Fehlschlag in `Dashboard.test.tsx`, nicht Dokumentpfad) · keine Tests für `/analyze`, `/approve`, `/management-summary`.

**Kennzeichnung:** **bestätigt** = Test gegen echten Code · **Sim. OCR-Mock** = KI-Texterkennung durch Mock ersetzt, nur Anwendungslogik geprüft · **Sim. MSG-Fake** = Fake-Objekt statt echter .msg-Datei · **LLM-Mock** = KI-Antwort gemockt · **Risiko** = aus Code abgeleitet, nicht getestet · **n. v.** = nicht verifizierbar. Pfade relativ zu `backend/app/`.

# 1. Werden hochgeladene Dokumente vollständig ausgelesen und verarbeitet?

**Ergebnis der Prüfung:** Nein. Reine Text-PDFs werden vollständig erfasst (30 von 30 Seiten). Bei Scan- und Misch-PDFs, DOCX-Sonderinhalten, XLSX-Formeln und -Kommentaren sowie UTF-16-Texten gehen Inhalte verloren, meist ohne Warnung.

**Konkrete Schwachstellen:**

## 1.1

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.1 + 1.9 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_pdf`
- **Zeile:** 70–79
- **Status:** bestätigt, Sim. OCR-Mock

**Schwachstelle:** Scan-Seiten in Misch-PDFs werden ignoriert; OCR läuft nur, wenn das ganze PDF weniger als 50 Zeichen Text enthält

**Lösungsvorschlag:**
- **PDF:** Seiten ohne Text einzeln per OCR verarbeiten. Die OCR-Antwort gegen die Seitenzahl prüfen und Duplikate zusammenführen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-02: Misch-PDF, 1 Textseite + 2 Scanseiten (Sim. OCR-Mock) | OCR für Seiten 2–3 oder Warnung | 0 OCR-Aufrufe, Seiten 2–3 fehlen ohne Warnung ✘ |

## 1.2

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.2/1.3 (P2)
- **Datei:** `services/pdf_vision.py`
- **Funktion:** `extract_scanned_pdf_with_openai`
- **Zeile:** 128–153
- **Status:** Sim. OCR-Mock

**Schwachstelle:** Seitenzahl der OCR-Antwort wird nicht geprüft; fehlende Seiten fallen nicht auf

**Lösungsvorschlag:**
- **PDF:** Seiten ohne Text einzeln per OCR verarbeiten. Die OCR-Antwort gegen die Seitenzahl prüfen und Duplikate zusammenführen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-03/04: Scan-PDF, Antwort ohne Seite 2 bzw. mit doppelter Seitennummer (Sim. OCR-Mock) | Warnung | Antwort akzeptiert, Seite fehlt bzw. wird verworfen ✘ |

## 1.3

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.2/1.3 (P2)
- **Datei:** `services/pdf_vision.py`
- **Funktion:** `extract_scanned_pdf_with_openai`
- **Zeile:** 135–138
- **Status:** Sim. OCR-Mock

**Schwachstelle:** Bei doppelter Seitennummer wird der kürzere Text verworfen

**Lösungsvorschlag:**
- **PDF:** Seiten ohne Text einzeln per OCR verarbeiten. Die OCR-Antwort gegen die Seitenzahl prüfen und Duplikate zusammenführen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-03/04: Scan-PDF, Antwort ohne Seite 2 bzw. mit doppelter Seitennummer (Sim. OCR-Mock) | Warnung | Antwort akzeptiert, Seite fehlt bzw. wird verworfen ✘ |

## 1.4

**Status: fixed in code** (commit d316ed6)

- **Priorität:** 1.4 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_docx`
- **Zeile:** 112–121
- **Status:** bestätigt

**Schwachstelle:** DOCX: Kopf- und Fußzeilen, verschachtelte Tabellen, Textfelder, Kommentare und Änderungen fehlen; Tabellen stehen am Ende

**Lösungsvorschlag:**
- **DOCX:** Den XML-Body in Originalreihenfolge lesen, inklusive Kopf- und Fußzeilen, Textfeldern und Kommentaren.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-05: DOCX mit 10 Merkmalen | alle 10 | 7 fehlen, Tabelle steht falsch ✘ |

## 1.5

**Status: fixed in code** (commit d316ed6)

- **Priorität:** 1.5 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_xlsx`
- **Zeile:** 128, 133
- **Status:** bestätigt

**Schwachstelle:** XLSX: Formeln ohne gespeicherten Wert¹ und Kommentare fehlen, Zahl- und Datumsformate gehen verloren

¹ Betrifft Dateien ohne gespeicherten Formelwert (Testdatei mit openpyxl erzeugt). Excel speichert den Wert in der Regel mit.

**Lösungsvorschlag:**
- **XLSX:** Formeltext übernehmen, wenn kein Wert gespeichert ist. Kommentare und Formate übernehmen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-06: XLSX | alle Werte | Formel und Kommentar fehlen; Datum „2026-03-15 00:00:00“ ✘ |

## 1.6

**Status: fixed in code** (commit d4a7cea)

- **Priorität:** 1.6 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `_decode_text_attachment`
- **Zeile:** 145–151
- **Status:** bestätigt

**Schwachstelle:** UTF-16-Text wird falsch dekodiert (NUL-Zeichen)

**Lösungsvorschlag:**
- **Kodierung:** Kodierung erkennen, NUL-Zeichen entfernen, Warnung ausgeben. tiktoken im Image mitliefern und den Fallback ins Log schreiben.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-07: UTF-16-Text | lesbar | `„ÿþM\x00K\x00…“`, keine Warnung ✘ |

## 1.7

**Status: fixed in code** (commit d316ed6)

- **Priorität:** 1.7 (P2)
- **Datei:** `services/chunking.py`
- **Funktion:** `_encoding`
- **Zeile:** 12–16
- **Status:** bestätigt

**Schwachstelle:** tiktoken-Fehler führt ohne Log-Eintrag zu einem Fallback

**Lösungsvorschlag:**
- **Kodierung:** Kodierung erkennen, NUL-Zeichen entfernen, Warnung ausgeben. tiktoken im Image mitliefern und den Fallback ins Log schreiben.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-08: tiktoken nicht verfügbar | Log-Warnung | 0 Log-Einträge ✘ |

## 1.8

**Status: 1.8a fixed in code** (commit 04249d9); 1.8b open

- **Priorität:** 1.8a (P2) · 1.8b (P3)
- **Datei:** `routes/ai.py`; `services/retrieval.py`
- **Funktion:** `analyze_document`; `retrieve_chunks`
- **Zeile:** 398–429; 53, 130
- **Status:** Risiko

**Schwachstelle:** KI-Analyse: 12 erste Chunks fest, dazu bis zu 8 per Vektorsuche; spätere Teile nicht sicher abgedeckt²

² Zu 1.8:
- Die Suchanfrage entsteht nur aus den ersten 12 Chunks (max. 24.000 Zeichen, Schwellwert 0,55).
- Bei Dokumenten mit Fall wird zuerst nach dem Rang je Dokument sortiert. Weitere Treffer kommen daher bevorzugt aus anderen Dokumenten.
- Derzeit scheitert der Aufruf ohnehin (3.1).

**Lösungsvorschlag:**
- **KI-Analyse:** Den Abdeckungsgrad im Ergebnis ausweisen (1.8a). Optional alle Chunks per Map-Reduce auswerten (1.8b).

**Testvalidierung:** –

## 1.9

**Status: fixed in code** (commit 4ba4ad3)

- **Priorität:** 1.1 + 1.9 (P1)
- **Datei:** `services/pdf_vision.py`; `routes/documents.py`
- **Funktion:** `extract_scanned_pdf_with_openai`; –
- **Zeile:** 40–43; 63
- **Status:** Risiko

**Schwachstelle:** Vision-Limit von 49 MB liegt unter dem Upload-Limit von 100 MB

**Lösungsvorschlag:**
- **Limits:** Upload- und Vision-Limit angleichen.

**Testvalidierung:** –

## Aufwand und weitere Testvalidierung zu Frage 1

**Geschätzter Umsetzungsaufwand (vorläufig, in h):**

| Maßnahme (Priorität) | 1.1 + 1.9 (P1) | 1.2/1.3 (P2) | 1.4 (P2) | 1.5 (P2) | 1.6 (P1) | 1.7 (P2) | 1.8a (P2) | 1.8b (P3) | Summe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Aufwand (h) | 5–7 | 1 | 3–5 | 1,5–2,5 | 1 | 0,5 | 1 | 2–3 | **15–21** |

**Praktische Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q1-01: Text-PDF, 30 Seiten | 30 von 30 Seiten | 30 von 30 ✔ |

# 2. Werden beim Import von E-Mails auch sämtliche Anhänge erkannt und verarbeitet?

**Ergebnis der Prüfung:** Nein.
- **Funktioniert:** Anhänge mit Namen und unterstützter Endung, angehängte .eml-Dateien und Umlaut-Dateinamen.
- **Unvollständig:** 10 von 13 Testmails, davon 6 ohne Warnung.
- **Einschränkung:** MSG ist nur per Simulation geprüft.

**Konkrete Schwachstellen:**

## 2.1

**Status: fixed in code** (commit 52651c5)

- **Priorität:** 2.1 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 214–215
- **Status:** bestätigt, ohne Warnung

**Schwachstelle:** HTML-Teil wird verworfen, sobald ein Plain-Text-Teil existiert

**Lösungsvorschlag:**
- **Mail-Text:** Plain- und HTML-Teil vergleichen bzw. beide übernehmen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-01: Mail mit Plain- und HTML-Teil | HTML-Inhalt vorhanden | fehlt ohne Warnung ✘ |

## 2.2

**Status: fixed in code** (commit eb3cb6a)

- **Priorität:** 2.2 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 196–198, 234–239
- **Status:** bestätigt, ohne Warnung

**Schwachstelle:** Weitergeleitete Mails (`message/rfc822`) werden verschmolzen; Absender und Betreff des Originals fehlen

**Lösungsvorschlag:**
- **Weitergeleitete Mails:** `message/rfc822` als eigene Mail mit Kopfdaten verarbeiten.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-02/03: weitergeleitete Mail | Kopfdaten des Originals | fehlen; der innere Anhang wird mit Tiefe 1 und dem äußeren Absender gespeichert ✘ |

## 2.3

**Status: fixed in code** (commit 80f9b06)

- **Priorität:** 2.3/2.4 (P1)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 197, 234–239
- **Status:** bestätigt, ohne Warnung

**Schwachstelle:** Inline-PDF ohne Namen und `text/calendar` werden nicht erkannt

**Lösungsvorschlag:**
- **Erkennung:** Jeden Nicht-Body-Teil als Anhang behandeln. Das Format über Content-Type bzw. Magic Bytes bestimmen.
- **Archive und Sonderteile:** ZIP (mit Limits), TNEF und Kalender auswerten. Bei Dekodierfehlern eine Warnung ausgeben.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-07/08: Inline-PDF ohne Namen, Kalender | erkannt | 0 Anhänge, keine Warnung ✘ |

## 2.4

**Status: fixed in code** (commit 80f9b06)

- **Priorität:** 2.3/2.4 (P1)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `_prepare_extracted_document`
- **Zeile:** 137–146
- **Status:** bestätigt, mit Warnung

**Schwachstelle:** Format wird nur über die Dateiendung erkannt; Anhänge ohne Name oder Endung fallen weg

**Lösungsvorschlag:**
- **Erkennung:** Jeden Nicht-Body-Teil als Anhang behandeln. Das Format über Content-Type bzw. Magic Bytes bestimmen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-04/05: PDF ohne Namen bzw. ohne Endung | indexiert | „Format unbekannt“ ✘ |

## 2.5

- **Priorität:** 2.5 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `_prepare_extracted_document`
- **Zeile:** 22–25, 142–146
- **Status:** bestätigt, mit Warnung

**Schwachstelle:** ZIP, winmail.dat (TNEF), .doc, .xls und .tif werden nicht unterstützt

**Lösungsvorschlag:**
- **Archive und Sonderteile:** ZIP (mit Limits), TNEF und Kalender auswerten. Bei Dekodierfehlern eine Warnung ausgeben.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-09/10: ZIP, winmail.dat | Inhalt indexiert | nur Warnung ✘ |

## 2.6

**Status: fixed in code** (commit 52651c5)

- **Priorität:** 2.6 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_eml`
- **Zeile:** 212–213
- **Status:** bestätigt, ohne Warnung

**Schwachstelle:** Teil mit unbekanntem Zeichensatz wird übersprungen

**Lösungsvorschlag:**
- **Archive und Sonderteile:** ZIP (mit Limits), TNEF und Kalender auswerten. Bei Dekodierfehlern eine Warnung ausgeben.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-11: unbekannter Zeichensatz | Text oder Warnung | Teil fehlt ohne Warnung ✘ |

## 2.7

**Status: fixed in code** (commit c65571c)

- **Priorität:** 2.7/2.8 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `should_ocr_image_attachment`
- **Zeile:** 50–52
- **Status:** Sim. OCR-Mock

**Schwachstelle:** `image001.png` wird pauschal als „dekorativ“ verworfen

**Lösungsvorschlag:**
- **Bildfilter:** Nach Größe filtern statt nach Name. Das Limit erst nach dem Filter belasten.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-15: `image001.png` mit 127 KB (Sim. OCR-Mock) | OCR | übersprungen ✘ |

## 2.8

**Status: fixed in code** (commit c65571c)

- **Priorität:** 2.7/2.8 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `_prepare_extracted_document`
- **Zeile:** 154–167
- **Status:** bestätigt

**Schwachstelle:** Anhangslimit (200) wird schon vor dem Bildfilter belastet

**Lösungsvorschlag:**
- **Bildfilter:** Nach Größe filtern statt nach Name. Das Limit erst nach dem Filter belasten.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-16: 10 Logos + 195 TXT-Dateien | 195 indexiert | 190 indexiert ✘ |

## 2.9

- **Priorität:** 2.9/2.10 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `extract_msg_document`
- **Zeile:** 308
- **Status:** Sim. MSG-Fake

**Schwachstelle:** MSG: reiner HTML-Body wird nicht gelesen

**Lösungsvorschlag:**
- **MSG:** HTML- bzw. RTF-Fallback und eingebettete MSG ergänzen. Mit echten .msg-Dateien testen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-17/18: MSG nur mit HTML bzw. eingebettet (Sim. MSG-Fake) | Inhalt vorhanden | fehlt ✘ |

## 2.10

- **Priorität:** 2.9/2.10 (P2)
- **Datei:** `services/document_extraction.py`
- **Funktion:** `_msg_attachment_bytes`
- **Zeile:** 279–291
- **Status:** Sim. MSG-Fake

**Schwachstelle:** MSG: eingebettete MSG wird nicht verarbeitet

**Lösungsvorschlag:**
- **MSG:** HTML- bzw. RTF-Fallback und eingebettete MSG ergänzen. Mit echten .msg-Dateien testen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-17/18: MSG nur mit HTML bzw. eingebettet (Sim. MSG-Fake) | Inhalt vorhanden | fehlt ✘ |

## Aufwand und weitere Testvalidierung zu Frage 2

**Geschätzter Umsetzungsaufwand (vorläufig, in h):**

| Maßnahme (Priorität) | 2.1 (P1) | 2.2 (P1) | 2.3/2.4 (P1) | 2.5 (P2) | 2.6 (P2) | 2.7/2.8 (P2) | 2.9/2.10 (P2) | Summe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Aufwand (h) | 1–1,5 | 2–3 | 2–2,5 | 3–4,5 | 0,5 | 1 | 3,5–5 | **13–18** |

**Praktische Testvalidierung** (synthetische EML-Dateien mit Markern):

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q2-06/12/13: Umlaut-Namen, .eml-Anhang, Inline-PDF mit Namen | indexiert | vollständig ✔ |

# 3. Werden die extrahierten Informationen vollständig und korrekt gespeichert?

**Ergebnis der Prüfung:** Teilweise.
- **Korrekt gespeichert:** Chunks, Seitenzahlen, Anhang-Herkunft und Embeddings.
- **Nicht speicherbar:** KI-Dokumentanalyse und Vorschlagsübernahme. Die Management-Zusammenfassung scheitert, sobald ein bestätigter Vorschlag existiert.
- **Totalverlust:** Schema-Abweichungen oder NUL-Zeichen führen zum Verlust aller Chunks eines Dokuments.

**Konkrete Schwachstellen:**

## 3.1

**Status: fixed in code** (commit 9cfb73f)

- **Priorität:** 3.1–3.4 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `analyze_document`
- **Zeile:** 406
- **Status:** bestätigt, LLM-Mock

**Schwachstelle:** `retrieve_chunks()` wird ohne Pflichtargument `user` aufgerufen; die Analyse scheitert immer

**Lösungsvorschlag:**
- **KI-Endpunkte:** `user` übergeben. Die fehlenden Felder entfernen oder konsistent in Schema, Modell und Migration anlegen. Regressionstests je Endpunkt ergänzen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-05/05b: `/analyze` (LLM-Mock) | Vorschlag gespeichert | HTTP 500 (Z. 406); nach Umgehung im Test folgt ein `AttributeError` (Z. 509) nach 1 LLM-Aufruf ✘ |

## 3.2

**Status: fixed in code** (commit 1d3a8d3)

- **Priorität:** 3.1–3.4 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `analyze_document`
- **Zeile:** 509–513
- **Status:** bestätigt, LLM-Mock

**Schwachstelle:** `new_facts`/`proposed_tasks` fehlen in Schema und Modell; Absturz nach dem LLM-Aufruf

**Lösungsvorschlag:**
- **KI-Endpunkte:** `user` übergeben. Die fehlenden Felder entfernen oder konsistent in Schema, Modell und Migration anlegen. Regressionstests je Endpunkt ergänzen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-05/05b: `/analyze` (LLM-Mock) | Vorschlag gespeichert | HTTP 500 (Z. 406); nach Umgehung im Test folgt ein `AttributeError` (Z. 509) nach 1 LLM-Aufruf ✘ |

## 3.3

**Status: fixed in code** (commit 1d3a8d3)

- **Priorität:** 3.1–3.4 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `approve_suggestion`
- **Zeile:** 596–597
- **Status:** bestätigt

**Schwachstelle:** Vorschlagsübernahme scheitert immer (`proposed_tasks`)

**Lösungsvorschlag:**
- **KI-Endpunkte:** `user` übergeben. Die fehlenden Felder entfernen oder konsistent in Schema, Modell und Migration anlegen. Regressionstests je Endpunkt ergänzen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-06: `/approve` | `Approved` | HTTP 500 (Z. 596) ✘ |

## 3.4

**Status: fixed in code** (commit 1d3a8d3)

- **Priorität:** 3.1–3.4 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `_build_management_context`
- **Zeile:** 331 (242)
- **Status:** bestätigt, LLM-Mock

**Schwachstelle:** Management-Zusammenfassung scheitert, wenn ein bestätigter Vorschlag existiert

**Lösungsvorschlag:**
- **KI-Endpunkte:** `user` übergeben. Die fehlenden Felder entfernen oder konsistent in Schema, Modell und Migration anlegen. Regressionstests je Endpunkt ergänzen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-08/09: Rolle > 200 Zeichen bzw. bestätigter Vorschlag (LLM-Mock) | gespeichert | HTTP 500, nichts gespeichert ✘ |

## 3.5

**Status: fixed in code** (commit e8b4bb2)

- **Priorität:** 3.5 + 3.11 (P1)
- **Datei:** `services/document_indexing.py`; `backend/sql/ai_rag_improvements.sql`
- **Funktion:** `index_document`
- **Zeile:** 246, 257; SQL 31–42
- **Status:** bestätigt lokal³

**Schwachstelle:** Status `Partial` verletzt den DB-Constraint: Dokument `Failed`, 0 Chunks

³ Nachgewiesen mit dem Schema aus den Repo-SQL-Dateien. Ob es produktiv angewendet ist: n. v. Mit dem Schema nur aus `scripts/migrate.py` wird `Partial` korrekt gespeichert.

**Lösungsvorschlag:**
- **Schema:** `Partial` im Constraint zulassen. Nur einen Migrationsweg verwenden und das Produktivschema prüfen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-03: signierte E-Mail (Status `Partial`) | Chunks gespeichert | `CheckViolation` → `Failed`, 0 Chunks ✘ |

## 3.6

**Status: fixed in code** (commit d4a7cea)

- **Priorität:** 3.6 ist in 1.6 enthalten
- **Datei:** `services/document_indexing.py`
- **Funktion:** `index_document`
- **Zeile:** 228–257
- **Status:** bestätigt

**Schwachstelle:** NUL-Zeichen (Folge von 1.6) lassen das ganze Dokument scheitern

**Lösungsvorschlag:** –

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-04: UTF-16-Anhang | gespeichert | NUL-Fehler → `Failed`, 0 Chunks ✘ |

## 3.7

- **Priorität:** 3.7 (P2)
- **Datei:** `services/management_summary.py`; `routes/ai.py`
- **Funktion:** `_clean_result`; `_create_management_summary_record`
- **Zeile:** 135–139; 948–971
- **Status:** bestätigt, LLM-Mock

**Schwachstelle:** Fakten werden auf 6 gekürzt; Quellen hängen am falschen Fakt

**Lösungsvorschlag:**
- **KI-Felder:** Länge prüfen bzw. kürzen. Fakten nicht still kürzen und Zitate neu zuordnen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-07: 8 Fakten, davon einer leer (LLM-Mock) | 7 Fakten, Quellen korrekt | 6 Fakten, Quelle beim falschen Fakt ✘ |

## 3.8

**Status: fixed in code** (commit 1090700)

- **Priorität:** 3.8 (P1)
- **Datei:** `models.py`; `routes/ai.py`
- **Funktion:** `CaseAISummary`
- **Zeile:** 527; 1025
- **Status:** bestätigt, LLM-Mock

**Schwachstelle:** KI-Wert mit mehr als 200 Zeichen (`responsible_role`) verwirft die ganze Zusammenfassung

**Lösungsvorschlag:**
- **KI-Felder:** Länge prüfen bzw. kürzen. Fakten nicht still kürzen und Zitate neu zuordnen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-08/09: Rolle > 200 Zeichen bzw. bestätigter Vorschlag (LLM-Mock) | gespeichert | HTTP 500, nichts gespeichert ✘ |

## 3.9

**Status: fixed in code (option A: stale references marked, not kept)** (commit 396addf)

- **Priorität:** 3.9 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `index_document`
- **Zeile:** 224–226
- **Status:** bestätigt

**Schwachstelle:** Re-Indexierung macht Quellverweise ungültig

**Lösungsvorschlag:**
- **Chunks und Warnungen:** Chunks versionieren oder Verweise aktualisieren. Warnungen strukturiert speichern.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-10/12: Re-Indexierung bzw. 300 Warnungen | Verweise gültig bzw. Liste vollständig | 3 von 3 Verweisen ungültig bzw. 56 von 300 Warnungen gespeichert ✘ |

## 3.10

- **Priorität:** 3.10 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `index_document`
- **Zeile:** 250
- **Status:** bestätigt

**Schwachstelle:** Warnliste wird auf 4.000 Zeichen gekürzt

**Lösungsvorschlag:**
- **Chunks und Warnungen:** Chunks versionieren oder Verweise aktualisieren. Warnungen strukturiert speichern.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-10/12: Re-Indexierung bzw. 300 Warnungen | Verweise gültig bzw. Liste vollständig | 3 von 3 Verweisen ungültig bzw. 56 von 300 Warnungen gespeichert ✘ |

## 3.11

**Status: fixed in code** (commit e8b4bb2)

- **Priorität:** 3.5 + 3.11 (P1)
- **Datei:** `models.py`; `backend/sql/ai_rag.sql`
- **Funktion:** `DocumentChunk`
- **Zeile:** 347–365; 27
- **Status:** bestätigt

**Schwachstelle:** ORM-Modell und SQL-Skripte weichen ab (Unique-Constraint)

**Lösungsvorschlag:**
- **Schema:** `Partial` im Constraint zulassen. Nur einen Migrationsweg verwenden und das Produktivschema prüfen.

**Testvalidierung:** –

## Aufwand und weitere Testvalidierung zu Frage 3

**Geschätzter Umsetzungsaufwand (vorläufig, in h; 3.6 ist in 1.6 enthalten):**

| Maßnahme (Priorität) | 3.1–3.4 (P1) | 3.5 + 3.11 (P1) | 3.7 (P2) | 3.8 (P1) | 3.9 (P2) | 3.10 (P2) | Summe |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Aufwand (h) | 3–5 | 5–7 | 1,5–2 | 1–1,5 | 3–4 | 1,5–2 | **15–21,5** |

**Praktische Testvalidierung** (lokale Postgres-DB, Endpunkte über FastAPI-TestClient):

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q3-01/02: PDF mit 30 Seiten, E-Mail mit Anhängen | vollständig, `Ready` | 30 von 30 Chunks, Metadaten und Herkunft korrekt ✔ |

# 4. Können bei der Verarbeitung Informationen verloren gehen oder unbemerkt Fehler auftreten?

**Ergebnis der Prüfung:** Ja.
- **Verlust ohne Warnung:** 14 Testfälle zeigen Verlust oder Verfälschung ohne Warnung (Befunde 1.1–1.7, 2.1–2.3, 2.6 und 2.9, hier nicht erneut gezählt).
- **Status:** Dokumente können dauerhaft hängen bleiben, „Wiederholen“ wirkt nicht, parallele Verarbeitung verfälscht Daten oder Status.

**Konkrete Schwachstellen:**

## 4.1

**Status: fixed in code** (commit a210533)

- **Priorität:** 4.1 (P1)
- **Datei:** `backend/scripts/document_worker.py`
- **Funktion:** `run_once`
- **Zeile:** 97–98
- **Status:** bestätigt

**Schwachstelle:** „Verarbeitung wiederholen“ wirkt bei `Partial` nicht

**Lösungsvorschlag:**
- **Wiederholung:** „Wiederholen“ erzwingt eine Neuverarbeitung.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q4-01: Wiederholung bei `Partial` | Neuextraktion | 0 Downloads, Job auf `Ready` ✘ |

## 4.2

**Status: fixed in code** (commit a210533)

- **Priorität:** 4.2 (P1)
- **Datei:** `services/document_jobs.py`; `routes/documents.py`
- **Funktion:** `claim`; `process_document`
- **Zeile:** 56–75; 759–760
- **Status:** bestätigt

**Schwachstelle:** Nach Abbruch im letzten Versuch bleibt das Dokument dauerhaft auf „Extracting“

**Lösungsvorschlag:**
- **Abgelaufene Lease:** Das Dokument auf `Failed` setzen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q4-02: Lease nach letztem Versuch abgelaufen | Dokument `Failed` | Dokument bleibt auf „Extracting“, `/process` liefert 409 ✘ |

## 4.3

**Status: fixed in code** (commit d4d7db5)

- **Priorität:** 4.3 (P2)
- **Datei:** `services/document_jobs.py`
- **Funktion:** `finish`
- **Zeile:** 134–142
- **Status:** bestätigt, Sim. OCR-Mock

**Schwachstelle:** Dauerhafte Fehler werden dreimal wiederholt (inkl. OCR)

**Lösungsvorschlag:**
- **Fehlerarten:** Dauerhafte Fehler nicht wiederholen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q4-03: Scan ohne Text (Sim. OCR-Mock) | keine Wiederholung | 3 Läufe, 3 OCR-Aufrufe ✘ |

## 4.4

**Status: fixed in code** (commit 565d40c)

- **Priorität:** 4.4 (P1)
- **Datei:** `routes/documents.py`
- **Funktion:** `process_document`
- **Zeile:** 761–762
- **Status:** bestätigt

**Schwachstelle:** `/process` ohne Queue und Sperre: doppelte Chunks bzw. falscher Status

**Lösungsvorschlag:**
- **`/process`:** Nur über die Queue oder mit Sperre ausführen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q4-04/05: 2 parallele Indexierungen | 30 Chunks, `Ready` | 60 Chunks bzw. 30 Chunks mit Status `Failed` ✘ |

## 4.5

**Status: fixed in code** (commit d4d7db5)

- **Priorität:** 4.5 (P2)
- **Datei:** `services/ai_provider.py`
- **Funktion:** `structured_parse`
- **Zeile:** 70–75
- **Status:** Sim. OCR-Mock

**Schwachstelle:** Unvollständige KI-Antworten (`incomplete`) werden nicht erkannt

**Lösungsvorschlag:**
- **KI-Antworten:** Zentral auf `incomplete` prüfen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q4-06: Antwort `incomplete` (Sim. OCR-Mock) | Warnung | akzeptiert, Seiten fehlen ✘ |

## 4.6

- **Priorität:** 4.6 (P2)
- **Datei:** `services/issue_consolidation.py`⁴
- **Funktion:** `consolidate_issues`
- **Zeile:** 17–19
- **Status:** bestätigt

**Schwachstelle:** Aussagen mit ungültiger Quelle werden ohne Hinweis verworfen

⁴ Neue, noch nicht versionierte Datei.

**Lösungsvorschlag:**
- **Verworfene Aussagen:** Ausweisen.

**Testvalidierung:**

| Test | Erwartet | Tatsächlich |
| --- | --- | --- |
| Q4-07: falsche Quellen-ID | als unbelegt ausgewiesen | entfällt ohne Hinweis ✘ |

## 4.7

**Status: fixed in code** (commit d96e925)

- **Priorität:** 4.7/4.8 (P1)
- **Datei:** `routes/documents.py`; `routes/ai.py`
- **Funktion:** `confirm_document_case_route`; `approve_suggestion`
- **Zeile:** 1036–1037; 717–726
- **Status:** Risiko

**Schwachstelle:** Ausnahmen werden verschluckt oder nur geloggt

**Lösungsvorschlag:**
- **Fehlerbehandlung:** Fehler loggen und im Status anzeigen, ohne Debug-Details an den Client.

**Testvalidierung:** –

## 4.8

**Status: fixed in code** (commit 1090700)

- **Priorität:** 4.7/4.8 (P1)
- **Datei:** `routes/ai.py`
- **Funktion:** `create_management_summary`
- **Zeile:** 1078–1083
- **Status:** bestätigt

**Schwachstelle:** Interne Fehlerdetails gehen an den Client

**Lösungsvorschlag:**
- **Fehlerbehandlung:** Fehler loggen und im Status anzeigen, ohne Debug-Details an den Client.

**Testvalidierung:** –

## Aufwand zu Frage 4

**Geschätzter Umsetzungsaufwand (vorläufig, in h):**

| Maßnahme (Priorität) | 4.1 (P1) | 4.2 (P1) | 4.3 (P2) | 4.4 (P1) | 4.5 (P2) | 4.6 (P2) | 4.7/4.8 (P1) | Summe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Aufwand (h) | 1,5–2 | 2–3 | 1–2 | 1,5–2 | 1 | 1 | 1–1,5 | **9–12,5** |

# 5. Welche technischen Ursachen bestehen für die teilweise langen Verarbeitungszeiten?

**Ergebnis der Prüfung:**
- **Lokal gemessen:** Die Rechenzeit ist kein Engpass. Extraktion und Chunking brauchen 0,04 s (10 Seiten) bis 4,2 s (1.000 Seiten), die Indexierung von 300 Seiten mit DB 3,3 s.
- **Für die Produktion vermutet (nicht gemessen):** Die langen Zeiten folgen aus dem Code: serielle Verarbeitung, große Einzelaufrufe an die KI, lange Timeouts und Retries, sequenzielle Abläufe im Frontend.
- **Nicht gemessen:** Reale Latenzen von OpenAI und Supabase.

**Konkrete Schwachstellen** (vermutete Engpässe in Produktion):

## 5.1

- **Priorität:** 5.1/5.2 (P3)
- **Datei:** `backend/scripts/document_worker.py`
- **Funktion:** `main`
- **Zeile:** 176–196
- **Status:** Risiko

**Ursache:** Nur 1 Worker, 1 Job gleichzeitig, Abfrage alle 10 s

**Lösungsvorschlag:**
- **Backend:** Mehrere Worker, Routing als eigener Job; OCR nur für Seiten ohne Text, parallel; Timeouts und Retries explizit setzen; Connection-Pool.

## 5.2

- **Priorität:** 5.1/5.2 (P3)
- **Datei:** `backend/scripts/document_worker.py`
- **Funktion:** `run_once`
- **Zeile:** 92–163
- **Status:** Risiko

**Ursache:** Download, Extraktion, Embedding und Routing (LLM) laufen pro Job nacheinander

**Lösungsvorschlag:**
- **Backend:** Mehrere Worker, Routing als eigener Job; OCR nur für Seiten ohne Text, parallel; Timeouts und Retries explizit setzen; Connection-Pool.

## 5.3

- **Priorität:** 5.3 (P3)
- **Datei:** `services/pdf_vision.py`
- **Funktion:** `extract_scanned_pdf_with_openai`
- **Zeile:** 53–89
- **Status:** gezählt, Sim. OCR-Mock

**Ursache:** OCR verarbeitet das ganze PDF in einem einzigen Aufruf

**Lösungsvorschlag:**
- **Backend:** Mehrere Worker, Routing als eigener Job; OCR nur für Seiten ohne Text, parallel; Timeouts und Retries explizit setzen; Connection-Pool.

## 5.4

**Status: addressed with 4.3** (d4d7db5): retries and backoff kept, shorter lease deferred, see docs/plan.md

- **Priorität:** 5.4/5.5 (P2)
- **Datei:** `services/document_jobs.py`
- **Funktion:** `claim`; `finish`
- **Zeile:** 8–9, 140–142
- **Status:** gezählt

**Ursache:** 3 Versuche mit 2 bzw. 4 min Backoff; Lease von 30 min

**Lösungsvorschlag:**
- **Backend:** Mehrere Worker, Routing als eigener Job; OCR nur für Seiten ohne Text, parallel; Timeouts und Retries explizit setzen; Connection-Pool.

## 5.5

**Status: fixed in code** (commit d4d7db5)

- **Priorität:** 5.4/5.5 (P2)
- **Datei:** `services/ai_provider.py`
- **Funktion:** `OpenAIProvider.__init__`
- **Zeile:** 43
- **Status:** Risiko

**Ursache:** OpenAI-Client ohne Timeout: SDK-Standard 600 s, 2 Retries

**Lösungsvorschlag:**
- **Backend:** Mehrere Worker, Routing als eigener Job; OCR nur für Seiten ohne Text, parallel; Timeouts und Retries explizit setzen; Connection-Pool.

## 5.6

**Status: fixed in code** (commit 0a6494e)

- **Priorität:** 5.6 (P2)
- **Datei:** `services/document_indexing.py`
- **Funktion:** `index_document`
- **Zeile:** 222
- **Status:** gezählt

**Ursache:** Ein einziger Embedding-Request für alle Chunks: 358.000 Token bei 300 Seiten, Limit laut OpenAI-Doku n. v.

**Lösungsvorschlag:**
- **Embeddings und Suche:** Embeddings in Batches senden, Abfragen bündeln, Vektorsuche so umbauen, dass der Index genutzt wird.

## 5.7

- **Priorität:** 5.7 (P3)
- **Datei:** `services/retrieval.py`
- **Funktion:** `retrieve_chunks`
- **Zeile:** 78–131
- **Status:** bestätigt lokal

**Ursache:** Vektorsuche nutzt den HNSW-Index nicht (Vollscan)

**Lösungsvorschlag:**
- **Embeddings und Suche:** Embeddings in Batches senden, Abfragen bündeln, Vektorsuche so umbauen, dass der Index genutzt wird.

## 5.8

- **Priorität:** 5.8 (P3)
- **Datei:** `services/case_qa.py`; `routes/ai.py`
- **Funktion:** `retrieve_case_evidence`; `_create_management_summary_record`
- **Zeile:** 61–164; 838–848
- **Status:** gezählt

**Ursache:** Embeddings und Suchabfragen laufen sequenziell (1 + N Abfragen)

**Lösungsvorschlag:**
- **Embeddings und Suche:** Embeddings in Batches senden, Abfragen bündeln, Vektorsuche so umbauen, dass der Index genutzt wird.

## 5.9

- **Priorität:** 5.9 (P3)
- **Datei:** `database.py`
- **Funktion:** –
- **Zeile:** 68–76
- **Status:** gezählt, Risiko

**Ursache:** Neue TLS-Verbindung pro Session (NullPool)

**Lösungsvorschlag:**
- **Backend:** Mehrere Worker, Routing als eigener Job; OCR nur für Seiten ohne Text, parallel; Timeouts und Retries explizit setzen; Connection-Pool.

## 5.10

- **Priorität:** 5.10–5.12 (P3)
- **Datei:** `Fronted/src/components/case-detail/KITab.tsx`
- **Funktion:** `generateSummary`
- **Zeile:** 246–257
- **Status:** Risiko

**Ursache:** Frontend verarbeitet Dokumente nacheinander (bis 120 s je Aufruf)

**Lösungsvorschlag:**
- **Frontend und Messung:** Queue nutzen, Status per Polling oder SSE aktualisieren; Laufzeiten je Phase messen.

## 5.11

- **Priorität:** 5.10–5.12 (P3)
- **Datei:** `Fronted/src/pages/DocumentsPage.tsx`
- **Funktion:** `loadData`
- **Zeile:** 207–244
- **Status:** Risiko

**Ursache:** Kein Status-Polling; Fortschritt erst nach manuellem Reload sichtbar

**Lösungsvorschlag:**
- **Frontend und Messung:** Queue nutzen, Status per Polling oder SSE aktualisieren; Laufzeiten je Phase messen.

## 5.12

- **Priorität:** 5.10–5.12 (P3)
- **Datei:** `routes/documents.py`
- **Funktion:** `process_document`
- **Zeile:** 761–762
- **Status:** Risiko

**Ursache:** Indexierung synchron im Request, parallel zum Worker

**Lösungsvorschlag:**
- **Frontend und Messung:** Queue nutzen, Status per Polling oder SSE aktualisieren; Laufzeiten je Phase messen.

## Aufwand und Testvalidierung zu Frage 5

**Geschätzter Umsetzungsaufwand (vorläufig, in h):**

| Maßnahme (Priorität) | 5.1/5.2 (P3) | 5.3 (P3) | 5.4/5.5 (P2) | 5.6 (P2) | 5.7 (P3) | 5.8 (P3) | 5.9 (P3) | 5.10–5.12 (P3) | Monitoring (P2) | Summe |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Aufwand (h) | 2–3 | 2–3 | 1 | 1–2 | 3–4,5 | 3,5–5 | 1,5 | 4–6 | 3–4 | **21–30** |

**Praktische Testvalidierung:**

| Art | Messung / Test → Ergebnis |
| --- | --- |
| **lokal gemessen** | Extraktion + Chunking, PDF mit 10 / 100 / 300 / 1.000 Seiten → 0,04 / 0,37 / 1,04 / 4,21 s · Indexierung inkl. DB, 100 / 300 Seiten → 1,18 / 3,32 s · EXPLAIN der Vektorsuche → kein HNSW-Index-Scan (einfache KNN-Abfrage nutzt den Index) |
| **gezählt (Mocks)** | DB-Verbindungen pro Worker-Job → 7 · Embedding-Requests pro Dokument → 1 (300 Seiten: 600 Inputs, 357.734 Token) · Management-Zusammenfassung mit 10 Dokumenten → 11 Vektorabfragen · Assistent → 3–5 sequenzielle Embeddings |
| **nicht gemessen** | Latenzen von KI und Storage, Produktionsplan der DB, Wirkung von 5.1, 5.2, 5.5 und 5.9 bis 5.12 → n. v. |

# Repository-Zustand und Bestätigung

**SHA-256-Vergleich** (`00_hashes/compare.txt`, Abschlusskontrolle `after_qc.json`): Das Anwendungs-Repository `C:\Case_flow\Case_flow` ist vorher und nachher identisch (HEAD, `git status`, `git diff HEAD`, alle 230 Dateien, `backend/.env`). Keine Commits, kein Reset; bestehende lokale Änderungen und nicht versionierte Dateien unverändert.

**Abweichung im übergeordneten Ordner (keine Anwendungsdatei):** `C:\Case_flow\Case_flow.zip` war vorher vorhanden (14:28 Uhr, 44.546.313 Bytes) und ist nachher nicht vorhanden. Im Papierkorb liegen Einträge mit Ursprung `C:\Case_flow` und identischer Größe, gelöscht um 14:50 und 14:52 Uhr (Hash nicht geprüft). **Ursache nicht festgestellt.** Die Audit-Werkzeuge haben auf `C:\Case_flow` nur lesend zugegriffen (git, Hash-Berechnung, Kopie von `backend` und `Fronted` als Quelle); Details in `00_hashes/zip_hinweis.txt`.

**Bestätigung: Der bestehende CaseFlow-Anwendungscode ist unverändert geblieben.**
