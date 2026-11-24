/* WHEN THE DAY STOPS MATCHING THE PLAN, WORK OUT THE NEW ONE AT ONCE (P2R, 2026-09-21)
 *
 * WHAT EXISTED, AND WHAT THIS ADDS. HSF already had the hard part:
 *
 *   rolling-dispatch.mjs   an anchored repair from where the trucks actually are
 *   repair-plan.mjs        the barn-start fallback that never moves finished work
 *   committed-plan.mjs     `repairSignals` — what has changed since the day was sent
 *   plan.js                the ONE approval path: tokens, whole-day check,
 *                          preflight (which REFUSES a plan that breaks a customer's
 *                          promise), commit, audit
 *
 * And since 5.0H.57 a repair was already COMPUTED "on the way past" — but only
 * when an Operator opened the day, and it was never applied without him pressing
 * SEND. Two gaps followed from that. A driver whose truck would not take its load
 * at 9:40 kept a route built for a truck that does not exist until somebody at a
 * desk happened to look. And Lyle was asked to approve changes that changed
 * nothing he cares about: the same driver, the same customers, a reload fifteen
 * minutes earlier.
 *
 * THIS FILE CREATES NO SECOND REPAIR ENGINE AND NO SECOND WRITE PATH. It asks
 * plan.js for a repair exactly as the Operator's screen does (GET ?replan=1),
 * decides whether that repair is one the owner has said may apply on its own,
 * and if so approves it through plan.js's own POST — the same tokens, the same
 * preflight, the same commit. Every guard that protects an Operator's approval
 * protects this one, including the refusal of any plan that breaks a promise.
 *
 * THE OWNER'S BOUNDARY (Phase 4 / 5):
 *
 *   APPLIES BY ITSELF     same driver for every customer, same customers, no
 *                         driver added or removed, every promise kept — a
 *                         reorder or a moved reload and nothing else.
 *   NEEDS LYLE            a customer changes driver, a driver joins or leaves, a
 *                         customer is added or dropped, a promise cannot be kept,
 *                         or HSF cannot place somebody at all. The repair is still
 *                         computed first, so APPROVE never waits on a calculation.
 */
import { committedPlan } from './committed-plan.mjs';
import { sha256Hex } from './auth.mjs';
import { newId, nowIso } from './db.mjs';
import { requireDb } from './http.mjs';
import { businessDate, businessMinutes } from './business-date.mjs';
import { getActiveStandards, forWood } from './standards.mjs';
import { woodContext } from './wood-type.mjs';
import { trucksByDriver, capacityOf } from './trucks.mjs';
import { packLoads } from './loads.mjs';
import { piecesFor } from './physical-load.mjs';
import { juniorEquivalent, orderJuniorEquivalent } from './optimizer/adapter.mjs';
import { seniorDeliveryOf } from './senior-delivery.mjs';

/* Every threshold that decides whether a change is worth making, in one place. */
export const REPAIR_POLICY = {
  /* A driver this far ahead of or behind the sent plan may change a decision;
     less than this is ordinary drift and re-planning for it is churn. */
  DEVIATION_MIN: 15,
  /* Runs closer together than this are one run. Ten queued events arriving in
     one second on reconnect must not re-plan the day ten times. */
  COALESCE_SECONDS: 30
};

/* Triggers that mean the LOADS are wrong even when nobody changes driver: the
   truck is not the truck the plan was built for. For these, "same customers in
   the same order" is not "no change" — re-committing re-bands the loads against
   today's real capacity, which moves the reload. */
const REBANDING_TRIGGERS = new Set(['CAPACITY_MISS']);

/* Triggers whose repair ALWAYS waits for a person, even when the answer looks like a harmless
   reorder (OS1). A new order on a sent day is a new commitment: if the repair places it, that is
   NEW_COMMITMENT anyway; if it cannot place it and happens to reorder the rest, applying that on
   its own would be a re-optimization nobody asked for, set off by an order that is not even on it. */
const NEVER_AUTO_TRIGGERS = new Set(['ORDER_ADDED']);
/* Triggers where the FEASIBILITY of the sent day changed on the record (ST1, owner rule 2026-09-27):
   a driver's hours or accepted shift, an owner's pin, the truck chosen or its recorded size. A sent
   route is never silently mutated for these — any change the repair proposes waits for Lyle's review
   (REVIEW REPAIR), even a same-driver reorder. */
