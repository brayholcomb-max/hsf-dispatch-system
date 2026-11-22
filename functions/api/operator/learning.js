/* /api/operator/learning — what real Saturdays have taught, and what they have not.
 *
 *   GET                      → observations, what was set aside, and any
 *                              recommendation worth a decision
 *   GET ?date=YYYY-MM-DD     → derive that day's observations first
 *   POST { action: 'DERIVE', date }
 *   POST { action: 'ACCEPT', recommendation_id }   → new audited standards revision
 *   POST { action: 'KEEP',   recommendation_id }   → decision recorded, nothing changes
 *   POST { action: 'REVIEW', observation_id, outcome }
 *
 * NOTHING HERE CHANGES A STANDARD ON ITS OWN. The whole file exists to put a
 * number, its sample size and its date range in front of a person, and to make
 * accepting it a deliberate act with an audit trail behind it.
 */

import { woodPiecesSummary } from '../../_lib/load-wood.mjs';
import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { getActiveStandards } from '../../_lib/standards.mjs';
import { dayCloseFor, learnableReturnAt } from '../../_lib/day-close.mjs';
import { GO_INFERRED_LOAD_NOTE } from '../../_lib/onboard-inventory.mjs';
import { defaultAssumptions, serviceMinutesForItems } from '../../_lib/optimizer/adapter.mjs';
import { judge, environmentOf, summarise, buildRecommendation,
         recordObservation, MIN_SAMPLE } from '../../_lib/learning.mjs';
import { timedEventSql } from '../../_lib/stop-settle.mjs';
import { loadFlags, barnDay } from '../../_lib/barn-checkin.mjs';

const minutesBetween = (a, b) => {
  if (!a || !b) return null;
  const ms = Date.parse(b) - Date.parse(a);
  return Number.isFinite(ms) ? Math.round((ms / 60000) * 10) / 10 : null;
};

/* THE PLAN'S OWN CLOCK. The frozen baseline stores times the way the planner prints them —
   "8:00 AM", not an instant — so `Date.parse` returns NaN for every one of them. Reading them
   with the wrong parser would quietly produce null and leave the prediction missing all over
   again, which is the defect this was meant to close. */
const planClockMinutes = (words) => {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(words || '').trim());
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (/pm/i.test(m[3])) h += 12;
  return h * 60 + Number(m[2]);
};
const planMinutesBetween = (a, b) => {
  const s = planClockMinutes(a), e = planClockMinutes(b);
  return (s === null || e === null || e < s) ? null : e - s;
};

async function cutoverAt(db) {
  const r = await db.prepare(
    `SELECT cutover_at FROM go_live_cutover ORDER BY cutover_at DESC LIMIT 1`).first();
  return r ? r.cutover_at : null;
}

/* ---------------------------------------------------------------------------
   DERIVE ONE DAY.

   Reads immutable raw events and writes derived observations beside them. Safe
   to run twice: the unique index means a Saturday opened again is counted once.
   --------------------------------------------------------------------------- */
/* EXPORTED SO A CLOSED DAY CAN DERIVE ITS OWN EVIDENCE (5.0H.70).

   This was module-private, and the only caller was the Operator opening the
   learning screen with a date. That made the whole learning layer PULL-BASED:
   real evidence existed in `completion_events` and `route_load_events` all
   along, but no observation row was ever created unless a person went looking.
   Production has one real Saturday and zero observations for exactly that
   reason.

   Nothing was lost — derivation is a pure function of events that are still
   there, so it can always be re-run. But "learns from every real Saturday" and
   "learns if somebody remembers to open a screen" are different products, and
   the owner asked for the first one.

   It is safe to call more than once: `recordObservation` uses INSERT OR IGNORE
   against a unique index over (metric, stop, route, load, driver, date). */
