/* DATA REPAIR 1: THREE OWNER REPAIRS THAT LEAVE THE EVIDENCE ALONE (data-repair-1).
 *
 *   MOVE_PAST_SALE   a past sale linked to the wrong customer (or to one it should not be linked to)
 *   TIP / TIP_SETTLE a tip typed wrong, corrected up or down; the balance it leaves, settled
 *   WRONG_DAY        a record filed against the wrong operating day, re-associated to the right one
 *
 * (The fourth repair, a part-payment to a driver, is functions/_lib/comp-payments.mjs.)
 *
 * THE RULES EVERY REPAIR HERE KEEPS
 *   NEVER REWRITE RAW EVIDENCE. The driver's own tip, the phone's own tap, the sale as it was entered
 *   are never edited. A repair is an append-only row (economic_corrections, tip_corrections,
 *   day_association_overrides) with who, when, why, before and after, and readers take the latest.
 *   NEVER DELETE OR RECREATE A SALE. The money line stays; only what it is linked to moves.
 *   PREVIEW FIRST, THEN AN EXPLICIT CONFIRM. A request without `confirm: true` writes nothing and says
 *   exactly what would change and what it means for the money. The commit recomputes everything from
 *   the database as it is now; it never trusts what the preview said.
 *   IDEMPOTENT. A commit needs a write_key. The key is spent in the same batch as the row, so the same
 *   key twice is the same repair (the original answer comes back) and two taps in flight make one.
 *   THE SERVER IS THE AUTHORITY. Every refusal is a code and a sentence; the screen only shows them.
 *   NO POLICY. Nothing here decides what a driver is paid or when pay starts; the preview shows what
 *   each rule would pay and leaves the choice where it was.
 *
 * Every function returns { status, body }. A preview is always 200 (a refusal is in the body, with
 * can_commit false); a refused commit carries the refusal's own status. */

import { newId, nowIso } from './db.mjs';
import { sha256Hex } from './auth.mjs';
import { businessDate, businessToday, businessClock, addDays } from './business-date.mjs';
import { customerAmountSql } from './price-truth.mjs';
import { ADJUSTED_SQL } from './money-by-driver.mjs';
import { effectiveTipSql, tipOf, openTipBalances } from './tip-truth.mjs';
import { LOAD_EVENT, currentAssociation, loadEventRouteSql } from './day-association.mjs';
import { factsStatement, barnArrivalOf, payEndFrom, payBasisConsequence, payStartBasis, ARRIVAL_LOAD_EVENTS }
  from './shift-evidence.mjs';
import { GO_INFERRED_LOAD_NOTE } from './onboard-inventory.mjs';

export const REPAIR_KINDS = ['MOVE_PAST_SALE', 'TIP', 'TIP_SETTLE', 'WRONG_DAY'];

const money = (c) => '$' + (Math.abs(Number(c) || 0) / 100).toFixed(2);
const signedMoney = (c) => (Number(c) < 0 ? '-' : '') + money(c);
const short = (id) => String(id || '').slice(-6);
const firstName = (n) => String(n || '').trim().replace(/^ZZ\s+/i, '').split(/\s+/)[0] || 'The driver';
const shortDay = (d) => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(String(d || '')); return m ? Number(m[1]) + '/' + Number(m[2]) : String(d || ''); };
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d);
const ms = (t) => { const x = Date.parse(t); return Number.isFinite(x) ? x : null; };
const row = (label, value) => ({ label, value });

const fail = (status, code, message, extra = {}) => ({ status, body: { ok: false, error: { code, message, ...extra } } });

export function cleanKey(k) {
  const s = String(k === undefined || k === null ? '' : k).trim();
  return /^[A-Za-z0-9:_.-]{8,80}$/.test(s) ? s : null;
}
export function cleanReason(r) {
  const s = String(r === undefined || r === null ? '' : r).trim().replace(/\s+/g, ' ');
  return s.length >= 3 ? s.slice(0, 500) : null;
}
/* "12.50", "$12.5", 1250 (cents, when asked for as cents) -> integer cents, or null. */
export function dollarsToCents(v) {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? Math.round(v * 100) : null;
  const t = String(v).replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const [w, f = ''] = t.split('.');
  return Number(w) * 100 + Number((f + '00').slice(0, 2));
}
const intCents = (v) => (v === undefined || v === null || v === '' ? null
  : (Number.isInteger(Number(v)) && Number(v) >= 0 ? Number(v) : NaN));

async function fingerprintOf(obj) { return (await sha256Hex(JSON.stringify(obj))).slice(0, 32); }

/* ------------------------------------------------------------------ THE SHARED FRAME */

const REPLAY_PREFIX = 'repair:';

/* A key already spent on a repair of this kind: the answer that repair gave, from its own audit row. */
async function replayOf(db, kind, key) {
  const k = await db.prepare(`SELECT scope FROM write_keys WHERE write_key = ?`).bind(REPLAY_PREFIX + key).first();
  if (!k) return null;
  const m = /^repair:([A-Z_]+):(.+)$/.exec(String(k.scope));
  if (!m) return { elsewhere: true };
  if (m[1] !== kind) return { elsewhere: true };
  const a = await db.prepare(`SELECT after_json, created_at, actor_id FROM audit_log WHERE id = ?`).bind(m[2]).first();
  let stored = null;
  try { stored = a && a.after_json ? JSON.parse(a.after_json).result : null; } catch { stored = null; }
  return { audit_id: m[2], result: stored, at: a && a.created_at, who: a && a.actor_id };
}

/* builder(db, input) -> { refusal?, missing?, preview, plan? }
   plan: { auditAction, entityType, entityId, before, after, result, statements(ts, auditId, ctx) } where the
   FIRST statement is the guarded effect: it changes a row only if the database is still as the preview read it. */