/* SAT-CREW: the owner changing the day's crew or barn deadline (crew-intent) is reviewed the same way. */
export const REVIEW_TRIGGERS = new Set(['DRIVER_HOURS_CHANGED', 'PIN_CHANGED', 'TRUCK_CHANGED', 'CREW_CHANGED']);

const byOrder = (assignments) => {
  const m = new Map();
  for (const a of assignments || []) {
    for (const [i, st] of (a.stops || []).entries()) {
      m.set(String(st.order_id), { driver_id: String(a.driver_id), seq: i });
    }
  }
  return m;
};

/* THE DECISION, as a pure function over two plans. Kept pure so every rule the
   owner stated can be tested without a database, and so it exists once. */
export function classifyRepair({ before, after, refused = [], trigger = null, pinsNotKept = [] }) {
  const reasons = [];
  const b = byOrder(before);
  const a = byOrder(after);

  /* A PIN LYLE SET THAT THIS REPAIR CANNOT KEEP (IN-9) is never applied around and never settles as
     "no change": he is told, by name, on REVIEW REPAIR. First, because it is his own decision. */
  for (const p of pinsNotKept || []) {
    reasons.push({ kind: 'PIN_NOT_KEPT', order_id: p.order_id, pin: p.pin || null, driver_id: p.driver_id || null,
      why: p.why || null, what: p.what || ((p.customer_name || 'A delivery') + ': a pin you set cannot be kept') });
  }

  /* Somebody HSF could not place at all is not a detail to apply around. */
  for (const r of refused || []) {
    reasons.push({ kind: 'CANNOT_PLACE', order_id: r.order_id,
      what: (r.customer_name || 'A customer') + ' cannot be placed: ' + (r.why || 'no driver can take them') });
  }

  for (const [id, was] of b) {
    const now = a.get(id);
    if (!now) {
      reasons.push({ kind: 'CUSTOMER_DROPPED', order_id: id, from_driver_id: was.driver_id,
        what: 'A customer on the sent routes is not on the new ones' });
    } else if (now.driver_id !== was.driver_id) {
      reasons.push({ kind: 'CHANGES_DRIVER', order_id: id,
        from_driver_id: was.driver_id, to_driver_id: now.driver_id,
        what: 'A customer moves from one driver to another' });
    }
  }
  for (const id of a.keys()) {
    if (!b.has(id)) {
      reasons.push({ kind: 'NEW_COMMITMENT', order_id: id, to_driver_id: a.get(id).driver_id,
        what: 'A customer joins a route that did not have them' });
    }
  }
  const driversBefore = new Set((before || []).filter((x) => (x.stops || []).length).map((x) => String(x.driver_id)));
  const driversAfter = new Set((after || []).filter((x) => (x.stops || []).length).map((x) => String(x.driver_id)));
  for (const d of driversAfter) if (!driversBefore.has(d)) {
    reasons.push({ kind: 'DRIVER_ADDED', driver_id: d, what: 'A driver is added to the day' });
  }
  for (const d of driversBefore) if (!driversAfter.has(d)) {
    reasons.push({ kind: 'DRIVER_REMOVED', driver_id: d, what: 'A driver leaves the day' });
  }

  if (reasons.length) return { verdict: 'NEEDS_APPROVAL', reasons };

  const reordered = [...b].some(([id, was]) => a.get(id).seq !== was.seq);
  if (!reordered && !REBANDING_TRIGGERS.has(trigger)) {
    return { verdict: 'NO_CHANGE', reasons: [] };
  }
  if (NEVER_AUTO_TRIGGERS.has(trigger)) {
    return { verdict: 'NEEDS_APPROVAL', reasons: [{ kind: 'NEW_ORDER_REVIEW',
      what: 'A new order arrived after the day was sent, so a person looks before any route moves' }] };
  }
  if (REVIEW_TRIGGERS.has(trigger)) {
    return { verdict: 'NEEDS_APPROVAL', reasons: [{ kind: 'FEASIBILITY_CHANGED', trigger,
      what: 'What the sent day was built on changed, so the new order waits for a person to review it' }] };
  }
  return {
    verdict: 'AUTO_APPLY',
    reasons: [{ kind: reordered ? 'SAME_DRIVER_REORDER' : 'RELOAD_MOVED',
      what: reordered
        ? 'The same drivers keep the same customers in a better order'
        : 'The same drivers keep the same customers; the reload moves to fit the real truck' }]
  };
}