/* AN OBSERVATION IS ONLY WRITTEN ONCE THE FACT IT DESCRIBES HAS HAPPENED
   (5.0H.71).

   THE DEFECT THIS ENDS, and it was proved against a real fixture rather than
   reasoned about:

     A driver is parked at his first customer, mid-Saturday. Somebody opens the
     learning screen — or another driver on the same date taps FINISH DAY, which
     since 5.0H.70 derives the whole date. Every stop that has not finished yet
     has no PARKED→COMPLETE pair, so `minutesBetween` returns null, and the
     observation is written with the sentinel `-1` and quality EXCLUDED.

     He then finishes the day properly: forty real minutes at each stop.
     Derivation runs again. `recordObservation` is INSERT OR IGNORE behind a
     unique key, so the corrected row is refused — and `observed_value` and
     `source_event_ids` are immutable by trigger, so nothing can repair it.

     The real evidence is gone for ever, replaced by a number that was never
     true. Two of two service observations, in the test that found this.

   THE FIX IS NOT TO WEAKEN IMMUTABILITY. Immutability is right: what an
   observation was derived from must not change underneath it. The error was
   writing the observation before there was anything to derive.

   ABSENCE IS RECOVERABLE; A FROZEN SENTINEL IS NOT. A stop with no completion
   yet simply produces no row, and will produce a real one the moment it has
   one. A day nobody ever finishes produces nothing, which is the truth.

   This does NOT skip genuine exclusions: PRACTICE, TEST and PRE_CUTOVER rows
   carry real conclusions about real facts and are still recorded. Only a value
   that does not exist yet is withheld. */
function isPending(value) {
  return !Number.isFinite(value);
}

/* One route's evidence, bounded by that route. Day-close calls this rather than
   sweeping the whole calendar date, so one driver finishing cannot write
   anything about a driver who is still out. */
export async function deriveRoute(db, routeId) {
  const route = await db.prepare(
    `SELECT id, route_date FROM routes WHERE id = ?`).bind(String(routeId)).first();
  if (!route) return [];
  return deriveDay(db, route.route_date, { onlyRouteId: route.id });
}

