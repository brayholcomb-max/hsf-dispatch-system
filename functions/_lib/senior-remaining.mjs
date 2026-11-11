/* WHAT IS LEFT OF A SENIOR, TOLD THE DAY AFTER EACH DELIVERY (senior-remaining-1, owner 2026-11-03).
 *
 * A Senior ($1,299 from 11/9; $1,199 before) is ~3.1 Juniors of firewood held for the customer at our place (senior-3-1) and brought over the
 * season (senior-loads-1). Customers ask for the next delivery when they are ready, so the day after each Senior delivery
 * Lyle texts them what is left and that it is theirs through the season's end:
 *
 *   Hi Mr. Ginsworth, thank you again for choosing our Senior package! Your first delivery is done.
 *
 *   The rest of your firewood, about two more Juniors' worth, is stored for you and available through March 31, 2027.
 *   Just text us whenever you'd like more. We can bring up to one Junior at a time, or a smaller load if that's all you
 *   need.
 *
 *   Thanks again for choosing High School Firewood!
 *
 * (The wording is pending the owner's final OK: it lives in ONE function, seniorRemainingText, and the season end in ONE
 * constant, SENIOR_SEASON_END.)
 *
 * WHAT IS LEFT is an AMOUNT, not a count of deliveries: the Senior's size (Pricing.seniorJe: 3.1 Juniors, or the
 * standards revision's SENIOR_JE) minus the Junior-equivalents of every Senior delivery already done (each delivery's own
 * order lines, through the planner's juniorEquivalent). A delivery still carrying the whole SENIOR line (never set up as
 * three) counts as one Junior: a Senior delivery is one Junior-size load (owner 2026-11-03). Below NOTHING_LEFT_JE nothing
 * is left (three Junior deliveries leave 0.1) and no text is due.
 *
 * WHEN: 24 hours after the delivery was recorded COMPLETE (the earliest COMPLETE on its stop, the phone's own stamp when
 * it has one), moved into the customer sending hours (quiet-hours.mjs: 8:00 AM to 8:30 PM Georgia time): a time before
 * 8:00 waits for 8:00 that day, one after 8:30 PM for 8:00 the next day. Before that it is not on any list.
 *
 * ONCE, AND ONLY FOR THE LATEST: recorded as SENIOR_REMAINING_SENT on the delivery's order (I SENT IT on messages-due, or
 * SEND WITH QUO); never due twice for one delivery. When a newer Senior delivery is done before the older text went, only
 * the newest is owed (it says what is left now). A delivery that is undone (no longer COMPLETED), or a Senior that is
 * cancelled, owes nothing.
 *
 * HSF SENDS NOTHING by itself: these were drafts on Customer messages (and one Lyle card on TODAY).
 *
 * OFF SINCE 11/9 (owner: "we don't need to text the senior people and let them know about how much is left"): see
 * SENIOR_REMAINING_TEXT_ON below. Nothing drafts, queues, counts or offers this text. */
import Pricing from '../../pricing.js';
import { businessDate, businessHHMM, businessInstant, addDays } from './business-date.mjs';
import { SEND_FROM, SEND_UNTIL } from './quiet-hours.mjs';
import { customerSalutation, NAME_REQUIRED_WORDS } from './customer-name.mjs';
import { liveSeniors } from './senior-loads.mjs';
import { getActiveStandards } from './standards.mjs';
import { juniorEquivalent } from './optimizer/adapter.mjs';

/* THE SEASON A SENIOR IS HELD THROUGH. Change these two together next year. */
export const SENIOR_SEASON_END = '2027-03-31';
export const SENIOR_SEASON_END_WORDS = 'March 31, 2027';

export const SENIOR_REMAINING = 'SENIOR_REMAINING';
export const SENIOR_REMAINING_SENT = 'SENIOR_REMAINING_SENT';
export const SENIOR_REMAINING_DELAY_HOURS = 24;
/* Less than this many Juniors' worth is nothing left (three Junior deliveries leave 0.1 of 3.1). */
export const NOTHING_LEFT_JE = 0.25;

/* ---------------------------------------------------------------------------
   WORDS (pure)
   --------------------------------------------------------------------------- */

/* The amount left, in a customer's words. Null when nothing is left. */
export function remainingWords(je) {
  const v = Number(je);
  if (!Number.isFinite(v) || v < NOTHING_LEFT_JE) return null;
  if (v >= 1.75) return 'about two more Juniors\' worth';
  if (v >= 1.25) return 'about a Junior and a half';
  if (v >= 0.75) return 'about one more Junior\'s worth';
  return 'a little less than a Junior\'s worth';
}

