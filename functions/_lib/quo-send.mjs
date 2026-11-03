/* SEND WITH QUO (quo-send-1). One owed customer message, exactly as the operator previewed it, through the Quo API, then
 * recorded as sent by the SAME endpoint and idempotency that I SENT IT uses. A person taps SEND (or SEND ALL after
 * reading every text); nothing here ever sends on its own.
 *
 * THE ORDER OF THINGS, and why:
 *   1. The message is read from the shared queue as it is NOW, for the person sending (so Lyle's words sign Lyle). A
 *      message that is gone, waiting on its plan, suppressed, or stale under an owner's edit is refused, and so is one
 *      whose facts moved since the phone read it (draft_version).
 *   2. The words must pass the rules (quo.mjs lintText), the phone must be a real number, and the clock must be 8 AM to
 *      9 PM unless the owner overrides it. A day-before text must state a window HSF can read, because the record needs
 *      it; that is checked BEFORE anything goes out.
 *   3. THE WRITE KEY. A quo_sends row is written before Quo is called. Only one live attempt per message (and part)
 *      can exist (uq_quo_sends_live), so a double tap, a second phone or a retry finds the first one and is told so.
 *      The phone's own key (client_send_id) makes a replayed request answer with what already happened.
 *   4. Quo is called. Accepted: SENT_UNRECORDED. Refused: FAILED (the message stays owed, with the reason). Broke off:
 *      UNKNOWN, and nobody sends it again until a person has looked in Quo.
 *   5. It is recorded as sent through the endpoint that owns that kind of message (messages-due, comms,
 *      repeat-revenue), with the Quo message id on the communication_events row. If recording fails, the text is NOT
 *      sent again: the next tap only retries the record. */

import { messageQueue, DAY_AFTER_TYPES, MONEY_TYPES, STATUS } from './message-queue.mjs';
import { reorderView } from '../api/operator/repeat-revenue.js';
import { onRequestPost as duePost } from '../api/operator/messages-due.js';
import { onRequestPost as commsPost } from '../api/operator/comms.js';
import { onRequestPost as reorderPost } from '../api/operator/repeat-revenue.js';
import { coalescingDb } from './d1-coalesce.mjs';
import { businessToday } from './business-date.mjs';
import { newId, nowIso } from './db.mjs';
import { sentWindowToStore } from './sent-window.mjs';
import { readConsent, suppressionFor } from './contact-consent.mjs';
import { quoStatus, quoSendText, lintText, toE164, outsideHours, hoursCheck, HOURS_WORDS, MAX_PARTS } from './quo.mjs';

export const SENT_TYPE = {
  ACK: 'ACK_SENT', DAY_BEFORE: 'DAY_BEFORE_SENT', DAY_BEFORE_UPDATE: 'DAY_BEFORE_UPDATE_SENT',
  FOLLOW_UP: 'FOLLOW_UP_SENT', REVIEW_REQUEST: 'REVIEW_REQUEST_SENT', THANK_YOU: 'THANK_YOU_SENT', REFERRAL_ASK: 'REFERRAL_ASK_SENT',
  UNPAID_AFTER_DELIVERY: 'UNPAID_AFTER_DELIVERY_SENT', UNPAID_FOLLOW_UP: 'UNPAID_FOLLOW_UP_SENT', BALANCE_DUE: 'BALANCE_DUE_SENT',
  PAYMENT_THANKS: 'PAYMENT_THANKS_SENT', REVIEW_LINK: 'REVIEW_LINK_TEXT_SENT',
  /* senior-remaining-1 */
  SENIOR_REMAINING: 'SENIOR_REMAINING_SENT'
};
/* A PENDING row older than this is treated as UNKNOWN: the request that wrote it is long gone. */
const PENDING_STALE_MS = 2 * 60 * 1000;

const refuse = (code, words, extra = {}) => ({ refused: true, code, words, ...extra });

/* The message as the queue has it now, for this person. */
export async function findQueueItem(db, actor, key) {
  const cdb = coalescingDb(db);
  const q = await messageQueue(cdb, actor, { quietHours: false,
    reorders: (today) => reorderView(cdb, actor, today, { withMetrics: false }) });
  const live = (q.items || []).find((i) => i.key === key) || (q.reorders_rest || []).find((i) => i.key === key);
  if (live) return live;
  const s = (q.suppressed || []).find((i) => i.key === key);
  return s ? { ...s, status: STATUS.SUPPRESSED, suppressed_reason: s.why } : null;
}

