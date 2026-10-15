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

import { businessToday, businessDate, businessClock, dayOfWeek } from './business-date.mjs';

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
    action: 'Usually clears itself. Worth a look if it stays.' },
  GEAR_NOT_CONFIRMED: {
    rank: 6, says: 'has not ticked what they bring',
    action: 'Ask them to open HSF and tick their wheelbarrow, strap and blower or broom.' }
};

/* REASONS THAT DO NOT STOP SATURDAY (5.0H.71).

   Must match DURABILITY_REASONS in driver-shared.mjs, which is what the phone
   uses to decide its own verdict. This copy exists because the server cannot
   trust the phone to be on the new build: every phone in the fleet reports
   NOT_READY for this reason today, and they update whenever they update. So
   the exception list makes its own judgement from the reasons, and a receipt
   whose complaints are ALL durability complaints raises nothing — no matter
   what verdict the phone put on it. */
export const DURABILITY_REASONS = ['STORAGE_NOT_PERSISTED', 'GEAR_NOT_CONFIRMED'];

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
  /* THE BEST PHONE'S NEWEST RECEIPT, NOT THE DRIVER'S NEWEST (FR1).

     This read the newest receipt from ANY of a driver's phones. On 2026-09-25
     Conrad had two: a home-screen app holding everything, and an old Safari
     tab that was also paired. Whichever reported last decided his card, so a
     driver who could leave the barn could still be called not ready. The same
     judgement the per-driver row uses picks the phone; this then describes
     that phone's receipt exactly as it always has. */
  const ev = await phoneEvidence(db, scheduled.map((s) => s.driver_id));
  const receipts = scheduled.map((s) => {
    const mine = ev.receipts.get(s.driver_id) || [];
    if (!mine.length) return null;
    const best = phoneStateForDriver({ route: s, devices: ev.devices.get(s.driver_id) || [],
      receipts: mine, now });
    const newestFirst = [...mine].sort((a, b) => String(b.checked_at).localeCompare(String(a.checked_at)));
    return (best.checked_at &&
      newestFirst.find((r) => (r.device_id || null) === (best.device_id || null))) || newestFirst[0];
  });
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
    /* A leftover older app beside a complete current one is not a reason this
       phone cannot run the day (FR1). See mixedGenerationIsHarmless. */
    if (mixedGenerationIsHarmless(row)) sent = sent.filter((r) => r !== 'MIXED_GENERATION');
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

    const words = saysAboutPhone({ ...row, reason_codes: JSON.stringify(sent), driver_name: s.driver_name });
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

/* ===========================================================================
   CAN THIS DRIVER LEAVE THE BARN WITH NO SIGNAL TOMORROW? (FR1, Part 2)
   ===========================================================================

   THE EVENING THAT CAUSED THIS (2026-09-25). Saturday's routes were approved.
   Lowell's phone had been paired on the 22nd and had not been seen since: his
   route was never downloaded, and nobody could see that without a
   hand-written query. The same evening Conrad's phone showed a red NOT READY
   because of MIXED_GENERATION, while the app on his home screen held the
   whole current app and the whole current route. The second complaint came
   from an old Safari tab that was also paired.

   So the exception cards above could not answer the question Lyle actually
   has the night before, and one of them answered it wrongly. This answers it
   once per driver on an approved route, as ONE of six words, decided here
   and nowhere else:

     READY                      the newest word from his best phone says the
                                current route and the whole app are on it
     NEEDS_PHONE                never opened, or not heard from since the
                                route was approved or changed
     UPDATE_REQUIRED            running an older app than the one deployed
     ROUTE_STALE                holds an older version of the route, or a
                                different number of stops
     OFFLINE_PACKET_INCOMPLETE  the app itself would not start at the barn,
                                or the phone cannot save anything
     UNKNOWN                    the phone talked to us and could not tell us

   THE BEST PHONE DECIDES, NOT THE NEWEST ONE. A driver with a ready home-
   screen app and a stale Safari tab can leave the barn. Judging the driver by
   whichever device happened to report last is what put a false red on
   Conrad. The stale one is mentioned in one short note and nothing else.

   IT NEVER SAYS READY ON EVIDENCE IT DOES NOT HAVE. No receipt is not a good
   receipt; a receipt from before the route changed is about something else;
   a receipt older than RECEIPT_GOOD_FOR_HOURS is history. */

