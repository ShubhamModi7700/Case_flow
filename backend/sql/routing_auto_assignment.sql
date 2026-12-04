-- Allow the event type 'auto_assignment' in document_case_routing_events.
--
-- Why: the document worker records an automatic case assignment with
-- event_type = 'auto_assignment' (scripts/document_worker.py). The check
-- from routing_correction_fix.sql allows only 'suggestion', 'confirmation'
-- and 'correction', so that insert failed and was rolled back: the document
-- stayed unassigned (confirmed in production on 4 December).
--
-- Safe to run again: the constraint is dropped if it exists and re-added
-- under the same name.
--
-- Widens only: every value allowed before is still allowed; no existing row
-- can violate the new check. Run after case_routing_events.sql and
-- routing_correction_fix.sql.
ALTER TABLE public.document_case_routing_events
  DROP CONSTRAINT IF EXISTS document_case_routing_events_event_type_check;
ALTER TABLE public.document_case_routing_events
  ADD CONSTRAINT document_case_routing_events_event_type_check
  CHECK (event_type IN ('suggestion', 'confirmation', 'correction', 'auto_assignment'));
