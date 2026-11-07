/* TWO WINDOWS PER ORDER, NEVER CONFUSED (no-idle-1, migration 0119; owner Bray 2026-11-07).
 *
 * "When I look at some orders, I don't know if they truly want 5 to 6 if that's what they put in their order, or if
 * that's what we've recently told them and that's what we've limited ourselves to." Saturday 11/7 Dan's
 * time_commitment said 5:00pm-6:30pm. That was the window HSF had told him; Dan had only asked for "tomorrow evening"
 * because nobody would be home to pay. The planner held it as a hard promise and Conrad waited about 2.5 paid hours.
 *
 * Two different facts, kept apart, each with where it came from:
 *
 *   ASKED   what the CUSTOMER asked for: the website form's Time Window (raw_order_sources, as it arrived), or what the
 *           Operator recorded from their own words (order_time_windows kind ASKED: text, quote, source, HARD |
 *           FLEXIBLE). HARD = they cannot do otherwise, the planner holds it. FLEXIBLE = a preference, scored softly.
 *   TOLD    what HSF TOLD them: the newest day-before or update text for that day (customer_message_snapshots
 *           range_start_min / range_end_min), else a TOLD row the Operator recorded (a call, a hand-sent text).
 *           A soft promise HSF can widen by asking. A driver's "Ask to come early" that got a YES moves its start.
 *
 * WHAT THE PLANNER HOLDS stays `orders.time_commitment`, the one field every reader of a promise already uses
 * (planner, approval preflight, live risk, the day-before range). Recording an ASKED window sets it: HARD -> the
 * customer's words, FLEXIBLE -> nothing hard (the planner scores the preference). So every reader plans against the
 * customer's real constraint without a second meaning of "promise". When nobody has recorded an ask, the order says
 * where its time_commitment came from (the form, or typed by somebody) and, when it differs from the form, asks the
 * one question the owner could not answer: is this what they asked for, or what we told them? */
import { parseCommitment } from './commitments.mjs';

export const FIRMNESS = Object.freeze({ HARD: 'HARD', FLEXIBLE: 'FLEXIBLE' });
export const ASK_SOURCES = Object.freeze(['FORM', 'CUSTOMER_TEXT', 'CALL', 'OPERATOR']);
export const SOURCE_WORDS = Object.freeze({
  FORM: 'their order form', CUSTOMER_TEXT: 'their text', CALL: 'a call', OPERATOR: 'the Operator',
  DAY_BEFORE_TEXT: 'the day-before text'
});
const FORM_SOURCES = ['WEBSITE', 'SHEET', 'FORM', 'OLD_FORM'];

const clock = (m) => {
  if (!Number.isFinite(m)) return null;
  const t = Math.round(m), h = Math.floor(t / 60) % 24, mm = ((t % 60) + 60) % 60;
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};

/* A window's text in plain words: "5:00 PM–6:30 PM", "after 4:00 PM", "by 11:00 AM", "the evening", "any time". */
export function windowWords(text) {
  const raw = String(text || '').trim();
  if (!raw) return 'any time';
  const c = parseCommitment(raw);
  if (!c || c.kind === 'NONE') return 'any time';
  if (c.kind === 'PREFERENCE') return 'the ' + String(c.preferred || raw).toLowerCase();
  if (c.floor) return 'the evening (not before ' + clock(c.earliestMinutes) + ')';
  if (c.kind === 'AFTER') return 'after ' + clock(c.earliestMinutes);
  if (c.kind === 'BEFORE') return 'done by ' + clock(c.deadlineMinutes);
  if (c.kind === 'WINDOW' && Array.isArray(c.intervals) && c.intervals.length) {
    return c.intervals.map((iv) => clock(iv.start) + '–' + clock(iv.end)).join(' or ');
  }
  return '“' + raw + '”';
}

/* What the form said, as it arrived: the first website / sheet row's Time Window. */
export function formWindowOf(sources) {
  for (const s of (sources || [])) {
    if (!FORM_SOURCES.includes(String(s.source_type || '').toUpperCase())) continue;
    let p = {};
    try { p = typeof s.raw_payload_json === 'string' ? JSON.parse(s.raw_payload_json || '{}') : (s.raw_payload_json || {}); } catch { p = {}; }
    const text = String(p.time_window || p.time_commitment || '').trim();
    if (text) return { text, quote: text, source: 'FORM', firmness: isFlexibleDefaultWindow(text) ? FIRMNESS.FLEXIBLE : FIRMNESS.HARD,
      recorded_at: s.source_timestamp || s.imported_at || null,
      from_form: true };
  }
  return null;
}