export const PHONE_STATES = Object.freeze({
  READY: 'READY',
  NEEDS_PHONE: 'NEEDS_PHONE',
  UPDATE_REQUIRED: 'UPDATE_REQUIRED',
  ROUTE_STALE: 'ROUTE_STALE',
  OFFLINE_PACKET_INCOMPLETE: 'OFFLINE_PACKET_INCOMPLETE',
  UNKNOWN: 'UNKNOWN'
});

/* WHICH OF A DRIVER'S PHONES IS HIS BEST HOPE. Lower is closer to leaving the
   barn. Only decides among phones with no recent activity, or equally recent
   ones: otherwise the most recently active phone is judged (FR1 review; see
   phoneStateForDriver). */
const DEVICE_RANK = { READY: 0, ROUTE_STALE: 1, UPDATE_REQUIRED: 2,
  OFFLINE_PACKET_INCOMPLETE: 3, UNKNOWN: 4, NEEDS_PHONE: 5 };

/* The reasons this model decides for itself from the receipt's own fields, so
   a phone on an older build cannot talk it into or out of anything. */
const ROUTE_REASONS = ['ROUTE_NOT_DOWNLOADED', 'ROUTE_VERSION_STALE',
  'STOP_COUNT_MISMATCH', 'ROUTE_DATE_WRONG', 'NO_ROUTE_ON_SERVER'];
const PACKET_REASONS = ['NO_SERVICE_WORKER', 'CACHE_INCOMPLETE'];
/* A phone that cannot write anything down cannot run a Saturday offline,
   and no text message fixes it. */
const SAVE_REASONS = ['STORAGE_PROBE_FAILED', 'QUEUE_PROBE_FAILED', 'QUEUE_CORRUPT'];

/* "hsf-driver-v46" -> 46. Anything else (a test label, null) is not a
   generation, and an unknown generation is never called old. */
export function generationNumber(g) {
  const m = /hsf-driver-v(\d+)/.exec(String(g || ''));
  return m ? Number(m[1]) : null;
}

const bitOf = (v) => (v === 1 || v === true || v === '1') ? 1
  : (v === 0 || v === false || v === '0') ? 0 : null;
const reasonsOf = (row) => {
  if (Array.isArray(row && row.reason_codes)) return row.reason_codes;
  try { return JSON.parse((row && row.reason_codes) || '[]') || []; } catch { return []; }
};

/* MIXED_GENERATION IS ONLY A PROBLEM WHEN THE CURRENT APP IS NOT WHOLE.

   An older cache left beside a complete, controlling current one is litter.
   The app is served from its own generation; the leftover is never read. It
   is still a deploy fact worth Bray's attention some day, and it is not a
   reason Lyle should text a driver on Friday night. */
export function mixedGenerationIsHarmless(row) {
  return bitOf(row && row.cache_complete) === 1 && bitOf(row && row.sw_controlling) === 1;
}

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/* "7:35 PM" today; "Wed 7:35 PM" any other day. Georgia time either way. */
export function phoneClock(iso, now = Date.now()) {
  const t = Date.parse(iso || '');
  if (!isFinite(t)) return null;
  const clock = businessClock(t);
  if (!clock) return null;
  const day = businessDate(t);
  return day === businessDate(now) ? clock : WEEKDAY[dayOfWeek(day)] + ' ' + clock;
}

