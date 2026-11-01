/* /api/operator/correction-proposals — what a driver saw, and Lyle's decision on it
   (P2R, 2026-09-21).

     GET                                   → proposals still waiting on a decision
     POST { proposal_id, decision: 'APPROVE' | 'REJECT', note }

   A driver who finds the wrong package at the door PROPOSES a correction; nothing
   about the order, the route or the money moves until a person decides. APPROVE
   runs the one correction transaction (`_lib/stop-correction.mjs`) exactly once.
   REJECT changes nothing but the proposal.

   EXACTLY ONCE. The approval first CLAIMS the proposal — PROPOSED → APPLYING in a
   single conditional UPDATE — and only the request that won the claim applies.
   Two taps a moment apart, or a retry after a lost reply, cannot apply one
   correction twice. If the transaction fails the claim is released, so a failure
   leaves the proposal exactly where it was rather than stuck. */
import { handler, ok, badRequest, notFound, readJson, requireDb } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { nowIso, newId } from '../../_lib/db.mjs';
import { applyStopCorrection } from '../../_lib/stop-correction.mjs';
import { normalizeItems } from '../../_lib/order-items.mjs';

export const onRequestGet = handler(async (context) => {
  const { denied } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const { results = [] } = await db.prepare(
    `SELECT p.*, o.customer_name, d.display_name AS driver_name, r.route_date
       FROM order_correction_proposals p
       JOIN orders o ON o.id = p.order_id
       LEFT JOIN drivers d ON d.id = p.driver_id
       LEFT JOIN route_stops s ON s.id = p.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
      WHERE p.status = 'PROPOSED' ORDER BY p.created_at`).all().catch(() => ({ results: [] }));
  return ok({ proposals: results, count: results.length });
});

export const onRequestPost = handler(async (context) => {
  const { denied, actor } = await requireOperator(context); if (denied) return denied;
  const db = requireDb(context.env);
  const body = await readJson(context.request);
  if (body === null) return badRequest('Body is not valid JSON');
  const id = String(body.proposal_id || '').trim();
  const decision = String(body.decision || '').toUpperCase();
  if (!id) return badRequest('proposal_id is required');
  if (decision !== 'APPROVE' && decision !== 'REJECT') {
    return badRequest("decision must be 'APPROVE' or 'REJECT'");
  }
  const who = (actor && actor.identity) || 'operator';
  const ts = nowIso();

  const p = await db.prepare(`SELECT * FROM order_correction_proposals WHERE id = ?`).bind(id).first();
  if (!p) return notFound('No such proposal');
  if (p.status !== 'PROPOSED') {
    /* Already decided: the same answer, not a second decision. */
    return ok({ proposal_id: id, status: p.status, already_decided: true });
  }

  if (decision === 'REJECT') {
    const r = await db.prepare(
      `UPDATE order_correction_proposals
          SET status = 'REJECTED', decided_by = ?, decided_at = ?, decision_note = ?
        WHERE id = ? AND status = 'PROPOSED'`).bind(who, ts, body.note || null, id).run();
    await db.prepare(
      `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id,
         before_json, after_json, created_at)
       VALUES (?, 'OPERATOR', ?, 'CORRECTION_REJECTED', 'order', ?, ?, ?, ?)`
    ).bind(newId('aud'), who, p.order_id, JSON.stringify({ summary: p.from_summary }),
      JSON.stringify({ rejected: p.to_summary, proposal_id: id, note: body.note || null }), ts)
      .run().catch(() => null);
    return ok({ proposal_id: id, status: 'REJECTED', changed: false,
      already_decided: !(r && r.meta && r.meta.changes) });
  }

  /* ---- APPROVE ---- */
  const stop = await db.prepare(
    `SELECT s.id, s.order_id, s.status, s.route_id, s.standards_rev, s.wood_type,
            r.driver_id, r.status AS route_status, r.route_date,
            o.revision, o.customer_name, o.service, o.amount_override_cents,
            o.distance_state, o.distance_fee_cents, o.extra_work_cents, o.pricing_treatment, o.service_recovery_id
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE s.id = ?`).bind(p.route_stop_id).first();
  if (!stop) return notFound('The stop this proposal was about no longer exists');
  if (String(stop.status).toUpperCase() === 'CANCELED') {
    return badRequest((stop.customer_name || 'That customer') + ' cancelled. There is nothing to correct.',
      { changed: false });
  }
  /* THE ORDER MOVED SINCE THE DRIVER SAW IT. Approving would apply a correction to
     an order nobody at the door looked at. */
  if (p.expected_revision !== null && p.expected_revision !== undefined &&
      Number(p.expected_revision) !== Number(stop.revision)) {
    return badRequest('This order was changed after the driver proposed this. Look at the order ' +
      'again before approving — nothing was changed.',
      { changed: false, reload_required: true });
  }

  let items;
  try { items = JSON.parse(p.to_items_json); } catch { items = null; }
  const normalized = normalizeItems(items);
  if (normalized.error) return badRequest(normalized.error, { changed: false });

  /* CLAIM, THEN APPLY. Only the request that moves PROPOSED → APPLYING goes on. */
  const claim = await db.prepare(
    `UPDATE order_correction_proposals SET status = 'APPLYING', decided_by = ?, decided_at = ?
      WHERE id = ? AND status = 'PROPOSED'`).bind(who, ts, id).run();
  if (!(claim && claim.meta && claim.meta.changes)) {
    const now = await db.prepare(`SELECT status FROM order_correction_proposals WHERE id = ?`).bind(id).first();
    return ok({ proposal_id: id, status: now ? now.status : null, already_decided: true });
  }

  /* A THROWN READ MUST RELEASE THE CLAIM TOO (operator-silent-failures-1, B2). applyStopCorrection reads
     standards and items before its own try; a D1 error there used to escape as a 500 and leave the
     proposal APPLYING for ever (invisible to GET, "waiting" on the driver's phone). */
  let applied;
  try {
    applied = await applyStopCorrection(db, {
      stop, items: normalized.items, reason: p.reason + ' (proposed by the driver, approved by ' + who + ')',
      writeKey: 'approve_' + id, actorType: 'OPERATOR', actorId: who, auditAction: 'CORRECTION_APPROVED'
    });
  } catch (err) {
    applied = { ok: false, detail: String((err && err.message) || err) };
  }
  if (!applied.ok) {
    await db.prepare(
      `UPDATE order_correction_proposals SET status = 'PROPOSED', decided_by = NULL, decided_at = NULL
        WHERE id = ? AND status = 'APPLYING'`).bind(id).run().catch(() => null);
    return badRequest('That correction could not be applied. Nothing was changed.',
      { changed: false, detail: applied.detail });
  }
  await db.prepare(
    `UPDATE order_correction_proposals SET status = 'APPROVED', decision_note = ?
      WHERE id = ? AND status = 'APPLYING'`).bind(body.note || null, id).run();
  return ok({ proposal_id: id, status: 'APPROVED', changed: true,
    amount_due_cents: applied.amountCents,
    amount_due_display: '$' + (applied.amountCents / 100).toFixed(2) });
});
