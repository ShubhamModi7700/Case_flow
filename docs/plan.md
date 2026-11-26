# CaseFlow: UX simulation V5.2 vs. current application

The target image can be reached by rebuilding the frontend shell and regrouping existing functions; no backend rewrite is needed. Of the 15 product views in the simulation, 2 can be reused as they are, 10 are adaptations of existing components, and 3 are new. Four code findings must be fixed before the first screens, because the new home page would otherwise show rankings and dates that cannot be trusted.

## Status on 26 November

All 19 critical (P1) findings from the technical audit are fixed in code on branch `fix/audit-p1`. None of it is deployed yet, and none of it has run against real services: every fix is tested with stand-ins for the database, OpenAI and storage. The interface work has not started.

| Audit package | Findings | Status |
| --- | --- | --- |
| A. AI endpoints | 3.1–3.4, 3.8, 4.7, 4.8 | Fixed in code |
| B. Schema | 3.5, 3.11 | Fixed in code; 3.5 also corrected in production |
| C. Job and status logic | 4.1, 4.2, 4.4 | Fixed in code |
| D. PDF extraction | 1.1, 1.9, plus 1.2 and 1.3 from P2 | Fixed in code |
| E. Email core and encoding | 1.6, 2.1–2.4, 3.6, plus 2.6, 2.7 and 2.8 from P2 | Fixed in code |

Every fix has a regression test that fails on the old code. Backend tests went from 194 to 355, frontend tests from 20 to 26.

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
| Navigation shell: sidebar, top bar, search field (all pages) | `ApplicationLayout` in `App.tsx` | Adapt | New sidebar entries, top bar, blue design tokens instead of slate. |
| Heute wichtig (p. 1) | `Dashboard.tsx`, `DashboardWorklist.tsx`, `GET /dashboard/worklist` | Adapt | Today the list mixes task rows and case rows, so one case can appear several times. The simulation shows one row per case, top 3 of N. KPI cards are dropped. |
| Diese Woche (p. 2) | `next_seven_days_items` from the same endpoint, today a toggle inside the worklist | Adapt | Own route, grouped by date. |
| Alle Vorgänge (p. 3) | `CaseList.tsx`, `GET /cases?sort=priority` | Adapt | Rank column, "Nächster Schritt / Termin", Einstufung badge. Existing filters and search stay, collapsed. |
| Case header and seven tabs (p. 4–10) | `CaseDetail.tsx`, `TabButton.tsx` | Adapt | The active tab is local state. It must move into the URL (`/cases/:id/:tab`) so the home page, "Nächste Schritte" and back links can deep-link. |
| Fallübersicht (p. 4) | `OverviewTab.tsx`: signal cards, latest development, approved summary | Adapt | Re-layout into "Fall auf einen Blick", recommendation card, next steps, four tiles. The data is present. |
| Sachverhalt & Chronologie (p. 5) | `ChronologyView` and `key_events` from case intelligence, approved management summary | Adapt | Lift out of the assistant into its own tab. The current "Verlauf" tab is an activity log (uploads, edits), not the factual chronology. |
| Was ist zu tun? (p. 6) | `RecommendedActionTab.tsx`, `TasksTab.tsx` | Adapt | From one recommendation to a ranked list, each with reason and source. |
| Risiken & Widersprüche (p. 7) | `contradictions`, `information_gaps`, `unresolved_issues` in case intelligence | New | New tab on existing data. The fact / AI assessment / open question labelling partly exists (facts vs. party claims). |
| Dokumente (p. 8) | `DocumentsTab.tsx` | Reuse | Optional: role label per document (Kernbeleg, Neuer Eingang). That attribute does not exist yet. |
| Schriftsatz prüfen (p. 9) | `brief_review` mode, `BriefReviewView` | Adapt | Own tab. The draft excerpt with the highlighted passage next to the findings is new. |
| Entwurf erstellen (p. 10) | `brief_evidence`, `brief_outline`, `brief_draft` modes and their form in `CaseAssistant.tsx` | Adapt | Own tab. Dokumentart, Adressat, Ziel and Hinweise already exist as fields; "Ton" is missing. |
| Unterlagen hinzufügen, Mehrfach-Upload (p. 1) | `DocumentsPage.tsx`, upload batches, AI case routing, `.eml` / `.msg` / PDF / Word / Excel | Reuse | Link from the home page. This already works, although the simulation lists it as concept only. |
| Search "In diesem Fall suchen" | `retrieval.py`, case Q&A | New | Backend exists; the results view is new. |
| Einstellungen | `Users.tsx` (managers only) | New | Content is not defined in the simulation. |

