-- 0047 — a reload can happen somewhere other than the barn (5.0H.49).
--
-- Harlan sometimes drives the wood out to a driver instead of making the driver
-- drive back for it. That is a real change to the day — the leg in, the loading,
-- the leg out and every arrival after it all move — and until now the software
-- had exactly one place to reload.
--
-- NO NEW LOCATION TABLE. `load_points` (0039) already models a place wood is
-- picked up from: label, address, coordinates, geocode status, whether it is the
-- home base, who said so and when. A one-off reload point is a row in it. The
-- optimizer has always accepted a list of load points and costed travel to each;
-- what was missing was somewhere to record WHICH LOAD uses WHICH POINT.
--
-- That is this table, and it is deliberately narrow: one row is one driver's one
-- load on one day. Changing load 2 says nothing about load 3, about another
-- driver, or about next Saturday. There is no global override and no recurring
-- rule, because "bring the wood to Cole at the Whitfield place this once" is the
-- actual thing being expressed.

ALTER TABLE load_points ADD COLUMN kind TEXT NOT NULL DEFAULT 'BARN';  -- BARN | STAGING
-- One-off points are created for a single day's reload and are not offered as
-- choices afterwards. A point the owner explicitly saved is.
ALTER TABLE load_points ADD COLUMN one_off INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS reload_point_choices (
  id              TEXT PRIMARY KEY,
  delivery_date   TEXT NOT NULL,
  driver_id       TEXT NOT NULL,
  /* 1-based, and always >= 2: load 1 is where the day starts, not a reload. */
  load_index      INTEGER NOT NULL,
  load_point_id   TEXT NOT NULL,
  /* EXACTLY WHAT THE OWNER TYPED, kept beside what the geocoder made of it.
     When a route later goes somewhere unexpected, the question is always which
     of the two was wrong, and that is unanswerable if only the tidy one was
     stored. */
  raw_input       TEXT,
  /* Optional, and only ever set because a person said it. HSF does not know
     when wood will be somewhere and will not invent a time. */
  ready_by_minutes INTEGER,
  chosen_by       TEXT,
  created_at      TEXT NOT NULL,
  /* Cleared rather than deleted: "we were going to meet him on Main Street and
     then went back to the barn" is part of the day's history. */
  cleared_at      TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_reload_choice_one
  ON reload_point_choices (delivery_date, driver_id, load_index)
  WHERE cleared_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_reload_choice_date
  ON reload_point_choices (delivery_date) WHERE cleared_at IS NULL;
