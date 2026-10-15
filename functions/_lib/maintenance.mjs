/* WHAT HSF ASKS OF A PERSON, AND WHEN (5.0H.52, Parts 26–27).
 *
 * The north star is minimising the owner's routine work, so a maintenance
 * schedule is a liability, not a feature: every item on it is a claim on a
 * Saturday. This file therefore holds the WHOLE list, and the list is short by
 * design. If something can be checked by the software it does not belong here;
 * if it appears here it is because it genuinely needs a human decision or a
 * human's account.
 *
 * There is exactly one item with a date on it. Everything else is "look at this
 * if you happen to be in the app anyway".
 *
 * Nothing in this file is a secret and nothing here calls a provider. */

/* THE ONE DATE. Google Cloud's free trial for the HSF Routing project. When it
   lapses without billing being activated, the map and the road routing stop —
   HSF keeps planning and delivering, and says plainly that it is planning on
   capacity rather than roads (see HSF_DEGRADATION_MATRIX.md, rows 3–5).
   This is an owner decision about money, so HSF warns and never acts. */
export const GOOGLE_TRIAL_ENDS = '2026-11-29';

/* How far out the warning starts. A month is enough to act on and short enough
   that it is not background noise for the rest of the year. */
export const TRIAL_WARN_DAYS = 30;

/**
 * The trial's standing, as of `now`.
 * Returns { ends, days_left, state: OK | WARN | EXPIRED, says }.
 */
export function trialStatus(now = new Date()) {
  const ends = Date.parse(GOOGLE_TRIAL_ENDS + 'T00:00:00Z');
  const days = Math.ceil((ends - now.getTime()) / 86400000);
  const state = days < 0 ? 'EXPIRED' : (days <= TRIAL_WARN_DAYS ? 'WARN' : 'OK');
  return {
    ends: GOOGLE_TRIAL_ENDS,
    days_left: days,
    state,
    says: state === 'EXPIRED'
      ? 'Google’s free trial has ended. If the map and road routing have stopped, ' +
        'somebody has to activate billing on the Google Cloud account.'
      : state === 'WARN'
        ? 'Google’s free trial ends in ' + days + ' day' + (days === 1 ? '' : 's') +
          '. Activate billing before then or the map and road routing stop. ' +
          'Deliveries carry on either way.'
        : null
  };
}

/* THE WHOLE MAINTENANCE SCHEDULE.
 *
 * `automatic: true` means HSF does it and the owner never sees it — listed only
 * so that "what looks after this?" has an answer. Everything else is a person's
 * job, and each says why it cannot be automated. */
export const MAINTENANCE = [
  {
    id: 'trial',
    when: 'Once, before 2026-11-29',
    what: 'Activate billing on Google Cloud',
    why: 'Accepting a paid agreement is the owner’s decision, never the app’s.',
    automatic: false
  },
  {
    id: 'export',
    when: 'End of each season',
    what: 'Take an export and keep it somewhere else',
    why: 'Cloudflare already backs the database up for 30 days. This is the copy ' +
         'that outlives the season and does not depend on any account.',
    automatic: false
  },
  {
    id: 'prices',
    when: 'When a price changes',
    what: 'Update Package & pricing once',
    why: 'Every dependent number follows from that one save. Approved routes keep ' +
         'the revision they were sent under.',
    automatic: false
  },
  {
    id: 'roster',
    when: 'When a driver joins or leaves',
    what: 'Add or retire them in Drivers',
    why: 'Nobody plans a route for a driver HSF does not know about.',
    automatic: false
  },
  {
    id: 'backup',
    when: 'Continuous',
    what: 'Database backup (Cloudflare Time Travel, 30 days)',
    why: 'Nothing to do.',
    automatic: true
  },
  {
    id: 'intake',
    when: 'Every minute',
    what: 'Pull new orders from the Sheets',
    why: 'If it stops, TODAY says so once. Orders are never lost — they stay in ' +
         'the Sheet.',
    automatic: true
  },
  {
    id: 'location-retention',
    when: 'Continuous',
    what: 'Driver positions age out',
    why: 'Collected only during a route. Once the owner sets location.raw_retention_days (90), each day older ' +
         'than that is summarized first, then its raw positions are deleted. Day summaries are kept. See ' +
         'HSF_LOCATION_PRIVACY.md.',
    automatic: true
  }
];
