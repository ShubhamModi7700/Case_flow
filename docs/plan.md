# CaseFlow: UX simulation V5.2 vs. current application

Needed next from outside the team: a staging environment with its own database and keys, separate from production; anonymised real sample files (mixed and scanned PDFs, a 300-page scan, Outlook `.eml` and `.msg`, DOCX and XLSX) for the staging checks and for the open P2 findings 2.5, 2.9 and 2.10; and answers to the open decisions (section "Decisions and support needed").

The target image can be reached by rebuilding the frontend shell and regrouping existing functions; no backend rewrite is needed. Of the 15 product views in the simulation, 1 can be reused as it is, 11 are adaptations of existing components, and 3 are new. Four code findings must be fixed before the first screens, because the new home page would otherwise show rankings and dates that cannot be trusted.

## Status on 30 November

All 19 critical (P1) findings from the technical audit are fixed in code on branch `fix/audit-p1`. Pages 1–4 of the UX simulation are done in code on `ux-v52-foundations`. From phase 2, the Sachverhalt tab (p. 5), the Was ist zu tun? tab (p. 6), the Risiken & Widersprüche tab (p. 7) and the Dokumente tab (p. 8) are done in code (sections "Sachverhalt tab", "Was ist zu tun? tab", "Risiken & Widersprüche tab" and "Dokumente tab"); Sachverhalt and Was ist zu tun? were compared with p. 5 and p. 6 on 1 December, Risiken & Widersprüche and Dokumente with p. 7 and p. 8 the same day (backend 602, frontend 375 passing). Six display defects found on real data (case CF-0007) followed on 1 December, frontend only (section "Fixes from real data (CF-0007)"; frontend 382 passing). After phase 2, unused code was removed on 1 December, among it the two old multipart upload endpoints (section "Unused code after phase 2: removed"; backend 604, frontend 384 passing). Starting a case analysis now needs edit rights on the case. The P2 findings are fixed in code on `fix/audit-p2`, except 2.5, 2.9 and 2.10, which need real sample files. The monitoring backend is done; its interface followed on 1 December, frontend only: Einstellungen now has the sections Benutzer and Dokumentverarbeitung (section "Monitoring of document processing"). The same day, every page under the sidebar got a maximum width of 1440 px and long running texts a readable line length (section "Navigation shell and design tokens"; frontend 386 → 423 passing, backend unchanged). Log privacy and the worker image are done. On 2 December the backend of Schriftsatz prüfen (p. 9) followed: a real review of the user's draft against the case file and a strategy, stored in the new table `draft_reviews`, and a document role so that a draft is never case evidence (section "Schriftsatz prüfen tab"; backend 617 → 673 passing, frontend unchanged; its two SQL files were applied in production on 3 December). Also on 2 December the Dokumente page (`/documents`, no simulation page) took the design of Alle Vorgänge: quick-filter chips with counts instead of KPI tiles, compact rows, search and filters in the URL, preview and download in the rows, German error texts only (section "Dokumente page"; frontend 423 → 451 passing, backend unchanged at 673). Also on 2 December the frontend of Schriftsatz prüfen followed: the case tab "Schriftsatz prüfen" after Dokumente in the p. 9 layout, with a start panel for editors and the draft excerpt beside the review points (section "Schriftsatz prüfen tab", "Frontend (session 2)"; frontend 451 → 493 passing, backend unchanged at 673). Also on 2 December, frontend only: on the case page only a failed case request blocks the page; failed tasks, documents or timeline show a German note with "Erneut versuchen" in the views that need them, and Meine Fälle lost its status-code texts (section "Case page: load failures"; frontend 493 → 517 passing, backend unchanged at 673). On 3 December `main` (commit 342a7a3) was deployed to production (section "Deployment on 3 December"). Also on 3 December the KI-Chat got readable source markers (`[5, 8, 9, 12]` instead of `58912`, also when copied) and a searchable list "Frühere Fragen"; the chat GET now returns `created_at` (section "KI-Chat: source markers and Frühere Fragen"; backend 916 → 918, frontend 649 → 662 passing). Also on 3 December the KI-Chat got conversations ("Gespräche"): a list with search, "Neues Gespräch", and deleting one conversation at a time; follow-up context comes only from the open conversation. This needs the new SQL file `sql/chat_conversations.sql` before the deploy (section "KI-Chat: Gespräche"; backend 946 → 976, frontend 677 → 691 passing). Also on 3 December the phase 3 cleanup: "Schriftsatzvorbereitung" and "Fallbericht erstellen" were removed from the KI-Assistent tab, frontend and backend, and the tab is now "KI-Chat" (`/ki-chat`, old links to `/ki-assistent` redirect); the chat itself is unchanged (section "Phase 3 cleanup: KI-Assistent → KI-Chat"; backend 978 → 979, frontend 691 → 695 passing). On 4 December the automatic analysis after upload followed. The worker analyses each new case document once per text version and refreshes the case once after the last document of a batch (Sachverhalt/Risiken and a Pending management summary). Everything stays a suggestion. The case header and Dokumente show the state, and a failed analysis has "Erneut analysieren". No schema change (section "Automatische Analyse nach Upload"; backend 982 → 997, frontend 695 → 709 passing). On 8 December login attempt limiting followed (step 31): 5 failed attempts per email or 200 per IP within 15 minutes block further attempts for 15 minutes with 429 and a German text. This needs the new SQL file `sql/login_throttles.sql` before the deploy (section "Login attempt limiting (step 31, done in code on 8 December)"; backend 1115 → 1135, frontend 764 → 768 passing). The automated tests still use stand-ins for the database, OpenAI and storage; the staging checks below have not run.

## Deployment on 3 December

- **What was deployed:** commit 342a7a3 from `main`, via GitHub to Vercel.
- **SQL applied before and after the deploy,** in this order: `sql/document_role.sql`, `sql/draft_reviews.sql`, `sql/draft_generations.sql`. All three are now applied in production.
- **Incident:** the backend did not start. `DATABASE_URL` began with `postgresql://`, so SQLAlchemy loaded psycopg2, which is not installed (the backend installs psycopg 3 only, `psycopg[binary]`). Fix: an Instant Rollback in Vercel, then the prefix changed to `postgresql+psycopg://`, then a redeploy, after which the backend started. `backend/.env.example` now says this next to `DATABASE_URL`; a startup check is in "Open follow-ups from the audit work".
- **Schema check afterwards:** `assistant_chat_messages` and every table and column of the models exist in production.
- **Open:** the production Supabase project contains two saved queries in the SQL editor, "recommended_action.sql" and "Security", that are not in `backend/sql`. Their content and whether they were run are unknown. Document them (content, whether applied, and what they change) before a staging database is built, so that staging matches production (`docs/staging_setup.md`, open question 6).

| Audit package | Findings | Status |
| --- | --- | --- |
| A. AI endpoints | 3.1–3.4, 3.8, 4.7, 4.8 | Fixed in code |
| B. Schema | 3.5, 3.11 | Fixed in code; 3.5 also corrected in production |
| C. Job and status logic | 4.1, 4.2, 4.4 | Fixed in code |
| D. PDF extraction | 1.1, 1.9, plus 1.2 and 1.3 from P2 | Fixed in code |
| E. Email core and encoding | 1.6, 2.1–2.4, 3.6, plus 2.6, 2.7 and 2.8 from P2 | Fixed in code |

On 27 November, five findings from audit package H (AI client and robustness, P2) followed on branch `fix/audit-p2`:

- 4.3 (d4d7db5): only transient failures are retried; a permanent failure fails the job at once.
- 4.5 (d4d7db5): incomplete AI answers are rejected instead of accepted.
- 5.5 (d4d7db5): explicit timeout and retries per call type: OCR 300 s and 1 retry, analysis 120 s and 1, embeddings 60 s and 2; each can be changed in `.env`.
- 5.6 (0a6494e): embeddings are sent in batches of at most 2,048 inputs and 250,000 tokens.
- 5.4: addressed with 4.3 (d4d7db5). The three attempts with 2- and 4-minute backoff are kept, now for transient failures only, and the 30-minute lease is unchanged. A shorter lease is deferred until the 300-page staging check shows how long the longest job runs.

Three P2 findings on document extraction followed, also on `fix/audit-p2`:

- 1.4 (d316ed6): DOCX is read in document order, including headers and footers, nested tables, content controls, tracked insertions, text boxes, comments and footnotes; tables stay at their place in the text.
- 1.5 (d316ed6): XLSX keeps the formula text when no value is stored, reads comments and applies number and date formats.
- 1.7 (d316ed6): the tiktoken fallback is logged as a warning.

Three P2 findings on warnings and sources, also on `fix/audit-p2`:

- 3.10 and 4.6 (d9a1720): every warning is kept, and AI statements without a valid source are reported. The Dokumente page and the case tab Dokumente show the Verarbeitungswarnungen of `Partial` documents (92ae9fa).
- 3.7 (ddac833): all facts are kept, each source stays with its fact, and invalid references are reported.

One further P2 finding followed on `fix/audit-p2`:

- 1.8a (04249d9): the document analysis records which chunks it used (fixed chunks, extra chunks from the vector search, pages), and the KI-Prüfung card shows this coverage, with a warning when not the whole document was analysed. 1.8b (map-reduce over all chunks, P3) stays open.

The audit's monitoring proposal followed on `fix/audit-p2`:

- Monitoring (97e1a4e): backend in code (phase log lines, `GET /monitoring/document-processing`); interface open. Details in "Monitoring of document processing".

One P2 finding on stored source references followed:

- 3.9, option A (396addf): re-indexing a document still gives its chunks new ids, and stored references to the old ids are kept. They are no longer shown as valid sources. Wherever such a reference is shown, it reads "Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet (Dateiname)", without page or date; if the document was deleted, "… – Dokument wurde gelöscht". Re-indexing and the schema are unchanged. Whether to keep chunk ids (option B) or old chunk versions (option C) is in the decision list.

| Stored chunk ids | Shown | Handling |
| --- | --- | --- |
| `ai_document_suggestions.relevant_chunk_ids` | KI-Prüfung, card "RAG-Quellen" | API returns only existing ids in `relevant_chunk_ids`, missing ones in `unavailable_chunk_ids`; the card counts only existing sections and adds the note with the number of missing ones (no file name: these ids carry no document) |
| `case_ai_summaries.document_fact_sources` | KI-Prüfung facts, Fallübersicht "Belege zum Fallkontext", Was ist zu tun? facts | Each missing source is marked (`source_unavailable`, `unavailable_reason`) without page, date, sender and section; note with file name; no "Dokument öffnen" |
| `case_ai_summaries.relevant_chunk_ids` | not shown | Split as for suggestions |
| `case_intelligence_snapshots.sources_json` | Sachverhalt, Risiken & Widersprüche: Quellen, Belege (until the phase 3 cleanup also the unused KI-Assistent view) | Marked as above |
| `assistant_chat_messages.response_json.sources` | Chat history | Marked as above |
| `ai_document_suggestions.raw_response`, `ai_queries.output_json`, `ai_query_sources.chunk_id` | not returned by the API | Unchanged (audit records) |

- **Check in the API response, not in the frontend.** Only the database knows which chunks exist; the frontend has no chunk lookup and would need a new endpoint and extra requests. One check (`services/chunk_references.py`) covers every screen and any later client, and a missing source leaves the API without page or date, so no client can show it as valid. The check runs on read and writes nothing back: the stored rows stay as they are, which keeps options B and C open. It costs two queries per response, whatever the number of entries. A reference counts as valid only if its chunk exists and, where the reference names a document, belongs to that document.
- Fresh answers from the assistant (question, chat message) are not checked; they are built from the chunks that exist at that moment.
- Tests: `tests/test_chunk_references_after_reindex.py` (9; indexes and re-indexes with the real `index_document` on SQLite; 7 fail on the old code, the other 2 check that reading changes no stored row and that the query count does not grow), `tests/UnavailableSources.test.tsx` (5, all fail on the old code). Backend 548 → 557 passing, frontend 152 → 157, type check clean.

The follow-up on older log lines with personal data followed (b19c6f5):

- Log privacy: no backend log line writes a file name, storage path, attachment name, warning or note text, sheet title, exception message or document text any more. Caught exceptions are logged by type, category and code location. Stored data, user-facing texts and processing are unchanged. Details and the full list in "Log lines without personal data". Backend 557 → 577 passing.

The worker image followed (0ccbd6f):

- Worker image: the tiktoken encoding is loaded at build time, so the container never downloads it; indirect dependencies are pinned in `backend/constraints.txt`, which the Dockerfile installs with; pytest is only in `requirements-dev.txt`. Tests: `tests/test_build_files.py` (3). Backend 577 → 580 passing.

Every fix has a regression test that fails on the old code. During the P1 fixes, backend tests went from 194 to 355 and frontend tests from 20 to 26. On 30 November, on `fix/audit-p2`: backend 580 passing, frontend 157 passing.

Four things were done that the audit did not list:

- Test runs no longer load the production keys and database address.
- Documents with status `Partial` now take part in the case analysis and are marked as incomplete there. Before, they would have been left out without notice.
- Harmless events (a signature logo skipped) are recorded as notes and no longer change a document's status. Only real warnings set `Partial`.
- The database host is no longer written to the server log at start-up.

One finding was confirmed in production. The status check on the `documents` table did not allow `Partial`, so any document processed with a warning would have failed and lost its content (finding 3.5). The constraint was corrected on 26 November. All 154 documents were `Ready` at that time; none had been affected.

One product decision was taken: the unfinished "new facts / proposed tasks" feature behind findings 3.2–3.4 was removed, not built. Nothing in the database, the AI prompts or the interface used it.

Two effects users will notice after deployment: every existing case analysis shows "Veraltet" once and needs a refresh, and a document that is busy now answers "Das Dokument wird bereits verarbeitet" where it used to be processed twice.

## Matching: simulation against the existing application

Most of what the simulation shows already exists as a function; it sits in a different place, mainly inside the KI-Assistent tab. The work is regrouping and re-laying out, not building new intelligence.

| Simulation view (PDF page) | Existing basis in the code | Verdict | Work required |
| --- | --- | --- | --- |
| Navigation shell: sidebar, top bar, search field (all pages) | `ApplicationLayout` in `App.tsx` | Adapt | **Done in code (frontend).** New sidebar entries, top bar, blue design tokens instead of slate. Details in "Navigation shell and design tokens" below. |
| Heute wichtig (p. 1) | `Dashboard.tsx`, `DashboardWorklist.tsx`, `GET /dashboard/worklist` | Adapt | **Done in code (frontend).** `/` is now `pages/TodayPage.tsx` on `GET /dashboard/today`: one row per case, no KPI cards, no worklist. Rows shown: every case classified Hoch, and at least three rows. The page requests `limit=100` (the API maximum); the API sorts by Einstufung first, so all Hoch cases lead and the page cuts after the last Hoch case or after row 3, whichever is later. With more than 100 Hoch cases the rest is only reachable via "Alle M anzeigen" (a backend filter by class would fix that). Dates and "heute / morgen / überfällig" use `today` from the API; only the greeting reads the clock (hour in Europe/Berlin). "Unterlagen hinzufügen" links to `/documents?upload=1` and is shown to Manager and User, the roles that can upload. The cards show no case number (p. 1 has none; removed on 30 November). The Einstufung dot uses the common colour scheme (see Alle Vorgänge). Real data (next steps of 10+ lines, long company names), 30 November, all in `pages/TodayPage.tsx`: since the last pass on 30 November, as on p. 1, title, next step and the middle column ("Frist überfällig · 18.08.2026") are one line each with an ellipsis, the full text in a `title` attribute. The reasons ("Hoch: Frist morgen · …") are no longer shown: they are the `title` of the middle line (without reasons, the line itself) and hidden text for screen readers (`sr-only`). Small line "Heute wichtig / Stand: dd.mm.yyyy" (API `today`) above the greeting; "Wählen Sie einen Vorgang aus oder öffnen Sie die Liste aller Fälle." below the subline (only with open cases). Layers icon on "N weitere Vorgänge vorhanden", folder icon on "Unterlagen hinzufügen" (`components/shell/ShellIcons.tsx`). An answer that is not valid data (e.g. an HTML page with status 200) is checked by `isDashboardTodayData` and shows the error box "Heute wichtig konnte nicht geladen werden." instead of "undefined offene Fälle". Ranking, cut rule and data shown unchanged. Visual pass against p. 1, 30 November (sizes measured in `docs/simulation/p01.png`): greeting 40 px (`text-[40px]`, p. 3 keeps the 35 px token), "Wählen Sie …" 15 px, less space before "Heute wichtig", card title 20 px, middle column 15 px and wider (grid 1.1fr : 1fr), buttons 154 × 41 px, "weitere Vorgänge" box lower with a 17 px title, "Mehrfach-Upload" 43 px high, layers and folder icons drawn at the simulation size (32 / 31 px). Kept as real data: the count in the subline. Open: dot colours (decision list). The "Mehr anzeigen" / "Weniger anzeigen" link added earlier on 30 November is removed again; a cut-off step is read in its `title` or on the case page. Rows 2 and later now say "Fall öffnen" instead of "Fallvorschau" (decision list), in the lighter style, and open the full case as before. On 1 December: the visible next-step line (the blue line under the title) is removed from the cards. The next step is now only in the `title` attribute of the card heading ("Firma · Titel – Nächster Schritt: …"; just "Firma · Titel" when the case has no next step, and no "Nächste Maßnahme festlegen" placeholder any more) and in hidden text for screen readers ("Nächster Schritt: …"). The title stays vertically centred next to the dot. **This differs from p. 1 on purpose:** real next steps are long AI paragraphs, not the short phrases of the simulation, and a cut-off paragraph under every title made the list hard to scan. Diese Woche, Alle Vorgänge and the case page still show the step. Also on 1 December: "+ Fall anlegen" at the top right of the header, level with the greeting, in the same style as on Alle Vorgänge, linking to `/cases/new`, for Manager and User only (hidden for Viewer and Shareholder); shown in the "Keine offenen Fälle" state too. The button on Alle Vorgänge stays. Layout not checked in a browser. Tests: `tests/TodayPage.test.tsx` (39). |
| Diese Woche (p. 2) | `next_seven_days_items` from the same endpoint, today a toggle inside the worklist | Adapt | **Done in code (frontend).** `/woche` is now `pages/WeekPage.tsx` on `GET /dashboard/week`. Heading "Nächste 7 Tage", subline "Vorschau ab …" with the API's `today` plus one day, the first day of the API window (today+1 to today+7); the browser clock is not read. One group per date, in date order; each case once, under its earliest date in the window, with title, kind and step of that date (`entry_kind`, `entry_step`, not the case's overall next date), its Einstufung as a label, and a link to the case. The page also sorts and de-duplicates the groups itself, although the API already guarantees both. States: loading, error with "Erneut versuchen", and "Keine Termine in den nächsten 7 Tagen" with a link to Heute wichtig. The simulation's line "Eine unbestätigte Frist wird nicht als gesichert dargestellt." was left out at first, because the data had no "confirmed deadline" status. Since step 25, part 2, it is shown below the list, and each card shows its deadline with "Vorbereitung ab …" and "unbestätigt" (section "Several deadlines per case (step 25)"). The simulation's labels ("Hohe Priorität", "Wiedervorlage", "Geplant") mix classification and date kind; the page shows the Einstufung throughout. Each card shows the case number (CF-0002) in small muted text above the title. Colours (the common scheme, see Alle Vorgänge), card style, date kinds and the error box are shared with Heute wichtig (`components/ranking/rankingDisplay.tsx`). The old dashboard is removed (section "Old dashboard: removed"). Compared with p. 2 on 30 November (section "Diese Woche compared with p. 2"): kicker "Diese Woche / Stand: dd.mm.yyyy" (API `today`), subline "Vorschau ab … · nicht identisch mit der Gesamtliste", the date in a tinted box on each card (the date heading of each group stays for screen readers), larger title and step, and the Einstufung as a wide filled badge in the common colours instead of the label with a dot. Title and step at most 2 lines with an ellipsis, the full text in a `title` attribute. An answer that is not valid data (e.g. an HTML page with status 200) is checked by `isDashboardWeekData` and shows "Diese Woche konnte nicht geladen werden." with "Erneut versuchen". Order, grouping and data shown unchanged. Layout not checked in a browser. Tests: `tests/WeekPage.test.tsx` (26). |
| Alle Vorgänge (p. 3) | `CaseList.tsx`, `GET /cases?sort=priority` | Adapt | **Done in code (frontend).** `/cases` heading "Alle N Vorgänge" ("Alle Vorgänge" while loading) with the kicker "Meine Fälle / Gesamtübersicht", subline with the number of cases shown. Default sort is priority (also after "Zurücksetzen"; unknown `?sort=` values fall back to it). Columns Rang (01, 02 …), Vorgang (case number such as CF-0002 in small muted text above, company · title, next date and its kind below), Nächster Schritt / Termin, Einstufung as a filled badge; the title links to the case, "Öffnen ›" is an extra mouse target from 1280 px. Cases without a rank (completed, archived) show "–" and come last. Real data, 30 November (`pages/CaseList.tsx`): title, date line and next step are one line each with an ellipsis and the full text in a `title` attribute; "Frist heute / morgen" and "überfällig" sit next to the cut step and are never cut; rows are more compact (`py-2`). The default view shows only the list: Alle / Offen / Abgeschlossen, the four Schnellfilter chips, the search box, Status, Risiko, Sortierung and Zurücksetzen sit behind the "Filter" button (closed by default; it shows the number of active filters: each of `search`, `status`, `status_group`, `risk`, `overdue`, `upcoming`, `missing_owner`, `missing_next_action`, `sort` counts once). Handlers and URL parameters are unchanged; the top-bar search still sets `?search=`. The review line and "+ Fall anlegen" stay outside. The banner lists every active filter, now also "Suche: „…“", since the search box is hidden. Overdue and "heute / morgen" use the server's Berlin date from `GET /dashboard/today?limit=1` (no backend change; without it, nothing is marked). A line "N Vorschläge zur Prüfung" from `GET /dashboard/summary` appears only above zero, without a link (see "Old dashboard"). The Einstufung uses one colour scheme on all pages, for the badge here and the dots on Heute wichtig and the badges on Diese Woche: Hoch red, Mittel amber, Im Blick blue, Geplant grey. It is defined once in `components/ranking/rankingDisplay.tsx` (`CLASSIFICATION_COLOURS`). It follows the badges on p. 3; the dots on p. 1 and 2 of the simulation (Mittel blue, Im Blick green) deliberately differ from it. `tests/rankingDisplay.test.tsx` (4) checks that dot and badge match. The columns Status, Risiko and Verantwortlich are no longer shown; the Fallnummer is in the Vorgang column. Visual pass against p. 3, 30 November (sizes measured in `docs/simulation/p03.png`): subline "Erst die Auswahl öffnet eine Fallübersicht. Reihenfolge nach Handlungsbedarf." (16 px; the order note only for the priority sort; the count is in the heading). Thin line above the column headers. Rows without a border, 4 px apart. Title 16 px. The case number opens the date line ("CF-0001 · Frist am 19.11.2026", "Wiedervorlage am …", "Aufgabe am …", 11 px), so a row has two lines. The rows Heute wichtig shows (rank 1–3 and every Hoch case, `TODAY_MIN_ROWS` in `rankingDisplay.tsx`) have a brand rank and a bold title; the others have a grey rank and a regular title. Only the row ranked 01 has a frame and a 4 px brand bar on the left. Badge 13 px with 16 px padding. Display only; order and data unchanged. Layout at 1280 / 1024 px not checked in a browser. Tests: `tests/CaseList.test.tsx` (44). |
| Case header and seven tabs (p. 4–10) | `CaseDetail.tsx`, `TabButton.tsx` | Adapt | **Header and tab bar done in code (frontend); tab contents unchanged.** Header as on p. 4: breadcrumb "Meine Fälle / CF-0001" (link to `/cases`), "Firma · Titel", status badge, department as a small line if set. The risk badge left the header (p. 4 has none; Fallübersicht still shows it). Right side: "KI-Vorschläge prüfen" with the number of pending AI suggestions plus management summaries (from the existing `/ai-suggestions` and `/management-summaries` lists; no number at 0, hidden number if the count fails), "Verlauf anzeigen", "Fall bearbeiten" (`user_can_edit`) and "Fall löschen" (Manager), as before. Tab bar: Fallübersicht, Sachverhalt, Was ist zu tun?, Risiken & Widersprüche, Dokumente, Schriftsatz prüfen, Entwurf erstellen, KI-Chat, without counts. Sachverhalt, Was ist zu tun? and Risiken & Widersprüche followed on 30 November (phase 2); Schriftsatz prüfen followed on 2 December (phase 3), Entwurf erstellen on 3 December (phase 3); KI-Assistent stays as an extra tab, last; since the phase 3 cleanup (3 December) it is the tab "KI-Chat" (`ki-chat`; `ki-assistent` redirects) and contains only the chat. "Was ist zu tun?" shows the approved recommendation and the open tasks as one numbered list (section "Was ist zu tun? tab"). KI-Prüfung (`ki-pruefung`) and Verlauf (`aktivitaeten`) are views without a tab, opened from the header, with "Schließen" back to the tab you came from. Unsaved input: every tab still drops its local input when you leave it. Merging Handlungsempfehlung and Aufgaben means a half-filled task form or task edit is no longer lost when moving between recommendation and tasks; nothing is newly lost. `/aufgaben` lands at the top of "Was ist zu tun?", not at the tasks. KITab (`components/case-detail/KITab.tsx`) now points to the tab „Was ist zu tun?" in the draft hint and the approval notice, no longer to „Handlungsempfehlung" (30 November; test in `tests/KITabGenerateSummary.test.tsx`). On the KI-Prüfung suggestion card, missing text sections now say "Dokument wurde gelöscht" when that is the cause. The API sends only the ids, so `unavailableChunksText` (`components/sources/UnavailableSource.tsx`) infers it in the frontend. A relevant document missing from the case was deleted. A document still there was processed again only if its `processed_at` is later than the suggestion, because re-indexing replaces the chunks and sets `processed_at` in one step. The rules: deleted and none processed again → "gelöscht"; none deleted → "neu verarbeitet"; both possible → "gelöscht oder neu verarbeitet". Tests in `tests/UnavailableSources.test.tsx`. A backend `unavailable_reason` per suggestion would make this exact. Visual pass against p. 4 on 1 December (section "Case page compared with p. 4"): the title is cut to 2 lines with an ellipsis, the full "Firma · Titel" in a `title` attribute; since the CF-0007 fixes the buttons sit at the right of the breadcrumb line and the title has the full width; badges as on p. 4 (status blue); tabs spread over the full width from 1280 px, active tab semibold. Layout not checked in a browser. Tests: `tests/CaseDetailTabs.test.tsx` (40), `tests/caseTabs.test.tsx` (15). |
| Fallübersicht (p. 4) | `OverviewTab.tsx`: signal cards, latest development, approved summary | Adapt | **Done in code (frontend).** Heading "Fallübersicht", then "Fall auf einen Blick" with Status, Nächster Termin (earliest of main deadline, follow-up date and open task due dates, with its kind or task title; "Hauptfrist: …" below when another date comes first), Risiko (the case risk, see below) and Letzte Entwicklung (approved management summary, otherwise the latest approved suggestion), plus "Verantwortlich". Below it, the "Offener Handlungsbedarf" chips as before. Recommendation card: only approved AI content is labelled "Case-Flow-Empfehlung · freigegeben" (approved management summary, otherwise the latest approved suggestion); a next action stored on the case is labelled "Nächste Maßnahme (im Fall hinterlegt)"; without either, "Keine freigegebene Empfehlung" with a link to KI-Prüfung. Pending and rejected suggestions are never shown there. "Begründung anzeigen" and "Belege zum Fallkontext anzeigen (n)" stay on the card; sources show file, page and date, as clause references do not exist. "Zu den nächsten Schritten" and "Nächste Schritte" (up to three open tasks by due date) link to Was ist zu tun? via `caseTabUrl`. Tiles (since 1 December four in one row): Sachverhalt ("Chronologie und Belege", opens `sachverhalt`), Was ist zu tun? (open tasks), Dokumente (count, as "n Aktenstücke"), Verlauf (entries, opens `aktivitaeten`). Long texts in "Fall auf einen Blick" (Nächster Termin line, risk headline, Letzte Entwicklung headline and detail) are cut to 2 lines with the full text in a `title` attribute; the card keeps its grey border also for Hoch or overdue cases, as on p. 4 (section "Case page compared with p. 4"). Kurzkontext card unchanged. Overdue uses the server's Berlin date (row "Inconsistent today"). An unconfirmed AI risk reason, formerly shown unmarked as the risk reason when none was confirmed, now appears only under "KI-Vorschlag · nicht bestätigt". "Fall bearbeiten" is only in the case header. Left out: "Neuer Eingang" in the header and the Risiken tile (decision list). The "Priorität" cell shows the case risk, labelled "Risiko", because `GET /cases/:id` does not return the ranking fields. The risk confirmation ("Risiko übernehmen") is not in the overview; see the open decisions. Layout not checked in a browser. Tests: `tests/OverviewTab.test.tsx` (30). |
| Sachverhalt & Chronologie (p. 5) | `key_events` and `executive_summary` from the stored case-intelligence snapshot; case fields | Adapt | **Done in code (backend and frontend).** Tab "Sachverhalt" (`/cases/:id/sachverhalt`) between Fallübersicht and Was ist zu tun?. Details in "Sachverhalt tab" below. Visual pass against p. 5 on 1 December (section "Sachverhalt and Was ist zu tun? compared with p. 5 and p. 6"): timeline with blue dates, event title and explanation one line each, summary three lines, full texts in `title`; Fallangaben as label/value rows. Layout not checked in a browser. Tests: `tests/test_case_intelligence_latest.py` (6), `tests/SachverhaltTab.test.tsx` (25). |
| Was ist zu tun? (p. 6) | Approved management summary or suggestion; tasks (formerly `RecommendedActionTab.tsx`, `TasksTab.tsx`, `TaskList.tsx`) | Adapt | **Done in code (frontend).** Tab "Was ist zu tun?" (`/cases/:id/was-ist-zu-tun`, URL unchanged) as a numbered list with badge, reasoning and source. Details in "Was ist zu tun? tab" below. Visual pass against p. 6 on 1 December (same section as p. 5): title and reasoning one line each with the full text in `title`, badge at the top right in the header badge shape, plain sources, tighter cards. Layout not checked in a browser. Tests: `tests/TodoTab.test.tsx` (30). |
| Risiken & Widersprüche (p. 7) | `contradictions`, `evidence_map`, `information_gaps`, `unresolved_issues` from the stored case-intelligence snapshot | New | **Done in code (frontend).** Tab "Risiken & Widersprüche" (`/cases/:id/risiken`) between Was ist zu tun? and Dokumente. Details in "Risiken & Widersprüche tab" below. Visual pass against p. 7 on 1 December (section "Risiken and Dokumente compared with p. 7 and p. 8"): icon per kind, title, description and sources one line each with the full text in `title`, type label as a badge at the top right, card "Einordnung" on the right. Layout not checked in a browser. Tests: `tests/RisksTab.test.tsx` (36). |
| Dokumente (p. 8) | `DocumentsTab.tsx` | Adapt | **Done in code (backend and frontend).** Tab "Dokumente" (`/cases/:id/dokumente`, URL unchanged) with heading "Dokumente der Fallakte", count, and one row per document with tag "Neuer Eingang" and "Hochgeladen am … · Beschreibung". Kernbeleg, Prüfpunkt and Second Review have no data (decision list). Details in "Dokumente tab" below. Visual pass against p. 8 on 1 December (section "Risiken and Dokumente compared with p. 7 and p. 8"): one card per document with an icon tile, file name, date · note and detail line one line each with the full text in `title`, "Neuer Eingang" as a wide tag box at the right. Layout not checked in a browser. Tests: `tests/test_case_document_new_incoming.py` (12), `tests/DocumentsTab.test.tsx` (26). |
| Schriftsatz prüfen (p. 9) | New: `POST /cases/:id/draft-reviews`, `GET …/draft-reviews/latest` | New | **Done in code (2 December): backend and frontend tab.** Tab "Schriftsatz prüfen" (`schriftsatz-pruefen`) after Dokumente: start panel for editors (DOCX/PDF draft, required strategy prefilled from the approved recommendation, notes), draft excerpt with the highlighted quote at the left, points with icon, impact badge and source line at the right; "Zu Entwurf erstellen" added on 3 December (section "Entwurf erstellen tab", "Loop (session 4)"). Tests: `tests/DraftReviewTab.test.tsx` (37, 55 since session 4). Not built on `brief_review`: that mode never sees a draft, it reviews the Auftrag (Mandant, Ziel, Rolle …) against the whole case, and stayed in the KI-Assistent unchanged until the phase 3 cleanup, which removed it (section "Phase 3 cleanup: KI-Assistent → KI-Chat"). The new review reads the draft's own text (rebuilt from its stored chunks, passages "Abs. n" / "S. n"), checks it against the case evidence and a required strategy, and stores the result. A document chosen as a draft gets the role `draft` and is no longer evidence for any other AI function. Details in "Schriftsatz prüfen tab" below. Tests: `tests/test_draft_review_api.py` (28), `tests/test_draft_text.py` (8), `tests/test_document_role.py` (10), `tests/test_draft_review_prompt.py` (6), `tests/test_schema_consistency.py` (+4). |
| Entwurf erstellen (p. 10) | New task `draft_generation` (not `brief_evidence` / `brief_outline` / `brief_draft`, which stayed unchanged in the KI-Assistent until the phase 3 cleanup removed them) | New | **Done in code (sessions 1–4, 2 and 3 December): backend, tab and the loop with Schriftsatz prüfen.** `POST …/draft-generations` and `GET …/latest`, table `draft_generations`, tab "Entwurf erstellen" (`entwurf-erstellen`), "Zur Schriftsatzprüfung" with `?entwurf`, and "Zu Entwurf erstellen" on p. 9 with `?aus_pruefung`. The brief functions cannot carry the tab honestly: they drop paragraphs without a source, let viewers start the run, store nothing and produce no DOCX. The new task writes a DOCX with the role `draft` into the case file, which Schriftsatz prüfen then reviews. Details in "Entwurf erstellen tab" below. Tests: `tests/test_draft_docx.py` (25), `tests/test_draft_generation_prompt.py` (43). |
| Unterlagen hinzufügen, Mehrfach-Upload (p. 1) | `DocumentsPage.tsx`, upload batches, AI case routing, `.eml` / `.msg` / PDF / Word / Excel | Reuse | Link from the home page. This already works, although the simulation lists it as concept only. **Page restyled (frontend), 2 December:** design of Alle Vorgänge, every function kept; section "Dokumente page". |
| Search "In diesem Fall suchen" | `retrieval.py`, case Q&A | New | Backend exists; the results view is new. |
| Einstellungen | `Users.tsx` (managers only) | New | Content is not defined in the simulation. **Done in code (frontend), 1 December:** two sections with a section bar (`components/settings/SettingsNav.tsx`): Benutzer (`/users`, the existing user administration, unchanged) and Dokumentverarbeitung (`/einstellungen/verarbeitung`, section "Monitoring of document processing"). Managers only. |

Total: 1 reuse, 11 adapt, 3 new (Dokumente moved from reuse to adapt with the p. 8 layout). The Fallvorschau pages (p. 11–19) and the Demo-Menü, Hinweise and Feedback pages (p. 20–22) are demo scaffolding and are not built; every real case opens the full case view.

## Diese Woche compared with p. 2

Every visible difference between `docs/simulation/p02.png` and `pages/WeekPage.tsx`, 30 November. Sizes measured in the image (1 image px = 0.87 CSS px).

| Difference (p. 2 → app before) | Mark | Now |
| --- | --- | --- |
| Kicker "DIESE WOCHE / FIKTIVER STAND 18.11.2026" missing | fix | "Diese Woche / Stand: 18.11.2026" from the API's `today`, as on Heute wichtig |
| Subline "· nicht identisch mit der Gesamtliste" missing | fix | Added; the week list is not the case list |
| Date in a tinted box at the left of each card, no date headings | fix | Box 161 × 63 px per card; the group's date heading is visually hidden but still names the group |
| Card title about 22 px regular, step 17 px, more padding, 17 px between cards | fix | Adopted |
| Einstufung as a wide filled box without a dot | fix | Filled badge 263 × 45 px (from 1280 px) in the common colours |
| Long titles and steps (real data) | fix | At most 2 lines, full text in a `title` attribute |
| Labels "Hohe Priorität", "Wiedervorlage", "Geplant" mix Einstufung and date kind | real data | The Einstufung is shown (decided earlier) |
| Date kind "Antwortfrist" | real data | "Frist", "Aufgabe" or "Wiedervorlage": the data has no finer kind |
| Case number CF-0001 above the title (not on p. 2) | real data | Kept, as on the other pages |
| All badges blue | needs data/decision | Added to the colour decision (decision list) |
| Line "Eine unbestätigte Frist wird nicht als gesichert dargestellt." | needs data/decision | Built in step 25, part 2 (deadline status from part 1) |
| Square card corners, sidebar without icons | demo only | p. 2 is drawn in the demo-overlay style; the app keeps the frame and cards of p. 1 |
| "← Heute wichtig", "Demo-Übersicht", footer links, "FIKTIVER STAND" | demo only | Not built |

## Case page compared with p. 4

Every visible difference between `docs/simulation/p04.png` and the case header (`pages/CaseDetail.tsx`, `Badges.tsx`, `TabButton.tsx`) and `OverviewTab.tsx`, 1 December. Sizes measured in the image (1 image px = 0.87 CSS px). Data shown, functions (Fall bearbeiten, Fall löschen, KI-Vorschläge prüfen, Verlauf anzeigen), tabs and URLs unchanged. ("Verlauf anzeigen" was removed from the header on 3 December; section "Case page: load failures".)

**Case header and tab bar**

| Difference (p. 4 → app before) | Mark | Now |
| --- | --- | --- |
| Space above the breadcrumb about 22 px (app 32 px) | fix | `xl:pt-5` on the case page |
| Breadcrumb 13 px (app 12 px) | fix | 13 px |
| Long titles (real data) | fix | At most 2 lines with an ellipsis, full "Firma · Titel" in a `title` attribute. Since the CF-0007 fixes the buttons are on the breadcrumb line (right) and the title has the full width |
| Badges 28 px high, 14 px semibold, rounded corners, coloured (app grey pill) | fix | One badge shape; status blue (brand), risk Hoch red, Mittel amber, Niedrig grey (existing tokens) |
| About 32 px between title and badges (app 20 px) | fix | `gap-x-8`; the wider gap after the demo title comes from its fixed width |
| Header badge "Aktiv" (green), while the glance cell says "In Bearbeitung" | needs data/decision | Status kept (decision list) |
| Header badge "Neuer Eingang" | needs data/decision | The data exists (`is_new_incoming`), but showing it adds data (decision list) |
| KI-Vorschläge prüfen, Verlauf anzeigen, Fall bearbeiten, Fall löschen, department line, CF-0001 instead of DEMO-0457 | real data | Kept; "Verlauf anzeigen" removed on 3 December (Verlauf through the Fallübersicht tile) |
| Tabs spread over the full width, about 29 px side padding, active label semibold (app packed left, regular) | fix | `xl:justify-between`, `px-7`, active `font-semibold` |
| Active tab about 6 px above the line (app 12 px) | fix | `pb-1.5` |
| Schriftsatz prüfen / Entwurf erstellen missing, KI-Assistent extra | real data | Phase 3: Schriftsatz prüfen added on 2 December, Entwurf erstellen on 3 December; KI-Assistent became the tab KI-Chat in the phase 3 cleanup (3 December) |
| "← Alle Fälle", "Demo-Übersicht", footer links, "In diesem Fall suchen" | demo only | Not built (search already in the decision list) |