async function frame(db, kind, input, actor, builder) {
  const confirm = input.confirm === true;
  const key = cleanKey(input.write_key);
  const who = (actor && actor.identity) || 'OPERATOR';
  if (confirm) {
    if (!key) return fail(400, 'WRITE_KEY_REQUIRED', 'A repair needs a write_key so that sending it twice is one repair, not two.');
    const prior = await replayOf(db, kind, key);
    if (prior && prior.elsewhere) return fail(409, 'KEY_USED_ELSEWHERE', 'That write_key was already used for a different repair. Nothing was changed.');
    if (prior) {
      return { status: 200, body: { ok: true, ...(prior.result || {}), kind, committed: false, replayed: true, audit_id: prior.audit_id,
        note: 'That repair was already made with this key. Nothing was changed a second time.',
        ...(kind === 'MOVE_PAST_SALE' ? { totals_now: await ledgerTotals(db) } : {}) } };
    }
  }
  const b = await builder(db, input);
  const preview = b.preview || {};
  const missing = [...(b.missing || [])];
  const reason = cleanReason(input.reason);
  if (!b.refusal && !reason) missing.push('reason');
  const body = { ok: true, kind, step: 'PREVIEW', can_commit: !b.refusal && !missing.length,
    refusal: b.refusal ? { code: b.refusal.code, message: b.refusal.message } : null,
    missing, needs_ack: preview.needs_ack || [], ...preview };
  if (!confirm) return { status: 200, body };

  /* COMMIT. Everything below is checked against the database as it is now. */
  if (b.refusal) return fail(b.refusal.status || 409, b.refusal.code, b.refusal.message, { kind, committed: false });
  if (missing.length) {
    return fail(400, missing.includes('reason') ? 'REASON_REQUIRED' : 'INCOMPLETE',
      missing.includes('reason') ? 'Say why. The reason is kept with the repair.' : 'Something is missing: ' + missing.join(', ') + '.',
      { kind, committed: false, missing });
  }
  const acked = new Set(Array.isArray(input.ack) ? input.ack.map(String) : []);
  const unacked = (preview.needs_ack || []).filter((a) => !acked.has(a.code));
  if (unacked.length) return fail(409, 'ACK_REQUIRED', 'Confirm what the preview warned about: ' + unacked.map((a) => a.text).join(' '), { kind, committed: false, needs_ack: unacked });
  if (input.preview_fingerprint && String(input.preview_fingerprint) !== body.fingerprint) {
    return fail(409, 'CHANGED_SINCE_PREVIEW', 'This record changed after you looked at it. Look again before confirming.', { kind, committed: false });
  }

  const p = b.plan;
  const ts = nowIso();
  const auditId = newId('aud');
  const stmts = p.statements(ts, auditId, { who, reason, key });
  const result = { ...p.result, kind, committed: true, replayed: false, audit_id: auditId, reason, who, at: ts };
  const guardOk = stmts.shift();
  /* The audit row (who, when, why, before, after) is written only if the guarded effect was; the key is spent
     only if the audit was. One batch, so a key can never be spent without the repair or the reverse. */
  const guardedAudit = db.prepare(
    `INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at)
     SELECT ?, 'OPERATOR', ?, ?, ?, ?, ?, ?, ? WHERE ${p.effectExists.sql}`
  ).bind(auditId, who, p.auditAction, p.entityType, p.entityId,
    JSON.stringify({ ...p.before }),
    JSON.stringify({ ...p.after, reason, write_key: key, result }), ts, ...p.effectExists.binds);
  const spend = db.prepare(`INSERT INTO write_keys (write_key, scope, created_at)
                            SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM audit_log WHERE id = ?)`)
    .bind(REPLAY_PREFIX + key, 'repair:' + kind + ':' + auditId, ts, auditId);
  let res;
  try { res = await db.batch([guardOk, ...stmts, guardedAudit, spend]); }
  catch (err) {
    /* A rival with the same key won the race (its batch holds the key), or a table guard refused. */
    const rival = await replayOf(db, kind, key);
    if (rival && !rival.elsewhere) {
      return { status: 200, body: { ok: true, ...(rival.result || {}), kind, committed: false, replayed: true, audit_id: rival.audit_id,
        note: 'That repair was already made with this key. Nothing was changed a second time.' } };
    }
    return fail(409, 'NOT_APPLIED', 'Nothing was changed: ' + String((err && err.message) || err).slice(0, 160), { kind, committed: false });
  }
  const applied = res && res[0] && res[0].meta && res[0].meta.changes;
  if (!applied) {
    const rival = await replayOf(db, kind, key);
    if (rival && !rival.elsewhere) {
      return { status: 200, body: { ok: true, ...(rival.result || {}), kind, committed: false, replayed: true, audit_id: rival.audit_id } };
    }
    return fail(409, 'CHANGED_UNDERNEATH', 'This record changed while you were confirming. Nothing was changed. Look again.', { kind, committed: false });
  }
  const finished = p.after_commit ? await p.after_commit(result) : result;
  return { status: 200, body: { ok: true, ...finished } };
}

/* =========================================================================================== A. MOVE */

async function ledgerTotals(db) {
  const t = await db.prepare(
    `SELECT COUNT(*) AS lines, COALESCE(SUM(amount_cents), 0) AS charged_cents, COALESCE(SUM(received_cents), 0) AS received_cents,
            COALESCE(SUM(COALESCE(tip_cents, 0)), 0) AS tip_cents, COALESCE(SUM(COALESCE(difference_cents, 0)), 0) AS difference_cents
       FROM revenue_entries WHERE data_mode = 'PRODUCTION' AND status <> 'VOID'`).first();
  return { lines: Number(t.lines), charged_cents: Number(t.charged_cents), received_cents: Number(t.received_cents),
    tip_cents: Number(t.tip_cents), difference_cents: Number(t.difference_cents) };
}
const sameTotals = (a, b) => ['lines', 'charged_cents', 'received_cents', 'tip_cents', 'difference_cents'].every((k) => a[k] === b[k]);
const totalsWords = (t) => t.lines + ' lines, ' + money(t.charged_cents) + ' charged, ' + money(t.received_cents) + ' received, ' + money(t.tip_cents) + ' in tips';

async function ordersByIds(db, ids) {
  if (!ids.length) return [];
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.order_status, o.archived_at, o.planned_date, o.requested_date,
            COALESCE(o.planned_date, o.requested_date) AS day, ${customerAmountSql('o')} AS due_cents
       FROM orders o WHERE o.id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  return results;
}
/* Another live money line that already answers for an order: its own, one keyed to it, or another lump that names it. */
async function otherLineFor(db, orderId, exceptEntryId) {
  return db.prepare(
    `SELECT r.id, r.amount_cents, r.received_cents, r.source_type FROM revenue_entries r
      WHERE r.status <> 'VOID' AND r.id <> ?
        AND (r.order_id = ? OR r.source_key = 'HSF-ORDER-' || ?
             OR (r.covers_order_ids_json IS NOT NULL AND instr(r.covers_order_ids_json, '"' || ? || '"') > 0))
      LIMIT 1`).bind(exceptEntryId, orderId, orderId, orderId).first();
}
async function wasDelivered(db, orderId) {
  const r = await db.prepare(
    `SELECT 1 AS hit FROM orders o
      WHERE o.id = ? AND o.order_status = 'COMPLETED' AND o.archived_at IS NULL
        AND (EXISTS (SELECT 1 FROM past_deliveries p WHERE p.order_id = o.id)
             OR EXISTS (SELECT 1 FROM route_stops s JOIN completion_events e ON e.route_stop_id = s.id
                         WHERE s.order_id = o.id AND e.event_type = 'COMPLETE'))`).bind(orderId).first();
  return !!r;
}
const orderLabel = (o) => (o.customer_name || 'a customer') + ' (order ' + short(o.id) + (o.day ? ', ' + shortDay(o.day) : '') + ')';

