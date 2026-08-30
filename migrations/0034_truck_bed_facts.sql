/* Pass 5.0H.24A — the bed size, supplied by the drivers themselves.

   Bowman and Sawyer each told the owner their truck has a 5-ft bed. That is a
   real fact about a real truck and it belongs in the record, so nobody has to
   ask again or type it in later.

   IT IS NOT A CAPACITY, AND THIS MIGRATION MUST NOT TURN IT INTO ONE.

   A five-foot bed is a shape. How much firewood can go in it safely depends on
   how it is stacked, how far it is going, what the suspension is like with four
   hundred pounds of green oak over the axle, and who is driving. The number
   that decides whether a Saturday can be sent is what somebody has actually
   seen fit in that truck — and for these two, nobody has. 0021's triggers
   enforce the same rule from the other side: a truck marked UNKNOWN cannot
   carry a capacity number.

   So this writes the bed and nothing else. Both trucks stay UNKNOWN, both keep
   showing "Planning capacity: Not set", and both still cannot be approved onto
   a day until a person who has seen the truck says what fits.

   SAFE TO RUN AGAIN. It only fills a bed that is blank, so a driver who later
   records a longer bed, or an Operator who corrects it, is never overwritten by
   a re-run. It touches no capacity column, no evidence, no driver, no device,
   and no order. */

UPDATE trucks
   SET bed_description = COALESCE(bed_description, '5-ft bed'),
       /* 5 ft exactly. A unit conversion of what the driver said, not an
          inference about the truck — the Tacoma short bed is nominally a
          fraction over, and claiming that precision would be inventing detail
          nobody supplied. */
       bed_length_in = COALESCE(bed_length_in, 60),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE active = 1
   AND driver_id IN (SELECT id FROM drivers WHERE display_name LIKE 'Bowman%')
   AND (bed_description IS NULL OR bed_length_in IS NULL);

UPDATE trucks
   SET bed_description = COALESCE(bed_description, '5-ft bed'),
       bed_length_in = COALESCE(bed_length_in, 60),
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
 WHERE active = 1
   AND driver_id IN (SELECT id FROM drivers WHERE display_name LIKE 'Sawyer%')
   AND (bed_description IS NULL OR bed_length_in IS NULL);
