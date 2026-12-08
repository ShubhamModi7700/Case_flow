-- security_all_tables.sql
--
-- Status in production: already in effect. Check 1 below, run on 03.12.2026,
-- showed RLS on for all 21 tables of the application, owner postgres, not
-- forced. How the 16 tables beyond security.sql got RLS is not recorded
-- (Supabase setting or a manual change). This file records that state so that
-- a staging database built from backend/sql matches production.
--
-- Why it matters: without RLS, a table in the public schema is readable and
-- writable through Supabase's public REST API for anyone who has the project's
-- anon key, which is not a secret by Supabase's design. Among these tables are
-- document_chunks (the full text of every document), assistant_chat_messages,
-- case_ai_summaries, ai_queries and the drafts.
--
-- A new table must get RLS too: add it here and to its own SQL file.
-- Since step 25 the application has 22 tables: case_deadlines was added after
-- check 1 and is listed at the end (17 tables beyond security.sql). Since
-- step 31 it has 23: login_throttles follows it (18 beyond security.sql).
--
-- What it changes: RLS on, without policies, for the remaining 16 tables. The
-- backend is not affected as long as it connects as the table owner (check 1
-- below). The frontend does not use Supabase directly.
--
-- Safe to run again.

-- Check 1, before: who owns the tables, and which have RLS on?
-- The backend's database user (from DATABASE_URL) must be the owner, or have
-- BYPASSRLS, otherwise the backend loses access to the tables.
--
-- select c.relname as table_name,
--        pg_get_userbyid(c.relowner) as owner,
--        c.relrowsecurity as rls_on,
--        c.relforcerowsecurity as rls_forced
-- from pg_class c
-- join pg_namespace n on n.oid = c.relnamespace
-- where n.nspname = 'public' and c.relkind = 'r'
-- order by c.relname;
--
-- select current_user, rolbypassrls from pg_roles where rolname = current_user;
-- (run the second query through the backend's connection user)

begin;

ALTER TABLE public.case_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_upload_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_upload_batch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_case_routing_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_processing_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_queries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_query_sources ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_embeddings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_document_suggestions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_intelligence_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.case_ai_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_chat_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assistant_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_generations ENABLE ROW LEVEL SECURITY;
-- Added with sql/case_deadlines.sql (step 25, December 2026); that file turns
-- RLS on as well, so a database built from it is already covered.
ALTER TABLE public.case_deadlines ENABLE ROW LEVEL SECURITY;
-- Added with sql/login_throttles.sql (step 31, December 2026); that file turns
-- RLS on as well.
ALTER TABLE public.login_throttles ENABLE ROW LEVEL SECURITY;

commit;

-- Check 2, after: rerun check 1. Every table of the application shows
-- rls_on = true and rls_forced = false. Then open a case in CaseFlow, ask a
-- KI-Chat question and upload a small PDF: all three must still work.