/* ONE PHONE, JUDGED AGAINST ONE ROUTE. `receipt` is that phone's newest. */
export function judgeDevice({ route, device = null, receipt = null, now = Date.now(),
                              currentGeneration = null } = {}) {
  const baseline = Date.parse((route && (route.approved_at || route.updated_at)) || '');
  const checkedAt = receipt ? Date.parse(receipt.checked_at || '') : NaN;
  const seenAt = Date.parse((device && device.last_seen_at) || '');
  /* Seen since the route was sent, and recently enough to mean something. */
  const seenSince = isFinite(seenAt) && isFinite(baseline) && seenAt >= baseline &&
    (now - seenAt) / 3600000 <= RECEIPT_GOOD_FOR_HOURS;
  const out = (state, route_line, offline_line, extra = {}) => ({
    state, route_line, offline_line,
    device_id: (device && device.id) || (receipt && receipt.device_id) || null,
    checked_at: receipt ? receipt.checked_at : null,
    last_seen_at: (device && device.last_seen_at) || null,
    ...extra
  });

  const reasons = receipt ? reasonsOf(receipt) : [];
  const holds = !!receipt && !!route &&
    receipt.local_route_id === route.route_id &&
    receipt.local_route_version !== null && receipt.local_route_version !== undefined &&
    Number(receipt.local_route_version) >= Number(route.route_version);

  /* ---- is this receipt evidence about THIS route at all? ---- */
  const stale = !isFinite(checkedAt) || (now - checkedAt) / 3600000 > RECEIPT_GOOD_FOR_HOURS;
  const beforeRoute = isFinite(baseline) && isFinite(checkedAt) && checkedAt < baseline;
  if (!receipt || stale || (beforeRoute && !holds)) {
    /* It talked to the server since the route was sent and said nothing
       about readiness: we cannot tell, and saying so is the honest answer. */
    if (seenSince) {
      return out('UNKNOWN', 'Unknown', 'Unknown', { why: receipt ? 'OLD_RECEIPT' : 'NO_RECEIPT' });
    }
    return out('NEEDS_PHONE', 'Not downloaded', 'Needs phone',
      { why: !receipt ? 'NEVER_CHECKED' : stale ? 'OLD_RECEIPT' : 'BEFORE_ROUTE' });
  }

  /* ---- the phone could not examine itself ---- */
  if (String(receipt.verdict || '').toUpperCase() === 'UNKNOWN') {
    return out('UNKNOWN', holds ? 'Current ✓' : 'Unknown', 'Unknown', { why: 'PHONE_UNSURE' });
  }
  if (reasons.indexOf('NOT_PAIRED') !== -1 || reasons.indexOf('REVOKED') !== -1) {
    return out('NEEDS_PHONE', 'Not downloaded', 'Needs phone', { why: 'NOT_PAIRED' });
  }

  /* ---- the three facts, each decided from the receipt's own fields ---- */
  const lc = receipt.stop_count_local, sc = receipt.stop_count_server;
  const stopsDiffer = reasons.indexOf('STOP_COUNT_MISMATCH') !== -1 ||
    (lc !== null && lc !== undefined && sc !== null && sc !== undefined && Number(lc) !== Number(sc));
  const routeOk = holds && !stopsDiffer;
  const routeLine = routeOk ? 'Current ✓'
    : (receipt.local_route_id === route.route_id ? 'Out of date' : 'Not downloaded');

  const cur = generationNumber(currentGeneration);
  const mine = generationNumber(receipt.cache_generation);
  const oldApp = cur !== null && mine !== null && mine < cur;

  /* The component fields when the phone sent them; the phone's own reason
     list when it did not (it examined itself, and did not complain). */
  const sw = bitOf(receipt.sw_controlling), cc = bitOf(receipt.cache_complete);
  const packetOk = (sw === null ? reasons.indexOf('NO_SERVICE_WORKER') === -1 : sw === 1) &&
    (cc === null ? reasons.indexOf('CACHE_INCOMPLETE') === -1 : cc === 1);
  const cannotSave = reasons.some((r) => SAVE_REASONS.indexOf(r) !== -1) ||
    bitOf(receipt.storage_probe) === 0 || bitOf(receipt.queue_probe) === 0 ||
    bitOf(receipt.queue_corrupt) === 1;
  const offlineLine = oldApp ? 'Needs update'
    : (packetOk && !cannotSave) ? 'Ready ✓' : 'Needs phone';

  if (!routeOk) return out('ROUTE_STALE', routeLine, offlineLine, { why: 'ROUTE' });
  if (oldApp) return out('UPDATE_REQUIRED', routeLine, offlineLine, { why: 'OLD_APP' });
  if (!packetOk || cannotSave) {
    return out('OFFLINE_PACKET_INCOMPLETE', routeLine, offlineLine,
      { why: cannotSave ? 'CANNOT_SAVE' : 'PACKET' });
  }
  /* MIXED_GENERATION, durability, unsent work and the rest are not reasons a
     phone holding the current route and the whole current app cannot leave
     the barn. They stay on the receipt; they do not decide this word. */
  return out('READY', routeLine, offlineLine, { why: null });
}

