-- ---------------------------------------------------------------------------
-- 0071 — REVIEW TRUTH (P5C, 2026-09-20)
--
-- DESTRUCTIVE: THIS MIGRATION REWRITES review_date. The 168 bulk dates move to
-- confirmed_date and review_date is cleared, because it never held a review
-- date. (Header added in P2R; applied to production 2026-09-20 unchanged.)
--
-- THE AUDIT THAT MADE THIS NECESSARY. HSF holds 168 reviews. None carries a
-- star rating, none carries review text, and every one carries the SAME date:
-- 2026-08-12. That date is not when anybody reviewed anything — it is the
-- single value sitting in the source sheet's "Review Confirmed Date" column,
-- which the owner filled in on the day he built the sheet. HSF stored it
-- faithfully in `review_date`, and every screen and rule downstream has since
-- read it as though it meant "the day this review was written".
--
-- It does not, and a date that is wrong for all 168 rows is worse than a date
-- that is absent: absence is visible, and a wrong value silently participates
-- in matching. Date proximity is normally the strongest corroboration after a
-- phone number, so this one flattened field is a large part of why nothing
-- matches.
--
-- WHAT THIS MIGRATION DOES.
--
--   1. `confirmed_date` — when somebody CONFIRMED the review exists. This is
--      what the sheet actually holds, and it is now stored under its own name.
--   2. `review_date` keeps its meaning but is narrowed to what it always
--      claimed to be: the real date of the review. Existing values move to
--      `confirmed_date` and `review_date` is cleared, because the importer
--      provably never wrote anything else into it (see functions/api/reviews/
--      bridge.js — the INSERT binds `mapped.confirmed_date` to review_date).
--   3. `review_date_basis` says WHICH of those HSF has, so no future reader
--      has to guess: REAL, CONFIRMED_ONLY, or NONE.
--
--   4. `review_matches.decided_at` / `decided_candidates` record when the
--      automatic decision last ran and how many completed deliveries it could
--      see. All 168 matches were decided on 2026-08-29 against ZERO completed
--      deliveries and have never been reconsidered since, because the importer
--      only re-decides a row whose SHEET FINGERPRINT changed — and the sheet is
--      not the side that moves. `decided_candidates` lets a re-evaluation pass
--      know, per row and without any global state, whether HSF's own delivery
--      truth has changed since that row was last judged.
--
-- NOTHING IS DELETED AND NOTHING IS INVENTED. No rating is fabricated, no date
-- is guessed, and no match or bonus is created here.
-- ---------------------------------------------------------------------------

ALTER TABLE review_events ADD COLUMN confirmed_date TEXT;
ALTER TABLE review_events ADD COLUMN review_date_basis TEXT;

-- The date HSF holds is a confirmation date, so it is recorded as one.
UPDATE review_events SET confirmed_date = review_date WHERE confirmed_date IS NULL;

-- And it stops masquerading as the day somebody wrote the review.
UPDATE review_events SET review_date = NULL;

UPDATE review_events
   SET review_date_basis = CASE WHEN confirmed_date IS NOT NULL AND TRIM(confirmed_date) <> ''
                                THEN 'CONFIRMED_ONLY' ELSE 'NONE' END
 WHERE review_date_basis IS NULL;

ALTER TABLE review_matches ADD COLUMN decided_at TEXT;
ALTER TABLE review_matches ADD COLUMN decided_candidates INTEGER;

-- Every existing match was decided against nothing. Saying so explicitly is
-- what lets the re-evaluation pass know they are all owed another look.
UPDATE review_matches SET decided_candidates = 0 WHERE decided_candidates IS NULL;

CREATE INDEX IF NOT EXISTS idx_review_match_decided
  ON review_matches (status, decided_candidates);
