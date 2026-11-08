/* THE CUSTOMER UPDATE AFTER A DAY CHANGES UNDER IT (day-recovery-1, owner Sunday 2026-11-08).
 *
 * When Warrick F's truck broke down, each of his three customers needed a text written by hand. DRIVER IS OUT now drafts
 * one for every customer whose driver changed, whose new time falls outside what they were told, or who is waiting for a
 * driver. DRAFTS ONLY: HSF never sends them. A person reads, sends from the phone, and marks it SENT (or SKIPPED).
 *
 * THE OWNER'S STYLE (memory: hsf-bray-message-style, hsf-no-signoff-on-lyle-texts, hsf-customer-title-rule,
 * hsf-no-barn-in-customer-texts, hsf-quo-long-texts-fail):
 *   "Hi Mr. Hinkle," (customer-name.mjs; no usable name = no draft, the card asks for the name);
 *   one idea per sentence, short; no "this is Lyle" re-introduction mid-thread; no sign-off;
 *   never "barn"; the driver's time text comes "when he leaves with your order";
 *   a window the customer was TOLD is "still between A and B" when the new time keeps it, "now between A and B" when it
 *   does not (the new window is the day-before policy, ~2.5 h, day-before.mjs arrivalRange, never before now);
 *   thanks for their flexibility / patience when the change is ours;
 *   plain apostrophes, no em dash, well under 600 characters. */

import { customerSalutation, LAST_NAME_NEEDED_WORDS, withoutEmDash } from './customer-name.mjs';
import { clockWords } from './delivery-window.mjs';
import { arrivalRange } from './day-before.mjs';
import { packageWordsOf } from './ack-context.mjs';
import { newId, nowIso } from './db.mjs';

export const TEXT_KINDS = Object.freeze({ MOVED: 'MOVED', TIME: 'TIME', HELD: 'HELD' });
export const TEXT_STATUS = Object.freeze({ DRAFT: 'DRAFT', SENT: 'SENT', SKIPPED: 'SKIPPED' });

const floor5 = (m) => Math.floor(m / 5) * 5;
const ceil5 = (m) => Math.ceil(m / 5) * 5;
const cap = (w) => { const s = String(w || '').trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ''; };

/* "your Junior", "your 2 Juniors", "your Junior and Sophomore"; "your firewood" when it cannot be said plainly. */
export function yourPackage(lines) {
  const w = packageWordsOf(lines || []);
  if (!w) return 'your firewood';
  return 'your ' + w.replace(/(^|, | and )an? /g, '$1');
}

/* Is the new arrival inside what they were told? (A told window is kept by the ARRIVAL, live-add.mjs.) */
export function keepsTold(told, arriveMin) {
  if (!told || !Number.isFinite(told.start_min) || !Number.isFinite(told.end_min) || !Number.isFinite(arriveMin)) return null;
  return arriveMin <= told.end_min + 0.5;
}

/* The window to tell them now: the day-before policy around the new arrival, and never starting before now. */
export function newWindow(arriveMin, nowMin = null) {
  const r = arrivalRange({ plannedArrivalMin: arriveMin });
  if (r.needs_review) return null;
  let start = r.start;
  if (Number.isFinite(nowMin) && start < ceil5(nowMin)) start = ceil5(nowMin);
  return { start_min: start, end_min: Math.max(r.end, start + 60) };
}

/**
 * One draft. Returns { kind, body | null, blocked_reason | null, window | null, still: bool | null }.
 *   kind MOVED  a new driver is bringing it;   TIME  same driver, a time outside what they were told;
 *   kind HELD   nobody has it yet (the driver who had it is out).
 */
