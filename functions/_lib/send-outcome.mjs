/* THE SEND, AS THE SERVER KNOWS IT (Q3, approve-send-truth-1, Operator 5.0H.107)
 *
 * S1 ONE PERSISTENT SEND OUTCOME. After APPROVE & SEND the owner sees exactly one answer and it
 * survives a reload, because it is read from the server and nothing else:
 *   SENT      the last COMMITTED plan_commit, with its version, when, and to whom;
 *   NOT_SENT  a refused attempt for THIS plan (same input hash, same fingerprint) while the same
 *             validator still finds blockers — so the list shown is today's, not the refusal's;
 *   BLOCKED   nobody tried yet, and the validator finds blockers;
 *   READY     nothing stops it.
 * A refusal whose blockers were fixed is never shown again (S3): once the check is clean the answer
 * is READY, whatever plan_commits remembers.
 *
 * S5 SAVE AND REPLAN VISIBLY REPLANS. Every plan GET notes the plan it offered in a per-day ledger
 * (operator_settings `plan_ledger:<date>`, no migration): a number that goes up only when the plan
 * actually changed (who, order, or any time), and when. SAVE & RE-PLAN marks a request; the next plan
 * read answers it: "Replanned at 9:41 AM · plan 12", or "No change to the plan". The ledger is not
 * planner input and not in the input hash, and operator_settings carries no planning-authority
 * trigger, so noting a plan can never invalidate the token it was issued with. */
import { nowIso } from './db.mjs';

const LEDGER = (date) => 'plan_ledger:' + date;

/* FNV-1a, 32 bit: a short stable signature of what a plan says (who, order, every time). */
export function planSignature(assignments) {
  const parts = (assignments || []).map((a) => [String(a.driver_id), a.starts_at_barn || '', a.finishes || '',
    (a.load_segments || []).map((s) => (s && (s.leaves_barn || '')) + '/' + (s && (s.back_at_barn || ''))).join(','),
    (a.stops || []).map((st) => String(st.order_id) + '@' + (st.planned_arrival_min ?? '')).join(',')].join('|'));
  const str = parts.join('#');
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return ('00000000' + h.toString(16)).slice(-8);
}

export async function readLedger(db, date) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`)
    .bind(LEDGER(date)).first().catch(() => null);
  let v = null; try { v = row ? JSON.parse(row.value_json) : null; } catch { v = null; }
  return v && typeof v === 'object' ? v : { seq: 0, sig: null, at: null, pending: null, last_replan: null };
}

async function writeLedger(db, date, v, by) {
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
       updated_by = excluded.updated_by`).bind(LEDGER(date), JSON.stringify(v), nowIso(), by || 'plan').run();
}

/* SAVE & RE-PLAN was pressed: the next plan read says what it did. */
export async function requestReplan(db, date, { by = null, what = 'SAVE_AND_REPLAN' } = {}) {
  try {
    const v = await readLedger(db, date);
    v.pending = { requested_at: nowIso(), by, what, before_seq: Number(v.seq || 0), before_sig: v.sig || null };
    await writeLedger(db, date, v, by);
    return v.pending;
  } catch { return null; }
}

/* Called with the plan a GET is about to offer. Never throws: a ledger that cannot be written leaves
   the plan exactly as it was, and the screen says nothing it does not know. */
export async function notePlan(db, date, assignments, { nowMs = Date.now() } = {}) {
  try {
    const sig = planSignature(assignments);
    const v = await readLedger(db, date);
    const at = new Date(nowMs).toISOString();
    let dirty = false;
    if (v.sig !== sig) { v.seq = Number(v.seq || 0) + 1; v.sig = sig; v.at = at; dirty = true; }
    if (v.pending) {
      v.last_replan = { requested_at: v.pending.requested_at, at, what: v.pending.what,
        changed: v.pending.before_sig !== sig, plan_number: v.seq, before_number: v.pending.before_seq };
      v.pending = null; dirty = true;
    }
    if (dirty) await writeLedger(db, date, v, 'plan');
    return { number: v.seq, worked_out_at: v.at, last_replan: v.last_replan || null };
  } catch { return null; }
}

/* The last COMMITTED row, as every reader of "did it send" sees it. */
export function lastCommitView(r) {
  if (!r) return null;
  let res = null;
  try { res = r.result_json ? JSON.parse(r.result_json) : null; } catch { res = null; }
  return {
    idempotency_key: r.idempotency_key, status: r.status, plan_id: r.plan_id,
    input_hash: r.input_hash, created_at: r.created_at, created_by: r.created_by,
    plan_version: res && res.plan_version, routes: res && res.routes ? res.routes.length : null,
    sent_at: (res && res.sent_at) || r.created_at,
    drivers: res && Array.isArray(res.drivers)
      ? res.drivers.map((d) => d.driver_name || null).filter(Boolean)
      : null,
    driver_ids: res && Array.isArray(res.routes) ? res.routes.map((x) => x.driver_id) : null
  };
}

/* Driver names for a commit written before Q3 (no `drivers` in result_json). */
export async function withDriverNames(db, view) {
  if (!view || (view.drivers && view.drivers.length) || !(view.driver_ids || []).length) return view;
  try {
    const ids = view.driver_ids;
    const { results = [] } = await db.prepare(
      `SELECT id, display_name FROM drivers WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    const byId = new Map(results.map((d) => [String(d.id), d.display_name]));
    return { ...view, drivers: ids.map((id) => byId.get(String(id))).filter(Boolean) };
  } catch { return view; }
}

/* The one durable answer (S1). `check` is sendCheckSummary() of the plan on offer, or null on a sent
   day. */
export async function sendOutcome(db, { date, sent, lastCommit, inputHash = null, fingerprint = null, check = null }) {
  if (sent && lastCommit) {
    return { state: 'SENT', plan_version: lastCommit.plan_version, sent_at: lastCommit.sent_at,
      drivers: lastCommit.drivers || [], routes: lastCommit.routes };
  }
  let lastRefusal = null;
  try {
    lastRefusal = await db.prepare(
      `SELECT idempotency_key, reject_reason, input_hash, result_json, created_at FROM plan_commits
        WHERE delivery_date = ? AND status = 'REJECTED' AND created_at > ?
        ORDER BY created_at DESC LIMIT 1`).bind(date, (lastCommit && lastCommit.created_at) || '').first();
  } catch { lastRefusal = null; }
  let refusedFp = null;
  try { refusedFp = lastRefusal && lastRefusal.result_json ? JSON.parse(lastRefusal.result_json).fingerprint : null; } catch { refusedFp = null; }
  const blocked = !!(check && !check.ready);
  /* THIS plan was refused, and it is still not sendable: NOT SENT, with today's blockers. */
  if (lastRefusal && blocked && inputHash && lastRefusal.input_hash === inputHash &&
      (!fingerprint || !refusedFp || refusedFp === fingerprint)) {
    return { state: 'NOT_SENT', tried_at: lastRefusal.created_at, refusal: lastRefusal.reject_reason,
      count: check.count };
  }
  if (blocked) return { state: 'BLOCKED', count: check.count };
  if (check) return { state: 'READY' };
  return null;
}