async function candidateOrders(db, q) {
  const like = q ? '%' + String(q).toLowerCase().replace(/[%_]/g, '') + '%' : null;
  const { results = [] } = await db.prepare(
    `SELECT o.id, o.customer_name, o.order_status, COALESCE(o.planned_date, o.requested_date) AS day
       FROM orders o
      WHERE (o.data_mode IS NULL OR o.data_mode = 'PRODUCTION') AND o.practice_session_id IS NULL AND o.archived_at IS NULL
        ${like ? `AND lower(o.customer_name) LIKE ?` : ''}
      ORDER BY day DESC, o.created_at DESC LIMIT 40`).bind(...(like ? [like] : [])).all();
  return results.map((o) => ({ order_id: o.id, customer_name: o.customer_name, day: o.day, status: o.order_status,
    label: (o.customer_name || 'Customer') + ' · ' + (o.day || 'no date') + ' · ' + String(o.order_status || '').toLowerCase() }));
}

async function buildMove(db, input) {
  const entryId = String(input.entry_id || '').trim();
  if (!entryId) return { refusal: { status: 400, code: 'ENTRY_REQUIRED', message: 'Which sale?' }, preview: {} };
  const entry = await db.prepare(`SELECT * FROM revenue_entries WHERE id = ?`).bind(entryId).first();
  if (!entry) return { refusal: { status: 404, code: 'NO_SUCH_ENTRY', message: 'There is no such sale.' }, preview: {} };
  if (String(entry.status) === 'VOID') return { refusal: { status: 409, code: 'ENTRY_VOID', message: 'That sale was voided. It cannot be moved.' }, preview: {} };
  if (entry.source_type !== 'PAST_SALE' || entry.order_id || entry.data_mode !== 'PRODUCTION') {
    return { refusal: { status: 409, code: 'NOT_A_PAST_SALE', message: 'Only a past sale can be moved here. A delivery’s money belongs to its order.' }, preview: {} };
  }
  let links = [];
  try { links = JSON.parse(entry.covers_order_ids_json || '[]') || []; } catch { links = []; }
  links = [...new Set(links.map(String))].sort();
  const linkedOrders = await ordersByIds(db, links);
  const nameNow = entry.customer_name || null;
  const customerNow = linkedOrders.length ? linkedOrders.map(orderLabel).join(' + ')
    : (nameNow ? nameNow + ' (stand-alone sale, not linked to an order)' : 'no customer on record (stand-alone sale)');

  const totals = await ledgerTotals(db);
  const context = {
    entry: { id: entry.id, date: entry.occurred_date, what: entry.description, amount_cents: Number(entry.amount_cents),
      received_cents: Number(entry.received_cents), tip_cents: Number(entry.tip_cents || 0), method: entry.payment_method,
      customer_name: nameNow, linked_order_ids: links },
    candidates: await candidateOrders(db, input.q)
  };
  const nowRows = [
    row('Sale', money(entry.received_cents) + ' received on ' + shortDay(entry.occurred_date) +
      (entry.description ? ' for ' + entry.description : '') + (entry.payment_method ? ' by ' + String(entry.payment_method).toLowerCase() : '')),
    row('Customer now', customerNow),
    row('Linked to', links.length ? links.map((id) => 'order ' + short(id)).join(', ') : 'no order')
  ];

  /* THE TARGET */
  const wantOrder = String(input.target_order_id || '').trim();
  const wantNone = input.target_none === true || String(input.target || '').toUpperCase() === 'NONE';
  const newName = String(input.target_customer_name || '').trim().replace(/\s+/g, ' ') || null;
  const base = { context, preview: { now: nowRows, will_be: [], consequence: [], warnings: [], needs_ack: [], context } };

  if (input.move_messages === true) {
    return { ...base, refusal: { status: 409, code: 'MESSAGES_NOT_MOVABLE',
      message: 'A past sale has no message history of its own: messages belong to the orders they were about and stay with them. Nothing was changed.' } };
  }
  if (!wantOrder && !wantNone) return { ...base, missing: ['target'] };

  let targetIds = [], targetOrder = null, nameAfter = nameNow, customerAfter;
  if (wantOrder) {
    const [t] = await ordersByIds(db, [wantOrder]);
    if (!t) return { ...base, refusal: { status: 404, code: 'NO_SUCH_TARGET', message: 'That customer’s order does not exist. Nothing was changed.' } };
    if (JSON.stringify(links) === JSON.stringify([t.id])) {
      return { ...base, refusal: { status: 409, code: 'SAME_TARGET', message: 'This sale is already linked to ' + orderLabel(t) + '. There is nothing to move.' } };
    }
    targetIds = [t.id]; targetOrder = t; nameAfter = t.customer_name || nameNow;
    customerAfter = orderLabel(t);
  } else {
    if (!links.length && (!newName || newName === nameNow)) {
      return { ...base, refusal: { status: 409, code: 'SAME_TARGET', message: 'This sale is already a stand-alone sale' +
        (nameNow ? ' for ' + nameNow : '') + '. There is nothing to move.' } };
    }
    nameAfter = newName || nameNow;
    customerAfter = (nameAfter || 'no customer name') + ' (stand-alone sale, not linked to an order)';
  }
  const targetJson = targetIds.length ? JSON.stringify(targetIds) : null;

  const warnings = [], ack = [], consequence = [];
  /* The orders this sale stops covering: do they still have a money line? */
  for (const o of linkedOrders.filter((x) => !targetIds.includes(x.id))) {
    const other = await otherLineFor(db, o.id, entry.id);
    if (other) {
      consequence.push('Order ' + short(o.id) + ' (' + (o.customer_name || 'customer') + ') keeps its own money line (' + money(other.amount_cents) + '). Nothing is lost there.');
    } else if (await wasDelivered(db, o.id)) {
      ack.push({ code: 'REBOOK_' + short(o.id), text: 'Order ' + short(o.id) + ' (' + (o.customer_name || 'customer') + ') was delivered and this sale is its only money line. After the move the next reconciliation books a charge of ' +
        money(o.due_cents) + ' for it, so that money would be counted twice if this sale really paid for it.' });
    } else {
      warnings.push('Order ' + short(o.id) + ' (' + (o.customer_name || 'customer') + ') will no longer be covered by this sale. It is not delivered yet, so nothing is booked for it now.');
    }
  }
  if (targetOrder) {
    const own = await otherLineFor(db, targetOrder.id, entry.id);
    if (own) {
      ack.push({ code: 'TARGET_HAS_OWN_LINE', text: orderLabel(targetOrder) + ' already has its own money line (' + money(own.amount_cents) +
        '). Linking this sale to it keeps both counted, and the order will read as covered twice.' });
    }
    if (targetOrder.archived_at || ['CANCELED', 'VOID'].includes(String(targetOrder.order_status || '').toUpperCase())) {
      warnings.push(orderLabel(targetOrder) + ' is ' + String(targetOrder.order_status || 'archived').toLowerCase() + '.');
    }
    if (Number(targetOrder.due_cents) && Number(targetOrder.due_cents) !== Number(entry.amount_cents)) {
      warnings.push('The order was charged ' + money(targetOrder.due_cents) + ' and this sale is ' + money(entry.amount_cents) + '.');
    }
    consequence.push('From now on ' + orderLabel(targetOrder) + ' counts as covered by this ' + money(entry.amount_cents) + ' sale, so confirming that day does not book it again.');
  } else {
    consequence.push('The sale becomes a stand-alone sale. It covers no order.');
  }
  consequence.unshift('Money totals do not change. Before and after: ' + totalsWords(totals) + '.');
  /* WHERE THE MESSAGES ARE, so "not moved" can be seen: messages belong to orders, and this repair reassigns none. */
  const msgCount = async (id) => Number((await db.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE order_id = ?`).bind(id).first()).n || 0);
  const leaving = linkedOrders.filter((x) => !targetIds.includes(x.id));
  const msgBits = [];
  for (const o of leaving) msgBits.push(await msgCount(o.id) + ' on order ' + short(o.id));
  if (targetOrder) msgBits.push(await msgCount(targetOrder.id) + ' on order ' + short(targetOrder.id));
  consequence.push('Message history stays exactly where it is' + (msgBits.length ? ' (' + msgBits.join(', ') + ')' : '') +
    '. Messages belong to orders, and this repair reassigns none.');
  consequence.push('The sale is not deleted or recreated: its amount, date, method and id are untouched. The old link and name stay on the record as history.');

  const willBe = [
    row('Customer after', customerAfter),
    row('Linked to', targetIds.length ? targetIds.map((id) => 'order ' + short(id)).join(', ') : 'no order'),
    row('Totals', 'unchanged (' + totalsWords(totals) + ')'),
    row('Messages', 'not moved')
  ];
  const fp = await fingerprintOf({ kind: 'MOVE', id: entry.id, up: entry.updated_at, links, nameNow, targetJson, nameAfter });
  const preview = { now: nowRows, will_be: willBe, consequence, warnings, needs_ack: ack, context, totals: { before: totals, unchanged: true }, fingerprint: fp };

  const changedName = (nameAfter || null) !== (nameNow || null);
  const changedLink = (targetJson || null) !== (entry.covers_order_ids_json || null);
  if (!changedName && !changedLink) {
    return { ...base, preview, refusal: { status: 409, code: 'SAME_TARGET', message: 'Nothing would change.' } };
  }
  const source = targetIds.length ? 'OWNER_RELINK' : 'OWNER_UNLINK';
  const plan = {
    auditAction: 'PAST_SALE_MOVED', entityType: 'revenue_entry', entityId: entry.id,
    before: { covers_order_ids: links, customer_name: nameNow, totals },
    after: { covers_order_ids: targetIds, customer_name: nameAfter, source },
    effectExists: { sql: `EXISTS (SELECT 1 FROM revenue_entries WHERE id = ? AND updated_at = ?)`, binds: [entry.id, null] },
    result: { entry_id: entry.id, from: { customer: customerNow, linked_order_ids: links, customer_name: nameNow },
      to: { customer: customerAfter, linked_order_ids: targetIds, customer_name: nameAfter }, source,
      messages_moved: 0, totals: { before: totals, after: null, unchanged: null } },
    statements(ts, _auditId, ctx) {
      this.effectExists.binds[1] = ts;
      const corr = (field, oldV, newV) => db.prepare(
        `INSERT INTO economic_corrections (id, revenue_entry_id, source_key, field, old_value, new_value, actor, source, reason, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM revenue_entries WHERE id = ? AND updated_at = ?)`
      ).bind(newId('ecor'), entry.id, entry.source_key || null, field, oldV === null || oldV === undefined ? null : String(oldV),
        newV === null || newV === undefined ? null : String(newV), ctx.who, source, ctx.reason, ts, entry.id, ts);
      const out = [db.prepare(
        `UPDATE revenue_entries SET covers_order_ids_json = ?, customer_name = ?, updated_at = ?
          WHERE id = ? AND status <> 'VOID' AND source_type = 'PAST_SALE' AND order_id IS NULL AND updated_at = ?`
      ).bind(targetJson, nameAfter, ts, entry.id, entry.updated_at)];
      if (changedLink) out.push(corr('covers_order_ids_json', entry.covers_order_ids_json, targetJson));
      if (changedName) out.push(corr('customer_name', nameNow, nameAfter));
      return out;
    },
    async after_commit(result) {
      const after = await ledgerTotals(db);
      return { ...result, totals: { before: totals, after, unchanged: sameTotals(totals, after) } };
    }
  };
  /* The updated_at the effect is guarded on is the one it just wrote. */
  return { preview, plan };
}

export const previewMovePastSale = (db, input, actor) => frame(db, 'MOVE_PAST_SALE', { ...input, confirm: false }, actor, buildMove);
export const movePastSale = (db, input, actor) => frame(db, 'MOVE_PAST_SALE', input, actor, buildMove);

/* ======================================================================================== B. TIP */

async function stopForTip(db, stopId) {
  return db.prepare(
    `SELECT s.id, s.status AS stop_status, s.order_id, s.finalized_amount_cents, r.id AS route_id, r.route_date, r.driver_id,
            r.data_mode, r.practice_session_id, d.display_name AS driver_name, o.customer_name, o.amount_due_cents,
            p.method, p.verified_amount_cents, p.reconciliation_status, p.custody_state, p.tip_cents AS raw_tip_cents,
            ${ADJUSTED_SQL} AS adjusted_cents
       FROM route_stops s
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
       LEFT JOIN drivers d ON d.id = r.driver_id
       LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE s.id = ?`).bind(stopId).first();
}
async function driverTipsThatDay(db, driverId, day) {
  const r = await db.prepare(
    `SELECT COALESCE(SUM(COALESCE(${effectiveTipSql('s.id', 'p.tip_cents')}, 0)), 0) AS cents
       FROM route_stops s JOIN routes r ON r.id = s.route_id LEFT JOIN payment_status p ON p.route_stop_id = s.id
      WHERE r.driver_id = ? AND r.route_date = ? AND r.status <> 'CANCELED' AND s.status = 'COMPLETE'`).bind(driverId, day).first();
  return Number((r && r.cents) || 0);
}

async function buildTip(db, input) {
  const stopId = String(input.route_stop_id || '').trim();
  if (!stopId) {
    /* From a driver's pay line: that driver's deliveries on that day, with the tip each is held to. */
    const driverId = String(input.driver_id || '').trim(), day = String(input.date || '').trim();
    if (driverId && isDay(day)) {
      const { results = [] } = await db.prepare(
        `SELECT s.id AS route_stop_id, o.customer_name, p.method, p.verified_amount_cents,
                COALESCE(${effectiveTipSql('s.id', 'p.tip_cents')}, 0) AS tip_cents
           FROM route_stops s JOIN routes r ON r.id = s.route_id JOIN orders o ON o.id = s.order_id
           LEFT JOIN payment_status p ON p.route_stop_id = s.id
          WHERE r.driver_id = ? AND r.route_date = ? AND r.status <> 'CANCELED' AND s.status = 'COMPLETE'
            AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
          ORDER BY s.stop_sequence`).bind(driverId, day).all();
      return { preview: { now: [], will_be: [], consequence: [], warnings: [], needs_ack: [],
        context: { candidates: results.map((x) => ({ route_stop_id: x.route_stop_id, customer_name: x.customer_name,
          tip_cents: Number(x.tip_cents), method: x.method, paid_cents: x.verified_amount_cents === null ? null : Number(x.verified_amount_cents) })) } },
        missing: ['route_stop_id'] };
    }
    return { refusal: { status: 400, code: 'STOP_REQUIRED', message: 'Which delivery?' }, preview: {} };
  }
  const s = await stopForTip(db, stopId);
  if (!s) return { refusal: { status: 404, code: 'NO_SUCH_DELIVERY', message: 'There is no such delivery.' }, preview: {} };
  if (String(s.data_mode || 'PRODUCTION') !== 'PRODUCTION' || s.practice_session_id) {
    return { refusal: { status: 409, code: 'NOT_PRODUCTION', message: 'Practice deliveries have no tips to correct.' }, preview: {} };
  }
  if (String(s.stop_status).toUpperCase() !== 'COMPLETE') {
    return { refusal: { status: 409, code: 'NOT_DELIVERED', message: 'A tip belongs to a delivery that was made. This one was not.' }, preview: {} };
  }
  const tip = await tipOf(db, stopId);
  const old = tip.effective_cents;
  const who = firstName(s.driver_name);
  const due = s.adjusted_cents !== null && s.adjusted_cents !== undefined ? Number(s.adjusted_cents)
    : Number(s.finalized_amount_cents ?? s.amount_due_cents ?? 0);
  const paid = s.verified_amount_cents === null || s.verified_amount_cents === undefined ? null : Number(s.verified_amount_cents);
  const nowRows = [
    row('Delivery', (s.customer_name || 'Customer') + ' on ' + shortDay(s.route_date) + ' (driver ' + who + ')'),
    row('Charged', money(due) + (paid === null ? ', no payment amount recorded' : ', customer handed over ' + money(paid) + (s.method ? ' by ' + String(s.method).toLowerCase() : ''))),
    row('Tip now', money(old) + (tip.correction ? ' (already corrected once; the driver reported ' + money(tip.raw_cents) + ')' : ' (as the driver reported it)'))
  ];
  const context = { route_stop_id: s.id, order_id: s.order_id, driver_id: s.driver_id, driver_name: s.driver_name, route_date: s.route_date,
    customer_name: s.customer_name, due_cents: due, paid_cents: paid, method: s.method, raw_tip_cents: tip.raw_cents, tip_cents: old,
    corrected: !!tip.correction };
  const base = { preview: { now: nowRows, will_be: [], consequence: [], warnings: [], needs_ack: [], context } };

  const hasNew = (input.new_tip_cents !== undefined && input.new_tip_cents !== null && input.new_tip_cents !== '')
    || (input.new_tip !== undefined && input.new_tip !== null && input.new_tip !== '');
  const newCents = !hasNew ? null : (input.new_tip_cents !== undefined && input.new_tip_cents !== null && input.new_tip_cents !== ''
    ? intCents(input.new_tip_cents) : dollarsToCents(input.new_tip));
  if (hasNew && (newCents === null || Number.isNaN(newCents) || newCents < 0 || newCents > 500000)) {
    return { ...base, refusal: { status: 400, code: 'BAD_TIP', message: 'A tip is between $0.00 and $5,000.00.' } };
  }
  if (hasNew && newCents === old) {
    return { ...base, refusal: { status: 409, code: 'SAME_TIP', message: 'The tip is already ' + money(old) + '. There is nothing to correct.' } };
  }

  /* WHAT THE DRIVER ALREADY HAS OF IT: the owner says, because HSF has no payout record to read. */
  let received = null;
  const hasReceived = (input.driver_received_cents !== undefined && input.driver_received_cents !== null && input.driver_received_cents !== '')
    || (input.driver_received !== undefined && input.driver_received !== null && input.driver_received !== '');
  if (hasReceived) {
    if (input.driver_received_cents !== undefined && input.driver_received_cents !== null && input.driver_received_cents !== '') received = intCents(input.driver_received_cents);
    else {
      const w = String(input.driver_received).trim().toUpperCase();
      received = w === 'NONE' ? 0 : (w === 'ALL' ? old : dollarsToCents(input.driver_received));
    }
  }
  const lacks = [];
  if (!hasNew) lacks.push('new_tip');
  if (!hasReceived) lacks.push('driver_received');
  if (lacks.length) return { ...base, missing: lacks };
  if (received === null || Number.isNaN(received) || received < 0 || received > Math.max(old, newCents)) {
    return { ...base, refusal: { status: 400, code: 'BAD_RECEIVED', message: 'What the driver already has of this tip is between $0.00 and ' + money(Math.max(old, newCents)) + '.' } };
  }
  const balance = received - newCents;     // + the driver owes HSF back, - HSF owes the driver

  const tipsBefore = await driverTipsThatDay(db, s.driver_id, s.route_date);
  const tipsAfter = tipsBefore - old + newCents;
  const warnings = [];
  const consequence = [
    'The tip on this delivery changes from ' + money(old) + ' to ' + money(newCents) + ' (' + (newCents > old ? 'up ' : 'down ') + money(newCents - old) + ').',
    who + '’s tips for ' + shortDay(s.route_date) + ' go from ' + money(tipsBefore) + ' to ' + money(tipsAfter) + '. A tip is the driver’s money and never HSF revenue.',
    'HSF’s own figures do not change: charged ' + money(due) + (paid === null ? '' : ', received from the customer ' + money(paid)) + ', and its ledger line is not touched.'
  ];
  if (paid !== null) {
    const over = Math.max(0, paid - due);
    if (newCents > over) {
      warnings.push('The customer handed over ' + money(paid) + ' for a ' + money(due) + ' delivery, which leaves ' + money(over) +
        ' above the price, and the corrected tip is ' + money(newCents) + '. The tip is more than was paid above the price.');
    } else if (over > newCents) {
      warnings.push(money(over - newCents) + ' of what the customer handed over is above the price and is not explained by the corrected tip. It is not counted as HSF money until someone says what it was.');
    }
  }
  if (balance === 0) {
    consequence.push(who + ' already has ' + money(received) + ' of it. That is exactly the corrected tip, so nothing is owed either way.');
  } else if (balance > 0) {
    consequence.push(who + ' already has ' + money(received) + ' and the corrected tip is ' + money(newCents) + ': ' + who + ' owes HSF ' + money(balance) +
      ' back. What was already paid is left exactly as it is. This stays on your list until you settle it.');
  } else {
    consequence.push(who + ' already has ' + money(received) + ' and the corrected tip is ' + money(newCents) + ': HSF owes ' + who + ' ' + money(-balance) +
      '. What was already paid is left exactly as it is. This stays on your list until you settle it.');
  }
  consequence.push('The driver’s own report (' + money(tip.raw_cents) + ') is kept. This adds a correction beside it.');
  const willBe = [
    row('Tip after', money(newCents)),
    row(who + ' already has', money(received)),
    row('Balance', balance === 0 ? 'nothing owed either way' : (balance > 0 ? who + ' owes HSF ' + money(balance) : 'HSF owes ' + who + ' ' + money(-balance)))
  ];
  const fp = await fingerprintOf({ kind: 'TIP', id: s.id, raw: tip.raw_cents, last: tip.correction ? tip.correction.id : null, newCents, received });
  const preview = { now: nowRows, will_be: willBe, consequence, warnings, needs_ack: [], context, fingerprint: fp,
    tip: { old_cents: old, new_cents: newCents, raw_cents: tip.raw_cents, driver_received_cents: received, balance_cents: balance,
      driver_tips_before_cents: tipsBefore, driver_tips_after_cents: tipsAfter, hsf_figures_changed: false } };

  const lastId = tip.correction ? tip.correction.id : '';
  const plan = {
    auditAction: 'TIP_CORRECTED', entityType: 'route_stop', entityId: s.id,
    before: { tip_cents: old, raw_tip_cents: tip.raw_cents, corrected_before: !!tip.correction },
    after: { tip_cents: newCents, driver_received_cents: received, balance_cents: balance },
    effectExists: { sql: `EXISTS (SELECT 1 FROM tip_corrections WHERE id = ?)`, binds: [null] },
    result: { route_stop_id: s.id, tip: preview.tip, balance_open: balance !== 0, driver_name: s.driver_name },
    statements(ts, _auditId, ctx) {
      const id = newId('tipc');
      this.effectExists.binds[0] = id;
      this.result.correction_id = id;
      return [db.prepare(
        `INSERT INTO tip_corrections (id, kind, route_stop_id, order_id, driver_id, delivery_date, raw_tip_cents, old_tip_cents,
                                      new_tip_cents, driver_received_cents, balance_cents, reason, actor, write_key, consequence_json, created_at)
         SELECT ?, 'CORRECTION', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE COALESCE((SELECT t.id FROM tip_corrections t WHERE t.route_stop_id = ? AND t.kind = 'CORRECTION'
                           ORDER BY t.created_at DESC, t.rowid DESC LIMIT 1), '') = ?
            AND COALESCE((SELECT p.tip_cents FROM payment_status p WHERE p.route_stop_id = ?), 0) = ?`
      ).bind(id, s.id, s.order_id, s.driver_id, s.route_date, tip.raw_cents, old, newCents, received, balance, ctx.reason, ctx.who,
        ctx.key, JSON.stringify({ warnings, tips_before: tipsBefore, tips_after: tipsAfter }), ts, s.id, lastId, s.id, tip.raw_cents)];
    }
  };
  return { preview, plan };
}
export const previewTipCorrection = (db, input, actor) => frame(db, 'TIP', { ...input, confirm: false }, actor, buildTip);
export const correctTip = (db, input, actor) => frame(db, 'TIP', input, actor, buildTip);

/* SETTLING A TIP BALANCE: the money moved (the driver paid it back, or HSF paid him), and the item stops being asked about. */
async function buildTipSettle(db, input) {
  const id = String(input.correction_id || '').trim();
  if (!id) return { refusal: { status: 400, code: 'CORRECTION_REQUIRED', message: 'Which tip balance?' }, preview: {} };
  const c = await db.prepare(
    `SELECT t.*, d.display_name AS driver_name, o.customer_name FROM tip_corrections t
       LEFT JOIN drivers d ON d.id = t.driver_id LEFT JOIN orders o ON o.id = t.order_id WHERE t.id = ?`).bind(id).first();
  if (!c || c.kind !== 'CORRECTION') return { refusal: { status: 404, code: 'NO_SUCH_CORRECTION', message: 'There is no such tip correction.' }, preview: {} };
  const settled = await db.prepare(`SELECT id FROM tip_corrections WHERE kind = 'SETTLEMENT' AND settles_id = ?`).bind(id).first();
  const newer = await db.prepare(
    `SELECT id FROM tip_corrections WHERE route_stop_id = ? AND kind = 'CORRECTION'
        AND (created_at > ? OR (created_at = ? AND rowid > (SELECT rowid FROM tip_corrections WHERE id = ?))) LIMIT 1`).bind(c.route_stop_id, c.created_at, c.created_at, id).first();
  const who = firstName(c.driver_name);
  const bal = Number(c.balance_cents);
  const nowRows = [row('Tip correction', (c.customer_name || 'Delivery') + ' ' + shortDay(c.delivery_date) + ': ' + money(c.old_tip_cents) + ' to ' + money(c.new_tip_cents)),
    row('Balance', bal === 0 ? 'none' : (bal > 0 ? who + ' owes HSF ' + money(bal) : 'HSF owes ' + who + ' ' + money(-bal)))];
  const base = { preview: { now: nowRows, will_be: [], consequence: [], warnings: [], needs_ack: [], context: { correction_id: id } } };
  if (settled) return { ...base, refusal: { status: 409, code: 'ALREADY_SETTLED', message: 'This balance was already settled.' } };
  if (newer) return { ...base, refusal: { status: 409, code: 'SUPERSEDED', message: 'This tip was corrected again after this balance. Settle the newer one.' } };
  if (bal === 0) return { ...base, refusal: { status: 409, code: 'NO_BALANCE', message: 'There is no balance to settle.' } };
  const willBe = [row('After', 'settled: ' + (bal > 0 ? who + ' has paid HSF ' + money(bal) + ' back' : 'HSF has paid ' + who + ' ' + money(-bal)))];
  const consequence = ['Nothing is paid or collected by this. It records that the money has moved, and the item leaves your list.',
    'The tip correction and what was paid before it are left exactly as they are.'];
  const fp = await fingerprintOf({ kind: 'SETTLE', id, bal });
  const preview = { now: nowRows, will_be: willBe, consequence, warnings: [], needs_ack: [], context: { correction_id: id }, fingerprint: fp };
  const plan = {
    auditAction: 'TIP_BALANCE_SETTLED', entityType: 'route_stop', entityId: c.route_stop_id,
    before: { balance_cents: bal, correction_id: id }, after: { settled: true },
    effectExists: { sql: `EXISTS (SELECT 1 FROM tip_corrections WHERE id = ?)`, binds: [null] },
    result: { correction_id: id, settled: true, balance_cents: bal },
    statements(ts, _auditId, ctx) {
      const sid = newId('tipc');
      this.effectExists.binds[0] = sid;
      this.result.settlement_id = sid;
      return [db.prepare(
        `INSERT INTO tip_corrections (id, kind, route_stop_id, order_id, driver_id, delivery_date, raw_tip_cents, old_tip_cents, new_tip_cents,
                                      driver_received_cents, balance_cents, settles_id, reason, actor, write_key, created_at)
         SELECT ?, 'SETTLEMENT', route_stop_id, order_id, driver_id, delivery_date, raw_tip_cents, old_tip_cents, new_tip_cents,
                driver_received_cents, balance_cents, id, ?, ?, ?, ?
           FROM tip_corrections
          WHERE id = ? AND kind = 'CORRECTION'
            AND NOT EXISTS (SELECT 1 FROM tip_corrections s WHERE s.kind = 'SETTLEMENT' AND s.settles_id = ?)`
      ).bind(sid, ctx.reason, ctx.who, ctx.key, ts, id, id)];
    }
  };
  return { preview, plan };
}
export const previewTipSettle = (db, input, actor) => frame(db, 'TIP_SETTLE', { ...input, confirm: false }, actor, buildTipSettle);
export const settleTipBalance = (db, input, actor) => frame(db, 'TIP_SETTLE', input, actor, buildTipSettle);

/* ================================================================================== C. WRONG DAY */

const ARRIVAL_SQL = `('LOAD_STARTED', 'LOAD_COUNTED', 'LOAD_CONFIRMED')`;
const qualifiesAsArrival = (e) => Number(e.load_index) === 1 && ARRIVAL_LOAD_EVENTS.includes(e.event) && String(e.note || '') !== GO_INFERRED_LOAD_NOTE;

/* One route's barn arrival and what each pay-start rule would pay, as it is now, or with one record added or taken away. */
async function arrivalView(db, routeId, { add = null, removeId = null, policy, hourly }) {
  const f = await factsStatement(db, 'r.id = ?', [routeId]).first();
  if (!f) return null;
  const g = { ...f };
  if (removeId) {
    const r = await db.prepare(
      `SELECT MIN(COALESCE(le.client_created_at, le.created_at)) AS t FROM route_load_events le
        WHERE ${loadEventRouteSql('le')} = ? AND le.id <> ? AND le.load_index = 1 AND le.event IN ${ARRIVAL_SQL}
          AND COALESCE(le.note, '') <> ?`).bind(routeId, removeId, GO_INFERRED_LOAD_NOTE).first();
    g.load_arrival_at = r ? r.t : null;
  }
  if (add && qualifiesAsArrival(add) && (!g.load_arrival_at || ms(add.at) < ms(g.load_arrival_at))) g.load_arrival_at = add.at;
  const arrival = barnArrivalOf(g);
  const pay = payBasisConsequence({ arrivalAt: arrival, departedAt: f.departed_at || null, endAt: payEndFrom(f), hourlyCents: hourly, policy });
  return { route_id: routeId, route_date: f.route_date, driver_name: f.driver_name, barn_arrival_at: arrival,
    barn_arrival_clock: arrival ? businessClock(Date.parse(arrival)) : null, departed_at: f.departed_at || null, pay };
}
const viewWords = (v) => v
  ? shortDay(v.route_date) + ': barn arrival ' + (v.barn_arrival_clock || 'not recorded') + '. ' + v.pay.says + '.'
  : 'no route';

async function eventCandidates(db, driverId, day) {
  if (!driverId || !isDay(day)) return [];
  const from = addDays(day, -60), to = addDays(day, 60);
  const { results = [] } = await db.prepare(
    `SELECT le.id, le.event, le.load_index, le.note, le.route_id, le.delivery_date,
            COALESCE(le.client_created_at, le.created_at) AS at, ${loadEventRouteSql('le')} AS eff_route
       FROM route_load_events le
      WHERE le.driver_id = ? AND le.delivery_date BETWEEN ? AND ?
      ORDER BY at ASC`).bind(driverId, from, to).all();
  const routeDay = new Map();
  const dayOf = async (rid) => {
    if (!routeDay.has(rid)) {
      const r = await db.prepare(`SELECT route_date FROM routes WHERE id = ?`).bind(rid).first();
      routeDay.set(rid, r ? r.route_date : null);
    }
    return routeDay.get(rid);
  };
  const out = [];
  for (const e of results) {
    const happened = businessDate(Date.parse(e.at));
    const filedOn = await dayOf(e.eff_route);
    if (happened === filedOn) continue;
    /* Only what concerns THIS day: it happened on it but is filed elsewhere, or is filed on it but happened elsewhere. */
    if (happened !== day && filedOn !== day) continue;
    out.push({ id: e.id, event: e.event, load_index: Number(e.load_index), at: e.at, clock: businessClock(Date.parse(e.at)),
      happened_on: happened, filed_on: filedOn, route_id: e.eff_route,
      words: e.event.replace(/_/g, ' ').toLowerCase() + ' at ' + businessClock(Date.parse(e.at)) + ' on ' + shortDay(happened) + ', filed under ' + shortDay(filedOn) });
  }
  return out;
}

async function buildWrongDay(db, input) {
  const entityId = String(input.entity_id || input.event_id || '').trim();
  const driverId = String(input.driver_id || '').trim();
  const day = String(input.date || '').trim();
  const candidates = driverId && day ? await eventCandidates(db, driverId, day) : [];
  if (!entityId) return { preview: { now: [], will_be: [], consequence: [], warnings: [], needs_ack: [], context: { candidates } }, missing: ['entity_id'] };
  const e = await db.prepare(
    `SELECT le.*, COALESCE(le.client_created_at, le.created_at) AS at FROM route_load_events le WHERE le.id = ?`).bind(entityId).first();
  if (!e) return { refusal: { status: 404, code: 'NO_SUCH_RECORD', message: 'There is no such record.' }, preview: { context: { candidates } } };
  const happened = businessDate(Date.parse(e.at));
  const ov = await currentAssociation(db, e.id);
  const curRouteId = ov ? ov.corrected_route_id : e.route_id;
  const curRoute = await db.prepare(`SELECT id, route_date, driver_id, status, data_mode, practice_session_id FROM routes WHERE id = ?`).bind(curRouteId).first();
  const curDay = ov ? ov.corrected_day : (curRoute ? curRoute.route_date : e.delivery_date);
  const driver = await db.prepare(`SELECT display_name FROM drivers WHERE id = ?`).bind(e.driver_id).first();
  const who = firstName(driver && driver.display_name);
  const what = String(e.event).replace(/_/g, ' ').toLowerCase() + (Number(e.load_index) > 1 ? ' (load ' + e.load_index + ')' : '');
  const nowRows = [
    row('Record', who + '’s ' + what + ', tapped ' + businessClock(Date.parse(e.at)) + ' on ' + shortDay(happened)),
    row('Filed under', shortDay(curDay) + (ov ? ' (moved there by a repair on ' + shortDay(String(ov.created_at).slice(0, 10)) + ')' : ' (where the phone filed it)')),
    row('Original timestamp', e.at)
  ];
  const context = { entity_id: e.id, entity_type: LOAD_EVENT, driver_id: e.driver_id, event: e.event, at: e.at, happened_on: happened, filed_on: curDay, candidates };
  const base = { preview: { now: nowRows, will_be: [], consequence: [], warnings: [], needs_ack: [], context } };
  if (!curRoute || curRoute.practice_session_id || String(curRoute.data_mode || 'PRODUCTION') !== 'PRODUCTION') {
    return { ...base, refusal: { status: 409, code: 'NOT_PRODUCTION', message: 'Practice records are not repaired here.' } };
  }
  const target = String(input.corrected_day || '').trim();
  if (!target) return { ...base, missing: ['corrected_day'] };
  if (!isDay(target) || Number.isNaN(Date.parse(target + 'T12:00:00Z'))) {
    return { ...base, refusal: { status: 400, code: 'BAD_DAY', message: 'The day must look like 2026-10-03.' } };
  }
  if (target > businessToday()) return { ...base, refusal: { status: 400, code: 'FUTURE_DAY', message: 'A record cannot belong to a day that has not happened.' } };
  if (target === curDay) return { ...base, refusal: { status: 409, code: 'SAME_DAY', message: 'It is already filed under ' + shortDay(curDay) + '. There is nothing to move.' } };

  const { results: routes = [] } = await db.prepare(
    `SELECT id, route_date FROM routes WHERE driver_id = ? AND route_date = ? AND status <> 'CANCELED'
        AND practice_session_id IS NULL AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' ORDER BY id`).bind(e.driver_id, target).all();
  if (!routes.length) {
    return { ...base, refusal: { status: 409, code: 'NO_ROUTE_ON_THAT_DAY', message: who + ' has no route on ' + shortDay(target) +
      ', so there is nothing to file this under. Nothing was changed.' } };
  }
  /* A driver has one route per day (routes is unique on driver and date), so the day names the route. */
  const targetRoute = routes[0];

  const ack = [];
  if (happened !== target) {
    ack.push({ code: 'TIMESTAMP_DISAGREES', text: 'The record’s own timestamp is ' + shortDay(happened) + ', not ' + shortDay(target) + '. It will be filed under ' + shortDay(target) + ' anyway.' });
  }
  const policy = await payStartBasis(db);
  const rateRow = await db.prepare(`SELECT driver_hourly_cents FROM standards_revisions WHERE active = 1 ORDER BY rev DESC LIMIT 1`).first().catch(() => null);
  const hourly = Number(rateRow && rateRow.driver_hourly_cents) || 1600;
  const fromBefore = await arrivalView(db, curRouteId, { policy, hourly });
  const fromAfter = await arrivalView(db, curRouteId, { removeId: e.id, policy, hourly });
  const toBefore = await arrivalView(db, targetRoute.id, { policy, hourly });
  const toAfter = await arrivalView(db, targetRoute.id, { add: { ...e, at: e.at }, policy, hourly });
  const consequence = [
    'The record itself is not edited: it keeps its timestamp (' + e.at + ') and the day the phone filed it under (' + shortDay(e.delivery_date) + '). The repair adds a row saying it belongs to ' + shortDay(target) + '.',
    shortDay(curDay) + ' before: ' + viewWords(fromBefore),
    shortDay(curDay) + ' after: ' + viewWords(fromAfter),
    shortDay(target) + ' before: ' + viewWords(toBefore),
    shortDay(target) + ' after: ' + viewWords(toAfter),
    'No pay amount is changed and no pay rule is chosen. Pay already recorded is left as it is; the figures above are what each rule would pay now.'
  ];
  if (!qualifiesAsArrival(e)) {
    consequence.push('This kind of record (' + what + ') feeds when the truck left, reloaded or came back, not the barn arrival, so the arrival figures above do not move.');
  }
  const willBe = [row('Filed under', shortDay(target)), row('Route', 'the ' + shortDay(target) + ' route (' + short(targetRoute.id) + ')'),
    row('Original', 'kept: ' + e.at + ', filed under ' + shortDay(curDay))];
  const fp = await fingerprintOf({ kind: 'DAY', id: e.id, ov: ov ? ov.id : null, target, route: targetRoute.id });
  const preview = { now: nowRows, will_be: willBe, consequence, warnings: [], needs_ack: ack, context, fingerprint: fp,
    pay: { from_before: fromBefore, from_after: fromAfter, to_before: toBefore, to_after: toAfter } };
  const lastId = ov ? ov.id : '';
  const plan = {
    auditAction: 'WRONG_DAY_REPAIRED', entityType: 'route_load_event', entityId: e.id,
    before: { route_id: curRouteId, day: curDay, filed_route_id: e.route_id, filed_day: e.delivery_date, at: e.at },
    after: { route_id: targetRoute.id, day: target },
    effectExists: { sql: `EXISTS (SELECT 1 FROM day_association_overrides WHERE id = ?)`, binds: [null] },
    result: { entity_id: e.id, entity_type: LOAD_EVENT, from: { route_id: curRouteId, day: curDay }, to: { route_id: targetRoute.id, day: target },
      original: { route_id: e.route_id, day: e.delivery_date, at: e.at }, raw_record_changed: false },
    statements(ts, _auditId, ctx) {
      const id = newId('dov');
      this.effectExists.binds[0] = id;
      this.result.override_id = id;
      return [db.prepare(
        `INSERT INTO day_association_overrides (id, entity_type, entity_id, driver_id, original_route_id, original_day, original_at,
                                                corrected_route_id, corrected_day, reason, actor, write_key, consequence_json, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
          WHERE COALESCE((SELECT ov.id FROM day_association_overrides ov WHERE ov.entity_type = ? AND ov.entity_id = ?
                           ORDER BY ov.created_at DESC, ov.rowid DESC LIMIT 1), '') = ?
            AND EXISTS (SELECT 1 FROM routes r WHERE r.id = ? AND r.route_date = ?)`
      ).bind(id, LOAD_EVENT, e.id, e.driver_id, curRouteId, curDay, e.at, targetRoute.id, target, ctx.reason, ctx.who, ctx.key,
        JSON.stringify({ from_before: fromBefore && fromBefore.pay.says, to_after: toAfter && toAfter.pay.says }), ts,
        LOAD_EVENT, e.id, lastId, targetRoute.id, target)];
    }
  };
  return { preview, plan };
}
export const previewWrongDay = (db, input, actor) => frame(db, 'WRONG_DAY', { ...input, confirm: false }, actor, buildWrongDay);
export const repairWrongDay = (db, input, actor) => frame(db, 'WRONG_DAY', input, actor, buildWrongDay);

/* ======================================================================================== DISPATCH */

export function runRepair(db, kind, input, actor) {
  const k = String(kind || '').toUpperCase();
  if (k === 'MOVE_PAST_SALE') return frame(db, k, input, actor, buildMove);
  if (k === 'TIP') return frame(db, k, input, actor, buildTip);
  if (k === 'TIP_SETTLE') return frame(db, k, input, actor, buildTipSettle);
  if (k === 'WRONG_DAY') return frame(db, k, input, actor, buildWrongDay);
  return Promise.resolve(fail(400, 'UNKNOWN_KIND', 'Unknown repair. Use one of: ' + REPAIR_KINDS.join(', ') + '.'));
}
