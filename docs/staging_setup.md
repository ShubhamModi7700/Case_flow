# Staging environment: setup guide

Staging is a second, complete CaseFlow installation that shares nothing with production except the code. It is needed for step 0b in `plan.md`: the checklist "To verify on staging" must run against a real database, real OCR and real files before the P1 fixes are deployed.

Rule for every step below: if a value, account or URL is also used by production, it is wrong for staging.

Order at a glance:

1. Create the separate instances (section 1).
2. Prepare the environment variables (section 2).
3. Build and check the database, create the bucket, seed users (section 3).
4. Create the Vercel projects and point the staging frontend at the staging backend (section 4).
5. Decide on the cron fallback (section 5).
6. Run the smoke test (section 6).
7. Work through "To verify on staging" (section 7).

Open questions for the hosting owner are at the end.

## 1. What needs its own instance

| Item | Staging gets | Why |
| --- | --- | --- |
| Supabase project | A new project, not a second schema in the production project | Database, storage and service role key are all per project. A separate project means a staging key cannot reach production data. |
| PostgreSQL database | The database of the new Supabase project | Checks write documents, chunks and jobs; some deliberately create failures. |
| Storage bucket | `case-documents` (private) in the new project | Uploaded files go straight from the browser into this bucket. |
| OpenAI | Its own OpenAI project and API key | Usage and cost of the 300-page scan and other checks can be read separately; the key can be revoked without touching production. |
| Session secret (`SESSION_SECRET_KEY`) | Newly generated | A production session cookie must not be valid on staging, and the reverse. |
| Cron secret (`CRON_SECRET`) | Newly generated, only if the cron is used | See section 5. |
| Upload signing secret (`DIRECT_UPLOAD_SIGNING_SECRET`) | Newly generated, or left empty (then the staging service role key is used) | Signs upload sessions. |
| Users | Own email addresses and passwords | Lets the smoke test prove which backend answered (section 6). Never reuse production passwords. |
| Vercel projects | Frontend, backend API, worker daemon, each separate from production | See section 4. |
| Logs | Come with the separate Vercel projects | The checklist reads durations from the worker and API logs. |

Generate each secret separately, for example with `openssl rand -hex 32` (64 characters).

## 2. Environment variables

No real values are written here. "Own value" means staging must not use the production value. "Where" names where the variable is set:

- **API**: environment variables of the staging backend API project in Vercel.
- **Worker**: environment of the worker daemon (`backend/Dockerfile`, runs `scripts.document_worker`). The worker does not load `app/main.py`, so it does not need the session or cron variables.
- **Setup shell**: the shell in which `scripts.migrate` and `scripts.seed_users` are run once (section 3).
- **Frontend**: needs no variables. It calls `/api`, and `Fronted/vercel.json` forwards that to the backend (section 4).

### 2.1 Variables in `backend/.env.example`

**Application and database**

| Variable | Purpose | Own value for staging? | Where |
| --- | --- | --- | --- |
| `DATABASE_URL` | PostgreSQL connection (SQLAlchemy URL; SSL is required). **Must start with `postgresql+psycopg://`**: the image and `requirements.txt` install psycopg 3 only (`psycopg[binary]`). A plain `postgresql://` URL, and a `postgres://` URL (the code only rewrites it to `postgresql://`), make SQLAlchemy load psycopg2, which is not installed, so the API, worker and scripts fail at start. Supabase shows the string as `postgresql://…`; change the scheme by hand. | Yes: the staging Supabase connection string | API, Worker, Setup shell |
| `ENVIRONMENT` | Only the value `production` matters: it makes the session cookie `Secure` and `SameSite=None`. Any other value means `lax`, not `Secure` | Same as production (`production`) is recommended, because staging runs on HTTPS. See open questions. | API |
| `FRONTEND_URL` | Allowed CORS origin (the staging frontend URL); `localhost:5173` is always allowed | Yes: the staging frontend URL | API |

**Supabase**