/* A REVIEW, ONCE ASKED FOR, STAYS ASKED FOR (OS1 review B2).
 *
 * classifyRepair judges one run by that run's own trigger. But every later run recomputes from
 * the same changed inputs: a DRIVER_HOURS_CHANGED run that ended in NEEDS_APPROVAL, followed a
 * minute later by an ordinary DRIVER_DEVIATION run, produced the same reorder and applied it by
 * itself, which is exactly the change the owner said must wait for REVIEW REPAIR. Deviation runs
 * happen all Saturday. So while any run for a trigger that always waits (a review trigger, or a
 * new order) is held open since the day was last sent, no run for that day applies by itself,
 * whatever set it off. Sending the day (a COMMITTED plan_commits row) is Lyle's answer and clears
 * it. A holding run still in progress counts too, for ten minutes, so two runs racing cannot let
 * the second one through. */
export const HOLDING_TRIGGERS = new Set([...REVIEW_TRIGGERS, ...NEVER_AUTO_TRIGGERS]);
const RUNNING_HOLD_MS = 10 * 60 * 1000;

export async function reviewHeldOpen(db, date, { exceptId = null, now = Date.now() } = {}) {
  const sent = await db.prepare(
    `SELECT MAX(created_at) AS at FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED'`
  ).bind(date).first().catch(() => null);
  const since = (sent && sent.at) || '';
  const kinds = [...HOLDING_TRIGGERS];
  const { results = [] } = await db.prepare(
    `SELECT id, trigger_kind, verdict, started_at FROM repair_attempts
      WHERE delivery_date = ? AND started_at >= ? AND verdict IN ('NEEDS_APPROVAL', 'RUNNING')
        AND trigger_kind IN (${kinds.map(() => '?').join(', ')})
      ORDER BY started_at DESC`
  ).bind(date, since, ...kinds).all().catch(() => ({ results: [] }));
  return results.find((r) => r.id !== exceptId && (r.verdict === 'NEEDS_APPROVAL' ||
    (now - Date.parse(r.started_at)) < RUNNING_HOLD_MS)) || null;
}

/* Pure: a would-be AUTO_APPLY becomes NEEDS_APPROVAL while a review is held open. */
export function holdForReview(decision, held) {
  if (!held || !decision || decision.verdict !== 'AUTO_APPLY') return decision;
  return { verdict: 'NEEDS_APPROVAL', reasons: [{ kind: 'REVIEW_HELD', trigger: held.trigger_kind,
    what: 'A change Lyle has not reviewed yet is waiting on this day, so nothing moves by itself until he does' }]
    .concat(decision.reasons || []) };
}

/* CALL plan.js AS THE OPERATOR'S SCREEN WOULD, in-process. The admin bearer is
   the server's own secret and never leaves this process. */