/* Why this message cannot go through Quo right now, or null. */
export function itemRefusal(it, { draftVersion = null } = {}) {
  if (!it) return refuse('GONE', 'That message is no longer owed. Somebody may already have sent or skipped it.');
  if (it.status === STATUS.SUPPRESSED) return refuse('SUPPRESSED', 'Do not text them: ' + String(it.suppressed_reason || it.why || 'they asked us to stop').toLowerCase() + '.');
  if (it.status === STATUS.WAITING_ON_PLAN) return refuse('WAITING_ON_PLAN', 'There is no text yet: the day’s plan is not approved.');
  /* A PLAN_CHANGED update is the text that fixes the stale promise, so it may go; an owner's edit standing on facts
     that moved may not, until somebody reviews it (REBUILD DRAFT / KEEP MY EDIT). */
  if (it.status === STATUS.STALE && it.stale_kind !== 'PLAN_CHANGED') {
    return refuse('STALE', it.stale_reason || 'The facts changed after this was written. Review the draft first.');
  }
  if (it.awaiting_answer) return refuse('WAITING_ANSWER', 'Nothing to send: they have not answered the check-in yet.');
  if (it.blocked_reason) return refuse('BLOCKED', 'Not ready to send: ' + String(it.blocked_reason).toLowerCase() + '.');
  if (!it.draft) return refuse('NO_WORDS', 'There are no words to send yet.');
  if (!toE164(it.phone)) return refuse('NO_PHONE', 'There is no phone number HSF can text for them.');
  if (draftVersion && it.draft_version && draftVersion !== it.draft_version) {
    return refuse('FACTS_CHANGED', 'The facts under this text changed since you opened it. Look at the new words, then send.',
      { draft: it.draft, draft_version: it.draft_version });
  }
  return null;
}

/* The words: every part passes the rules, at most three parts. */
export function wordsRefusal(parts, actor) {
  if (!Array.isArray(parts) || !parts.length || parts.length > MAX_PARTS) return refuse('BAD_PARTS', 'Send one, two or three texts.');
  for (let i = 0; i < parts.length; i++) {
    const l = lintText(parts[i], actor);
    if (!l.ok) {
      return refuse(l.problems[0].code, l.problems.map((p) => p.words).join(' '),
        { part: i, problems: l.problems, plain: l.plain, split: l.split });
    }
  }
  return null;
}

/* A day-before text is recorded with the window it states (sent-window.mjs). One that states none cannot be recorded,
   so it does not go out through Quo: the operator fixes the words, or uses TEXT and I SENT IT, which asks. */
function windowRefusal(it, text) {
  if (it.type !== 'DAY_BEFORE' && it.type !== 'DAY_BEFORE_UPDATE') return null;
  if (it.type === 'DAY_BEFORE_UPDATE' && it.source && it.source.update_kind === 'CANCEL') return null;
  const w = sentWindowToStore({ bodyText: text });
  if (w.source) return null;
  return refuse('WINDOW_NEEDED', w.ambiguous
    ? 'The text gives two different times. Keep one, so HSF records what you promised.'
    : 'The text has no arrival window HSF can read. Put the window back in the words, or use TEXT and I SENT IT.');
}

/* ---- recording it as sent, through the endpoint that owns the kind ----------------------------------------- */

function innerRequest(context, path, body) {
  const headers = new Headers(context.request.headers);
  headers.set('Content-Type', 'application/json');
  headers.delete('Content-Length');
  return { ...context, request: new Request(new URL(path, context.request.url), { method: 'POST', headers, body: JSON.stringify(body) }) };
}
async function callInner(fn, context, path, body) {
  const res = await fn(innerRequest(context, path, body));
  let j = null;
  try { j = await res.json(); } catch { j = null; }
  return { status: res.status, body: j || {} };
}