/* WHAT LYLE DOES ABOUT IT. One sentence, plain words, the driver's name. */
function actionFor(state, why, first) {
  if (state === 'READY') return null;
  if (why === 'NO_DEVICE' || why === 'NOT_PAIRED') {
    return 'Ask ' + first + ' to open HSF on Wi-Fi and pick their name.';
  }
  if (state === 'ROUTE_STALE') return 'Ask ' + first + ' to open HSF on Wi-Fi so the new route loads.';
  if (state === 'UPDATE_REQUIRED') {
    return 'Ask ' + first + ' to open HSF on Wi-Fi, close it, and open it again.';
  }
  if (state === 'OFFLINE_PACKET_INCOMPLETE') {
    return why === 'CANNOT_SAVE'
      ? 'Tell Bray. ' + first + '’s phone cannot save deliveries.'
      : 'Ask ' + first + ' to open HSF on Wi-Fi and leave it open for a minute.';
  }
  return 'Ask ' + first + ' to open HSF on Wi-Fi.';
}

/* ONE DRIVER, ALL HIS PHONES, ONE ANSWER. Pure: the database half is below. */
export function phoneStateForDriver({ route, devices = [], receipts = [], now = Date.now(),
                                      currentGeneration = null } = {}) {
  const name = String((route && route.driver_name) || '').trim();
  const first = name.split(/\s+/)[0] || 'the driver';

  /* Newest receipt per phone. A receipt with no device (an old build) is its
     own phone rather than being dropped. */
  const newest = new Map();
  for (const r of receipts || []) {
    const key = r.device_id || '';
    const have = newest.get(key);
    if (!have || String(r.checked_at) > String(have.checked_at)) newest.set(key, r);
  }
  const phones = (devices || []).map((d) => ({ device: d, receipt: newest.get(d.id) || null }));
  if (newest.has('')) phones.push({ device: null, receipt: newest.get('') });

  const base = {
    driver_id: route && route.driver_id, driver_name: name || null,
    route_id: route && route.route_id, route_version: route && route.route_version,
    devices: (devices || []).length
  };

  if (!phones.length) {
    return { ...base, state: 'NEEDS_PHONE', ready: false,
      route_line: 'Not downloaded', offline_line: 'Needs phone', phone_line: 'Not paired',
      checked_at: null, last_seen_at: null, device_id: null, note: null, why: 'NO_DEVICE',
      action: actionFor('NEEDS_PHONE', 'NO_DEVICE', first) };
  }

  const judged = phones.map((p) => judgeDevice({ route, device: p.device, receipt: p.receipt,
    now, currentGeneration }));
  const when = (j) => String(j.checked_at || j.last_seen_at || '');
  judged.sort((a, b) => (DEVICE_RANK[a.state] - DEVICE_RANK[b.state]) ||
    (when(b) > when(a) ? 1 : when(b) < when(a) ? -1 : 0));

  /* THE PHONE THE DRIVER ACTUALLY USES IS THE ONE HE USED LAST (FR1 review).

     "Best device wins" let a phone the driver will not open on Saturday speak
     for him. On an iPhone a Safari tab and the home-screen app keep separate
     storage and pair as separate devices, so when the tab held the route and
     the home-screen app did not, the row said READY with a soft note, and at
     the barn the icon he taps opened the copy with nothing in it.

     So among the phones active in the recent window, the MOST RECENTLY ACTIVE
     one (its last report or last contact, whichever is later) is judged. READY
     only when that one is ready. When it is not and an older copy is, the row
     takes its state and says which fix: open HSF from the home screen. With no
     recent phone at all, the closest-to-ready one is still the answer, as
     before. */
  const activeAt = (j) => Math.max(
    isFinite(Date.parse(j.checked_at || '')) ? Date.parse(j.checked_at) : -Infinity,
    isFinite(Date.parse(j.last_seen_at || '')) ? Date.parse(j.last_seen_at) : -Infinity);
  const recent = (j) => {
    const t = activeAt(j);
    return isFinite(t) && (now - t) / 3600000 <= RECEIPT_GOOD_FOR_HOURS;
  };
  const recentOnes = judged.filter(recent);
  /* Stable: equal times keep the closest-to-ready order from the sort above. */
  const best = recentOnes.length
    ? recentOnes.reduce((a, b) => (activeAt(b) > activeAt(a) ? b : a))
    : judged[0];
  const others = judged.filter((j) => j !== best);
  const readyElsewhere = best.state !== 'READY' && others.some((j) => j.state === 'READY' && recent(j));

  /* THE OTHER PHONE, IN FOUR WORDS. Only when it has been used recently: an
     old handset in a drawer since last season is not news. */
  const note = best.state === 'READY'
    ? (others.some((j) => j.state !== 'READY' && recent(j)) ? 'Old HSF tab open' : null)
    : (readyElsewhere ? 'Ready only in an older HSF copy' : null);

  const phoneLine = best.checked_at ? 'Checked ' + phoneClock(best.checked_at, now)
    : best.last_seen_at ? 'Last seen ' + phoneClock(best.last_seen_at, now)
    : 'Never opened';

  return { ...base, state: best.state, ready: best.state === 'READY',
    route_line: best.route_line, offline_line: best.offline_line, phone_line: phoneLine,
    checked_at: best.checked_at, last_seen_at: best.last_seen_at, device_id: best.device_id,
    note, why: best.why,
    action: readyElsewhere ? 'Ask ' + first + ' to open HSF from the home screen on Wi-Fi.'
      : actionFor(best.state, best.why, first) };
}

