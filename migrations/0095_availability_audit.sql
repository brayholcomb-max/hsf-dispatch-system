-- availability-truth-1 (2026-10-08) — WHO SAID WHAT, WHEN, AND WHO CHANGED IT.
--
-- `driver_availability` stays the ONE record of a driver's answer for a day. The canonical states
-- (NOT_ASKED / ASKED / CAN_DRIVE / CANNOT_DRIVE / MAYBE) are derived from it by one function
-- (functions/_lib/availability-state.mjs); no new state is stored. What was missing was the audit
-- trail around an answer, which until now lived in `note` (the words, when Bray typed them) and
-- `source` (GROUP_CHAT / DIRECT / DRIVER_APP, with no stable meaning):
--
--   asked_at         when the owner tapped I SENT IT on the ask this answer replies to (never when a
--                    text was merely copied or opened; HSF cannot see a text arrive)
--   response_text    the answer in the words it came in, kept as given
--   response_source  OWNER | DRIVER_APP | IMPORTED_MESSAGE
--   override         1 when the owner changed an answer the driver gave himself
--   override_reason  the owner's words for why, optional
--   override_prior   JSON of what the driver had said ({state, window, text, at}), so the change can be read back
--
-- Additive and nullable. Nothing is backfilled: a row written before this migration keeps its values
-- and simply has no audit fields.
ALTER TABLE driver_availability ADD COLUMN asked_at TEXT;
ALTER TABLE driver_availability ADD COLUMN response_text TEXT;
ALTER TABLE driver_availability ADD COLUMN response_source TEXT;
ALTER TABLE driver_availability ADD COLUMN override INTEGER NOT NULL DEFAULT 0;
ALTER TABLE driver_availability ADD COLUMN override_reason TEXT;
ALTER TABLE driver_availability ADD COLUMN override_prior TEXT;
