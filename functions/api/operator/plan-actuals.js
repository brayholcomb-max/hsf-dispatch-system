/* /api/operator/plan-actuals — what was predicted, next to what happened.

   Pass 5.0H.18, Part 4. The system now plans a Saturday out loud: this stop
   takes 55 minutes, that truck holds four Juniors, this day needs two loads.
   Every one of those is a MODEL, and until this endpoint nothing ever put a
   model next to the stopwatch. A service time that is twenty minutes wrong
   looks exactly as authoritative on the Operator's screen as one that is right,
   and the day it is wrong is the day three customers get a promise nobody can
   keep.

   THE RULE, and it is the whole point of doing this carefully:

     OBSERVING NEVER REWRITES THE STANDARD. Nothing here changes
     `standards`, and nothing here changes `trucks.capacity_juniors`. Those are
     changed by a person, deliberately, with a note, because a system that
     quietly retunes itself from four Saturdays of data will eventually retune
     itself from four unusual Saturdays and nobody will be able to say when it
     started lying. What this produces is EVIDENCE a person reads before
     deciding — with the sample size attached, so a suggestion resting on two
     observations says so.

   A second rule, which is why the reads and the writes are separate:

     A MEASUREMENT IS RECORDED ONCE. `plan_actuals` is append-only with a unique
     write key per (date, scope, subject, metric). Re-running the recording for
     a day is a no-op rather than a second opinion.

     GET  ?date=YYYY-MM-DD              → the comparison, computed live
     GET  ?driver_id=…&metric=…         → recorded history for that driver
     POST { date, write: true }         → record the day's comparison as evidence */

import { loadEventRouteSql, loadEventDaySql } from '../../_lib/day-association.mjs';
import { handler, ok, badRequest, requireDb, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso } from '../../_lib/db.mjs';
import { getActiveStandards } from '../../_lib/standards.mjs';
import { defaultAssumptions, serviceMinutesForItems, juniorEquivalent }
  from '../../_lib/optimizer/adapter.mjs';
import { trucksByDriver, capacityOf } from '../../_lib/trucks.mjs';
import { timedEventSql } from '../../_lib/stop-settle.mjs';
import { loadFlags, barnDay } from '../../_lib/barn-checkin.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const round1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);

/* Minutes between two ISO stamps, or null. Null means NOT MEASURED, which is a
   different fact from zero and is kept as a different value all the way out. */
function minutesBetween(a, b) {
  if (!a || !b) return null;
  const t0 = Date.parse(a), t1 = Date.parse(b);
  if (!isFinite(t0) || !isFinite(t1)) return null;
  const m = (t1 - t0) / 60000;
  return m >= 0 ? Math.round(m * 10) / 10 : null;
}

