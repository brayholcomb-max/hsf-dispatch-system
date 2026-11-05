/* ONE ANSWER TO "CAN THIS DAY BE SENT?" (Q3, approve-send-truth-1, Operator 5.0H.107)
 *
 * THE DEFECT. Saturday 10/3: the review bar offered APPROVE & SEND and the plan said "Customer
 * promises: all good", and the server then refused the day ("PREFLIGHT_FAILED"). The screen and the
 * send each had their own idea of what stops a Saturday:
 *   - the review bar read the eligibility day_blockers, the unassigned list and the over-capacity
 *     note (operator.js wsAttention), and nothing else;
 *   - POST /api/operator/plan checked driver readiness (CAPACITY_EVIDENCE_MISSING), the whole-day
 *     cover (INCOMPLETE_DAY) and day-commit preflight() (prices, promises, trucks, protected work);
 *   - TODAY's saturday-preflight had a third list (statedWindowConflicts, unpriced, distance).
 * Three lists, so "all good" and a refusal could both be true at once.
 *
 * THE RULE NOW. This module IS the send's validator. POST /api/operator/plan refuses with exactly
 * these blockers, and GET /api/operator/plan runs the same function on the plan it offers and returns
 * the result as `send_check`, which is what the review shows above the button. If the server would
 * refuse, the screen already said so, with the same words, and with the one thing to tap that fixes it.
 *
 * WHAT IT DOES NOT DO: decide anything about money, trucks or promises itself. Every rule below is a
 * call into the module that already owns it (day-commit preflight, trucks readiness, the artifact's
 * eligible list); this only orders them, names who acts, and attaches the FIX that opens the existing
 * screen for it. Pure reads: nothing here writes.
 *
 * THE PAST-TIME GUARD (S6). A plan worked out for today at 7:50 and sent at 10:40 would hand a driver
 * a barn departure two hours ago. On the plan's own day, any time on the route (barn departure, a
 * stop's arrival or departure, a reload, the return) more than `graceMin` before now blocks the send.
 * The fix is PLAN FROM NOW (crew intent `starts_from`), which plans every start from the time chosen.
 * An owner may acknowledge past times only when it is legitimate: the driver whose times passed has a
 * recorded barn departure for the day (he really is out on that schedule). Sent-day repairs are not
 * judged here: rolling dispatch already plans them from the driver's own clock (rolling-repair-clock).
 *
 * THE CERTIFICATION CONTRACT (stub). driver-certification-2 is not on this base. When it lands it
 * passes `certification(db, { date, driverIds })` returning DRIVER_NOT_CERTIFIED rows. TRAINING NEVER
 * BLOCKS A DAY (owner 2026-10-17: "That clear shouldn't exist"), so those rows are WARNINGS beside the
 * send, said by name with OPEN TRAINING as the fix, and never a blocker or a refusal.
 */
import { preflight } from './day-commit.mjs';
import { trucksByDriver, readiness } from './trucks.mjs';
import { businessDate, businessMinutes } from './business-date.mjs';
import { isWorked, workEventCountSql } from './worked.mjs';
import { testControlsEnabled } from './http.mjs';

/* ---------------------------------------------------------------------------
   THE FIX BESIDE EVERY BLOCKER (S2)
   Every act is an existing Operator handler (operator.js), so a FIX opens a screen that already exists:
   the truck sheet, the availability sheet, the long-distance fee sheet, the order sheet, the route.
   --------------------------------------------------------------------------- */