/* THE TEXT. `greeting` is customerSalutation's ("Mr. Ginsworth"); `first` says whether this was the Senior's first
   delivery; `remainingJe` what is left after it. Null when nothing is left or no greeting. */
export function seniorRemainingText({ greeting, first, remainingJe }) {
  const left = remainingWords(remainingJe);
  if (!left || !greeting) return null;
  return 'Hi ' + greeting + ', thank you again for choosing our Senior package! ' +
    (first ? 'Your first delivery is done.' : 'Your latest delivery is done.') + '\n\n' +
    'The rest of your firewood, ' + left + ', is stored for you and available through ' + SENIOR_SEASON_END_WORDS + '. ' +
    'Just text us whenever you\'d like more. We can bring up to one Junior at a time, or a smaller load if that\'s all you need.' +
    '\n\n' + 'Thanks again for choosing High School Firewood!';
}

/* WHEN THE TEXT MAY GO: delivered + 24 h, moved into the sending hours. ISO, or null. */
export function seniorRemainingDueAt(deliveredMs) {
  const ms = Number(deliveredMs);
  if (!Number.isFinite(ms)) return null;
  const at = ms + SENIOR_REMAINING_DELAY_HOURS * 3600 * 1000;
  const day = businessDate(at);
  const hhmm = businessHHMM(at);
  if (hhmm < SEND_FROM) return businessInstant(day, SEND_FROM);
  if (hhmm > SEND_UNTIL) return businessInstant(addDays(day, 1), SEND_FROM);
  return new Date(at).toISOString();
}

/* One delivery's size in Juniors, from its own lines. A SENIOR line is one Junior-size load. */
export function deliveryJe(lines, standards) {
  let n = 0;
  for (const l of lines || []) {
    const pkg = String((l && l.package) || '').toUpperCase();
    const q = Math.max(0, Number(l && l.quantity) || 0) || 1;
    n += q * (pkg === 'SENIOR' ? 1 : (Number(juniorEquivalent(pkg, standards, l && l.custom_pieces)) || 0));
  }
  return n;
}

/* ---------------------------------------------------------------------------
   THE READ
   --------------------------------------------------------------------------- */

const inList = (n) => new Array(n).fill('?').join(',');
const instantOf = (ev) => {
  let p = {};
  try { p = JSON.parse(ev.payload || '{}') || {}; } catch { p = {}; }
  const c = p.completed_at;
  const fromPayload = typeof c === 'number' ? c : (c ? Date.parse(String(c)) : NaN);
  if (Number.isFinite(fromPayload) && fromPayload > 1e11) return fromPayload;
  const a = Date.parse(ev.client_at || '');
  if (Number.isFinite(a)) return a;
  const b = Date.parse(ev.server_at || '');
  return Number.isFinite(b) ? b : null;
};

/* THE TEXT IS OFF (location-status-1, OWNER 11/9: "we don't need to text the senior people and let them know about how
   much is left"). Every place that drafts, queues, counts or sends it (Customer messages through message-queue.mjs,
   TODAY's SENIOR_REMAINING_TEXT card, messages?type=SENIOR_REMAINING, SEND WITH QUO, which only sends a queued row)
   reads seniorRemainingTexts, and while this is false it answers nothing. The Senior's own bookkeeping is untouched:
   senior-loads.mjs (what is delivered and left, TODAY's SENIOR_LOADS_LEFT card, SET UP / SCHEDULE NEXT) never read this
   file. A SENIOR_REMAINING_SENT already recorded stays history. Turning it back on is this one constant, with the
   owner's say-so. */
export const SENIOR_REMAINING_TEXT_ON = false;

/* What the text WOULD owe, for the record and the suites: the same rule, never handed to anything that drafts or sends.
   Every Senior delivery that owes (or will owe) the text, newest delivery of each Senior only. Each row:
   { senior_order_id, order_id, ordinal, first, delivered_at, due_at, due_now, remaining_je, greeting, phone, draft,
     blocked_reason, customer_name, title }. `now` is a ms clock (tests pin it). */