/* The comparison for one date, computed from what is on the day right now. */
async function compare(db, date, { withBarn = true } = {}) {
  const std = await getActiveStandards(db);
  const assumptions = defaultAssumptions();

  const { results: stops = [] } = await db.prepare(
    `SELECT s.id, s.order_id, s.status, s.load_index, s.load_je, s.stop_sequence,
            s.operational_snapshot_json, s.standards_rev,
            r.id AS route_id, r.driver_id, r.route_date, r.load_count, r.capacity_je,
            d.display_name AS driver_name
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = r.driver_id
      WHERE r.route_date = ? AND r.status = 'APPROVED'
      ORDER BY r.driver_id, s.stop_sequence`
  ).bind(date).all();

  const stopIds = stops.map((s) => s.id);
  const eventsByStop = new Map();
  if (stopIds.length) {
    const q = stopIds.map(() => '?').join(',');
    const { results: evs = [] } = await db.prepare(
      `SELECT route_stop_id, event_type, client_created_at, server_received_at
         FROM completion_events
        WHERE route_stop_id IN (${q})
          /* driver-close-1: a COMPLETE nobody timed (late- / office-) is not a measurement (stop-settle.mjs). */
          AND ${timedEventSql('event_id')}
        ORDER BY COALESCE(client_created_at, server_received_at) ASC`
    ).bind(...stopIds).all();
    for (const e of evs) {
      if (!eventsByStop.has(e.route_stop_id)) eventsByStop.set(e.route_stop_id, []);
      eventsByStop.get(e.route_stop_id).push(e);
    }
  }

  const { results: loadEvents = [] } = await db.prepare(
    `SELECT ${loadEventRouteSql('le')} AS route_id, le.driver_id, le.load_index, le.event,
            COALESCE(le.client_created_at, le.created_at) AS created_at, le.planned_je, le.note, le.honesty_flags
       FROM route_load_events le WHERE ${loadEventDaySql('le')} = ?
      ORDER BY COALESCE(le.client_created_at, le.created_at) ASC`
  ).bind(date).all();

  const truckByDriver = await trucksByDriver(db, { date });

  /* ---- PER STOP: planned service minutes against the driveway clock ---- */
  const stopRows = [];
  for (const s of stops) {
    let snap = {};
    try { snap = JSON.parse(s.operational_snapshot_json || '{}') || {}; } catch { snap = {}; }
    const items = Array.isArray(snap.items) && snap.items.length
      ? snap.items
      : (snap.pkg ? [{ package: snap.pkg, quantity: 1 }] : []);

    /* PREDICTED AGAINST THE STANDARDS THE DAY WAS PLANNED WITH (5.0H.19).

       This used the ACTIVE standards. Change a package's piece count after a
       Saturday is approved but before its evidence is recorded, and the
       "planned" figure silently becomes a prediction nobody ever made — then
       gets written into an append-only evidence table as though it had been.
       The stop carries the revision it was frozen at; the comparison uses it,
       and says which revision it used. */
    const stopRev = Number(s.standards_rev) || std.rev;
    const planned = items.length
      ? serviceMinutesForItems(items, snap.service, assumptions, std)
      : null;
    const revMatches = stopRev === std.rev;

    const evs = eventsByStop.get(s.id) || [];
    const at = (type) => {
      const row = evs.filter((e) => e.event_type === type)[0];
      return row ? (row.client_created_at || row.server_received_at) : null;
    };
    /* PARKED to COMPLETE is the time in the driveway — which is what the
       service-time model claims to predict. Arriving is not the same event as
       starting, and using the first event of any kind would quietly include
       driving time in a service figure. */
    const actual = minutesBetween(at('PARKED'), at('COMPLETE'));

    stopRows.push({
      scope: 'STOP',
      route_stop_id: s.id,
      order_id: s.order_id,
      route_id: s.route_id,
      driver_id: s.driver_id,
      driver_name: s.driver_name || '',
      customer_name: snap.name || '',
      stop_sequence: Number(s.stop_sequence),
      status: s.status,
      items_summary: snap.items_summary || snap.pkg || '',
      service: snap.service || '',
      metric: 'SERVICE_MINUTES',
      planned: planned,
      actual: actual,
      difference: (planned === null || actual === null) ? null : round1(actual - planned),
      planned_basis: 'Per-stop arrival overhead ' + assumptions.arrivalOverheadMinutes +
        ' min plus per-line handling, standards rev ' + stopRev +
        (revMatches ? ''
          : ' — NOTE: the standards have moved to rev ' + std.rev + ' since this ' +
            'day was planned, so this baseline is approximate'),
      standards_rev_current: std.rev,
      standards_rev_matches: revMatches,
      actual_basis: actual === null
        ? 'NOT MEASURED — this stop has no PARKED and COMPLETE pair recorded.'
        : 'PARKED to COMPLETE on the driver\'s phone',
      standards_rev: Number(s.standards_rev) || std.rev
    });
  }

  /* ---- PER LOAD: planned junior-equivalents, and how long the load took ---- */
  const loadRows = [];
  const byRouteLoad = new Map();
  for (const ev of loadEvents) {
    const key = ev.route_id + '|' + ev.load_index;
    if (!byRouteLoad.has(key)) byRouteLoad.set(key, []);
    byRouteLoad.get(key).push(ev);
  }
  for (const [key, evs] of byRouteLoad.entries()) {
    const [routeId, loadIndexRaw] = key.split('|');
    const loadIndex = Number(loadIndexRaw);
    const anyStop = stops.find((s) => s.route_id === routeId);
    const at = (name) => {
      const row = evs.filter((e) => e.event === name).pop();
      return row ? row.created_at : null;
    };
    /* Loading is LOAD_STARTED to LOAD_CONFIRMED: the time spent at the barn
       putting wood on the truck. Nothing predicts it yet, which is exactly why
       it is recorded — a first measurement of something the model does not
       cover is more useful than a comparison against a number nobody set. */
    const loadMinutes = minutesBetween(at('LOAD_STARTED'), at('LOAD_CONFIRMED'));
    /* barn-checkin-1: tapped away from the barn, with no location, or started and ready inside two minutes. Shown, and
       never recorded as evidence (recordView). */
    const flags = loadFlags(evs);
    const plannedJe = evs.length && evs[0].planned_je !== null
      ? Number(evs[0].planned_je) : null;
    const actualJe = stops
      .filter((s) => s.route_id === routeId && Number(s.load_index) === loadIndex)
      .reduce((n, s) => n + (Number(s.load_je) || 0), 0);

    loadRows.push({
      scope: 'LOAD',
      route_id: routeId,
      driver_id: anyStop ? anyStop.driver_id : (evs[0] && evs[0].driver_id) || null,
      driver_name: anyStop ? (anyStop.driver_name || '') : '',
      load_index: loadIndex,
      metric: 'LOAD_MINUTES',
      planned: null,
      actual: loadMinutes,
      difference: null,
      planned_basis: 'NOT PREDICTED — the planner does not model barn loading time. ' +
        'These measurements are the evidence for setting that number the first time.',
      actual_basis: loadMinutes === null
        ? 'NOT MEASURED — this load has no start-to-confirm pair recorded.'
        : 'LOAD_STARTED to LOAD_CONFIRMED on the driver\'s phone',
      flags,
      learnable: flags.length === 0,
      planned_je: plannedJe === null ? round1(actualJe) : round1(plannedJe),
      capacity_je: anyStop && anyStop.capacity_je !== null
        ? Number(anyStop.capacity_je) : null
    });
  }

  /* ---- PER DRIVER: the day, and whether the truck was the constraint ---- */
  const dayRows = [];
  const driverIds = [...new Set(stops.map((s) => s.driver_id))];
  for (const driverId of driverIds) {
    const mine = stops.filter((s) => s.driver_id === driverId);
    const myStopRows = stopRows.filter((r) => r.driver_id === driverId);
    const plannedTotal = myStopRows.reduce(
      (n, r) => n + (r.planned === null ? 0 : r.planned), 0);
    const measured = myStopRows.filter((r) => r.actual !== null);
    const actualTotal = measured.reduce((n, r) => n + r.actual, 0);

    const liveCapacity = capacityOf(truckByDriver.get(driverId) || null);
    const bandedCapacity = mine[0] && mine[0].capacity_je !== null
      ? Number(mine[0].capacity_je) : null;
    const dayJe = mine.reduce((n, s) => n + (Number(s.load_je) || 0), 0);

    dayRows.push({
      scope: 'DAY',
      driver_id: driverId,
      driver_name: (mine[0] && mine[0].driver_name) || '',
      route_id: mine[0] ? mine[0].route_id : null,
      metric: 'DAY_MINUTES',
      stops: mine.length,
      stops_measured: measured.length,
      planned: round1(plannedTotal),
      /* Only the stops that were actually measured, and the count is reported
         beside it. A day total that silently mixed measured and unmeasured
         stops would read as a full day and be short by however many stops
         nobody timed. */
      actual: measured.length ? round1(actualTotal) : null,
      difference: measured.length
        ? round1(actualTotal - measured.reduce((n, r) => n + (r.planned || 0), 0))
        : null,
      planned_basis: 'Sum of the per-stop service model for the ' + mine.length + ' stop(s)',
      actual_basis: measured.length
        ? 'Sum of PARKED-to-COMPLETE for the ' + measured.length + ' stop(s) that were timed'
        : 'NOT MEASURED — no stop on this day has a timed pair.',
      load_count: mine[0] && mine[0].load_count !== null ? Number(mine[0].load_count) : 1,
      day_junior_equivalents: round1(dayJe),
      capacity_je: bandedCapacity,
      capacity_now: liveCapacity
    });
  }

  /* ---- WHAT A PERSON SHOULD LOOK AT, with the sample size attached ---- */
  const suggestions = [];
  const byPackage = new Map();
  for (const r of stopRows) {
    if (r.planned === null || r.actual === null) continue;
    const key = r.items_summary || 'UNLABELLED';
    if (!byPackage.has(key)) byPackage.set(key, []);
    byPackage.get(key).push(r);
  }
  for (const [label, rows] of byPackage.entries()) {
    const n = rows.length;
    const avgPlanned = rows.reduce((a, r) => a + r.planned, 0) / n;
    const avgActual = rows.reduce((a, r) => a + r.actual, 0) / n;
    const drift = avgActual - avgPlanned;
    suggestions.push({
      about: 'SERVICE_MINUTES',
      subject: label,
      observations: n,
      average_planned: round1(avgPlanned),
      average_actual: round1(avgActual),
      average_difference: round1(drift),
      /* THE SAMPLE SIZE IS PART OF THE FINDING, not a footnote. */
      enough_to_act_on: n >= assumptions.serviceLearningMinSample,
      what_it_means: n < assumptions.serviceLearningMinSample
        ? n + ' observation(s) — too few to change anything. ' +
          assumptions.serviceLearningMinSample + ' is the point at which this is worth reading.'
        : (Math.abs(drift) < 5
            ? 'The model matches what happens, across ' + n + ' observations.'
            : 'The model is ' + Math.abs(round1(drift)) + ' minutes ' +
              (drift > 0 ? 'OPTIMISTIC' : 'PESSIMISTIC') + ' across ' + n +
              ' observations.'),
      /* No automatic change, and the payload says so rather than a caption. */
      action: 'Nothing here changes the standards. If you agree with it, change ' +
        'the service time yourself in STANDARDS, with a note saying why.'
    });
  }

  return {
    date,
    standards_rev: std.rev,
    /* AT THE BARN (barn-checkin-1): per driver, the told barn time, the check-in and where the phone was, the arrival HSF
       stands behind, minutes late, minutes at the barn before the truck left, each load's flags. */
    ...(withBarn ? { barn: await barnDay(db, date).catch(() => []) } : {}),
    stops: stopRows,
    loads: loadRows,
    days: dayRows,
    suggestions: suggestions.sort((a, b) => b.observations - a.observations),
    /* Stated in the payload so no screen, export or downstream reader can
       present this as a system that tunes itself. */
    discipline: 'These are observations. Nothing in this system changes a ' +
      'standard, a price or a truck capacity from them. A person makes that ' +
      'change, deliberately, with a note.'
  };
}

