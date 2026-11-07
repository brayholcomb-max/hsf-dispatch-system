/* WHAT IF? A READ-ONLY PLAN OF A CHANGED DAY (no-idle-1, owner 2026-11-07).
 *
 * "Can Conrad start at 7:00?" could not be answered on 11/7 without test writes: a REPAIR re-plan keeps the approved
 * times, and the only way to see a different start was to change his availability for real. This plans the day with
 * the changes held in memory and writes NOTHING (every write statement any reader issues is swallowed by readOnlyDb,
 * and counted, so a test can prove none ran):
 *
 *   DRIVER_HOURS   { driver_id, start?: 'HH:MM', end?: 'HH:MM', end_is_hard?: true }   his hours for this answer
 *   ADD_DRIVER     { driver_id, start?, end?, end_is_hard? }   a driver who has not said yes (his own day truck)
 *   REMOVE_DRIVER  { driver_id }
 *   MOVE_STOP      { order_id, to_driver_id }    "who delivers it", as a pin for this answer only
 *   ADD_ORDER      { order_id, to_driver_id? }   an order from another day (or none) planned on this one
 *   REMOVE_ORDER   { order_id }
 *
 * The answer is the same planner, the same pins, the same hard rules (a driver's stated end incl. the drive back, one
 * worker per order, referrals to the referrer, the wood and the measured stop times): new times per driver, each
 * driver's limit check, idle minutes and waits, who is left out and why, and the difference against the APPROVED day
 * (or, before the day is sent, against today's plan with no change). A change the planner cannot keep is refused in
 * words (a pin it could not keep says why: route-pins NOT_KEPT carries the physical reason). */
import { loadInputs, dayTravelMatrix, decorateOrders } from './day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions, searchMeter } from './optimizer/adapter.mjs';
import { judgeOrders, OBJECTIVE } from './priority.mjs';
import { commitmentInterval } from './commitments.mjs';
import { loadRoutePins, pinsForOrders, planWithPins, PIN_DRIVER } from './route-pins.mjs';
import { applyReferralPins } from './referral-pins.mjs';
import { effectiveWindow } from './effective-window.mjs';
import { durationWords } from './optimizer/idle-report.mjs';

export const WHAT_IF_KINDS = Object.freeze(['DRIVER_HOURS', 'ADD_DRIVER', 'REMOVE_DRIVER', 'MOVE_STOP', 'ADD_ORDER', 'REMOVE_ORDER']);
export const MAX_WHAT_IF_CHANGES = 12;
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const WRITE = /^\s*(insert|update|delete|replace|create|drop|alter)\b/i;

/* A binding that reads the database and never writes it. Writes are answered as if they ran and changed nothing. */
export function readOnlyDb(db) {
  const blocked = [];
  const fake = (sql) => {
    const st = { __blocked: true, __sql: sql, bind: () => st,
      run: async () => { blocked.push(String(sql).trim().slice(0, 60)); return { success: true, meta: { changes: 0 } }; },
      all: async () => { blocked.push(String(sql).trim().slice(0, 60)); return { success: true, results: [] }; },
      first: async () => { blocked.push(String(sql).trim().slice(0, 60)); return null; } };
    return st;
  };
  return {
    prepare: (sql) => (WRITE.test(String(sql)) ? fake(sql) : db.prepare(sql)),
    batch: async (stmts) => {
      const real = (stmts || []).filter((s) => !(s && s.__blocked));
      for (const s of stmts || []) if (s && s.__blocked) blocked.push(String(s.__sql).trim().slice(0, 60));
      if (!real.length) return [];
      return db.batch(real);
    },
    exec: async (sql) => { blocked.push(String(sql).trim().slice(0, 60)); return { count: 0 }; },
    blocked
  };
}