**Fallübersicht**

| Difference (p. 4 → app before) | Mark | Now |
| --- | --- | --- |
| Heading "Fallübersicht" as large as the case title (app 24 px) | fix | `text-page-title` (35 px) |
| "Fall auf einen Blick" and "Nächste Schritte" 20 px (app 18 px) | fix | 20 px |
| Glance card: less padding at the top, columns 1.35 : 1.8 : 1 : 1.8, 15 px after each divider, dividers only as tall as the content | fix | `pt-4`, `md:grid-cols-[1.35fr_1.8fr_1fr_1.8fr]`, `md:px-4`, cells `py-1` |
| Date line and latest development 15 px semibold (app 14 px) | fix | 15 px |
| Long texts (real data) | fix | Nächster Termin line, risk headline, Letzte Entwicklung headline and detail: at most 2 lines (detail was 3) with an ellipsis; `title` holds the full text (risk: the whole confirmed reason; headline: date · full development) |
| Red card border for a Hoch or overdue case; p. 4 shows Hoch with a grey border | fix | Always grey; overdue stays in "Offener Handlungsbedarf" and in red text |
| "Priorität" with the Einstufung; app "Risiko" with the case risk | needs data/decision | Unchanged (already in the decision list) |
| Risk headline, "Risikobegründung anzeigen", Hauptfrist line, muted date, "Verantwortlich", "Offener Handlungsbedarf", Kurzkontext | real data | Kept |
| Recommendation : Nächste Schritte about 1.67 : 1, both the same height (app 2 : 1, top-aligned) | fix | `lg:grid-cols-[5fr_3fr]`, stretched |
| Recommended action 30 px bold (app 24 px semibold), reason 17 px (app 16 px) | fix | Adopted; since the CF-0007 fixes the action is cut to 2 lines with the full text in `title` |
| "Zu den nächsten Schritten" 256 × 38 px, 16 px text | fix | `px-10 py-[7px] text-base` |
| Kicker "CASE-FLOW-EMPFEHLUNG" without "· freigegeben"; links "Begründung anzeigen", "Belege …" | real data | Kept (only approved content, decided earlier) |
| Next-step rows 15 px (app 14 px) | fix | 15 px; due-date line and "Alle N Aufgaben anzeigen" kept (real data) |
| Four tiles in one row; tile title 17 px | fix | `md:grid-cols-4`, 17 px |
| Tile "Sachverhalt · Chronologie und Belege" missing (the tab exists since phase 2) | fix | First tile, static subline, opens `sachverhalt` |
| Tile "Risiken · 3 Prüfpunkte" | needs data/decision | Not shown (decision list) |
| "Was ist zu tun? · 3 Schritte" | real data | "n offene Aufgaben": "Schritte" would also count the recommendation |
| "Dokumente · 148 Aktenstücke" (app "n Dokumente") | fix | "1 Aktenstück" / "n Aktenstücke", same count |
| Verlauf tile not on p. 4 | real data | Kept as the fourth tile |

Tests: `tests/OverviewTab.test.tsx` 19 → 30 (clamping and `title` of each long text, the four tiles and their order, "Aktenstücke", heading size, grey border for a Hoch case with an overdue deadline, badge colours, equal card height; "empty states" changed for "0 Aktenstücke"), `tests/CaseDetailTabs.test.tsx` 33 → 35 (title clamp with `title`, tab spread and semibold active tab). All 15 new or changed tests fail on the old code (scratch copy of HEAD d6bb2fd). Frontend 333 → 346 passing, backend 602, type check clean. Layout not checked in a browser.

## Sachverhalt and Was ist zu tun? compared with p. 5 and p. 6

Every visible difference between `docs/simulation/p05.png` and `SachverhaltTab.tsx`, and between `docs/simulation/p06.png` and `TodoTab.tsx` / `TodoItemCard.tsx` / `TaskEntry.tsx`, 1 December. Sizes estimated from the images (1 image px = 0.87 CSS px). Data shown, the approval label, the analysis start button with its rules, every task action (create, edit, complete, delete), the completed section, the KI-Prüfung link and the recommendation details are unchanged. Long texts are cut to the number of lines the image shows; the full text is in a `title` attribute and, for the approved summary's reasoning, also in "Details zur Empfehlung".

**Sachverhalt (p. 5)**

| Difference (p. 5 → app before) | Mark | Now |
| --- | --- | --- |
| Heading as large as the case title (app 24 px) | fix | `text-page-title` (35 px), in the shared `IntelligenceHeader`, so Risiken & Widersprüche gets it too |
| Columns about 1.57 : 1 (app 2 : 1) | fix | `lg:grid-cols-[minmax(0,11fr)_minmax(0,7fr)]` |
| Right column ends level with the Chronologie card | fix | Right column `flex-col`, Fallangaben fills the rest (`flex-1`) |
| Card titles about 20 px (app 18 px) | fix | 20 px in the shared `Card` (also on Risiken & Widersprüche) |
| Blue timeline rail with a dot per event; dividers start at the date column | fix | Rail and dots, decorative only (`aria-hidden`) |
| Date in brand blue (app grey) | fix | `text-brand`, 14 px semibold |
| Event title one line | fix | `line-clamp-1`, full title in `title` |
| Explanation one line, 14 px | fix | `line-clamp-1`, full explanation in `title` |
| Summary 16 px, 24 px line height, three lines (app 14 px, not cut) | fix | `text-base leading-6 line-clamp-3`, full summary in `title` |
| Fallangaben: label left, value right and semibold, a line under the last row (app label above value) | fix | One row per field, value right-aligned, `border-b` on the list |
| Beteiligte on one line, "Nordwerk / Erwerber" (app one line per party) | fix | `company` and `external_contact` joined with " / " |
| "395.000 €" without cents (app "395.000,00 €") | fix | Whole amounts without cents; cents shown when present ("48.250,50 €") |
| Sources under each event (not on p. 5) | real data | Kept; since the CF-0007 fixes one plain line separated by " · " (the Risiken variant), all sources in `title` |
| Dates stored as ISO ("2026-07-30", real data) | fix | CF-0007 fixes: shown as "30.07.2026" (`formatApiDate`); other date texts unchanged |
| "KI-Analyse · nicht bestätigt", freshness line, start button | real data | Kept (approval label and function) |
| "Nächster Antworttermin" with the date only (app "Nächster Termin", date · kind, Hauptfrist line) | real data | Kept: the data has no "Antworttermin" kind |
| Row "Behauptete Teilzahlung" | needs data/decision | No field (decision list) |
| Party roles, "Forderung" in the legal sense | real data | Already listed under "Sachverhalt tab" |
| "← Alle Fälle", "Demo-Übersicht", footer links, DEMO-0457 | demo only | Not built |

**Was ist zu tun? (p. 6)**

| Difference (p. 6 → app before) | Mark | Now |
| --- | --- | --- |
| Heading as large as the case title (app 24 px) | fix | `text-page-title` |
| Subline about 16 px, muted grey (app 14 px, darker) | fix | `text-base text-muted` |
| Cards about 10 px apart (app 16 px) | fix | `space-y-2.5` |
| Card padding about 16 px top and bottom (app 24 px) | fix | `px-6 py-4` |
| Number about 18 px (app 20 px) | fix | `text-lg` |
| Title about 18 px, one line (app 16 px, wrapping) | fix | `text-lg line-clamp-1`, full title in `title` |
| Badge at the top right of the card (app right after the title) | fix | Title row `justify-between`, badges `shrink-0` |
| Badge 28 px high, 14 px semibold, rounded corners (app small pill) | fix | Same shape as the case header badges (`badgeClass` from `Badges.tsx`) |
| Reasoning about 15 px, one line (app 14 px, two lines) | fix | `text-[15px] line-clamp-1`, full text in `title`; also for task descriptions. The approved summary's reasoning is also in full in "Details zur Empfehlung" |
| "QUELLE" regular, about 13 px; sources as plain text separated by " · " (app semibold 12 px, grey chips) | fix | 13 px, `font-normal`; chips removed, separator in CSS, one list item per source as before. Since the CF-0007 fixes each document and page once, on one line, the full list in `title` |
| Kicker "Case-Flow-Empfehlung · freigegeben" and badge "Freigegeben" | real data | Kept (only approved content; a recommendation has no priority) |
| Due date, Verantwortlich, Bereich, task actions, "Erledigte Aufgaben", form, "Keine freigegebene Empfehlung" box | real data | Kept |
| Buttons "Schriftsatz prüfen" and "Entwurf erstellen" | real data | Phase 3: the Schriftsatz prüfen tab exists since 2 December (no button on Was ist zu tun? yet); Entwurf erstellen does not exist yet |
| "Kaufvertrag, Ziff. 4.2", "Aktenvermerk vom 17.11." | real data | Clause references: already in the decision list |
| Top bar and footer | demo only | Not built |

Tests: `tests/SachverhaltTab.test.tsx` 17 → 25 (heading and card title sizes, one-line event title and explanation with `title`, brand date and decorative dots, three-line summary with `title`, Fallangaben row layout, amounts with and without cents, column ratio and equal height; the Fallangaben test changed for the joined parties), `tests/TodoTab.test.tsx` 23 → 30 (heading and subline, one-line title and reasoning with `title` for the recommendation and a task, full reasoning still in the details, badge position and shape, plain sources after a regular "QUELLE", spacing). 15 of the 16 new or changed tests fail on the old code (scratch copy of HEAD 281cdfb); the 16th checks that the details still show the full reasoning, which was already true. Frontend 346 → 361 passing, backend 602, type check clean. Layout not checked in a browser.

## Risiken and Dokumente compared with p. 7 and p. 8

Every visible difference between `docs/simulation/p07.png` and `RisksTab.tsx`, and between `docs/simulation/p08.png` and `DocumentsTab.tsx`, 1 December. Sizes estimated from the images (1 image px = 0.87 CSS px). Data shown, the type-label rules, the analysis start button with its rules, the load and empty states, preview, download, delete, the upload link, "In der Dokumentverwaltung öffnen", the Verarbeitungswarnungen, the processing states and "Neuer Eingang" are unchanged. Long texts are cut to the number of lines the image shows; the full text is in a `title` attribute.

**Risiken & Widersprüche (p. 7)**

| Difference (p. 7 → app before) | Mark | Now |
| --- | --- | --- |
| Count line about 16 px, muted grey (app 14 px, darker) | fix | `text-base text-muted` in the shared `IntelligenceHeader` (only this tab passes a subline) |
| Two columns, items : "Einordnung" about 1.8 : 1, same height | fix | `lg:grid-cols-[minmax(0,9fr)_minmax(0,5fr)]`; "Hinweise zum Analyseumfang" below the list in the left column |
| Card "Einordnung" with Belegte Tatsache, KI-Einschätzung, Offene Frage and their explanations | fix | Static card from the existing labels, shown when there are items |
| No explaining line on the cards | fix | The line ("In konkret benannter Quelle dokumentiert." etc.) is now only in "Einordnung"; each card keeps its type label, now a badge at the top right of the title row (the header badge shape). The rules that set the label are unchanged |
| Icon at the left: warning triangle (red), magnifier (blue) | fix | Decorative (`aria-hidden`), by kind: Widerspruch and fehlender Beleg the triangle in red, Offene Frage the magnifier in blue (`WarningIcon`, `SearchIcon` in `components/shell/ShellIcons.tsx`, 28 px) |
| Title about 18 px, one line | fix | `text-lg`, full title in `title`; since the CF-0007 fixes 2 lines (`line-clamp-2`), as real titles are longer |
| Description about 15 px, one line | fix | Reason and "Fehlt: …" are one paragraph (joined with a space), `line-clamp-1`, full text in `title` |
| Sources about 13 px, plain muted text "…, S. 2 · …", one line (app grey chips) | fix | `SourceList` `variant="plain"`: separator in CSS, one list item per source, `line-clamp-1`, all sources in `title`; the 3.9 note and "Ohne Quellenangabe" unchanged. Since the CF-0007 fixes Sachverhalt uses it too |
| Cards about 12 px apart, padding about 20 / 16 px (app 16 px, 24 px) | fix | `space-y-3`, `px-5 py-4` |
| Kind ("WIDERSPRUCH") above the title, not on p. 7 | real data | Kept: the icon does not tell a Widerspruch from a fehlender Beleg |
| "KI-Analyse · nicht bestätigt", freshness line, start button, "Hinweise zum Analyseumfang" | real data | Kept |
| "Schreiben vom 16.11., S. 2", "Kaufvertrag, Ziff. 4.2" | real data | File name and page; clause references already in the decision list |
| Priority badge "Hoch", "Prüfen" | needs data/decision | Already in the decision list; the red icon follows the kind, not a severity (added there) |
| Top bar, footer links, DEMO-0457, header "Neuer Eingang" | demo only | Not built (header badge already in the decision list) |

**Dokumente (p. 8)**

| Difference (p. 8 → app before) | Mark | Now |
| --- | --- | --- |
| Heading as large as the case title (app 24 px) | fix | `text-page-title` |
| Count line about 15 px, muted | fix | `text-[15px] text-muted`, text unchanged |
| One card per document, about 9 px apart (app one box with dividers) | fix | `space-y-2`, each row its own card; rounded corners kept (the square corners belong to the demo overlay style, as on p. 2) |
| Light blue icon tile, about 48 px, at the left of each row | fix | Decorative tile with `DocumentIcon` (`aria-hidden`) |
| File name about 17 px regular, one line (app 16 px semibold, wrapping) | fix | `text-[17px] font-normal line-clamp-1`, full file name in `title` |
| Date · note about 14 px muted, one line | fix | `line-clamp-1`, full line in `title` |
| "Neuer Eingang" as a wide box at the right, about 276 × 41 px, 15 px (app chip next to the file name) | fix | Tag box at the right (column at least 276 px, `xl:min-w-[276px]` since the CF-0007 fixes; 41 px high), the action buttons below it in one row |
| Processing chip, detail line, error text, Verarbeitungswarnungen, Öffnen, Herunterladen, Löschen, "+ Dokumente hinzufügen", "In der Dokumentverwaltung öffnen" | real data | Kept; the chip stays beside the file name, the detail line is cut to one line with the full text in `title`, the error text is not cut |
| Tags Kernbeleg, Prüfpunkt, Second Review; document dates ("Vertragsdatum 12.02.2026") | needs data/decision | Already in the decision list |
| "· Beispiele aus dem fiktiven Vorgang", "Hinweis: Die Demoversion enthält keine echten Mandantendokumente.", the "Fallübersicht" behind the heading, top bar, footer | demo only | Not built |

Tests: `tests/RisksTab.test.tsx` 28 → 36 (count line style, "Einordnung" with the three labels and no explaining line on the cards, column ratio and notes in the left column, type badge in the title row, one-line title and description with `title`, plain one-line sources with `title`, the 3.9 note in it, icon per kind; changed: the explaining lines left the card tests, the missing-proof test reads one description line, the no-items test checks that "Einordnung" is absent), `tests/DocumentsTab.test.tsx` 20 → 26 (heading and count style, one card per document with a decorative icon, one-line file name, date · note and detail line with `title`, the tag box at the right above the actions with the processing chip beside the file name, no tag box for a document that is not new). 14 of the 16 new or changed tests fail on the old code (scratch copy of HEAD 53dd239); the other 2 are guards (no "Einordnung" without items, no tag box for a document that is not new). Frontend 361 → 375 passing, backend 602, type check clean. Layout not checked in a browser.

## Fixes from real data (CF-0007)

Six display defects seen on case CF-0007, fixed on 1 December, frontend only. Functions, URLs and the data shown are unchanged.

| Place | Defect | Now |
| --- | --- | --- |
| Case header (`pages/CaseDetail.tsx`) | KI-Vorschläge prüfen, Verlauf anzeigen, Fall bearbeiten and Fall löschen shared the row with the title and squeezed it to half the width | The buttons sit at the right of the breadcrumb line (`justify-between`, wrapping on narrow screens), vertical padding 8 px instead of 12 px; the title has the full width, still at most 2 lines with the full text in `title`. "Verlauf anzeigen" was removed on 3 December |
| Fallübersicht (`OverviewTab.tsx`) | The 30 px recommended action had no limit and ran to 8 lines | `line-clamp-2`, full text in `title`; "Begründung anzeigen" unchanged |
| Sachverhalt (`SachverhaltTab.tsx`) | Event dates stored as ISO ("2026-07-30") were shown as is; sources as wrapping grey chips | ISO dates as dd.mm.yyyy via `formatApiDate` (other texts, e.g. "Anfang Juli 2026", unchanged); sources with `SourceList variant="plain"`: one line separated by " · ", all in `title`, the 3.9 note kept |
| Was ist zu tun? (`TodoTab.tsx`) | The same document appeared several times under QUELLE: the sources are one per chunk, and several chunks of a page gave the same "Datei, S. n" | Each document and page once (unavailable sources once per file and reason), in the order of first citation, on one line, the full list in `title`. "Belege zum Fallkontext (n)" in the Fallübersicht still counts per chunk |
| Risiken & Widersprüche (`RisksTab.tsx`) | Item titles cut to 1 line | 2 lines (`line-clamp-2`), full text in `title` as before |
| Dokumente (`DocumentsTab.tsx`) | Öffnen, Herunterladen and Löschen looked disabled (pale border, soft text) and wrapped onto two rows; sizes "71.3 KB" | Öffnen and Herunterladen in the colours of "Fall bearbeiten" (slate border, slate-700 text, semibold), Löschen in the colours of "Fall löschen"; all `whitespace-nowrap` in one row (`flex-nowrap`; the column is at least 276 px instead of exactly 276 px). Sizes with a decimal comma ("71,3 KB"). The Dokumentverwaltung page (`utils/fileHelpers.ts`) is unchanged |

Tests: `tests/CaseDetailTabs.test.tsx` 35 → 36 (actions on the breadcrumb line, none in the title row; the title-clamp test now checks the title row for `min-w-0`), `tests/OverviewTab.test.tsx` 30 → 31 (two-line action with `title`), `tests/SachverhaltTab.test.tsx` 25 → 27 (ISO and other dates; one-line sources with `title` and the 3.9 note), `tests/TodoTab.test.tsx` 30 → 31 (repeated chunks of a page shown once, one line, `title`), `tests/RisksTab.test.tsx` 36 (title test changed to 2 lines), `tests/DocumentsTab.test.tsx` 26 → 28 (decimal comma; buttons in one row with normal contrast; two tests changed for "2,0 KB", one for `xl:min-w-[276px]`). All 12 new or changed tests failed on the old code (run before the source edits). Frontend 375 → 382 passing, backend 602, type check clean. Layout not checked in a browser.

## Sachverhalt tab

The tab shows the latest stored case-intelligence snapshot and the case fields. It is AI output without an approval step, so it carries the label "KI-Analyse · nicht bestätigt".

**Read-only endpoint.** `GET /cases/:id/assistant/intelligence/latest` returns the latest stored snapshot with its freshness, or `null`.
- It never starts an AI analysis and writes nothing: no snapshot and no `ai_queries` row (`latest_case_intelligence` in `services/case_intelligence.py`).
- The sources go through the 3.9 check (`mark_assistant_sources`), as with the POST.
- Opening the tab calls only this endpoint. `POST /cases/:id/assistant/intelligence` starts an analysis when there is no snapshot, which is why the tab does not use it on open. Since the Risiken step, the POST needs edit rights (`require_case_edit`), like the button; the GET needs view rights only.

**Start button.** Only users who can edit the case see it.
- "KI-Analyse starten" when there is no snapshot.
- "Analyse aktualisieren" (`refresh=true`) when the snapshot is outdated; there is no button when it is current.
- It runs only on click. While it runs, it is disabled with "KI-Analyse läuft … Das kann einige Minuten dauern."
- On failure it shows a fixed German message. The API's `detail` is not shown, because it contains the exception text (follow-up "Error text sent to the browser").
- Afterwards the tab reads the snapshot again through the GET.
- The earlier start button in KI-Assistent was removed in commit 2aa56a1 (16 November). Since then no screen called the POST. KI-Assistent is unchanged; see the decision list.

**Freshness.** "Aktuell · erstellt am …" or "Veraltet · erstellt am …" (Berlin time), from the snapshot's input fingerprint. Outdated means case fields, documents or tasks changed since.

| Element (p. 5) | Data |
| --- | --- |
| Chronologie: date, title, one line of explanation | `key_events[].date` ("Datum nicht eindeutig belegt" if empty), `.event`, `.significance` (only if present) |
| Chronologie: sources | `key_events[].source_ids` → snapshot `sources[]`: `filename`, and "S. n" from `page_number`. A missing chunk shows "Quelle nicht mehr verfügbar – …" without page (3.9). No source: "Ohne Quellenangabe" |
| KI-Zusammenfassung | `executive_summary[].text`, joined into one paragraph (at most 3 lines, full text in `title`) |
| Label and freshness | `freshness.status`, `freshness.generated_at` |
| Fallangaben: Beteiligte | `company`, `external_contact` (one line each) |
| Fallangaben: Forderung | `financial_amount`, as EUR |
| Fallangaben: Nächster Termin | Same rule as Fallübersicht (`components/case-detail/nextDate.ts`, now shared): earliest of main deadline, follow-up date and open task due dates, with "Hauptfrist: …" when another date comes first; none for completed cases |

Fallangaben shows only rows with data; with none, "Keine Fallangaben hinterlegt". Empty states: "Für diesen Fall liegt noch keine KI-Analyse vor.", "Die gespeicherte KI-Analyse enthält keine Ereignisse.", and a load error with "Erneut versuchen".

**Left out for lack of data:**
- **A short title separate from the explanation.** The analysis stores only `event` and `significance`; `event` is the title.
- **Clause references** ("Ziff. 4.2"). Only file and page exist (decision on clause-level sources).
- **Roles of the parties** (Mandant, Gegenseite). `company` and `external_contact` have no role. `responsible_person` is the internal owner and is not listed as a party.
- **"Forderung" in the legal sense.** The field is the general "Finanzieller Betrag (EUR)" from the case form.
- **Overdue marking under Nächster Termin.** The Fallübersicht marks it against `GET /dashboard/today`; the Sachverhalt tab shows the date only and makes no extra request.

Tests:
- Backend `tests/test_case_intelligence_latest.py` (6, all fail on the old code). The AI path (`analyze_batches`, `load_case_chunks`, `create_ai_query_log`, the OpenAI provider) is patched to fail. The tests cover the stored snapshot as current and as outdated, the newest of two snapshots, `null` without a snapshot with no rows written, a missing chunk marked unavailable without changing the stored row, and an unknown case.
- Frontend `tests/SachverhaltTab.test.tsx` (17).
- Changed: `tests/caseTabs.test.tsx` (+1) and `tests/CaseDetailTabs.test.tsx` (+2) for the URL `sachverhalt`, tab order and old links. The new and changed tests fail on the old code.
- Backend 580 → 586 passing, frontend 157 → 177, type check clean. Layout not checked in a browser.

## Risiken & Widersprüche tab

The tab (`/cases/:id/risiken`) shows contradictions, missing evidence and open questions from the same stored snapshot as the Sachverhalt tab. The same rules apply:
- Opening the tab calls only `GET …/intelligence/latest`; it never starts an analysis.
- The content carries the label "KI-Analyse · nicht bestätigt" and the freshness line.
- Editors see the same start button.
- The empty states and the load error with "Erneut versuchen" are the same.

The label, freshness line, start button, source display and load states are shared with Sachverhalt in `components/case-detail/caseIntelligenceParts.tsx`; they were moved there, not copied. The Sachverhalt tests pass unchanged.

**Layout.**
- Heading "Risiken & Widersprüche".
- A subline with the counts, e.g. "1 Widerspruch · 2 fehlende Belege · 1 offene Frage". Only kinds with items are named.
- Then one card per item, grouped as Widersprüche, fehlende Belege, offene Fragen; within a group, in the order of the analysis. Each card shows:
  - the kind;
  - the title;
  - a description, where the data has one;
  - the sources: file and "S. n", the 3.9 note "Quelle nicht mehr verfügbar – …", or "Ohne Quellenangabe";
  - the type label (since 1 December as a badge at the top right; the explaining lines are in the card "Einordnung" next to the list, section "Risiken and Dokumente compared with p. 7 and p. 8").
- With a snapshot but no items: "Die gespeicherte KI-Analyse enthält keine Widersprüche, fehlenden Belege oder offenen Fragen."

| Snapshot field | Kind | Title / description | Sources | Type label |
| --- | --- | --- | --- | --- |
| `contradictions[]` | Widerspruch | `text` / – | `source_ids` | Belegte Tatsache if at least one cited source is still available; otherwise KI-Einschätzung |
| `evidence_map[]` with `evidence_status` "contradicted" | Widerspruch | `claim` / `evidence_reason` | `source_ids` | KI-Einschätzung |
| `evidence_map[]` with `evidence_status` "insufficient" | Fehlender Beleg | `claim` / `evidence_reason`, "Fehlt: …" from `missing_proof` | `source_ids` | KI-Einschätzung |
| `information_gaps[]`, without the analysis notes below | Fehlender Beleg | text / – | none (plain text) | KI-Einschätzung |
| `unresolved_issues[]` | Offene Frage | text / – | none (plain text) | Offene Frage |

The explaining lines:
- "Belegte Tatsache – In konkret benannter Quelle dokumentiert."
- "KI-Einschätzung – Aus Quellenabgleich abgeleitet."
- "Offene Frage – Weitere Prüfung oder Unterlagen nötig."

**Analysis notes.** The backend writes its own notes into `information_gaps`:
- `intelligence_batches.py`: "Analyseumfang: …", "Nicht analysierte Dokumente: …", "Unvollständig verarbeitete Dokumente …", "KI-Aussagen ohne gültige Quelle …", "Semantische Themengruppierung nicht durchgeführt …";
- `case_intelligence.py`: the fallback "Aus den freigegebenen Dokumenten konnte keine strukturierte Fall-Intelligence erzeugt werden."

They describe the analysis, not missing evidence. The tab recognises them by these fixed beginnings (`ANALYSIS_NOTE_PREFIXES` in `RisksTab.tsx`), does not count them, and lists them in a separate card "Hinweise zum Analyseumfang". If the backend wording changes, a note would appear as a fehlender Beleg; the prefixes must then be changed with it.

**Fields not used:**
- `issues[]` (`facts`, `party_claims`, `counterevidence`, `gaps`): the prompt groups the same evidence a second time by topic, so items would appear twice.
- `unsupported_statements`: already summarised in the analysis note "KI-Aussagen ohne gültige Quelle".
- `evidence_map[]` with "direct" or "indirect": supported, so not a risk.
- `key_facts`, `documented_obligations`, `key_events`, `key_entities`, `executive_summary`: not risks.
- `work_status` (overdue deadline, open decisions): from the database, not the analysis; shown in Was ist zu tun?.

**Left out for lack of data:**
- **Priority badge (Hoch, Prüfen).** No field of the case analysis holds a priority or severity (`impact` exists only in the brief review). See the decision list.
- **A short title separate from the description** for `contradictions`, `information_gaps` and `unresolved_issues`: each has one text only.
- **Sources for gaps and open questions:** both are plain text without `source_ids`.
- **Clause references**, as in Sachverhalt.
- **Removing duplicates** between `contradictions` and `evidence_map` "contradicted": there is no shared key. The prompt forbids repeating items between sections.
- **A Risiken tile in the Fallübersicht** is still not shown. It could now read the stored snapshot instead of the AI call (follow-up).

**Edit rights for the analysis.** `POST /cases/:id/assistant/intelligence` now checks `require_case_edit` instead of `require_case_view`. A user who can only view gets 403 "Sie haben keine Bearbeitungsberechtigung für diesen Fall", and nothing runs: no AI call, no snapshot, no `ai_queries` row. View-only users are:
- Shareholders;
- Users without an access entry for the case;
- Users whose access entry has `can_edit=false`.

As in the other edit routes, the check comes before the 404, so a non-editor gets 403 for an unknown case too. Managers and Users with `can_edit` are unchanged.

Tests:
- Backend `tests/test_case_intelligence_latest.py` (+4):
  - three view-only cases, each trying `refresh=false` and `true`. These fail on the old code;
  - one editor case, which checks that the guard still lets editors through.
- Frontend `tests/RisksTab.test.tsx` (28):
  - each row of the mapping with its kind, type label, explaining line and sources;
  - the count line in singular and plural;
  - every analysis-note prefix;
  - the empty states and the load error;
  - that opening the tab makes one GET and no POST;
  - the button: first start, refresh, none when current, none for viewers, fixed error text.
- Changed: `tests/caseTabs.test.tsx` (+1) and `tests/CaseDetailTabs.test.tsx` (+3) for the URL `risiken`, the tab order and the edit right passed to the tab.
- All new and changed tests fail on the old code.
- Backend 586 → 590 passing, frontend 177 → 209, type check clean. Layout not checked in a browser.
- Later change: information gaps are typed "KI-Einschätzung" instead of "Offene Frage" (decision list). The test "shows an information gap as a missing proof labelled AI assessment" fails on the old code.

## Was ist zu tun? tab

The tab (`/cases/:id/was-ist-zu-tun`, URL unchanged; former names `handlungsempfehlung` and `aufgaben` still redirect) shows what to do next as one numbered list, as on p. 6:
- Heading "Was ist zu tun?", subline "Priorisierte Empfehlungen · jeweils mit Begründung und Fundstelle".
- One card per item: number (01, 02 …), title, badge, one line of reasoning, and a "QUELLE" line. Title and reasoning are cut to one line each since 1 December; the full text is in a `title` attribute.
- Only approved or human-entered content. No "KI-Analyse" label, and the stored case-intelligence snapshot is not used.

| Item | Title | Badge | Reasoning | QUELLE |
| --- | --- | --- | --- | --- |
| Approved management summary (`GET …/management-summaries/latest-approved`) with `next_required_action` | `next_required_action` | "Freigegeben", plus the kicker "Case-Flow-Empfehlung · freigegeben" | `action_justification`; none if empty | `document_fact_sources`, once per chunk: "datei.pdf, S. n", or the 3.9 note "Quelle nicht mehr verfügbar – …"; none → "Ohne Quellenangabe" |
| Otherwise the latest approved suggestion (`Approved`/`EditedAndApproved`, newest `created_at`) | `suggested_next_action` | "Freigegeben" | none (a suggestion has no justification) | The analysed document (`document_id`) by file name, "· ohne Seitenangabe" (as KI-Prüfung shows it) |
| Open task (`status` not `Completed`) | `title` | `priority`: High/Medium/Low → Hoch (red) / Mittel (amber) / Niedrig (grey) | `description`; none if empty | "Aufgabe im Fall – ohne Dokumentquelle": tasks store no source, so none is invented |

- **Below each task:** "fällig am …", "überfällig seit …" or "Ohne Fälligkeitsdatum", then Verantwortlich and Bereich (if set).
- **Overdue:** uses the server's Berlin date from `GET /dashboard/today`, as in the Fallübersicht. Without it nothing is marked. The browser clock is not used.
- **Same rule as the Fallübersicht.** The rule is defined once, in `components/case-detail/approvedRecommendation.ts` (`useApprovedContent`, `pickApprovedRecommendation`), and the Fallübersicht now uses it too, unchanged.
  - Pending and rejected summaries and suggestions are never shown, nor is any of their text.
  - The case field `next_action` is not listed: it is not an approved recommendation. The Fallübersicht shows it as "im Fall hinterlegt".
  - Change from before: the old tab took the first approved summary from the summary list and ignored approved suggestions. Now it takes the latest approved summary and falls back to the latest approved suggestion.

**Order.**
1. **The approved recommendation is 01.** A lawyer approved it as the next action for the case as a whole; the tasks are single steps.
2. **Then the open tasks,** by priority Hoch → Mittel → Niedrig, then due date (earliest first, none last), then newest first (`created_at`, then `id`).
   - **Why priority first:** the page promises "priorisierte Empfehlungen" and every item shows its priority badge, so the order must agree with the badges. The due date is the next signal of urgency, and the last key makes the order stable.
   - **Consequence:** an overdue Niedrig task comes after a Hoch task without a date; it carries "überfällig seit …".
   - **Difference from the Fallübersicht:** its "Nächste Schritte" sorts by date only, so the two orders can differ.
   - **Where it lives:** the rule is one function, `orderOpenTasks` in `components/case-detail/todoItems.ts`.

**States.**
- **Loading:** "Empfehlung wird geladen …".
- **Load error:** "Die Empfehlung konnte nicht geladen werden." with "Erneut versuchen". The tasks stay visible during loading and after an error.
- **Without an approved recommendation:** a box "Keine freigegebene Empfehlung", with a "KI-Vorschläge prüfen" button. It adds "Ein KI-Vorschlag wartet auf Prüfung" (without the draft) when a summary or suggestion is pending. The tasks are then numbered from 01.
- **Without open tasks:** "Keine offenen Aufgaben."

**Where each existing function lives now.**

| Function | Before | Now |
| --- | --- | --- |
| Create task (all fields) | `TaskForm` in `TasksTab` | `TaskForm` below the list, editors only, always mounted. Labels now German: "Priorität", "Aufgabe wird hinzugefügt …" |
| Edit task (inline form, all fields) | `TaskList` | `TaskEntry.tsx`, "Bearbeiten" on each task card, open or completed |
| Complete task | `TaskList` | `TaskEntry.tsx`, "Als erledigt markieren"; the task moves to "Erledigte Aufgaben" |
| Delete task (with confirmation) | `TaskList` | `TaskEntry.tsx`, "Löschen", same confirmation text |
| Completed tasks | `TaskList`, status filter | Collapsed section "Erledigte Aufgaben (n)" with Bearbeiten and Löschen |
| Read-only note | `TasksTab` | `TodoTab.tsx`, same text, instead of the form |
| Verlauf refresh after task changes | `TasksTab` | `TodoTab.tsx`, after create, edit, complete, delete |
| Link to KI-Prüfung | Button in `RecommendedActionTab` | Button "KI-Vorschläge prüfen" in the "Keine freigegebene Empfehlung" box of `TodoTab.tsx`, same `onOpenAI` → `/cases/:id/ki-pruefung` |
| Approved summary in full (Verantwortlich, Frist, facts with sources and "Dokument öffnen", Einordnung, Begründung, Unsicherheit, Dokumentliste) | `RecommendedActionTab` | `RecommendationDetails.tsx`, behind "Details zur Empfehlung anzeigen" in item 01 (summary only) |
| Task counters, progress bar, filters by status, Bereich and Verantwortlich | `TaskList` | Removed (decision of 30 November) |

**Removed, because nothing imports them any more** (checked with a search for imports and `vi.mock` in `Fronted/src` and `Fronted/tests`): `components/case-detail/RecommendedActionTab.tsx`, `components/case-detail/TasksTab.tsx`, `components/TaskList.tsx`. Their code moved into `RecommendationDetails.tsx` and `TaskEntry.tsx`. `TaskForm.tsx` stays.

**Left out for lack of data:**
- **A priority for the recommendation.** Neither summaries nor suggestions have one; the badge says "Freigegeben" instead.
- **Sources for tasks.**
- **A page for an approved suggestion's source.** A suggestion keeps chunk ids but no page per document.
- **Clause references**, as in Sachverhalt.

**Follow-up:** KI-Prüfung still says the approved recommendation appears in the "Tab ‚Handlungsempfehlung'" (`KITab.tsx`, notice after approval and the draft explanation).

**Tests:**
- New `tests/TodoTab.test.tsx` (23), covering:
  - heading and subline;
  - item 01 with badge, reasoning and sources;
  - each task's badge, description, due date and source line;
  - the order;
  - numbering without a recommendation;
  - the details;
  - pending and rejected content never shown;
  - the suggestion fallback;
  - the KI-Prüfung button;
  - create, edit, complete, delete, cancelled delete, and an error message;
  - the completed section;
  - no actions without edit rights;
  - overdue by API date and without it;
  - the empty state;
  - load error with retry;
  - the German form label.
- Changed: `tests/CaseDetailTabs.test.tsx` (+2 net: the tab at its URL with tasks and edit right, the missing edit right, and a task created in the tab reaching the case and reloading the timeline, replacing "recommendation above the tasks"), and the "Was ist zu tun?" case of `tests/UnavailableSources.test.tsx`, now on the new tab.
- All new and changed tests fail on the old code (HEAD 9c3e329, scratch copy).
- Backend 590 passing (unchanged), frontend 209 → 234, type check clean. Layout not checked in a browser.

## Dokumente tab

The tab (`/cases/:id/dokumente`, URL unchanged) shows the case's documents as on p. 8:
- Heading "Dokumente der Fallakte", subline with the count ("1 Dokument", "148 Dokumente").
- One row per document: title, tag, a subline "Hochgeladen am 16.11.2026 · Behauptete Teilzahlung", a muted detail line, and the actions. Since 1 December each row is its own card with an icon tile, the tag sits in a box at the right above the actions, and file name, subline and detail line are one line each (section "Risiken and Dokumente compared with p. 7 and p. 8").
- Order as before: newest upload first, as the API returns it.

| Row element (p. 8) | Data |
| --- | --- |
| Title | `file_name` |
| Tag "Neuer Eingang" | `is_new_incoming`, new in `GET /cases/:id/documents` (below) |
| Tags Kernbeleg, Prüfpunkt, Second Review | Not shown: no data (decision list) |
| Date | `uploaded_at` as a Berlin calendar date, labelled "Hochgeladen am …". No document date is stored (below) |
| Short note | `description` if not empty; otherwise nothing. The former filler "Keine Beschreibung" is gone |
| Detail line | File size · "Hochgeladen von …" · "n Textabschnitte", as before; "Embedding: …" only for a Ready or Partial document whose embedding is not Ready |
| Processing status | A chip next to the tag, only when not `Ready`: `Uploaded` "Wartet auf Verarbeitung" (grey); `Extracting`, `Chunking`, `Embedding` "In Verarbeitung" (blue); `Partial` "Teilweise verarbeitet" (amber); `Failed` "Verarbeitung fehlgeschlagen" (red); any other value as it is (grey). `processing_error` below the detail line, as before; for Partial also the Verarbeitungswarnungen disclosure |

**"Neuer Eingang".** `GET /cases/:id/documents` returns `is_new_incoming` per document (`schemas.CaseDocumentResponse`). It is true when the document was uploaded on the last `NEW_DOCUMENT_DAYS` (3) Berlin calendar days. The cutoff comes from `new_document_cutoff(berlin_today())` in `services/case_ranking.py`, the same function and server date as the ranking reason "Neuer Eingang (n Dokument/e)". A test checks that both always agree. The browser clock is not read, and the 3 days are not copied into the frontend. The other document endpoints are unchanged. The limits of this signal are those in "Signal for new incoming document": upload time, not receipt, and nothing records that someone has read the document.

**Date.** The `documents` table stores only `uploaded_at` and `processed_at`, so the row always shows the upload date and says so. An email's `Date` header exists only in the chunk metadata (`document_date`, raw header text). It is not in the documents API, and PDF, DOCX and XLSX have nothing comparable (decision list).

**Where each existing function lives now.**

