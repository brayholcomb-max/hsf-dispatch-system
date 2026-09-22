/* WHOSE PHONE IS NOT READY FOR THE NEXT SATURDAY (5.0H.62, Phase 3).

   THE OPERATING MODEL THIS REPLACES. "Prepare for offline use" was a button on
   the Driver's home screen, which means readiness was something a teenager had
   to remember to do, and something Harlan could only discover had not been done
   by hearing about it afterwards. On 5 September nobody could have said whether
   Conrad's phone was ready, because nothing ever asked and nothing was stored.

   So the phone now reports, and this is the read side. The rule for the
   Operator's screens is the same one that governs everything else here:

     IF EVERY SCHEDULED DRIVER'S PHONE IS READY, SAY NOTHING AT ALL.

   Only exceptions surface, each with one action. A green list of phones is a
   dashboard, and a dashboard is a thing somebody has to remember to look at. */

import { businessToday } from './business-date.mjs';

/* One sentence and one action per reason. Ordered by how badly it stops the
   day, because a phone with three problems should be described by its worst. */
export const REASONS = {
  NOT_PAIRED: {
    rank: 0, says: 'has no HSF app set up',
    action: 'Their phone is not paired. Have them open HSF and pick their name.' },
  REVOKED: {
    rank: 0, says: 'has been signed out of HSF',
    action: 'Their phone was revoked. Have them pair again from the driver list.' },
  ROUTE_NOT_DOWNLOADED: {
    rank: 1, says: 'has not downloaded the route',
    action: 'Ask them to open HSF while they have signal. Nothing downloads at the barn.' },
  ROUTE_VERSION_STALE: {
    rank: 1, says: 'has an older version of the route',
    action: 'Ask them to open HSF with signal so the change reaches the phone.' },
  STOP_COUNT_MISMATCH: {
    rank: 1, says: 'has a different number of stops than the plan',
    action: 'Ask them to open HSF with signal. If it persists, re-send the route.' },
  CACHE_INCOMPLETE: {
    rank: 2, says: 'cannot start the app without signal',
    action: 'Ask them to open HSF on wifi and leave it open for a minute.' },
  NO_SERVICE_WORKER: {
    rank: 2, says: 'has no offline app installed',
    action: 'Ask them to open HSF on wifi, then add it to the Home Screen.' },
  MIXED_GENERATION: {
    rank: 2, says: 'has a half-finished app update',
    action: 'Ask them to open HSF on wifi and reopen it once.' },
  QUEUE_CORRUPT: {
    rank: 3, says: 'has work saved on it that cannot be read',
    action: 'Ring them before Saturday. Some recorded work may not have sent.' },
  DEAD_EVENTS: {
    rank: 3, says: 'has work the server refused',
    action: 'Ring them. Something recorded on that phone will never send by itself.' },
  STORAGE_PROBE_FAILED: {
    rank: 3, says: 'cannot save anything on this phone',
    action: 'The phone is probably full. It cannot record deliveries until that is fixed.' },
  QUEUE_PROBE_FAILED: {
    rank: 3, says: 'cannot save anything on this phone',
    action: 'The phone is probably full. It cannot record deliveries until that is fixed.' },
  TRUCK_MISMATCH: {
    rank: 4, says: 'has a different truck than the plan',
    action: 'Check which truck they are actually taking and fix the plan or the phone.' },
  ROUTE_DATE_WRONG: {
    rank: 4, says: 'is holding a different day',
    action: 'Ask them to open HSF with signal.' },
  STORAGE_NOT_PERSISTED: {
    rank: 5, says: 'may lose saved work if the phone gets full',
    /* THE OLD ACTION SAID "Installing HSF to the Home Screen makes this stick."
       Nobody has ever watched that happen on a physical iPhone, and iOS makes
       no such promise. Telling Harlan to do a thing that may not work is worse
       than telling him there is nothing to do. */
    action: 'Nothing to do. The phone can still run the day.' },
  NO_ROUTE_ON_SERVER: {
    rank: 5, says: 'has no route assigned',
    action: 'Assign the day, or this driver is not working.' },
  UNSENT_WORK: {
    rank: 5, says: 'has work still to send',
    action: 'Usually clears itself. Worth a look if it stays.' }
};