| Variable | Purpose | Own value for staging? | Where |
| --- | --- | --- | --- |
| `SUPABASE_URL` | Base URL of the Supabase project, for storage | Yes | API, Worker |
| `SUPABASE_SERVICE_ROLE_KEY` | Server key for storage; also used to sign upload sessions when `DIRECT_UPLOAD_SIGNING_SECRET` is empty | Yes (it comes with the new project) | API, Worker |
| `SUPABASE_STORAGE_BUCKET` | Bucket name; default `case-documents` | The name can stay the same; the bucket is in the staging project | API, Worker |

**AI**

| Variable | Purpose | Own value for staging? | Where |
| --- | --- | --- | --- |
| `AI_PROVIDER` | AI provider; empty means `openai` | Same as production | API, Worker |
| `AI_EXTERNAL_PROCESSING_ENABLED` | Switch for any call to the AI provider; empty means `true`. Allowed "on" values: `1`, `true`, `yes`, `on` | Same as production (on), or off to test without AI cost | API, Worker |
| `OPENAI_API_KEY` | API key | Yes: key of the staging OpenAI project | API, Worker |
| `OPENAI_EMBEDDING_MODEL` | Embedding model (required) | Same as production | API, Worker |
| `OPENAI_EMBEDDING_DIMENSIONS` | Embedding size (required). The database columns are `vector(1536)` | Same as production | API, Worker |
| `OPENAI_VISION_TIMEOUT_SECONDS` | Timeout per OCR call (default in example: 300) | Same as production; the checklist measures these | API, Worker |
| `OPENAI_VISION_MAX_RETRIES` | SDK retries per OCR call | Same as production | API, Worker |
| `OPENAI_ANALYSIS_TIMEOUT_SECONDS` | Timeout per analysis call | Same as production | API, Worker |
| `OPENAI_ANALYSIS_MAX_RETRIES` | SDK retries per analysis call | Same as production | API, Worker |
| `OPENAI_EMBEDDING_TIMEOUT_SECONDS` | Timeout per embedding batch; the checklist checks a 250,000-token batch against it | Same as production | API, Worker |
| `OPENAI_EMBEDDING_MAX_RETRIES` | SDK retries per embedding batch | Same as production | API, Worker |

**Session and business rules**

| Variable | Purpose | Own value for staging? | Where |
| --- | --- | --- | --- |
| `SESSION_SECRET_KEY` | Signs the session cookie; the API does not start without it | Yes, always | API |
| `HIGH_FINANCIAL_AMOUNT` | Amount from which financial exposure counts as high (risk rule) | Same as production | API, Worker |

**Users** (`USER_1_…` to `USER_14_…`; the example lists 1 to 7)

| Variable | Purpose | Own value for staging? | Where |
| --- | --- | --- | --- |
| `USER_n_NAME`, `USER_n_EMAIL`, `USER_n_PASSWORD` | One login each; all three or none per number | Yes: staging users and passwords | Setup shell only |
| `USER_n_ROLE` | `Manager`, `User` or `Viewer` (`Admin` is stored as `Manager`; empty means `User`) | Choose per staging user | Setup shell only |

The user variables are read only by `scripts.seed_users`. They do not need to be set in Vercel. Note: in `.env.example`, the `USER_7_NAME` and `USER_7_EMAIL` lines contain stray spaces; do not copy those lines as they are.

### 2.2 Variables the code reads that are missing from `.env.example`

These were added to `.env.example` on 3 December, each with a comment. The `MAX_ATTACHMENT_*` lines carry the defaults; do not leave them empty, because an empty value fails at start.

| Variable | Purpose | Own value for staging? | Where |
| --- | --- | --- | --- |
| `OPENAI_ANALYSIS_MODEL` | Model for analysis and OCR. **Required**: without it every AI call fails with a configuration error | Same as production | API, Worker |
| `OPENAI_BASE_URL` | Optional other endpoint for the OpenAI SDK | Leave empty unless production sets it | API, Worker |
| `OPENAI_REASONING_EFFORT` | Optional: `minimal`, `low`, `medium`, `high` or `xhigh` | Same as production | API, Worker |
| `FRONTEND_URLS` | Comma-separated list of CORS origins; replaces `FRONTEND_URL` when set | Optional, staging URLs only | API |
| `DIRECT_UPLOAD_SIGNING_SECRET` | Signs upload sessions; falls back to `SUPABASE_SERVICE_ROLE_KEY` | Yes, if set | API |
| `CRON_SECRET` (or `CASEFLOW_CRON_SECRET`) | Bearer secret for `/internal/process-next-document`; at least 32 characters, otherwise every call gets 401 | Yes, only if the cron is used | API |
| `ENABLE_SERVERLESS_DOCUMENT_PROCESSING` | Must be `true` for the cron route to process anything; otherwise it answers 503 | Only if the cron is used | API |
| `MAX_ATTACHMENT_MB` | Largest single email attachment (default 50) | Same as production | API, Worker |
| `MAX_TOTAL_ATTACHMENT_MB` | Total attachments per email (default 250) | Same as production | API, Worker |
| `MAX_ATTACHMENT_DEPTH` | Nesting depth of forwarded emails (default 5) | Same as production | API, Worker |
| `MAX_ATTACHMENT_COUNT` | Number of attachments per email (default 200) | Same as production | API, Worker |

