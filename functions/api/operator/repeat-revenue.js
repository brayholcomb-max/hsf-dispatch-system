/* /api/operator/repeat-revenue — REORDER OPPORTUNITIES (Repeat Revenue 1).
 *
 * NOTHING HERE SENDS A TEXT. HSF drafts; a person sends from their own phone and says so.
 *
 *   GET                         the ranked queue with drafted words, what is coming up, why others
 *                               are not asked, and the season's numbers
 *   POST { id, action }         SENT | NOT_THIS_YEAR | REPLY (text, answer) | STOP (text?)
 *   POST { phone, action: 'STOP', text? }   record an opt-out for any number */

import { handler, ok, badRequest, notFound, readJson, testControlsEnabled } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { newId, nowIso, dollarStringFromCents, audit } from '../../_lib/db.mjs';
import { businessToday } from '../../_lib/business-date.mjs';
import { normalizePhone } from '../../_lib/canonical.mjs';
import { derive, rank, draftFor, whyWords, metrics, seasonOf, optOutFrom, POLICY } from '../../_lib/repeat-revenue.mjs';

const todayFor = (context, url) => {
  const asOf = url.searchParams.get('as_of');
  return asOf && testControlsEnabled(context.env) && /^\d{4}-\d{2}-\d{2}$/.test(asOf) ? asOf : businessToday();
};

export const onRequestGet = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const today = todayFor(context, url);
  const judged = await derive(db, today);
  const season = seasonOf(today);
  const { results: rows = [] } = await db.prepare(
    `SELECT r.*, o.customer_name, o.title, o.phone FROM reorder_opportunities r
       LEFT JOIN orders o ON o.id = r.anchor_order_id
      WHERE r.season = ? AND r.data_mode = 'PRODUCTION' AND r.state = 'ELIGIBLE'`).bind(season).all();
  const queue = rank(rows).map((r) => {
    const d = draftFor(r, actor);
    return {
      id: r.id, customer_name: r.customer_name, phone: r.phone, trigger_model: r.trigger_model,
      last_package: r.last_package, last_paid_date: r.last_paid_date,
      last_amount_display: dollarStringFromCents(r.last_amount_cents || 0),
      why: whyWords(r), window_closes_on: r.window_closes_on,
      draft: d.ok ? d.text : null, blocker: d.ok ? null : d.words
    };
  });
  const suppressed = {};
  for (const j of judged) if (j.state === 'SUPPRESSED') suppressed[j.suppress_reason] = (suppressed[j.suppress_reason] || 0) + 1;
  const upcoming = judged.filter((j) => j.state === 'UPCOMING' && j.next_date)
    .sort((a, b) => (a.next_date < b.next_date ? -1 : 1));
  return ok({
    today, season, count: queue.length, opportunities: queue,
    upcoming: { count: upcoming.length, next: upcoming.slice(0, 10).map((u) => ({ date: u.next_date, customer_name: u.customer_name })) },
    not_asked: suppressed,
    paid_customers: judged.length,
    metrics: await metrics(db, season),
    policy: { timing: POLICY.timing_mode, offer: POLICY.offer, sending: 'MANUAL: nothing is sent by HSF' }
  });
});