export async function deriveDay(db, date, { onlyRouteId = null } = {}) {
  const cut = await cutoverAt(db);
  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();
  const written = [];

  /* THE PLAN THIS DAY WAS APPROVED AGAINST (LC1, 2026-09-23).
   *
   * Two of the three metrics recorded an observation with no prediction beside it. The service
   * time HSF assumed is compared with the service time it got; the load and the shift were only
   * ever counted. So the one question a learning layer exists to answer — is HSF's picture of a
   * Saturday right — could not be asked about either of them, and the screen showed a planned
   * figure of 0, which reads as "we predicted nothing" rather than "we did not look".
   *
   * The prediction was already there. `planned_schedule_json` is frozen at approval precisely so
   * a day cannot quietly rewrite its own plan to match what happened (day-commit.mjs), and it
   * carries the paid minutes and each load segment. Nothing new is measured here and nothing is
   * applied; the observation simply stops throwing away half of itself. */
  const { results: routes = [] } = await db.prepare(
    `SELECT id, driver_id, status, route_date, planned_schedule_json,
            COALESCE(data_mode,'PRODUCTION') AS data_mode
       FROM routes WHERE route_date = ?`).bind(date).all();
  if (!routes.length) return written;

  for (const route of routes) {
    /* A day-close derives its OWN route. A date-level backfill still sweeps
       every route, which is safe now that a pending fact writes nothing. */
    if (onlyRouteId && route.id !== onlyRouteId) continue;

    /* The frozen plan, if this day was ever approved. A draft has none, and then the metrics
       below carry no prediction — which is the truth, and different from predicting zero. */
    let plan = null;
    try { plan = route.planned_schedule_json ? JSON.parse(route.planned_schedule_json) : null; }
    catch { plan = null; }
    const plannedLoadMinutes = (loadIndex) => {
      const segs = (plan && Array.isArray(plan.load_segments)) ? plan.load_segments : null;
      if (!segs) return null;
      /* `segment` is 1-based in the baseline, matching load_index on the events. */
      const seg = segs.find((s) => Number(s.segment) === Number(loadIndex)) || null;
      const m = seg ? planMinutesBetween(seg.loading_starts, seg.leaves_barn) : null;
      return Number.isFinite(m) && m >= 0 ? m : null;
    };
    const plannedShiftMinutes = () => {
      const m = plan ? Number(plan.paid_minutes) : NaN;
      return Number.isFinite(m) && m > 0 ? m : null;
    };

    /* ---- SERVICE: parked in the driveway to finished in the driveway ---- */
    const { results: stops = [] } = await db.prepare(
      `SELECT s.id, s.order_id, s.status, s.standards_rev, s.operational_snapshot_json,
              o.pre_cutover
         FROM route_stops s
         LEFT JOIN orders o ON o.id = s.order_id
        WHERE s.route_id = ?`).bind(route.id).all();

    for (const s of stops) {
      const { results: evs = [] } = await db.prepare(
        `SELECT event_id, event_type, client_created_at, server_received_at,
                COALESCE(data_mode,'PRODUCTION') AS data_mode
           FROM completion_events WHERE route_stop_id = ?
            /* driver-close-1: a COMPLETE nobody timed (late- / office-) is not a measurement (stop-settle.mjs). */
            AND ${timedEventSql('event_id')}`).bind(s.id).all();
      const at = (t) => {
        const row = evs.filter((e) => e.event_type === t)[0];
        return row ? (row.client_created_at || row.server_received_at) : null;
      };
      const parked = at('PARKED'), done = at('COMPLETE');
      const value = minutesBetween(parked, done);

      /* NOT FINISHED YET IS NOT AN OBSERVATION. Writing one now would freeze a
         sentinel that immutability then prevents anybody from correcting. */
      if (isPending(value)) continue;

      let snap = {};
      try { snap = JSON.parse(s.operational_snapshot_json || '{}') || {}; } catch { snap = {}; }
      const items = Array.isArray(snap.items) && snap.items.length ? snap.items
        : (snap.pkg ? [{ package: snap.pkg, quantity: 1 }] : []);
      const planned = items.length
        ? serviceMinutesForItems(items, snap.service, assumptions, std) : null;

      const environment = environmentOf({
        dataMode: evs[0] ? evs[0].data_mode : route.data_mode,
        preCutover: !!s.pre_cutover, cutoverAt: cut,
        observedAt: done || parked, routeStatus: route.status });

      const subject = [snap.pkg || (items[0] && items[0].package) || 'MIXED',
                       String(snap.service || '').toUpperCase() || 'STACKED'].join('/');

      const verdict = judge({ metric: 'SERVICE_MINUTES', value, planned, environment });
      written.push(await recordObservation(db, {
        metric: 'SERVICE_MINUTES', subject,
        driver_id: route.driver_id, route_id: route.id, route_stop_id: s.id,
        order_id: s.order_id, delivery_date: date,
        observed_value: Number.isFinite(value) ? value : -1,
        planned_value: planned, environment,
        quality: verdict.quality, quality_reason: verdict.reason,
        source_event_ids: evs.map((e) => e.event_id),
        observed_at: done || parked || nowIso()
      }));
    }

    /* ---- LOAD, and the SHIFT the loads bracket ---- */
    /* The durable end of the day, if somebody closed it. Read here so the
       shift block below never has to reach for a load event again. */
    const close = await dayCloseFor(db, route.id);
    const { results: loadEvents = [] } = await db.prepare(
      `SELECT id, load_index, event, note, honesty_flags, COALESCE(client_created_at, created_at) AS created_at
         FROM route_load_events
        WHERE route_id = ? ORDER BY COALESCE(client_created_at, created_at)`).bind(route.id).all();

    const byLoad = new Map();
    for (const e of loadEvents) {
      const k = Number(e.load_index) || 1;
      if (!byLoad.has(k)) byLoad.set(k, []);
      byLoad.get(k).push(e);
    }
    for (const [loadIndex, evs] of byLoad.entries()) {
      const at = (name) => {
        const row = evs.filter((e) => e.event === name).pop();
        return row ? row.created_at : null;
      };
      const value = minutesBetween(at('LOAD_STARTED'), at('LOAD_CONFIRMED'));
      if (isPending(value)) continue;   // the load is not finished yet
      const environment = environmentOf({
        dataMode: route.data_mode, preCutover: false, cutoverAt: cut,
        observedAt: at('LOAD_CONFIRMED'), routeStatus: route.status });
      /* A FLAGGED LOAD IS NOT LEARNED FROM (barn-checkin-1). Tapped away from the barn, with no location, or started and
         "ready" inside two minutes: the clock did not measure loading. Kept, quarantined, with the reason. */
      const flags = loadFlags(evs);
      const judged = judge({ metric: 'LOAD_MINUTES', value, environment });
      const verdict = flags.length && judged.quality === 'ELIGIBLE'
        ? { quality: 'QUARANTINED', reason: 'BARN TAP FLAGGED — ' + flags.join(', ') +
            ': the taps do not show where or how long the truck was loaded' }
        : judged;
      written.push(await recordObservation(db, {
        metric: 'LOAD_MINUTES', subject: 'BARN',
        driver_id: route.driver_id, route_id: route.id, load_index: loadIndex,
        delivery_date: date,
        observed_value: Number.isFinite(value) ? value : -1,
        planned_value: plannedLoadMinutes(loadIndex), environment,
        quality: verdict.quality, quality_reason: verdict.reason,
        source_event_ids: evs.map((e) => e.id),
        observed_at: at('LOAD_CONFIRMED') || nowIso()
      }));
    }

    /* THE PAID SHIFT, FROM ACTIONS DRIVERS ALREADY TAKE.
     *
     * HSF pays from arriving at the barn to getting back to it. Both ends are
     * already recorded and neither asks a driver for anything new: the first
     * LOAD_STARTED is him beginning to load, and the last RETURNED_TO_BARN is
     * the app's existing end-of-route action.
     *
     * If he never closed the route there is no end, and this produces nothing
     * rather than a number. An open shift is not a fourteen-hour shift, and
     * paying one as if it were is the exact error the bounds exist to stop. */
    /* A one-load day's GO writes a LOAD_STARTED at the departure (PL-2). The driver began loading before
       that, so it is not a shift start: such a day gives no shift reading, as before, rather than a short one. */
    const firstStart = loadEvents.filter((e) => e.event === 'LOAD_STARTED'
      && e.note !== GO_INFERRED_LOAD_NOTE)[0];

    /* WHERE THE END OF A PAID SHIFT IS ALLOWED TO COME FROM (5.0H.66).
     *
     * It used to be the last RETURNED_TO_BARN load event — and that event was
     * written by TAPPING "End route". A driver in the last customer's driveway,
     * thumbing through to see what was left, produced a barn arrival; the shift
     * was then paid to that moment. The nearest thing HSF had to a payroll
     * number was generated by a navigation.
     *
     * The authority is now the day-close row, which exists only because
     * somebody tapped FINISH DAY after confirming where the truck actually
     * ended up. `learnableReturnAt` returns null for anything reconstructed
     * afterwards, so Conrad closing 5 September on 6 September contributes a
     * preserved fact and NOT a twenty-eight-hour Saturday.
     *
     * A HANDOFF ENDS A SHIFT AND IS NOT A BARN RETURN. Both close a day, so
     * both are eligible here; only the barn ever writes RETURNED_TO_BARN, so a
     * handoff can never train a barn arrival anywhere. */
    const endAt = learnableReturnAt(close);
    const shift = minutesBetween(firstStart && firstStart.created_at, endAt);
    /* A DAY WITH NO END IS NOT A SHIFT OBSERVATION YET. It used to be written
       as a quarantined -1 the first time anything derived that date, which is
       precisely the row that could never afterwards become the real one. A day
       nobody ever closes simply has no shift observation, which is the truth. */
    if (firstStart && !isPending(shift)) {
      const environment = environmentOf({
        dataMode: route.data_mode, preCutover: false, cutoverAt: cut,
        observedAt: endAt, routeStatus: route.status });
      /* barn-checkin-1: a shift that starts at a load tap made away from the barn (or with no location) starts at a
         time nobody can stand behind. */
      const startFlags = String(firstStart.honesty_flags || '').split(',').filter((f) => f === 'OFF_SITE' || f === 'NO_LOCATION');
      const verdict = endAt && startFlags.length
        ? { quality: 'QUARANTINED', reason: 'BARN TAP FLAGGED — the first LOAD STARTED was ' + startFlags.join(', ') }
        : endAt
        ? judge({ metric: 'SHIFT_MINUTES', value: shift, environment })
        : { quality: 'QUARANTINED',
            reason: close
              ? 'TIME NEEDS REVIEW — this day was closed on ' +
                String(close.closed_at).slice(0, 10) + ', after the day it describes. ' +
                'A later tidy-up is a real confirmation and not a Saturday return time.'
              : 'TIME NEEDS REVIEW — nobody closed this day, so there is no end to it. ' +
                'An unclosed shift is not a long shift.' };
      written.push(await recordObservation(db, {
        metric: 'SHIFT_MINUTES', subject: 'DAY',
        driver_id: route.driver_id, route_id: route.id, delivery_date: date,
        observed_value: Number.isFinite(shift) ? shift : -1,
        planned_value: plannedShiftMinutes(), environment,
        quality: verdict.quality, quality_reason: verdict.reason,
        source_event_ids: [firstStart.id].filter(Boolean),
        observed_at: endAt || firstStart.created_at
      }));
    }
  }
  return written;
}

