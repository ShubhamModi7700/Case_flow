-- security.sql
--
-- Origin: saved query "Security" in the Supabase SQL editor of the production
-- project. Added to the repository on 03.12.2026 so that a staging database
-- matches production (docs/staging_setup.md, open question 6).
--
-- Status in production: applied (the backend runs with it).
--
-- What it changes: turns on row level security (RLS) for five tables, without
-- any policy. With RLS on and no policy, Supabase's public REST API (anon and
-- authenticated roles) can no longer read or write these tables. The backend is
-- not affected: it connects through DATABASE_URL as the table owner, and the
-- owner bypasses RLS unless "force row level security" is set.
--
-- Gap: the other 16 tables of the application are not covered. See
-- security_all_tables.sql.
--
-- Safe to run again.

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