/* RECORD A COMPARISON AS EVIDENCE. `keep(row)` chooses which rows to write (all of them for the Operator's POST). Returns how
   many rows were considered. The write key is the identity of the measurement, not of the request, so recording a day twice
   records it once. */
async function recordView(db, date, view, keep = () => true) {
  const ts = nowIso();
  const statements = [];
  let queued = 0;

  const push = (row, key, extra = {}) => {
    if (row.planned === null && row.actual === null) return;   // records nothing
    if (row.scope === 'LOAD' && Array.isArray(row.flags) && row.flags.length) return;   // barn-checkin-1: not evidence
    if (!keep(row)) return;
    queued += 1;
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO plan_actuals
         (id, delivery_date, route_id, driver_id, scope, route_stop_id, order_id,
          load_index, metric, planned, actual, planned_basis, actual_basis,
          standards_rev, capacity_je, note, write_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(newId('pa'), date, row.route_id || null, row.driver_id || null, row.scope,
      row.route_stop_id || null, row.order_id || null,
      row.load_index === undefined ? null : row.load_index,
      row.metric, row.planned, row.actual, row.planned_basis, row.actual_basis,
      row.standards_rev === undefined ? view.standards_rev : row.standards_rev,
      extra.capacity_je === undefined ? (row.capacity_je ?? null) : extra.capacity_je,
      extra.note || null, key, ts));
  };

  for (const r of view.stops) push(r, 'pa_' + date + '_STOP_' + r.route_stop_id + '_' + r.metric);
  for (const r of view.loads) push(r, 'pa_' + date + '_LOAD_' + r.route_id + '_' + r.load_index + '_' + r.metric);
  for (const r of view.days) push(r, 'pa_' + date + '_DAY_' + r.driver_id + '_' + r.metric);

  if (statements.length) await db.batch(statements);
  return queued;
}