const REPLAN = { label: 'REPLAN', act: 'send-replan' };
export const FIXES = {
  AVAILABILITY:               { label: 'RECORD AVAILABILITY', act: 'open-availability', who: 'The driver answers; you record it.' },
  DRIVER_HAS_NOT_ACCEPTED:    { label: 'RECORD AVAILABILITY', act: 'open-availability', who: 'The driver answers; you record it.' },
  TRUCK:                      { label: 'FIX TRUCK', act: 'fix-truck', by: 'driver', who: 'You' },
  NO_TRUCK_FOR_DRIVER:        { label: 'FIX TRUCK', act: 'fix-truck', by: 'driver', who: 'You' },
  CAPACITY_EVIDENCE:          { label: 'FIX TRUCK', act: 'fix-truck', by: 'driver', who: 'You' },
  TRUCK_CAPACITY_UNKNOWN:     { label: 'FIX TRUCK', act: 'fix-truck', by: 'driver', who: 'You' },
  TRUCK_NOT_CHOSEN:           { label: 'PICK THE TRUCK', act: 'open-availability', who: 'You' },
  TIME_COMMITMENT_CONFLICT:   { label: 'REVIEW ROUTE', act: 'review-stop', by: 'order', who: 'You' },
  ORDER_LARGER_THAN_TRUCK:    { label: 'REVIEW ROUTE', act: 'review-stop', by: 'order', who: 'You' },
  COUNT_TARGET_OVER_CAPACITY: { label: 'REVIEW ROUTE', act: 'review-stop', by: 'order', who: 'You' },
  TIME_COMMITMENT_IMPOSSIBLE: { label: 'FIX THE TIME', act: 'order-edit', by: 'order', who: 'You' },
  /* MONEY. Both go through the canonical money contract on this base: the long-distance fee sheet
     (distance.js) and the order's own price (order-readiness unpricedOrders). money-authority-2 will
     replace the second with its one amount-due rule; the act stays the order sheet. */
  LONG_DISTANCE_PRICE_REQUIRED: { label: 'FIX PRICE', act: 'distance-open', by: 'order', who: 'You' },
  ORDER_NOT_PRICED:           { label: 'FIX PRICE', act: 'order-edit', by: 'order', who: 'You' },
  INCOMPLETE_DAY:             { label: 'OPEN ORDER', act: 'order-edit', by: 'order', who: 'You' },
  PAST_TIMES:                 { label: 'PLAN FROM NOW', act: 'send-from-now', who: 'You' },
  /* A REFERRED ORDER NOT WITH THE DRIVER WHO REFERRED IT (ops-release-3, owner 10/8): the one explicit way past
     it is "deliver without <Driver> this time", with a reason (the referral override sheet). Getting him driving
     the day is the other way, and needs no button here. */
  REFERRER_NOT_WITH_ORDER:    { label: 'DELIVER WITHOUT HIM', act: 'ref-override', by: 'order', who: 'You' },
  /* Stub until driver-certification-2 is integrated (see the header). */
  DRIVER_NOT_CERTIFIED:       { label: 'OPEN TRAINING', act: 'open-training', by: 'driver', who: 'The driver finishes training.' },
  CANCELED_ORDER: REPLAN, COMPLETED_ORDER: REPLAN, UNKNOWN_ORDER: REPLAN, DUPLICATE_ORDER: REPLAN,
  MISSING_ORDER_ID: REPLAN, EMPTY_PLAN: REPLAN, UNKNOWN_DRIVER: REPLAN, INACTIVE_DRIVER: REPLAN,
  MISSING_DRIVER_ID: REPLAN, PROTECTED_WORK: REPLAN, PROTECTED_WORK_MOVED: REPLAN,
  /* A SPLIT ORDER (order-split-trips-1): its trips on two drivers, or no longer adding up to the order.
     Both are a plan that is out of date or was arranged around the rule; a fresh plan keeps them together. */
  ORDER_SPLIT_ACROSS_DRIVERS: REPLAN, ORDER_SPLIT_CHANGED: REPLAN,
  /* AN OPERATOR SPLIT ACROSS DRIVERS (split-order-1) the plan does not carry: a fresh plan places every part. */
  SPLIT_NOT_IN_PLAN: REPLAN, SPLIT_NO_LONGER_ADDS_UP: { label: 'OPEN ORDER', act: 'order-edit', by: 'order', who: 'You' }
};

/* The fix for one blocker, never null: a code nobody mapped still gets REPLAN, so there is no
   blocker without a button (S2). */
export function fixFor(code, { order_id = null, driver_id = null, driver_name = null } = {}) {
  const f = FIXES[code] || REPLAN;
  const id = f.by === 'order' ? order_id : (f.by === 'driver' ? driver_id : null);
  /* The button names him (a fixture "ZZ" prefix is not a name). */
  if (code === 'REFERRER_NOT_WITH_ORDER' && id) {
    const first = String(driver_name || '').replace(/^zz\s+/i, '').trim().split(/\s+/)[0];
    return { label: first ? 'DELIVER WITHOUT ' + first.toUpperCase() : f.label, act: f.act, id };
  }
  /* REVIEW ROUTE with no stop to open is the route itself. */
  if (f.act === 'review-stop' && !id) return { label: f.label, act: 'open-review', id: null };
  if (f.act === 'fix-truck' && !id) return { label: 'RECORD AVAILABILITY', act: 'open-availability', id: null };
  return { label: f.label, act: f.act, id: id || null };
}
export const whoFor = (code) => (FIXES[code] && FIXES[code].who) || 'You';