| Function | Before | Now |
| --- | --- | --- |
| Vorschau ("Öffnen", pop-up check) | Row button | Row button, code unchanged |
| Herunterladen (signed link) | Row button | Row button, code unchanged |
| Löschen (Manager only, confirmation, reload) | Row button | Row button, code and text unchanged |
| "+ Dokumente hinzufügen" (editors, `/documents?case_id=…&upload=1`) | Button above the tab, in `CaseDetail.tsx` | Tab header, editors only, same URL; also shown with no documents |
| "Dokumente öffnen" and the sentence "… unter Dokumente hochladen …" (both `/documents?case_id=…`) | Tab header and text | One link "In der Dokumentverwaltung öffnen", same URL; in the header, or in the empty box when there are no documents |
| Empty state | "Diesem Fall sind noch keine Dokumente zugeordnet." with "Zu den Dokumenten" (`/documents`) | Same sentence; "Zu den Dokumenten" is replaced by the case-filtered "In der Dokumentverwaltung öffnen" |
| Verarbeitungswarnungen | `ProcessingWarnings` in the row | Unchanged, in the row of Partial documents |
| Processing status, embedding status, chunk count, error text | One text line | Chip, detail line and error line (table above) |
| Error message of an action | Box at the top | Box below the header |
| Retry processing | Not in the tab (only on the Dokumente page, for failed uploads) | Unchanged |
| Link to the KI-Prüfung | Not shown (`onOpenAI` was passed but discarded) | Not shown; the unused prop was removed |

**Removed:**
- No component files: `DocumentsTab.tsx` was rebuilt in place, and `ProcessingWarnings.tsx` is still used by the Dokumente page.
- The upload wrapper around the tab in `CaseDetail.tsx`.
- The unused `onOpenAI` prop of `DocumentsTab`. A search in `Fronted/src` and `Fronted/tests` found only the `CaseDetail.tsx` call site and `tests/ProcessingWarnings.test.tsx`; both were adjusted.

**Tests:**
- Backend `tests/test_case_document_new_incoming.py` (12):
  - the window bounds at Berlin midnight, and agreement with the ranking reason, for the same four upload times;
  - one flag per document;
  - the flag follows the server date;
  - `GET /documents` without the flag;
  - 404 for an unknown case.
  - 10 fail on the old code; the last two are guards and pass there.
- Frontend `tests/DocumentsTab.test.tsx` (20):
  - heading and count;
  - rows with tag, date and note, no invented note, and the Berlin date across UTC midnight;
  - "Neuer Eingang" only when flagged, and no other tags;
  - every processing state;
  - preview, blocked pop-up, download and its error, delete, cancelled delete, delete for managers only;
  - the upload and document-list links for editors and viewers, and the empty state.
  - 16 fail on the old code; the other 4 check behaviour that already existed (download, cancelled delete, managers-only delete, no upload for viewers).
- Changed:
  - `tests/CaseDetailTabs.test.tsx` (+1): the tab at `/cases/1/dokumente` in the new layout, with exactly one upload link. It fails on the old code.
  - `tests/ProcessingWarnings.test.tsx`: the removed prop only; the tests pass unchanged.
  - `tests/caseTabs.test.tsx` is unchanged (URL `dokumente`).
- Backend 590 → 602 passing, frontend 234 → 255, type check clean. Layout not checked in a browser.

## Dokumente page

`/documents` (`pages/DocumentsPage.tsx`, sidebar "Dokumente") has no page in the simulation. On 2 December, frontend only, it took the design of Alle Vorgänge (p. 3). Before, it had the old look: the kicker "CASE FLOW", a black button, five KPI tiles, slate colours and tall rows with a case dropdown under each. The page was adapted in place; the upload, routing and batch handlers are unchanged.

**Layout.**
- **Frame**: page padding as on Alle Vorgänge (`p-8`, `xl:px-page-gutter`), width capped by the shared wrapper. Design tokens and Lato only: no slate or violet classes, and no `.input` class.
- **Header**: kicker "Dokumente / Gesamtübersicht". Heading "Alle N Dokumente" ("Dokumente" while loading or after a load error). "+ Dokumente hochladen" / "Upload schließen" in the primary style of "+ Fall anlegen", for editors.
- **Toolbar**: quick-filter chips with counts (Alle, Bereit, Teilweise verarbeitet, Ausstehend, Fehler) in the chip style of Alle Vorgänge, with `aria-pressed`. Next to them the search field, the case filter and "Zurücksetzen" (only when a filter is active). The line "n von m Dokumenten" stays.
- **Rows**: a table as on p. 3 (thin line above the headers, rows 4 px apart). Columns:
  - Dokument: file name, plus the label "Entwurf" when `document_role` is `draft`. Below it "Beschreibung · Hochgeladen von …".
  - Fall: `CF-0007 · Titel`, a link to the case; "Ohne Fall" when there is none.
  - Status: a chip in the status-group colours; its `title` holds processing status, embedding status and the number of text sections.
  - Datum: the upload date as a Berlin calendar date.
  - Größe.
  - Aktionen: Öffnen, Herunterladen, Details, Löschen.
  File name, subline and case are one line each, with the full text in a `title` attribute.
- **Narrow screens**: Datum is hidden below 1024 px, Größe below 1280 px.
- **Details row**: "Details" opens a row under the document with the case assignment, "Zuordnung prüfen", "KI-Zuordnungsverlauf", the status line and the full `processing_error`.
- The layout was not checked in a browser.

**Status groups.** One function decides the chip and the filter, so every document is in exactly one group:
- **Fehler**: processing or embedding is `Failed` or `Error`.
- **Bereit**: both are `Ready`.
- **Teilweise verarbeitet**: processing is `Partial`.
- **Ausstehend**: everything else.

This changes two edge cases. A document with processing `Ready` and a pending embedding matched no status filter before and counted in no tile; it is now Ausstehend. A `Partial` document whose embedding failed counted both as partial and as failed; it is now only Fehler.

**URL parameters.**
- `?search=`: same matching as before (file name, description, uploader, company, department, case number). The URL is written while typing, with `replace`, so the history does not fill up.
- `?status=ready|partial|pending|failed`: any other value means Alle.
- `?case_id=<id>|none`: before, `case_id` only preselected the upload case. Now it also filters the list, so "In der Dokumentverwaltung öffnen" in the case tab (`/documents?case_id=…`) shows that case's documents. A case outside the case list (archived) still filters, and the select shows it as its own option.
- `?upload=1`: unchanged. It opens the upload form, and together with `case_id` it locks the upload case. Changing the case filter by hand removes `upload` and with it the lock; the preselected upload case stays.

**Error texts.** `getErrorMessage` shows no status code and no technical text:
- 401, 403 and 404 keep their German texts.
- 405 and 5xx show the action's German text plus "Bitte versuchen Sie es erneut." (formerly "… Server returned 500.").
- No answer: "Der Server konnte nicht erreicht werden. Bitte prüfen Sie die Verbindung."
- A string `detail` from the server is shown only for other 4xx answers, where the backend writes German (for example a 409 "Das Dokument wird bereits verarbeitet"). FastAPI's English defaults ("Not Found") and Pydantic validation lists are never shown.
- A failed load shows the error box (`role="alert"`) with "Erneut versuchen" instead of "Keine Dokumente gefunden.".

**Where each existing function lives now.**

| Function | Before | Now |
| --- | --- | --- |
| Show/hide the upload form (editors) | Black header button | Primary brand button, same texts |
| `?upload=1`, upload case lock with `case_id`, hint "verlinkte Fall nicht verfügbar" | Upload card | Unchanged, card in tokens |
| Multi-file upload: batch, 3 parallel uploads, validation, progress, results, failed files kept, failure report, unreported-failure hint (4.7) | Upload card | Unchanged code, card in tokens |
| Description | Upload card | Unchanged |
| KI routing after a single upload without a case | `uploadDocument` | Unchanged |
| Workflow steps and "KI-Vorschläge im Fall prüfen" | Box above the list | Same place, brand and success tokens |
| KI-Fallzuordnung (suggestion, confidence, candidates, new-case draft, both confirm buttons, search-index hint) | Violet box | Same place, tokens |
| "Zuordnung prüfen" | Row button | Details row |
| Case assignment (editors) | Dropdown under every row | Details row "Verknüpfter Fall" |
| "Fall öffnen" | Row button | The case cell is the link |
| KI-Zuordnungsverlauf | Row button and panel | Details row, content unchanged |
| Löschen (Manager, confirmation, reload) | Row button | Row action, same text and code |
| Verarbeitungswarnungen | In the row | In the Dokument cell of Partial rows, component unchanged |
| Processing/embedding status, chunk count, `processing_error` | Text lines | Status chip with `title`; status line and error in the details row |
| Description, uploader, size | Text lines | Subline and Größe column |
| Failed uploads (list, "Status aktualisieren", "Verarbeitung wiederholen", "Datei erneut auswählen", warnings) | Red box | Same place, danger tokens, code unchanged |
| Search, case filter, status filter | Local state, selects | URL parameters; status as chips |
| KPI tiles | 5 tiles | Counts in the chips |
| Pagination (10/25/50) | Below the list | Unchanged, token style |
| Vorschau, Herunterladen | Case tab only | Also in the rows here. The code moved unchanged from `DocumentsTab.tsx` to `components/documents/useDocumentFileActions.ts`, which both use |

**Files:**
- `pages/DocumentsPage.tsx`.
- `components/documents/useDocumentFileActions.ts` (new).
- `components/case-detail/DocumentsTab.tsx`: uses the hook; behaviour unchanged.
- `types.ts`: `document_role` on `DocumentItem`. `GET /documents` already returned it.

**Tests:**
- New `tests/DocumentsPage.test.tsx` (28), in four groups:
  - Layout (4): kicker, heading, tokens, no tiles; the row cells with `title` and ellipsis; the chips per group; the "Entwurf" label.
  - Chips and URL (5): counts including both edge cases, chip filter and `?status=`, all three parameters read on load, search and case filter written and reset, a case outside the list.
  - Preserved functions (14): preview and blocked pop-up; download and its error; delete, cancelled delete, managers only; assignment, KI routing with confirmation, routing history and the full processing error in the details row; failed-uploads retry and re-select; upload lock with `?upload=1&case_id=`; pagination; Verarbeitungswarnungen on Partial rows; viewer rights.
  - Error states (5): load error with retry and no "500", unreachable server, FastAPI "Not Found", a Pydantic list, the backend's own German 409 text.
