/* /api/operator/data-repair - FOUR OWNER REPAIRS THAT LEAVE THE EVIDENCE ALONE (data-repair-1).
 *
 *   GET  ?kind=<KIND>&<inputs>            → the preview: what is now, what it will be, the money consequence
 *   POST { kind, <inputs>, reason }       → the same preview (nothing is written)
 *   POST { kind, <inputs>, reason, confirm: true, write_key, ack?, preview_fingerprint? } → the repair
 *
 *   MOVE_PAST_SALE  entry_id, target_order_id | target_none (+ target_customer_name)   a past sale on the wrong customer
 *   TIP             route_stop_id, new_tip, driver_received (NONE | ALL | dollars)     a tip typed wrong, up or down
 *   TIP_SETTLE      correction_id                                                      the balance a tip correction left
 *   WRONG_DAY       entity_id, corrected_day (+ corrected_route_id)                    a record filed on the wrong day
 *   PARTIAL_PAY     compensation_id, amount, method, reason?, paid_at?                 a payment to a driver, in parts
 *
 * Every repair is an append-only row with who, when, why, before and after; none edits the evidence it
 * corrects; each is idempotent through its write_key (the same key twice is the same repair). The preview
 * is exactly what the commit will do, and the commit recomputes everything from the database as it is. See
 * functions/_lib/data-repair.mjs and functions/_lib/comp-payments.mjs. */

import { handler, json, fail, readJson } from '../../_lib/http.mjs';
import { requireOperator } from '../../_lib/guard.mjs';
import { runRepair, REPAIR_KINDS } from '../../_lib/data-repair.mjs';
import { previewPayment, recordPayment, payTruth } from '../../_lib/comp-payments.mjs';

const KINDS = [...REPAIR_KINDS, 'PARTIAL_PAY'];

async function dispatch(db, input, actor) {
  const kind = String(input.kind || '').toUpperCase();
  if (!KINDS.includes(kind)) return { status: 400, body: { ok: false, error: { code: 'UNKNOWN_KIND', message: 'Unknown repair. Use one of: ' + KINDS.join(', ') + '.' } } };
  if (kind === 'PARTIAL_PAY') {
    if (input.confirm !== true) return previewPayment(db, input);
    if (!input.write_key) return { status: 400, body: { ok: false, error: { code: 'WRITE_KEY_REQUIRED', message: 'A payment needs a write_key so that sending it twice is one payment, not two.' } } };
    return recordPayment(db, input, actor);
  }
  return runRepair(db, kind, input, actor);
}

export const onRequestGet = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const url = new URL(context.request.url);
  const input = Object.fromEntries(url.searchParams.entries());
  /* A GET never writes, whatever the query says. */
  delete input.confirm;
  for (const k of ['target_none', 'move_messages']) if (input[k] === 'true') input[k] = true;
  if (url.searchParams.get('view') === 'pay-truth') {
    const t = await payTruth(db, String(input.compensation_id || '').trim());
    return t ? json({ ok: true, truth: t }) : fail(404, 'NO_SUCH_PAY_RECORD', 'No such pay record');
  }
  const r = await dispatch(db, input, actor);
  return json(r.body, r.status);
});

export const onRequestPost = handler(async (context) => {
  const { denied, db, actor } = await requireOperator(context);
  if (denied) return denied;
  const body = await readJson(context.request);
  if (body === null) return fail(400, 'BAD_REQUEST', 'Body is not valid JSON');
  const r = await dispatch(db, body, actor);
  return json(r.body, r.status);
});