"Same as production" means only that the setting should match, so that staging behaves like production. Keys and secrets are never shared.

## 3. Database setup

### 3.1 Before you start: never run setup from a folder with a production `.env`

`app/database.py` loads `backend/.env` and does not overwrite variables that are already set. If you run the setup scripts in a checkout that contains the production `backend/.env`, every staging variable you forgot to set falls back to the **production** value. Then `migrate` or `seed_users` would write to production.

So run the setup from a clean copy of the code that has no `.env` file:

```
git -C <repo> archive HEAD backend | tar -x -C <empty folder>
```

Then, in `<empty folder>/backend`:

1. Install the dependencies: `pip install -r requirements.txt -c constraints.txt`.
2. Set `DATABASE_URL` (staging, starting with `postgresql+psycopg://`, see section 2.1) and the `USER_n_…` variables (staging) in this shell only.
3. Check the line `Loading environment from: …` / `.env exists: False` that every script prints first. If it says `True`, stop.

The scripts then print `driver`, `port` and `database`, but not the host. Check the host yourself in the `DATABASE_URL` you set before running anything.

### 3.2 Steps

1. **Create the Supabase project** in the agreed region (open question). Note the connection string (`DATABASE_URL`), the project URL (`SUPABASE_URL`) and the service role key.
2. **Enable pgvector.** The models use `vector(1536)` columns, so the extension must exist before the tables are created. In the Supabase SQL editor:
   ```sql
   create extension if not exists vector with schema extensions;
   ```
3. **Create the base tables** from the clean copy (section 3.1):
   ```
   python -m scripts.migrate
   ```
   This runs `Base.metadata.create_all` for all models (users, cases, tasks, documents, `document_processing_jobs`, history, chunks and the AI tables) plus the column migrations in `app/migrations`. No SQL file in `backend/sql` creates these base tables.
