/* /api/operator/load-fit — THE OWNER DECIDES WHAT GOES ON THE TRUCK (5.0H.80).
 *
 * The planner packs loads from junior-equivalents against a truck capacity that
 * is, for Alton's truck, a MODEL_ESTIMATE: a published cargo-box volume
 * divided by a physical Junior derived from one described load. The model put a
 * 220-piece make-good and a Junior on one load at 2.05 of 2.65 JE and called it
 * comfortable. The owner looked at the truck and doubted it.
 *
 * He is not being asked for a capacity number. He is asked the physical
 * question he can actually answer — will THESE deliveries go on together — and
 * the answer becomes a constraint the planner honours. HSF then works out the
 * consequence: another load, another reload, a later finish, more paid time.
 *
 * WHAT A DECISION IS NOT. "These two do not go on together" is not a
 * measurement of the truck, and this endpoint never writes one. It is stored
 * against the exact combination, with the contents and the capacity it was
 * judged against, so a later pass can weigh it as evidence without mistaking it
 * for a new truck size (see PHASE 4 of the 5.0H.80 directive).
 *
 * NOTHING HERE SENDS ANYTHING. No route is approved, no driver is told, no
 * customer is texted. It changes the plan Lyle is looking at, and nothing else.
 *
 *   GET  ?date=YYYY-MM-DD                                  -> live decisions
 *   POST { date, order_ids[], verdict: 'DOES_NOT_FIT' }     -> split that load
 *   POST { date, order_ids[], verdict: 'FITS' }             -> yes, they ride together
 *   POST { date, order_ids[], action: 'UNDO' }              -> forget that decision
 *   POST { date, action: 'RESET' }                          -> forget all of them
 */

import { handler, ok, badRequest, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, audit } from '../../_lib/db.mjs';
import { planDay } from '../../_lib/day-inputs.mjs';
import { loadFitDecisions, comboKey, FITS, DOES_NOT_FIT, OPERATOR_PRECHECK }
  from '../../_lib/load-fit.mjs';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* The day in the few numbers the decision actually changes. */
function summarise(plan) {
  if (!plan) return null;
  const a = (plan.assignments || [])[0] || null;
  const segs = (plan.assignments || []).flatMap((x) => x.load_segments || []);
  return {
    loads: (plan.assignments || []).reduce((n, x) => n + Number(x.loads || 0), 0),
    reloads: plan.objective ? plan.objective.reloads : null,
    finishes: a ? a.finishes : null,
    paid_minutes: plan.objective ? plan.objective.paid_minutes : null,
    labor_cents: plan.objective ? plan.objective.labor_cents : null,
    violations: plan.objective ? plan.objective.violations : null,
    first_order_id: a && (a.stops || [])[0] ? a.stops[0].order_id : null,
    loads_detail: segs.map((s) => ({
      label: s.label, deliveries: s.deliveries === undefined ? null : s.deliveries,
      pieces_total: s.pieces_total === undefined ? null : s.pieces_total,
      capacity_used: s.capacity_used,
      /* WHICH deliveries, not just how many: a split can rebuild the same
         number of loads out of different wood, and that is still a changed day. */
      order_ids: (s.orders || []).map((o) => o.order_id)
    }))
  };
}

/* The combination as it stands in the plan right now, for the evidence record:
   what the wood physically was, and what capacity it was judged against. */