/* Every active phone and every phone's newest receipt, for these drivers, in
   two queries. A revoked phone's word is not evidence about anything. */
export async function phoneEvidence(db, driverIds) {
  const ids = [...new Set((driverIds || []).filter(Boolean))];
  const devices = new Map(), receipts = new Map();
  if (!ids.length) return { devices, receipts };
  const marks = ids.map(() => '?').join(',');
  const { results: dv = [] } = await db.prepare(
    `SELECT id, driver_id, active, created_at, last_seen_at
       FROM driver_devices WHERE driver_id IN (${marks}) AND active = 1`
  ).bind(...ids).all();
  const { results: rc = [] } = await db.prepare(
    `SELECT r.* FROM device_readiness r
      WHERE r.driver_id IN (${marks})
        AND (r.device_id IS NULL OR r.device_id IN
              (SELECT id FROM driver_devices v WHERE v.driver_id = r.driver_id AND v.active = 1))
        AND r.checked_at = (SELECT MAX(r2.checked_at) FROM device_readiness r2
                             WHERE r2.driver_id = r.driver_id
                               AND COALESCE(r2.device_id, '') = COALESCE(r.device_id, ''))`
  ).bind(...ids).all();
  for (const d of dv) { if (!devices.has(d.driver_id)) devices.set(d.driver_id, []); devices.get(d.driver_id).push(d); }
  for (const r of rc) { if (!receipts.has(r.driver_id)) receipts.set(r.driver_id, []); receipts.get(r.driver_id).push(r); }
  return { devices, receipts };
}

/* EVERY DRIVER ON AN APPROVED ROUTE FOR `date`, ONE ROW EACH. A driver who has
   already left the barn is not asked about: the question is settled. */
export async function phoneReadinessForDay(db, { date, now = Date.now(), currentGeneration = null } = {}) {
  const day = String(date || businessToday(now));
  const { results: routes = [] } = await db.prepare(
    `SELECT r.driver_id, r.id AS route_id, r.version AS route_version,
            r.approved_at, r.updated_at, d.display_name AS driver_name
       FROM routes r
       JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
        AND r.practice_session_id IS NULL
        AND (r.data_mode IS NULL OR r.data_mode = 'PRODUCTION')
        AND d.active = 1
        AND NOT EXISTS (SELECT 1 FROM route_departures dep
                         WHERE dep.driver_id = r.driver_id AND dep.delivery_date = r.route_date)
      ORDER BY d.display_name`
  ).bind(day).all();
  if (!routes.length) return [];
  const ev = await phoneEvidence(db, routes.map((r) => r.driver_id));
  return routes.map((r) => ({ for_date: day, ...phoneStateForDriver({ route: r,
    devices: ev.devices.get(r.driver_id) || [], receipts: ev.receipts.get(r.driver_id) || [],
    now, currentGeneration }) }));
}

/* WHICH APP IS DEPLOYED. The server has no copy of the Driver cache name; the
   deployment does, in the file every phone downloads. Read from the static
   assets of THIS deployment, so a preview build sharing the database can never
   make production phones look old. Unreadable is null, and null never calls a
   phone out of date. Remembered for five minutes per isolate. */
let generationSeen = { at: 0, value: null };
export async function currentDriverGeneration(env, requestUrl, now = Date.now()) {
  if (generationSeen.at && now - generationSeen.at < 300000) return generationSeen.value;
  let value = null;
  try {
    if (env && env.ASSETS && typeof env.ASSETS.fetch === 'function' && requestUrl) {
      const res = await env.ASSETS.fetch(new URL('/precache-manifest.js', requestUrl));
      if (res && res.ok) {
        const m = /hsf-driver-v\d+/.exec(await res.text());
        value = m ? m[0] : null;
      }
    }
  } catch { value = null; }
  generationSeen = { at: now, value };
  return value;
}