async function planCall(env, method, date, body = null) {
  const plan = await import('../api/operator/plan.js');
  const url = 'https://hsf.internal/api/operator/plan?date=' + encodeURIComponent(date) +
    (method === 'GET' ? '&replan=1' : '');
  const request = new Request(url, {
    method,
    headers: { Authorization: 'Bearer ' + (env && env.HSF_OPERATOR_TOKEN || ''),
               'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  const handler = method === 'GET' ? plan.onRequestGet : plan.onRequestPost;
  const res = await handler({ request, env, params: {}, waitUntil: () => {} });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

async function recordAttempt(db, row) {
  await db.prepare(
    `INSERT INTO repair_attempts (id, delivery_date, trigger_kind, trigger_ref, verdict,
       reasons_json, plan_id, plan_version, started_at, finished_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(row.id, row.date, row.trigger, row.ref || null, row.verdict,
    JSON.stringify(row.reasons || []), row.plan_id || null, row.plan_version || null,
    row.started_at, nowIso()).run().catch(() => null);
}

/* THE WHOLE LOOP. Safe to call from any event that might have made the sent day
   wrong; the coalescing guard and the verdict decide whether anything happens. */
export async function considerRepair(db, env, date, { trigger, ref = null, now = Date.now() } = {}) {
  const started = new Date(now).toISOString();
  const id = newId('rpa');

  /* COALESCE A BURST OF THE SAME THING, NEVER A DIFFERENT THING.
   *
   * Ten arrival stamps flushed together on reconnect are one question, and one
   * run answers it. But a truck-full report arriving a few seconds after a
   * deviation run is a DIFFERENT fact that run never saw — the first version
   * coalesced it anyway, so the day kept a route built for a truck that did not
   * exist. Only a recent run for the same kind of trigger stands in for this one. */
  const recent = await db.prepare(
    `SELECT id, started_at FROM repair_attempts
      WHERE delivery_date = ? AND trigger_kind = ? AND verdict != 'COALESCED'
      ORDER BY started_at DESC LIMIT 1`
  ).bind(date, trigger || '').first().catch(() => null);
  if (recent && (now - Date.parse(recent.started_at)) < REPAIR_POLICY.COALESCE_SECONDS * 1000) {
    await recordAttempt(db, { id, date, trigger, ref, verdict: 'COALESCED',
      reasons: [{ kind: 'COALESCED', what: 'A repair was already worked out moments ago' }],
      started_at: started });
    return { verdict: 'COALESCED' };
  }
  /* Claim the slot before the slow part, so a second event arriving during it
     coalesces instead of starting a parallel run. */
  await recordAttempt(db, { id, date, trigger, ref, verdict: 'RUNNING', reasons: [], started_at: started });
  const finish = (verdict, extra = {}) => db.prepare(
    `UPDATE repair_attempts SET verdict = ?, reasons_json = ?, plan_id = ?, plan_version = ?,
       finished_at = ? WHERE id = ?`
  ).bind(verdict, JSON.stringify(extra.reasons || []), extra.plan_id || null,
    extra.plan_version || null, nowIso(), id).run().catch(() => null);

  try {
    const committed = await committedPlan(db, date);
    if (!committed) { await finish('NO_CHANGE', { reasons: [{ kind: 'NOT_SENT' }] }); return { verdict: 'NO_CHANGE' }; }

    const env1 = await planCall(env, 'GET', date);
    const envelope = env1.data || {};
    if (env1.status !== 200 || envelope.source !== 'REPAIR' || !envelope.plan) {
      await finish('NO_CHANGE', { reasons: [{ kind: 'NO_REPAIR_PROPOSED' }] });
      return { verdict: 'NO_CHANGE' };
    }

    const before = committed.assignments.map((x) => ({
      driver_id: x.driver_id,
      stops: (x.stops || []).filter((s) => String(s.status || '').toUpperCase() !== 'CANCELED')
        .map((s) => ({ order_id: s.order_id })) }));
    const after = envelope.plan.assignments || [];
    const refused = (envelope.repair_summary && envelope.repair_summary.refused) || [];
    const pinsMissed = (envelope.repair_summary && envelope.repair_summary.pins_not_kept) || [];
    const classified = classifyRepair({ before, after, refused, trigger, pinsNotKept: pinsMissed });
    const decision = classified.verdict === 'AUTO_APPLY'
      ? holdForReview(classified, await reviewHeldOpen(db, date, { exceptId: id, now }))
      : classified;
    /* WHAT IT DOES TO EACH DRIVER'S DAY, stored beside the reasons so the card
       Lyle reads can say it. See loadImpact. */
    const impact = await loadImpact(db, date, after);

    if (decision.verdict === 'NO_CHANGE') {
      await finish('NO_CHANGE', decision); return decision;
    }
    if (decision.verdict === 'NEEDS_APPROVAL') {
      await finish('NEEDS_APPROVAL', { ...decision, reasons: withImpact(decision.reasons, impact), plan_id: envelope.plan_id });
      return { ...decision, plan_id: envelope.plan_id };
    }

    /* APPLY — through the one approval path, so its preflight has the last word.
       A plan that breaks a customer's promise is refused there, and a refusal
       turns into a question for Lyle rather than a silent failure. */
    const post = await planCall(env, 'POST', date, {
      date, action: 'APPROVE_ALL', plan_id: envelope.plan_id,
      server_plan_token: envelope.server_plan_token, input_hash: envelope.input_hash,
      plan_fingerprint: envelope.plan_fingerprint, source: 'REPAIR',
      idempotency_key: await autoRepairKey(date, envelope, id),
      assignments: after
    });
    if (post.status !== 200) {
      const problems = (post.data && post.data.error && (post.data.error.problems ||
        (post.data.error.details && post.data.error.details.problems))) || [];
      const reasons = problems.length
        ? problems.map((p) => ({ kind: p.kind || 'REFUSED', order_id: p.order_id || null,
                                 what: p.what || p.message || 'The approval refused this repair' }))
        : [{ kind: 'REFUSED', what: (post.data && post.data.error && post.data.error.message) ||
             'The approval refused this repair' }];
      await finish('NEEDS_APPROVAL', { reasons: withImpact(reasons, impact), plan_id: envelope.plan_id });
      return { verdict: 'NEEDS_APPROVAL', reasons, plan_id: envelope.plan_id, refused_by_preflight: true };
    }
    const version = post.data && (post.data.plan_version || (post.data.data && post.data.data.plan_version));
    await finish('AUTO_APPLIED', { ...decision, plan_id: envelope.plan_id, plan_version: version || null });
    await db.prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
         before_json, after_json, created_at)
       VALUES (?, 'SYSTEM', 'AUTO_REPAIR', 'ROUTE_REPAIR_AUTO_APPLIED', 'delivery_date', ?, NULL, ?, ?)`
    ).bind(newId('aud'), date, JSON.stringify({ trigger, ref, reasons: decision.reasons, impact,
      plan_id: envelope.plan_id, plan_version: version || null }), nowIso()).run().catch(() => null);
    return { ...decision, verdict: 'AUTO_APPLIED', plan_version: version || null };
  } catch (e) {
    await finish('FAILED', { reasons: [{ kind: 'ERROR', what: String((e && e.message) || e) }] });
    return { verdict: 'FAILED', error: String((e && e.message) || e) };
  }
}

/* FIRE AND FORGET, BUT ONLY WHEN THERE IS SOMETHING TO REPAIR (P2R).
 *
 * Called from the endpoints where a material fact changes — a driver's
 * availability, an order's window or status, a driver running materially ahead
 * or behind. A day that was never sent has nothing to repair and costs one
 * indexed read. Everything else happens after the response has gone, so the
 * person who made the change never waits on an optimization. */
/* `hooks.job` receives the running repair, for a caller that must wait for it before doing
   something that must never run beside a solve (notify-lyle-1: the event sync after a driver's
   availability answer). Callers that pass nothing are unchanged. */
export async function repairInBackground(context, date, trigger, ref = null, hooks = null) {
  try {
    /* The codebase's own accessor, not a guessed binding name. A first version
       read `env.DB` — the binding is HSF_DB — so every trigger returned false
       without a word and no repair ever ran. */
    if (!date) return false;
    const db = requireDb(context.env);
    const sent = await db.prepare(
      `SELECT 1 AS ok FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED' LIMIT 1`
    ).bind(date).first().catch(() => null);
    if (!sent) return false;
    const run = considerRepair(db, context.env, date, { trigger, ref }).catch(() => null);
    if (hooks && typeof hooks === 'object') hooks.job = run;
    if (context.waitUntil) context.waitUntil(run); else await run;
    return true;
  } catch { return false; }
}

/* A NEW ORDER ON A DAY THAT WAS ALREADY SENT (OS1, plan D section 5).
 *
 * Until now an order arriving from the website or typed in by Lyle after Review & Send surfaced
 * only as NOT_ON_A_ROUTE when somebody happened to open that day. This works the repair out at
 * once, so the day already has REVIEW REPAIR ready and TODAY carries one card. It never applies
 * by itself (NEVER_AUTO_TRIGGERS): a new commitment is a person's decision. Completed and started
 * stops, human commitments and sent promises are protected by the same repair engine and the
 * same approval preflight every other trigger goes through.
 *
 * One run per date, however many new orders a bridge post carried, because a burst of website
 * rows is one question. A day with nothing sent costs one indexed read and does nothing. */
export async function repairForNewOrders(context, orderIds) {
  try {
    const ids = [...new Set((orderIds || []).filter(Boolean))];
    if (!ids.length) return [];
    const db = requireDb(context.env);
    const dates = new Map();
    for (const id of ids) {
      const o = await db.prepare(
        `SELECT COALESCE(planned_date, requested_date) AS d FROM orders
          WHERE id = ? AND archived_at IS NULL`).bind(id).first().catch(() => null);
      if (o && o.d && !dates.has(o.d)) dates.set(o.d, id);
    }
    const started = [];
    for (const [date, ref] of dates) {
      if (await repairInBackground(context, date, 'ORDER_ADDED', ref)) started.push(date);
    }
    return started;
  } catch { return []; }
}

/* HOW FAR FROM THE SENT PLAN A DRIVER ACTUALLY IS, in minutes, from a real
   execution timestamp against the approved schedule. Positive is late. */
/* WHAT THE REPAIR DOES TO EACH DRIVER'S DAY: loads before (the routes that
   were sent) against loads after (the proposed plan, packed exactly as the
   approval packs it, with today's truck truth). The rolling engine reports its
   own reload count, but it is taken BEFORE wood at the barn is re-banded, so on
   a truck-full day it can say "no change" about a day that gained a reload. No
   minutes or dollars are shown: nothing here can work them out honestly before
   the day is committed. */
export async function loadImpact(db, date, after) {
  try {
    const ids = [...new Set((after || []).flatMap((a) => (a.stops || []).map((s) => s.order_id)))];
    if (!ids.length) return null;
    const std = await getActiveStandards(db);
    const trucks = await trucksByDriver(db, { date });
    const orders = new Map(), items = new Map();
    for (let i = 0; i < ids.length; i += 80) {
      const slice = ids.slice(i, i + 80), q = slice.map(() => '?').join(',');
      const { results: o = [] } = await db.prepare(
        `SELECT id, package, custom_pieces, wood_type, pricing_treatment, canonical_key, amount_override_cents, amount_override_reason
           FROM orders WHERE id IN (${q})`).bind(...slice).all();
      for (const r of o) orders.set(r.id, r);
      const { results: it = [] } = await db.prepare(
        `SELECT order_id, package, quantity, custom_pieces FROM order_items
          WHERE order_id IN (${q}) ORDER BY order_id, seq`).bind(...slice).all();
      for (const r of it) { if (!items.has(r.order_id)) items.set(r.order_id, []); items.get(r.order_id).push(r); }
    }
    /* Each order in its own wood (wood-type-1), as the planner measured it. */
    const wood = await woodContext(db);
    /* loading-clarity-1: a Senior delivery is 1.033 Juniors (orderJuniorEquivalent), as approval packed it. */
    const je = (id) => {
      const o = orders.get(id) || {};
      return orderJuniorEquivalent(o, forWood(std, wood.of({ wood_type: o.wood_type, planned_date: date })), items.get(id));
    };
    const { results: sent = [] } = await db.prepare(
      `SELECT r.driver_id, MAX(COALESCE(s.load_index, 1)) AS loads
         FROM routes r JOIN route_stops s ON s.route_id = r.id
        WHERE r.route_date = ? AND UPPER(COALESCE(s.status, '')) != 'CANCELED'
        GROUP BY r.driver_id`).bind(date).all().catch(() => ({ results: [] }));
    const before = new Map(sent.map((r) => [String(r.driver_id), Number(r.loads) || 0]));
    const drivers = [];
    for (const a of after || []) {
      const truck = trucks.get(String(a.driver_id).trim()) || null;
      const packed = packLoads((a.stops || []).map((s) => {
        const o = orders.get(s.order_id) || {};
        return { id: s.order_id, je: je(s.order_id),
          pieces: piecesFor({ items: items.get(s.order_id) || null, package: o.package,
            custom_pieces: o.custom_pieces, senior_delivery: seniorDeliveryOf(o, items.get(s.order_id)) }, forWood(std, wood.of({ wood_type: o.wood_type, planned_date: date }))) };
      /* Left on capacityOf deliberately (OS1 review S5): this is the impact SHOWN on the card, packed
         exactly as the approval's own load bands pack it (day-commit.mjs), and it decides nothing. */
      }), capacityOf(truck));
      const was = before.get(String(a.driver_id)) || 0;
      if (packed.loads !== was) drivers.push({ driver_id: a.driver_id, loads_before: was, loads_after: packed.loads });
    }
    return { kind: 'IMPACT', drivers };
  } catch { return null; }
}
const withImpact = (reasons, impact) => (impact ? (reasons || []).concat([impact]) : (reasons || []));

export async function deviationFromPlan(db, routeStopId, actualIso, { tzOffsetMinutes = null } = {}) {
  const row = await db.prepare(
    `SELECT s.planned_arrival_min, r.route_date FROM route_stops s JOIN routes r ON r.id = s.route_id
      WHERE s.id = ?`).bind(routeStopId).first().catch(() => null);
  if (!row || row.planned_arrival_min === null || row.planned_arrival_min === undefined) return null;
  const d = new Date(actualIso);
  if (Number.isNaN(d.getTime())) return null;
  /* ONLY ON THE ROUTE'S OWN DAY. A time of day means nothing against a schedule
     for a different date — the first version compared them anyway and called a
     phone's clock on one day "hours late" for a route on another. */
  if (row.route_date && businessDate(d) !== row.route_date) return null;
  /* Minutes of the business day in Georgia — the schedule's own clock. */
  const mins = businessMinutes(d);
  if (mins === null) return null;
  return mins - Number(row.planned_arrival_min);
}

/* KEEP THE PLAN PHYSICALLY TRUE AFTER A TRUCK-FULL REPORT (P2R).
 *
 * A capacity miss happens at the barn, while loading. Some customers' wood is
 * on the truck and some is still on the ground. The repair engines re-plan by
 * capacity and road, and they do not know WHOSE wood is aboard — so re-banding
 * the same sequence could put a customer whose wood is still at the barn first
 * on the new load, and send the driver to a house with somebody else's wood in
 * the bed. (The first capacity-miss test passed only because it left the LAST
 * customer's wood behind.)
 *
 * The rule a person would apply: deliver what is aboard first, then reload for
 * the rest. Within each driver's sequence, every customer whose wood stayed
 * behind moves to just after the last customer whose wood is aboard, keeping
 * their relative order. Same driver, same customers — a reorder, which is what
 * the owner allows to apply on its own. Pure, so it is tested without a
 * database, and applied inside plan.js where every repair is built, so the
 * Operator's view and the automatic path can never disagree. */
export function respectBarnWood(assignments, constraints) {
  if (!Array.isArray(assignments) || !constraints || !constraints.length) return assignments;
  return assignments.map((a) => {
    const stops = (a.stops || []).slice();
    let changed = false;
    for (const c of constraints) {
      const left = new Set((c.left_behind || []).map(String));
      const loaded = new Set((c.loaded || []).map(String));
      if (!left.size) continue;
      const ids = stops.map((st) => String(st.order_id));
      /* Only a driver who actually holds these customers is touched. */
      if (!ids.some((id) => left.has(id))) continue;
      let lastLoaded = -1;
      ids.forEach((id, i) => { if (loaded.has(id)) lastLoaded = i; });
      if (lastLoaded < 0) continue;
      const moving = stops.filter((st) => left.has(String(st.order_id)) &&
        ids.indexOf(String(st.order_id)) < lastLoaded && !st.fixed);
      if (!moving.length) continue;
      const rest = stops.filter((st) => !moving.includes(st));
      const anchor = rest.findIndex((st) => String(st.order_id) === ids[lastLoaded]);
      rest.splice(anchor + 1, 0, ...moving);
      stops.length = 0; stops.push(...rest);
      changed = true;
    }
    if (!changed) return a;
    return { ...a, stops: stops.map((st, i) => ({ ...st, stop_sequence: i + 1 })) };
  });
}

export async function barnWoodConstraints(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT loaded_order_ids_json, left_behind_order_ids_json FROM truck_day_capacity
      WHERE delivery_date = ?`).bind(date).all().catch(() => ({ results: [] }));
  const parse = (v) => { try { const x = JSON.parse(v || '[]'); return Array.isArray(x) ? x : []; } catch { return []; } };
  return results.map((r) => ({ loaded: parse(r.loaded_order_ids_json), left_behind: parse(r.left_behind_order_ids_json) }))
    .filter((c) => c.left_behind.length);
}

/* ONE KEY PER PLAN, NOT PER FIRST DRIVER (replan-after-drop-1, production 10/17). The key was the plan
   fingerprint's first 24 characters, and a fingerprint begins `<driver id>:<first order id>,...`, so two
   different repairs whose first driver and first order matched carried the same key and the second was
   answered as the first. The whole fingerprint and the inputs it was planned against are hashed instead,
   so a different plan always has a different key and a retry of the same plan keeps its own. */
export async function autoRepairKey(date, envelope, fallback = '') {
  const env = envelope || {};
  const basis = String(env.plan_fingerprint || '') + '|' + String(env.input_hash || '') + '|' +
    String(env.plan_id || fallback || '');
  return 'auto_repair_' + date + '_' + (await sha256Hex(basis)).slice(0, 32);
}