/* The blocker in a few words, for the one line beside the FIX on a phone's send bar; the full
   sentence is in the list above the route. Named, never generic where a name is known. */
const SHORT = {
  AVAILABILITY: 'has not said YES', DRIVER_HAS_NOT_ACCEPTED: 'has not said YES',
  TRUCK: 'no truck on file', NO_TRUCK_FOR_DRIVER: 'no truck on file', CAPACITY_EVIDENCE: 'truck size unknown',
  TRUCK_NOT_CHOSEN: 'which truck is coming?', TIME_COMMITMENT_CONFLICT: 'promised time would be missed',
  ORDER_LARGER_THAN_TRUCK: 'bigger than the truck', COUNT_TARGET_OVER_CAPACITY: 'last load is too big',
  TIME_COMMITMENT_IMPOSSIBLE: 'delivery time cannot be kept', LONG_DISTANCE_PRICE_REQUIRED: 'long-distance price not settled',
  ORDER_NOT_PRICED: 'no price yet', INCOMPLETE_DAY: 'not on any route', PAST_TIMES: 'the times on this plan have passed',
  DRIVER_NOT_CERTIFIED: 'training not finished', REFERRER_NOT_WITH_ORDER: 'referred, not with the referrer',
  ORDER_SPLIT_ACROSS_DRIVERS: 'trips on two drivers', ORDER_SPLIT_CHANGED: 'trips or parts no longer match the order',
  SPLIT_NOT_IN_PLAN: 'split between drivers, planned as one',
  SPLIT_NO_LONGER_ADDS_UP: 'the split no longer adds up to the order'
};
export function shortFor(b) {
  if (b.bar_line) return b.bar_line;
  const who = b.customer_name || b.driver_name || null;
  const said = SHORT[b.code] || 'the plan is out of date';
  return who ? who + ': ' + said : said.charAt(0).toUpperCase() + said.slice(1);
}

/* The test clock. Production never sets HSF_TEST_CONTROLS, so this is Date.now() there. */
export function testNowMs(context) {
  try {
    if (context && testControlsEnabled(context.env)) {
      const h = context.request.headers.get('X-HSF-Test-Now');
      const t = h ? Date.parse(h) : NaN;
      if (Number.isFinite(t)) return t;
    }
  } catch { /* the real clock */ }
  return Date.now();
}

const clockWords = (n) => {
  if (n === null || n === undefined || !Number.isFinite(Number(n))) return null;
  const m = ((Math.round(Number(n)) % 1440) + 1440) % 1440, h = Math.floor(m / 60);
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(m % 60).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};
/* "8:05 AM" → 485. Plans carry clock words for barn events and minutes for stops. */
export function clockMinutes(s) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(s || '').trim());
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/PM/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
}

/* "this morning", "this afternoon", "this evening": the part of the day a clock time is in. */
export function dayPart(min) {
  const m = Number(min);
  if (!Number.isFinite(m)) return 'earlier today';
  if (m < 12 * 60) return 'this morning';
  if (m < 17 * 60) return 'this afternoon';
  return 'this evening';
}
/* THE PAST-TIMES SENTENCE, ONE VOICE EVERYWHERE (owner-review-train-3, owner 2026-10-08: "extremely vague").
   It says what the plan was made for, the first time on it, what time it is, that those times have passed,
   and the exact fix: the PLAN FROM NOW button. The plan screen, the refusal on APPROVE and the readiness card
   all use these, so the owner reads the same thing wherever he meets it. */
export function pastTimesWords({ who = null, firstMin, nowMin, count = 1, single = false, tail = '' }) {
  const first = clockWords(firstMin), now = clockWords(nowMin);
  const subject = single || !who ? 'This plan was made for ' : who + '\u2019s route was made for ';
  return subject + dayPart(firstMin) + ' (the first time on it is ' + first + '). It\u2019s ' + now + ' now, so ' +
    (count > 1 ? 'those times have' : 'that time has') + ' passed.' +
    (tail === null ? '' : ' ' + (tail || 'Tap PLAN FROM NOW to make a new plan that starts now.'));
}
export const PAST_TIMES_REFUSAL = 'NOT SENT. This plan was made for an earlier time and those times have passed. ' +
  'Tap PLAN FROM NOW to make a new plan that starts now, then send it. Nothing was changed.';