function evidenceFrom(plan, ids) {
  const key = comboKey(ids);
  for (const a of ((plan && plan.assignments) || [])) {
    for (const seg of (a.load_segments || [])) {
      const segIds = (seg.orders || []).map((o) => o.order_id);
      if (comboKey(segIds) !== key) continue;
      return {
        driver_id: a.driver_id || null,
        je_total: seg.capacity_used === undefined ? null : seg.capacity_used,
        capacity_je: seg.capacity_juniors === undefined ? null : seg.capacity_juniors,
        capacity_evidence: a.capacity_evidence || null,
        contents: (seg.orders || []).map((o) => ({
          order_id: o.order_id, package_label: o.package_label,
          pieces: o.pieces === undefined ? null : o.pieces,
          junior_equivalent: o.junior_equivalent
        }))
      };
    }
  }
  return null;
}

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const date = new URL(context.request.url).searchParams.get('date') || '';
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  const decisions = await loadFitDecisions(db, date);
  return ok({ date, decisions: decisions.map((d) => ({
    verdict: d.verdict, source: d.source, order_ids: d.order_ids,
    je_total: d.je_total, capacity_je: d.capacity_je,
    capacity_evidence: d.capacity_evidence, at: d.created_at, by: d.decided_by
  })) });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');

  const date = String(body.date || '').trim();
  if (!DATE_RE.test(date)) return badRequest('date should look like 2026-09-12');
  const action = String(body.action || '').trim().toUpperCase();
  const who = (actor && actor.identity) || 'operator';
  const ts = nowIso();

  if (action === 'RESET' || action === 'UNDO') {
    const ids = Array.isArray(body.order_ids) ? body.order_ids : [];
    if (action === 'UNDO' && ids.length < 2) {
      return badRequest('Say which deliveries the decision was about');
    }
    const before = summarise((await planDay(db, context.env, date)).plan);
    if (action === 'UNDO') {
      await db.prepare(
        `UPDATE load_fit_decisions SET removed_at = ?, removed_by = ?
          WHERE delivery_date = ? AND combo_key = ? AND removed_at IS NULL`
      ).bind(ts, who, date, comboKey(ids)).run();
    } else {
      await db.prepare(
        `UPDATE load_fit_decisions SET removed_at = ?, removed_by = ?
          WHERE delivery_date = ? AND removed_at IS NULL`).bind(ts, who, date).run();
    }
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'LOAD_FIT_' + action,
      entityType: 'load_fit', entityId: date, after: { date, order_ids: ids } });
    const after = summarise((await planDay(db, context.env, date)).plan);
    return ok({ date, action, before, after });
  }

  const verdict = String(body.verdict || '').trim().toUpperCase();
  if (verdict !== FITS && verdict !== DOES_NOT_FIT) {
    return badRequest("verdict should be FITS or DOES_NOT_FIT");
  }
  const ids = Array.from(new Set((Array.isArray(body.order_ids) ? body.order_ids : [])
    .map((x) => String(x || '').trim()).filter(Boolean)));
  if (ids.length < 2) {
    return badRequest('A load decision is about two or more deliveries riding together');
  }

  /* THE DAY AS IT STANDS, before this decision, for the evidence record and for
     the comparison Lyle is shown. */
  const beforePlan = (await planDay(db, context.env, date)).plan;
  const evidence = evidenceFrom(beforePlan, ids);
  const before = summarise(beforePlan);

  await db.prepare(
    `INSERT INTO load_fit_decisions
       (id, delivery_date, driver_id, truck_id, verdict, source, order_ids_json,
        combo_key, je_total, capacity_je, capacity_evidence, contents_json,
        decided_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (delivery_date, combo_key) WHERE removed_at IS NULL
     DO UPDATE SET verdict = excluded.verdict, source = excluded.source,
                   je_total = excluded.je_total, capacity_je = excluded.capacity_je,
                   capacity_evidence = excluded.capacity_evidence,
                   contents_json = excluded.contents_json,
                   decided_by = excluded.decided_by, created_at = excluded.created_at`
  ).bind(newId('lfd'), date, (evidence && evidence.driver_id) || body.driver_id || null,
    body.truck_id || null, verdict, OPERATOR_PRECHECK, JSON.stringify(ids), comboKey(ids),
    evidence ? evidence.je_total : null, evidence ? evidence.capacity_je : null,
    evidence ? evidence.capacity_evidence : null,
    JSON.stringify(evidence ? evidence.contents : []), who, ts).run();

  await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'LOAD_FIT_' + verdict,
    entityType: 'load_fit', entityId: date,
    after: { date, order_ids: ids, verdict, je_total: evidence ? evidence.je_total : null } });

  /* WHAT THE DECISION COSTS, from the same planner that will build the day. */
  const after = summarise((await planDay(db, context.env, date)).plan);

  return ok({
    date, verdict, order_ids: ids, source: OPERATOR_PRECHECK,
    before, after,
    /* Said plainly rather than left for a screen to work out. */
    changed: !!(before && after) && (before.loads !== after.loads ||
      before.reloads !== after.reloads || before.finishes !== after.finishes ||
      before.paid_minutes !== after.paid_minutes),
    make_good_still_first: !!(before && after) && before.first_order_id === after.first_order_id
  });
});