async function recordOptOut(db, phoneKey, found, text, actorId, sourceComm) {
  const ts = nowIso();
  await db.prepare(
    `INSERT INTO contact_consent_events (id, phone_key, scope, action, method, evidence_text, source_comm_id,
       recorded_by, occurred_at, recorded_at, data_mode) VALUES (?,?,?,?,?,?,?,?,?,?, 'PRODUCTION')`
  ).bind(newId('cns'), phoneKey, found.scope, found.wrong_number ? 'WRONG_NUMBER' : 'OPT_OUT',
    found.method, text || null, sourceComm || null, actorId, ts, ts).run();
}

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (!body) return badRequest('Body is not valid JSON');
  const action = String(body.action || '').toUpperCase();
  const who = (actor && actor.identity) || 'OPERATOR';
  const ts = nowIso();

  if (!body.id && body.phone && action === 'STOP') {
    const pk = normalizePhone(body.phone);
    if (pk.length !== 10) return badRequest('That is not a 10-digit phone number.');
    await recordOptOut(db, pk, optOutFrom(body.text) || { scope: 'ALL_TEXT', method: 'OPERATOR_TAP' }, body.text, who);
    await db.prepare(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = 'OPTED_OUT', updated_at = ?
                       WHERE phone_key = ? AND state IN ('ELIGIBLE','DRAFTED','APPROVED')`).bind(ts, pk).run();
    return ok({ opted_out: true, note: 'This number will not be offered for reorder texts again.' });
  }

  const row = await db.prepare(
    `SELECT r.*, o.customer_name, o.title FROM reorder_opportunities r LEFT JOIN orders o ON o.id = r.anchor_order_id
      WHERE r.id = ?`).bind(String(body.id || '')).first();
  if (!row) return notFound('No such reorder opportunity.');

  if (action === 'SENT') {
    if (row.sent_at) return ok({ id: row.id, already: true, note: 'Already marked sent. Nothing was recorded twice.' });
    if (row.state !== 'ELIGIBLE') return badRequest('This one is ' + row.state.toLowerCase().replace('_', ' ') + ', not waiting to be sent.');
    const d = draftFor(row, actor);
    if (!d.ok) return badRequest(d.words);
    const commId = newId('com');
    await db.batch([
      db.prepare(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status,
                    occurred_at, created_at, idempotency_key)
                  VALUES (?, ?, 'REORDER_ASK_SENT', 'SMS', ?, 'OPERATOR', ?, 'SENT', ?, ?, ?)`)
        .bind(commId, row.anchor_order_id, String(body.text || d.text), who, ts, ts, 'repeat:' + row.id),
      db.prepare(`UPDATE reorder_opportunities SET state = 'SENT_MANUALLY', approved_at = COALESCE(approved_at, ?),
                    approved_by = COALESCE(approved_by, ?), sent_at = ?, sent_by = ?, sent_comm_id = ?,
                    offer_code = NULL, discount_used_cents = 0, updated_at = ? WHERE id = ?`)
        .bind(ts, who, ts, who, commId, ts, row.id)
    ]);
    await audit(db, { actorType: 'OPERATOR', actorId: who, action: 'REORDER_ASK_SENT', entityType: 'reorder_opportunity',
      entityId: row.id, after: { sent_at: ts, comm_id: commId } });
    return ok({ id: row.id, sent: true, note: 'Marked sent. If they order in the next 45 days it counts as a reorder.' });
  }

  if (action === 'NOT_THIS_YEAR') {
    await db.prepare(`UPDATE reorder_opportunities SET state = 'SKIPPED', response = COALESCE(response, 'NOT_NOW'),
                        response_at = COALESCE(response_at, ?), updated_at = ? WHERE id = ?`).bind(ts, ts, row.id).run();
    return ok({ id: row.id, skipped: true, note: 'Not this season. They will not be offered again until next season.' });
  }

  if (action === 'REPLY' || action === 'STOP') {
    const text = String(body.text || '').trim();
    const found = action === 'STOP' ? (optOutFrom(text) || { scope: 'ALL_TEXT', method: 'OPERATOR_TAP' }) : optOutFrom(text);
    if (found) {
      await recordOptOut(db, row.phone_key, found, text, who, row.sent_comm_id);
      await db.prepare(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = ?, response = ?,
                          response_text = ?, response_at = ?, updated_at = ? WHERE id = ?`)
        .bind(found.wrong_number ? 'WRONG_NUMBER' : 'OPTED_OUT', found.wrong_number ? 'WRONG_NUMBER' : 'STOP',
          text || null, ts, ts, row.id).run();
      return ok({ id: row.id, opted_out: true,
        note: 'Recorded. This number will not be offered for reorder texts again.' });
    }
    const answer = ['YES_ORDER', 'NOT_NOW', 'OTHER', 'NO_REPLY'].includes(String(body.answer || '').toUpperCase())
      ? String(body.answer).toUpperCase() : 'OTHER';
    await db.prepare(`UPDATE reorder_opportunities SET response = ?, response_text = ?, response_at = ?, updated_at = ?,
                        state = CASE WHEN ? = 'NOT_NOW' THEN 'SKIPPED' ELSE state END WHERE id = ?`)
      .bind(answer, text || null, ts, ts, answer, row.id).run();
    return ok({ id: row.id, response: answer });
  }
  return badRequest('action must be SENT, NOT_THIS_YEAR, REPLY or STOP');
});