/* ---------------------------------------------------------------------------
   PAST TIMES (S6) - pure
   --------------------------------------------------------------------------- */
/* Every time on each driver's route that is already behind `nowMin` by more than `graceMin`.
   `skipOrders` are stops already worked (their times passed because they happened). */
export function pastTimes(assignments, { nowMin, graceMin = 0, skipOrders = new Set(), names = new Map() } = {}) {
  const out = [];
  if (!Number.isFinite(nowMin)) return out;
  const limit = nowMin - graceMin;
  for (const a of (assignments || [])) {
    const who = names.get(String(a.driver_id)) || a.driver_name || 'The driver';
    const events = [];
    const start = clockMinutes(a.starts_at_barn);
    if (start !== null) events.push({ at: start, what: 'starts at the barn' });
    (a.load_segments || []).forEach((sg, i) => {
      const leaves = clockMinutes(sg && sg.leaves_barn);
      const back = clockMinutes(sg && sg.back_at_barn);
      if (leaves !== null) events.push({ at: leaves, what: i === 0 ? 'leaves the barn' : 'leaves on reload ' + i });
      if (back !== null) events.push({ at: back, what: 'is back at the barn' });
    });
    for (const st of (a.stops || [])) {
      if (skipOrders.has(String(st.order_id))) continue;
      if (Number.isFinite(Number(st.planned_arrival_min)) && st.planned_arrival_min !== null) {
        events.push({ at: Number(st.planned_arrival_min), what: 'reaches a customer', order_id: st.order_id });
      }
    }
    const fin = clockMinutes(a.finishes);
    if (fin !== null) events.push({ at: fin, what: 'finishes' });
    const past = events.filter((e) => e.at < limit).sort((x, y) => x.at - y.at);
    if (past.length) {
      out.push({ driver_id: String(a.driver_id), driver_name: who, count: past.length,
        earliest: past[0], latest: past[past.length - 1] });
    }
  }
  return out;
}

/* ---------------------------------------------------------------------------
   THE CHECK
   --------------------------------------------------------------------------- */
/**
 * @param db
 * @param {object} o
 *   date, assignments (the SERVER's copy: an artifact's or the plan just offered), eligible (order ids
 *   the whole day must cover), manual, source ('OPTIMIZER' | 'MANUAL' | 'REPAIR'),
 *   nowMs, graceMin (POST 10, GET 0: a plan shown as sendable stays sendable for the artifact's ten
 *   minutes), acknowledgePastTimes, certification (hook, see header)
 * @returns {{ ok, blockers, warnings, refusal, not_ready, omitted, omitted_customers, problems,
 *             past, checked_at }}
 */
