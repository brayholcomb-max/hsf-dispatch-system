/* Pass 5.0H.29 — "about five" is not "five".

   `driver_availability.estimated_end` is honestly named and was then used
   dishonestly: the optimizer treated it as a hard ceiling and raised a
   DRIVER_END violation the moment a route finished a minute past it. So a
   Saturday where Harlan had written "expect Bowman to be done around 5" failed
   planning at 5:01, and the repair was to lie about the time.

   The two facts are genuinely different and now have somewhere to live:

     "we think he'll be done about five"   -> an ESTIMATE. Missing it is worth
                                              avoiding, and is not a failure.
     "I have to leave at five"             -> a COMMITMENT. Missing it means
                                              the plan is wrong.

   Defaults to 0 (estimate), because that is what every existing row actually
   was — Harlan has never been asked the harder question, and a migration must
   not invent an answer on his behalf. */

ALTER TABLE driver_availability ADD COLUMN end_is_hard INTEGER NOT NULL DEFAULT 0;