/* --------------------------------------------------------------------- GET */
export const onRequestGet = handler(async (context) => {
  const { denied, db } = await requireOperator(context);
  if (denied) return denied;

  const url = new URL(context.request.url);
  const date = url.searchParams.get('date');
  let derived = 0;
  if (date) derived = (await deriveDay(db, date)).length;

  const { results: obs = [] } = await db.prepare(
    `SELECT * FROM learning_observations ORDER BY delivery_date DESC, created_at DESC LIMIT 500`
  ).all();

  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();

  /* One recommendation per thing that could be recommended, built only from
     eligible evidence and reported with everything needed to disbelieve it. */
  const bySubject = new Map();
  for (const o of obs) {
    const key = o.metric + '|' + (o.subject || '');
    if (!bySubject.has(key)) bySubject.set(key, []);
    bySubject.get(key).push(o);
  }

  const recommendations = [];
  for (const [key, rows] of bySubject.entries()) {
    const [metric, subject] = key.split('|');
    const current = metric === 'SERVICE_MINUTES'
      ? (assumptions.serviceMinutesByPackage[String(subject).split('/')[0]] ?? null)
      : null;
    const rec = buildRecommendation({ metric, subject, currentValue: current, observations: rows });
    recommendations.push(rec);
  }

  const totals = summarise(obs);
  /* PIECES PER PACKAGE, BY WOOD (wood-at-barn-1): the stacking counts the drivers already send, averaged per
     Junior / Sophomore / Freshman in each wood. Read-only, like everything here: it never changes a standard. */
  const woodPieces = await woodPiecesSummary(db).catch(() => null);
  /* AT THE BARN (barn-checkin-1): for a date, each driver's told barn time, check-in, honest arrival, minutes late, load
     minutes and flags. Read-only. */
  const barn = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? await barnDay(db, date).catch(() => null) : null;
  return ok({
    derived_now: derived,
    ...(barn ? { barn_checkins: barn } : {}),
    wood_pieces: woodPieces,
    observations: obs.map((o) => ({
      id: o.id, metric: o.metric, subject: o.subject, delivery_date: o.delivery_date,
      driver_id: o.driver_id, observed_value: o.observed_value, planned_value: o.planned_value,
      environment: o.environment, quality: o.quality, quality_reason: o.quality_reason,
      reviewed_at: o.reviewed_at, review_outcome: o.review_outcome,
      source_event_ids: o.source_event_ids
    })),
    totals,
    recommendations,
    /* Said plainly, because it is the single most important property of this
       whole surface and it should not have to be inferred. */
    automatic_standard_retuning: false,
    note: 'Nothing on this screen has changed anything. A standard moves only when ' +
          'somebody accepts a recommendation, and that writes a new revision.'
  });
});