export async function sendCheck(db, {
  date, assignments, eligible = [], manual = false, source = 'OPTIMIZER',
  nowMs = Date.now(), graceMin = 0, acknowledgePastTimes = false, certification = null, only = null
} = {}) {
  const blockers = [];
  const add = (b) => blockers.push({ ...b, fix: fixFor(b.code, b), who: whoFor(b.code), short: shortFor(b) });
  const list = Array.isArray(assignments) ? assignments : [];

  const { results: dRows = [] } = await db.prepare(`SELECT id, display_name FROM drivers`).all()
    .catch(() => ({ results: [] }));
  const names = new Map(dRows.map((d) => [String(d.id), d.display_name]));

  /* ---- 1. THE PEOPLE AND THEIR TRUCKS (was plan.js 2a-bis, CAPACITY_EVIDENCE_MISSING) ---- */
  const notReady = [];
  const assignedDriverIds = [...new Set(list.map((a) => a.driver_id || a.driverId).filter(Boolean).map(String))];
  if (assignedDriverIds.length) {
    const truckMap = await trucksByDriver(db, { date });
    const { results: driverRows = [] } = await db.prepare(
      `SELECT d.id, d.display_name,
              (SELECT response FROM driver_availability av
                WHERE av.driver_id = d.id AND av.delivery_date = ?) AS response,
              (SELECT COUNT(*) FROM driver_working_confirmations w
                WHERE w.driver_id = d.id AND w.delivery_date = ?
                  AND w.data_mode = 'PRODUCTION') AS overridden
         FROM drivers d
        WHERE d.id IN (${assignedDriverIds.map(() => '?').join(',')})`
    ).bind(date, date, ...assignedDriverIds).all();
    for (const d of driverRows) {
      const truck = truckMap.get(d.id) || null;
      const r = readiness(truck);
      const saidYes = String(d.response || '').toUpperCase() === 'YES';
      const overridden = Number(d.overridden || 0) > 0;
      if (!saidYes && !overridden) {
        notReady.push({ driver_id: d.id, driver_name: d.display_name,
          missing: 'AVAILABILITY',
          what: d.display_name + ' has not said YES for ' + date + '.',
          why: 'A route is a commitment to a person, not a guess about them.',
          who: 'The Operator asks; the driver answers.',
          action: 'ASK OR RECORD AVAILABILITY' });
        continue;
      }
      if (!r.ready) {
        notReady.push({ driver_id: d.id, driver_name: d.display_name,
          missing: r.evidence === 'NO_TRUCK' ? 'TRUCK' : 'CAPACITY_EVIDENCE',
          what: d.display_name + ' — ' + r.what,
          why: r.why, who: r.who, action: r.action });
      }
    }
  }
  for (const n of notReady) {
    add({ code: n.missing, stage: 'CAPACITY_EVIDENCE_MISSING', driver_id: n.driver_id, driver_name: n.driver_name,
      what: n.what, why: n.why || null });
  }
  /* The approval asks this first, before its staleness check, exactly as it always has. */
  if (only === 'CAPACITY') {
    return { ok: !blockers.length, blockers, warnings: [], refusal: blockers.length ? 'CAPACITY_EVIDENCE_MISSING' : null,
      not_ready: notReady, omitted: [], omitted_customers: [], problems: [], past: [],
      checked_at: new Date(nowMs).toISOString(), order_ids: [] };
  }

  /* ---- 2. THE WHOLE DAY (was plan.js 2c, INCOMPLETE_DAY) ---- */
  const submitted = new Set();
  for (const a of list) for (const st of (a.stops || [])) submitted.add(String(st.order_id || ''));
  const omitted = (eligible || []).filter((id) => !submitted.has(String(id)));
  let omittedNames = [];
  if (omitted.length) {
    const { results: rows = [] } = await db.prepare(
      `SELECT id, customer_name FROM orders WHERE id IN (${omitted.map(() => '?').join(',')})`
    ).bind(...omitted).all();
    const byId = new Map(rows.map((r) => [r.id, r.customer_name]));
    omittedNames = omitted.map((id) => byId.get(id) || id);
    omitted.forEach((id, i) => add({ code: 'INCOMPLETE_DAY', stage: 'INCOMPLETE_DAY', order_id: id,
      customer_name: omittedNames[i],
      what: omittedNames[i] + ' is booked for this day and is not on any route.',
      why: 'HSF never sends a day that quietly leaves a customer out.' }));
  }

  /* ---- 3. THE FINAL STATE (day-commit preflight, PREFLIGHT_FAILED) ---- */
  const pre = list.length
    ? await preflight(db, { date, assignments: list, manual })
    : { ok: false, problems: [{ kind: 'EMPTY_PLAN', what: 'The plan has no assignments.' }], warnings: [] };
  for (const p of (pre.problems || [])) {
    add({ code: p.kind, stage: 'PREFLIGHT_FAILED', order_id: p.order_id || null, driver_id: p.driver_id || null,
      customer_name: p.customer_name || null, driver_name: p.driver_name || null,
      what: p.what || p.kind, why: p.why || null, action: p.action || null });
  }

  /* ---- 4. CERTIFICATION (stub contract, see header): a warning, never a blocker ---- */
  const certWarnings = [];
  if (typeof certification === 'function') {
    let certs = [];
    try { certs = (await certification(db, { date, driverIds: assignedDriverIds })) || []; } catch { certs = []; }
    for (const c of certs) {
      const who = c.driver_name || names.get(String(c.driver_id)) || 'This driver';
      certWarnings.push({ kind: 'DRIVER_NOT_CERTIFIED', driver_id: c.driver_id || null, driver_name: who,
        what: c.what || (who + ' has not finished training.'),
        fix: fixFor('DRIVER_NOT_CERTIFIED', { driver_id: c.driver_id || null }) });
    }
  }

  /* ---- 5. TIMES ALREADY PASSED (S6) ---- */
  let past = [];
  const today = businessDate(nowMs);
  /* A hand-arranged day's times are HSF's estimate for an order a person chose (replan-after-drop-1);
     they were NULL before, so this check never judged them, and it still does not: re-arranging a
     day under way must not be refused for an estimate the Operator never asked for. */
  if (source !== 'REPAIR' && source !== 'MANUAL' && date === today && list.length) {
    const { results: stopRows = [] } = await db.prepare(
      `SELECT s.order_id, s.status, ${workEventCountSql('s')} AS events
         FROM route_stops s JOIN routes r ON r.id = s.route_id
        WHERE r.route_date = ? AND r.status != 'CANCELED'`).bind(date).all().catch(() => ({ results: [] }));
    const worked = new Set(stopRows.filter((s) => isWorked(s.status, s.events)).map((s) => String(s.order_id)));
    past = pastTimes(list, { nowMin: businessMinutes(nowMs), graceMin, skipOrders: worked, names });
    if (past.length) {
      /* Legitimate only when the driver is really out on that schedule: a recorded barn departure. */
      let departed = new Set();
      try {
        const { results: dep = [] } = await db.prepare(
          `SELECT DISTINCT driver_id FROM route_departures
            WHERE delivery_date = ? AND departed_at IS NOT NULL`).bind(date).all();
        departed = new Set(dep.map((x) => String(x.driver_id)));
      } catch { departed = new Set(); }
      for (const p of past) {
        const ackable = departed.has(p.driver_id);
        if (acknowledgePastTimes && ackable) continue;
        const only = past.length === 1;
        const nowMin = businessMinutes(nowMs);
        add({ code: 'PAST_TIMES', stage: 'PAST_TIMES', driver_id: p.driver_id, driver_name: p.driver_name,
          acknowledgeable: ackable, earliest_min: p.earliest.at, count: p.count,
          what: pastTimesWords({ who: p.driver_name, firstMin: p.earliest.at, nowMin, count: p.count, single: only }),
          what_base: pastTimesWords({ who: p.driver_name, firstMin: p.earliest.at, nowMin, count: p.count, single: only, tail: null }),
          /* The slim bar above the tabs: the same fact in a few words, with the day part and the clock. */
          bar_line: 'Made for ' + dayPart(p.earliest.at) + '. It\u2019s ' + clockWords(nowMin) + ' now.',
          title: 'The times on this plan have passed',
          why: 'A route sent with times already behind it tells the driver and the customers a day that cannot happen.' });
      }
    }
  }

  /* The first stage that failed names the refusal, so every older caller still reads the same code. */
  const stageOrder = ['CAPACITY_EVIDENCE_MISSING', 'INCOMPLETE_DAY', 'PREFLIGHT_FAILED', 'CERTIFICATION', 'PAST_TIMES'];
  const refusal = stageOrder.find((s) => blockers.some((b) => b.stage === s)) || null;
  return {
    ok: blockers.length === 0,
    blockers,
    warnings: (pre.warnings || []).concat(certWarnings),
    refusal,
    not_ready: notReady,
    omitted,
    omitted_customers: omittedNames,
    problems: pre.problems || [],
    past,
    checked_at: new Date(nowMs).toISOString(),
    order_ids: pre.order_ids || [...submitted]
  };
}

/* What GET /api/operator/plan returns beside an offered plan: the same blockers, short. */
export function sendCheckSummary(check) {
  if (!check) return null;
  return {
    ready: !!check.ok,
    state: check.ok ? 'READY' : 'BLOCKED',
    count: check.blockers.length,
    blockers: check.blockers.map((b) => ({
      code: b.code, stage: b.stage, what: b.what, short: b.short, why: b.why || null, who: b.who,
      order_id: b.order_id || null, driver_id: b.driver_id || null,
      customer_name: b.customer_name || null, driver_name: b.driver_name || null, title: b.title || null,
      acknowledgeable: b.acknowledgeable || false, fix: b.fix
    })),
    warnings: (check.warnings || []).map((w) => ({ kind: w.kind, what: w.what })),
    checked_at: check.checked_at
  };
}