/* PLANNED AGAINST ACTUAL IS RECORDED WHEN A DAY CLOSES (driver-stats-1, owner 2026-10-20: the app records its statistics by
   itself). `plan_actuals` was only ever written when somebody POSTed a date here, so production held none. FINISH DAY now
   records the closing driver's own route, from the events his phone already sent: nothing new is asked of him.

   ONLY WHAT IS FINISHED. The table is append-only and its write key makes the first row final, so a row written too early
   could never get its actual (the 5.0H.71 sentinel). A stop is written only when it is COMPLETE or CANCELED; a load only when
   it was measured; the day row only when every stop on the route is finished. Another driver still on the road is not touched. */
export async function recordRouteActuals(db, routeId) {
  const route = await db.prepare(`SELECT id, route_date, driver_id FROM routes WHERE id = ?`).bind(String(routeId)).first();
  if (!route) return { recorded: 0 };
  const view = await compare(db, route.route_date, { withBarn: false });
  const mine = view.stops.filter((r) => r.route_id === route.id);
  const finished = (st) => ['COMPLETE', 'CANCELED'].includes(String(st || '').toUpperCase());
  const allDone = mine.length > 0 && mine.every((r) => finished(r.status));
  const keep = (row) => {
    if (row.scope === 'STOP') return row.route_id === route.id && finished(row.status);
    if (row.scope === 'LOAD') return row.route_id === route.id && row.actual !== null;
    if (row.scope === 'DAY') return row.driver_id === route.driver_id && row.route_id === route.id && allDone;
    return false;
  };
  return { recorded: await recordView(db, route.route_date, view, keep) };
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const url = new URL(context.request.url);

  /* Recorded history, for a driver or a metric across days. */
  const driverId = String(url.searchParams.get('driver_id') || '').trim();
  const metric = String(url.searchParams.get('metric') || '').trim().toUpperCase();
  if (driverId || metric) {
    const where = [];
    const binds = [];
    if (driverId) { where.push('driver_id = ?'); binds.push(driverId); }
    if (metric) { where.push('metric = ?'); binds.push(metric); }
    const { results: rows = [] } = await db.prepare(
      `SELECT * FROM plan_actuals${where.length ? ' WHERE ' + where.join(' AND ') : ''}
        ORDER BY delivery_date DESC, created_at DESC LIMIT 500`
    ).bind(...binds).all();
    return ok({
      recorded: rows,
      count: rows.length,
      discipline: 'Recorded evidence only. Nothing reads these rows back into a plan.'
    });
  }

  const date = String(url.searchParams.get('date') || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date must be YYYY-MM-DD');
  return ok(await compare(db, date));
});

export const onRequestPost = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date must be YYYY-MM-DD');

  const view = await compare(db, date);
  const queued = await recordView(db, date, view);

  const after = await db.prepare(
    `SELECT COUNT(*) AS n FROM plan_actuals WHERE delivery_date = ?`
  ).bind(date).first();

  return ok({
    recorded_for: date,
    considered: queued,
    rows_on_file: after ? Number(after.n) : 0,
    note: 'Recorded as evidence. Nothing was changed: no standard, no price, ' +
      'and no truck capacity. Re-recording the same day adds nothing.',
    discipline: view.discipline
  });
});