Total: 2 reuse, 10 adapt, 3 new. The Fallvorschau pages (p. 11–19) and the Demo-Menü, Hinweise and Feedback pages (p. 20–22) are demo scaffolding and are not built; every real case opens the full case view.

## Existing functions the simulation gives no place to

Five working functions have no screen in V5.2. Each needs a decision before the case tabs are regrouped, otherwise they disappear by accident.

| Existing function | Where it is today | Proposal |
| --- | --- | --- |
| Approval of AI suggestions and management summaries | Tab "KI-Vorschläge prüfen" (`KITab.tsx`) | Keep. It is the mechanism behind "Fachliche Freigaben bleiben beim verantwortlichen Anwalt" (p. 20). Show as a review badge in the case header that opens a panel. |
| Tasks: create, assign, complete | Tab "Aufgaben" | Merge into "Was ist zu tun?" below the recommendations. |
| Activity log | Tab "Verlauf" | Move behind a link in Fallübersicht. |
| Free question-and-answer chat on the case | Tab "KI-Assistent" | Attach to the search field in the top bar, or keep as an eighth tab. |
| Fall anlegen, Fall bearbeiten, Fall löschen, access rights, user administration | Sidebar and case header | Button on "Meine Fälle"; user administration under Einstellungen. |

The simulation is also internally inconsistent in four places that affect implementation:

- Rheinwerk is "Im Blick" on p. 3 and "Geplant" on p. 2. The rule that assigns Hoch / Mittel / Im Blick / Geplant is not defined anywhere.
- Südwerk has no deadline but ranks second. So the ranking is not by date alone; new incoming documents count. That rule also needs defining.
- P. 1 shows three cases under "Heute wichtig"; p. 3 says two cases need immediate action.
- P. 2 states that an unconfirmed deadline is not shown as secured. The data model has no "deadline confirmed" attribute.

Sources are shown as "Kaufvertrag, Ziff. 4.2" and "Entwurf, Abs. 3". The application stores document and page number per text chunk, so "S. 2" is possible today; clause and paragraph references are not.

## Code findings that gate the UI work

Four findings sit directly under the first screens and are fixed first. They are separate from the technical audit, whose status is in the section above. The "today" finding is fixed in the backend and the case tab route in the frontend; the other two are open.

| Finding | Where | Why it gates the UI | Fix |
| --- | --- | --- | --- |
| Two separate priority calculations | SQL score in `routes/cases.py` (`list_cases`); Python rules in `services/dashboard_worklist.py` | "3 von 10" on the home page and ranks 01–10 on the case list must be the same order. Today they can differ. | One ranking service at case level, used by both endpoints. It returns rank, Einstufung and the reason for it. |
| Inconsistent "today" | Worklist uses Europe/Berlin; `list_cases`, `/dashboard/summary` and `services/risk.py` use `date.today()` in server time | Around midnight "Frist morgen" and "überfällig" can differ between two screens. For a deadline tool that is a correctness error. | **Backend fixed in code.** `berlin_today()` moved to `app/clock.py` and is used by the case list filters and priority, the dashboard summary, the risk suggestion, the assistant work status (`services/case_work_status.py`) and the timeline "Anstehend" flag (`routes/timeline.py`). Timestamps stay UTC. Tests: `tests/test_berlin_today.py`. **Frontend open:** `CaseList.tsx` (`isOverdue`, uses the UTC date), `TaskList.tsx` (`isTaskOverdue`) and `OverviewTab.tsx` (overdue deadline and tasks) use the browser clock; `TimelineTab.tsx` shows deadlines as midnight UTC, i.e. one day early west of UTC. To be switched to the date the API returns. |
| Every user sees every case | `services/case_access.py`: `can_view_case` always returns true, `scope_case_query` returns the query unchanged | "Meine Fälle" and "Heute wichtig" need a definition of whose cases are listed. For a law firm pilot, firm-wide read access to all files, documents and AI answers needs an explicit decision. | Decision first (see below), then scope by responsibility or access entry. The access table already exists. |
| Case tab is not in the URL | `CaseDetail.tsx` keeps the tab in `useState` | All navigation on p. 1–4 depends on links that open a specific case tab. | **Fixed in code (frontend).** Route `/cases/:id/:tab`; `/cases/:id` opens Übersicht, an unknown tab name redirects to it. URL names: `uebersicht`, `handlungsempfehlung`, `dokumente`, `aufgaben`, `verlauf`, `ki-assistent`, `ki-vorschlaege`, defined only in `components/case-detail/caseTabs.ts`, which also takes former names for redirects when tabs are renamed. Browser back and forward move between tabs. Existing links still open the case without a tab. Tests: `tests/CaseDetailTabs.test.tsx`, `tests/caseTabs.test.tsx`. |