4. **Run the SQL files** in `backend/sql` in this order, in the Supabase SQL editor:

   | # | File | What it does |
   | --- | --- | --- |
   | 1 | `ai_rag.sql` | pgvector extension, document processing columns, `document_chunks` (with `unique (document_id, chunk_index)` if the table is new), `case_embeddings`, `ai_document_suggestions`, `case_ai_summaries`, search functions |
   | 2 | `ai_rag_improvements.sql` | Indexes, the check constraints `documents_processing_status_check` and `documents_embedding_status_check`, `set_updated_at` trigger function, new versions of the search functions |
   | 3 | `case_access.sql` | Table `case_access` and indexes |
   | 4 | `case_routing_events.sql` | Table `document_case_routing_events` |
   | 5 | `routing_correction_fix.sql` | Re-creates the event type check so that `'correction'` is allowed |
   | 6 | `routing_auto_assignment.sql` | Re-creates the event type check so that `'auto_assignment'` (the worker's automatic case assignment) is also allowed |
   | 7 | `increment_batches.sql` | Tables for batch uploads |
   | 8 | `add_document_fact_sources.sql` | Column `document_fact_sources` on `case_ai_summaries` |
   | 9 | `current_state_risk_status.sql` | Columns `suggested_status`, `status_reason` on `case_ai_summaries` |
   | 10 | `optional_case_fields.sql` | Makes `cases.company` nullable |
   | 11 | `document_role.sql` | Column `documents.document_role` (`evidence` by default, or `draft`) and the check `documents_document_role_check` |
   | 12 | `draft_reviews.sql` | Table `draft_reviews` (stored Schriftsatz-prüfen reviews) and its indexes |
   | 13 | `draft_generations.sql` | Table `draft_generations` (generated drafts of Entwurf erstellen) and its indexes |
   | 14 | `chat_conversations.sql` | Table `assistant_chat_conversations` (KI-Chat "Gespräche"), column `assistant_chat_messages.conversation_id`, their indexes, and a backfill that puts every user's existing messages per case into one conversation "Bisheriger Verlauf" |

   All files use `if not exists` or drop-then-add, so running one twice does no harm. Order matters in two places: `ai_rag.sql` before `ai_rag_improvements.sql`, and `case_routing_events.sql` before `routing_correction_fix.sql` before `routing_auto_assignment.sql` (each re-creates the same check; the last one run is in force). `chat_conversations.sql` needs the table `assistant_chat_messages` (from step 3), so it runs last.

   **Apply `chat_conversations.sql` before the backend with the KI-Chat conversations is deployed, and run it once more right after the deploy.** From that backend on, the chat reads and writes `assistant_chat_conversations` and `assistant_chat_messages.conversation_id`; without them every chat request fails. The backfill touches only messages without a conversation. The first run moves all existing messages into "Bisheriger Verlauf". The second run catches messages that the old backend wrote between the first run and the deploy, which would otherwise not be shown. Every other row stays as it is. On a new staging database the backfill finds nothing.

   **Apply `document_role.sql` before the backend is deployed.** From commit 4062e76 on, every evidence query (case search, Sachverhalt and Risiken, summaries, document analysis) reads `documents.document_role`; without the column these fail on a database that existed before. Apply `draft_reviews.sql` and `draft_generations.sql` in the same step: the Schriftsatz-prüfen and Entwurf-erstellen endpoints read and write these tables. On a new staging database, step 3 already creates them from the models; the files then add only what the models do not declare (for example the role check constraint, which the model lacks). Run them anyway, so that staging matches production. No document in the repo records the order used for production. This order is worked out from the file contents; confirm it with whoever set up production (open question).

   Because step 3 already created `document_chunks` from the model, `ai_rag.sql` does not re-create it. The model has the same unique constraint (`document_chunks_document_id_chunk_index_key`), so the check below must still find it.

5. **Check the schema.**
   - Repo level: `python -m pytest tests/test_schema_consistency.py -q` (from `backend/`, with `requirements-dev.txt`). These tests do **not** connect to a database. They check that every `processing_status` the code writes is allowed by the check in `ai_rag_improvements.sql`, and that the chunk model has the unique constraint. They prove that the repo is consistent, not that staging is.
   - Staging database: run these read-only queries in the SQL editor and compare with the expected result.
     ```sql
     -- 1. Every table from app/models.py exists (expect 21 rows).
     select table_name from information_schema.tables
     where table_schema = 'public' and table_name in (
       'users','cases','case_access','tasks','documents',
       'document_upload_batches','document_upload_batch_items',
       'document_case_routing_events','document_processing_jobs','history',
       'document_chunks','ai_queries','ai_query_sources','case_embeddings',
       'ai_document_suggestions','case_intelligence_snapshots',
       'case_ai_summaries','assistant_chat_conversations','assistant_chat_messages',
       'draft_reviews','draft_generations')
     order by 1;

     -- 2. Status check allows exactly the values the code writes
     --    (Uploaded, Extracting, Chunking, Embedding, Ready, Partial, Failed).
     select pg_get_constraintdef(oid) from pg_constraint
     where conname = 'documents_processing_status_check';

     -- 3. Chunk uniqueness (expect UNIQUE (document_id, chunk_index)).
     select pg_get_constraintdef(oid) from pg_constraint
     where conname = 'document_chunks_document_id_chunk_index_key';

     -- 4. Routing events accept 'correction'.
     select pg_get_constraintdef(oid) from pg_constraint
     where conname = 'document_case_routing_events_event_type_check';

     -- 5. Document role (expect CHECK (document_role IN ('evidence', 'draft'))
     --    and the column with default 'evidence', NOT NULL).
     select pg_get_constraintdef(oid) from pg_constraint
     where conname = 'documents_document_role_check';
     select column_default, is_nullable from information_schema.columns
     where table_schema = 'public' and table_name = 'documents'
       and column_name = 'document_role';

     -- 6. KI-Chat conversations: the column exists (expect 1 row, is_nullable YES)
     --    and every message belongs to a conversation (expect 0).
     select is_nullable from information_schema.columns
     where table_schema = 'public' and table_name = 'assistant_chat_messages'
       and column_name = 'conversation_id';
     select count(*) from public.assistant_chat_messages where conversation_id is null;
     ```
   If query 2 returns nothing, `ai_rag_improvements.sql` did not run; a `Partial` document would then be stored without the database check that production has (`plan.md`, "Open follow-ups": "Database built from `scripts/migrate.py`").
6. **Create the storage bucket** `case-documents` in the staging Supabase project. Set it to **private**: the app only hands out short-lived signed URLs.
7. **Seed the staging users** from the clean copy:
   ```
   python -m scripts.seed_users
   ```
   It creates or updates each configured user (`Created: n, updated: m`). Create at least one Manager (for `/monitoring/document-processing`) and one User. Use email addresses that do **not** exist in production; the smoke test relies on that.

## 4. Vercel

### 4.1 Projects

| Project | Root directory | What it deploys | Environment variables |
| --- | --- | --- | --- |
| Staging frontend | `Fronted/` | Vite build; `Fronted/vercel.json` forwards `/api/*` and serves `index.html` for all other paths | None |
| Staging backend API | `backend/` | FastAPI app via `backend/index.py` | All "API" rows of section 2 |
| Staging worker daemon | `backend/` | Image from `backend/Dockerfile`; runs `python -m scripts.document_worker --loop --poll-seconds 10` | All "Worker" rows of section 2 |

Today the worker is declared in `backend/vercel.json` (`daemons.document-worker`, Dockerfile, one instance in `fra1`). That file sits in the same root as the API, so as the repo stands, the API project also deploys the daemon. Staging can mirror that (one backend project that runs both), or split the daemon into its own project. Splitting needs a decision on where the daemon config lives (open question). In both cases the daemon must get the staging `DATABASE_URL`, `SUPABASE_*` and `OPENAI_*` values, never production ones.

None of the staging projects may be linked to the production Git deploy hooks, domains or environment variables. Create them as new projects, not as "Preview" environments of the production projects: a preview deployment lives in the production project, and every variable that is set for all environments there would reach staging.

### 4.2 Pointing the staging frontend at the staging backend

`Fronted/src/api.ts` uses `baseURL: "/api"`, and `Fronted/vercel.json` sends it to a fixed address:

```json
{ "source": "/api/(.*)", "destination": "https://case-flow-backend.vercel.app/$1" }
```

A staging frontend deployed from `main` as it is **would send every request to the production backend**. Rewrites in `vercel.json` cannot read environment variables, so a project setting alone does not change this.

**Proposal: a `staging` branch.**

- Create a branch `staging` from `main`. Its only difference is the `destination` above, set to the staging backend URL.
- The staging frontend project deploys from the `staging` branch only (Vercel: Settings → Git → Production Branch = `staging`).
- To stage new code, merge `main` into `staging`; that keeps the changed line.
- Guard: never merge `staging` into `main`. Before any merge to `main`, check that `Fronted/vercel.json` still points to production (`git diff main staging -- Fronted/vercel.json` must show only this line).

What has to change: one line in `Fronted/vercel.json`, and only on the `staging` branch. Nothing on `main`.

Alternative, for later: read the API base URL from a build variable (for example `VITE_API_BASE_URL`) and drop the rewrite. That is a code change with CORS and cookie consequences (the backend would be a different site), so it is not part of this setup.

Also set `FRONTEND_URL` (or `FRONTEND_URLS`) on the staging API to the staging frontend URL.

## 5. Cron call to `/internal/process-next-document`

Documents are processed by the worker daemon. The cron route is a second way in: each call claims and processes one queued document, the same job the worker would take. No cron is configured in the repo (`backend/vercel.json` has only the daemon), so it is optional for staging. Find out whether production uses it (open question) and mirror that.

If staging uses it:

1. On the staging API project, set `CRON_SECRET` to a new secret of at least 32 characters, and `ENABLE_SERVERLESS_DOCUMENT_PROCESSING=true`.
2. Add a Vercel Cron job on the **staging API project** for the path `/internal/process-next-document` (GET). Vercel sends `Authorization: Bearer <CRON_SECRET>` on its own. Where the cron job is defined (a `crons` entry in the staging branch's `backend/vercel.json`, or elsewhere) depends on how production does it.
3. Test it by hand:
   ```
   curl -i -H "Authorization: Bearer <staging CRON_SECRET>" \
     https://<staging-backend>/internal/process-next-document
   ```
   Expected answers:

   | Answer | Meaning |
   | --- | --- |
   | `200 {"status": "idle"}` | Works; nothing in the queue |
   | `200 {"status": "processed", …}` or `{"status": "failed", …}` | Works; one job was run |
   | `401` | Secret missing, shorter than 32 characters, or wrong |
   | `503 Serverless processing disabled` | `ENABLE_SERVERLESS_DOCUMENT_PROCESSING` is not `true` |

Never use the production cron secret on staging. Never point a staging cron at the production URL.

## 6. Smoke test after setup

1. **Backend up:** `GET https://<staging-backend>/health` returns `{"status": "ok"}`.
2. **Login:** open the staging frontend and log in with a staging-only user from section 3, step 7. That user does not exist in production, so a successful login proves the frontend talks to the staging backend.
3. **Upload:** create a test case and upload one small text PDF.
4. **Processing finishes:** within a minute or two the document status reaches `Ready` (or `Partial` with a stated reason). The worker log shows `document_phase` lines for the document, one per phase, without file names.
5. **Case page:** open the case. The overview and the Dokumente tab load and show the document.
6. **No request reached production:**
   - Browser developer tools, Network tab, during steps 2 to 5: every request goes to the staging frontend domain (`/api/...`), except the file upload `PUT`, which goes to the **staging** Supabase host. No request names the production backend or the production Supabase project.
   - Production backend logs in Vercel: no request from the test window (for example no `POST /auth/login` or `/documents/upload-init` at the time of the test).
   - Production Supabase: no new object in the production `case-documents` bucket; the staging bucket has the test file.
   - OpenAI: the staging project's usage shows the calls; the production project shows none from the test window.

If any check points at production, stop and fix the configuration before uploading real sample files.

## 7. Next: the staging checklist

Once the smoke test passes, work through [To verify on staging](plan.md#to-verify-on-staging) in `docs/plan.md`, using the anonymised real sample files. That checklist is kept in `plan.md` only and is not copied here.

## Open questions for the hosting owner

1. **CPU architecture** of the API and the worker host: x86_64 or ARM? The Linux wheels of psycopg-binary, tiktoken, pydantic-core, lxml, sqlalchemy and argon2-cffi-bindings were only confirmed for x86_64.
2. **Accounts:** who owns the Vercel team and the Supabase organisation for staging (and pays for them)? Who gets access?
3. **Region:** which region for the staging Supabase project and the worker? The daemon runs in `fra1` today. Is there a data residency requirement (EU)?
4. **Worker:** does the daemon stay in the backend API project, as in `backend/vercel.json` today, or does it get its own project?
5. **Cron:** does production use the cron route at all? If so, where is the cron job configured, since it is not in the repo?
6. **SQL order:** in which order were the files in `backend/sql` applied to production, and was `scripts/migrate.py` used? Is anything applied there that is not in the repo? Known so far: the production Supabase project has the saved queries "recommended_action.sql" and "Security", which are not in `backend/sql`; their content is unknown and must be documented before the staging database is built (`plan.md`, "Deployment on 3 December").
7. **`ENVIRONMENT` on staging:** is `production` acceptable? It is the only value that makes the session cookie `Secure`.
8. **Domains:** which URLs will the staging frontend and backend have? They are needed for the `staging` branch and for `FRONTEND_URL`.
9. **Sample files:** who provides the anonymised real files (mixed and scanned PDFs, a 300-page scan, `.eml`, `.msg`, DOCX, XLSX), and are they allowed to be stored in the staging Supabase project?
