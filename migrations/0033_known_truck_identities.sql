/* Pass 5.0H.22, Part 8 — the trucks HSF already knows about.

   IDENTITY AND CAPACITY ARE DIFFERENT FACTS, AND THE APP KEPT MUDDLING THEM.

   HSF knows exactly which truck two of its drivers bring. It does NOT know how
   much firewood either one can safely carry, and no amount of knowing the model
   name tells you: a Tacoma's rated payload is about a person and their luggage,
   and a bed heaped with green oak is a different question involving how it is
   stacked, how far it is going, and whether the driver is seventeen.

   So this records what is genuinely known and refuses to guess the rest. The
   0021 trigger enforces the same rule from the other side: a truck marked
   UNKNOWN cannot carry a capacity number.

   Supplied by the owner:
     Bowman Jolliffe   2017 Toyota Tacoma TRD Off-Road, Double Cab
     Sawyer Jolliffe  2018 Toyota Tacoma SR5, Double Cab

   Matched on the driver's name because ids differ between environments. If a
   driver of that name does not exist, or already has a truck row, the statement
   simply does nothing — this migration is safe to run against any database,
   including one where somebody has already filled these in by hand.

   NOTHING HERE SETS A CAPACITY. After this runs, both trucks are still
   UNKNOWN and still cannot be approved onto a Saturday until someone who has
   actually seen the truck says what fits. That is the point. */

/* ---- 1. A truck row for each, if one is not already there ---------------- */
INSERT INTO trucks (id, driver_id, name, capacity_juniors, capacity_source,
                    capacity_evidence, evidence_note, active, created_at, updated_at,
                    year, make, model, trim, cab_style)
SELECT
  'trk_known_bowman', d.id, 'Bowman''s Tacoma', 0, 'ESTIMATE',
  'UNKNOWN',
  'Truck identified by the owner. How much it can safely carry has not been '
    || 'established — the model name is not evidence.',
  1,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  '2017', 'Toyota', 'Tacoma', 'TRD Off-Road', 'Double Cab'
FROM drivers d
WHERE d.display_name LIKE 'Bowman%'
  AND NOT EXISTS (SELECT 1 FROM trucks t WHERE t.driver_id = d.id AND t.active = 1)
LIMIT 1;

INSERT INTO trucks (id, driver_id, name, capacity_juniors, capacity_source,
                    capacity_evidence, evidence_note, active, created_at, updated_at,
                    year, make, model, trim, cab_style)
SELECT
  'trk_known_sawyer', d.id, 'Sawyer''s Tacoma', 0, 'ESTIMATE',
  'UNKNOWN',
  'Truck identified by the owner. How much it can safely carry has not been '
    || 'established — the model name is not evidence.',
  1,
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
  '2018', 'Toyota', 'Tacoma', 'SR5', 'Double Cab'
FROM drivers d
WHERE d.display_name LIKE 'Sawyer%'
  AND NOT EXISTS (SELECT 1 FROM trucks t WHERE t.driver_id = d.id AND t.active = 1)
LIMIT 1;

/* ---- 2. Fill the identity on a row that already exists ------------------- */
/* Only where it is blank. Somebody who has already typed their truck in is not
   overwritten by a migration. */
UPDATE trucks
   SET year = COALESCE(year, '2017'),
       make = COALESCE(make, 'Toyota'),
       model = COALESCE(model, 'Tacoma'),
       trim = COALESCE(trim, 'TRD Off-Road'),
       cab_style = COALESCE(cab_style, 'Double Cab'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE active = 1
   AND driver_id IN (SELECT id FROM drivers WHERE display_name LIKE 'Bowman%')
   AND (year IS NULL OR make IS NULL OR model IS NULL);

UPDATE trucks
   SET year = COALESCE(year, '2018'),
       make = COALESCE(make, 'Toyota'),
       model = COALESCE(model, 'Tacoma'),
       trim = COALESCE(trim, 'SR5'),
       cab_style = COALESCE(cab_style, 'Double Cab'),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE active = 1
   AND driver_id IN (SELECT id FROM drivers WHERE display_name LIKE 'Sawyer%')
   AND (year IS NULL OR make IS NULL OR model IS NULL);