One further point is independent of the UI and should be done immediately: the project archive contains `backend/.env` with the live database URL, the Supabase service-role key, the OpenAI key, the session secret and seven user passwords. The file is excluded from git but travels with every ZIP of the folder. All of these should be rotated and the seeded passwords changed.

Not gating the first step, but required before the pilot: login has no attempt limiting (`routes/auth.py`), and there is no CI configuration in the archive.

Tests on 26 November 2026, after the audit fixes: backend 355 passing, frontend 26 passing, frontend type check clean. 18 of the frontend tests cover the current dashboard and will be rewritten with it.

## Sequence and first functional result

The first functional result, covering p. 1–4 of the simulation in the existing application on real data, is proposed for Dec 11, 2026. The dates assume one developer full time and the decisions below by Dec 1, 2026; they are a proposal to be confirmed.

| Phase | Content | Result that can be checked | Proposed date |
| --- | --- | --- | --- |
| 0a. Audit P1 fixes | All 19 critical findings from the technical audit, each with a regression test. | Backend 355 and frontend 26 tests passing on branch `fix/audit-p1`. | Done in code on 26 November |
| 0b. Staging check and deployment of the P1 fixes | The checklist below, run with the real database, real OCR and real files. | Checklist ticked; fixes live. | Open: needs the staging environment and sample files |
| 0c. UI foundations | Rotate secrets. One ranking service. Berlin date everywhere. Tab routes. | Home page and case list return the same order from the API; tests cover the ranking rules. | Dec 4, 2026 |
| 1. Pages 1–4 | New shell and design tokens. Heute wichtig. Diese Woche. Alle Vorgänge. Case header with seven tabs and the new Fallübersicht. Existing tab contents stay reachable under the new tab names. | Click path as in the simulation: home, case list, open case, switch tabs, back. Deployed on a staging URL for Arpad Kiss to compare. | Dec 11, 2026 |
| 2. Case content | Sachverhalt, Was ist zu tun?, Risiken & Widersprüche, Dokumente in the new layout. Review badge for AI approvals. | Each tab shows existing AI results with sources. | Dated after the phase 1 review |
| 3. Drafting | Schriftsatz prüfen and Entwurf erstellen as tabs, with the draft-to-review loop. | Draft created from the form, then reviewed against the file. | Dated after the phase 1 review |
| 4. Pilot readiness | Audit P2 (17 findings open) and P3 (10 open), the follow-ups below, access model, login limiting, CI, search results view, Einstellungen. | Audit list closed or accepted item by item. | Dated after the phase 1 review |

The old screens are replaced route by route, not behind a second application. After phase 1 the old dashboard and the old tab bar are gone, and nothing from phase 2 onward is hidden: the existing tab contents remain usable in their current layout until their turn comes.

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

## Open follow-ups from the audit work

Twelve gaps were noticed while fixing P1 and deliberately left for later. None loses content silently; each is small.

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

## Decisions and support needed

Four decisions are needed by Dec 1, 2026 to hold the phase 1 date; the rest can follow during phase 1.

Needed for phase 1:

- [ ] Ranking rule: what makes a case Hoch, Mittel, Im Blick or Geplant, and how a new incoming document ranks against a deadline. One page from Arpad Kiss is enough.
- [ ] "Meine Fälle": does a user see all cases of the firm, or only cases they are responsible for or have access to?
- [ ] "Heute wichtig": always the top three, or every case above a threshold?
- [ ] Where the five functions without a screen go (table above), or approval of the proposals there.

Needed during phase 1:

- [ ] Whether deadlines get a "confirmed" status, as p. 2 implies, and who confirms.
- [ ] Whether clause-level sources ("Ziff. 4.2") are required for the pilot or page-level sources are sufficient.
- [ ] Content of Einstellungen.
- [ ] Design source: fonts, colours and icons as a file, or permission to take them from the PDF.

* [ ] Whether a failed automatic case suggestion should be shown to the user in the routing history. Today it leaves no trace outside the server log.
* [ ] Whether notes about skipped logos and signature files should be visible in the Dokumente tab.