const clockToMin = (t) => {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim());
  if (!m) return null;
  return (Number(m[1]) % 12 + (m[3].toUpperCase() === 'PM' ? 12 : 0)) * 60 + Number(m[2]);
};
const clock = (m) => {
  if (!Number.isFinite(m)) return null;
  const t = Math.round(m), h = Math.floor(t / 60) % 24, mm = ((t % 60) + 60) % 60;
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};
const hhmmToMin = (s) => { const m = HHMM.exec(String(s || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
const first = (n) => String(n || 'The driver').trim().split(/\s+/)[0];

/* The approved day as sent: who carries whom, and when. Null before anything is sent. */
async function approvedDay(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT r.id AS route_id, r.driver_id, r.version, r.planned_schedule_json, d.display_name,
            s.order_id, s.stop_sequence, s.planned_arrival_min, s.planned_departure_min, s.status, o.customer_name
       FROM routes r JOIN route_stops s ON s.route_id = r.id
       LEFT JOIN drivers d ON d.id = r.driver_id LEFT JOIN orders o ON o.id = s.order_id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND r.practice_session_id IS NULL AND s.status != 'CANCELED'
      ORDER BY r.driver_id, s.stop_sequence`).bind(date).all().catch(() => ({ results: [] }));
  if (!results.length) return null;
  const by = new Map();
  for (const r of results) {
    if (!by.has(r.driver_id)) {
      let sched = {};
      try { sched = JSON.parse(r.planned_schedule_json || '{}') || {}; } catch { sched = {}; }
      by.set(r.driver_id, { driver_id: r.driver_id, driver_name: r.display_name, route_id: r.route_id, version: r.version,
        starts_at_barn: sched.starts_at_barn || null, finishes: sched.finishes || null,
        paid_minutes: sched.paid_minutes ?? null, stops: [] });
    }
    by.get(r.driver_id).stops.push({ order_id: r.order_id, customer_name: r.customer_name, status: r.status,
      planned_arrival_min: r.planned_arrival_min == null ? null : Number(r.planned_arrival_min),
      planned_departure_min: r.planned_departure_min == null ? null : Number(r.planned_departure_min) });
  }
  const assignments = [...by.values()];
  return { assignments, objective: { paid_minutes: assignments.every((a) => Number.isFinite(Number(a.paid_minutes)))
    ? assignments.reduce((n, a) => n + Number(a.paid_minutes), 0) : null } };
}

/* One plan of the day from these facts: the planner's own pins, referrals and hard rules. */
async function planFrom(db, env, date, inputs, { orders, planDrivers, availability, pinOverrides = [], meter }) {
  const judgements = await judgeOrders(db, orders, date, commitmentInterval);
  const matrix = await dayTravelMatrix(env, db, orders).catch(() => null);
  let pins = pinsForOrders(await loadRoutePins(db, date), orders.map((o) => o.id));
  pins = pins.filter((p) => !pinOverrides.some((k) => String(k.order_id) === String(p.order_id))).concat(pinOverrides);
  const ownerOutBy = (inputs.crew && inputs.crew.intent && inputs.crew.intent.owner_out_by) || null;
  const build = (extra) => buildOptInput({ orders, drivers: planDrivers, trucks: inputs.trucks, availability,
    standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions(inputs.assumptionOverrides), matrix, judgements, objective: OBJECTIVE.SERVE_ALL,
    ownerOutBy, ...(extra || {}) });
  const recommend = (inp) => recommendPlan(inp, { judgements, meter });
  const referral = await applyReferralPins(db, date, { inputs: { ...inputs, orders, planDrivers, availability }, pins,
    build, recommend }).catch(() => ({ pins, notes: [] }));
  const r = planWithPins({ build, recommend, pins: referral.pins });
  return { plan: r.plan, pins: r, referralNotes: referral.notes || [] };
}

/* Each driver's limit, judged on the plan: his stated end (hard, the drive back included) or his estimate (soft). */
function limitsOf(plan, availability, drivers) {
  return (plan.assignments || []).map((a) => {
    const row = (availability || []).find((x) => String(x.driver_id) === String(a.driver_id)) || null;
    const w = effectiveWindow(row);
    const fin = clockToMin(a.finishes);
    const start = clockToMin(a.starts_at_barn);
    const name = (drivers.find((d) => String(d.id) === String(a.driver_id)) || {}).display_name || a.driver_name;
    const endMin = w.end_min;
    const ok = !(w.end_is_hard && Number.isFinite(endMin) && Number.isFinite(fin) && fin > endMin);
    return { driver_id: a.driver_id, driver_name: name, starts_at_barn: a.starts_at_barn || null, finishes: a.finishes || null,
      start_min: w.start_min, end_min: endMin, end_is_hard: !!w.end_is_hard, finishes_min: fin, starts_min: start, ok,
      says: !Number.isFinite(endMin) ? first(name) + ' gave no end; done about ' + (a.finishes || '?') + ' (back at the barn).'
        : w.end_is_hard
          ? (ok ? first(name) + ' is back at the barn about ' + a.finishes + ', inside the ' + clock(endMin) + ' he has to finish by.'
            : first(name) + ' would run to ' + a.finishes + ', past the ' + clock(endMin) + ' he said.')
          : first(name) + ' is done about ' + a.finishes + (Number.isFinite(fin) && fin > endMin ? ', past the ' + clock(endMin) +
            ' he expected (an estimate, not a limit).' : ', inside the ' + clock(endMin) + ' he expected.') };
  });
}

/* The difference between two days: who moved, whose times moved, who is new, who is out, and the money and waiting. */
export function diffDays(before, after) {
  const was = new Map(), now = new Map();
  for (const a of ((before && before.assignments) || [])) for (const st of (a.stops || [])) {
    was.set(String(st.order_id), { driver_id: a.driver_id, driver_name: a.driver_name, customer_name: st.customer_name,
      arrival: st.planned_arrival_min });
  }
  for (const a of ((after && after.assignments) || [])) for (const st of (a.stops || [])) {
    if (now.has(String(st.order_id))) continue;
    now.set(String(st.order_id), { driver_id: a.driver_id, driver_name: a.driver_name, customer_name: st.customer_name,
      arrival: st.planned_arrival_min });
  }
  const moved = [], times = [], added = [], removed = [];
  for (const [id, n] of now) {
    const w = was.get(id);
    if (!w) { added.push({ order_id: id, customer_name: n.customer_name, driver_name: n.driver_name, arrival: clock(n.arrival) }); continue; }
    if (String(w.driver_id) !== String(n.driver_id)) moved.push({ order_id: id, customer_name: n.customer_name, from: w.driver_name, to: n.driver_name });
    if (Number.isFinite(w.arrival) && Number.isFinite(n.arrival) && Math.abs(n.arrival - w.arrival) >= 5) {
      times.push({ order_id: id, customer_name: n.customer_name, before: clock(w.arrival), after: clock(n.arrival),
        minutes: Math.round(n.arrival - w.arrival) });
    }
  }
  for (const [id, w] of was) if (!now.has(id)) removed.push({ order_id: id, customer_name: w.customer_name, driver_name: w.driver_name });
  const finB = new Map(((before && before.assignments) || []).map((a) => [String(a.driver_id), a.finishes || null]));
  const finishes = ((after && after.assignments) || []).filter((a) => finB.get(String(a.driver_id)) !== (a.finishes || null))
    .map((a) => ({ driver_id: a.driver_id, driver_name: a.driver_name, before: finB.get(String(a.driver_id)) || null, after: a.finishes || null }));
  const pb = before && before.objective ? Number(before.objective.paid_minutes) : NaN;
  const pa = after && after.objective ? Number(after.objective.paid_minutes) : NaN;
  const ib = before && before.idle ? Number(before.idle.total_minutes) : NaN;
  const ia = after && after.idle ? Number(after.idle.total_minutes) : NaN;
  return { moved, time_changes: times, added, removed, finishes,
    paid_minutes_delta: Number.isFinite(pb) && Number.isFinite(pa) ? Math.round(pa - pb) : null,
    idle_minutes_delta: Number.isFinite(ib) && Number.isFinite(ia) ? Math.round(ia - ib) : null };
}

/**
 * @param changes  [{ kind, ... }] (WHAT_IF_KINDS). Nothing is written.
 * @returns { date, writes: 'NONE', blocked_writes, changes: { applied, refused }, plan, drivers, limits, idle,
 *            unassigned, against, diff, says }
 */
export async function whatIf(dbIn, env, date, changes = []) {
  const db = readOnlyDb(dbIn);
  const inputs = await loadInputs(db, date);
  let orders = inputs.orders.slice();
  let planDrivers = inputs.planDrivers.slice();
  let availability = inputs.availability.map((a) => ({ ...a }));
  const pinOverrides = [];
  const applied = [], refused = [];
  const nameOf = (id) => (inputs.drivers.find((d) => String(d.id) === String(id)) || {}).display_name || null;
  const truckFor = (id) => (inputs.trucks || []).some((t) => String(t.driver_id) === String(id));

  for (const c of (changes || []).slice(0, MAX_WHAT_IF_CHANGES)) {
    const kind = String((c && c.kind) || '').toUpperCase();
    const id = c && c.driver_id ? String(c.driver_id) : null;
    const refuse = (says) => refused.push({ ...c, kind, says });
    if (kind === 'DRIVER_HOURS' || kind === 'ADD_DRIVER') {
      const name = nameOf(id);
      if (!name) { refuse('No such driver.'); continue; }
      for (const f of ['start', 'end']) {
        if (c[f] !== undefined && c[f] !== null && c[f] !== '' && hhmmToMin(c[f]) === null) { refuse(f + ' must be HH:MM, like 07:00.'); c.__bad = true; }
      }
      if (c.__bad) continue;
      const driving = planDrivers.some((d) => String(d.id) === id);
      if (kind === 'DRIVER_HOURS' && !driving) { refuse(first(name) + ' is not driving this day. Ask with ADD_DRIVER.'); continue; }
      if (kind === 'ADD_DRIVER') {
        if (driving) { refuse(first(name) + ' is already driving this day.'); continue; }
        if (!truckFor(id)) { refuse(first(name) + ' has no truck HSF can plan with this day.'); continue; }
        const d = inputs.drivers.find((x) => String(x.id) === id);
        planDrivers.push(d);
        availability.push({ id: 'whatif_' + id, driver_id: id, delivery_date: date, response: 'YES' });
      }
      const row = availability.find((a) => String(a.driver_id) === id);
      if (c.start) row.requested_start = String(c.start).padStart(5, '0');
      if (c.end) {
        row.estimated_end = String(c.end).padStart(5, '0');
        row.end_is_hard = c.end_is_hard === false ? 0 : (c.end_is_hard ? 1 : row.end_is_hard);
        if (c.end_is_hard) row.end_basis = 'STATED';
        row.commit_offer_id = null; row.accepted_start = null; row.accepted_end = null;
      }
      applied.push({ kind, driver_id: id, says: (kind === 'ADD_DRIVER' ? first(name) + ' drives' : first(name)) +
        (c.start ? ' from ' + clock(hhmmToMin(c.start)) : '') + (c.end ? ', done by ' + clock(hhmmToMin(c.end)) +
        (c.end_is_hard ? ' (hard)' : '') : '') + '.' });
      continue;
    }
    if (kind === 'REMOVE_DRIVER') {
      if (!planDrivers.some((d) => String(d.id) === id)) { refuse('That driver is not driving this day.'); continue; }
      planDrivers = planDrivers.filter((d) => String(d.id) !== id);
      availability = availability.filter((a) => String(a.driver_id) !== id);
      applied.push({ kind, driver_id: id, says: first(nameOf(id)) + ' does not drive.' });
      continue;
    }
    if (kind === 'MOVE_STOP' || kind === 'ADD_ORDER' || kind === 'REMOVE_ORDER') {
      const oid = c && c.order_id ? String(c.order_id) : null;
      if (!oid) { refuse('order_id is required.'); continue; }
      const onDay = orders.find((o) => String(o.id) === oid);
      if (kind === 'REMOVE_ORDER') {
        if (!onDay) { refuse('That order is not on this day.'); continue; }
        orders = orders.filter((o) => String(o.id) !== oid);
        applied.push({ kind, order_id: oid, says: (onDay.customer_name || 'That order') + ' is off the day.' });
        continue;
      }
      if (kind === 'ADD_ORDER') {
        if (onDay) { refuse((onDay.customer_name || 'That order') + ' is already on this day.'); continue; }
        const row = await db.prepare(`SELECT * FROM orders WHERE id = ? AND archived_at IS NULL
            AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND order_status IN ('NEW', 'ACKNOWLEDGED', 'ASSIGNED')`).bind(oid).first();
        if (!row) { refuse('No open order with that id.'); continue; }
        await decorateOrders(db, [row], date, inputs.std);
        orders.push(row);
        applied.push({ kind, order_id: oid, says: (row.customer_name || 'That order') + ' (' + (row.planned_date || row.requested_date || 'no day') +
          ') is planned on this day.' });
      }
      const to = c.to_driver_id ? String(c.to_driver_id) : null;
      if (kind === 'MOVE_STOP' && !onDay) { refuse('That order is not on this day.'); continue; }
      if (kind === 'MOVE_STOP' && !to) { refuse('to_driver_id is required.'); continue; }
      if (to) {
        if (!planDrivers.some((d) => String(d.id) === to)) { refuse(first(nameOf(to) || 'That driver') + ' is not driving this day.'); continue; }
        pinOverrides.push({ order_id: oid, kind: PIN_DRIVER, target_driver_id: to, created_by: 'WHAT_IF', reason: 'OWNER_DECISION' });
        if (kind === 'MOVE_STOP') applied.push({ kind, order_id: oid, to_driver_id: to,
          says: ((onDay && onDay.customer_name) || 'That order') + ' goes with ' + first(nameOf(to)) + '.' });
      }
      continue;
    }
    refuse('kind is one of ' + WHAT_IF_KINDS.join(', '));
  }

  const meter = searchMeter();
  const changed = await planFrom(db, env, date, inputs, { orders, planDrivers, availability, pinOverrides, meter });
  const plan = changed.plan;
  /* A "who delivers it" the planner could not keep is a refused change, with the reason. */
  const pinRefusal = changed.pins && changed.pins.refused;
  if (pinRefusal && pinOverrides.length) {
    for (const p of pinOverrides) {
      const i = applied.findIndex((x) => x.order_id === p.order_id && x.kind === 'MOVE_STOP');
      if (i >= 0 && (pinRefusal.order_ids || []).includes(p.order_id)) {
        refused.push({ ...applied[i], says: pinRefusal.says || 'HSF could not keep it.', reason: pinRefusal.reason || null,
          not_kept: pinRefusal.not_kept || null });
        applied.splice(i, 1);
      }
    }
  }
  let against = 'APPROVED';
  let before = await approvedDay(db, date);
  if (!before) {
    against = 'CURRENT_PLAN';
    before = (await planFrom(db, env, date, inputs, { orders: inputs.orders, planDrivers: inputs.planDrivers,
      availability: inputs.availability, meter })).plan;
  }
  const limits = limitsOf(plan, availability, inputs.drivers);
  const diff = diffDays(before, plan);
  const idle = plan.idle || null;
  const says = [
    applied.length ? applied.map((x) => x.says).join(' ') : 'No change applied.',
    limits.length ? limits.map((l) => l.says).join(' ') : 'Nobody has work.',
    idle && idle.gaps && idle.gaps.length ? idle.gaps.map((g) => g.says + '.').join(' ') : 'Nobody waits more than ' +
      ((idle && idle.warn_over_minutes) || 15) + ' minutes.',
    (plan.unassigned || []).length ? (plan.unassigned || []).map((u) => (u.customer_name || 'A customer') + ' is left out' +
      (u.why_not_placed && u.why_not_placed.says ? ': ' + u.why_not_placed.says : '.')).join(' ') : 'Everyone is served.',
    diff.paid_minutes_delta !== null ? (diff.paid_minutes_delta === 0 ? 'Same driver time as ' : (diff.paid_minutes_delta > 0 ? '+' : '−') +
      durationWords(Math.abs(diff.paid_minutes_delta)) + ' driver time against ') + (against === 'APPROVED' ? 'the day as sent.' : 'today’s plan.') : null
  ].filter(Boolean).join(' ');
  return {
    date, what_if: true, writes: 'NONE', blocked_writes: db.blocked.length,
    changes: { applied, refused },
    drivers: (plan.assignments || []).map((a) => ({ driver_id: a.driver_id, driver_name: a.driver_name,
      starts_at_barn: a.starts_at_barn, finishes: a.finishes, paid_minutes: a.paid_minutes, idle_minutes: a.idle_minutes,
      stops: (a.stops || []).map((st) => ({ order_id: st.order_id, customer_name: st.customer_name, stop_sequence: st.stop_sequence,
        planned_arrival: st.planned_arrival, planned_arrival_min: st.planned_arrival_min, planned_wait_min: st.planned_wait_min,
        time_commitment: st.time_commitment || null, told_window: st.told_window || null,
        early_vs_told_min: st.early_vs_told_min, late_vs_told_min: st.late_vs_told_min })) })),
    limits, idle, unassigned: plan.unassigned || [], violations: plan.violations || [],
    objective: plan.objective || null, against, diff, says,
    /* The full plan, for a screen that wants to draw it the way it draws any plan. */
    plan
  };
}
