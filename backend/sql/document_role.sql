-- Document role (Schriftsatz prüfen): "evidence" (default) or "draft".
-- A draft is never case evidence for any AI function. Apply BEFORE deploying
-- the backend that reads documents.document_role.
ALTER TABLE public.documents
    ADD COLUMN IF NOT EXISTS document_role VARCHAR(20) NOT NULL DEFAULT 'evidence';

ALTER TABLE public.documents
    DROP CONSTRAINT IF EXISTS documents_document_role_check;

ALTER TABLE public.documents
    ADD CONSTRAINT documents_document_role_check
    CHECK (document_role IN ('evidence', 'draft'));