const sameWindow = (a, b) => {
  const pa = parseCommitment(a), pb = parseCommitment(b);
  if (!pa && !pb) return true;
  if (!pa || !pb) return false;
  return JSON.stringify([pa.kind, pa.intervals || null, pa.earliestMinutes, pa.deadlineMinutes, pa.preferred || null]) ===
    JSON.stringify([pb.kind, pb.intervals || null, pb.earliestMinutes, pb.deadlineMinutes, pb.preferred || null]);
};

/* The newest ASKED row per order. */
export async function askedFor(db, orderIds) {
  const out = new Map();
  const ids = [...new Set((orderIds || []).filter(Boolean).map(String))];
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const { results = [] } = await db.prepare(
      `SELECT * FROM order_time_windows WHERE kind = 'ASKED' AND order_id IN (${slice.map(() => '?').join(',')})
        ORDER BY recorded_at, created_at, rowid`).bind(...slice).all().catch(() => ({ results: [] }));
    for (const r of results) out.set(String(r.order_id), r);
  }
  return out;
}

/* What each order was TOLD for `date`: the newest snapshot (day-before / update text), else the newest TOLD row; a
   driver's early ask that got a YES that day moves the start to the time he proposed. */
export async function toldFor(db, orderIds, date) {
  const out = new Map();
  const ids = [...new Set((orderIds || []).filter(Boolean).map(String))];
  if (!ids.length || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) return out;
  for (let i = 0; i < ids.length; i += 80) {
    const slice = ids.slice(i, i + 80);
    const q = slice.map(() => '?').join(',');
    /* The three reads travel together (live-dispatch-1: one round trip on a coalescing binding, not three). */
    const snapsP = db.prepare(
      `SELECT order_id, route_stop_id, range_start_min, range_end_min, sent_at FROM customer_message_snapshots
        WHERE delivery_date = ? AND order_id IN (${q}) AND range_start_min IS NOT NULL AND range_end_min IS NOT NULL
        ORDER BY sent_at, created_at`).bind(date, ...slice).all().catch(() => ({ results: [] }));
    const rowsP = db.prepare(
      `SELECT order_id, window_text, source, recorded_at FROM order_time_windows
        WHERE kind = 'TOLD' AND delivery_date = ? AND order_id IN (${q}) ORDER BY recorded_at, created_at, rowid`)
      .bind(date, ...slice).all().catch(() => ({ results: [] }));
    const yesP = db.prepare(
      `SELECT a.order_id, q.proposed_min, a.recorded_at FROM early_arrival_asks a
         JOIN early_arrival_asks q ON q.route_stop_id = a.route_stop_id AND q.kind = 'ASKED'
        WHERE a.kind = 'ANSWER' AND a.answer = 'YES' AND a.route_date = ? AND a.order_id IN (${q})
        ORDER BY a.recorded_at, q.recorded_at`).bind(date, ...slice).all().catch(() => ({ results: [] }));
    const [{ results: snaps = [] }, { results: rows = [] }, { results: yes = [] }] = await Promise.all([snapsP, rowsP, yesP]);
    for (const r of snaps) {
      out.set(String(r.order_id), { start_min: Number(r.range_start_min), end_min: Number(r.range_end_min),
        source: 'DAY_BEFORE_TEXT', at: r.sent_at || null, route_stop_id: r.route_stop_id || null });
    }
    for (const r of rows) {
      const c = parseCommitment(r.window_text);
      const prev = out.get(String(r.order_id));
      if (!c || c.earliestMinutes === null || c.deadlineMinutes === null) continue;
      if (prev && prev.at && r.recorded_at && prev.at > r.recorded_at) continue;
      out.set(String(r.order_id), { start_min: c.earliestMinutes, end_min: c.deadlineMinutes, source: r.source,
        at: r.recorded_at || null, route_stop_id: null });
    }
    for (const r of yes) {
      const t = out.get(String(r.order_id));
      const p = Number(r.proposed_min);
      if (t && Number.isFinite(p) && p < t.start_min) out.set(String(r.order_id), { ...t, start_min: p, early_yes: true });
    }
  }
  return out;
}