- Old code (HEAD's frontend in a scratch copy): all 28 fail.
  - The 9 layout, chip and URL tests fail because the old page has no table or chips.
  - Of the 5 error tests, 2 fail because the old error box has no `role="alert"`, and 3 because the old page has no table. The old code also showed the technical texts ("… Server returned 500.", "Not Found", the Pydantic `msg`).
  - The 14 tests of preserved functions are guards: they fail only because the old markup differs, not because a function was missing. Preview and download are the exception; they did not exist on the old page.
- `tests/DocumentsPageFailures.test.tsx`, `tests/ProcessingWarnings.test.tsx` and `tests/DocumentsTab.test.tsx` pass unchanged.
- Frontend 423 → 451 passing, type check clean; backend 673 passing (unchanged).

## Schriftsatz prüfen tab

Session 1 (backend) and session 2 (frontend tab `DraftReviewTab.tsx`, URL `schriftsatz-pruefen`, after Dokumente) are done in code on 2 December; p. 9 is marked as built in `docs/simulation/README.md`. Frontend part: "Frontend (session 2)" below.

**Why not `brief_review`.** `brief_review` in the KI-Assistent gets a fixed sentence and the Auftrag (Mandant, Dokumentart, Ziel, Rolle, Adressat, Hinweise). It searches the whole case and writes a counter-review of the *planned* brief; it never sees a draft. A tab built on it would look like a draft review without being one. `brief_review`, `CASE_ASSISTANT_PROMPT_VERSION` and the KI-Assistent are unchanged (a test guards both); `brief_review` stays there until the phase 3 cleanup. (Removed in the phase 3 cleanup on 3 December, together with its guard test; section "Phase 3 cleanup: KI-Assistent → KI-Chat".)

| p. 9 element | Data | Backend |
| --- | --- | --- |
| Choose draft, strategy, start (not drawn) | Case documents (`GET /cases/:id/documents`, now with `document_role`); strategy is free text, required | `POST /cases/:id/draft-reviews` |
| File name | `document_filename` (kept if the draft is deleted) | Stored with the review |
| "Auszug · Absatz 3" with the highlighted passage | `passages` (each cited passage and the one before it), `draft_quote` per point | `services/draft_text.py`; quote checked against the passage |
| "3 Punkte zur Prüfung", icon, title, line | `points`: `kind`, `title`, `explanation`, `impact` | `services/draft_review.py` |
| "FUNDSTELLE Entwurf, Abs. 3", case sources | `draft_passage_id`; `supporting_source_ids`, `contradicting_source_ids` → `sources` | Source ids checked; 3.9 marking on read |
| "Kaufvertrag, Ziff. 4.2" | File and page only | No clause data (decision list) |
| "Zu Entwurf erstellen" | `id` of the stored review | Built on 3 December in the frontend (section "Entwurf erstellen tab", "Loop (session 4)") |
| Label "KI-Prüfung · nicht bestätigt", "Veraltet" | `created_at`, `freshness` | Computed on read |

**Draft text.** `services/draft_text.py` rebuilds the draft from its stored chunks: no storage download, no OCR, exactly the text the case search sees.
- Chunks in `chunk_index` order are grouped by section (page, sheet, email section, `docx_part`).
- The overlap that `split_text` adds (100 tokens) is removed: the longest suffix of one chunk that equals a prefix of the next, at least 20 characters. Without a match the chunks are joined with a line break and `draft_text_uncertain` is set.
- DOCX: one passage per body line (= paragraph), "Abs. n"; header and footer are left out. A paragraph with a manual line break counts as two (staging check). PDF: one passage per page, "S. n"; no paragraph within the page.
- Ids E1…En. Above 60,000 characters: 422 "Der Entwurf ist zu lang für die Prüfung."

**Case evidence.** The stored embeddings of at most 30 draft chunks (spread evenly over the draft) plus one new embedding of the strategy are searched with `retrieve_chunks(case_id=…)`, top 6 each, threshold 0.30. Hits are merged by highest similarity and taken in turns per document, at most 40. The draft is excluded by its role (below); a hit from the draft's own id would also be dropped.

**Prompt** (`prompts/draft_review.py`, `DRAFT_REVIEW_PROMPT_VERSION = "draft-review-v1"`): `CORE_RULES` and `HUMAN_REVIEW_RULE`. Input: STRATEGIE, optional ZUSÄTZLICHE HINWEISE, ENTWURF (kein Beleg, E-ids), FALLAKTE (S-ids). At most 10 points, most important first. Each point names one passage, quotes it verbatim (at most 300 characters) and cites S-ids. Five kinds: `contradiction`, `missing_evidence`, `strategy_conflict`, `legal_risk`, `wording_risk`. Impact `Hoch` / `Mittel` / `Niedrig` / `Unklar`. No final legal decision.

**Validation rules** (`validate_draft_review`):
- Unknown passage id, or no title: the point is unsupported and not shown.
- Quote not verbatim in its passage (whitespace and quote characters normalised): the point is kept, `draft_quote` is null (no highlight).
- Source ids that are not case sources are dropped. A `contradiction` without a valid contradicting source is unsupported.
- Duplicates (kind, passage, title) are removed; at most 10 points are kept.
- `unsupported_points` counts the removed points.

**Endpoints** (`routes/draft_review.py`):
- `POST /cases/:id/draft-reviews` `{document_id, strategy, additional_instructions?}`: `require_case_edit`, then case 404; document not in this case 404; not DOCX/PDF 422; not Ready/Partial with embeddings Ready and chunks 409 "Der Entwurf ist noch nicht verarbeitet."; too long 422. Only then is the document set to `draft`, committed with the `ai_queries` row (`task_type = "draft_review"`). The audit row records the case sources (S…) and the draft chunks (D…), so it shows that the draft was sent; D sources are marked used, S sources only when a point cites them (`mark_ai_query_completed` has a new optional `used_source_ids`; the existing calls are unchanged). On failure: 502 with a fixed German text, no exception text, `log_failure`, query Failed, nothing stored; the document stays a draft.
- `GET /cases/:id/draft-reviews/latest`: view rights; the newest stored review or `null`; no AI call, no write; sources 3.9-marked.

**Storage**: table `draft_reviews` (`models.DraftReview`, `sql/draft_reviews.sql`, applied in production on 3 December). Freshness, computed on read, is "outdated" with one or more reasons:
- `draft_reprocessed`: the draft's `processed_at` differs from the one reviewed;
- `draft_deleted`: the draft is gone or no longer in the case;
- `case_documents_changed`: the fingerprint of the case's evidence documents (ids and `processed_at`; drafts excluded) differs.
The stored passages keep showing what was reviewed.

**Response** (`schemas.DraftReviewResponse`): `id`, `case_id`, `document_id`, `document_filename`, `created_at`, `created_by`, `prompt_version`, `strategy`, `additional_instructions`, `draft_incomplete` (draft was Partial), `draft_text_uncertain`, `points` (`kind`, `title`, `explanation`, `impact`, `draft_passage_id`, `draft_quote`, `supporting_source_ids`, `contradicting_source_ids`), `passages` (`passage_id`, `paragraph`, `page_number`, `text`), `sources` (case sources only), `unsupported_points`, `freshness` (`status`, `reasons`).

**Document role: drafts are not evidence.** `documents.document_role` is `evidence` (default) or `draft` (`services/document_roles.py`, `sql/document_role.sql`, applied in production on 3 December). A document becomes `draft` when it is chosen for a draft review. Changed paths:

| # | Path | Used by | Change |
| --- | --- | --- | --- |
| 1 | `retrieval.retrieve_chunks` (pgvector SQL) | every assistant task (question / chat, chronology, evidence, entities, intelligence; brief_evidence / outline / draft / review and report until the phase 3 cleanup), document analysis, management summary, acceptance scripts | `d.document_role <> 'draft'` in the WHERE clause |
| 2 | `intelligence_batches.load_case_chunks` | Sachverhalt and Risiken | drafts left out |
| 3 | `case_intelligence._case_inputs` | analysis scope ("x von y Dokumenten", "Nicht analysierte Dokumente"), fingerprint | evidence documents only; choosing a draft makes an older analysis "Veraltet" (it may have used the draft). Cases without drafts keep their fingerprint |
| 4 | `assistant.query_case_assistant` | coverage | evidence documents only (a draft is not "omitted evidence") |
| 5 | `ai._create_management_summary_record` | management summary (also after approving a suggestion) | evidence documents only (per-document search, newest document's chunks, "DOKUMENTE DES FALLS"); confirmed suggestions of drafts left out |
| 6 | `ai.analyze_document` | Dokument analysieren | a draft gets 409 "Entwürfe werden nicht als Beleg analysiert."; confirmed suggestions of drafts left out of the context |

Unchanged on purpose: case routing (`suggest_case_for_document`, `suggest_for_indexed_document`) decides which case a document belongs to, not what the case contains; `case_embeddings` and `risk.py` use case fields only; preview and warning endpoints are not AI. Suggestions already approved from a draft before it became one have changed case fields; that is not undone. There is no way back to `evidence` yet (decision list).

**Tests** (OpenAI, embeddings and vector search mocked; SQLite):
- `tests/test_draft_review_api.py` (28): 403 for three view-only users with no AI call, row or role change; the refused documents (other case, unknown, XLSX, not processed, too long) change nothing; strategy required; a stored and audited review (D and S sources, `used_in_output`, role already `draft` at search time, draft not a source); every validation rule; at most 10 points; AI failure; evidence search (31 queries, merge, turns, cap, draft hit dropped); GET latest (null, newest, view rights, no AI); the three freshness reasons, another draft not changing it; 3.9 marking.
- `tests/test_draft_text.py` (8): a long text cut by the real `split_text` (tiktoken and its fallback) comes back as its paragraphs; PDF per page; header and footer left out; missing overlap flagged; a short accidental match not taken; length limit; header only.
- `tests/test_document_role.py` (10): one test per path 1–6 (path 6 twice), the default role, `document_role` in `GET /cases/:id/documents`.
- `tests/test_draft_review_prompt.py` (6): version, rules, kinds and impacts, user content, length limit, guard that `brief_review` and `CASE_ASSISTANT_PROMPT_VERSION` are unchanged.
- `tests/test_schema_consistency.py` (+4): role check values and default against the code, every role written in code allowed, `draft_reviews` columns, NOT NULL and ON DELETE against the model.
- Old code (scratch copy of HEAD): every new test fails or errors; the two existing schema tests pass. The guard for `brief_review` errors there only because its file imports the new prompt module; by design it would pass on the old code. With only the role column, role constants and response field added to the old code, each of the 8 path tests fails on its own.
- Backend 617 → 673 passing; frontend unchanged.

### Frontend (session 2)

`components/case-detail/DraftReviewTab.tsx`, `services/draftReview.ts`. Tab "Schriftsatz prüfen" (`draft_review`, URL `schriftsatz-pruefen`) after Dokumente; KI-Assistent stays last and unchanged. `CaseDetail.tsx` passes the case, its documents, `canEdit` and `reloadDocuments` (re-reads only `GET /cases/:id/documents`, so the page stays mounted and the new `draft` role shows at once).

| p. 9 element | Built as |
| --- | --- |
| Heading, subline | "Schriftsatz prüfen", "Second Review · gegen Fallakte und vorgegebene Strategie" |
| Label (not on p. 9) | "KI-Prüfung · nicht bestätigt", "Aktuell" / "Veraltet" · "erstellt am …", one line per reason; the strategy used as one clamped line |
| Left card | File name (1 line); "Auszug · Absatz n" / "Auszug · Seite n"; the passage before (only if it is n − 1; 3 lines) and the cited passage (8 lines), full texts in `title`. The quote is a `<mark>` in danger-soft (the red box), found exactly or with the backend's normalisation (quote characters, whitespace). A quote late in a long passage cuts the text before it at a word with "…", so the mark stays inside the clamp. A quote the frontend cannot place is shown as a red box below; `draft_quote` null: no mark |
| Right card | "n Punkte zur Prüfung" / "1 Punkt zur Prüfung"; each point is a button (`aria-pressed`). It has an icon (DocumentIcon blue for `missing_evidence`, WarningIcon red otherwise; the kind label is its accessible name), a title and an explanation of 1 line each, and an impact badge (Hoch red, Mittel amber, Niedrig grey, none for Unklar). The source line: "FUNDSTELLE Entwurf, Abs. n" / "S. n" · "Beleg: Datei, S. n" · "Gegenbeleg: …", unavailable sources with the 3.9 text in amber, 1 line, full text in `title`. Clicking a point switches the left card |
| "Zu Entwurf erstellen" | Built on 3 December: a link in the header next to "Neue Prüfung", editors only, only with a stored review (section "Entwurf erstellen tab", "Loop (session 4)"). p. 9 draws it at the bottom of the points card |
| Notes | Partial draft, uncertain text rebuild, number of hidden points without a valid passage |

**Start panel** (editors only; open when no review exists, otherwise behind "Neue Prüfung" with "Abbrechen"):
- The picker lists the case's `.docx` / `.pdf` documents. Only Ready or Partial with embeddings Ready can be chosen; the others are disabled with their status ("In Verarbeitung", "Verarbeitung fehlgeschlagen", "Wartet auf Verarbeitung", "Indexierung nicht abgeschlossen"). Drafts are marked "(Entwurf)". Link "Entwurf hochladen" goes to the existing upload.
- A fixed notice says that the document becomes a draft, is no longer evidence for Sachverhalt, Risiken, KI-Assistent and summaries, and that this cannot be undone yet.
- Strategie is required (at least 2 characters, at most 3,000) and prefilled by the Fallübersicht rule: approved summary, then approved suggestion, then `cases.next_action`. Typed text is never replaced. Hinweise is optional.
- "Prüfung starten" sends `{document_id, strategy (trimmed), additional_instructions (trimmed or null)}`. While it runs, the button is disabled with "KI-Prüfung läuft … Das kann einige Minuten dauern." The request timeout is 300 s.
- Run error: always the fixed text "Die Schriftsatzprüfung konnte nicht erstellt werden. Bitte versuchen Sie es später erneut.", except the backend's own fixed 409/422 messages (not processed, too long, not DOCX/PDF), which are shown when they match exactly.

**Requests on opening:** never a POST. Viewers send only `GET …/draft-reviews/latest`. For editors, the start panel also reads the approved recommendation (`…/management-summaries/latest-approved`, `…/ai-suggestions`; the read-only GETs of the Fallübersicht) to prefill the strategy. States: loading, load error with "Erneut versuchen", no review (panel, or "Noch keine Prüfung vorhanden." for viewers), running, result, result without points ("Die KI-Prüfung hat keine Prüfpunkte ergeben."), run error.

**Tests:** `tests/DraftReviewTab.test.tsx` (37):
- every state; no POST on opening; viewers read only the latest review;
- the picker (types, disabled statuses, draft label), the notice and the upload link;
- the three prefill sources, a failed prefill load, typed text kept;
- button rules and payloads, running, fixed run errors and a whitelisted 422, "Neue Prüfung" / "Abbrechen";
- the label, outdated reasons and notes; layout, singular, icons, badges, clamps with `title`;
- point selection, previous passage, mark and no mark, PDF pages, an unplaced quote, the source line with the 3.9 note, quote placement.

Changed: `tests/caseTabs.test.tsx` (+1), `tests/CaseDetailTabs.test.tsx` (+4: URL, read-only, document reload only, tab bar to KI-Assistent). Old code (scratch copy of HEAD): all 45 new or changed tests fail; the 47 others in these files pass. Frontend 451 → 493 passing; backend unchanged at 673. Not checked in a browser.

## Entwurf erstellen tab

p. 10 is the last missing case tab (phase 3, "Drafting": *draft created from the form, then reviewed against the file*). It is built as a new task `draft_generation` in four sessions. **Sessions 1 (backend core) and 2 (backend endpoints) are done in code on 2 December, sessions 3 (frontend tab) and 4 (the loop with Schriftsatz prüfen) on 3 December**; p. 10 is marked as built in `docs/simulation/README.md`.

**Why not `brief_evidence` / `brief_outline` / `brief_draft`.** Checked in code:
- `validate_answer_sources` drops every paragraph without a valid S-id. Legal argument, transitions and requests usually cite nothing, so they vanish and the draft has holes that nobody sees.
- `POST …/assistant/query` needs view rights only, so a Viewer can start the paid run.
- Nothing is stored except the audit row, and the output is plain text for the clipboard. There is no DOCX and no case document, so Schriftsatz prüfen cannot review it.
- The three steps are not chained (the outline never gets the evidence package).
- Changing `brief_draft` in place would change the KI-Assistent.

`brief_*`, `TASK_PROMPTS`, `CASE_ASSISTANT_PROMPT_VERSION` and the KI-Assistent stay unchanged; a test guards all four brief prompts and the version. (The brief functions and this guard were removed in the phase 3 cleanup on 3 December; section "Phase 3 cleanup: KI-Assistent → KI-Chat".)

| p. 10 element | Data | Built in |
| --- | --- | --- |
| Tab "Entwurf erstellen", subline "Vorgaben und Quellen vor Generierung festlegen" | – | Session 3 (done): tab `draft_create`, URL `entwurf-erstellen`, after Schriftsatz prüfen, before KI-Assistent |
| Dokumenttyp "Stellungnahme" | Free text, 1–200 characters | Schema now. Session 3: dropdown Stellungnahme · Schreiben an Gegenseite · Klageerwiderung · Schriftsatz · Andere … (free text) |
| Adressat "Gegenseite" | Free text, 1–200 characters | Schema now. Session 3: dropdown Gegenseite · Gericht · Mandant · Behörde · Andere … |
| Strategie "Forderung bestreiten" | Required, 2–3,000 characters | Schema now. Session 3: prefill shared with Schriftsatz prüfen (approved summary → approved suggestion → `cases.next_action`) |
| Ton "Sachlich und bestimmt" | Fixed: Sachlich und bestimmt · Sachlich und verbindlich · Deeskalierend · Nachdrücklich | Schema now (other values 422); one prompt line per tone |
| Zusätzliche Vorgabe | Optional, at most 3,000 characters | Schema and prompt now |
| Grundlage "Fallakte mit n Dokumenten" | Evidence documents (drafts left out) | Session 3 |
| "Kaufvertrag und Korrespondenz" / sources | Before the run nobody knows the sources | Session 3: before the run the fixed sentence "Belege werden bei der Erstellung aus der Fallakte gesucht." (Q3); after it, the documents cited in the latest draft |
| "Vorgaben und offene Prüfpunkte" | Before the run: Risiken snapshot (shown only, Q4); after it: the draft's `open_issues` | Session 3 |
| "Prüfung vor Freigabe" | Static | Session 3 |
| "Zur Schriftsatzprüfung" | `?entwurf=<document_id>` of the latest draft | Session 4 (done) |
| "Entwurf erstellen" | `POST /cases/:id/draft-generations`, editors only | Session 2 |

**Decisions on 2 December** (Q1–Q6 of the approved plan):
- Q1: no. "Zu Entwurf erstellen" on Schriftsatz prüfen only navigates and prefills the strategy; the review's points are not sent to the AI. Sending them is noted on the decision list as version 2.
- Q2: Ton is a fixed list of four values. Dokumenttyp has four fixed values plus "Andere …" as free text; Adressat too. So the backend checks Ton against the list and accepts Dokumenttyp and Adressat as free text.
- Q3: before the run, the Grundlage card shows a fixed sentence; there is no search before the run.
- Q4: the open points of the Risiken snapshot are only shown. They are AI output and unconfirmed, so they are never sent to the AI.
- Q5: the tab shows only the latest draft. Older drafts stay as documents in the case file.
- Q6: open. Whether a generated draft can ever become evidence is the same decision as resetting a draft to evidence (decision list).

### Backend core (session 1)

**Storage** (`storage.upload_object(path, content, content_type)`): server-side `POST` with the service key, `x-upsert: false` (an existing object is never overwritten). 200/201 is success; any other status raises with the status code. Not configured: `ConfigurationError` before any request.

**Prompt** (`prompts/draft_generation.py`, `DRAFT_GENERATION_PROMPT_VERSION = "draft-generation-v1"`):
- Built from `CORE_RULES`, `HUMAN_REVIEW_RULE` and the fixed rules below.
- Input: VORGABEN (Dokumenttyp, Adressat, Strategie, Ton, Zusätzliche Vorgabe if set), FALLANGABEN (kein Beleg: Titel, Unternehmen, Kategorie, Externer Kontakt from the case form, empty fields left out), FALLAKTE (S-ids).
- No input for Risiken points (Q4) or review points (Q1).
- Rules:
  - facts only from the FALLAKTE, with `source_ids` and inline `[S1]`, one bracket per id;
  - party claims marked as claimed;
  - no acknowledgement, concession or waiver that the VORGABEN do not ask for;
  - no final legal decision;
  - nothing invented; what is missing goes into `open_issues`;
  - the additional instruction cannot override the rules;
  - German, one paragraph per entry without line breaks, at most 12 sections and 60 paragraphs.
- Paragraph kinds: `fact` (needs sources), `argument`, `request`, `formal`.

**Schemas** (`schemas.py`):
- `DraftGenerationModelAnswer` (`title`, `sections[heading, paragraphs[kind, text, source_ids]]`, `open_issues`): its own schema, not `CaseAssistantModelAnswer`.
- `DraftGenerationRequest`.
- `DraftGenerationParagraph` (+ `needs_source`) and `DraftGenerationSection`.
- `DraftGenerationSettings`, `DraftGenerationFreshness` (`document_deleted`, `case_documents_changed`) and `DraftGenerationResponse`, for session 2.

**Validation rules** (`services/draft_generation.validate_draft_generation`):
- Inline `[S1, S2]` / `[S1; S2]` is split into `[S1] [S2]`. Inline ids that are not case sources are removed. Whitespace and line breaks are collapsed, and a space left before `. , ; :` is removed.
- `source_ids`: the valid listed ids, then the valid inline ids, without duplicates. Every dropped listed id and removed inline marker is counted (`removed_source_ids_count`).
- **No paragraph is dropped for a missing source.** A `fact` without a valid source is kept with `needs_source`; `argument`, `request` and `formal` may stand without one. Only paragraphs that are empty after cleaning are removed.
- Nothing is cut to 12 sections or 60 paragraphs; the limit is only in the prompt.
- Title and headings: one line without any `[Sn]` marker. An empty heading is allowed (left out of the DOCX).
- A section without paragraphs is removed. A duplicate section (same heading and same paragraph texts, ignoring case) is removed; the same heading with other text is kept.
- `open_issues`: cleaned the same way; empty ones and duplicates (ignoring case) are removed.
- No title, or no paragraph at all: `DraftGenerationInvalidError` (session 2: 502 with a fixed text).

**DOCX** (`services/draft_docx.py`, python-docx):
- Header and footer: "KI-Entwurf · nicht bestätigt · TT.MM.JJJJ" (Berlin date). Both are left out of the text that Schriftsatz prüfen rebuilds, so the label never becomes a passage.
- Body: the title (Title style), then each heading (Heading 1) and one Word paragraph per paragraph. Last comes "Offene Punkte" with one bullet per point, left out when there are none. Every text is one line, so each Word paragraph comes back as exactly one "Abs. n".
- Citations:
  - `[Sn]` becomes "(Fundstelle: Datei, S. n)"; without a page "(Fundstelle: Datei vom TT.MM.JJJJ)" (from an email Date header or an ISO date); otherwise "(Fundstelle: Datei)".
  - Adjacent markers become one bracket separated by "; ".
  - Sources of a paragraph that are not cited inline are added at its end.
  - `needs_source` adds "[Fundstelle fehlt – prüfen]".
- Document properties: title, author "Case Flow".
- File name (display): `KI-Entwurf_<Dokumenttyp>_<YYYY-MM-DD_HHMM>.docx` in Berlin time. Characters not allowed in Windows file names are removed and spaces become `_`; at most 60 characters for the type, "Entwurf" if nothing is left. The storage path (`documents/generated/<uuid>_…`, ASCII through the existing `_safe_storage_filename`) follows in session 2.

**Tests** (no OpenAI or Supabase call; storage uses a fake `httpx.Client`):
- `tests/test_draft_docx.py` (25):
  - **round trip**: a draft cut into several overlapping chunks goes through the real `prepare_document_chunks` / `split_text` (tiktoken and its fallback) and `build_draft_text`. Every Word paragraph comes back 1:1 as "Abs. 1…n" with `overlap_uncertain` false; header and footer chunks exist, but no passage contains the label;
  - header and footer with the Berlin date (CET, CEST, naive = UTC);
  - body order and styles; "Offene Punkte" and an empty heading left out; line breaks collapsed; document properties;
  - every citation form, merged markers, appended sources, the missing-source mark, an unknown marker;
  - file name (format, Berlin time, cleaning, length, empty type);
  - `upload_object`: request, error status, missing configuration with no request.
- `tests/test_draft_generation_prompt.py` (43):
  - version and limits; every prompt rule, kind and tone; schema tones and kinds equal the prompt's lists; no Risiken or review input;
  - user content (order, Zusätzliche Vorgabe only if set, no sources, no case facts) and `build_case_facts`;
  - request (free Dokumenttyp and Adressat, every tone, nine refused values, inclusive limits);
  - one test per validation rule;
  - guard that `brief_evidence`, `brief_outline`, `brief_draft`, `brief_review` and `CASE_ASSISTANT_PROMPT_VERSION` are unchanged.
- Old code (scratch copy of HEAD, without .env): both files error on import. With the new modules but the old `storage.py`, the three `upload_object` tests fail. As with p. 9, the brief guard errors there only because its file imports the new module; by design it would pass on the old code.
- Backend 673 → 741 passing; frontend unchanged (545).

### Backend endpoints (session 2)

**`POST /cases/:id/draft-generations`** (`routes/draft_generation.py`). Steps, in this order:
1. `require_case_edit`, then the case (404).
2. The audit row (`task_type="draft_generation"`, prompt version `draft-generation-v1`, the settings as the question). If it cannot be written: 500 with the fixed audit text, as on p. 9.
3. The evidence search and the S sources (`record_ai_query_sources`).
4. The AI call and the validation.
5. The DOCX, then `upload_object` to `documents/generated/<uuid>_<file name>`.
6. **One commit** with three rows:
   - the `Document`, which is a draft from creation:
     - `document_role="draft"`, the DOCX content type and size;
     - `uploaded_by` the user's name;
     - description "KI-Entwurf · nicht bestätigt · <Dokumenttyp> an <Adressat>";
   - the `draft_generations` row;
   - the audit row marked Completed, with `used_in_output` on the cited sources only. `mark_ai_query_completed` has a new `commit=False` that only flushes; every other caller still commits as before.
7. Only then is the document queued: `enqueue`, then its own commit.

**Errors:**
- Any failure in steps 3–6 (search, AI, no title or no paragraph, upload, database) does four things:
  - rolls back;
  - deletes the uploaded object, if the upload had finished (best effort; a failed delete is only logged);
  - marks the audit row Failed;
  - returns 502 with the fixed text "Der Entwurf konnte nicht erstellt werden. Bitte später erneut versuchen.".
- The exception text never reaches the client, and nothing is stored.
- **A failure in step 7 is not an error for the user.** The draft is already stored and needs its file, so nothing is deleted. The document stays "Uploaded" and can be restarted with "Verarbeitung erneut starten"; the failure is logged.

**`GET /cases/:id/draft-generations/latest`**:
- view rights;
- the newest row (`created_at`, then `id`) or `null`;
- no AI call and no write;
- the processing and embedding status read live from the document (null once it is deleted);
- sources marked as in 3.9.

**Freshness**, computed on read:
- `document_deleted`: the document link is null, the document is missing, or it belongs to another case;
- `case_documents_changed`: the fingerprint of the case's evidence documents differs. A new draft (e.g. the next generation) does not change it.

**Evidence search** (`services/draft_generation.retrieve_generation_evidence`):
- Query texts, each cut to 2,000 characters:
  - the strategy;
  - strategy + Dokumenttyp + Adressat;
  - the additional instruction, if set;
  - the three fixed angles of the "evidence" search (now one constant, `case_qa.EVIDENCE_SEARCH_TEXTS`).
- Each takes the top 10 at threshold 0.30.
- The hits are merged by `retrieval.merge_evidence_hits`, at most 40. This is the merge taken out of `retrieve_draft_evidence` unchanged:
  - highest similarity per chunk, the first hit on a tie;
  - taken in turns per document.

  Schriftsatz prüfen now uses the same function; its tests are unchanged and green.
- Draft documents of the case are excluded by id, as a second guard next to `retrieve_chunks`.

**Table** `draft_generations` (`models.DraftGeneration`, `sql/draft_generations.sql`, applied in production on 3 December). Columns:
- `id`;
- `case_id` (CASCADE);
- `document_id`, `ai_query_id`, `created_by` (each SET NULL);
- `document_filename`, `created_at`, `prompt_version`;
- `settings_json`;
- `result_json` (title, sections, open points, `needs_source_count`, `removed_source_ids_count`);
- `sources_json`;
- `case_documents_fingerprint`.

Indexes on `(case_id, created_at desc)` and `document_id`.

**Tests** (no OpenAI, embedding, vector search or storage call; SQLite):
- `tests/test_draft_generation_api.py` (39):
  - **rights**: 403 for Viewer, Shareholder and User without access, with nothing run or stored; an editor User may start; 404; five 422 cases;
  - **the stored result**:
    - document fields and the role `draft`, the generation row, the audit with S sources and `used_in_output`;
    - the uploaded DOCX, opened with python-docx: the label in the header and footer, citations, the missing-source mark, "Offene Punkte";
    - the prompt input;
  - **order**: `enqueue` sees the committed document, generation and Completed audit row, and a Pending job exists afterwards; a failing `enqueue` keeps the draft;
  - **failures**:
    - six failure kinds, each with the fixed 502 and nothing stored;
    - a database failure after the upload: the object is deleted, and the audit row has no output (proof of the single commit);
    - a failing delete;
  - **validation in the response**: `needs_source`, invalid ids removed, no paragraph dropped, counts;
  - **GET latest**: null, newest, three view roles, live status, same as the POST response;
  - **freshness**: both reasons, and another draft does not make it "Veraltet";
  - **3.9 marking**;
  - **guards**:
    - the search: query texts, limits, merge, at most 40;
    - `merge_evidence_hits` on its own;
    - an earlier draft never among the sources, the audit or the prompt;
    - the Sachverhalt fingerprint unchanged after a generation.
- `tests/test_schema_consistency.py` (+3): `draft_generations` columns, NOT NULL, FK targets and ON DELETE against the model; the empty-list default of `sources_json`. The column check is now one function shared with `draft_reviews`.
- **Old code** (scratch copy of HEAD, without .env):
  - the API file errors on import;
  - the three new schema tests fail; the six existing ones pass.
- **Single-rule check**: in the same scratch copy, the new code was broken one rule at a time, and each break fails at least one test:
  - no delete after the upload;
  - no draft exclusion;
  - exception text in the 502;
  - `enqueue` before the commit;
  - a separate completion commit;
  - the role not set to draft.
- Backend 741 → 783 passing; frontend unchanged (545).

### Frontend (session 3)

`components/case-detail/DraftCreateTab.tsx`, `services/draftCreate.ts`. Tab "Entwurf erstellen" (`draft_create`, URL `entwurf-erstellen`) after Schriftsatz prüfen and before KI-Assistent; KI-Assistent stays last and unchanged. `CaseDetail.tsx` passes the case, its documents, `canEdit`, `reloadDocuments` (only `GET /cases/:id/documents`) and, when the documents failed to load, the page's documents note. The tab is shown in that case too.

**Shared strategy prefill** (`case-detail/useStrategyPrefill.ts`): the effect of the Schriftsatz prüfen start panel moved unchanged into one hook used by both tabs. The rule: approved summary, then approved suggestion, then `cases.next_action`; at most 3,000 characters; typed text is never replaced. It is mounted only where the form is shown, so viewers send no prefill GETs. `DraftReviewTab` behaviour and its 37 tests are unchanged.

**Layout** (p. 10): heading, subline "Vorgaben und Quellen vor Generierung festlegen", two cards of equal width (`lg:grid-cols-2`). Left: the Vorgaben form or the result. Right: Grundlage, with the buttons at its bottom as on p. 10.

| p. 10 element | Built as |
| --- | --- |
| Vorgaben card (editors only) | Dokumenttyp dropdown (Stellungnahme · Schreiben an Gegenseite · Klageerwiderung · Schriftsatz · Andere …) and Adressat dropdown (Gegenseite · Gericht · Mandant · Behörde · Andere …). "Andere …" opens a required free-text field (at most 200 characters). Strategie is required (2–3,000 characters) and prefilled (note "Vorbelegt mit der Empfehlung aus der Fallübersicht …"). Ton: dropdown with the four backend values. Zusätzliche Vorgabe is optional. Defaults: Stellungnahme, Gegenseite, Sachlich und bestimmt |
| "Fallakte mit n Dokumenten" | Documents with a role other than `draft`; singular "1 Dokument". The page's documents note instead if the list failed to load. Subline "Fundstellen werden im Entwurf eingebunden." |
| "Kaufvertrag und Korrespondenz" | With the form shown: "Belege aus der Fallakte" with "Belege werden bei der Erstellung aus der Fallakte gesucht." With a result: "Zitierte Dokumente". These are the sources the draft's paragraphs cite, one per document in order of first citation, up to two as "Datei, S. n" / "Datei vom TT.MM.JJJJ" / "Datei", then "+ n weitere". Sources the search found but no paragraph cites are not listed |
| "Vorgaben und offene Prüfpunkte" | With the form shown: the open points of the Risiken snapshot (`GET …/intelligence/latest`, read only). These are the Prüfpunkte of the Risiken tab (`riskItems`). The row shows "n offene Prüfpunkte aus Risiken & Widersprüche", the first title, and "Veraltet" if the snapshot is outdated. Other cases: no snapshot, no points, or load error. The note "Nur zur Information; wird nicht an die KI übergeben." is shown; the points are never in the payload (Q4). With a result: the number and first entry of the draft's `open_issues` |
| "Prüfung vor Freigabe" | Static, "Anschließender Second Review erforderlich." |
| "Zur Schriftsatzprüfung" | A link to `schriftsatz-pruefen` for everyone; since session 4 with `?entwurf=<document_id>` of the latest draft |
| "Entwurf erstellen" | Editors with the form shown only. Disabled until the strategy has at least 2 characters and every "Andere …" text is filled |
| Result card (not on p. 10) | Contents, in order: "KI-Entwurf · nicht bestätigt"; "Aktuell" / "Veraltet" · "erstellt am …" with one line per reason (`document_deleted`, `case_documents_changed`); file name (1 line) and draft title; the settings used (Dokumenttyp, Adressat, Ton, Strategie, Zusätzliche Vorgabe if set); "Verarbeitung: …"; "Herunterladen (DOCX)" (existing `GET /documents/:id/download`, hidden once the document is gone); "n Absätze ohne Fundstelle" with the hint on "[Fundstelle fehlt – prüfen]"; "Offene Punkte" as a list; for editors "Neuen Entwurf erstellen" (form with "Abbrechen") |

**Processing status:**
- Read from the live entry in the case's document list, otherwise from the generation response.
- "Verarbeitet" (Ready, or Partial with embeddings Ready, shown as "Teilweise verarbeitet"); the Dokumente chip texts; "Indexierung nicht abgeschlossen"; "Dokument gelöscht".
- **Polling** runs while the document is neither processed nor failed. Every 5 s it calls `reloadDocuments`, which is only a GET of the document list. It stops on processed, failed, unmount, or after 3 min (36 reads); after the time limit "Status aktualisieren" re-reads once. It never re-reads `…/latest` and never posts.

**Run:**
- Payload: `{document_type, recipient, strategy, tone, additional_instructions}`, trimmed; "Andere …" sends the typed text; an empty instruction is `null`. Timeout 300 s.
- While it runs, the fields and buttons are disabled, with "KI-Entwurf wird erstellt … Das kann einige Minuten dauern."
- On success the result is shown and the document list is re-read once, which starts the polling.
- Run error: the backend's fixed texts are shown only on an exact match: "Der Entwurf konnte nicht erstellt werden. Bitte später erneut versuchen." and the audit text. Anything else shows the first one.

**Requests on opening:** never a POST.
- Viewers: only `GET …/draft-generations/latest`.
- Editors with the form shown: also the two prefill GETs and `…/intelligence/latest`.
- With a result shown: only `…/latest`.

**States:** loading; load error with "Erneut versuchen"; no draft (editors get the form, viewers only "Noch kein Entwurf vorhanden." without the Grundlage card); running; result; run error.

**Tests:**
- `tests/DraftCreateTab.test.tsx` (53):
  - states and the requests per role, with no POST on opening;
  - the dropdowns with "Andere …" (required, length, button rules) and both payloads;
  - the Risiken points never in the payload;
  - the five prefill cases;
  - running, the two fixed texts and four replaced details;
  - "Neuen Entwurf erstellen" / "Abbrechen";
  - the result card, Veraltet, the deleted document, download and its error, live status;
  - polling: interval, stop on processed / failed / time limit / unmount, "Status aktualisieren", none when processed or deleted, start after a run;
  - the Grundlage card: count, singular, note, Risiken points in five cases, cited documents with "+ n weitere", date, none, link and grid.
- Changed: `tests/caseTabs.test.tsx` (+1, URL and order) and `tests/CaseDetailTabs.test.tsx` (+5: URL with props, read-only, documents note, document reload only, tab bar; order with Entwurf erstellen).
- `useDocumentFileActions.downloadDocument` now takes `Pick<DocumentItem, "id" | "file_name">` (type only).
- Old code (scratch copy of HEAD): `DraftCreateTab.test.tsx` errors on import; the 9 new or changed tab tests fail; the 52 others in these files pass.
- Frontend 545 → 604 passing; backend unchanged at 783. Not checked in a browser.

### Loop (session 4)

Frontend only; it uses the existing GETs `…/draft-generations/latest` and `…/draft-reviews/latest`. There is no "generation by document" or "review by id" endpoint, so a parameter counts only when it matches the latest row.

**Entwurf erstellen → Schriftsatz prüfen.**
- "Zur Schriftsatzprüfung" (form and result view, for everyone) links to `schriftsatz-pruefen?entwurf=<document_id>` of the latest draft. Without a draft, or once its document is gone, it is a plain link.
- `DraftReviewTab` reads `?entwurf` (editors only). The id must be a DOCX or PDF of this case's document list; otherwise the parameter is ignored and nothing is read.
  - The start panel opens once, also over a stored review (as "Neue Prüfung"). "Abbrechen" closes it; a later "Neue Prüfung" starts without the preselection.
  - The document is preselected if it can be reviewed. Otherwise the picker stays empty and the option stays disabled with its status, as before.
  - The strategy: one `GET …/draft-generations/latest`. If its `document_id` is the parameter, its `settings.strategy` fills the field, with the note "Vorbelegt mit der Strategie des KI-Entwurfs. Bitte prüfen und anpassen." Another draft, no draft or a load error falls back to the normal prefill (approved summary → approved suggestion → `cases.next_action`). The prefill waits for this GET; typed text is never replaced.
- Viewers: the parameter changes nothing and nothing extra is read.

**Schriftsatz prüfen → Entwurf erstellen.**
- "Zu Entwurf erstellen" sits in the header next to "Neue Prüfung" (p. 9 draws it at the bottom of the points card; placed in the header as decided). It is a link to `entwurf-erstellen?aus_pruefung=<review_id>`, for editors only and only with a stored review.
- `DraftCreateTab` reads `?aus_pruefung` (editors only) with one `GET …/draft-reviews/latest`.
  - If its `id` is the parameter, the form opens once (also over a stored draft, with "Abbrechen") and the review's strategy fills the field, with the note "Vorbelegt mit der Strategie der Schriftsatzprüfung. Bitte prüfen und anpassen."
  - Another review, no review or a load error: the parameter is ignored and the normal prefill applies.
- Nothing else from the review is sent: the payload stays the five form settings (Q1; version 2 on the decision list).

**URL.**
- `useOnceSearchParam` (`case-detail/useOnceSearchParam.ts`) reads the id once when the tab mounts; only a positive integer counts.
- It then removes the parameter with `replace` (no new history entry), keeping other parameters and the router state. This happens for every role and for ignored ids too, so a reload does not preselect again.
- `caseTabUrl` takes optional query parameters.
- `useStrategyPrefill` takes an optional preferred strategy (with a loading flag) and returns where the value came from. Without the argument it behaves as before.

**Requests on opening:** still never a POST. With a parameter, an editor sends at most one extra GET (`…/draft-generations/latest` on p. 9, `…/draft-reviews/latest` on p. 10).

**Tests:**
- `tests/DraftReviewTab.test.tsx` (+18):
  - preselect and prefill; over a stored review with "Abbrechen" and a clean "Neue Prüfung";
  - a draft not yet processed; three fallbacks; typed text kept;
  - five ignored values; an unknown id without a review; viewers with and without a review;
  - removal with replace (other parameter, router state, one step back);
  - "Zu Entwurf erstellen" link, and its absence for viewers and without a review.
- `tests/DraftCreateTab.test.tsx` (+20, 1 changed: the result view's link now carries `?entwurf=21`):
  - the link from the form view, for viewers, and plain once the document is gone;
  - review prefill; the form over a stored draft with "Abbrechen"; three ignored cases with a stored draft and three falling back to the normal prefill;
  - typed text kept; three ignored values; viewers; removal with replace;
  - the payload with no review data.
- `tests/caseTabs.test.tsx` (+1): `caseTabUrl` with parameters.
- `tests/locationProbe.tsx`: shared router probe for the URL checks.
- **Old code** (scratch copy of HEAD): all 40 new or changed tests fail; the 105 others in these files pass.
- Frontend 604 → 643 passing; backend unchanged at 783. Not checked in a browser.

### Sessions

1. **Backend core: done (2 December).** Storage upload, DOCX, prompt, schemas, validation, and the two test files above.
2. **Backend endpoints: done (2 December).** POST and GET latest, the evidence search with the shared merge, `models.DraftGeneration` and `sql/draft_generations.sql`, freshness, and the tests above.
3. **Frontend tab p. 10: done (3 December).** `DraftCreateTab.tsx`, `services/draftCreate.ts`, strategy prefill hook shared with `DraftReviewTab.tsx`, tab registration, polling of the document status; tests (section "Frontend (session 3)").
4. **Loop: done (3 December).** "Zur Schriftsatzprüfung" with `?entwurf=<id>` (panel, preselect and strategy prefill on p. 9); "Zu Entwurf erstellen" on p. 9 with `?aus_pruefung=<id>` (editors only, strategy prefill); parameters removed from the URL after use; README p. 10 built; the two open Schriftsatz prüfen decisions on drafts from Entwurf erstellen and on "Zu Entwurf erstellen" closed (section "Loop (session 4)").

## Case page: load failures

Frontend only. The case page loaded the case, its tasks, documents and timeline in one request batch; if any one failed, the whole page was replaced by "Die Falldetails konnten nicht geladen werden. Prüfen Sie die Backend-Routen und die ausgewählte Fall-ID." Now only the case itself blocks the page, every other part fails on its own, and no text names routes, IDs or status codes (those go to the console only).

| Failed request | What the user sees |
| --- | --- |
| `GET /cases/:id` 404, or an ID that is not a number | "Dieser Fall existiert nicht oder wurde gelöscht." and "← Zurück zu Meine Fälle"; no header, no tabs |
| `GET /cases/:id`, any other error | "Der Fall konnte nicht geladen werden.", "Erneut versuchen" (loads the case again) and the link back |
| `GET /cases/:id/tasks` | Header and tabs load. Was ist zu tun?: the note instead of the tab. Fallübersicht: the note in "Nächste Schritte"; tile "Was ist zu tun?" reads "Nicht geladen"; no "Aufgabe(n) überfällig"; "Nächster Termin" uses only the case's own dates and adds "Termine aus Aufgaben nicht geladen". Sachverhalt: Fallangaben the same, with the note |
| `GET /cases/:id/documents` | Dokumente, Schriftsatz prüfen and KI-Vorschläge prüfen: the note instead of the view. Fallübersicht: tile "Dokumente" reads "Nicht geladen", note below the tiles. Was ist zu tun? still shows (it only names source files and has its own fallback) |
| `GET /cases/:id/timeline` | Verlauf: the note instead of the view. Fallübersicht: tile "Verlauf" reads "Nicht geladen", note below the tiles |

- Notes: "Die Aufgaben konnten nicht geladen werden." / "Die Dokumente …" / "Der Verlauf konnte nicht geladen werden.", each with "Erneut versuchen", which reloads only that request ("Wird geladen …" meanwhile). One shared component, `components/case-detail/PartLoadError.tsx`, in the style of the existing note in Was ist zu tun?.
- No view shows a count or "keine" for data that did not load ("0 Aktenstücke", "0 offene Aufgaben", "Keine offenen Aufgaben").
- Background refreshes (documents after a draft review, the timeline after an edit) keep the current data if they fail, as before; a success clears a shown note.
- "Dokumente" (delete) and KI-Vorschläge prüfen still reload the whole case as before.

**Other pages under the sidebar.** Changed, because it is the same pattern (a failed load with technical text):
- Meine Fälle (`GET /cases/`): showed "Fälle konnten nicht geladen werden. Serverstatus: …", "Das Backend konnte nicht erreicht werden." or the raw backend detail, with no retry, and "Keine Fälle gefunden" below. Now "Die Fälle konnten nicht geladen werden." with "Erneut versuchen" and no empty-list text; 401 keeps "Ihre Sitzung ist abgelaufen. Bitte melden Sie sich erneut an."

Heute wichtig and Diese Woche: clean.

**Other pages: developer texts (2 December).** Frontend only, same rule: German texts, no status codes, routes, IDs or raw backend / exception text (those go to the console). A backend text is shown only when it is one of the backend's fixed German sentences, matched exactly. Shared helpers: `utils/userFacingErrors.ts` (`SESSION_EXPIRED`, `CONNECTION_FAILED` = "Keine Verbindung. Bitte prüfen Sie Ihre Internetverbindung und versuchen Sie es erneut.", `allowedBackendText`), `utils/documentStatus.ts` (German status labels, `failureText`).

| Page | Before | Now |
| --- | --- | --- |
| Fall anlegen (`POST /cases/`) | Raw detail, Pydantic texts in English, "Die API-Route ist nicht korrekt konfiguriert. Prüfen Sie die Vercel-Weiterleitung." (405), "Der Server meldete Status …", "Das Backend konnte nicht erreicht werden." | "Der Fall konnte nicht angelegt werden. Bitte versuchen Sie es erneut." (405, 5xx, any other detail); `CONNECTION_FAILED`; 401 `SESSION_EXPIRED`; 403 the backend's "Nur Administratoren dürfen Fälle zuweisen" or "Sie haben keine Berechtigung, diesen Fall anzulegen."; 422 "Bitte prüfen Sie folgende Angaben: Titel, Hauptfrist." (form labels from `loc`) plus the backend's fixed year text |
| Dokumente page: action errors | "Der Server konnte nicht erreicht werden …", "Die angeforderte Dokumentressource wurde nicht gefunden.", any 4xx detail | `CONNECTION_FAILED`; 401 `SESSION_EXPIRED`; 404 "Das Dokument oder der Fall wurde nicht gefunden. Bitte laden Sie die Seite neu."; a detail only from a whitelist (document busy, "Datei muss erneut vom Browser hochgeladen werden", "Upload-Sitzung ungültig oder abgelaufen", allowed formats, "Eine Fall-ID ist erforderlich."), else "<action> fehlgeschlagen. Bitte versuchen Sie es erneut." The load error is "Die Dokumente konnten nicht geladen werden." with retry (401: `SESSION_EXPIRED`) |
| Dokumente page and case tab: statuses | "Verarbeitung: Ready · Embedding: Failed" | "Verarbeitung: Teilweise verarbeitet · Indexierung: Fehlgeschlagen" (unknown value: "Unbekannt") |
| Dokumente page and case tab: `processing_error` of a failed document | Raw text, e.g. an exception | The backend's fixed German failure texts (`processing_failures.py`, fixed extraction / OCR texts) as they are, else "Die Datei konnte nicht verarbeitet werden." Partial documents unchanged (see follow-ups) |
| Fehlgeschlagene Uploads | Raw `error` (also the job's technical `last_error`) | Whitelisted texts only (backend "Upload nicht abgeschlossen; Datei erneut auswählen", fixed failure texts, the page's own upload texts); else "Der Upload ist fehlgeschlagen." / "Die Datei konnte nicht verarbeitet werden."; Partial rows "Teilweise verarbeitet" with the warnings toggle. The message stored with `…/failed` is always German, never `Error.message` |
| KI-Zuordnungsverlauf and suggestion card | Raw decision ("existing_case"), "#7", similarity "0.873", "(Vektorsuche)" | German decisions (Bestehender Fall, Neuer Fall, Unklar; confirmed: Bestehendem Fall zugeordnet, Neuer Fall angelegt), case number with title ("CF-0007 · Kaufpreisforderung"), no score; the candidates keep the order of the answer |
| Verarbeitungswarnungen | Raw backend detail under the note | Note and "Erneut versuchen" only |
| Dokumentverarbeitung | A failed refresh replaced the page; rows "Auftrag #… · Dokument #…"; "Worker" | First load: `LoadError` as before. Failed refresh or invalid answer: the numbers stay, note "Die Zahlen konnten nicht aktualisiert werden. Angezeigt wird der Stand vom …" with "Erneut versuchen". Rows: reason · "Fall CF-0003" (if any), attempts, minutes; links "Zur Fallakte" / "Zu den Dokumenten" |
| Einstellungen · Benutzer | No retry; "Create individual logins and manage access", "minimum 8 characters", "Reset password" | "Die Benutzer konnten nicht geladen werden." with "Erneut versuchen" (reloads only `GET /users/`), no empty table; 401 `SESSION_EXPIRED`; German subline, prompt "(mindestens 8 Zeichen)", "Passwort zurücksetzen" |

Open follow-ups (backend or other pages, not changed):
- Partial documents: `processing_error` and the warnings list are the backend's German warnings, but single warnings embed exception text (`document_extraction.py`: "OCR der Seite 3 fehlgeschlagen ({exc}) …"; `document_indexing.py`: "Anhang …: {exc}"). Needs a backend change; the frontend shows them unchanged.
- `GET /documents/batches` returns the job's technical `last_error` as `error`; the frontend now hides it, the backend could send `processing_error` instead.
- Backend English texts: `schemas.py` "… is required", "Role must be …"; 502 answers with `str(exc)` (storage); 422 with `str(exc)` on case routing.
- KI-Prüfung (`KITab.tsx`) still shows "Verarbeitung: … · Embedding: …" and raw `processing_error`; Dokumentverarbeitung shows an unknown status key as it is (tested on purpose).

**Tests:** `tests/CaseDetailLoadFailures.test.tsx` (18; real App, Fallübersicht, Sachverhalt and Dokumente): case 404 and a non-numeric ID, case server error and no response, case retry; tasks, documents and timeline failing in every view that needs them, retry of each (only that request is sent again), a failed retry, unaffected views; no developer text (routes, IDs, status codes, raw errors) on the page in any failure. `tests/CaseList.test.tsx` (+6): four error kinds, 401, retry. Old code (scratch copy of HEAD): all 24 new tests fail. Frontend 493 → 517 passing; backend unchanged at 673. Not checked in a browser.

**Tests (2 December):** shared pattern `tests/developerText.ts` (backend/server/route words, status codes, `#id`, exception and Pydantic wording, "Embedding"). New `tests/CreateCase.test.tsx` (9) and `tests/Users.test.tsx` (6); `DocumentsPage.test.tsx` +8 (statuses, failure texts, upload rows, routing history and suggestion, non-whitelisted detail, no answer, 401); `DocumentsTab.test.tsx` +1; `ProcessingWarnings.test.tsx` +1; `ProcessingMonitoringPage.test.tsx` +3 (failed refresh, invalid refresh answer, note text). 12 existing tests adapted to the new texts. Old code (scratch copy of HEAD): all 28 new tests fail, and 9 of the 12 adapted; the other 3 check kept behaviour (whitelisted 409 text, fixed failure text in the tab, load error text). Frontend 517 → 545 passing; backend unchanged at 673. Not checked in a browser.

**Dokumente page and case header (3 December).** Frontend only, same rule: no wrong "0" when data is missing.
- Dokumente page (`pages/DocumentsPage.tsx`): until a load of the list succeeds (first load, failed load, retry after a failure), the status chips show their labels without counts ("Alle", "Fehler", not "Alle (0)", "Fehler (0)") and are disabled, as are the search field, the case filter and "Zurücksetzen". A `?status=` from the URL stays marked; the URL parameters are kept and apply once the list has loaded. A reload after an action (upload, delete, assignment) keeps the chips usable, as before, because the list was loaded already (`listLoaded` is set on success and cleared on failure, not when a load starts).
- Case header (`pages/CaseDetail.tsx`): the link "Verlauf anzeigen" was removed. The Verlauf is opened through the tile "Verlauf" in the Fallübersicht; `/cases/:id/aktivitaeten` and "Schließen" (back to the tab the user came from, else Fallübersicht) are unchanged. "KI-Vorschläge prüfen" unchanged. Proposal for the manager in the decision list.

**Tests (3 December):** `DocumentsPage.test.tsx` +2 (failed load: chips without counts, chips and filters disabled, a chip click does not change `?status=`, counts and filters back after a successful retry; same while the first load is pending). `CaseDetailTabs.test.tsx`: "Verlauf anzeigen" replaced by three tests (no Verlauf link in the header; `/aktivitaeten` with `from` closes back to Was ist zu tun?; opened directly, closes to Fallübersicht), breadcrumb test adapted. `CaseDetailLoadFailures.test.tsx` +1 (the real Fallübersicht tile opens the Verlauf, "Schließen" returns). Old code (scratch copy of HEAD): the 3 new regression tests fail (both Dokumente tests, no Verlauf link in the header); the tile, URL and return tests are guards and pass there. Frontend 644 → 649 passing, type check clean; backend unchanged at 783. Not checked in a browser.

## Navigation shell and design tokens

The application frame from p. 1–4 is in place (`App.tsx`, `components/shell/`). Page contents are unchanged. The frame has three parts:

- **Top bar:** logo and name, the search field, and the initials with a menu holding name, role and Abmelden.
- **Sidebar card:** Heute wichtig `/`, Diese Woche `/woche`, Meine Fälle `/cases`, Dokumente `/documents`, Einstellungen `/users` (also marked current on `/einstellungen/...`).
- **Accessibility:** the sidebar is a `nav` landmark named "Hauptnavigation", and the active entry carries `aria-current="page"`. There is a skip link "Zum Inhalt springen". The user menu works by keyboard (Escape closes it and returns focus).

Interim choices in this step:

- **Diese Woche** (`/woche`) showed the existing dashboard until its own page was built; it now shows the week page (row "Diese Woche" above).
- **Einstellungen** opens the existing user administration. It is shown to managers only, as the former "Benutzer" entry was.
- **Search field** says "Fälle durchsuchen" and opens the existing case search (`/cases?search=…`). The simulation's "In diesem Fall suchen" needs the search inside a case, which does not exist yet. When the case list is already open, its own search field follows the new text.
- **Fall anlegen** has no sidebar entry in the simulation. It stays as the button on Meine Fälle and, since 1 December, also on Heute wichtig next to the greeting, shown only to Manager and User, the roles the backend lets create cases (`require_editor`). Shareholders used to see the sidebar link but got an error on saving; they no longer see it. `/cases/new` still works by URL.
- **Left out as demo scaffolding:** Demo-Übersicht, Demo-Menü, Feedback geben, the "Produktvorschau · Demodaten" footer, the "fiktiver Stand" line and the back button in the top bar.

**Layout.**
- From 1280 px width the frame uses the simulation's sizes.
- Below 1280 px the sidebar narrows to 224 px with 16 px gutters. At 1024 px the content area is about 780 px wide, more than the former 768 px.
- The pages keep their own padding.
- Since 30 November every page sits to the left next to the sidebar instead of centred (`mx-auto` removed).
- **Maximum width (1 December).** On wide screens (1900 px) the full-width pages stretched: text lines of about 1,700 px, tabs and header buttons far apart. Every page under the sidebar is now at most 1440 px wide, gutters included (`--spacing-page-max`, utility `max-w-page-max`). This is one wrapper in `main` (`App.tsx`), not a class on each page, so loading and error states (`LoadError`) and new pages are covered too. The page stays left next to the sidebar with the 29 px gutter on both sides: the wrapper has no auto margin, so extra space on wide screens stays empty on the right, never between sidebar and page. The cap only takes effect from a viewport of about 1,720 px (23 + 252 + 1440); below that nothing changes. Long running text (Kurzkontext and the risk and action reasons in Fallübersicht, KI-Zusammenfassung in Sachverhalt, Einordnung and Begründung in the recommendation details, the short case summary and the approved document summary in KI-Prüfung) is limited to `--spacing-reading` (80ch, about 85–95 characters in Lato) inside its card; the cards keep their width. Not checked in a browser; the tests check the token, the wrapper on every route and the classes. Tests: `tests/ApplicationShell.test.tsx` (tokens, every route inside the wrapper, no auto margin), `tests/CaseDetailTabs.test.tsx` (case page alignment adapted to the wrapper), and one test each in `OverviewTab.test.tsx`, `SachverhaltTab.test.tsx` and `KITabGenerateSummary.test.tsx`.
- Later on 30 November (now capped by the maximum width above), every page under the sidebar filled the width up to the right edge. This covers Heute wichtig, Diese Woche, Alle Vorgänge, the case page, Fall anlegen, Dokumente and Einstellungen. From 1280 px the gutter is 29 px on both sides, as on p. 1 and p. 4 (`xl:px-page-gutter`), also for loading and error states (`LoadError` included). Below 1280 px the padding is unchanged. Small controls and the modals keep their own limits.
- Case page (`/cases/:id`): a search of `CaseDetail.tsx` and every component inside it (all tabs, KI-Prüfung, Verlauf, KI-Assistent) found nothing that centres it: no `mx-auto`, no auto margin, no centring wrapper, no inline margin, no global CSS on `#root`. The only centred element is the empty-chat note inside the KI-Assistent box. The page root had the same padding as the other pages plus `max-w-7xl`, which is removed. The code now places it where p. 4 has it. If a gap of about 160 px still shows, it does not come from this code (an old build or the deployed version are the likely causes).
- Tests: `tests/ApplicationShell.test.tsx` (33) checks every page and `LoadError`; `tests/CaseDetailTabs.test.tsx` (33) checks that the rendered case page sits directly in `main`, with nothing limiting or centring it.

**Design tokens.** Defined once in `Fronted/src/index.css` (Tailwind `@theme`), so each value also gives a utility class (`bg-brand`, `text-ink`, `rounded-card`, `text-nav`, `w-sidebar` …).
- Values are measured in the PDF itself, which is 1152 × 648 pt, and converted at 1 pt = 1.333 px.
- Colours are taken from the drawing layer of p. 1, 3 and 4. The demo overlay (p. 2, "Demo-Übersicht" boxes) uses slightly different values and is not used.
- The PDF uses **Lato**. Bundled since 30 November: Lato 2.015 Regular (400), Semibold (600) and Bold (700) as woff2 in `Fronted/src/assets/fonts/` with `OFL.txt` (SIL Open Font License 1.1), `@font-face` in `index.css`, no CDN and no npm dependency (files taken from the npm package `lato-font` 3.0.0). The system fonts remain as fallback. `font-medium` (500) shows as 400 and `font-black` (900) as 700. Test: `tests/fontFaces.test.tsx` (5).
- Icon sizes (measured in p. 1): sidebar icons 30 px, search icon 32 px, on Heute wichtig layers 32 px and folder 31 px; the stroke stays about 2 px (`size` prop in `components/shell/ShellIcons.tsx`). Test in `tests/ApplicationShell.test.tsx` (16).

| Token | Value | Used for |
| --- | --- | --- |
| `--color-brand` | `#1F57D6` | Logo square, active nav entry, links, primary button |
| `--color-brand-soft` | `#EDF3FE` | Active nav background, secondary buttons |
| `--color-ink` | `#19212E` | "Case Flow", headings |
| `--color-ink-soft` | `#344155` | Nav labels, body text, initials |
| `--color-muted` | `#738096` | "AI AGENTS", icons, placeholder, small labels |
| `--color-line` | `#E5E9EF` | Borders of top bar, sidebar, search field |
| `--color-canvas` | `#F6F7F9` | Page background, search field |
| `--color-surface` | `#FFFFFF` | Top bar, cards |
| `--color-surface-subtle` | `#FAFBFC` | Sidebar card |
| `--color-surface-muted` | `#F1F3F6` | Initials circle |
| `--color-danger` / `--color-danger-soft` | `#B43A3B` / `#FFF0F0` | "Hoch" badge (later pages) |
| `--color-warning` / `--color-warning-soft` | `#99670D` / `#FFF4DF` | "Mittel" badge (later pages) |
| `--color-success` / `--color-success-soft` | `#186B4E` / `#EAF7F0` | "Aktiv" badge (later pages) |
| `--radius-nav` | 9 px (7 pt) | Active nav entry |
| `--radius-control` | 11 px (8 pt) | Logo square, search field, menu |
| `--radius-card` | 16 px (12 pt) | Sidebar card |
| `--text-kicker` | 13 px (10 pt) | "AI AGENTS" |
| `--text-wordmark` | 24 px (18 pt) | "Case Flow" |
| `--text-nav` | 16 px (12 pt) | Sidebar entries |
| `--text-search` | 14 px (10.8 pt) | Search field |
| `--text-initials` | 15 px (11 pt) | Initials |
| `--text-page-title` | 35 px (26 pt) | Page title (later pages) |
| `--spacing-topbar` | 85 px (64 pt) | Top bar height |
| `--spacing-sidebar` | 252 px (189 pt) | Sidebar width from 1280 px |
| `--spacing-sidebar-narrow` | 224 px | Sidebar width below 1280 px |
| `--spacing-search` | 376 px (282 pt) | Maximum width of the search field |
| `--spacing-page-gutter` | 29 px (22 pt) | Gap between sidebar card and page from 1280 px |
| `--spacing-page-max` | 1440 px | Maximum page width, gutters included (wrapper in `main`; not from the PDF) |
| `--spacing-reading` | 80ch | Readable line length of long running text (not from the PDF) |

Tests: `tests/ApplicationShell.test.tsx` (15 tests). 13 of them fail on the previous frame. The other two check that Manager and User still see "Fall anlegen", which was already true.

## Existing functions the simulation gives no place to

Five working functions have no screen in V5.2. Each needs a decision before the case tabs are regrouped, otherwise they disappear by accident.

| Existing function | Where it is today | Proposal |
| --- | --- | --- |
| Approval of AI suggestions and management summaries | Tab "KI-Vorschläge prüfen" (`KITab.tsx`) | Keep. It is the mechanism behind "Fachliche Freigaben bleiben beim verantwortlichen Anwalt" (p. 20). **Done:** "KI-Vorschläge prüfen" with the pending count in the case header opens `/cases/:id/ki-pruefung`. |
| Tasks: create, assign, complete | Tab "Aufgaben" | **Done:** in "Was ist zu tun?", as numbered items after the approved recommendation; completed tasks in a collapsed section; the form below the list (section "Was ist zu tun? tab"). |
| Activity log | Tab "Verlauf" | **Done:** reachable through the tile "Verlauf" in the Fallübersicht, `/cases/:id/aktivitaeten`; "Schließen" returns to the tab the user came from (Fallübersicht when opened directly). The header link "Verlauf anzeigen" was removed on 3 December (proposal in the decision list). |
| Free question-and-answer chat on the case | Tab "KI-Chat" (`ki-chat`; formerly "KI-Assistent") | **Interim:** last tab. Since the phase 3 cleanup (3 December) the tab holds only the chat. Where it finally lives (attached to the search field in the top bar, or kept as an eighth tab) is still a decision for the manager (decision list). |
| Fall anlegen, Fall bearbeiten, Fall löschen, access rights, user administration | Sidebar and case header | Button on "Meine Fälle"; user administration under Einstellungen. |

The simulation is also internally inconsistent in four places that affect implementation:

- Rheinwerk is "Im Blick" on p. 3 and "Geplant" on p. 2. The rule that assigns Hoch / Mittel / Im Blick / Geplant is not defined anywhere.
- Südwerk has no deadline but ranks second. So the ranking is not by date alone; new incoming documents count. That rule also needs defining.
- P. 1 shows three cases under "Heute wichtig"; p. 3 says two cases need immediate action.
- P. 2 states that an unconfirmed deadline is not shown as secured. The data model has no "deadline confirmed" attribute. The week page therefore leaves the line out and marks no deadline as confirmed or unconfirmed until that status exists. The status exists since step 25, part 1 (`case_deadlines.status`). Since part 2 the week page shows the line again and marks a suggested deadline "unbestätigt".

Sources are shown as "Kaufvertrag, Ziff. 4.2" and "Entwurf, Abs. 3". The application stores document and page number per text chunk, so "S. 2" is possible today; clause and paragraph references are not.

## Old dashboard: removed

With Diese Woche on its own page, the old dashboard (`pages/Dashboard.tsx` with `components/DashboardWorklist.tsx`) had no route. On 27 November it was removed from the code, together with the endpoint `GET /dashboard/worklist`, which only it called, and other frontend files that nothing imported. The removed worklist (task rows, preparation date, "Ohne Termin" list) can be restored from git: commit `92ae9fa` (branch `fix/audit-p2`) is the last one that still contains it.

**How "unused" was proven.**
- **Frontend:** an import graph starting from `src/main.tsx`, counting `import`, `export … from`, dynamic `import()` and `vi.mock`.
- **Backend:** every `@router` route was read from the source (parsed, not imported) and matched against every `/…` path string in `Fronted/src`.
- **Routes with no match:** each was searched again by keyword in `Fronted/src`, both `vercel.json` files, the Dockerfile and `backend/scripts`.

**Removed, with the search result that shows nothing uses it:**

| Removed | Proof |
| --- | --- |
| `pages/Dashboard.tsx` | No route in `App.tsx`. Imported only by `tests/Dashboard.test.tsx` and a `vi.mock` in `tests/ApplicationShell.test.tsx` |
| `components/DashboardWorklist.tsx` | Imported only by `Dashboard.tsx` and `tests/DashboardWorklist.test.tsx` |
| `tests/Dashboard.test.tsx` (2 tests), `tests/DashboardWorklist.test.tsx` (16) | Test only the two files above |
| Types `DashboardWorkItem`, `DashboardWorklistData` (`types/dashboard.ts`); `DashboardAction`, `DashboardAttentionItem`, `DashboardData` (`types.ts`) | Used only by the two files above. `CaseList` uses `DashboardData` from `types/dashboard.ts`, which stays |
| `GET /dashboard/worklist` | Only frontend caller was `DashboardWorklist.tsx`. No caller in any config or script |
| `services/dashboard_worklist.py` (`build_worklist`, `preparation_lead_days`), `schemas.DashboardWorkItem`, `schemas.DashboardWorklist`, `DASHBOARD_PREPARATION_LEAD_DAYS` in `.env.example` | Used only by that endpoint |
| 54 tests in `tests/test_dashboard_worklist.py`, `test_worklist_is_the_berlin_reference` (2) in `tests/test_berlin_today.py` | Test only the worklist |
| `components/case-detail/HistoryTab.tsx` | Imported nowhere, at any point in the git history. Verlauf uses `TimelineTab.tsx` |
| `components/documents/DocumentFilePicker.tsx` | Imported nowhere since b47616b (3 November) |
| `App.css`, `assets/hero.png`, `assets/react.svg`, `assets/vite.svg` | Vite template leftovers, referenced nowhere |
| `types/index.ts`, `types/auth.ts`, `types/document.ts`, `types/history.ts`, `types/task.ts`, `types/timeline.ts` | `"../types"` resolves to `src/types.ts`, so the folder index is never loaded. One test imported `UserRole` from `types/auth.ts`, which never exported it; that test now imports it from `src/types.ts` |

**Moved, because it is still in use:**
- **`format_calendar_date`:** moved from `dashboard_worklist.py` into `services/case_ranking.py`, its only user.
- **26 tests of live code from `test_dashboard_worklist.py`:** Berlin midnight, the date format, and `CaseCreate`/`CaseUpdate` date validation. They are now in `tests/test_case_schedule_dates.py`, unchanged.
- **Regression test:** `test_old_task_worklist_endpoint_is_removed` in `tests/test_case_ranking_api.py` fails on `92ae9fa`.

**No frontend caller, kept on purpose.** These may be called by a scheduler, a script or an operator, so the search does not prove them unused:
- `GET`/`POST /internal/process-next-document` (cron, `CRON_SECRET`)
- `POST /cases/:id/confirm-risk` and `/refresh-risk-suggestion` (open decision, see the decisions section)
- `GET /cases/:id/history` (Verlauf reads the same entries through `/timeline`)
- `POST /documents/:id/queue`, `POST /documents/queue-pending`, `GET /documents/batches/:id`, `GET /documents/upload-policy`

`/dashboard/summary`, `/dashboard/today` and `/dashboard/week` stay; current pages call them.

Shortcuts on the old dashboard and what replaces them:

| Shortcut on the old dashboard | Target | What remains |
| --- | --- | --- |
| KPI card "Kritisch" with count | `/cases?risk=High` | The URL filter works on Meine Fälle. The card said "Kritisch" but filtered risk High, not status Critical. |
| KPI card "Überfällig" with count | `/cases?overdue=true` | The URL filter works; overdue cases are also Hoch on Heute wichtig. |
| KPI card "Ohne Zuständigkeit" with count | `/cases?missing_owner=true` | The URL filter works; the reason "Verantwortung offen" appears in the ranking. |
| KPI card "Maßnahme fehlt" with count | `/cases?missing_next_action=true` | The URL filter works; the reason "Nächste Maßnahme offen" appears in the ranking. |
| Footer "Fristen in 7 Tagen" (count) | — | Diese Woche lists them, without a count. |
| Footer "Vorschläge zur Prüfung" (pending AI suggestions and management summaries) | — | Shown on Alle Vorgänge as a line, only above zero, without a link: no page lists pending suggestions across cases. Proposed target: a filter `pending_review=true` on `GET /cases` (small backend change) as a fifth chip; inside a case, the proposed review badge (section "Existing functions the simulation gives no place to"). |
| Footer "offene Fälle" | — | On Heute wichtig. |
| Task-level worklist | `/dashboard/worklist` (removed) | See "What the worklist shows that the case-level ranking no longer shows". |
| "+ Fall anlegen" | `/cases/new` | Unchanged on Meine Fälle; since 1 December also on Heute wichtig. |

The four filters still work when the URL is typed, and Meine Fälle shows them in the "Aktiver Management-Filter" banner.

**Built.** On Meine Fälle, a row of four "Schnellfilter" chips next to Alle / Offen / Abgeschlossen: Überfällig, Hohes Risiko (renamed from "Kritisch" to say what it filters), Ohne Zuständigkeit, Maßnahme fehlt. Each chip switches the existing URL parameter on or off and keeps the others, so no backend change is needed; the active chip carries `aria-pressed`, chips can be combined, and the banner with "Filter entfernen" stays. Alle / Offen / Abgeschlossen still clear the management filters, as before. No counts yet: either from `/dashboard/summary` or from a later count field on `/cases`.

Frontend tests after the week page: 79 passing (68 before), type check clean. After Alle Vorgänge: 108 passing. After the case header and tab regrouping: 140 passing (117 before). After removing the old dashboard: frontend 147 passing (165 before, minus the 18 dashboard tests), backend 525 (580 before, minus 56 worklist tests, plus 1 regression test). After the real-data pass on Heute wichtig and Alle Vorgänge (30 November): frontend 281 passing (255 before), backend 602, type check clean. After bundling Lato and the visual pass on p. 1 and p. 3 (30 November): frontend 290 passing, backend 602, type check clean, `vite build` emits the three woff2 files. After the left alignment, "Mehr anzeigen", "Fall öffnen" and the p. 2 pass on Diese Woche (30 November): frontend 319 passing, backend 602, type check clean; the 32 new or changed tests fail on the old code (scratch copy of HEAD 87337e9). After the one-line cards on Heute wichtig (no case number, no "Mehr anzeigen", reasons in the `title` attribute), the full-width pages and the case page alignment (30 November): frontend 326 passing, backend 602, type check clean; the 18 new or changed tests fail on the old code (scratch copy of HEAD c21efa0). Layout not checked in a browser. After the p. 4 pass on the case header and Fallübersicht (1 December): frontend 346 passing (333 before), backend 602, type check clean; the 15 new or changed tests fail on the old code (scratch copy of HEAD d6bb2fd). After the p. 5 and p. 6 pass on Sachverhalt and Was ist zu tun? (1 December): frontend 361 passing (346 before), backend 602, type check clean; 15 of the 16 new or changed tests fail on the old code (scratch copy of HEAD 281cdfb).

## Unused code after phase 2: removed

After phase 2 (p. 5–8), code that nothing used any more was removed on 1 December, frontend and backend, with the same method as for the old dashboard. Commit `1d1071a` (branch `ux-v52-phase2`) is the last one that still contains it.

**How "unused" was proven.**
- **Frontend files:** import graph from `src/main.tsx` (`import`, `export … from`, dynamic `import()`, CSS `url()`; `vi.mock` in tests). Every file in `src` is reachable; only `assets/fonts/OFL.txt` (the font licence) is not.
- **Frontend exports:** the TypeScript language service (`findReferences`) on every export in `src`, counted per file: own file, other `src` files, tests.
- **Backend routes:** every `@router` route read from the source (parsed, not imported) with its prefix, and matched **by method and path** against every `api.get/post/put/patch/delete(…)` call in `Fronted/src`. The only call without a literal URL is the `PUT` to the signed storage URL in `utils/directUpload.ts`.
- **Routes with no match:** searched again by keyword in `Fronted/src`, both `vercel.json` files, the Dockerfile, `backend/index.py`, `backend/scripts`, `backend/tools` and `backend/tests`, and in the git history.
- **Backend definitions:** every top-level function, class and constant in `app/`, `scripts/` and `index.py` whose name appears nowhere else in that code.
- **`.env.example`:** every key is still read (`OPENAI_*_TIMEOUT_SECONDS` and `_MAX_RETRIES` through `f"{prefix}_…"` in `services/ai_provider.py`, `USER_n_*` through `f"USER_{number}"` in `app/seed.py`). Unchanged.

**Removed, with the search result that shows nothing uses it:**

| Removed | Proof |
| --- | --- |
| `POST /documents` (multipart upload through the backend) | No frontend call; the last one left in `7f29fdf` (9 November), when uploads moved to direct storage upload (`/documents/upload-init`, `/documents/upload-complete`, upload batches). No caller in any config, script or test |
| `POST /cases/:id/documents` (same, linked to a case) | The last frontend call left in `b47616b` (3 November). Same searches empty |
| `_store_document`, `_validate_file_type`, `ALLOWED_FILE_EXTENSIONS` (`routes/documents.py`) | Used only by the two endpoints. The direct upload has its own `DIRECT_EXTENSIONS` |
| `ALLOWED_CONTENT_TYPES` (`routes/documents.py`) | Referenced nowhere, not even in its own file |
| `storage.upload_object` | Only caller was `_store_document`; none in scripts or tests |
| `_risk_rank` (`routes/ai.py`) | Name appears only at its definition |
| `EVIDENCE_GROUNDING_RULES`, `SOURCE_CITATION_RULES`, `HUMAN_REVIEW_RULES` (`prompts/common.py`) | Aliases referenced nowhere; no star imports. `CORE_RULES` and `HUMAN_REVIEW_RULE` stay |
| `translateStatus`, `translateRisk`, `translateCategory` and their maps `statusLabels`, `riskLabels`, `categoryLabels` (`i18n/de.ts`) | No reference. `TimelineTab.tsx`, the only importer of `de.ts`, uses `commonLabels`, `translateEventTitle`, `translateTimelineType`; `Badges.tsx` has its own maps |
| `commonLabels` keys `primaryDeadline`, `followUpDate`, `caseCreated`, `caseCreatedDescription`, `checkDetails` | No `commonLabels.<key>`; `commonLabels` is never indexed or spread |
| `CaseItem`, `RiskLevel`, `CaseStatus`, `CaseCategory` in `types/case.ts` | No reference outside the file; the three types served only `CaseItem`. Every `CaseItem` import resolves to `src/types.ts`. `formatCaseNumber` stays |
| `HistoryItem` (`types.ts`) | No reference. Verlauf reads `/timeline` |
| `public/icons.svg` | Vite template sprite (social icons), referenced nowhere; `favicon.svg` stays |

No test was deleted or moved: no test covered the removed code. No schema became unused.

**Regression tests:** `tests/test_removed_upload_endpoints.py` (2), one per endpoint. Each checks that the router has no `POST` route on the path and that a `POST` answers **405**, not 404: `GET /documents` and `GET /cases/:id/documents` stay, so the path still exists. On the old code both POSTs reach the endpoint and answer 422 (no file), so both tests fail there (scratch copy of HEAD `1d1071a`).

**No frontend caller, kept on purpose:**
- As in "Old dashboard: removed": `GET`/`POST /internal/process-next-document` (cron), `POST /cases/:id/confirm-risk` and `/refresh-risk-suggestion` (open decision), `GET /cases/:id/history`, `POST /documents/:id/queue`, `POST /documents/queue-pending`, `GET /documents/batches/:id`, `GET /documents/upload-policy`, and the scripts in `backend/scripts`.
- `GET /monitoring/document-processing`: report for managers; its interface is open and it is on the staging checklist (section "Monitoring of document processing").
- Everything KI-Assistent, KI-Prüfung and Verlauf use, including `POST /cases/:id/assistant/intelligence` (phase 3 and open decisions). All of it is reachable from `main.tsx` and called today.

**Unused, but not removed (decision or follow-up):**
- **New case from a document:** `create_document_case_draft` and `DRAFT_SYSTEM_PROMPT` are called nowhere since document routing v6 ("existing cases only"), and `suggest_document_case_route` always clears `new_case`. So the "Neuen Fall erstellen" box on the Dokumente page (`DocumentsPage.tsx`) can no longer appear. Whether to remove the flow or bring it back is a product decision.
- `DOCUMENT_ROUTING_PROMPT_VERSION` and `EXTRACTION_PROMPT_VERSION` are read only by `tests/test_ai_quality.py`, which checks them on purpose as prompt version markers.
- `python-multipart` (requirements.txt, constraints.txt) is no longer needed by any endpoint (no `Form` or `File` left). Removing a dependency is a separate change.
- Done on 1 December: `tests/routing_contract.py` and `tests/correction_consistency.py` were never run (pytest collects only `test_*.py`). They are now `tests/test_routing_contract.py` and `tests/test_correction_consistency.py` and are collected. The second now names `sql/routing_correction_fix.sql` instead of the missing `sql/phase2_routing_correction_fix.sql`. Its check showed that `sql/case_routing_events.sql` did not allow `'correction'`, so a fresh install from it alone would have rejected manual corrections; its CHECK now allows `'correction'` too (file only, no migration run).

**Small fix in the same step:** the Dokumente page (Dokumentverwaltung, `utils/fileHelpers.ts`) showed sizes with a decimal point ("71.3 KB"); it now uses the German decimal comma, as the Dokumente tab of a case ("71,3 KB", "1,2 MB"). Test: `tests/fileHelpers.test.tsx` (2); the KB/MB/GB test fails on the old code.

Tests after this step: backend 604 passing (602 before, plus 2 regression tests), frontend 384 (382 before, plus 2), type check clean, `vite build` passes.

## Code findings that gate the UI work

Four findings sit directly under the first screens and are fixed first. They are separate from the technical audit, whose status is in the section above. The "today" finding and the priority calculation are fixed in the backend, and the case tab route in the frontend; the access finding is open.

| Finding | Where | Why it gates the UI | Fix |
| --- | --- | --- | --- |
| Two separate priority calculations | SQL score in `routes/cases.py` (`list_cases`); Python rules in `services/dashboard_worklist.py` | "3 von 10" on the home page and ranks 01–10 on the case list must be the same order. Today they can differ. | **Backend fixed in code.** `services/case_ranking.py` ranks at case level (one row per case; open tasks feed into it) and returns rank, Einstufung, reasons, next step and next date. `GET /cases` uses it for `sort=priority` instead of the SQL score; `GET /dashboard/today` and `GET /dashboard/week` are new and use the same ranking. The classification rule is provisional (section below). `/dashboard/summary` is unchanged; `/dashboard/worklist` was removed with the old dashboard (section "Old dashboard: removed"). Tests: `tests/test_case_ranking.py`, `tests/test_case_ranking_api.py`, `tests/test_berlin_today.py`. **Frontend open.** |
| Inconsistent "today" | Worklist uses Europe/Berlin; `list_cases`, `/dashboard/summary` and `services/risk.py` use `date.today()` in server time | Around midnight "Frist morgen" and "überfällig" can differ between two screens. For a deadline tool that is a correctness error. | **Backend fixed in code.** `berlin_today()` moved to `app/clock.py` and is used by the case list filters and priority, the dashboard summary, the risk suggestion, the assistant work status (`services/case_work_status.py`) and the timeline "Anstehend" flag (`routes/timeline.py`). Timestamps stay UTC. Tests: `tests/test_berlin_today.py`. **Frontend:** `CaseList.tsx` and `OverviewTab.tsx` done (overdue against `today` from `GET /dashboard/today`; without it, nothing is marked). The task overdue marking in Was ist zu tun? now also uses the server date (`TaskList.tsx` with its browser-clock `isTaskOverdue` was removed; `useServerToday`). Still open: `TimelineTab.tsx` shows deadlines as midnight UTC, i.e. one day early west of UTC. To be switched to the date the API returns. |
| Every user sees every case | `services/case_access.py`: `can_view_case` always returns true, `scope_case_query` returns the query unchanged | "Meine Fälle" and "Heute wichtig" need a definition of whose cases are listed. For a law firm pilot, firm-wide read access to all files, documents and AI answers needs an explicit decision. | Decision first (see below), then scope by responsibility or access entry. The access table already exists. |
| Case tab is not in the URL | `CaseDetail.tsx` keeps the tab in `useState` | All navigation on p. 1–4 depends on links that open a specific case tab. | **Fixed in code (frontend).** Route `/cases/:id/:tab`; `/cases/:id` opens Fallübersicht, an unknown tab name redirects to it. URL names: `falluebersicht`, `was-ist-zu-tun`, `dokumente`, `ki-assistent`, plus `ki-pruefung` and `aktivitaeten` for the views opened from the header, defined only in `components/case-detail/caseTabs.ts`. Former names redirect (history entry replaced): `uebersicht` → `falluebersicht`, `handlungsempfehlung` and `aufgaben` → `was-ist-zu-tun`, `verlauf` → `aktivitaeten`, `ki-vorschlaege` → `ki-pruefung`. Browser back and forward move between tabs. Existing links still open the case without a tab. Tests: `tests/CaseDetailTabs.test.tsx`, `tests/caseTabs.test.tsx`. |

One further point is independent of the UI and should be done immediately: the project archive contains `backend/.env` with the live database URL, the Supabase service-role key, the OpenAI key, the session secret and seven user passwords. The file is excluded from git but travels with every ZIP of the folder. All of these should be rotated and the seeded passwords changed.

Not gating the first step, but required before the pilot: login has no attempt limiting (`routes/auth.py`), and there is no CI configuration in the archive. Login attempt limiting is done in code since 8 December (step 31, section "Login attempt limiting (step 31, done in code on 8 December)"); `sql/login_throttles.sql` must run before its deploy.

## Provisional ranking rule

The rule that assigns Hoch, Mittel, Im Blick and Geplant is not decided. Until it is, the code uses the rule below. It is derived from the worklist rules (`services/dashboard_worklist.py`, since removed) and the former SQL score in `routes/cases.py`. Every threshold and weight sits in one marked block at the top of `services/case_ranking.py`, so the rule can be replaced without touching the endpoints.

A case is ranked on its own fields, its open tasks, its open deadlines and its newly uploaded documents. The relevant dates are the preparation starts of the open deadlines, the follow-up date and the due dates of open tasks. Since step 25, part 2, every open deadline counts (confirmed and suggested), and the relevant date of a deadline is its preparation start, not its due date (section "Several deadlines per case (step 25)", part 2). A case gets the highest class with a matching row; the reasons list every matching row, most severe first. Only the deadline that decides the row gives a reason.

| Einstufung | Condition | Reason shown | Derived from |
| --- | --- | --- | --- |
| Hoch | Deadline or task due date in the past | "Frist überfällig seit …", "Aufgabe überfällig seit …" | SQL +100; worklist "overdue" |
| Hoch | Preparation start of a deadline, or a task due date, within 3 days (or already past) | "Frist heute", "Frist morgen", "Frist am …", "Aufgabe fällig am …"; "Unbestätigte Frist …" for a suggested deadline | Worklist preparation lead of 3 days |
| Hoch | Status "Critical" | "Kritischer Fallstatus" | SQL +40; worklist "urgent" |
| Hoch | Risk "High" | "Hohes Fallrisiko" | SQL +50; worklist "urgent" |
| Mittel | Document uploaded to the case in the last 3 calendar days | "Neuer Eingang (n Dokument/e)" | New; simulation, Südwerk |
| Mittel | Preparation start of a deadline, or a task due date, in 4 to 7 days | "Frist am …", "Unbestätigte Frist am …", "Aufgabe fällig am …" | Worklist "Frist in den nächsten 7 Tagen" |
| Mittel | Follow-up date today or earlier | "Wiedervorlage fällig" | Worklist |
| Mittel | Open task with priority High | "Hohe Aufgabenpriorität" | Worklist "urgent" |
| Mittel | No responsible person, or no next action | "Verantwortung offen", "Nächste Maßnahme offen" | Worklist; SQL +15 / +20 |
| Im Blick | Follow-up date in 1 to 7 days | "Wiedervorlage am …" | Worklist "next 7 days" |
| Geplant | Everything else | "Nächster Termin am …" or "Kein Termin hinterlegt" | — |

Order: class first, then the next relevant date (for a deadline its preparation start; cases without a date last), then the former SQL score (overdue 100, risk High 50, Critical 40, no next action 20, no owner 15, risk Medium 10), then the case number. The order is therefore always the same for the same data. The next step is the title of the task that sets the next date, otherwise the case's next action, otherwise "Neuen Eingang prüfen" or "Nächste Maßnahme festlegen". AI suggestions do not count.

Three choices in this rule need confirmation: risk High alone makes a case Hoch, a deadline 4 to 7 days out is Mittel rather than Im Blick, and a high-priority task only makes a case Mittel.

What the rule gives for the simulation's example list (18.11.2026), assuming every case has a responsible person and a next action, risk not High and status not Critical:

| Case | Data assumed from the simulation | Rule gives | Simulation shows |
| --- | --- | --- | --- |
| Nordwerk | Deadline 19.11. | Hoch, rank 1 | Hoch, rank 1 |
| Südwerk | No date, document uploaded 18.11. | Mittel, rank 2 | Mittel, rank 2 |
| Westpark | Follow-up 24.11. | Im Blick, rank 3 | Im Blick, rank 3 |
| Rheinwerk | Follow-up 25.11. | Im Blick, rank 4 | Im Blick on p. 3, Geplant on p. 2 |
| Altstadt, Komet, Bergland, Elbtor, Weitblick, Hafenblick | Dates from 26.11. to 07.12. | Geplant, ranks 5 to 10 by date | Geplant, ranks 5 to 10 |
| Heute wichtig (p. 1) | — | Nordwerk, Südwerk, Westpark; 3 of 10 | Same |

Every row matches except Rheinwerk on p. 2, where the simulation contradicts its own p. 3. Hoch plus Mittel is two cases, which matches "two cases need immediate action". The detail "2 Abweichungen" for Südwerk has no data behind it; the application can only say "Neuer Eingang (1 Dokument)". The test `test_simulation_example_list_pages_1_and_3` checks this table.

**Signal for "new incoming document".** The only signal today is the upload time of a document assigned to the case. It is not reliable:

- It is the upload time, not the date of receipt. Importing old files makes them "new".
- Nothing records that someone has looked at a document, so a document stays "new" for three days even after it has been read.
- A document assigned to a case later keeps its upload time. The assignment time exists only in the routing history.
- Pending AI suggestions exist only after someone clicks "Analysieren", so they cannot serve as the signal either.

A reliable signal needs a "gesehen" or "Neuer Eingang" attribute per document. This is the same attribute the Dokumente tab needs.

**What the worklist shows that the case-level ranking no longer shows:**

- Each open task as its own row with its title, responsible person and due date. Only the task that sets the next date remains visible, as the next step.
- The responsible person of a task, as distinct from the responsible person of the case.
- The separate attention date. The preparation date ("Vorbereitung ab …") is shown again for the deciding deadline since step 25, part 2.
- The list of cases without a date. These now sit at the end of Geplant, unless a Mittel reason applies.
- Every case that needs attention today. Heute wichtig shows the top three and the total number of open cases; the rest is on Alle Vorgänge.
- The setting `DASHBOARD_PREPARATION_LEAD_DAYS` (removed with the worklist). The ranking has its own 3-day threshold.
- The labels overdue, urgent and normal.

The ranking also shows something the worklist hides: cases with a distant date and no other reason now appear as Geplant.

**Database queries, measured in `test_query_count_is_constant_for_dashboard_endpoints`:**

| Endpoint | 10 cases | 500 cases |
| --- | --- | --- |
| `GET /dashboard/today`, `GET /dashboard/week` | 4 | 4 |
| `GET /cases?sort=priority`, manager | 15 | 505 |
| `GET /cases?sort=priority`, other roles | 25 | 1,005 |

The dashboard endpoints use four queries regardless of the number of cases: cases, open tasks, new documents and, since step 25 part 2, open deadlines. The case list adds the same four to its filtered query. The part that grows with the number of cases is older: access entries and, for roles other than manager, the edit permission are loaded one case at a time. That can be fixed separately and is not part of this change.

Backend tests: 369 before this change, 431 after.

Tests on 26 November 2026, after the audit fixes: backend 355 passing, frontend 26 passing, frontend type check clean. 18 of the frontend tests covered the old dashboard; they were removed with it on 27 November.

## Sequence and first functional result

The first functional result, covering p. 1–4 of the simulation in the existing application on real data, is proposed for Dec 11, 2026. The dates assume one developer full time and the decisions below by Dec 1, 2026; they are a proposal to be confirmed.

| Phase | Content | Result that can be checked | Proposed date |
| --- | --- | --- | --- |
| 0a. Audit P1 fixes | All 19 critical findings from the technical audit, each with a regression test. | Backend 355 and frontend 26 tests passing on branch `fix/audit-p1`. | Done in code on 26 November |
| 0b. Staging check and deployment of the P1 fixes | The checklist below, run with the real database, real OCR and real files. | Checklist ticked; fixes live. | Open: needs the staging environment and sample files |
| 0c. UI foundations | Rotate secrets. One ranking service. Berlin date everywhere. Tab routes. | Home page and case list return the same order from the API; tests cover the ranking rules. | Dec 4, 2026 |
| 1. Pages 1–4 | New shell and design tokens. Heute wichtig. Diese Woche. Alle Vorgänge. Case header with seven tabs and the new Fallübersicht. Existing tab contents stay reachable under the new tab names. | Click path as in the simulation: home, case list, open case, switch tabs, back. Deployed on a staging URL for Arpad Kiss to compare. | Dec 11, 2026 |
| 2. Case content | Sachverhalt, Was ist zu tun?, Risiken & Widersprüche, Dokumente in the new layout. Review badge for AI approvals. | Each tab shows existing AI results with sources. | Dated after the phase 1 review |
| 3. Drafting | Schriftsatz prüfen and Entwurf erstellen as tabs, with the draft-to-review loop. Chat prompt consolidation (`CHAT_CONVERSATIONAL_PROMPT` in `prompts/case_assistant.py`, about 16,000 characters with repeated rules): each rule once, about a third of the length, same content. **Done in code on 3 December:** 16,221 → 9,572 characters (59 %); the target was changed from a third to full sentences so that no content is lost (section "Chat prompt consolidation"). **Cleanup done in code on 3 December:** Schriftsatzvorbereitung and Fallbericht removed, tab "KI-Assistent" renamed "KI-Chat" (section "Phase 3 cleanup: KI-Assistent → KI-Chat"). | Draft created from the form, then reviewed against the file. | Dated after the phase 1 review |
| 4. Pilot readiness | Audit P2 (2.5, 2.9, 2.10 open) and P3 (10 open), the follow-ups below, access model, login limiting (done in code on 8 December, step 31), CI, search results view, Einstellungen. | Audit list closed or accepted item by item. | Dated after the phase 1 review |

The old screens are replaced route by route, not behind a second application. After phase 1 the old dashboard and the old tab bar are gone, and nothing from phase 2 onward is hidden: the existing tab contents remain usable in their current layout until their turn comes.

## Monitoring of document processing

The audit's last proposal (Monitoring: run time per phase, Partial and Failed rates, stuck jobs) is in code on `fix/audit-p2` for the backend. The interface followed on 1 December, frontend only (see "Interface" below). Processing itself and the database schema are unchanged.

**Phase log lines.** Every processing run writes one line per phase on the logger `caseflow.processing` (`services/processing_log.py`). This holds for the worker, the cron runner and the synchronous path (`/process`, `/suggest-case`). Example:

```
document_phase document_id=12 phase=extraction outcome=warning duration_ms=1834 trigger=worker chunks=30 warnings=2
```

| Phase | What is measured | Extra fields |
| --- | --- | --- |
| download | Loading the original from storage | `bytes` |
| extraction | Text extraction and chunking, including the OCR time | `chunks`, `warnings` (count); `warning` if the document becomes Partial |
| ocr | All OCR calls of the document, summed, also inside attachments; only if OCR ran | `calls`, `failed_calls`; `failed` if any call failed |
| embedding | The embedding call | `chunks` |
| routing | The automatic case suggestion: in the worker, suggestion plus automatic assignment; in `/suggest-case`, the search and the AI call | `decision`; `auto_assigned` (worker); `skipped` without an active upload owner |
| total | The whole indexing run | Final outcome: `ok` (Ready), `warning` (Partial), `failed` |

- Outcome is one of `ok`, `warning`, `failed` or `skipped`. A failed phase also carries `error=<category>`, a fixed word from `processing_failures` such as `network`, `storage` or `invalid_content`. Failed lines are logged at WARNING, all others at INFO.
- The lines contain only ids, fixed words and counts. They never contain a file name, storage path, warning text, exception message or document text; a test checks this with markers.
- The API process has its own handler for this logger (`main.py`), so the lines also appear in the API log. The worker logs them through its existing log setup.
- Tests: `tests/test_processing_phase_logs.py` (9).

**Report for managers.** `GET /monitoring/document-processing` (managers only; read-only; about six queries whatever the number of documents). The parameter `waiting_minutes` (default 30) sets when a waiting job counts as stuck. Tests: `tests/test_processing_monitoring_api.py` (11).

| Number | Source | From existing columns? |
| --- | --- | --- |
| Documents per status | `documents.processing_status` | Yes |
| Jobs per status | `document_processing_jobs.status` | Yes |
| Partial and Failed rate, last 7 and 30 days | Documents uploaded in the window; rate = Partial (or Failed) / finished (Ready + Partial + Failed); empty if nothing finished | Yes, but it uses the **current** status: a document that failed and was retried successfully counts as Ready |
| Stuck: lease expired | Job `Running` whose lease has run out | Yes |
| Stuck: waited too long | Job `Pending` that became due more than `waiting_minutes` ago (backoff time does not count) | Yes |
| Turnaround, last 30 days | `processed_at − uploaded_at` of Ready and Partial documents: count, median, 90th percentile | Yes, with limits: it includes the queue wait; after a retry or re-processing it runs from the original upload; Failed documents have no `processed_at` |
| Run time of one processing run | — | No: the job's start time is not stored, and `updated_at` moves with every lease renewal |
| Run time per phase | Only in the log lines | No |
| Job running unusually long while its lease is still valid | — | No: needs the start time |

Stuck jobs are listed with job id, document id, case id, attempts and minutes, at most 100 plus the total. A job with an expired lease stays visible until a worker or the cron runner claims it again. A long list therefore usually means that no worker is running.

**Smallest option for the missing numbers (not built):** add two nullable columns to `document_processing_jobs`: `started_at`, set when a run takes the job (`claim`, `acquire_lease`), and `finished_at`, set in `finish`. That gives the run time of each document's last run, median and 90th percentile across documents, and "running longer than X". It needs no new table. Only if per-phase statistics or rates per run are wanted in the interface would a table with one row per run be needed (document, trigger, start, end, outcome, phase durations). Until then, per-phase times come from the log lines.

**Interface: done in code (frontend), 1 December.** Built on the proposal below, on `GET /monitoring/document-processing` with the default waiting time (30 minutes). No backend change.

- **Einstellungen** has a section bar (`components/settings/SettingsNav.tsx`, styled like the case tab bar): Benutzer (`/users`, the user administration, otherwise unchanged) and Dokumentverarbeitung (`/einstellungen/verarbeitung`, `pages/ProcessingMonitoringPage.tsx`). `/einstellungen` leads to `/users`. The sidebar entry "Einstellungen" still points at `/users` and is marked current on both sections.
- **Managers only.** Other roles never see the entry. On `/einstellungen/verarbeitung` they get the existing "Managerzugriff ist erforderlich." state (now `components/settings/ManagerAccessRequired.tsx`, also used by `Users.tsx`), and the page sends no request. `/users` stays registered for managers only, as before.
- **Content:**
  - Heading "Dokumentverarbeitung" with "Stand: dd.mm.yyyy, HH:MM" (`generated_at`, Europe/Berlin).
  - Tiles "Dokumente nach Status" (Wartet auf Verarbeitung, Text wird gelesen, Wird aufgeteilt, Wird indexiert, Verarbeitet, Teilweise verarbeitet, Fehlgeschlagen) and "Aufträge nach Status" (Wartend, In Verarbeitung, Erledigt, Fehlgeschlagen). Unknown statuses are shown under their own name. Partial and Failed tiles are amber and red when above 0.
  - "Quoten" for the last 7 and 30 days: Partial and Failed rate as a percentage, plus counts. A rate without finished documents shows "–". The note says that the rates use the current status, not each processing run.
  - "Hängende Aufträge (N)": the reason (Sperre abgelaufen / Wartet zu lange), job and document id, attempts and minutes, and the thresholds. A job whose document belongs to a case links to that case's Dokumente tab ("Zur Fallakte"). A job without a case links to the Dokumente page ("Zu den Dokumenten"); there is no page for a single document. More than the 100 listed: "N weitere nicht angezeigt."
  - "Durchlaufzeit ab Upload (letzte 30 Tage)": median and 90th percentile ("4 Min. 12 Sek."; "–" without documents), with the note that it includes the waiting time in the queue.
  - "Aktualisieren" reloads; there is no automatic polling. An API error or an answer that is not a report (`isProcessingMonitoringData`) shows "Die Dokumentverarbeitung konnte nicht geladen werden." with "Erneut versuchen".
- **Differences from the proposal:** no "Verarbeitung wiederholen" or other action in this step. Document links go to the case's Dokumente tab or the Dokumente page.
- Layout not checked in a browser.
- Tests: `tests/ProcessingMonitoringPage.test.tsx` (20: numbers from a fixed response, "–" without finished documents, link targets, no polling, error and invalid answer, non-managers, `/users` still working); `tests/ApplicationShell.test.tsx` (sidebar current on the new route, redirect, non-managers on the route). All fail on the old code.

**Proposal for the interface (as written before it was built).** "Einstellungen" (today `/users`, managers only) becomes a page with two sections:

- **Benutzer:** the existing user administration, unchanged. `/users` keeps working.
- **Dokumentverarbeitung:** a new route, `/einstellungen/verarbeitung`, containing:
  - Status tiles: Wartend, In Verarbeitung, Teilweise, Fehlgeschlagen.
  - "Quoten" for 7 and 30 days, with the note "aktueller Status, nicht je Verarbeitungslauf".
  - "Hängende Aufträge": each entry links to its document and offers the existing "Verarbeitung wiederholen".
  - "Durchlaufzeit ab Upload (inkl. Wartezeit)": median and 90th percentile.
  - An "Aktualisieren" button, without automatic polling.

Backend tests after this step: 548 passing (528 before). Frontend unchanged: 152 passing, type check clean.

**Log lines without personal data.** The phase lines were private from the start; older log calls were not. Every log call in `backend/app` and `backend/scripts` was checked (logger calls and `print`; line numbers as of this step). The rule is the same as for the phase lines: ids, fixed words and counts only. The texts stay where they were: in the chunk metadata, in `documents.processing_error`, in the job's `last_error` and in the interface.

Caught exceptions are logged with `log_failure` (`services/processing_log.py`) instead of `logger.exception`. The line has no traceback. It carries the same message and ids as before plus `error_type` (class name), `error_category` (the word from `processing_failures`, e.g. `database`, `storage`, `unknown`) and `at=` (the innermost frame in our code, `module:line function`). The extra field `error_frames` lists every frame of the exception chain the same way. The type and location are in the message too, because the API process prints only the message. An exception message is never logged: a storage error names the path, and a database error repeats its SQL parameters (document text, summary text, task titles; see audit Q3-08).

| File:line | Before | Now |
| --- | --- | --- |
| `services/document_indexing.py:550` | WARNING with every warning text (attachment names) | `Document N indexed with K warnings` |
| `services/document_indexing.py:555` | INFO with every note text (attachment names) | `Document N indexed with K notes` |
| `services/pdf_vision.py:164` | extra field `file` = file name | without `file`; pages, characters, model |
| `services/image_vision.py:97` | extra field `file` = file name | without `file`; characters, model |
| `services/document_extraction.py:579` | DOCX part name and exception text | fixed word `comments`, `log_failure` |
| `services/document_extraction.py:591` | DOCX part name and exception text | fixed word `footnote`/`endnote`, `log_failure` |
| `services/document_extraction.py:979` | sheet title (document content) and exception text | sheet number, `log_failure` |
| `routes/ai.py:716` | traceback (embedding refresh after suggestion approval) | `log_failure` |
| `routes/ai.py:746` | traceback (stale embedding not deleted) | `log_failure` |
| `routes/ai.py:768` | traceback (automatic management summary) | `log_failure` |
| `routes/ai.py:1171` | traceback (management summary creation; SQL parameters) | `log_failure` |
| `routes/ai.py:1407` | traceback (embedding refresh after summary approval) | `log_failure` |
| `routes/documents.py:1080` | traceback (embedding refresh after case creation) | `log_failure` |
| `routes/cron_processing.py:42` | traceback (processing failure: storage path, file name) | `log_failure` |
| `scripts/document_worker.py:191` | traceback (case suggestion failure) | `log_failure` |
| `scripts/document_worker.py:203` | traceback (processing failure) | `log_failure` |
| `scripts/document_worker.py:230` | traceback (worker iteration; `finish` writes the error text) | `log_failure` |
| `routes/tasks.py:114, 236, 282` | `print(repr(exc))` (SQL parameters with task title and description) | `log_failure` with case or task id |

Checked and unchanged, because they contain only ids, counts or fixed words: `routes/ai.py:736` and `:821`, `services/ai_analysis.py:150`, `services/chunking.py:20` (tiktoken load error, no document data), `services/document_case_routing.py:95`, `services/processing_log.py:157` (phase lines), `scripts/document_worker.py:24, 35, 126, 176, 180, 196, 213, 225`. Two `log.exception` calls keep their traceback, because their SQL carries only ids, times, a fixed reason and the similarity: `document_worker.py:38` (lease renewal) and `:179` (automatic assignment). The `print` calls in `database.py`, `seed.py`, `backfill_document_jobs.py`, `migrate.py`, `seed_users.py` and `evaluate_case_routing.py` print paths of the env file, flags, counts or metrics.

Not changed, outside these log calls: `run_case_acceptance.py` and `run_insolvency_acceptance.py` print their result, the sources (file name, sender) and errors to the console. That is the output of a manual acceptance run, not a log. Uvicorn's access log (query strings) and its traceback for unhandled exceptions are not log calls in our code.

Tests: `tests/test_log_privacy.py` (20, one per changed call; all fail on the old code, 17 because a marker leaks and the 3 `tasks.py` tests because the old code wrote no log line). Each test puts markers in the file name, the storage path, the attachment name and the document text; at the exception sites the mocked error repeats them, and at the database sites it is a real `DataError` with the markers as parameters. The test checks every log record (message, extra fields and the formatted record including any traceback) and that the expected line is still written. Three existing tests checked the old lines and were adapted: `test_silent_failures.py` and `test_ai_suggestion_endpoints.py` now check `error_type` instead of `exc_info`, and `test_email_image_notes.py` checks the note count instead of the note texts. Backend 557 → 577 passing.

## Shorter AI outputs (prompt tuning)

Real outputs were too long and inconsistent for the one-line rows of the new interface. Only prompt text changed. The models in `schemas.py`, the data flow and the post-processing logic stay unchanged.

| Prompt | Change | Version |
| --- | --- | --- |
| `prompts/management.py` | `next_required_action`: exactly one action as a short command of at most about 10 words (example „Jahresabschluss 2022 anfordern“); no reasons, background or amounts. These go in `action_justification`, which now says so. The outdated line „= erkläre knapp, welche belegten Tatsachen …“ under `action_justification` is removed. `risk_comment`: the first sentence has at most about 15 words and names the critical point; details follow. | `management-v18-compact-critical-risk` → `management-v19-short-action-risk` |
| `prompts/document_analysis.py` | `proposed_next_action`: the same short-command rule. `risk_reason`: the same first-sentence rule. | `document-analysis-v9-natural-german` → `document-analysis-v10-short-action-risk` |
| `prompts/case_assistant.py` | New block `ANALYSIS_FORMAT_RULES`, appended to the `intelligence` and `report` tasks only. Chronology (`key_events`, `chronology`): `date` always TT.MM.JJJJ, only if the exact day is documented, otherwise null (also when only the month or year is documented). `event` is a short title of at most about 12 words, and `significance` is one sentence. Each item in `contradictions`, `information_gaps`, `unresolved_issues` and the report's `missing_information` starts with a short statement (at most about 15 words); details follow in a second sentence. `report_deadlines.date` stays ISO. | `case-assistant-v21-partial-document-hint` → `case-assistant-v22-compact-analysis-format` |

Decisions and notes:

- `DocumentAIAnalysis` has no `action_justification` field. The reasons for the document analysis action are left out of the action, because `suggested_summary` and `risk_reason` already carry the context.
- The retry correction in `services/management_summary.py` (sent when the latest development and the next action overlap) asked for „die inhaltliche Tiefe … nicht künstlich kürzen“. It now says that `next_required_action` stays a short command and that reasons go in `action_justification`. Only the text changed; the thresholds and logic are as before.
- None of the output models has field descriptions (`Field(description=...)`), so there was nothing to align. The schemas are unchanged.
- The frontend shows non-ISO chronology dates as they are (`utils/apiDate.ts`), so TT.MM.JJJJ needs no code change. A null date shows „Datum nicht eindeutig belegt“.
- The fixed lines the batch analysis adds to `information_gaps` (`intelligence_batches.py`, „Analyseumfang: …“) are not model output and are unchanged.
- The new prompt versions fit the `String(50)` `prompt_version` columns.

Tests: `tests/test_prompt_output_format.py` (9 static tests, no AI call: one per rule, the raised versions and the retry text with a stub; all fail on the old code). `test_task_prompts_remain_compact` (`test_ai_quality.py`) now measures each task prompt without the shared block, with the same limits, and gives the block its own limit. Before the change the `intelligence` task had 1045 of its 1200 characters. Backend 604 → 613 passing.

## Chat prompt consolidation

Phase 3 item, done in code on 3 December. `CHAT_CONVERSATIONAL_PROMPT` (`prompts/case_assistant.py`) is the whole system prompt of the KI-Assistent chat (task `question`, `case_qa.answer_case_question`). It had 16,221 characters in 11 sections, and many rules were stated in two to five of them. It now has 9,572 characters (59 %) in an intro and six groups, each rule once. Only the prompt text and the version changed.

**Length.** The plan said about a third. Measured: a terse version with every rule and every list of examples would be 7,509 characters (46 %); a third (about 5,500) would have meant cutting lists of examples (headings to avoid, case types, payment stages, points of objection), which can change behaviour. Decision of 3 December: full sentences close to the old wording, limit 10,000.

| Group | Rules |
| --- | --- |
| Intro | R1 |
| GRUNDLAGE UND QUELLEN | R2–R16 |
| KOMPAKTE FALLLOGIK | R17–R28 |
| ZAHLEN UND ZAHLUNGEN | R29–R35 |
| ADAPTIVE ANTWORTTIEFE UND NUTZERABSICHT | R36–R46 |
| ANALYSE UND URTEIL | R47–R58 |
| ANTWORTSTIL UND ABSCHLUSSPRÜFUNG | R59–R64 |

Rule inventory (old line numbers in `case_assistant.py` at v22; "also" = where the same rule was repeated):

| # | Rule | Old lines |
| --- | --- | --- |
| R1 | Case chat, analytical partner, not a document search engine; answer the question directly | 19; also 102 |
| R2 | Case facts only from the released excerpts of this request | 22; also 44 |
| R3 | Dialog helps with follow-ups and may point to documents, but is no evidence | 22; also 40 |
| R4 | No claim of a check of all files | 22; also 38, 49 |
| R5 | „in den aktuell ausgewerteten Auszügen nicht enthalten“ vs „im gesamten Fall nicht vorhanden“ | 38; also 49 |
| R6 | Not „nicht hochgeladen“ or missing; say the content cannot be checked with these excerpts | 39 |
| R7 | No absence claim from one retrieval selection | 40 |
| R8 | Document not in excerpts / detail missing / action not proven kept apart | 41 |
| R9 | `[S#]` right after each essential case fact | 25; also 73 |
| R10 | Only if the content supports it; a valid id alone proves nothing | 25; also 44, 73 |
| R11 | Ids local per request, never from the chat history | 27 |
| R12 | „Nicht belegt“ instead of an invented id | 24, 25 |
| R13 | No invented case-law citations | 25; also 105 |
| R14 | `claims`, `contradictions`, `missing_information`, `unsupported_statements` as findings trail | 24; also 73 |
| R15 | Requested table, list or columns exactly | 26; also 66 |
| R16 | Table: real file name and page, else „Quelle nicht eindeutig“, `[S#]` in the row | 26 |
| R17 | Internal classification (fact, party claim, intention, agreement, expert opinion, conclusion, plan, proven execution, change, contradiction, open question); output only relevant groups | 23; also 30, 33, 45, 70, 78, 81 |
| R18 | A party claim never becomes a confirmed fact | 81; also 72 |
| R19 | Real contradiction: same subject, period, scope, state of knowledge, comparable conditions; both sides with sources | 31; also 47 |
| R20 | Only those in `contradictions`; changes described as changes | 35 |
| R21 | Successive versions are not contradictions or automatic legal changes; replacement only if proven | 32; also 47, 78 |
| R22 | Announcement, claim or agreement proves no execution | 33; also 45, 81 |
| R23 | Missing confirmation is no rejection (`missing_information`) | 33; also 35 |
| R24 | „Nicht belegt“ ≠ „nicht geschehen“ | 49; also 81 |
| R25 | No causation from proximity; check evidence, counter-evidence, alternatives; no invented diagnoses, motives, liability | 46; also 87 |
| R26 | Unproven causes as hypothesis or open question, or left out | 48 |
| R27 | Never silently harmonise conflicting amounts, dates, numbers | 79 |
| R28 | Every case type; no foreign categories, industry checklists or forced legal view | 34; also 50, 74 |
| R29 | Compare amounts only on the same currency, net/gross, period, one-off/recurring, scope | 53; also 80 |
| R30 | Add only compatible, clearly additional items; otherwise leave the total open | 80 |
| R31 | Offer, invoicing, due date, payment promise, booking, credit, receipt kept apart | 55; also 80, 81 |
| R32 | Invoice or matching difference is no proof of payment, booking or offset, nor excludes a double charge | 55; also 90 |
| R33 | Payment promise is no proof of payment | 54 |
| R34 | No „bezahlt“/„beglichen“ without proven receipt | 54; also 67 |
| R35 | Matching share or difference proves neither method nor motive | 48; also 56 |
| R36 | Recognise the intent from the question and clear context | 59; also 96 |
| R37 | Fact questions direct and short | 60; also 104 |
| R38 | Complex questions substantial, with alternatives, counter-arguments, limits | 60; also 104 |
| R39 | Depth by question, evidence and wish, not case type | 61; also 104 |
| R40 | Short management summary: 90–150 words, ≤ 3 risks, steps only if asked | 103 |
| R41 | Recommendations, next steps, detailed risks only when asked | 96; also 61, 82, 83, 93, 104 |
| R42 | No automatic „Empfehlung“ / „Nächste Schritte“ section | 97 |
| R43 | Gaps named without turning them into a recommendation | 98 |
| R44 | Earlier recommendations not repeated unasked | 99 |
| R45 | An asked recommendation follows from the facts; conditional if documents are missing | 82 |
| R46 | Concrete, proportionate steps; no binding legal advice without basis | 83 |
| R47 | Work back from the question; own assessment, not a summary | 86; also 77 |
| R48 | Link findings from several excerpts instead of copying | 23; also 87 |
| R49 | Internal findings list (topic, evidence, counter-evidence, status, relevance) | 70 |
| R50 | Prioritise; a need for clarification is no proven error | 71; also 91 |
| R51 | Test the strongest counter-position; plausible ≠ proven | 88; also 72 |
| R52 | Objections by point of attack and target | 89 |
| R53 | Strongest point first; not every possibility on equal footing | 91 |
| R54 | Clear, limited conclusion; no false certainty or evasive warnings | 92 |
| R55 | Assumptions where decisive; gaps only if they could change the assessment | 105; also 92 |
| R56 | No invented contract contents, payment states, deadlines, court decisions | 105 |
| R57 | Case-law questions: no verified comparable judgments retrieved | 105 |
| R58 | No reliable answer: say what is open and the main missing proof | 106; also 49 |
| R59 | Fluent professional German, answer first | 64; also 19, 102 |
| R60 | No routine headings; headings or bold only for a report or a long answer | 65 |
| R61 | Paragraphs, not a numbered chronology; lists only on request; numbering 1., 2., 3. | 66 |
| R62 | No rigid templates | 99 |
| R63 | Think thoroughly, write selectively; no checklist, no step-by-step | 93; also 67, 76 |
| R64 | Silent final check before output | 67; also 72 |

Dropped, all true duplicates: the repeated copies in the "also" column; the numbered list „QUALITÄTSPRÜFUNG VOR DER ANTWORT“ (its items 2, 4 and 5 only repeated R17–R35; items 1, 3, 6, 7 are R47, R27, R45, R46); the separate pre-output check (line 67), merged with the comparison step (line 72) into R64; heading labels such as „(intern)“ and „(nur für den KI-Chat)“. Where copies differed, the merged rule keeps the union (e.g. the categories of R17, the conditions of R19, the case types of R28). No rule was weakened, none added.

**Version.** `case-assistant-v22-compact-analysis-format` → `case-assistant-v23-consolidated-chat`. The version is only written to audit rows (`routes/assistant.py`, `case_intelligence.py`); nothing compares it, so no case analysis turns „Veraltet“. It is shared by all KI-Assistent tasks, so analyses and reports are now also stored with v23 although their prompts did not change.

Not changed: `BASE_SYSTEM_PROMPT`, all `TASK_PROMPTS`, `ANALYSIS_FORMAT_RULES`, the brief functions, the frontend.

**Follow-up (open, not done).** `case_qa.answer_case_question` adds two more blocks to every chat request: the line „Behaupte niemals eine vollständige Prüfung …“ at the end of the system prompt, and `chat_analysis_lens` in the user message, which repeats about ten chat rules (findings list, counter-evidence, net/gross, invoice vs booking, intent). Merging them into the prompt changes the request, so it needs its own decision. `TASK_PROMPTS["question"]` never reaches the chat (the chat replaces the whole system prompt).

Tests: `tests/test_chat_prompt_consolidation.py` (133 static tests, no AI call): every rule R1–R64 present by a key phrase, each key phrase exactly once, no line or sentence twice, length below 10,000, the six headings in order, version raised. On the old code 105 fail (length, headings, version, and 51 of the 64 rules missing or stated more than once); the line and sentence check passes there too, because the old repetitions were reworded rather than copied. Existing tests adapted: `test_prompt_versions_raised` (`test_prompt_output_format.py`) and the version guards in `test_draft_generation_prompt.py` and `test_draft_review_prompt.py` now expect v23 (the brief prompt checks are unchanged); `test_ai_quality.py` no longer looks for „technischer Vorfall“, because the case types are listed once as „technische Störungen …“, which `test_case_workflows.py` checks. All other phrases the older tests check are kept word for word. Backend 783 → 916 passing.

Before and after on production: `docs/chat_question_set.md` (eleven questions with criteria; staging check below).

## KI-Chat: source markers and Frühere Fragen

Done in code on 3 December. Most of the change is in the frontend; the backend adds one field to the chat GET.

**Source markers.** A known marker in a chat answer was a superscript button showing only its number. `[S5][S8][S9][S12]` became the buttons `5` `8` `9` `12` with nothing between them. On screen this read as one number, and copying the answer (text selection; the chat has no copy button) gave `58912`. Now a run of markers, also with spaces between them, is one superscript group `[5, 8, 9, 12]`. Brackets and `", "` are real text, so a copy gives `[5, 8, 9, 12]`. Each number is still its own button, with the same label, `title` and jump to the source. An unknown id in a mixed run is plain text (`S7`, `title` "Quelle nicht zugeordnet"). Markers with no known source, and all markers outside the chat (Fallbericht, single question), stay raw `[S5][S8]` as before. The change is only in `inline()` in `AssistantMarkdown.tsx` (`SourceMarkerGroup`).

**Frühere Fragen.** New component `components/case-detail/assistant/ChatHistoryList.tsx`, placed between the chat header and the chat log. It needs only the chat messages and a callback, so it can move with the chat later.
- It is a collapsed "Frühere Fragen (n)" list of the user's own questions, newest first.
- Each row is one line with an ellipsis; the full question is in `title`. Date and time are in Berlin time (`formatGeneratedAt`, "01.12.2026, 10:30").
- The search field "Frühere Fragen durchsuchen" filters locally, with no request: every word must appear in the question or its answer. With no hit it shows "Keine Treffer für „…“.".
- A click scrolls to the question, focuses it, and highlights the question and its answer (the next assistant message) for 2 s.
- The list is hidden while the history loads and when there is no question.

**Backend.** `GET /cases/{id}/assistant/chat` now also returns `created_at` (`ChatMessagePublic`). The column `assistant_chat_messages.created_at` always existed, so no SQL change is needed. A value without a time zone is returned as UTC, so the browser never reads it as local time. Messages, order and limit are unchanged; the 200-message limit is in "Open follow-ups".

Tests:
- `Fronted/tests/CaseAssistantCitations.test.tsx` 2 → 5: the group `[5, 8, 9, 12]` with four buttons; the answer text has no merged digits; a guard that markers without a matching source stay raw.
- `Fronted/tests/ChatHistoryList.test.tsx` (8, new): hidden without questions, collapsed, count, newest first, one line plus `title`, Berlin time in winter and summer, search in question and answer with every word required, the no-hit text, the ids passed on click.
- `Fronted/tests/CaseAssistantChatHistory.test.tsx` (2, new): scroll, focus and highlight of question and answer; highlight gone after 2 s.
- `backend/tests/test_chat_history_created_at.py` (2, new).
- `CaseAssistantChatLoadError.test.tsx`: looks for the question inside the chat log, because the list now shows it too.

Old-code check on a scratch copy of HEAD ea83357: all new tests fail, except two guards that pass there too (raw markers without a source; other fields of the chat GET unchanged).

Counts: backend 916 → 918 passing, frontend 649 → 662, type check clean. Layout not checked in a browser.

**Frühere Fragen as a dropdown (3 December, frontend only).** The collapsible block above the chat log is gone. `ChatHistoryList.tsx` is still its own component with the same props (`messages`, `onSelect`).
- **Button.** An icon button with a clock (`aria-label` "Frühere Fragen") sits in the KI-Chat header; since the next change it is the only control there. A small badge shows the number of own questions. The button is hidden when there is no question and while the history loads.
- **Panel.** A click opens a panel (`role="dialog"`, about 380 px wide) anchored to the top right of the button, above the chat content. There are no tabs.
  - At the top is a search field with a magnifier, "Fragen durchsuchen …". It is focused on opening and filters as before.
  - Below it is one row per question, newest first. The question takes one truncated line, with the full text in its `title`. A short relative time sits on the right, with the full Berlin date and time in its `title`.
  - The list scrolls (`max-h-80`).
- **Relative time** (`relativeQuestionTime`, calendar days in Berlin time):
  - "jetzt" under 1 minute;
  - "N Min." under 1 hour;
  - "N Std." on the same day;
  - "gestern" on the day before (also when only 2 hours have passed across midnight);
  - "TT.MM." otherwise, or "TT.MM.JJJJ" for another year.
- **Selected row.** The question last jumped to has `aria-current`, a darker background and semibold text.
- **Keyboard and closing.**
  - The arrow keys move focus between the search field and the rows. Enter on a row jumps. Enter in the search field jumps to the first hit.
  - Escape closes the panel and puts focus back on the button.
  - A click outside closes the panel. A jump closes it too; focus is then on the question.
- **Jump.** Unchanged: scroll to the question and highlight the question and its answer for 2 s.
- **Layout change.** The chat `<section>` lost `overflow-hidden`, so the panel is not clipped when the chat is short.

Tests:
- `Fronted/tests/ChatHistoryList.test.tsx`: 8 → 13.
  - The button and badge; open and close; newest first.
  - Search.
  - Relative times with fake timers: "jetzt", "Min.", "Std.", "gestern" across midnight in Berlin, and the year change at 01.01.2027.
  - Keyboard, Escape and outside click.
  - The selected row and the ids passed on.
- `Fronted/tests/CaseAssistantChatHistory.test.tsx`: 2 → 4. The button in the header next to "Verlauf löschen"; hidden while loading; the jump closes the panel; the highlight is gone after 2 s.

Old-code check on a scratch copy of HEAD 57c7056: 15 of 17 tests fail. Two guards pass there too: nothing is shown without questions, and nothing is shown while the history loads.

Counts: frontend 662 → 669, backend 946 passing (unchanged), type check clean. Layout not checked in a browser.

**Verlauf löschen in the dropdown (3 December, frontend only).** "Verlauf löschen" left the KI-Chat header. It is now the last row of the "Frühere Fragen" panel.
- **Look.** Red text, with a line above it. It sits outside the scrolling list, so it stays visible with a long list and when the search has no hits.
- **Confirmation.** Unchanged: `window.confirm("Eigenen Chatverlauf dieses Falls dauerhaft löschen?")`, then `clearCaseChat`. An error shows as before in the chat alert. The panel closes before the confirmation appears.
- **Disabled.** The row is disabled while an answer is being written.
- **Keyboard.** The row is the last stop of the arrow keys; Enter runs it. Enter in the search field still jumps to the first hit.
- **Component.** `ChatHistoryList` gets the optional props `onClear` and `clearDisabled`. It still makes no request itself; the logic is `clearChatHistory()` in `CaseAssistant.tsx`.
- **Side effect.** A history with only assistant messages and no own question has no dropdown, and so no clear row. This does not occur in practice.

Tests:
- `Fronted/tests/ChatHistoryList.test.tsx` 13 → 18. The last row is red and sits below a line, also with no hits; a click calls `onClear` and closes the panel; the arrow-key stop and Enter; disabled; no row without `onClear`.
- `Fronted/tests/CaseAssistantChatHistory.test.tsx` 4 → 7. The header holds only the clock button; cancelling keeps the history; confirming calls `clearCaseChat(12)` and empties the chat; an error shows as an alert.

Old-code check on a scratch copy of HEAD 24ed3e1: 8 of 9 new tests fail. The guard "no row without `onClear`" passes there too.

Counts: frontend 669 → 677, backend 946 passing (unchanged), type check clean. Layout not checked in a browser.

## KI-Chat: Gespräche

Done in code on 3 December. Backend, SQL and frontend.

**Problem.** Each user had one endless history per case. Follow-up context and the search text of a chat question were built from the last 16 messages of that history, even when they were about another topic. The only way to start fresh was "Verlauf löschen", which deleted everything.

**Data.** New table `assistant_chat_conversations`:
- Columns: `id`, `case_id`, `user_id`, `title`, `created_at`, and `updated_at` (the time of the last message).
- Foreign keys: `case_id` and `user_id` with `ON DELETE CASCADE`.

New nullable column `assistant_chat_messages.conversation_id`, with `ON DELETE CASCADE`. Model: `models.AssistantChatConversation`.

**SQL file `sql/chat_conversations.sql`.** It creates the table, its index, the column and its index. Then it puts the existing messages of every user per case into one conversation "Bisheriger Verlauf", dated from the first to the last message, so nothing is lost. The backfill touches only messages without a conversation, so a second run changes nothing. Running it again right after the deploy collects messages that the old backend wrote in the meantime. Not run by us (file only); order and deploy steps in `docs/staging_setup.md` (row 13).

**Rights.** As before: every user sees and changes only their own conversations, with case view access. A conversation of another user or of another case is answered with 404 "Gespräch nicht gefunden", never 403, so the answer does not tell whether it exists.

**Endpoints** (`routes/assistant.py`):

| Endpoint | Does |
| --- | --- |
| `GET /cases/{id}/assistant/conversations?q=` | Own conversations of the case, newest activity first (`updated_at desc, id desc`). With `q`, every word must appear in the title or in a message of the conversation (question or answer). Case is ignored; `%`, `_` and `\` count literally. |
| `GET /cases/{id}/assistant/conversations/{cid}/messages` | The messages of one conversation, as the old chat GET: marked sources (audit 3.9), `created_at` with UTC offset; the newest 200, oldest first (since the fix in "KI-Chat: follow-up search text and newest 200 messages"). |
| `POST /cases/{id}/assistant/chat` | Body `{message, conversation_id}`. A given id is checked before the AI call (404 costs no AI query). Without an id, a new conversation is created after a successful answer. Its title is the first question on one line, at most 80 characters, cut at a word and ended with "…". The answer now also carries `conversation_id`. A failed AI call creates nothing. |
| `DELETE /cases/{id}/assistant/conversations/{cid}` | Deletes one own conversation with its messages. |

Removed: `GET` and `DELETE /cases/{id}/assistant/chat` (whole history).

**Follow-up context and search text.** These are built from the last 16 messages of the **current conversation only**. In a new conversation the question is sent alone. `build_chat_context` was unchanged here; its line breaks were fixed later (section "KI-Chat: follow-up search text and newest 200 messages").

**Frontend.**
- **Header.** The KI-Chat header has two icon buttons. The clock opens "Gespräche"; its badge is the number of conversations, and it is hidden while loading and when there is none. Next to it is "Neues Gespräch" (chat bubble with plus). It is disabled while an answer is being written and when the chat is already a new, empty conversation.
- **On open.** The conversation with the newest activity is loaded. Without any, the chat starts empty.
- **Panel "Gespräche"** (`ChatHistoryList.tsx`, adapted):
  - The search field "Gespräche durchsuchen …" is at the top.
  - Below it is one row per conversation. The title takes one truncated line, with the full text in its `title`. On the right is the relative time of the last activity, in the same format as before ("jetzt", "5 Min.", "2 Std.", "gestern", "TT.MM.", "TT.MM.JJJJ"), with the full Berlin time in its `title`.
  - The open conversation has `aria-current`, a darker background and semibold text.
  - A click on another row loads that conversation.
- **Search.** It asks the server 250 ms after typing stops, and an older answer never replaces a newer one. With no hit the panel shows "Keine Treffer für „…“."; if the search fails, "Die Suche konnte nicht ausgeführt werden.".
- **Jump to a question.** During a search, the open conversation's row lists its own matching questions (every word in the question or its answer), newest first. A click scrolls to the question and highlights the question and its answer for 2 s, as before.
- **Delete.** A small trash icon on each row (`aria-label` "Gespräch löschen: …") asks "Dieses Gespräch dauerhaft löschen?". When the open conversation is deleted, the chat switches to an empty new conversation. While an answer is being written, the panel neither deletes nor switches.
- **Removed.** The "Verlauf löschen" row is gone.
- **Keyboard.**
  - The arrow keys move between the search field, the conversation rows and the question rows. The trash icons are reached with Tab.
  - Enter in the search field opens the first hit.
  - Escape and a click outside close the panel. Closing also clears the search.
- **Load errors.** If the list cannot be loaded, the chat shows "Der Chatverlauf konnte nicht geladen werden." as before. If one conversation cannot be loaded, it shows "Das Gespräch konnte nicht geladen werden.". In both cases "Erneut versuchen" reloads what failed.

**Side effects.**
- A message that the old backend writes between the SQL run and the deploy has no conversation and is not shown until the SQL file has run a second time (see `staging_setup.md`).
- A browser that still has the old frontend loaded gets an error for the chat history until it reloads the page.

Tests:
- `backend/tests/test_chat_conversations.py` (27, new). The suite runs on in-memory SQLite; retrieval, the AI answer and the audit log are stand-ins.
  - List: only own conversations of the case, newest first.
  - Search: in the title, in a question and in an answer; every word required; case ignored; `%` and `_` count literally.
  - Messages of one conversation; 404 for another user's conversation, a conversation of another case, and an unknown id.
  - New conversation with its title, also shortened at a word; adding to a conversation moves it to the top.
  - A foreign id gives 404 with no AI call and no row.
  - Follow-up context only from the own conversation, never another user's; none in a new conversation.
  - A failed answer creates nothing.
  - Delete own only; the old whole-history routes are gone; every route checks case access.
- `test_schema_consistency.py` +3: the SQL file matches the model; `conversation_id` with `ON DELETE CASCADE`; the backfill "Bisheriger Verlauf" only for messages without a conversation, per case and user.
- Adapted to the messages endpoint, with the same assertions: `test_chat_history_created_at.py` and the chat case in `test_chunk_references_after_reindex.py`.
- `Fronted/tests/ChatHistoryList.test.tsx` 18 → 25 (rewritten for the new props):
  - button and badge; rows, selection, opening;
  - relative times in Berlin time;
  - the trash icon, and the panel while an answer is written; no "Verlauf löschen";
  - search with a delay, question hits, no hits, older answers ignored, search error, deleted hits dropped, a fresh list after closing;
  - keyboard and closing.
- `Fronted/tests/CaseAssistantChatHistory.test.tsx` 7 → 14:
  - the two header buttons; the newest conversation on open; empty without conversations; nothing while loading;
  - loading a conversation and its load error with retry;
  - Neues Gespräch, then the first message with `null` and the next with the new id; sending into the open conversation;
  - delete: cancel, another conversation, the open one, and an error;
  - the jump through a search hit and the end of the highlight after 2 s.
- `CaseAssistantChatLoadError`, `CaseAssistantCitations`, `CaseAssistantPartialCoverage` and `UnavailableSources` now use the new functions and URLs, with the same assertions.

Old-code check on scratch copies of HEAD 1c23f2d.
- **Backend.** Without the new model, none of the new tests can be collected. With only the new `models.py` copied in, 25 of 29 fail, and so do the 3 adapted GET tests. Four pass there too:
  - "failed answer creates nothing" (a guard);
  - the three "delete a foreign conversation" cases (HEAD has no such route and also answers 404).
- **Frontend.** 37 of 39 tests in the two rewritten files fail, as do all adapted chat tests. Two guards pass there too: nothing without conversations, and nothing in the header while loading.

Counts: backend 946 → 976 passing, frontend 677 → 691, type check clean. Layout not checked in a browser.

## KI-Chat: acceptance and rejection evidence for legal questions

Done in code on 3 December. Backend only (`services/case_qa.py`, task `question` of `retrieve_case_evidence`).

**Problem.** In production the chat was asked „siehst du rechtlich einen Ansatzpunkt um die Rechnungen abzuwehren?“. It built its strongest argument on "no unconditional acceptance" and never mentioned the other side's written confirmation of 6 October, which an earlier answer had cited. The confirmation was not among the excerpts. The question contains none of the words of the `broad_question` regex („rechtlich“, „Ansatzpunkt“, „abzuwehren“ are not in it). So it got one search, which follows the question's wording (threshold 0.30, limit 16, 16 excerpts). A confirmation email does not rank in that search.

**Detection.** `LEGAL_ASSESSMENT_PATTERN` is a regex with no AI call, on the same latest-question text as `broad_question`. It covers:
- legal assessment: rechtlich, Rechtslage, Rechtsposition, juristisch, legal
- objections and defence: Einwendung, Einwand, abwehren, wehren, anfechten, bestreiten, zurückweisen, objection
- claims: Anspruch, (un)berechtigt, durchsetzbar, Zahlungspflicht, Haftung, haftbar, Verjährung, claim, liability, enforceable
- risks: Risiko and compounds such as Prozessrisiko, Erfolgsaussicht
- contract status: (un)wirksam, zustande gekommen, verbindlich, Vertragsstatus, kündigen, Rücktritt, Widerruf

Left out on purpose:
- „Widerspruch“ and „widersprechen“: they also mean contradiction, and „Welche Widersprüche …“ must keep its three searches.
- „Rechnung“, „Forderung“ and „Vertrag“ alone: these are fact-question words.
- The evidence words themselves.

In `docs/chat_question_set.md`, questions 7, 11 and 12 trigger; 1–6 and 8–10 do not. A false positive („Ist die Maßnahme wirksam?“) costs only the two searches and up to four places.

**Searches.** `CONTRACT_STATUS_SEARCH_TEXTS` are two fixed keyword texts in the style of `EVIDENCE_SEARCH_TEXTS`:
- acceptance: Bestätigung, Annahme, Zustimmung, Freigabe, einverstanden, Auftrag, and the participles
- rejection: Widerspruch, Ablehnung, Kündigung, and the participles

They run without the question in front, so that they find what the question's own search misses. Each text gets `retrieve_chunks` (same case scope and access rules, threshold 0.20 as the `evidence` task, limit 8). The searches are best-effort: a failure leaves the base selection. A failure of the primary search is still raised.

**Merge.** The base selection runs unchanged. `retrieval.merge_evidence_hits` merges the two extra searches: no duplicate chunks, best similarity, turns per document. Chunks already in the base selection are dropped, and the first `CONTRACT_STATUS_SLOTS` = 4 take reserved places: `base[:max_chunks - n] + extra`. Only the weakest tail of the base selection gives way. A confirmation already in the base takes no place and pushes nothing out. The base hits are not passed into `merge_evidence_hits`: it orders documents by best similarity, and similarities from differently worded searches are not comparable, so it could drop the primary anchors or still rank the confirmation out.

The limits are unchanged:
- at most `max_chunks` (18) from the selection
- `select_prompt_chunks` cap 18, 2,400 characters each
- `sources[:18]` in `answer_case_question`

The prompt does not grow.

**Cost per chat question** (call counts asserted in the tests with mocks):

| Question type | Embedding requests | Vector queries |
| --- | --- | --- |
| Not legal (fact question) | 1 (unchanged) | 1 (unchanged) |
| Not legal, broad | 3 (unchanged) | 3 (unchanged) |
| Legal, not broad (question 12) | 1 → 3 | 1 → 3 |
| Legal and broad („Welche Risiken …“) | 3 → 5 | 3 → 5 |

- Each extra embedding request has one input: 34 and 21 tokens (cl100k_base), 55 tokens per legal question.
- Each extra vector query returns at most 8 rows.
- The extra calls run one after another, like the existing angles. The texts are fixed, so their embeddings could later be cached per process; not done.

**Prompt.** Unchanged. The confirmation was missing from the excerpts. Once it is there, the existing rules already require weighing it: R51, R23, and „Gegenbelege“ and „Gegenposition“ in `chat_analysis_lens`. If question 12 still leaves it out although it is among the sources, the proposal is one sentence in `chat_analysis_lens` (not versioned): „Enthalten die Auszüge eine Bestätigung, Annahme, Zustimmung, Freigabe, Ablehnung, einen Widerspruch oder eine Kündigung, gewichte sie bei rechtlichen Bewertungen ausdrücklich.“ Not built; decision after the staging check.

**Tests.** `tests/test_chat_contract_evidence_retrieval.py` has 28 tests and runs with mocked embedding and retrieval:
- The production question runs 3 searches, with the two extra at 0.20 and limit 8.
- Each legal question adds exactly 2 searches (5 for legal and broad).
- Twelve other questions, among them questions 1–6 and 8–10 of the set, run the same number of searches and give the same selection as without the feature.
- The confirmation missed by the base search is selected and survives `select_prompt_chunks`.
- With a full broad base: 18 excerpts, 4 extra, base[:14] kept.
- `limit=8`: at most 4 extra chunks, and no duplicates.
- A confirmation already in the base is not added twice.
- The extra searches are best-effort; a failure of the primary search still raises.
- The token bound of the extra texts.

Old-code check on a scratch copy (working tree with case_qa.py from HEAD ea83357, without .env): 14 fail and 14 pass. The ones that pass there too are the guards: the twelve other questions, the duplicate check and the failure of the primary search.

Counts: backend 918 → 946 passing, frontend 662 unchanged, type check clean.

Not checked locally: real embedding similarities. Whether the 6 October confirmation ranks among the top hits of the acceptance search shows only on production (staging check below).

## KI-Chat: follow-up search text and newest 200 messages

Done in code on 3 December. Backend only (`routes/assistant.py`).

**Follow-up search text.** A follow-up such as „Und was bedeutet das für die Verjährung?“ is meant to be searched together with the previous user question of its conversation (`retrieval_question` in `services/case_qa.py` adds "Vorherige Nutzerfrage: …"). `build_chat_context` joined the dialog with a literal `\n` (backslash and n) instead of a line break, so the whole dialog was one line. `retrieval_question` then found no line starting with `user:`, and the search ran on the follow-up alone. The AI also saw the literal `\n` characters in the dialog. Fixed: real line breaks. Nothing else in the context changes (same selection, budget and labels).

**Newest 200 messages.** `GET /cases/{id}/assistant/conversations/{cid}/messages` returned the oldest 200 messages of a conversation, so from message 201 on the newest turns were missing (follow-up from the history list). It now takes the newest 200 (`id desc, limit 200`) and returns them oldest first, as before. Older messages beyond 200 are not shown; there is no paging.

Tests in `backend/tests/test_chat_conversations.py` (27 → 29):
- Follow-up end to end: chat route, `build_chat_context` and the real `retrieve_case_evidence`; only the embedding and the vector search are stand-ins. The first search text is the follow-up plus "Vorherige Nutzerfrage: Wann ist die Lieferfrist?" from the same conversation, with nothing from another conversation or user. The question sent to the AI contains no literal `\n`.
- 205 messages in one conversation: the newest 200 (ids 1006–1205), in ascending order.

Old-code check on a scratch copy of HEAD 845daca with only the new test file: both new tests fail. The follow-up test fails because the search text was the bare follow-up; the messages test fails because it got ids 1001–1200. All other tests pass there.

Counts: backend 976 → 978 passing, frontend 691 (unchanged), type check clean.

## Phase 3 cleanup: KI-Assistent → KI-Chat

Done in code on 3 December. Entwurf erstellen, Schriftsatz prüfen, Sachverhalt, Risiken & Widersprüche and Was ist zu tun? now cover what "Schriftsatzvorbereitung" and "Fallbericht erstellen" did, so both are gone from the tab, frontend and backend. The KI-Chat (Gespräche, Neues Gespräch, search, jump to a question, source markers) works as before. No database change, no new dependency.

**Tab.** "KI-Assistent" is now "KI-Chat" at `/cases/:id/ki-chat`, in the same last place of the tab bar. `ki-assistent` is in `FORMER_CASE_TAB_URL_NAMES`, so old links and bookmarks redirect to `ki-chat` (history entry replaced). The old header "KI-Assistent", its intro sentence and the button row (KI-Chat toggle, "Fallbericht erstellen" with Kurzbericht / Detailbericht, "Schriftsatzvorbereitung") are gone. The tab shows one notice line, „Antworten stammen nur aus den für Sie freigegebenen Falldokumenten und sind keine rechtliche Prüfung.“, then the chat box. The chat's fallback error now reads „Die Anfrage an den KI-Chat konnte nicht verarbeitet werden.“ The notice on Schriftsatz prüfen names "KI-Chat" instead of "KI-Assistent".

**Removed.**
- Frontend, `CaseAssistant.tsx`: the brief form and its views, the report views and tables, the shared result panel, and views reachable only through it or the never-set `intelligence` state (`CaseIntelligenceView`, `WorkStatusView`, `ChronologyView`, `EvidenceOverview`, `EntitiesView`, `EvidenceList`, `SourcesDisclosure`). The props `canEdit` and `onTaskCreated` were removed too. `services/ai.ts`: the brief types, the `report_*` / `brief_*` response fields, `queryCaseAssistant` and `getCaseAssistantWorkStatus`.
- Backend: the task types `brief_evidence`, `brief_outline`, `brief_draft`, `brief_review` and `report`, with their prompts (`TASK_PROMPTS`), schemas (`AssistantBrief*`, `AssistantReport*`, `brief_context`, 7 fields of `CaseAssistantModelAnswer`), retrieval branches, source validation, audit source lists, `build_brief_context_text` and `build_task_request_text`. The route `GET /cases/{id}/assistant/work-status` was removed; its only caller was the report button. `build_case_work_status` stays, because the analysis snapshot shown in Was ist zu tun? uses it.
- Scripts: `run_case_acceptance.py` lost the brief tasks; `run_insolvency_acceptance.py` now uses `chronology` (same question, terms and month gates; it was not run here, since it needs the real database).

**Kept, because the KI-Chat or the case analysis uses it.** `POST …/assistant/query` (the chat calls it in-process with `question`; it also serves chronology, evidence, entities and intelligence), `answer_case_question`, `retrieve_case_evidence`, the source building and validation, `BASE_SYSTEM_PROMPT`, `CHAT_CONVERSATIONAL_PROMPT`, `ANALYSIS_FORMAT_RULES`, the remaining task prompts, the analysis schemas, `ai_audit`, all chat routes and the intelligence routes. In the frontend: the whole chat, `ChatHistoryList`, `AssistantMarkdown`, `SourceBadges`, `CoverageView` and the chat and intelligence functions in `ai.ts`.

**Removed task types.** `POST …/assistant/query` with one of the five removed types (also with an old `brief_context`) gets **410** with the fixed text „Diese Funktion gibt es nicht mehr. Nutzen Sie die Reiter „Entwurf erstellen“, „Schriftsatz prüfen“, „Sachverhalt“, „Risiken & Widersprüche“ oder „Was ist zu tun?“.“ The request is refused after the case check and before the audit row, the search and the AI call. An unknown type still gets 422.

**Prompt version.** `CASE_ASSISTANT_PROMPT_VERSION` v23 → `case-assistant-v24-without-brief-report`, for two changes that reach the model:
- `ANALYSIS_FORMAT_RULES`, sent with every case analysis (`intelligence`), lost the line about `report_deadlines`, because that field no longer exists.
- The structured-output schema (`CaseAssistantModelAnswer`), sent with every chat and analysis request, lost 7 optional fields these tasks always left empty.

The chat request text is unchanged (`question.strip()`, as `build_task_request_text` returned for every remaining task). The version is only written to audit rows. Nothing compares it, so no analysis turns "Veraltet".

**Old data.** Untouched. `ai_queries` rows with removed task types still load (free `task_type` text, no API returns them). Stored chat answers with `report_*` / `brief_*` keys still load through the messages route (`response` is a plain dict), and the frontend ignores unknown keys.

**Tests removed** (17, they covered only removed code):
- `test_case_qa.py` (15): `Phase5FBriefEvidenceTests` (3), `Phase5GBriefOutlineTests` (3), `Phase5HBriefDraftTests` (3), `Phase5IRedReviewTests` (3), `ReportFinanceValidationTests` (1), `ReportClassificationTests` (2).
- `test_draft_generation_prompt.py::test_brief_prompts_and_assistant_version_are_unchanged`.
- `test_draft_review_prompt.py::test_brief_review_and_assistant_version_are_unchanged`.
- Frontend: none; no test covered the brief or report UI.

**Tests added and changed.**
- New `backend/tests/test_assistant_cleanup.py` (18): 410 with the exact text for each removed type and for brief types with a `brief_context`, with no audit row, search or AI call; work-status 404; a question query still answers and is audited with v24; a chat answer has no removed fields (response and stored JSON); schema, task prompts, format rules and version. Guards: an unknown type still gets 422; old `ai_queries` rows and an old stored chat answer still load.
- Changed: `test_ai_quality.py` (five task prompts), `test_prompt_output_format.py` (format rules for intelligence only, v24), `test_chat_prompt_consolidation.py` (v24), `test_evidence_coverage.py` (`intelligence` instead of `brief_review`), `test_document_role.py` (docstring).
- New `Fronted/tests/KIChatTab.test.tsx` (2): no Fallbericht, Schriftsatzvorbereitung, button row, header or intro sentence; the notice and the chat box are the content.
- Changed: `caseTabs.test.tsx` and `CaseDetailTabs.test.tsx` (KI-Chat at `ki-chat`, same place, plus a redirect row for `ki-assistent` in each), `DraftReviewTab.test.tsx` (notice says KI-Chat), `CaseAssistantChatHistory.test.tsx` and `CaseAssistantChatLoadError.test.tsx` (fallback text), `CaseDetailLoadFailures.test.tsx` (mock text).
- The KI-Chat and the case analysis are covered unchanged by the existing chat, case_qa, case intelligence and document role suites and the CaseAssistant / ChatHistoryList / Sachverhalt / Risiken frontend tests.

Old-code check on a scratch copy of HEAD 222ab31 with only the new and changed test files:
- Backend: 20 fail. These are all 15 non-guard tests of `test_assistant_cleanup.py` (on old code a removed type gets 200, work-status 200, the answer has the removed fields, and the version is v23) and the 5 changed version and task-set tests. The 3 guards pass.
- Frontend: 10 fail: both KIChatTab tests, the 6 tab and redirect tests, the DraftReviewTab notice and the chat fallback text.

Counts: backend 978 → 979 passing, frontend 691 → 695, type check clean.

## Automatische Analyse nach Upload

Done in code on 4 December. After an upload, the user finds the document analyses, a refreshed Sachverhalt/Risiken snapshot and a Pending management summary waiting for review, without clicking "KI analysieren". Nothing is applied to the case: every result stays a suggestion until a person approves it, as before. No database change, no SQL file, no new dependency.

Decisions (4 December):
- The case refresh covers the case intelligence (Sachverhalt/Risiken) and the management summary, like the bulk button "Dokumente analysieren & KI-Zusammenfassung erstellen".
- The existing rule stays: a new document analysis sets the other Pending suggestions of the case to Outdated. After a batch of 20, KI-Prüfung shows the newest analysis; the 19 others stay approvable through the API, and in Dokumente all 20 show "Analyse abgeschlossen".

**Document analysis in the worker** (`scripts/document_worker.py`, `_analyze_document`). After indexing and routing, the worker runs the analysis of the button. The body of `POST /documents/{id}/analyze` moved into `run_document_analysis` (`routes/ai.py`); the endpoint calls it unchanged. It runs as the owner of the upload batch, with the button's rights: an active Manager or User with edit rights on the case. It is skipped (phase line `analysis outcome=skipped`, no AI call) for:
- a draft;
- a document that is not indexed, has no chunks, or has no active upload owner;
- a document that already has an analysis of the current text.

A document without a case is skipped without a phase line.

**One analysis per text version.** Every analysis stores `trigger` (`manual` or `worker`) and `source_text_sha256` (SHA-256 of the chunk texts in order) in `raw_response`. A row of any status with the same hash counts as current. A row from before this change, which has no hash, counts as current if it is newer than `processed_at`. Therefore none of these analyses a document again:
- a worker retry or a job claimed again after a crash;
- "Verarbeitung erneut starten" with the same text;
- a failed analysis.

New text is a new version and is analysed.

**Failures never fail the job.**
- A failed analysis is rolled back and stored as a row with status `Failed`. That row holds only the ids, the text hash and the failure category in `raw_response`; there is no text.
- Logged as `log_phase(..., "analysis", outcome="failed", error=<category>)` plus `log_failure` "Non-fatal document analysis failed: document=… job=… attempt=… case=…". There is no exception text.
- The job ends Ready, and the next document is processed.
- `GET /cases/{id}/ai-suggestions` leaves out `Failed` rows, so KI-Prüfung and the pending count never see them.

**Case refresh once per batch** (`_refresh_related_cases`, `services/auto_analysis.py`). After every job, including a failed one, the worker checks these cases: the document's own case, and the cases of every document in the same upload batch. A case is refreshed when both of these hold:
- **Due:** an automatic analysis of the case is newer than its newest snapshot, and no intelligence query of the case (`ai_queries`) has failed since then.
- **Quiet:** no other job is pending or running for an evidence document of the case, or for a still-unassigned document of the same batch (it may still be routed into this case). A job that will be retried after a transient failure still counts as running.

So 20 uploads into one case lead to one refresh, after the 20th document. The refresh runs as the creator of the newest automatic analysis:
- `build_case_intelligence(force_refresh=True)`
- then `_create_management_summary_record`

Each part is non-fatal on its own ("Non-fatal case refresh failed: case=… stage=intelligence|summary"). A failed intelligence query is recorded by `mark_ai_query_failed`; it shows the case as failed and stops further automatic attempts. The editor can still start the analysis in Sachverhalt or Risiken.

**Status.** `GET /cases/{id}/analysis-status` (view rights, no AI call) returns `case_status` (`running`, `done`, `failed` or null) and `finished_at`. It also returns per evidence document `pending` (its job is pending or running), `done` or `failed` (from the newest analysis row).
- In the case header, next to "KI-Vorschläge prüfen", a chip shows one of:
  - "Automatische Analyse läuft"
  - "Automatische Analyse abgeschlossen · TT.MM.JJJJ, HH:MM"
  - "Automatische Fallanalyse fehlgeschlagen"
- While the analysis runs, the status is re-read every 5 s for at most 3 minutes (`useDocumentPolling`, moved from Entwurf erstellen into `useDocumentPolling.ts` unchanged). When it finishes, the documents and the pending count are re-read without remounting the page.
- In Dokumente, each row shows "Analyse ausstehend", "Analyse abgeschlossen" or "Analyse fehlgeschlagen". The last one comes with "Erneut analysieren" for editors, which calls the existing `POST /documents/{id}/analyze`.

**AI calls per uploaded document (worker).** Indexing, OCR and routing are unchanged.

| Step | Calls |
| --- | --- |
| Document analysis (new) | 1 query embedding + 1 structured call; +1 re-ask only when the next action repeats the development (≥ 0.55 overlap). Not repeated on a retry or a re-index with the same text. |
| Case refresh (new), once per batch and case | Case intelligence: 1 structured call per part of the case file (24,000 characters or 12 sources), +1 grouping call when there is more than one part; no embedding. Management summary: 1 query embedding + 1 structured call (+1 re-ask). |

A batch of 20 documents into one case costs 20 × (1 embedding + 1 call) plus one refresh. For a case file of three parts, that refresh is 3 + 1 + 1 calls and one embedding.

**Not covered.** The cron runner (`routes/cron_processing.py`) does not analyse automatically, the same as routing (follow-up below).

**Tests.**
- New `backend/tests/test_auto_analysis.py` (15) runs the real worker on in-memory SQLite. Storage, embeddings, retrieval and every AI call are mocked; the real `build_case_intelligence` runs with only `analyze_batches` mocked. It covers:
  - analysis of a case document assigned at upload and of an auto-assigned one;
  - a re-index with the same text, and new text;
  - a retry of the same job;
  - the five skips (draft, unassigned, same text, old row without a hash, no upload owner);
  - `trigger=manual` from the endpoint;
  - a failing analysis: job Ready, `Failed` row without text, the next document analysed, no text in the log, not in the list, not repeated, retry through the endpoint;
  - a failing refresh: job Ready, case failed, not repeated;
  - exactly one refresh after the last of three documents;
  - a refresh delayed by an unassigned batch document;
  - one refresh per case for a batch across two cases;
  - no status for a case without automatic analysis.
- Frontend:
  - New `tests/CaseAnalysisStatus.test.tsx` (7): the chip states and Berlin time; polling while running, stopping once done, `onFinished` once, the 3-minute limit.
  - `DocumentsTab.test.tsx` (+4): the three chips, the retry with the existing endpoint, the error text, no retry without edit rights.
  - `CaseDetailTabs.test.tsx` (+3): the header chip and document chip, no chip without automatic analysis, the page stays usable when the status fails to load. The expected GET count on opening the case is now 7 instead of 6; the status is one more read, and switching tabs still reads nothing.

Old-code check on a scratch copy of HEAD 50b25af with only the new and changed test files:
- Backend: 10 of 15 fail. The 5 skip cases pass, because the old code never analyses.
- Frontend: all 14 new tests and the 2 changed count tests fail. The `CaseAnalysisStatus` suite does not load (new module).

Counts: backend 982 → 997 passing, frontend 695 → 709, type check clean.

## Several deadlines per case (step 25)

**Goal.** Heute wichtig and Diese Woche show every deadline found in the documents, each with its preparation start, without anyone typing it in. A deadline from a document stays a suggestion ("unbestätigt") until a person confirms it, but it is never hidden.

**Three parts.** Each can be deployed on its own. They must go out in this order, because suggested deadlines from part 3 would not reach the dashboards before part 2.

| Part | Content | Schema | State |
| --- | --- | --- | --- |
| 1. Deadline list | Table `case_deadlines`, migration of `primary_deadline`, preparation lead per type, API, "Fristen" in Was ist zu tun?. The ranking is unchanged. | `sql/case_deadlines.sql`, the only schema change of the step | Done in code on 7 December |
| 2. Ranking and dashboards | `case_ranking` uses every open deadline (confirmed and suggested), with the preparation start as the relevant date. Heute wichtig and Diese Woche show the deadline, its type, "Vorbereitung ab …" and "unbestätigt". Diese Woche gets back "Eine unbestätigte Frist wird nicht als gesichert dargestellt." | None | Done in code on 7 December |
| 3. Extraction | The document analysis returns every deadline of a document (type, date, description, verbatim passage, page); they are stored as `suggested`. A new analysis outdates only suggestions of the same document. KI-Prüfung points to the deadline list. New prompt version. | None (uses the columns from part 1) | Done in code on 7 December |

Part 3 keeps dates that are not deadlines out in four ways:
- **The prompt** defines a deadline as a future date by which someone in the case must act, or from which a legal consequence follows. It names what is not a deadline: document and invoice dates, service and delivery periods, instalment periods, dates mentioned only as history, and offers that had already expired.
- **A verbatim quote** containing the date is required for each item.
- **A code check** after the call drops an item whose quote is not in the analysed text or does not contain the date. The drop is noted in `uncertainty_notes` and, since the part 3 follow-up, kept as an item that KI-Prüfung shows (see "Part 3 follow-up: deadlines without a fixed date").
- **No duplicates:** nothing is suggested when the case already has an open, rejected or done deadline with the same date and type. Done deadlines were added on 7 December, so a finished deadline is not proposed again.

### Part 1: deadline list (done in code on 7 December)

**Schema** (`backend/sql/case_deadlines.sql`; apply in Supabase **before** deploying the backend; safe to run again):
- Table `case_deadlines`, columns:
  - case, due date and type;
  - a short description of up to 500 characters;
  - source document, page, passage and the AI suggestion it came from;
  - preparation lead in working days, from 0 to 60;
  - status;
  - who created, confirmed, and rejected or closed it, and when.
- Check constraints:
  - status: `suggested`, `confirmed`, `rejected`, `done`;
  - type: Antwortfrist, Zahlungsfrist, Gerichtsfrist, Gerichtstermin, Vertragsfrist, Verjährung, Sonstige;
  - lead days: 0 to 60.
- Two indexes and RLS. The table is also added to `security_all_tables.sql`.
- Source fields hold document, page and passage instead of a chunk id, because chunk ids change on re-indexing (audit 3.9).
- **Backfill:** every existing Hauptfrist becomes a confirmed deadline of type "Sonstige", described as "Bisherige Hauptfrist", with lead 3 and no creator.

**Hauptfrist** (`services/case_deadlines.py`):
- `cases.primary_deadline` stays, so ranking, risk, filters, timeline, Fallübersicht and work status are unchanged.
- It is the earliest confirmed deadline of an open case: none for a completed case, and back on reopening. `sync_primary_deadline` writes it after every deadline change and every case update.
- A Hauptfrist with no row on its date is turned into a "Bisherige Hauptfrist" row first, so it is never dropped. Example: one written by the old backend after the SQL ran.

**Preparation lead** (marked block `PROVISIONAL PREPARATION LEAD`):

| Type | Working days |
| --- | --- |
| Antwortfrist | 3 |
| Zahlungsfrist | 3 |
| Gerichtsfrist | 10 |
| Gerichtstermin | 10 |
| Vertragsfrist | 10 |
| Verjährung | 20 |
| Sonstige | 3 |

- The preparation start counts back from the due date, Monday to Friday. Public holidays are not counted out yet.
- Each deadline stores its own lead. A new type brings its default unless a lead is given.

**API** (`routes/deadlines.py`):
- `GET /cases/{id}/deadlines`: for everyone who may view the case.
  - Open deadlines come first by due date, then closed ones, latest first.
  - Each row has its preparation start, the source file name and the names of those who created, confirmed and closed it.
- Manager with edit rights on the case only:
  - `POST /cases/{id}/deadlines`: creates a confirmed deadline. An open deadline on the same date is confirmed instead.
  - `PATCH /deadlines/{id}`: open deadlines only; the status does not change.
  - `POST /deadlines/{id}/confirm`: allowed from suggested.
  - `POST /deadlines/{id}/reject`: allowed from suggested or confirmed.
  - `POST /deadlines/{id}/done`: allowed from suggested or confirmed.
  - Anything else returns 409 "Diese Frist wurde bereits bearbeitet."
- Every change writes the case history ("Frist angelegt / bestätigt / bearbeitet / verworfen / erledigt").

**Former writers of `primary_deadline`:**
- **New case with a Hauptfrist** (`POST /cases`, and routing "Neuen Fall anlegen"): becomes a confirmed deadline of the person creating the case, as before; from routing with the document as source.
- **`PATCH /cases/{id}`:**
  - A changed Hauptfrist returns 422 "Fristen werden in der Fristenliste des Falls geändert."
  - The same value, or none together with Completed, is ignored. That is what an older open browser tab sends.
- **Approval of a document analysis** (Manager, as before): the deadline is added as a confirmed deadline with document, passage and suggestion.
  - **Behaviour change:** it no longer overwrites an earlier Hauptfrist. Both are kept, and the Hauptfrist is the earlier one. An outdated deadline must be marked done or rejected in the list.
  - **Since part 3** the approval adds no deadline. The analysis has already put the document's deadlines into the list as suggestions (see part 3).
- **Approval of the management summary** (Manager): `open_deadline` is added as a confirmed "Sonstige" deadline, described by `deadline_comment`.
  - **Since 8 December** the summary has no deadline and its approval adds none; see "Management summary without Offene Frist".

**Interface:**
- **"Fristen" at the top of Was ist zu tun?** (`DeadlineList.tsx`). Each deadline shows:
  - date and type;
  - "unbestätigt" for a suggested deadline;
  - its description;
  - "Vorbereitung ab Mo., 16.11.2026 (3 Arbeitstage)";
  - the source: "Datei, S. n · „Passage“", "Von Hand erfasst von …" or "Aus bisheriger Hauptfrist übernommen";
  - "Bestätigt von … am …";
  - overdue in red, against the server date.
- **Buttons** for Managers with edit rights:
  - Bestätigen, for suggested deadlines only;
  - Bearbeiten, as an inline form;
  - Als erledigt markieren;
  - Verwerfen, after a confirmation prompt;
  - "+ Frist hinzufügen".
- Done and rejected deadlines sit behind "Erledigte und verworfene Fristen (n)". Others read "Nur Manager können Fristen bestätigen oder ändern."
- After a change, the case and its history are reloaded, so the Hauptfrist in Fallübersicht follows.
- **Fall bearbeiten:** the Hauptfrist is shown, no longer editable, with "Fristen werden unter „Was ist zu tun?“ verwaltet."

**Tests.**
- Backend:
  - New `tests/test_case_deadlines.py` (33):
    - the working-day count;
    - the defaults per type, and the type and status lists against the API;
    - the Hauptfrist rule;
    - Manager-only changes, read access for others;
    - every status change with who and when, and 409 on a second change;
    - editing and the lead reset;
    - invalid input (year 0026, unknown type, lead outside 0 to 60);
    - case creation, the case form's 422, completing and reopening a case, adoption of a Hauptfrist without a row;
    - approval of a later document deadline;
    - approval by a User role;
    - summary approval, also with Completed;
    - routing "Neuen Fall anlegen".
  - `tests/test_schema_consistency.py` (+5): the SQL file matches the model, ON DELETE rules, checks equal to the code constants, RLS in both files, the backfill.
- Frontend:
  - New `tests/DeadlineList.test.tsx` (10).
  - New `tests/EditCaseModal.test.tsx` (2).
  - `tests/TodoTab.test.tsx` (+2; `/cases/1/deadlines` added to the mocked responses).

Old-code check on a scratch copy of HEAD 9e04ebd with only the new and changed test files:
- **Backend:** all 38 new tests fail and the other 998 pass. The approval test fails because the old code moved the Hauptfrist from 23.11. to 30.11.; the case-form test fails because a changed Hauptfrist was accepted.
- **Frontend:** all 14 new tests fail (the `DeadlineList` suite does not load) and the other 709 pass.

Counts: backend 998 → 1036 passing, frontend 709 → 723, type check clean.

### Part 2: ranking and dashboards (done in code on 7 December)

No schema change. The ranking reads `case_deadlines` with one more query, so the dashboards use four queries instead of three, still independent of the number of cases.

**Rule** (`services/case_ranking.py`; thresholds and switch in the marked block `PROVISIONAL RANKING RULE`):
- Every open deadline of a case counts: confirmed and suggested. Done and rejected deadlines do not.
- The relevant date of a deadline is its preparation start (`case_deadlines.preparation_start`). With the unchanged thresholds:
  - preparation start within 3 days, or already past: Hoch;
  - in 4 to 7 days: Mittel.
  - Example: a Verjährung due in 15 days is Hoch, because its preparation (20 working days) has already started.
- "Überfällig", "heute" and "morgen" still go by the due date. A suggested deadline reads "Unbestätigte Frist …" in the reasons.
- **Deciding deadline** (one per case): an overdue deadline first (earliest due date), otherwise the one with the earliest preparation start. Ties go to the earlier due date, then confirmed before suggested, then the lower id. It alone gives the deadline reason, sets the next date shown ("Frist morgen · 19.11.2026", the due date) and is sent to the dashboards.
- **Order inside a class:** by the next relevant date, which is the preparation start for a deadline.
- Still one row per case.
- **A Hauptfrist with no open row on its date** (written before the backfill) counts as a confirmed "Sonstige" deadline with 3 working days. This is computed in memory only; nothing is written. It is the same rule as `sync_primary_deadline`.
- **Diese Woche:** a deadline counts with its preparation start and its due date. A case is still listed once, under its earliest date in today+1 to today+7. Nordwerk on p. 2 stays under its due date because its preparation start has passed.
- **Open decision "unconfirmed deadlines on Heute wichtig":** the default is built: yes, ranked like confirmed ones and marked "unbestätigt". `RANK_SUGGESTED_DEADLINES = False` leaves suggested deadlines out of the ranking. Heute wichtig is the head of the one ranking, so the switch acts on Heute wichtig, Diese Woche and Alle Vorgänge alike.

**API:**
- `GET /dashboard/today` and `/dashboard/week` rows carry `deadline`: the deciding deadline, with `due_date`, `deadline_type`, `preparation_start` and `status`, or null.
- Week items also carry `entry_deadline`: the deadline the card is listed under.
- `GET /cases` is unchanged.

**Interface:**
- Heute wichtig: a line under the date line, "Antwortfrist · 19.11.2026 · Vorbereitung ab Mo., 16.11.2026", with the "unbestätigt" badge from Was ist zu tun? for a suggested deadline.
- Diese Woche:
  - the same line on each card, for the deadline the card is listed under, otherwise the case's deciding deadline;
  - "Eine unbestätigte Frist wird nicht als gesichert dargestellt." below the list, as on p. 2.
- Alle Vorgänge shows no deadline line.

**Tests:**
- Backend:
  - `tests/test_case_ranking.py` (+16): the preparation start against the class boundaries; overdue and today by the due date; suggested ranked and marked; the switch; the choice of the deciding deadline; one row per case; closed deadlines ignored; a Hauptfrist without a row; order by preparation start; week grouping.
  - `tests/test_case_ranking_api.py` (+2): the `deadline` and `entry_deadline` fields; a later suggested deadline with a near preparation start lifts a case to Hoch.
- Frontend:
  - `tests/TodayPage.test.tsx` (+3);
  - `tests/WeekPage.test.tsx` (+4).

Existing tests changed because the rule changes on purpose:
- `test_case_ranking.py`:
  - `test_rule_table`: a Hauptfrist on 22.11. and on 25.11. becomes Hoch (was Mittel), and one on 26.11. becomes Mittel (was Geplant). The Geplant row now uses 01.12.
  - `test_next_step_and_date_come_from_the_earliest_relevant_date`: a deadline on 24.11. (preparation from 19.11.) now comes before a task on 23.11.
  - `test_load_ranking_scopes_every_query_to_visible_open_cases`: 3 → 4 statements; the fourth is scoped and filtered to open statuses.
- `test_case_ranking_api.py`:
  - `EXPECTED_ORDER` / `EXPECTED_CLASS`: Lambda (27.11.) moves from Geplant to Mittel. This affects `test_case_list_priority_order_ranks_and_classes` and the fixture-based tests.
  - `test_dashboard_week_groups_by_date_once_per_case`: Lambda is now under 24.11.
  - `test_week_lists_a_case_under_its_earliest_date_inside_the_window`: "Spaeter" (26.11.) is now under 23.11.
  - `test_query_count_is_constant_for_dashboard_endpoints`: 3 → 4 for the dashboards and 4+n → 5+n for `/cases`. Deadlines are now part of the data.
- `test_berlin_today.py`:
  - the ranked order now follows the preparation start: "heute" before the overdue task; the winter and summer orders differ by weekday;
  - "sieben" is listed under its preparation start, day 4.
- Setup only: `case_deadlines` added to the SQLite tables of `test_case_ranking_api.py`, `test_berlin_today.py` and `test_case_document_new_incoming.py`.
- `format_calendar_date` moved to `app/clock.py`, to avoid an import cycle. `case_ranking` still exports it.

Old-code check on a scratch copy of HEAD 59921c9 with only the new and changed test files:
- **Backend:** all 32 new and changed tests fail; the other 1023 pass.
- **Frontend:** all 7 new tests fail; the other 723 pass.

Counts: backend 1036 → 1055 passing, frontend 723 → 730, type check clean.

### Part 3: extraction (done in code on 7 December)

No schema change. Rows are written into the part 1 columns `source_document_id`, `source_page`, `source_passage` and `source_suggestion_id`.

**AI answer** (`schemas.DocumentAIAnalysis`, prompt `document-analysis-v11-deadline-list`):
- `deadlines` is a list. Each item has `deadline_type` (the seven types), `due_date`, `description`, `source_quote` and `page`.
- It replaces `recognized_deadline` and `deadline_source`.
- The prompt block `DEADLINE_RULES` (`prompts/document_analysis.py`) holds the positive definition and the named exclusions:
  - **Positive definition:** a date by which someone in the case must act, or from which a legal consequence follows.
  - **Named exclusions:** document and letter dates, invoice dates, service and delivery periods, instalment periods, history, and offers or deadlines already expired at the document date.
- Only deadlines of the new document are wanted.
- The date must be written in the text. A deadline that can only be computed ("14 Tage nach Zugang") went into `uncertainty_notes`; since the part 3 follow-up (prompt v12) it goes into its own list `relative_deadlines`.
- The quote is one or two verbatim sentences that contain the date.

**Code check** (`services/deadline_extraction.py`, `vet_deadlines`). An item is dropped, with a German line in `uncertainty_notes`, when:
- its quote is not in the analysed text. That means the analysed document's own chunks in the context; a quote from another document of the case does not count;
- its quote does not contain the date;
- its year is before 1000.

How the comparison works:
- Whitespace, case, typographic quotes and dashes, soft hyphens and hyphens at line breaks are ignored.
- The date is recognised as 15.01.2027, 15.1.2027, 15.01.27, 15. Januar 2027, 15. Jan. 2027 (März/Maerz) or 2027-01-15.
- A date without a year in the quote ("bis 15.01.") is dropped.

What the check cannot do:
- It cannot recognise a correctly quoted date that is not a deadline, for example the invoice date quoted correctly. Keeping those out is the prompt's part (staging check below).

Where the page comes from:
- From the chunk that holds the quote. The model's page is used only when the quote spans two chunks.

The same date and type twice in one answer becomes one item.

**Storing** (`store_suggested_deadlines`, called in `run_document_analysis`; the "KI analysieren" button and the automatic analysis after upload both use it):
- Each remaining item becomes a `suggested` row of the document's case:
  - source document, page, passage (the quote) and suggestion;
  - the default lead of its type;
  - `created_by` is the person who ran the analysis, which for the worker is the owner of the upload.
- **No duplicates:** no row is added when the case has a deadline with the same date and type in status suggested, confirmed, rejected or done. A rejected deadline is therefore never proposed again. The same date with another type is a new suggestion.
- **History:** one entry "KI-Fristen vorgeschlagen" per analysis that adds rows, with the file and one line per deadline. The "KI-" prefix keeps it out of the management context.
- After adding rows, `sync_primary_deadline` runs as after every deadline change. Suggested rows do not change the Hauptfrist.

**`raw_response`:**
- `deadlines` holds the checked items with their `outcome`:
  - `suggested`;
  - `duplicate`;
  - `no_case`, for a document without a case. That is possible only through the API; nothing is stored.
- `ai_deadlines` holds the model's own list before the check.
- `suggested_deadline` and `deadline_source` take the earliest checked deadline, for the management context and its deadline check.

**Outdating:** a new analysis sets only earlier Pending analyses of the **same document** to Outdated. After a batch every document's analysis stays Pending, and all their deadlines are in the list.

**Approval** (`POST /ai-suggestions/{id}/approve`):
- It confirms no deadline any more, and it does not overwrite `suggested_deadline`.
- `deadline` is no longer part of the payload. An older open tab that still sends it is ignored.
- The history lines "Offene Frist übernommen" and "Erkannte Frist bestätigt" are removed.
- **Older analyses** (before v11, no `deadlines` list): on approval their single `suggested_deadline` becomes a suggested row of type Sonstige, with `deadline_source` as passage and the same duplicate check, so it is not lost.

**API:** `AISuggestionResponse.extracted_deadlines` contains date, type, description, page, passage and outcome. Older analyses return `[]`.

**Interface (KI-Prüfung, `KITab.tsx`):**
- The date field "Erkannte Frist" and the line "Fristquelle" are replaced by "Fristen aus diesem Dokument":
  - each deadline as "Antwortfrist · 15.1.2027 – description (S. 2)";
  - "bereits in der Fristenliste" for a duplicate;
  - "Keine Fristen erkannt" when there are none.
  - Below: "Fristen werden unter „Was ist zu tun?“ bestätigt." and the button "Zur Fristenliste", which opens Was ist zu tun?.
- An older analysis reads "Erkannte Frist (ältere Analyse): … – wird bei Bestätigung als unbestätigte Frist in die Fristenliste übernommen."
- The confirmed analysis shows the same list, read-only.
- With several pending analyses: "Weitere Dokumentanalysen zur Prüfung: n". They are shown one at a time, newest first.
- The management summary's "Offene Frist" was unchanged here; it was removed on 8 December (see "Management summary without Offene Frist").

**Tests:**
- Backend:
  - New `tests/test_deadline_extraction.py` (27). Mocked AI answers with these traps:
    - an invoice date with an invented quote;
    - an instalment date under another date than the quoted one;
    - an expired offer, paraphrased;
    - a quote missing from the text;
    - a quote from another document;
    - the same deadline twice;
    - duplicates of a confirmed, a rejected and a done deadline;
    - the same date with another type.
  - Further tests in the same file:
    - re-analysis without duplicates;
    - a rejected suggestion not proposed again;
    - outdating per document;
    - approval without a deadline, including the older payload with `deadline`;
    - an older analysis on approval;
    - a document without a case;
    - the prompt text and the JSON schema;
    - the date forms and the quote comparison.
  - `tests/test_auto_analysis.py` (+1): the worker stores the suggestions and drops the invoice-date trap.
- Existing tests changed on purpose:
  - `test_case_deadlines.py`: `test_approving_a_later_document_deadline_keeps_the_earlier_hauptfrist` becomes `test_approving_an_older_document_analysis_suggests_its_deadline`. The row is now `suggested` (type Sonstige) instead of confirmed.
  - `test_prompt_output_format.py::test_prompt_versions_raised`: v10 → v11.
  - `test_auto_analysis.py`: `case_deadlines` and `history` added to the SQLite tables (setup only).
- Frontend: new `tests/KITabDeadlines.test.tsx` (8).

Old-code check on a scratch copy of HEAD 111f057 with only the new and changed test files:
- **Backend:** all 30 new and changed tests fail; the other 1053 pass.
- **Frontend:** all 8 new tests fail; the other 730 pass.

Counts: backend 1055 → 1083 passing, frontend 730 → 738, type check clean.

### Part 3 follow-up: deadlines without a fixed date (done in code on 7 December)

**Problem.** Two kinds of deadlines were written only into a document analysis's `uncertainty_notes`, and KI-Prüfung does not show them:
- items the code check dropped (quote not in the text, quote without the date, year incomplete);
- relative deadlines without a written date ("innerhalb von 14 Tagen nach Zugang", "binnen eines Monats").

So they could get lost.

No schema change. Everything is stored in `ai_document_suggestions.raw_response` (JSONB) and in the `case_deadlines.source_*` columns from part 1.

**AI answer** (prompt `document-analysis-v12-relative-deadlines`):
- `DocumentAIAnalysis.relative_deadlines` is a new list. Each item has `deadline_type`, `description`, `source_quote` (verbatim, containing the period), `trigger_event` (the event that starts the period, only if the document names it, otherwise null) and `page`.
- The prompt now sends a calculable deadline into this list instead of `uncertainty_notes`. It also says: "Berechne kein Datum."

**Code check** (`services/deadline_extraction.py`):
- `vet_deadline_items` returns the dropped items with their quote, `quote_found`, page, the AI's date and the German reason. `vet_deadlines` keeps its signature and turns them into the same notes as before.
- `vet_relative_deadlines` applies the same quote check (the document's own chunks only):
  - an item whose quote is in the text is kept, with the page of its chunk;
  - an item whose quote is not in the text is dropped with the usual reason;
  - the same type and quote twice in one answer become one item.
- `raw_response["undated_deadlines"]` holds the relative and the dropped items, each with a stable `key` (`u0`, `u1`, …) and `kind` (`relative` or `dropped`).
- `uncertainty_notes` still gets one line per dropped item.
- Nothing without a date goes into the deadline list.

**API:**
- `GET /cases/{id}/undated-deadlines`, for everyone who may view the case. It lists the items of the **latest analysis of each document** that is still in the case and is not a draft.
  - Failure markers of the automatic analysis are skipped.
  - A rejected latest analysis still counts, so nothing gets lost.
  - Each item has file, page, kind, type, description, quote, `quote_found`, trigger event, reason, the AI's date for dropped items, and `created_deadline_id`.
- `POST /cases/{id}/deadlines` accepts `source_suggestion_id` and `source_item`, both or neither (Manager with edit rights, as before).
  - The server takes document, page and passage from the stored item. The client sends no passage.
  - A quote that was not found in the document is not stored as the passage. Only the document is stored.
  - The deadline is created confirmed through `add_confirmed_deadline`. As before, an open deadline on the same date is confirmed instead.
  - The item is marked in `raw_response["undated_handled"]` (key → deadline id).
- Errors:
  - only one of the two fields: 422 "Analyse und Eintrag müssen zusammen angegeben werden.";
  - an analysis of another case: 422 "Die Dokumentanalyse gehört nicht zu diesem Fall.";
  - an unknown key: 422 "Dieser Eintrag ist in der Dokumentanalyse nicht vorhanden.";
  - an item already created: 409 "Diese Frist wurde bereits angelegt.".

**Interface:**
- **KI-Prüfung** (`KITab.tsx`): the section "Fristen ohne festes Datum – bitte prüfen" sits above the document suggestions and is shown only when there are items. Each item shows:
  - type and description, then file and page;
  - "Fristbeginn: …" for a relative deadline with a named trigger event;
  - the reason for a dropped item;
  - the quote, marked "nicht im Dokument gefunden" when the check did not find it.
- **Buttons:** Managers with edit rights get "Als Frist anlegen". A created item reads "Als Frist angelegt" instead. If the list cannot be loaded, the section says so; the rest of KI-Prüfung stays.
- **"Als Frist anlegen"** opens Was ist zu tun? (`CaseDetail.tsx` holds the prefill). The add form of the deadline list opens with type and description filled, the date empty and focused, and the line "Fundstelle: Datei, S. n · „Zitat“". For a quote that was not found, the line reads "Zitat nicht im Dokument gefunden – wird nicht als Fundstelle gespeichert".
- **Deadline list** (`DeadlineList.tsx`): "n Fristen ohne festes Datum in KI-Prüfung" (singular "1 Frist …") counts the items not yet created, with "Zur KI-Prüfung". If this request fails, the hint is left out and the list stays usable.

**Tests:**
- Backend:
  - New `tests/test_undated_deadlines.py` (18), with mocked AI answers:
    - the relative and dropped items with quote, `quote_found`, page, trigger and reason;
    - the notes as before;
    - the latest analysis per document, with failure markers skipped and a rejected analysis included;
    - drafts and moved documents left out;
    - read access for Users;
    - creating from an item: the source comes from the item, the client's passage is ignored, an unverified quote is not stored, the item is marked, 409 on a second try, an open deadline on the same date is confirmed;
    - the 422 cases;
    - 403 for non-Managers;
    - the prompt and JSON schema;
    - the quote comparison for relative quotes.
  - `tests/test_auto_analysis.py` (+1): the worker stores the items.
- Changed on purpose: `test_prompt_output_format.py::test_prompt_versions_raised` and two version asserts in `test_deadline_extraction.py`, from v11 to v12.
- Frontend:
  - New `tests/KITabUndatedDeadlines.test.tsx` (7).
  - `tests/DeadlineList.test.tsx` (+6): hint and singular; no hint when nothing is open or the request fails; prefilled form and payload; unverified quote and cancel; no source when added by hand.
  - `tests/CaseDetailTabs.test.tsx` (+1): "Als Frist anlegen" leads to Was ist zu tun? with the prefill.
  - Setup only: `/undated-deadlines` added to the mocked responses or services in `TodoTab`, `UnavailableSources`, `KITabDeadlines`, `KITabAnalysisCoverage` and `KITabGenerateSummary`, and to the two mocked tabs in `CaseDetailTabs`.

Old-code check on a scratch copy of HEAD 88d2bbd with only the new and changed test files:
- **Backend:** `test_undated_deadlines.py` does not load (`schemas.RelativeDeadline` is missing), so all 18 of its tests fail. The 4 new and changed tests in other files fail. The other 1080 pass.
- **Frontend:** 11 of the 14 new tests fail; the other 741 pass. The three that pass are guards against regressions: no section without items, no hint without open items or after a failed request, and no source sent for a deadline added by hand.

Counts: backend 1083 → 1102 passing, frontend 738 → 752, type check clean.

## KI-Prüfung: Zusammenfassung trotz unbestätigter Dokumentanalysen (done in code on 7 December)

The management summary uses confirmed document analyses only. On CF-0007 a summary was built with "Dokumente analysieren & Zusammenfassung aktualisieren" while analyses were still pending; its recommendation "Bestätigung fehlt" was wrong and was approved.

Behaviour:
- **Before generating** (button in KI-Prüfung): if analyses of the case are "Prüfung ausstehend", an amber notice replaces the run: "n Dokumentanalysen sind noch nicht bestätigt." (singular: "1 Dokumentanalyse ist …"), "Die Management-Zusammenfassung berücksichtigt nur bestätigte Dokumentanalysen." Two choices:
  - "Erst Dokumentanalysen prüfen": closes the notice and scrolls to "Dokumentvorschläge prüfen"; nothing is generated.
  - "Trotzdem erstellen": runs the button's existing flow unchanged.
  - Without pending analyses the button behaves as before. The count is the same as the "Weitere Dokumentanalysen zur Prüfung" count plus the one shown.
- **On the summary card** (pending or approved summary): "Erstellt, während n Dokumentanalysen noch nicht bestätigt waren" (singular: "… 1 Dokumentanalyse noch nicht bestätigt war"), "Ihre Ergebnisse sind in dieser Zusammenfassung nicht berücksichtigt." and the file names.
- The automatic case refresh after upload and the summary created on approving an analysis get no notice (they run without a person at the button), but their summaries carry the same hint.

No schema change: `CaseAISummaryResponse.pending_analysis_ids` is derived on read (`services/summary_pending_analyses.py`, called from `chunk_references.summary_responses`). An analysis counts for a summary created at T when it is in the scope of `GET /cases/{id}/ai-suggestions` (current or suggested case, no `Failed` marker), was created up to T, was not approved or rejected up to T (`reviewed_at` empty or later), and was not outdated by a newer analysis of the same document created up to T. An analysis approved after the summary therefore still counts: it was pending when the summary was built. Because nothing is stored, the three ways a summary is created are covered without changing them. Limit: if a document is deleted, its analyses disappear and the count shrinks.

Tests:
- Backend: new `tests/test_summary_pending_analyses.py` (4, SQLite through `GET /cases/1/management-summaries`): pending, approved before/after, rejected after, outdated before/after, `Failed` marker, created after, another case; each summary its own moment, the hint stays on an approved summary; empty list when all were confirmed.
- Frontend: `tests/KITabGenerateSummary.test.tsx` (+7): notice with count and no run, singular, "Trotzdem erstellen" runs, "Erst Dokumentanalysen prüfen" scrolls to the pending section and does not run, card hint plural with file names, singular on an approved summary, no hint for an empty list.

Old-code check on a scratch copy of HEAD with only the new and changed test files: backend, all 4 new tests fail (`KeyError: 'pending_analysis_ids'`); frontend, 6 of the 7 new tests fail, the guard "no hint for an empty list" passes.

Counts: backend 1102 → 1106 passing, frontend 752 → 759, type check clean.

## Management summary without Offene Frist (done in code on 8 December)

Since step 25 every case has a deadline list, confirmed by a Manager in "Was ist zu tun?". The management summary still had its own "Offene Frist" (CF-0007: "Offene Frist: Keine Frist erkannt"), and a Manager's approval added it to the list. Two places for deadlines confused the reviewer; the list is the source of truth.

No schema change: `case_ai_summaries.open_deadline` and `deadline_comment` stay. Older summaries keep their values in the table, but they are no longer written, returned or applied.

**Backend:**
- `ManagementSummaryAnalysis` (the structured format sent to the model) has no `open_deadline` / `deadline_comment` any more, so the model is not asked for a deadline. Prompt `management-v20-no-deadline`: "Eine nicht belastbar belegte Handlung ist null." and "Gib keine Frist als eigenes Feld aus: Fristen werden in der Fristenliste des Falls geführt und dort bestätigt."
- Generation: the check that dropped an unsupported deadline (with its uncertainty note) is removed; the two columns stay empty for new summaries.
- `CaseAISummaryResponse` and `CaseAISummaryApproval` have no deadline fields. A deadline sent by an older browser tab is ignored.
- Approval (`POST /case-ai-summaries/{id}/approve`) adds no deadline and writes no history line "Offene Frist übernommen", also for an older pending summary that still has a stored value.
- **Behaviour change in the status check** (`_normalize_management_current_state`, `routes/ai.py`): "open deadline" now means the case's Hauptfrist (`cases.primary_deadline`, the earliest confirmed deadline of the list) instead of the AI's deadline. A settled case with a Hauptfrist is suggested In Progress or Waiting, not Completed; a live escalation with a Hauptfrist is suggested Critical.
- Checked, nothing else reads the summary's deadline: ranking, Heute wichtig, Diese Woche, `primary_deadline` (only through the approval, now removed), the case refresh.

**Interface:**
- **KI-Prüfung** (`KITab.tsx`): the "Frist" card (Aktuell / KI-Vorschlag) in the comparison is removed. Risiko and Status stay side by side, Nächste Maßnahme below. The date field "Offene Frist" in the draft is replaced in the same place by "Fristen: siehe Fristenliste unter „Was ist zu tun?“" and the button "Zur Fristenliste". Pending and approved summaries show the same.
- **Approved summary** (`RecommendationDetails.tsx`, Details zur Empfehlung in Was ist zu tun?): the block "Frist" reads "Fristen: siehe Fristenliste unter „Was ist zu tun?“". It has no button, because the list is at the top of the same tab.

**Tests:**
- Backend:
  - New `tests/test_summary_without_deadline.py` (7): the format sent to the model, the prompt, the response and approval models; the status check with and without a Hauptfrist, for a settled case and a live escalation.
  - `tests/test_case_deadlines.py`: `test_summary_approval_adds_its_open_deadline_to_the_list` is replaced on purpose by `test_summary_approval_does_not_add_the_old_open_deadline` (no row, Hauptfrist unchanged, no history line, the stored value kept). New: a deadline sent by an older tab is ignored; the responses of `GET …/management-summaries` and `…/latest-approved` have no deadline fields.
  - `test_prompt_output_format.py::test_prompt_versions_raised`: v19 → v20.
- Frontend:
  - New `tests/KITabSummaryDeadline.test.tsx` (4): no "Offene Frist" field, no date field and no date on a pending summary; the button opens the deadline list; the approval sends no deadline; the line on an approved summary.
  - `tests/TodoTab.test.tsx`: the assert on "01.12.2026" in the details is removed; new test that the block "Frist" shows the line and not an older summary's date or comment.
  - Setup only: deadline fields removed from the summary fixtures in `KITabGenerateSummary`, `OverviewTab`, `TodoTab` and `UnavailableSources`.

Old-code check on a scratch copy of HEAD with only the new and changed test files:
- **Backend:** all 9 new and changed tests fail. The two guards in the new file pass (settled case without a Hauptfrist → Completed; escalation without a Hauptfrist → not Critical).
- **Frontend:** all 5 new tests fail; the other 33 in the two files pass.

Counts: backend 1106 → 1115 passing, frontend 759 → 764, type check clean.

## Login attempt limiting (step 31, done in code on 8 December)

`POST /auth/login` accepted unlimited password attempts per account and per IP. The backend runs as several Vercel function instances, so the counters are kept in PostgreSQL, not in memory.

**Schema change:** the new table `login_throttles`, file `backend/sql/login_throttles.sql`. **Run it in Supabase before deploying the backend.** Without the table every login fails. RLS is on, as for every table; `sql/security_all_tables.sql` lists it (23 tables). The table has one row per key: `key_hash` (primary key), `scope` (`email` / `ip`), `failures`, `window_started_at`, `blocked_until` and `updated_at`.

**Behaviour** (`services/login_throttle.py`; limits in its marked block):
- **Per email:** 5 failed attempts within 15 minutes, counted from the first failure. Then the email is blocked for 15 minutes from the 5th failure. Attempts 1–5 answer 401 as before. Later attempts answer **429** "Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.", even with the correct password. The email is normalised as for the user lookup (trimmed, lower case). An unknown email is counted the same way and gets the same 401 and 429 texts, so the answer does not reveal whether an account exists.
- **Per IP:** `MAX_FAILURES_PER_IP` failed attempts within 15 minutes, then the same 429 for 15 minutes. **IP limit temporarily 200; lower to 20 after the two-networks check** (below and in "To verify on staging").
- **While blocked:** the password is not checked, so a blocked attempt never reveals whether it was right. Blocked attempts do not extend the block.
- **Successful login:** deletes the email counter. The IP counter stays; otherwise logging in to an account of one's own would reset the limit for an IP.
- **Timing:** an unknown or inactive account is now checked against a dummy password hash (`check_login` in `app/auth.py`). Before, it answered before any hashing and so measurably faster than a wrong password.
- **Fixed window:** at a window edge, up to 4 + 5 guesses can come close together before the block. Over time the rate stays at about 5 per 15 minutes per account.
- **Concurrency:** both rows of an attempt are locked with `SELECT … FOR UPDATE`, the email row first and then the IP row, until the result is written. Parallel attempts on one key are therefore counted one after the other and cannot get past the limit. A missing row is inserted first with `ON CONFLICT DO NOTHING`. When a failure is written, rows unchanged for more than an hour are deleted (`FOR UPDATE SKIP LOCKED`, so the cleanup never waits for another login).

**No email or IP is stored or logged.** A key is `HMAC-SHA256(SESSION_SECRET_KEY, "login-throttle:<scope>:<value>")`. Rotating `SESSION_SECRET_KEY` therefore resets every counter, which is harmless.

**Client IP behind Vercel.**
- **Trusted only when `VERCEL=1`:** `x-vercel-forwarded-for` first, then `x-real-ip`. Vercel sets both and overwrites a value the client sends. According to Vercel's documentation, `x-forwarded-for` and `x-real-ip` (identical to it) can be overwritten by a proxy in front of the deployment, and the frontend's rewrite `/api/(.*)` → `case-flow-backend.vercel.app` is such a proxy. `x-vercel-forwarded-for` is not overwritten that way, so it comes first. Of a list, the first entry counts. A value that is not an IP is skipped.
- **Never trusted:** a plain `x-forwarded-for`. Outside Vercel only the socket address counts, so a forged header cannot bypass the IP limit.
- **Open:** whether the rewrite passes the browser's IP or the IP of Vercel's proxy (check below). If it is the proxy's IP, all users share one IP key, and with a limit of 20, 20 failures across the whole firm would lock everyone out for 15 minutes. For this reason the first deploy uses 200, which still stops a fast guessing run from one IP. Set it to 20 only once the check shows real client IPs. The per-email limit does not depend on the IP.

**Logging:** logger `caseflow.auth`, level WARNING, so the lines reach the Vercel log without an extra handler. A line carries ids, fixed words and counts only:
- `login failed: reason=wrong_password|inactive_user|unknown_email user_id=<id or -> email_ref=… ip_ref=… email_failures=n ip_failures=n`
- `login blocked: scope=email|ip user_id=… email_ref=… ip_ref=…`

`email_ref` and `ip_ref` are the first 12 characters of the stored key.

**Interface:** the login page shows the 429 text (`TOO_MANY_LOGIN_ATTEMPTS` in `utils/userFacingErrors.ts`); every other failure keeps "E-Mail oder Passwort nicht korrekt.".

**Tests:**
- Backend:
  - New `tests/test_login_throttle.py` (16), on SQLite with real password hashing and the clock patched. It covers:
    - the 6th attempt with the correct password gets 429;
    - an unknown email gets the same texts;
    - upper and lower case count as the same email;
    - the block ends exactly 15 minutes after the 5th failure;
    - failures spread over more than 15 minutes do not block;
    - a success resets the email counter but not the IP counter;
    - a blocked attempt checks no password;
    - reaching the IP limit blocks that IP only, one failure below it does not. The IP tests patch `MAX_FAILURES_PER_IP` to 7 (fixture `ip_limit`), so they test the constant the route uses, not a fixed number;
    - forged forwarding headers outside Vercel do not help;
    - the header choice on Vercel;
    - the counter is stored despite the 401, as a 64-character hash;
    - stale rows are deleted;
    - an unknown or inactive account checks a hash;
    - the log lines, with no password, email or IP in any record;
    - the same 429 text in backend and frontend.
  - `tests/test_schema_consistency.py`: new `LoginThrottlesTableTests` (4). The SQL file matches the model, the scope check matches the code, RLS is on in both SQL files, and the cleanup index exists.
- Frontend: new `tests/Login.test.tsx` (4). 429 with and without the backend text shows the limit text; 401 keeps the old text; the constant equals the backend text.

Old-code check on a scratch copy of HEAD with only the new and changed test files:
- **Backend:** 15 of the 16 new login tests and all 4 new schema tests fail. The main test fails with 200 instead of 429. "Failures spread over more than 15 minutes do not block" passes, as expected without any limit.
- **Frontend:** 3 of 4 fail; "keeps the old text on 401" passes.

Not covered by the tests: the row lock under real PostgreSQL concurrency (SQLite ignores it) and the real Vercel headers (checks below).

Counts: backend 1115 → 1135 passing, frontend 764 → 768, type check clean.

Noticed, not changed: a network error on the login page still shows "E-Mail oder Passwort nicht korrekt.".

## Preparation start skips public holidays (done in code on 9 December)

The preparation start ("Vorbereitung ab …") counted back the lead in working days Monday to Friday only. Over Christmas, Easter or a public holiday it could land on a day nobody works, so the case appeared too late on Heute wichtig and Diese Woche.

**Rule:** the lead stays N working days (`DEFAULT_LEAD_DAYS` and the stored `preparation_lead_days` keep their meaning, and the UI keeps saying "Arbeitstage"). A working day is now Monday to Friday and not a public holiday or a firm day off. They are skipped while counting back, so the start is always a working day. With lead 0 the start is the due date, or the working day before it if the due date is not a working day. **The due date itself never moves** (no §193 BGB).

Decided on 9 December: skip while counting (and not "count Monday to Friday, then move"). The brief said "calendar days", but the code already counted Monday to Friday, so that count stays.

**Module** `backend/app/services/working_days.py`: `is_non_working_day(date)` and `working_day_before(date)` (the latest working day strictly before). There is no env var or setting. The constants are in marked blocks:
- Nationwide: Neujahr, Karfreitag, Ostermontag, Tag der Arbeit, Christi Himmelfahrt, Pfingstmontag, Tag der Deutschen Einheit, 1. and 2. Weihnachtstag.
- Bavaria: Heilige Drei Könige, Fronleichnam, Mariä Himmelfahrt, Allerheiligen. The Augsburger Friedensfest is deliberately left out (city of Augsburg only).
- Other Bundesländer: Frauentag, Weltkindertag, Reformationstag, Buß- und Bettag (the Wednesday before 23.11.). `INCLUDE_OTHER_STATES = False` switches off the whole group.
- Firm practice: 24.12. and 31.12. (`FIRM_DAYS_OFF`).

Easter-based dates (anonymous Gregorian algorithm) and Buß- und Bettag are computed for any year, so lookups across the year boundary work: a deadline on Thu 07.01.2027 with 3 days starts on Wed 30.12.2026. No new dependency.

**One function for every place:** `case_deadlines.preparation_start` uses the module. Every place goes through it:
- the deadline list API (`routes/deadlines.py`);
- the ranking for Heute wichtig, Diese Woche and Alle Vorgänge (`case_ranking.py`, including the Hauptfrist without a row);
- the dashboard rows' `deadline.preparation_start`.

Extraction, case refresh and the worker store only `preparation_lead_days`. The frontend computes no date; it shows `preparation_start` from the API (`rankingDisplay.tsx`, `DeadlineList.tsx`), so no frontend code changed.

**Tests:**
- New `tests/test_working_days.py`:
  - Easter 2026–2030 and Buß- und Bettag 2026/2027;
  - every holiday of the three groups plus 24.12. and 31.12. in 2026 and 2027;
  - the Augsburger Friedensfest is not counted (08.08. is a weekend in 2026 and 2027, so 2028 checks it as a weekday);
  - `working_day_before`: Saturday → Friday, 24.12. → 23.12., Ostermontag → Gründonnerstag, Weltkindertag 20.09.2027 → 17.09.2027, the chain 28.12. → 23.12. / 01.01. and 04.01.2027 → 30.12.2026 / 07.01. → 05.01.2027;
  - the switch for the other states.
- `test_case_deadlines.py`: new cases for Buß- und Bettag, Easter, Christmas and a January deadline starting in December, plus an API test (due 07.01.2027 → start 30.12.2026).
- `test_case_ranking_api.py`: a dashboard test on 28.12.2026 (start 30.12., Hoch, listed under 30.12. on Diese Woche).

Existing expectations changed because the test dates lie around Buß- und Bettag (18.11.2026):
- Antwortfrist due 20.11.2026: start 16.11. (was 17.11.);
- due 22.11. on the dashboard: start 17.11. (was 18.11.);
- Verjährung due 03.12.: start 04.11. (was 05.11.);
- lead 0 on Saturday 21.11.: start 20.11. (was 21.11.).

A start of today + 3 or + 4 now falls on a weekend, so the Hoch/Mittel threshold is checked on `_date_class` directly (`test_date_thresholds_are_unchanged`).

Old-code check on a scratch copy of HEAD with only the new and changed test files: 13 tests fail, and `test_working_days.py` fails on import.

Counts: backend 1135 → 1206 passing, frontend 768 (unchanged), type check clean.

## To verify on staging

Eight checks decide whether the P1 fixes can be deployed. Each one covers something the automated tests could only imitate.

- [ ] Analyse a document, approve the suggestion and create a management summary against the real database and OpenAI (3.1–3.4, 3.8).
- [ ] Start two processing runs for the same document at once. The second gets the busy message, no chunk is stored twice, and the status stays correct (4.4). The locking was only tested on SQLite, which ignores row locks.
- [ ] Retry a `Partial` document, and a document whose last attempt timed out (4.1, 4.2).
- [ ] Process a mixed PDF and a pure scan with the real OCR model. Every page is read, and page numbers match the position in the file when the printed page numbers differ (1.1–1.3). A wrong page number means a wrong source reference.
- [ ] Process a 300-page scan through the background worker. Record duration and cost; it is now 30 OCR calls in sequence.
- [ ] Process ten real Outlook emails as `.eml` and `.msg`: a forwarded email, a signature logo, a pasted screenshot, an attachment without a name. Check the status and look for paragraphs stored twice. `.msg` handling has never run on a real file.
- [ ] Upload a text file that contains NUL characters. It is stored as `Partial`, not `Failed` (3.6 on PostgreSQL).
- [ ] Open an existing case analysis. It shows "Veraltet" once and rebuilds including `Partial` documents.

Three further checks for the P2 fixes 5.5 and 5.6:

- [ ] The 300-page scan above finishes within the 30-minute job lease. It takes 30 OCR calls, and with 5.5 each may take up to 300 s plus one retry.
- [ ] A full embedding batch of 250,000 tokens returns within the 60-second embedding timeout.
- [ ] Record the server's CPU architecture. The Linux wheels of psycopg-binary, tiktoken, pydantic-core, lxml, sqlalchemy and argon2-cffi-bindings were only confirmed for x86_64; on ARM they must be checked before deployment, or the install may fail.

Two checks for the monitoring step:

- [ ] The `document_phase` lines appear in the worker log and in the API log (Vercel), one per phase, without file names. For the 300-page scan above, read the durations from the `ocr` and `total` lines.
- [ ] `GET /monitoring/document-processing` on the real PostgreSQL database: the counts match the documents list, and a job whose lease has expired is listed as stuck.

Two checks for the build:

- [ ] The Vercel API install uses `constraints.txt`. Today `requirements.txt` has no `-c constraints.txt` line, so only the worker image is pinned. Check the installed versions in the Vercel build log. A fix would be that line in `requirements.txt`, or an install command that passes the constraints.
- [ ] The worker image (`backend/Dockerfile`, daemon in `backend/vercel.json`) builds on the hosting platform, including the tiktoken download at build time.

One check for the prompt tuning ("Shorter AI outputs"):

- [ ] Compare five real cases before and after the change: document analysis, management summary, case analysis and report (the report was removed in the phase 3 cleanup; skip it). Check the length of the next action (one command, about 10 words), the first sentence of the risk reason, chronology dates (TT.MM.JJJJ or empty), event titles and significance, and the first sentence of contradictions and gaps. Also check that no needed content was lost, for example reasons that now belong in `action_justification`.

One check for the chat prompt consolidation (phase 3):

- [ ] Chat prompt consolidation: the eleven questions in `docs/chat_question_set.md` on one real case, answered on production before the deployment (v22) and after it (v23), compared side by side with the criteria and result table there.

One check for the acceptance and rejection evidence in legal chat questions (section "KI-Chat: acceptance and rejection evidence for legal questions"):

- [ ] Question 12 of `docs/chat_question_set.md` on the production case where the problem was seen, after the deployment. The 6 October confirmation is among the sources and the answer weighs it. If it is among the sources but not weighed, decide on the proposed sentence in that section. If it is not among the sources, record which acceptance-search hits took the four places.

Nine checks for Schriftsatz prüfen (section "Schriftsatz prüfen tab"):

- [x] The team applies `sql/document_role.sql` **before** deploying the backend (every document query now reads `document_role`), and `sql/draft_reviews.sql` (order in `docs/staging_setup.md`, section 3.2). `DATABASE_URL` starts with `postgresql+psycopg://` (psycopg 3 only). Done in production on 3 December (section "Deployment on 3 December"); staging applies them in its setup.
- [ ] The tab against p. 9 on real data: the excerpt and points side by side from 1024 px, long file names, titles, PDF pages and source lines clamped, the highlighted quote visible inside the clamp.
- [ ] After a review, the chosen document shows "Entwurf" on the Dokumente tab and page, and the Sachverhalt and Risiken analyses show "Veraltet".
- [ ] A review of a 30-page draft finishes within the frontend's 300 s request timeout and the hosting function limit; otherwise the user sees the fixed run error although the review may still be stored.
- [ ] The role predicate in `retrieve_chunks` works on PostgreSQL with pgvector. After choosing a draft, it never appears as a source in chat, the other assistant tasks, Sachverhalt / Risiken or the management summary, and "Dokument analysieren" refuses it.
- [ ] Rebuild the text of real indexed drafts (DOCX of 5, 15 and 30 pages, a text PDF, a scanned PDF): the paragraphs match the document, with no duplicates or gaps from the overlap, and `draft_text_uncertain` stays false. Check how paragraphs with manual line breaks and tables are numbered.
- [ ] Review five real drafts against their cases. For each point, the passage and quote are correct, the cited case sources say what is claimed, and the share of quotes that pass the verbatim check is recorded. A lawyer rates each point as useful or wrong.
- [ ] Time and cost per review at 5, 15 and 30 pages, within the 120 s analysis timeout and the hosting function limit; the run time of the up to 31 vector searches.
- [ ] Edit rights with real roles (Manager, User with and without `can_edit`, Shareholder). The audit row shows the draft (D) and the case sources (S).

Nine checks for Entwurf erstellen (section "Entwurf erstellen tab"; the backend checks apply now, the tab checks once sessions 3–4 are built):

- [x] Apply `sql/draft_generations.sql` before deploying (after `document_role.sql`; order in `docs/staging_setup.md`, section 3.2). Done in production on 3 December; staging applies it in its setup.
- [ ] The server-side upload to the bucket works (`upload_object` with the service key, under `documents/generated/`), and the generated document is then picked up by the worker.
- [ ] Failure paths on staging: after a forced failure the uploaded object is gone from the bucket and the audit row is Failed. If queueing fails after the commit, the draft stays "Uploaded" on Dokumente and "Verarbeitung erneut starten" processes it.
- [ ] Generate drafts for five real cases: time and cost within the 300 s frontend timeout and the hosting limit. A lawyer rates each draft: are the facts sourced, are there no acknowledgements, is the tone right, is the share of "[Fundstelle fehlt – prüfen]" acceptable?
- [ ] The DOCX opens in Word; citations are readable; the label in the header is visible.
- [ ] A generated draft becomes Ready on staging (how long does the worker take?), then Schriftsatz prüfen on it: "Abs. n" matches the Word paragraphs.
- [ ] The draft never appears as a source in chat, Sachverhalt, Risiken or the summary, and Sachverhalt stays "Aktuell".
- [ ] Edit rights with real roles; the audit row shows the S sources.
- [ ] The tab against p. 10 at 1280 / 1024 px.

Three checks for the phase 3 cleanup (section "Phase 3 cleanup: KI-Assistent → KI-Chat"):

- [ ] An old link or bookmark `/cases/:id/ki-assistent` opens KI-Chat at `/cases/:id/ki-chat`, and Back does not return to the old URL.
- [ ] The KI-Chat works as before: a new question, a follow-up, Gespräche with search and jump to a question, source markers. Conversations from before the deployment open, including answers stored with report or brief fields.
- [ ] `POST /cases/:id/assistant/query` with `task_type` `report` or `brief_draft` returns 410 with the fixed text, and no audit row is written.

Four checks for the automatic analysis after upload (section "Automatische Analyse nach Upload"):

- [ ] Upload 20 real documents into one case through the worker. All 20 show "Analyse abgeschlossen". Exactly one new snapshot and one Pending management summary are stored, after the last document. Record the number of AI calls and the cost in the separate staging OpenAI account.
- [ ] Upload an unassigned batch whose documents are auto-assigned to two cases: each case is refreshed once. This needs `sql/routing_auto_assignment.sql` applied (follow-up "Automatic assignment in the worker" below).
- [ ] Force an analysis failure (for example a wrong model name): the document shows "Analyse fehlgeschlagen", the job is Ready, the worker log has no document text, and "Erneut analysieren" works once the cause is fixed.
- [ ] The `raw_response` JSON filter in Python and the timestamp comparisons behave the same on PostgreSQL as on SQLite: no refresh runs twice for one batch, and the header shows "abgeschlossen" with the snapshot's time.

Checks for the deadline list (section "Several deadlines per case (step 25)", part 1):

- [ ] Run `sql/case_deadlines.sql` before deploying the backend. Then the check query at the end of the file returns 0, and running the file a second time adds no rows.
- [ ] Every case with a Hauptfrist shows it in Was ist zu tun? as "Sonstige" with "Aus bisheriger Hauptfrist übernommen". Heute wichtig, Diese Woche and Alle Vorgänge show the same order as before the deployment.
- [ ] As Manager: add a second, later deadline; the Hauptfrist stays. Mark the first one done; the Hauptfrist moves to the second. As User or Viewer: no buttons.
- [ ] Approve a document analysis with a later deadline: it appears as a confirmed deadline with its source, and the earlier Hauptfrist stays. Superseded by part 3: approval adds no deadline; check instead that a Pending analysis from before the deployment adds its deadline as "unbestätigt" on approval.

Checks for ranking and dashboards (same section, part 2):

- [ ] On real data, Heute wichtig and Diese Woche show the deciding deadline with type, "Vorbereitung ab …" and, for a suggested one, "unbestätigt". A Verjährung or Gerichtsfrist whose preparation has started ranks Hoch although its due date is weeks away. Check with a lawyer that this order is wanted.
- [ ] `GET /dashboard/today` on the real PostgreSQL database: four queries, and the response time is unchanged for the number of cases in production.
- [ ] A real deadline in early January shows "Vorbereitung ab" in late December on a working day (not 24., 25., 26. or 31.12.), in Was ist zu tun? and on Heute wichtig / Diese Woche alike (section "Preparation start skips public holidays").

Checks for the extraction (same section, part 3):

- [ ] Analyse five real documents with several deadlines and typical traps: an invoice with a payment term, an instalment plan, a letter that names an expired offer, a court summons and a contract with a notice period. Every real deadline appears as "unbestätigt" with the right type, page and passage. No invoice date, instalment date, delivery period, history date or expired offer appears; they are the prompt's part, which the code check cannot catch when the quote is correct. Record how many items `uncertainty_notes` reports as dropped and why.
- [ ] Upload a batch of five documents into one case through the worker. All five analyses stay "Prüfung ausstehend" and the deadlines of all five are in the list.
- [ ] Analyse one of them again with "KI analysieren": no deadline appears twice, and a rejected one does not come back.

Checks for deadlines without a fixed date (section "Part 3 follow-up: deadlines without a fixed date"):

- [ ] Analyse three real letters with a relative deadline ("innerhalb von 14 Tagen nach Zugang", "binnen eines Monats nach Zustellung", a notice period in a contract). Each appears under "Fristen ohne festes Datum – bitte prüfen" with the right type, the verbatim quote and the trigger event. No dated deadline appears there twice, and no date is calculated.
- [ ] As Manager, "Als Frist anlegen" on one item: the form opens in Was ist zu tun? with type, description and Fundstelle. After saving, the deadline is confirmed with file, page and passage. KI-Prüfung shows "Als Frist angelegt", and the hint in the deadline list counts one less.
- [ ] On the real PostgreSQL database, the change to `raw_response["undated_handled"]` is stored (JSONB), and `GET /cases/{id}/undated-deadlines` answers quickly for a case with many analyses.

Checks for summaries built while analyses were unconfirmed (section "KI-Prüfung: Zusammenfassung trotz unbestätigter Dokumentanalysen"):

- [ ] Repeat the CF-0007 flow: with two analyses "Prüfung ausstehend", the button shows the notice with 2; "Erst Dokumentanalysen prüfen" scrolls to them; "Trotzdem erstellen" builds a summary whose card says "Erstellt, während 2 Dokumentanalysen noch nicht bestätigt waren". Approving the first analysis creates a summary with "1 Dokumentanalyse"; approving the second creates one without a hint.
- [ ] Upload two documents through the worker: the summary of the automatic refresh shows the hint with both file names.

Checks for login attempt limiting (section "Login attempt limiting (step 31, done in code on 8 December)"):

- [ ] Run `sql/login_throttles.sql` before deploying the backend. Then the check queries at the end of the file succeed: the table is empty and RLS is on.
- [ ] **Client IP through the frontend rewrite.** Fail one login from the office network and one from a phone hotspot, with any email. The two "login failed" lines in the Vercel log of the backend must show two different `ip_ref`. If they differ, lower `MAX_FAILURES_PER_IP` in `services/login_throttle.py` from the temporary 200 to 20 and redeploy. If they are the same, the backend sees Vercel's proxy and not the browser: keep 200 until this is solved.
- [ ] Fail six logins with a test account: five answer "E-Mail oder Passwort nicht korrekt.", the sixth shows "Zu viele Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.", also with the correct password. After 15 minutes the correct password works.
- [ ] On PostgreSQL, send ten wrong logins for one email at the same moment (parallel requests). Exactly five answer 401, the others 429, and the row shows `failures = 5`.

## Open follow-ups from the audit work

Twelve gaps were noticed while fixing P1; all were deliberately left for later. None loses content silently; each is small. A thirteenth, from the monitoring step (older log lines with names in them), is fixed; see "Log lines without personal data". A fourteenth came from the deployment on 3 December (last row); it is fixed. A fifteenth, from the KI-Chat history list (more than 200 messages), is fixed; see "KI-Chat: follow-up search text and newest 200 messages". Four more came from the automatic analysis after upload on 4 December (the rows before the last). One of them, the outdating of Pending suggestions by a batch, was fixed in step 25, part 3, which added three new rows after it. The part 3 follow-up (deadlines without a fixed date) added three more, before the last row.

| Follow-up | Effect today |
| --- | --- |
| Forwarded email above the 50 MB attachment limit | Skipped as a whole with a warning, including its short body text. |
| Request cut off by the hosting platform during processing | The document stays locked for up to 30 minutes, then recovers. |
| Failed automatic case suggestion | No trace for the user; only the server log. Needs a decision (see below). |
| OCR outage during processing | The document stays `Partial` until someone clicks retry. |
| Notes about skipped logos and signature files | Stored, but not shown in the interface. |
| Error text sent to the browser | Still happens in `routes/assistant.py` and `routes/documents.py`. |
| Management summary approved with a role text over 200 characters | Fails with a plain error. |
| Error message containing a NUL character | Saving the `Failed` status would fail too. |
| Unusual extra body formats in an email, and `message/global` forwards | Produce a warning and `Partial`, or are merged as before. |
| HTML and plain text worded differently (links, bullets) | The paragraph is stored twice. Check on real emails first. |
| Database built from `scripts/migrate.py` | Has no status check; existing tables do not get the unique constraint on chunks. |
| Resumed batch upload | A failure to report an upload error is only written to the browser console. |
| Automatic analysis in the cron runner | `routes/cron_processing.py` indexes but neither routes nor analyses automatically; only the worker does. A document indexed by the cron runner keeps the button flow. |
| Automatic assignment in the worker | Fixed in the repo on 4 December; **`backend/sql/routing_auto_assignment.sql` must be run in Supabase by hand** (after `case_routing_events.sql` and `routing_correction_fix.sql`), until then the problem stays in production. The worker writes `event_type="auto_assignment"`, but the check in `sql/routing_correction_fix.sql` allowed only `suggestion`, `confirmation` and `correction` (confirmed in production). The insert failed and was rolled back, so the document stayed unassigned and only documents assigned at upload were analysed automatically. The new file drops and re-adds `document_case_routing_events_event_type_check` with `auto_assignment` added: same name, widens only, safe to run again. Regression test: `tests/test_correction_consistency.py` checks that every routing `event_type` written in `app/` and `scripts/` is allowed by the newest SQL file that defines the check; it fails on the old code. Still open: the failure is logged with `log.exception` in the worker, which breaks the log rule. |
| `POST /documents/{id}/analyze` without a case check | The endpoint checks only the role (`require_editor`), not `require_case_edit` on the document's case. The worker checks edit rights before it analyses. "Erneut analysieren" uses the endpoint unchanged. Found on 4 December. |
| Pending suggestions outdated by a batch | Fixed in step 25, part 3 (7 December). A new analysis outdates only earlier analyses of the same document, so after a batch every analysis stays Pending and KI-Prüfung shows them one after another. Every deadline of every document is in the deadline list as a suggestion. Regression test: `tests/test_deadline_extraction.py::test_a_new_analysis_outdates_only_analyses_of_the_same_document`. Found on 4 December. |
| Management summary "Offene Frist" | Fixed on 8 December: the summary has no deadline any more and points to the deadline list; its approval adds no deadline. See "Management summary without Offene Frist". Regression test: `tests/test_case_deadlines.py::test_summary_approval_does_not_add_the_old_open_deadline`. |
| Suggested deadlines after a re-analysis | When a re-analysis of a document no longer finds a deadline, the suggested row from the earlier analysis stays in the list until someone rejects it. A new analysis adds no duplicate (same date and type). Found in step 25, part 3. |
| Deadlines of an analysed document without a case | `POST /documents/{id}/analyze` on a document without a case keeps its checked deadlines in `raw_response` (`outcome: no_case`) and stores no rows; approving it later does not add them. Neither button nor the worker analyses such a document. Found in step 25, part 3. |
| Deadlines without a fixed date in older analyses | Analyses from before prompt v12 have no `undated_deadlines`; their relative and dropped deadlines remain only as text in `uncertainty_notes`, which KI-Prüfung does not show. A new analysis of the document lists them. Found in the part 3 follow-up. |
| Deadlines without a fixed date of a document without a case | As with dated deadlines (row above), an analysis without a case keeps them only in `raw_response`; `GET /cases/{id}/undated-deadlines` lists analyses whose `current_case_id` is the case. Found in the part 3 follow-up. |
| Item created and its deadline rejected later | "Als Frist angelegt" stays when the created deadline is later rejected or edited; the item does not come back into the hint. Found in the part 3 follow-up. |
| `DATABASE_URL` without `+psycopg` | Fixed. `get_database_url` (`app/database.py`) refuses a `postgresql://` or `postgres://` URL at start with a clear message that the URL must start with `postgresql+psycopg://` (psycopg 3 only), instead of the hard-to-read import error for psycopg2 (the cause of the incident on 3 December). The old `postgres://` → `postgresql://` rewrite is removed; the message never contains the URL. Regression test: `tests/test_database_url.py`. |

## Decisions and support needed

Four decisions are needed by Dec 1, 2026 to hold the phase 1 date; the rest can follow during phase 1.

Needed for phase 1:

- [ ] Ranking rule: what makes a case Hoch, Mittel, Im Blick or Geplant, and how a new incoming document ranks against a deadline. One page from Arpad Kiss is enough. A provisional rule is in code (section "Provisional ranking rule"); confirm or correct it.
- [ ] "Meine Fälle": does a user see all cases of the firm, or only cases they are responsible for or have access to?
- [ ] "Heute wichtig": always the top three, or every case above a threshold?
- [ ] Where the five functions without a screen go (table above), or approval of the proposals there.

Needed during phase 1:

- [ ] Whether deadlines get a "confirmed" status, as p. 2 implies, and who confirms. Provisional since 7 December (step 25): yes; only Managers with edit rights on the case confirm, edit, reject, add or close deadlines, as with the Hauptfrist before. A Hauptfrist entered when a case is created counts as confirmed by its creator.
- [ ] Preparation lead per deadline type (step 25). Provisional, in the marked block of `services/case_deadlines.py`: Antwortfrist 3, Zahlungsfrist 3, Gerichtsfrist 10, Gerichtstermin 10, Vertragsfrist 10, Verjährung 20, Sonstige 3 working days. Since 9 December, public holidays of all Bundesländer and the firm days off 24.12./31.12. are counted out (section "Preparation start skips public holidays"). Confirm or correct the values and the list of types.
- [ ] Whether unconfirmed deadlines appear on Heute wichtig (step 25, part 2). Default for part 2: yes, ranked like confirmed ones and marked "unbestätigt". Built since 7 December; `RANK_SUGGESTED_DEADLINES` in the marked block of `services/case_ranking.py` turns it off, then for Heute wichtig, Diese Woche and Alle Vorgänge alike.
- [ ] Whether clause-level sources ("Ziff. 4.2") are required for the pilot or page-level sources are sufficient.
- [ ] Content of Einstellungen.
- [ ] "Risiko übernehmen": the block "KI-Vorschlag zur Risikobewertung" with this button (Manager only, `POST /cases/:id/confirm-risk`) and the button "Risikovorschlag aktualisieren" were removed from the overview in commit 807302a. No frontend code calls either endpoint now; `onRiskConfirmed` is passed to `OverviewTab` but unused. Restore them in the Fallübersicht, or not.
- [ ] The "Priorität" cell in Fallübersicht shows the case risk (labelled "Risiko") until `GET /cases/:id` returns the ranking fields (Einstufung, next date). Then it can show the Einstufung as on p. 4.
- [x] Lato as a bundled font: yes (30 November). Bundled locally with its licence (section "Navigation shell and design tokens").
- [ ] Search field in the top bar: the simulation reads "In diesem Fall suchen …". A search inside one case does not exist, so the field searches all cases and reads "Fälle durchsuchen". Build a search inside a case (on the case pages), or keep the case search?
- [ ] Einstufung colours: the dots on p. 1 show Mittel blue and Im Blick green, the badges on p. 3 Mittel amber and Im Blick blue, and the badges on p. 2 are all blue. The app uses the p. 3 scheme everywhere, also for the badges on Diese Woche. Confirm, or use different colours per page?
- [ ] Case header badge: p. 4 shows "Aktiv" (green) next to the title and "In Bearbeitung" (blue) in Fall auf einen Blick. The app shows the case status in both places, in blue. Show an Aktiv / Archiviert / Abgeschlossen badge in the header instead, and should each status get its own colour?
- [ ] "Neuer Eingang" badge in the case header (p. 4): the data now exists (`is_new_incoming` per document from `GET /cases/:id/documents`, which the case page already loads). Show it when at least one document is new?
- [ ] Risiken tile in Fallübersicht ("3 Prüfpunkte" on p. 4): the count needs the stored snapshot (`GET …/intelligence/latest`, one extra request on the overview). Add it, or leave the tile out?
- [ ] Proposal for the manager (3 December): KI-Prüfung and Verlauf in the case header. "KI-Vorschläge prüfen" stays in the header with the number of pending items (`/cases/:id/ki-pruefung`). The header link "Verlauf anzeigen" was removed; the Verlauf is opened through the tile "Verlauf" in the Fallübersicht (`/cases/:id/aktivitaeten`, still valid, "Schließen" back to the previous tab). Confirm, or bring a header link back?
- [x] Label "Fallvorschau" on rows 2 and later of Heute wichtig: renamed to "Fall öffnen" (30 November), in the lighter style. It opens the full case; the preview pages (p. 11–19) are not built.

* [ ] Was removing the "Fall-Intelligence" start button from KI-Assistent in commit 2aa56a1 ("fixing bug", 16 November) on purpose? The analysis can now be started from the Sachverhalt tab. The unused `CaseIntelligenceView` was removed with the phase 3 cleanup (3 December); only the question whether the removal was on purpose remains.
* [x] Should `POST /cases/:id/assistant/intelligence` require edit rights? Done: it now checks `require_case_edit`, like the button (section "Risiken & Widersprüche tab").
* [ ] Priority badge on Risiken & Widersprüche (p. 7 shows "Hoch", "Prüfen"): the case analysis has no field for it. Either the analysis gets a severity per item (prompt and schema change; older snapshots have none), or a fixed rule sets it (e.g. every Widerspruch "Hoch", everything else "Prüfen"). Until then no badge is shown. Since 1 December each card has the icon of p. 7; its colour follows the kind (red triangle for Widerspruch and fehlender Beleg, blue magnifier for Offene Frage), not a severity. Should it change colour once a severity exists?
* [x] Type labels on Risiken & Widersprüche. Decided on 30 November, following the kinds as on p. 7: a Widerspruch with an available source is "Belegte Tatsache"; a Widerspruch without one and every fehlender Beleg (from `evidence_map` or `information_gaps`) is "KI-Einschätzung"; an offene Frage (`unresolved_issues`) is "Offene Frage". Information gaps were "Offene Frage" before.
* [ ] "Behauptete Teilzahlung" in the Fallangaben of the Sachverhalt tab (p. 5): no case field holds a claimed or disputed payment. Add a field to the case form (or take it from the analysis), or leave the row out? Until then it is not shown.
* [ ] Document tags on Dokumente (p. 8): "Kernbeleg", "Prüfpunkt" and "Second Review" need a role attribute per document, and a decision on who sets it (by hand, or proposed by the AI and approved). Until then only "Neuer Eingang" is shown. Since 2 December `documents.document_role` exists (`evidence` / `draft`, section "Schriftsatz prüfen tab"); these tags could become further values or a separate attribute.

Schriftsatz prüfen (p. 9), decided on 2 December for the backend:

* [x] Drafts in the case file: a draft is not evidence. `documents.document_role` (`evidence` default, `draft`) is set to `draft` when a document is chosen for a draft review; drafts are left out of retrieval and case analysis for every other AI function (Sachverhalt, Risiken, chat, brief functions, report, management summary, document analysis).
* [x] Strategy: free text, required per review; the frontend will prefill it later (e.g. from the approved recommendation). No Mandant, Rolle or Adressat fields.
* [x] Reviews are stored in the new table `draft_reviews`; the tab shows the latest one.
* [x] Draft length limit: 60,000 characters.
* [x] PDF positions: page only ("S. n"); DOCX: paragraph ("Abs. n").
* [x] Point kinds: `contradiction`, `missing_evidence`, `strategy_conflict`, `legal_risk`, `wording_risk`. The impact Hoch / Mittel / Niedrig / Unklar is returned; the frontend shows it as a badge.
* [x] A quote that is not verbatim: the point is kept, the quote is null (no highlight).
* [x] No "Zu Entwurf erstellen" button and no return link from the upload page. Superseded on 3 December for the button: it exists now (below); there is still no return link from the upload page.
* [ ] Reset a draft to evidence: today a document stays `draft` once chosen, also when the review failed. Is a way back needed, and who may use it (editors, Manager only)?
* [x] Drafts created later from Entwurf erstellen (p. 10): should they get the role `draft` automatically when saved as a document? Decided: yes. The role is set in the commit that creates the document, before indexing (section "Backend endpoints (session 2)").
* [x] "Zu Entwurf erstellen" on p. 9: built on 3 December. It opens Entwurf erstellen with `?aus_pruefung=<review_id>` and prefills the review's strategy only (Q1); editors only, with a stored review (section "Loop (session 4)"). Sending the review's points is version 2 (below).
* [ ] Clause references ("Ziff. 4.2") for the case sources of a review: same decision as the clause-level sources above.
* [ ] Document date on Dokumente: the row shows the upload date. Should a document date be stored, either the email `Date` header (today only in the chunk metadata) or a date entered on upload?
* [ ] "Neuer Eingang" means "uploaded on the last 3 Berlin days", in the ranking and on Dokumente. Should a "gesehen" attribute per document replace it, so that a read document is no longer new?
* [ ] Whether a failed automatic case suggestion should be shown to the user in the routing history. Today it leaves no trace outside the server log.

Entwurf erstellen (p. 10), decided on 2 December (section "Entwurf erstellen tab"):

* [x] Q1: "Zu Entwurf erstellen" on Schriftsatz prüfen only navigates and prefills the strategy; the review's points are not sent to the AI in v1.
* [ ] Version 2: send the points of a review (title and explanation) as "zu behebende Prüfpunkte" to the generation, as a revision loop?
* [x] Q2: Ton from four fixed values (Sachlich und bestimmt, Sachlich und verbindlich, Deeskalierend, Nachdrücklich). Dokumenttyp from four fixed values (Stellungnahme, Schreiben an Gegenseite, Klageerwiderung, Schriftsatz) plus "Andere …" as free text; Adressat likewise with "Andere …".
* [x] Q3: Grundlage card before the run: a fixed sentence, no search before the run.
* [x] Q4: the open points of the Risiken snapshot are shown only, never sent to the AI.
* [x] Q5: the tab shows only the latest draft; older drafts stay as documents.
* [ ] Q6: can a generated draft ever become evidence? Same decision as "Reset a draft to evidence" above.
* [ ] Whether notes about skipped logos and signature files should be visible in the Dokumente tab.
* [ ] 3.9 option B (keep chunk ids for unchanged text) or C (keep old chunk versions) later? Today (option A) a source cited before a document was processed again is shown as "Quelle nicht mehr verfügbar – Dokument wurde neu verarbeitet"; the cited passage itself can no longer be shown.
* [ ] Should text removed by tracked changes be viewable as a separately labelled section? Today a DOCX's tracked deletions are left out of the text; their number is kept in the metadata (`tracked_deletion_count`) and as a processing note ("Dokument enthält n nachverfolgte Löschungen; der gelöschte Text wurde nicht übernommen.").

KI-Chat, phase 3 cleanup on 3 December (section "Phase 3 cleanup: KI-Assistent → KI-Chat"):

* [x] Fallbericht (Kurz- and Detailbericht) removed. Sachverhalt, Risiken & Widersprüche and Was ist zu tun? replace it; "Schriftsatzvorbereitung" is replaced by Entwurf erstellen and Schriftsatz prüfen.
* [ ] A stored, exportable case report (for example as DOCX or PDF, built from the stored Sachverhalt and Risiken snapshots) as a possible later feature?
* [ ] Where the chat finally lives: as the eighth tab "KI-Chat" (today), or behind the search in the top bar? Decision for the manager.
