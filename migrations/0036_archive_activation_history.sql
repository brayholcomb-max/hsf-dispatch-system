/* Pass 5.0H.26 — put the accidentally imported history where it belongs.

   On 2026-08-29, switching Google intake on read both order sheets from row 2
   and filed everything in them as NEW. Most of it was last winter's season.

   WHAT THIS DOES NOT DO: delete anything, say anything was delivered, say
   anything was cancelled, or touch a penny. Every row keeps its status, its
   customer, and its link back to the sheet row it came from. The only claim
   made is the true one — this is history, not today's work — and it can be
   undone by clearing three columns.

   THE SELECTOR IS LINEAGE-BASED, NOT TIME-BASED. "Everything created after the
   activation" was the obvious rule and it was wrong: rows 87-91 of the live
   website sheet are real customers asking for delivery on the 29th, the 31st
   and September 18th. A timestamp rule would have buried them. So an order is
   archived only if it came from a sheet row AND nothing about it says it is
   still wanted.

   FOUR EXCLUSIONS, each one a thing that would be a real mistake to hide:
     1. anything a customer asked for on or after 2026-08-29 — upcoming work
     2. undated rows from the LIVE website sheet — genuinely ambiguous, and a
        person should look at them rather than a migration guessing
     3. anything that has been put on a route
     4. anything with money recorded against it
   3 and 4 are belt and braces: migration 0035's trigger refuses them anyway.
   They are repeated here so the intent is readable without knowing that.

   SAFE TO RUN AGAIN. `archived_at IS NULL` means a second run matches nothing.
   Safe on a fresh database too, where it matches nothing at all. */

UPDATE orders
   SET archived_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
       archive_reason = 'SOURCE_HISTORY: already in the sheet when Google intake '
                     || 'was switched on (5.0H.26). Not delivered, not cancelled, '
                     || 'not paid — preserved as history.',
       archived_by = 'migration-0036',
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE archived_at IS NULL
   AND id IN (SELECT canonical_order_id FROM raw_order_sources
               WHERE sheet_name IS NOT NULL AND canonical_order_id IS NOT NULL)
   AND id NOT IN (SELECT canonical_order_id FROM raw_order_sources
                   WHERE canonical_order_id IS NOT NULL
                     AND json_extract(raw_payload_json, '$.requested_date') LIKE '____-__-__'
                     AND json_extract(raw_payload_json, '$.requested_date') >= '2026-08-29')
   AND id NOT IN (SELECT canonical_order_id FROM raw_order_sources
                   WHERE source_label = 'CURRENT WEBSITE' AND canonical_order_id IS NOT NULL
                     AND (json_extract(raw_payload_json, '$.requested_date') IS NULL
                       OR json_extract(raw_payload_json, '$.requested_date') NOT LIKE '____-__-__'))
   AND id NOT IN (SELECT order_id FROM route_stops WHERE order_id IS NOT NULL)
   AND id NOT IN (SELECT order_id FROM revenue_entries WHERE order_id IS NOT NULL);
