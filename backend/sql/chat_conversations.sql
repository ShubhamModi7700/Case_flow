-- KI-Chat conversations ("Gespräche"). Apply before deploying the backend
-- that uses them, and once more right after the deploy (see the backfill
-- below). Safe to run twice.
CREATE TABLE IF NOT EXISTS public.assistant_chat_conversations (
    id SERIAL PRIMARY KEY,
    case_id INTEGER NOT NULL REFERENCES public.cases(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    title VARCHAR(200) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_assistant_chat_conversations_case_user_updated
    ON public.assistant_chat_conversations(case_id, user_id, updated_at DESC);

ALTER TABLE public.assistant_chat_messages
    ADD COLUMN IF NOT EXISTS conversation_id INTEGER
    REFERENCES public.assistant_chat_conversations(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS ix_assistant_chat_messages_conversation_id
    ON public.assistant_chat_messages(conversation_id);

-- Existing messages: one conversation "Bisheriger Verlauf" per (case, user),
-- with the times of its first and last message, so nothing is lost. Touches
-- only rows without a conversation, so a second run changes nothing, except
-- that it collects messages the old backend wrote in the meantime.
WITH orphan AS (
    SELECT case_id, user_id, MIN(created_at) AS first_at, MAX(created_at) AS last_at
    FROM public.assistant_chat_messages
    WHERE conversation_id IS NULL
    GROUP BY case_id, user_id
), created AS (
    INSERT INTO public.assistant_chat_conversations (case_id, user_id, title, created_at, updated_at)
    SELECT case_id, user_id, 'Bisheriger Verlauf', first_at, last_at FROM orphan
    RETURNING id, case_id, user_id
)
UPDATE public.assistant_chat_messages m
SET conversation_id = c.id
FROM created c
WHERE m.case_id = c.case_id AND m.user_id = c.user_id AND m.conversation_id IS NULL;