export async function recordAsSent(context, db, it, text) {
  const t = it.type;
  let r;
  if (MONEY_TYPES.has(t) || t === 'SENIOR_REMAINING') {
    r = await callInner(duePost, context, '/api/operator/messages-due', { order_id: it.order_id, type: SENT_TYPE[t], body_text: text,
      revenue_id: it.revenue_id || null, route_stop_id: it.route_stop_id || null, channel: 'SMS' });
  } else if (DAY_AFTER_TYPES.has(t)) {
    r = await callInner(commsPost, context, '/api/operator/comms', { order_id: it.order_id, type: SENT_TYPE[t], body_text: text,
      confirm_sent: true, channel: 'SMS' });
  } else if (t === 'ACK' || t === 'DAY_BEFORE' || t === 'DAY_BEFORE_UPDATE') {
    const type = SENT_TYPE[t];
    r = await callInner(duePost, context, '/api/operator/messages-due', { order_id: it.order_id, type, route_stop_id: it.route_stop_id || null,
      body_text: text, range_start_min: null, range_end_min: null, range_confirmed: false, channel: 'SMS',
      idempotency_key: it.route_stop_id ? 'msg:' + it.route_stop_id + ':' + type : 'ack:' + it.order_id + ':' + type });
  } else if (t === 'REORDER' || t === 'REORDER_FOLLOW_UP') {
    /* Sending a reorder ask the owner had not approved yet IS the approval, as on the TEXT path. */
    if (t === 'REORDER' && it.reorder_state === 'ELIGIBLE') {
      const a = await callInner(reorderPost, context, '/api/operator/repeat-revenue', { id: it.reorder_id, action: 'APPROVE' });
      if (a.status !== 200) return { ok: false, words: (a.body.error && a.body.error.message) || 'Could not approve the reorder ask' };
    }
    const action = it.reorder_touch === 'REMINDER' ? 'REMINDER_SENT' : (t === 'REORDER_FOLLOW_UP' ? 'FOLLOW_UP_SENT' : 'SENT');
    r = await callInner(reorderPost, context, '/api/operator/repeat-revenue', { id: it.reorder_id, action, text });
  } else {
    return { ok: false, words: 'HSF does not know how to record a ' + t + ' as sent.' };
  }
  if (r.status !== 200 || r.body.ok === false) return { ok: false, words: (r.body.error && r.body.error.message) || ('Recording answered ' + r.status) };
  const commId = r.body.communication_id || (r.body.recorded && r.body.recorded.id) || null;
  return { ok: true, already: !!r.body.already, by: r.body.by || null, comm_id: commId, sent_type: SENT_TYPE[t] ||
    (t === 'REORDER' ? 'REORDER_ASK_SENT' : (it.reorder_touch === 'REMINDER' ? 'REORDER_REMINDER_SENT' : 'REORDER_FOLLOW_UP_SENT')) };
}

/* The Quo message id on the row that says it was sent. */
async function stampExternal(db, it, rec, quoId) {
  let id = rec.comm_id;
  if (!id && it.order_id && rec.sent_type) {
    const row = await db.prepare(`SELECT id FROM communication_events WHERE order_id = ? AND type = ? AND status = 'SENT'
                                    ORDER BY created_at DESC LIMIT 1`).bind(it.order_id, rec.sent_type).first().catch(() => null);
    id = row && row.id;
  }
  if (id && quoId) await db.prepare(`UPDATE communication_events SET external_id = COALESCE(external_id, ?) WHERE id = ?`).bind(quoId, id).run();
  return id || null;
}

/* ---- the write key ------------------------------------------------------------------------------------------ */

async function liveRows(db, guardKey) {
  const { results = [] } = await db.prepare(`SELECT * FROM quo_sends WHERE guard_key = ? AND state IN ('PENDING','SENT_UNRECORDED','UNKNOWN','SENT')
                                               ORDER BY part_index`).bind(guardKey).all();
  return results;
}
async function setState(db, id, state, extra = {}) {
  const cols = Object.keys(extra);
  await db.prepare(`UPDATE quo_sends SET state = ?, updated_at = ?` + cols.map((c) => ', ' + c + ' = ?').join('') + ` WHERE id = ?`)
    .bind(state, nowIso(), ...cols.map((c) => extra[c]), id).run();
}
const isUnique = (e) => /UNIQUE|constraint/i.test(String(e && e.message || e));

