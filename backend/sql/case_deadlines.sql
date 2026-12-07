-- Several deadlines per case (step 25, part 1). One row per deadline.
-- Apply BEFORE deploying the backend that reads public.case_deadlines.
-- Safe to run again: the table, checks and indexes are created only once,
-- and the backfill skips a case that already has a deadline on that date.
--
-- status: suggested (from a document, "unbestätigt"), confirmed, rejected,
-- done. cases.primary_deadline stays and is kept equal to the earliest
-- confirmed deadline of an open case (services/case_deadlines.py).
begin;

CREATE TABLE IF NOT EXISTS public.case_deadlines (
    id SERIAL PRIMARY KEY,
    case_id INTEGER NOT NULL REFERENCES public.cases(id) ON DELETE CASCADE,
    due_date DATE NOT NULL,
    deadline_type VARCHAR(40) NOT NULL DEFAULT 'Sonstige',
    description VARCHAR(500),
    source_document_id INTEGER REFERENCES public.documents(id) ON DELETE SET NULL,
    source_page INTEGER,
    source_passage TEXT,
    source_suggestion_id INTEGER REFERENCES public.ai_document_suggestions(id) ON DELETE SET NULL,
    preparation_lead_days INTEGER NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'suggested',
    created_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    confirmed_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    confirmed_at TIMESTAMPTZ,
    closed_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    closed_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.case_deadlines DROP CONSTRAINT IF EXISTS case_deadlines_status_check;
ALTER TABLE public.case_deadlines ADD CONSTRAINT case_deadlines_status_check
    CHECK (status IN ('suggested', 'confirmed', 'rejected', 'done'));

ALTER TABLE public.case_deadlines DROP CONSTRAINT IF EXISTS case_deadlines_type_check;
ALTER TABLE public.case_deadlines ADD CONSTRAINT case_deadlines_type_check
    CHECK (deadline_type IN ('Antwortfrist', 'Zahlungsfrist', 'Gerichtsfrist',
        'Gerichtstermin', 'Vertragsfrist', 'Verjährung', 'Sonstige'));

ALTER TABLE public.case_deadlines DROP CONSTRAINT IF EXISTS case_deadlines_lead_check;
ALTER TABLE public.case_deadlines ADD CONSTRAINT case_deadlines_lead_check
    CHECK (preparation_lead_days BETWEEN 0 AND 60);

CREATE INDEX IF NOT EXISTS ix_case_deadlines_case_id_status
    ON public.case_deadlines(case_id, status);
CREATE INDEX IF NOT EXISTS ix_case_deadlines_source_document_id
    ON public.case_deadlines(source_document_id);

-- Like every table of the application (sql/security_all_tables.sql).
ALTER TABLE public.case_deadlines ENABLE ROW LEVEL SECURITY;

-- Migration: every existing Hauptfrist becomes a confirmed deadline of type
-- "Sonstige" with the default lead of that type (3 working days). Skips a
-- case that already has a deadline on that date.
INSERT INTO public.case_deadlines
    (case_id, due_date, deadline_type, description, preparation_lead_days,
     status, created_at, confirmed_at, updated_at)
SELECT c.id, c.primary_deadline, 'Sonstige', 'Bisherige Hauptfrist', 3,
       'confirmed', NOW(), NOW(), NOW()
FROM public.cases c
WHERE c.primary_deadline IS NOT NULL
  AND NOT EXISTS (
      SELECT 1 FROM public.case_deadlines d
      WHERE d.case_id = c.id AND d.due_date = c.primary_deadline
  );

commit;

-- Check after: every case with a Hauptfrist has a confirmed deadline on it.
-- select count(*) from public.cases c
-- where c.primary_deadline is not null and not exists (
--   select 1 from public.case_deadlines d
--   where d.case_id = c.id and d.due_date = c.primary_deadline
--     and d.status = 'confirmed');
-- Expected: 0.