/* Where the order's time_commitment came from: ASKED (it is the recorded ask), FORM (it is the form's own window),
   NONE (no time), or UNKNOWN (somebody typed it; it may be what HSF told them). */
export function provenanceOf(order, asked, form) {
  const tc = String((order && order.time_commitment) || '').trim();
  if (asked) {
    const hard = asked.firmness === FIRMNESS.HARD ? String(asked.window_text || '').trim()
      : (hardFloorOf(asked.window_text) || '');
    if (sameWindow(tc, hard)) return 'ASKED';
  }
  if (!tc) return 'NONE';
  if (form && sameWindow(tc, form.text)) return 'FORM';
  return 'UNKNOWN';
}

/**
 * The order sheet's two windows. `sources` are its raw_order_sources rows; `date` the delivery day.
 * @returns { asked, told, planned_against, question }
 */
export async function timeWindowsView(db, order, { sources = [], date = null } = {}) {
  const asked = (await askedFor(db, [order.id])).get(String(order.id)) || null;
  const form = formWindowOf(sources);
  const day = date || order.planned_date || order.requested_date || null;
  const told = day ? ((await toldFor(db, [order.id], day)).get(String(order.id)) || null) : null;
  const prov = provenanceOf(order, asked, form);
  const tc = String(order.time_commitment || '').trim();
  const askedView = asked ? {
    text: asked.window_text || null, words: windowWords(asked.window_text), firmness: asked.firmness,
    source: asked.source, source_words: SOURCE_WORDS[asked.source] || asked.source, quote: asked.quote || null,
    recorded_at: asked.recorded_at, recorded_by: asked.recorded_by || null, replaced_commitment: asked.replaced_commitment || null,
    from_form: false
  } : (form ? { text: form.text, words: windowWords(form.text), firmness: form.firmness, source: 'FORM',
    source_words: SOURCE_WORDS.FORM, quote: form.quote, recorded_at: form.recorded_at, recorded_by: null, from_form: true } : null);
  const toldView = told ? { start_min: told.start_min, end_min: told.end_min,
    words: clock(told.start_min) + '–' + clock(told.end_min), source: told.source,
    source_words: SOURCE_WORDS[told.source] || told.source, at: told.at, early_yes: !!told.early_yes, date: day } : null;
  const defaultFlex = !asked && tc && isFlexibleDefaultWindow(tc);
  const planned = {
    text: tc || null, words: tc ? windowWords(tc) : (asked && asked.firmness === FIRMNESS.FLEXIBLE
      ? 'no hard time (prefers ' + windowWords(asked.window_text) + ')' : 'any time'),
    hard: !!tc && !defaultFlex, flexible: !!defaultFlex || !!(asked && asked.firmness === FIRMNESS.FLEXIBLE),
    provenance: prov,
    provenance_words: prov === 'ASKED' ? 'what the customer asked for'
      : prov === 'FORM' ? (defaultFlex ? 'their order form\u2019s all-day window: flexible, any time outside it is asked first'
        : 'the window on their order form')
      : prov === 'NONE' ? (asked && asked.firmness === FIRMNESS.FLEXIBLE ? 'their preference, not a hard time' : 'no time given')
      : defaultFlex ? 'the website\u2019s all-day window: flexible, and any time outside it is asked first'
      : 'typed on the order; not marked as what they asked for'
  };
  const first = String(order.customer_name || 'the customer').trim().split(/\s+/)[0];
  const question = prov === 'UNKNOWN' && !defaultFlex
    ? 'Is ' + planned.words + ' what ' + first + ' asked for, or what HSF told them? HSF plans it as a hard time until you say.'
    : null;
  return { asked: askedView, told: toldView, planned_against: planned, question,
    hard_or_flexible: asked && asked.firmness === FIRMNESS.FLEXIBLE ? 'FLEXIBLE'
      : (defaultFlex ? 'FLEXIBLE' : (tc ? 'HARD' : null)) };
}