export async function seniorRemainingTexts(db, opts = {}) {
  if (!SENIOR_REMAINING_TEXT_ON) return [];
  return seniorRemainingWouldOwe(db, opts);
}
export async function seniorRemainingWouldOwe(db, { now = Date.now(), includeLater = false, seniors: known = null } = {}) {
  /* `seniors`: liveSeniors' answer when the caller already has it (TODAY reads it for its Senior card): no second read. */
  const seniors = known || await liveSeniors(db).catch(() => []);
  const candidates = seniors.filter((f) => f.loads.some((l) => l.state === 'DELIVERED'));
  if (!candidates.length) return [];
  const ids = [...new Set(candidates.flatMap((f) => f.loads.filter((l) => l.state === 'DELIVERED').map((l) => l.order_id)))];
  const [std, completes, items, sent, orders] = await Promise.all([
    getActiveStandards(db),
    db.prepare(
      `SELECT s.order_id, s.updated_at AS stop_at, c.event_payload_json AS payload, c.client_created_at AS client_at,
              c.server_received_at AS server_at
         FROM route_stops s LEFT JOIN completion_events c ON c.route_stop_id = s.id AND c.event_type = 'COMPLETE'
        WHERE s.order_id IN (${inList(ids.length)}) AND (c.event_id IS NOT NULL OR UPPER(COALESCE(s.status, '')) = 'COMPLETE')`)
      .bind(...ids).all().then((r) => r.results || [], () => []),
    db.prepare(`SELECT order_id, package, quantity, custom_pieces FROM order_items WHERE order_id IN (${inList(ids.length)})`)
      .bind(...ids).all().then((r) => r.results || [], () => []),
    db.prepare(`SELECT order_id FROM communication_events WHERE order_id IN (${inList(ids.length)}) AND type = ? AND status = 'SENT'`)
      .bind(...ids, SENIOR_REMAINING_SENT).all().then((r) => r.results || [], () => []),
    db.prepare(`SELECT id, phone, updated_at FROM orders WHERE id IN (${inList(ids.length)})`)
      .bind(...ids).all().then((r) => r.results || [], () => [])
  ]);
  const sentSet = new Set(sent.map((r) => r.order_id));
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const deliveredMs = (id) => {
    const evs = completes.filter((c) => c.order_id === id);
    const fromEvents = evs.filter((c) => c.server_at).map(instantOf).filter((v) => v !== null).sort((a, b) => a - b)[0];
    if (fromEvents !== undefined) return fromEvents;
    const stop = evs.map((c) => Date.parse(c.stop_at || '')).filter(Number.isFinite).sort((a, b) => a - b)[0];
    if (stop !== undefined) return stop;
    const o = orderById.get(id);
    const t = Date.parse((o && o.updated_at) || '');
    return Number.isFinite(t) ? t : null;
  };
  const total = Number(Pricing.seniorJe(std.packages)) || 3.1;
  const out = [];
  for (const f of candidates) {
    const done = f.loads.filter((l) => l.state === 'DELIVERED')
      .map((l) => ({ ...l, ms: deliveredMs(l.order_id), je: deliveryJe(items.filter((i) => i.order_id === l.order_id), std) || 1 }))
      .sort((a, b) => (a.ms === null) - (b.ms === null) || a.ms - b.ms || a.load - b.load);
    const latest = done[done.length - 1];
    if (!latest || latest.ms === null || sentSet.has(latest.order_id)) continue;
    if (businessDate(latest.ms) > SENIOR_SEASON_END) continue;
    const remaining = Math.round((total - done.reduce((n, d) => n + d.je, 0)) * 100) / 100;
    if (!remainingWords(remaining)) continue;
    const dueAt = seniorRemainingDueAt(latest.ms);
    const dueNow = !!dueAt && Date.parse(dueAt) <= now;
    if (!dueNow && !includeLater) continue;
    const g = customerSalutation(f.customer_name, { title: f.title });
    const greeting = g.ok ? g.salutation : null;
    const phone = (orderById.get(latest.order_id) || {}).phone || null;
    const draft = seniorRemainingText({ greeting, first: done.length === 1, remainingJe: remaining });
    out.push({
      senior_order_id: f.senior_order_id, order_id: latest.order_id, ordinal: done.length, first: done.length === 1,
      delivered_at: new Date(latest.ms).toISOString(), delivered_date: businessDate(latest.ms),
      due_at: dueAt, due_date: dueAt ? businessDate(Date.parse(dueAt)) : null, due_now: dueNow,
      remaining_je: remaining, remaining_words: remainingWords(remaining),
      customer_name: f.customer_name || null, title: f.title || null, greeting, phone, draft,
      blocked_reason: draft ? (String(phone || '').replace(/\D/g, '').length >= 10 ? null : 'PHONE NEEDED')
        : (String(phone || '').replace(/\D/g, '').length >= 10 ? NAME_REQUIRED_WORDS : 'PHONE NEEDED')
    });
  }
  return out;
}