/* THE ONE SEND. `body`: { key, text | parts, draft_version, client_send_id, override_hours, resolve_unknown }. */
export async function quoSendMessage(context, db, actor, body) {
  const status = await quoStatus(context.env, db);
  if (!status.connected) return refuse('NOT_CONNECTED', status.why_not || 'Quo not connected yet');
  const key = String(body.key || '').trim();
  const clientId = String(body.client_send_id || '').trim();
  if (!/^[A-Z_]+:[A-Za-z0-9_:\-.]+$/.test(key)) return refuse('BAD_KEY', 'Which message? (key is required)');
  if (!/^[A-Za-z0-9_\-:.]{8,80}$/.test(clientId)) return refuse('BAD_KEY', 'client_send_id is required');

  /* A REPLAY of a request that already ran (a retry after a dropped reply) answers with what happened then. */
  const prior = await db.prepare(`SELECT * FROM quo_sends WHERE client_send_id = ? OR client_send_id LIKE ? ORDER BY part_index`)
    .bind(clientId, clientId + ':%').all().then((r) => r.results || [], () => []);
  if (prior.length && prior.every((p) => p.state === 'SENT')) {
    return { sent: true, recorded: true, already: true, quo_ids: prior.map((p) => p.quo_message_id), parts: prior.length };
  }

  const it = await findQueueItem(db, actor, key);
  const parts = Array.isArray(body.parts) && body.parts.length ? body.parts.map((p) => String(p || '').trim()) : [String(body.text || '').trim()];
  const text = parts.join('\n\n');
  /* One send per message version per Georgia day: a second tap that read the list before the first finished still
     meets the first one's row. A money reminder a week later is a new day, so a new key. */
  const guardKey = key + '|' + ((it && it.draft_version) || '') + '|' + businessToday();
  let live = it ? await liveRows(db, guardKey) : [];
  const done = live.filter((r) => r.state === 'SENT');
  if (done.length) {
    return refuse('GONE', 'Already sent with Quo.', { already: true, by: done[0].actor_id, at: done[0].updated_at });
  }

  /* An attempt nobody can vouch for: a person looks in Quo first, then says which. */
  const stalePending = (r) => r.state === 'PENDING' && Date.now() - Date.parse(r.created_at) > PENDING_STALE_MS;
  const unknown = live.filter((r) => r.state === 'UNKNOWN' || stalePending(r));
  if (unknown.length) {
    if (body.resolve_unknown === 'NOT_SENT') {
      for (const r of unknown) await setState(db, r.id, 'FAILED', { error_code: 'OWNER_SAID_NOT_SENT', error_text: 'Looked in Quo: it did not go' });
    } else if (body.resolve_unknown === 'SENT') {
      for (const r of unknown) await setState(db, r.id, 'SENT_UNRECORDED', { error_code: 'OWNER_SAID_SENT' });
    } else {
      return refuse('SEND_UNKNOWN', 'HSF could not tell whether Quo sent this. Look in Quo for the text to ' + (it && (it.display_name || it.customer_name) || 'them') +
        '. If it is there, say it went; if not, send it again.', { quo_ids: unknown.map((r) => r.quo_message_id).filter(Boolean) });
    }
    live = await liveRows(db, guardKey);
  }
  if (live.some((r) => r.state === 'PENDING')) return refuse('IN_PROGRESS', 'This text is being sent right now. Wait a moment.');
  /* Quo took it and the request that sent it is still recording it: that request answers, not this one. A row whose
     request gave up (record failed, a later part refused) carries an error_code, and an old one nobody owns any more. */
  const owned = (r) => r.state === 'SENT_UNRECORDED' && !r.error_code && Date.now() - Date.parse(r.updated_at) <= PENDING_STALE_MS;
  if (live.some(owned)) return refuse('IN_PROGRESS', 'This text is being sent right now. Wait a moment.');

  const sentAlready = live.filter((r) => r.state === 'SENT_UNRECORDED');
  /* WENT OUT, NOT RECORDED YET: never send again, only record. */
  if (it && sentAlready.length && sentAlready.length >= sentAlready[0].parts_total) {
    return finishRecord(context, db, it, sentAlready);
  }

  const bad = itemRefusal(it, { draftVersion: body.draft_version || null });
  if (bad) {
    if (bad.code === 'GONE') {
      const last = await db.prepare(`SELECT actor_id, updated_at FROM quo_sends WHERE message_key = ? AND state = 'SENT' ORDER BY updated_at DESC LIMIT 1`)
        .bind(key).first().catch(() => null);
      if (last) return { ...bad, already: true, by: last.actor_id, at: last.updated_at, words: 'Already sent with Quo.' };
    }
    return bad;
  }
  if (sentAlready.length && (sentAlready[0].parts_total !== parts.length ||
      sentAlready.some((r) => r.body_text !== parts[r.part_index]))) {
    return refuse('PARTLY_SENT', 'Part of this message already went out through Quo. Send the rest exactly as it was, or finish it in Quo and tap I SENT IT.',
      { sent_parts: sentAlready.map((r) => ({ part: r.part_index, text: r.body_text })) });
  }
  const words = wordsRefusal(parts, actor);
  if (words) return words;
  const win = windowRefusal(it, text);
  if (win) return win;
  const hours = hoursCheck(context.env, context.request);
  const override = body.override_hours === true;
  if (hours.judge && outsideHours(hours.now) && !override) {
    return refuse('OUTSIDE_HOURS', HOURS_WORDS + '. It is too early or too late to text a customer.', { can_override: true });
  }

  const to = toE164(it.phone);
  const ts = nowIso();
  const rows = sentAlready.slice();
  for (let i = 0; i < parts.length; i++) {
    if (rows.some((r) => r.part_index === i)) continue;
    const row = { id: newId('qs'), client_send_id: parts.length > 1 ? clientId + ':' + i : clientId, part_index: i };
    try {
      await db.prepare(`INSERT INTO quo_sends (id, client_send_id, guard_key, message_key, type, order_id, route_stop_id, reorder_id, part_index,
                          parts_total, to_json, from_number, body_text, state, hours_override, actor_id, created_at, updated_at)
                        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?, 'PENDING', ?,?,?,?)`)
        .bind(row.id, row.client_send_id, guardKey, key, it.type, it.order_id || null, it.route_stop_id || null, it.reorder_id || null, i,
          parts.length, JSON.stringify([to]), status.from, parts[i], override && hours.judge && outsideHours(hours.now) ? 1 : 0,
          (actor && actor.identity) || 'OPERATOR', ts, ts).run();
    } catch (e) {
      if (isUnique(e)) return refuse('IN_PROGRESS', 'This text is already being sent (another tap or another phone).');
      throw e;
    }
    /* The phone is still waiting: a second request that read the list before this row existed is refused at the
       insert above, never here. */
    const r = await quoSendText(context.env, db, { to: [to], content: parts[i], from: status.from });
    if (r.ok) {
      await setState(db, row.id, 'SENT_UNRECORDED', { quo_message_id: r.id, delivery_status: r.status || null });
      rows.push({ ...row, state: 'SENT_UNRECORDED', quo_message_id: r.id, body_text: parts[i], parts_total: parts.length });
      continue;
    }
    await setState(db, row.id, r.unknown ? 'UNKNOWN' : 'FAILED', { error_code: r.code || null, error_text: r.error || null });
    for (const done of rows) await setState(db, done.id, 'SENT_UNRECORDED', { error_code: 'LATER_PART_STOPPED' });
    return refuse(r.unknown ? 'SEND_UNKNOWN' : 'QUO_REFUSED',
      (r.unknown ? r.error + '. It may or may not have gone: look in Quo before sending again.' : 'Quo did not send it: ' + r.error),
      { sent_parts: rows.length, part: i });
  }
  return finishRecord(context, db, it, rows);
}