/* REASONS THAT DO NOT STOP SATURDAY (5.0H.71).

   Must match DURABILITY_REASONS in driver-shared.mjs, which is what the phone
   uses to decide its own verdict. This copy exists because the server cannot
   trust the phone to be on the new build: every phone in the fleet reports
   NOT_READY for this reason today, and they update whenever they update. So
   the exception list makes its own judgement from the reasons, and a receipt
   whose complaints are ALL durability complaints raises nothing — no matter
   what verdict the phone put on it. */
export const DURABILITY_REASONS = ['STORAGE_NOT_PERSISTED'];

/* WHOSE JOB IS THIS PHONE? (5.0H.78)
 *
 * 5.0H.72 put every phone problem on Lyle, and gave a good reason: the action
 * these mostly ask for is "text Conrad and ask him to open HSF once", which is
 * a conversation with a teenage driver and therefore operations. Bray owns the
 * machinery that detects it; the conversation it produces is Lyle's.
 *
 * That reasoning is right about most of the list and wrong about the rest of
 * it, and the difference is not technical-vs-not. It is whether a text message
 * would fix it.
 *
 * "Ask them to open HSF with signal" is a text Lyle sends.
 * "The phone is probably full and cannot record deliveries" is not — no message
 * to a driver fixes it, and putting it on Lyle's screen gives him a card he can
 * only forward to Bray. Same for work the server refused, and a queue that
 * cannot be read: those are HSF failing, not a driver forgetting.
 *
 * So the routing is per reason rather than per card. A phone whose worst
 * complaint Lyle can text about is Lyle's; a phone whose worst complaint needs
 * somebody to look at the machinery is Bray's.
 */
export const BRAY_REASONS = Object.freeze([
  'QUEUE_CORRUPT',          // work saved on the phone that cannot be read
  'DEAD_EVENTS',            // work the server refused; it will never send itself
  'STORAGE_PROBE_FAILED',   // the phone cannot save anything
  'QUEUE_PROBE_FAILED',
  'MIXED_GENERATION'        // a half-finished app update; a deploy problem
]);

/* The worst reason decides, the same way `saysAboutPhone` picks the headline —
   so the card's owner and the card's sentence can never describe different
   problems. */
export function ownerForReasons(reasons) {
  const known = (reasons || []).filter((r) => REASONS[r]);
  known.sort((a, b) => REASONS[a].rank - REASONS[b].rank);
  const worst = known[0];
  return worst && BRAY_REASONS.indexOf(worst) !== -1 ? 'BRAY' : 'LYLE';
}

/* How stale a receipt may be before it stops meaning anything. A phone that
   last reported a week ago is not evidence about tomorrow. */
export const RECEIPT_GOOD_FOR_HOURS = 48;

/* HOW LONG A PHONE HAS TO NOTICE A ROUTE IT WAS JUST SENT (5.0H.71).
 *
 * A route is approved and the driver's phone has to be opened, fetch it, and
 * report. That is not instant and it should not be an alarm: sending a Saturday
 * at nine on Thursday evening must not put a card on Harlan's screen at 9:01.
 *
 * Four hours is long enough that a phone in a pocket during dinner is not an
 * exception, and short enough that a route sent on Friday evening still
 * produces a warning the same night — which is the whole point, because at the
 * barn on Saturday morning there is no signal and it is too late. */
export const GRACE_AFTER_APPROVAL_HOURS = 4;

