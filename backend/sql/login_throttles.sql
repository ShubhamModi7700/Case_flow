-- Login attempt limiting (step 31). One row per email or IP key.
-- Apply BEFORE deploying the backend that reads public.login_throttles:
-- without the table every login fails.
-- Safe to run again.
--
-- key_hash is HMAC-SHA256(SESSION_SECRET_KEY, "login-throttle:<scope>:<value>")
-- as hex, never the email address or the IP itself. Limits and logic:
-- app/services/login_throttle.py (5 failures per email and, for the first
-- deploy, 200 per IP within 15 minutes, then 15 minutes blocked; the IP limit
-- goes down to 20 after the two-networks check). Rows older than one hour are
-- deleted by the backend.
begin;

CREATE TABLE IF NOT EXISTS public.login_throttles (
    key_hash VARCHAR(64) PRIMARY KEY,
    scope VARCHAR(10) NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    window_started_at TIMESTAMPTZ,
    blocked_until TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.login_throttles DROP CONSTRAINT IF EXISTS login_throttles_scope_check;
ALTER TABLE public.login_throttles ADD CONSTRAINT login_throttles_scope_check
    CHECK (scope IN ('email', 'ip'));

CREATE INDEX IF NOT EXISTS ix_login_throttles_updated_at
    ON public.login_throttles(updated_at);

-- Like every table of the application (sql/security_all_tables.sql).
ALTER TABLE public.login_throttles ENABLE ROW LEVEL SECURITY;

commit;

-- Check after: the table exists, is empty and has RLS on.
-- select count(*) from public.login_throttles;   -- 0, no error
-- select relrowsecurity from pg_class where relname = 'login_throttles';   -- true