async function finishRecord(context, db, it, rows) {
  const ordered = rows.slice().sort((a, b) => a.part_index - b.part_index);
  const text = ordered.map((r) => r.body_text).join('\n\n');
  const quoIds = ordered.map((r) => r.quo_message_id).filter(Boolean);
  let rec;
  try { rec = await recordAsSent(context, db, it, text); } catch (e) { rec = { ok: false, words: String(e && e.message || e) }; }
  if (!rec.ok) {
    for (const r of ordered) await setState(db, r.id, 'SENT_UNRECORDED', { error_code: 'NOT_RECORDED', error_text: String(rec.words || '').slice(0, 300) });
    return { sent: true, recorded: false, quo_ids: quoIds, code: 'NOT_RECORDED',
      words: 'Sent with Quo, but HSF could not record it: ' + rec.words + '. It will not be sent again; tap SEND WITH QUO to retry the record, or I SENT IT.' };
  }
  const commId = await stampExternal(db, it, rec, quoIds[0] || null);
  for (const r of ordered) await setState(db, r.id, 'SENT', { comm_event_id: commId });
  return { sent: true, recorded: true, already_recorded: !!rec.already, by: rec.by, quo_ids: quoIds, parts: ordered.length,
    communication_id: commId };
}

/* ---- sending an undelivered text again ------------------------------------------------------------------------ */