/* The planner's view, attached by loadInputs: o.asked_window ({ text, firmness }) and o.told_window
   ({ start_min, end_min }). An order with neither plans exactly as before. */
export async function attachTimeWindows(db, orders, date) {
  if (!orders || !orders.length) return;
  const ids = orders.map((o) => o.id);
  const [asked, told] = await Promise.all([askedFor(db, ids).catch(() => new Map()), toldFor(db, ids, date).catch(() => new Map())]);
  for (const o of orders) {
    const a = asked.get(String(o.id));
    o.asked_window = a ? { text: a.window_text || null, firmness: a.firmness, source: a.source } : null;
    const t = told.get(String(o.id));
    o.told_window = t ? { start_min: t.start_min, end_min: t.end_min, source: t.source, early_yes: !!t.early_yes } : null;
  }
}

/* One ASKED row (append-only). `replaced` is what the order's time_commitment said before. */
export function askedStatement(db, { orderId, text = null, firmness, source, quote = null, replaced = null, by = null, at, id }) {
  return db.prepare(`INSERT INTO order_time_windows (id, order_id, kind, window_text, firmness, source, quote, delivery_date,
      replaced_commitment, recorded_by, recorded_at, created_at) VALUES (?, ?, 'ASKED', ?, ?, ?, ?, NULL, ?, ?, ?, ?)`)
    .bind(id, orderId, text, firmness, source, quote, replaced, by, at, at);
}

/* ---------------------------------------------------------------------------
   WHAT THE PLANNER HOLDS HARD, AND WHAT IT HOLDS AS AN ASK (no-idle-1, owner defaults 2026-11-07)

   - An evening-type ask with no clock time ("evening", "after work", "tonight") has a HARD floor of 4:00 PM
     (commitments.mjs EVENING_FLOOR_MINUTES); after that the evening is a soft preference.
   - The website's day-long default (a single window of six hours or more, the 8-6 every website order carries) is
     FLEXIBLE: the customer's availability, not a promise. The plan may go outside it, but every arrival outside it
     is an ASK the Operator sees before sending (plan.asks), never silent. An Operator who records it as what the
     customer asked, HARD, makes it hard again.
   - Anything else on time_commitment stays the hard promise it always was.
   --------------------------------------------------------------------------- */
export const FLEXIBLE_DEFAULT_MINUTES = 6 * 60;

/* A single clock window of six hours or more, nothing cut out of it, not a done-by: the website default shape. */
export function isFlexibleDefaultWindow(text) {
  const c = parseCommitment(text);
  if (!c || c.kind !== 'WINDOW' || c.doneBy || (c.excluded && c.excluded.length)) return false;
  const iv = Array.isArray(c.intervals) ? c.intervals : [];
  return iv.length === 1 && iv[0].end - iv[0].start >= FLEXIBLE_DEFAULT_MINUTES;
}

/* The hard floor an evening-type ask carries, in the planner's shape, or null. */
export function hardFloorOf(text) {
  const c = parseCommitment(text);
  return c && c.floor ? 'after 4:00pm' : null;
}

/* { hard, flexible, basis } for one order (asked_window attached by loadInputs, else read from the text alone). */
export function planningWindowsOf(order) {
  const tc = String((order && order.time_commitment) || '').trim() || null;
  const a = order && order.asked_window;
  if (a && a.firmness === FIRMNESS.HARD) return { hard: tc, flexible: null, basis: 'ASKED_HARD' };
  if (a && a.firmness === FIRMNESS.FLEXIBLE) return { hard: tc, flexible: a.text || null, basis: 'ASKED_FLEXIBLE' };
  if (tc && isFlexibleDefaultWindow(tc)) return { hard: null, flexible: tc, basis: 'DEFAULT_FLEXIBLE' };
  return { hard: tc, flexible: null, basis: tc ? 'HARD' : 'NONE' };
}

/* The hard promise approval checks, from the order row alone (no asked row in hand): a website-default window is
   flexible, everything else is what it says. Lenient only where the planner itself may be stricter. */
export function hardCommitmentText(order) {
  const tc = String((order && order.time_commitment) || '').trim() || null;
  return tc && isFlexibleDefaultWindow(tc) ? null : tc;
}
