-- Generated drafts (Entwurf erstellen). The DOCX is a row in documents with
-- document_role 'draft'. Apply after sql/document_role.sql, before deploying
-- the backend that uses this table.
CREATE TABLE IF NOT EXISTS public.draft_generations (
    id SERIAL PRIMARY KEY,
    case_id INTEGER NOT NULL REFERENCES public.cases(id) ON DELETE CASCADE,
    document_id INTEGER REFERENCES public.documents(id) ON DELETE SET NULL,
    document_filename VARCHAR(255) NOT NULL,
    ai_query_id INTEGER REFERENCES public.ai_queries(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES public.users(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    prompt_version VARCHAR(80) NOT NULL,
    settings_json JSONB NOT NULL,
    case_documents_fingerprint VARCHAR(64) NOT NULL,
    result_json JSONB NOT NULL,
    sources_json JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE INDEX IF NOT EXISTS ix_draft_generations_case_id_created_at
    ON public.draft_generations(case_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ix_draft_generations_document_id
    ON public.draft_generations(document_id);