export async function quoRetry(context, db, actor, body) {
  const status = await quoStatus(context.env, db);
  if (!status.connected) return refuse('NOT_CONNECTED', status.why_not || 'Quo not connected yet');
  const orig = await db.prepare(`SELECT * FROM quo_sends WHERE id = ?`).bind(String(body.retry_of || '')).first();
  if (!orig) return refuse('GONE', 'That text is not on the record.');
  if (!['undelivered', 'failed'].includes(String(orig.delivery_status || '').toLowerCase())) {
    return refuse('NOT_UNDELIVERED', 'Quo did not report that text as undelivered.');
  }
  const to = JSON.parse(orig.to_json || '[]');
  const consent = await readConsent(db);
  const why = to.map((p) => suppressionFor(consent, p, orig.type)).find(Boolean);
  if (why) return refuse('SUPPRESSED', 'Do not text them: ' + why.toLowerCase() + '.');
  const words = wordsRefusal([orig.body_text], actor);
  if (words) return words;
  const hours = hoursCheck(context.env, context.request);
  if (hours.judge && outsideHours(hours.now) && body.override_hours !== true) {
    return refuse('OUTSIDE_HOURS', HOURS_WORDS + '. It is too early or too late to text a customer.', { can_override: true });
  }
  const id = newId('qs'), ts = nowIso();
  try {
    await db.prepare(`INSERT INTO quo_sends (id, client_send_id, guard_key, message_key, type, order_id, route_stop_id, reorder_id, part_index,
                        parts_total, to_json, from_number, body_text, state, retry_of, actor_id, created_at, updated_at)
                      VALUES (?,?,?,?,?,?,?,?,?,1,?,?,?, 'PENDING', ?,?,?,?)`)
      .bind(id, String(body.client_send_id || id), 'retry:' + orig.id, orig.message_key, orig.type, orig.order_id, orig.route_stop_id,
        orig.reorder_id, 0, orig.to_json, status.from, orig.body_text, orig.id, (actor && actor.identity) || 'OPERATOR', ts, ts).run();
  } catch (e) {
    if (isUnique(e)) return refuse('IN_PROGRESS', 'This text is already being sent again.');
    throw e;
  }
  const r = await quoSendText(context.env, db, { to, content: orig.body_text, from: status.from });
  if (!r.ok) {
    await setState(db, id, r.unknown ? 'UNKNOWN' : 'FAILED', { error_code: r.code || null, error_text: r.error || null });
    return refuse(r.unknown ? 'SEND_UNKNOWN' : 'QUO_REFUSED', r.unknown ? r.error + '. Look in Quo before trying again.' : 'Quo did not send it: ' + r.error);
  }
  /* The message was already recorded as sent the first time; this is the same message delivered again. */
  await setState(db, id, 'SENT', { quo_message_id: r.id, delivery_status: r.status || null });
  await db.prepare(`UPDATE quo_sends SET delivery_seen_at = ?, delivery_seen_by = ?, updated_at = ? WHERE id = ?`)
    .bind(ts, (actor && actor.identity) || 'OPERATOR', ts, orig.id).run();
  return { sent: true, retried: true, quo_ids: [r.id] };
}