export function saysAboutPhone(row) {
  let reasons = [];
  try { reasons = JSON.parse(row.reason_codes || '[]'); } catch { reasons = []; }
  const known = reasons.filter((r) => REASONS[r]);
  known.sort((a, b) => REASONS[a].rank - REASONS[b].rank);
  const worst = known[0];
  const name = row.driver_name || 'A driver';
  if (!worst) {
    return { headline: name + "'s phone is not ready", detail: null,
      action: 'Ask them to open HSF while they have signal.' };
  }
  const r = REASONS[worst];
  return {
    headline: name.toUpperCase() + "'S PHONE " + r.says.toUpperCase(),
    detail: known.length > 1
      ? 'Also: ' + known.slice(1).map((k) => REASONS[k].says).join('; ') + '.'
      : null,
    action: r.action,
    worst_reason: worst,
    all_reasons: known
  };
}

/* EVERY SCHEDULED DRIVER WHOSE PHONE IS NOT KNOWN TO BE READY.

   `date` is the day being asked about — normally tomorrow, when Harlan is
   looking the evening before. A driver is only judged if he has an approved
   route for it: a phone belonging to somebody who is not working is not a
   problem. */
export async function phonesNotReady(db, { date, now = Date.now() } = {}) {
  const day = String(date || businessToday(now));

  const { results: scheduled = [] } = await db.prepare(
    `SELECT r.driver_id, r.id AS route_id, r.version AS route_version,
            r.approved_at, r.updated_at,
            d.display_name AS driver_name,
            (SELECT COUNT(*) FROM route_stops s WHERE s.route_id = r.id) AS stop_count
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND r.practice_session_id IS NULL
        AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
        AND d.active = 1`
  ).bind(day).all();

  if (!scheduled.length) return [];

  const out = [];
  /* Every scheduled driver's latest receipt, asked for at once (OCP1). */
  const receipts = await Promise.all(scheduled.map((s) => db.prepare(
    `SELECT * FROM device_readiness
      WHERE driver_id = ? ORDER BY checked_at DESC LIMIT 1`
  ).bind(s.driver_id).first()));
  for (const [i, s] of scheduled.entries()) {
    const row = receipts[i];

    /* A PHONE THAT HAS NEVER REPORTED SAYS NOTHING. THIS IS DELIBERATE.

       The first version of this raised a card for every scheduled driver with
       no receipt, on the reasoning that "never told us anything" is exactly the
       5 September situation. It is also indistinguishable from a phone that is
       simply on a build older than the one that reports — which, on the day
       this ships, is EVERY phone in the fleet.

       So it would have put sixteen identical warnings on Harlan's screen at
       once, and the thing a person does with sixteen identical warnings is stop
       reading the list. That would destroy the feature permanently in order to
       be technically thorough on its first day.

       `phone-down.test.mjs` is the test that caught this, and it is the right
       test: after a normal Saturday is sent, TODAY must ask Harlan for NOTHING.
       Not "little". Nothing.

       So a driver is only judged once his phone has proved it can report — one
       receipt, ever.

       THAT REASONING EXPIRED (5.0H.71). It was right on the day it shipped and
       is now the thing hiding the most dangerous case: a driver who is actually
       scheduled and whose phone has said nothing at all.

       The flood it protected against cannot happen. This query is already
       scoped to drivers with an APPROVED PRODUCTION ROUTE for the day, and HSF
       sends one to three drivers on a Saturday — never sixteen. Silence from a
       phone that is carrying tomorrow's route is not noise; it is the single
       fact most likely to lose a Saturday, because at the barn there is no
       signal left to fix it with.

       NO EVIDENCE IS NOT EVIDENCE OF SAFETY. It gets its own verdict and its
       own words, because "we have not heard from this phone" and "this phone
       told us it is broken" are different problems with different fixes. */
    if (!row) {
      const approvedAt = Date.parse(s.approved_at || s.updated_at || '');
      const hoursSinceApproval = isFinite(approvedAt)
        ? (now - approvedAt) / 3600000 : Infinity;
      /* Inside the grace period the phone is simply still catching up. */
      if (hoursSinceApproval < GRACE_AFTER_APPROVAL_HOURS) continue;
      const first = String(s.driver_name || '').trim().split(/\s+/)[0] || 'This driver';
      out.push({
        driver_id: s.driver_id,
        driver_name: s.driver_name,
        verdict: 'NO_EVIDENCE',
        reason_codes: ['NO_READINESS_RECEIPT'],
        checked_at: null,
        headline: first.toUpperCase() + '\u2019S PHONE HAS NOT CHECKED IN',
        detail: 'It is carrying ' + (s.stop_count || 0) + ' ' +
          ((s.stop_count === 1) ? 'delivery' : 'deliveries') +
          ' and has not told HSF whether it can run them offline. That question ' +
          'cannot be answered at the barn, where there is no signal.',
        action: 'Ask ' + first + ' to open HSF once while he has signal.'
      });
      continue;
    }

    const ageHours = (now - Date.parse(row.checked_at)) / 3600000;
    const stale = !isFinite(ageHours) || ageHours > RECEIPT_GOOD_FOR_HOURS;

    /* A receipt from before the route was approved cannot be evidence that the
       phone has the route. This is the subtle one: a phone can report READY on
       Thursday and be genuinely not ready for a route created on Friday. */
    const aboutThisRoute = row.route_id === s.route_id &&
      Number(row.local_route_version) >= Number(s.route_version);

    /* WHAT THE PHONE ACTUALLY COMPLAINED ABOUT.

       A phone on an older build sends NOT_READY when the only thing wrong is
       that Safari declined persistent storage. It can run the whole day. It is
       not an exception, and the server says so rather than waiting for every
       phone in the fleet to update. */
    let sent = [];
    try { sent = JSON.parse(row.reason_codes || '[]'); } catch { sent = []; }
    const blocking = sent.filter((r) => DURABILITY_REASONS.indexOf(r) === -1);
    const runnable = row.verdict !== 'UNKNOWN' && blocking.length === 0;

    if (runnable && !stale && aboutThisRoute) continue;   // quiet

    /* A READY RECEIPT ABOUT A DIFFERENT ROUTE IS NOT EVIDENCE ABOUT THIS ONE.

       This is the subtle case and it needs its own words. A phone can honestly
       report READY on Thursday and be genuinely not ready for a route that was
       created or changed on Friday — the receipt is true, and it is true about
       something else. Falling through to the generic "not ready" wording would
       tell Harlan the phone is broken when the phone is merely behind. */
    const readyButNotAboutThisRoute = runnable && (stale || !aboutThisRoute);

    const words = saysAboutPhone({ ...row, driver_name: s.driver_name });
    out.push({
      driver_id: s.driver_id, driver_name: s.driver_name,
      route_id: s.route_id, route_version: s.route_version,
      verdict: row.verdict, checked_at: row.checked_at, stale,
      reason_codes: readyButNotAboutThisRoute ? [] : (words.all_reasons || []),
      headline: readyButNotAboutThisRoute
        ? (s.driver_name || 'A driver').toUpperCase() + "'S PHONE HAS NOT CHECKED IN SINCE THE ROUTE CHANGED"
        : words.headline,
      detail: readyButNotAboutThisRoute
        ? 'The last word from it was ' + row.checked_at + ', and it was about an earlier version of the day.'
        : words.detail,
      action: readyButNotAboutThisRoute
        ? 'Ask them to open HSF once while they have signal.'
        : words.action,
      /* WHO CAN ACTUALLY FIX THIS (5.0H.78). A phone that is merely behind is
         always a text Lyle sends; only a real machinery complaint is Bray's. */
      owner: readyButNotAboutThisRoute ? 'LYLE' : ownerForReasons(words.all_reasons || [])
    });
  }
  return out;
}
