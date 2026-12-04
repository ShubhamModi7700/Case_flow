-- recommended_action.sql
--
-- Origin: saved query "recommended_action.sql" in the Supabase SQL editor of the
-- production project. Added to the repository on 03.12.2026 so that a staging
-- database matches production (docs/staging_setup.md, open question 6).
--
-- Status in production: applied (the columns exist; the schema check after the
-- deployment on 03.12.2026 found every column of the models).
--
-- What it changes: adds five columns of the recommended action to
-- case_ai_summaries (management summary): document facts with sources, the
-- interpretation, the responsible role, the justification of the action and
-- uncertainty notes. Matches app/models.py (CaseAISummary) and
-- migrate_management_action_fields() in app/migrations.py.
--
-- Safe to run again: every column uses "add column if not exists".

begin;

alter table public.case_ai_summaries
    add column if not exists document_facts jsonb not null default '[]'::jsonb,
    add column if not exists interpretation text,
    add column if not exists responsible_role varchar(200),
    add column if not exists action_justification text,
    add column if not exists uncertainty_notes jsonb not null default '[]'::jsonb;

commit;