/* -------------------------------------------------------------------- POST */
export const onRequestPost = handler(async (context) => {
  const { denied, db, actorId } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  const action = String(body.action || '').toUpperCase();
  const ts = nowIso();

  if (action === 'DERIVE') {
    const date = String(body.date || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return badRequest('A delivery date is required.');
    const written = await deriveDay(db, date);
    return ok({ derived: written.length, date });
  }

  /* A driver answering a question about his own stop. One tap, and only ever
     asked about something already quarantined. */
  if (action === 'REVIEW') {
    const id = String(body.observation_id || '').trim();
    const outcome = String(body.outcome || '').toUpperCase();
    if (!['CONFIRMED_REAL', 'FORGOT_TO_FINISH', 'UNCLEAR'].includes(outcome)) {
      return badRequest('Outcome must be CONFIRMED_REAL, FORGOT_TO_FINISH or UNCLEAR.');
    }
    const row = await db.prepare(`SELECT * FROM learning_observations WHERE id = ?`).bind(id).first();
    if (!row) return notFound('No such observation.');

    /* CONFIRMED_REAL is the only answer that can un-quarantine anything, and it
       still cannot rescue something structurally excluded. "I forgot" leaves it
       quarantined forever, which is correct: the work happened, the timing did
       not measure it. */
    const quality = (outcome === 'CONFIRMED_REAL' && row.environment === 'PRODUCTION')
      ? 'ELIGIBLE' : row.quality;
    const reason = outcome === 'FORGOT_TO_FINISH'
      ? 'DRIVER SAYS THE TIMING IS WRONG — the delivery happened, the clock did not measure it'
      : (outcome === 'CONFIRMED_REAL' ? 'DRIVER CONFIRMS THIS REALLY TOOK THAT LONG'
                                      : row.quality_reason);
    await db.prepare(
      `UPDATE learning_observations
          SET quality = ?, quality_reason = ?, reviewed_at = ?, reviewed_by = ?, review_outcome = ?
        WHERE id = ?`
    ).bind(quality, reason, ts, String(body.reviewed_by || actorId || 'DRIVER'), outcome, id).run();
    await audit(db, { actorType: 'OPERATOR', actorId, action: 'LEARNING_OBSERVATION_REVIEWED',
      entityType: 'learning_observation', entityId: id,
      before: { quality: row.quality }, after: { quality, outcome } });
    return ok({ id, quality, outcome });
  }

  if (action === 'ACCEPT' || action === 'KEEP') {
    const metric = String(body.metric || '').toUpperCase();
    const subject = String(body.subject || '');
    const value = Number(body.recommended_value);
    if (!metric || !subject) return badRequest('Which recommendation?');

    const { results: rows = [] } = await db.prepare(
      `SELECT * FROM learning_observations WHERE metric = ? AND subject = ?`
    ).bind(metric, subject).all();
    const s = summarise(rows);
    if (s.sample_size < MIN_SAMPLE) {
      return badRequest('Only ' + s.sample_size + ' clean observation(s). ' +
        MIN_SAMPLE + ' are needed before a standard can move on this evidence.');
    }

    const id = newId('rec');
    await db.prepare(
      `INSERT INTO standards_recommendations
         (id, metric, subject, current_value, recommended_value, sample_size, median_actual,
          mad, quarantined_count, excluded_count, date_from, date_to, confidence,
          status, decided_at, decided_by, basis, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(id, metric, subject, Number.isFinite(Number(body.current_value)) ? Number(body.current_value) : null,
      value, s.sample_size, s.median_actual, s.mad, s.quarantined_count, s.excluded_count,
      s.date_from, s.date_to, s.confidence,
      action === 'ACCEPT' ? 'ACCEPTED' : 'KEPT', ts, actorId || 'OPERATOR',
      String(body.basis || ''), ts).run();

    await audit(db, { actorType: 'OPERATOR', actorId,
      action: action === 'ACCEPT' ? 'STANDARD_RECOMMENDATION_ACCEPTED'
                                  : 'STANDARD_RECOMMENDATION_DECLINED',
      entityType: 'standards_recommendation', entityId: id,
      before: { current: body.current_value }, after: { recommended: value, sample: s.sample_size } });

    return ok({ id, status: action === 'ACCEPT' ? 'ACCEPTED' : 'KEPT',
      sample_size: s.sample_size, median_actual: s.median_actual,
      note: action === 'ACCEPT'
        ? 'Recorded. Applying it to the live standards is the separate, audited ' +
          'standards change — this does not silently edit them.'
        : 'Recorded. Nothing changed.' });
  }

  return badRequest('Unknown action.');
});