export function recoveryText({ kind, customerName, customerTitle = null, driverName = null, lines = null, told = null,
  arriveMin = null, nowMin = null, why = 'BREAKDOWN' }) {
  const who = customerSalutation(customerName, { title: customerTitle });
  if (!who.ok) return { kind, body: null, blocked_reason: LAST_NAME_NEEDED_WORDS, window: null, still: null };
  const hi = 'Hi ' + who.salutation + ', ';
  const yours = yourPackage(lines);
  if (kind === TEXT_KINDS.HELD) {
    const what = why === 'BREAKDOWN' ? 'the driver who was bringing ' + yours + ' today had truck trouble'
      : 'the driver who was bringing ' + yours + ' today is not able to make it';
    return { kind, window: null, still: null, blocked_reason: null, body: withoutEmDash(hi + 'quick update: ' + what +
      ', so we are lining up another driver now. We will text you the new time as soon as we have it. ' +
      'We really appreciate your patience.') };
  }
  const Driver = cap(String(driverName || '').trim().split(/\s+/)[0]) || 'Your driver';
  const keeps = keepsTold(told, arriveMin);
  let windowWords = '';
  let win = null;
  if (keeps === true) {
    win = { start_min: told.start_min, end_min: told.end_min };
    windowWords = ', still between ' + clockWords(told.start_min) + ' and ' + clockWords(told.end_min);
  } else {
    win = Number.isFinite(arriveMin) ? newWindow(arriveMin, nowMin) : null;
    if (win) windowWords = (keeps === false ? ', now between ' : ', between ') + clockWords(win.start_min) + ' and ' + clockWords(win.end_min);
  }
  const he = Driver === 'Your driver' ? 'Your driver will' : 'He\'ll';
  const lead = kind === TEXT_KINDS.MOVED
    ? Driver + ' will be bringing ' + yours + ' today' + windowWords + '.'
    : Driver + ' is now expected with ' + yours + ' today' + (win ? ' between ' + clockWords(win.start_min) + ' and ' + clockWords(win.end_min) : '') + '.';
  const tail = he + ' text you an updated arrival time when he leaves with your order.' +
    (keeps === true ? '' : ' We really appreciate your flexibility.');
  return { kind, window: win, still: keeps, blocked_reason: null, body: withoutEmDash(hi + 'quick update: ' + lead + ' ' + tail) };
}

/* The statements that store the drafts (in the caller's batch). */
export function textStatements(db, { date, driverOutId, drafts, ts = nowIso() }) {
  return (drafts || []).map((d) => db.prepare(
    `INSERT INTO recovery_texts (id, delivery_date, driver_out_id, order_id, customer_name, phone, kind, body, blocked_reason,
       status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', ?)`
  ).bind(newId('rtx'), date, driverOutId || null, d.order_id, d.customer_name || null, d.phone || null, d.kind,
    d.body || null, d.blocked_reason || null, ts));
}

/* The drafts still waiting for a person on a day, newest change first. A newer draft for the same customer replaces an
   older one (the older is shown as replaced, never sent). */
export async function openTexts(db, date) {
  const { results = [] } = await db.prepare(
    `SELECT t.*, o.phone AS order_phone FROM recovery_texts t LEFT JOIN orders o ON o.id = t.order_id
      WHERE t.delivery_date = ? AND t.status = 'DRAFT' ORDER BY t.created_at DESC, t.id`).bind(date).all().catch(() => ({ results: [] }));
  const seen = new Set();
  return results.filter((t) => (seen.has(t.order_id) ? false : (seen.add(t.order_id), true)))
    .map((t) => ({ id: t.id, order_id: t.order_id, customer_name: t.customer_name, phone: t.phone || t.order_phone || null,
      kind: t.kind, body: t.body, blocked_reason: t.blocked_reason, created_at: t.created_at }));
}

/* A person sent it (or decided not to). Older drafts for the same customer that day go with it. */
export async function markText(db, { id, outcome, by = 'operator' }) {
  const o = String(outcome || '').toUpperCase();
  if (o !== TEXT_STATUS.SENT && o !== TEXT_STATUS.SKIPPED) return { ok: false, status: 400, code: 'BAD_OUTCOME', says: 'Say SENT or SKIPPED.' };
  const row = await db.prepare(`SELECT id, delivery_date, order_id FROM recovery_texts WHERE id = ?`).bind(id).first().catch(() => null);
  if (!row) return { ok: false, status: 404, code: 'NO_SUCH_TEXT', says: 'That text is not on file.' };
  const ts = nowIso();
  await db.prepare(`UPDATE recovery_texts SET status = ?, done_at = ?, done_by = ?
                     WHERE delivery_date = ? AND order_id = ? AND status = 'DRAFT'`).bind(o, ts, by, row.delivery_date, row.order_id).run();
  return { ok: true, says: o === TEXT_STATUS.SENT ? 'Marked sent.' : 'Skipped.' };
}

/* Minutes for the drafting (exported for the suite). */
export const _internals = { floor5, ceil5 };
