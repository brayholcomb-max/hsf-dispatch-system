/* REPEAT REVENUE — who to ask for another delivery, in what order, and what happened when HSF asked.
 *
 * Design: docs/REPEAT_REVENUE_1_DESIGN.md, then OWNER CHANGE 9 (2026-10-16, below). Owner defaults
 * (2026-09-27): no discount, approval queue first. NOTHING HERE SENDS. HSF drafts; a person copies the
 * words, sends them from their own phone, and taps I SENT IT. HSF has no SMS system and no inbound
 * replies, so every reply (including STOP) is something a person records.
 *
 * One contact = one 10-digit phone. One opportunity per phone per season (1 July to 30 June).
 *
 * WHO IS A CONTACT (OWNER CHANGE 9, 2026-10-16): EVERY past customer or contact HSF has a phone for,
 * from every season and every source, not only paid purchases and not only customers whose
 * anniversary or elapsed window is open today. There is no 18-month cutoff any more. Sources:
 *   APP_PAID        a production app order with money that actually arrived (a CHARGED revenue entry,
 *                   amount > 0, received > 0). Revenue is min(amount, received): a tip is never revenue.
 *   APP_ORDER       any other production app order with that phone (delivered and unpaid in the app,
 *                   canceled, ...). It makes the phone a contact; it carries no money. VOID orders are
 *                   records that should never have existed and are not contacts.
 *   HISTORY_ORDER   a pre-cutover order kept as preserved history (orders.archived_at). Its stored
 *                   created_at / source_timestamp is the 2026-08-29 import, never an order date.
 *   HISTORY_LINKED  a CONFIRMED purchase_evidence_links row (migration 0083, owner-approved): last
 *                   season's order form and a Revenue Track row on the phone's identity, dated by the
 *                   link's REAL order date. Money only when the ledger row was paid and not canceled or
 *                   free (min(due, paid)). A link whose submission is an order already read above adds
 *                   its money and real date to THAT order (one purchase, never two).
 *   HISTORY_FORM    a parked link (LATER or SUGGESTED): the form submission is real, so the phone is a
 *                   contact, but the ledger row is unresolved and carries no money and no name.
 * A REJECTED LINK ADDS NOTHING (owner: "a link Bray said is NOT the same person never comes back"):
 * not its ledger money, not its date, not its name, not its no-contact flag, and not even its form
 * submission as a contact. A phone whose only evidence is a rejected link is not a contact. An order
 * the link pointed at still stands on its own, exactly as it did before any link existed.
 * Fixture, test and practice data (data_mode not PRODUCTION, a practice session) never qualify.
 * One phone is ONE contact however many orders and kinds of evidence it has.
 *
 * NEVER ASK (checked in this order): opted out (STOP or "not interested"), wrong number, the owner's
 * ledger says no contact (a CONFIRMED link, and also a PARKED one: when in doubt HSF does not text
 * someone who asked not to be contacted; a REJECTED link's flag is someone else's), open service
 * issue, money still owed (the app, or a confirmed ledger row with nothing paid), an order already
 * open or coming, delivered in the last 21 days, DELIVERED THIS SEASON and the package not burned
 * through yet, already asked or skipped this season. And, for today
 * only, nobody is offered a reorder text on a day their phone already got one or got any other HSF
 * customer text recorded as sent (TEXTED_TODAY, in the view). An EXPIRED row from the old timing
 * windows is not a reason: it was never asked, so it comes back.
 *
 * DELIVERED THIS SEASON (reorder-season-1, owner 2026-10-27, after Chas Ballingham, delivered 10/3, was sent
 * "It has been a little while since your last delivery" on 10/27): a customer with ANY delivered, open
 * or coming order in the current season (seasonOf, 1 July to 30 June) is never asked as PAST_CUSTOMER
 * or ANNIVERSARY. They may be asked only once their package's interval (POLICY.elapsed_days: Junior 60,
 * Sophomore 45, ...) has fully passed since that delivery, as ELAPSED; until then SUPPRESSED,
 * DELIVERED_THIS_SEASON (an open or coming order stays HAS_OPEN_ORDER). The person is matched by phone
 * AND by the delivery address and the full name on any of their orders (or their confirmed identity),
 * so a second phone or an old-sheet row cannot slip through. Their words say something true: "Hope the
 * wood from October has kept you warm. Running low?", never "It has been a little while".
 *
 * TIMING is words and priority now, not eligibility. ANNIVERSARY (owner 2026-10-05): 14 days before
 * to 21 days after the anniversary of the last order. ELAPSED: last delivery + a per-package interval,
 * for 30 days, inside the burn season (for a this-season customer: from the interval to the season's
 * end). Anyone else is PAST_CUSTOMER, askable all season.
 *
 * PRIORITY (rank): best prospects first, by these keys in order, deterministic:
 *   1. a row HSF can send (has words) before one blocked on a name
 *   2. more past orders first (repeat buyers)
 *   3. the bigger past order, in $50 steps (so a price change or a fee does not outrank the rest)
 *   4. the most recent season they ordered in
 *   5. the anniversary of their last order closest to today (either side; unknown date last)
 *   6. phone number, so two equal rows always come out in the same order
 *
 * DAILY BATCH (owner change 9). Lyle works POLICY.daily_batch (25) a day by default; the owner sets
 * it in operator_settings key 'reorder' { daily_batch } (1 to 200, Customer messages > CHANGE).
 * Every reorder text already marked sent today counts against it. Follow-ups and reminders that are
 * due go first (their windows close; a new ask keeps all season), then new asks in priority order.
 * Today's batch is the first (batch - sent today) of that list; the rest sit behind SHOW THE REST.
 *
 * APPROVAL AND CADENCE. Per phone per season: ONE initial ask, at most ONE follow-up 10 to 14 days
 * later, and at most ONE friendly reminder 14 to 21 days after the follow-up (owner change 9), each
 * only while there is no reply, no order and no reason not to ask. The limit is held by the database,
 * not by the screen: one opportunity row per (phone, season) and one communication_events row per
 * idempotency key ('repeat:<id>', 'repeat:<id>:follow-up', 'repeat:<id>:reminder'), so a fourth
 * message can never be recorded, and nextMessage() drafts nothing after the third. */

import { newId, nowIso, dollarStringFromCents } from './db.mjs';
import { normalizePhone } from './canonical.mjs';
import { customerNameParts, greetingFromParts, withoutEmDash, LAST_NAME_NEEDED_WORDS, NAME_REQUIRED } from './customer-name.mjs';
import { senderPhrase } from './sender-identity.mjs';

export const POLICY = {
  timing_mode: 'BOTH',
  /* Owner 2026-10-05: due 14 days before the anniversary of the last order (was 21). */
  anniversary_lead_days: 14,
  anniversary_trail_days: 21,
  elapsed_days: { FRESHMAN: 30, SOPHOMORE: 45, JUNIOR: 60, SENIOR: 90, CUSTOM: 60, MIXED: 60 },
  elapsed_window_days: 30,
  burn_season: ['10-15', '02-28'],
  min_days_since_delivery: 21,
  attribution_days: 45,
  /* OWNER 2026-10-31 (reorder-easy-1): ONE FOLLOW-UP EVERY WEEK, at a good time, until they answer. Any answer (yes, no,
     stop), an order, Doesn't want more or a stop ends them; the season's end does too. Replaces the 10/16 cadence (one
     follow-up 10-14 days after the ask, one reminder 14-21 days after that, three texts a season). */
  follow_up_every_days: 7,
  max_messages_per_season: null,
  daily_batch: 25,
  daily_batch_range: [1, 200],
  offer: 'NONE'
};

/* The owner's HOLD: the row stays in the season, out of the queue, until released. */
export const HOLD = 'OWNER_HOLD';
/* NOT NOW (reorder-easy-1): Lyle passed over this customer for today. The row stays exactly as it was; it is out of
   today's reorder texts and back tomorrow on its own (the day is part of the mark, so nothing has to clear it). */
export const NOT_NOW = 'NOT_NOW:';
export const notNowMark = (today) => NOT_NOW + today;
export const notNowToday = (r, today) => !!r && r.blocker === notNowMark(today);
/* One key per text, so a double tap records one: the ask 'repeat:<id>', the first follow-up 'repeat:<id>:follow-up' (as
   before), the n-th weekly follow-up 'repeat:<id>:follow-up:<n>'. REMINDER_KEY is the 10/16 third text, still read. */
export const FOLLOW_UP_KEY = (id, n = 1) => 'repeat:' + id + ':follow-up' + (Number(n) > 1 ? ':' + Number(n) : '');
export const REMINDER_KEY = (id) => 'repeat:' + id + ':reminder';

/* WHAT HAS BEEN SENT FOR EACH OPPORTUNITY, from its own text records (one read for the whole list): how many follow-ups,
   the first follow-up, the old reminder, and the last text of any kind. */
export async function touchFacts(db) {
  const { results = [] } = await db.prepare(
    `SELECT idempotency_key, occurred_at FROM communication_events WHERE idempotency_key LIKE 'repeat:%'`).all().catch(() => ({ results: [] }));
  const by = new Map();
  for (const r of results) {
    const m = /^repeat:([^:]+)(?::(.+))?$/.exec(String(r.idempotency_key || ''));
    if (!m) continue;
    const f = by.get(m[1]) || { follow_ups_sent: 0, follow_up_at: null, reminder_at: null, last_text_at: null };
    if (m[2]) {
      f.follow_ups_sent++;
      if (m[2] === 'follow-up') f.follow_up_at = r.occurred_at;
      /* THE FRIENDLY REMINDER: the 10/16 third text, or since 10/31 any weekly follow-up after the first (they carry the
         reminder words, weeklyDraftFor). The earliest one, as the season funnel counts it (measurement). */
      if ((m[2] === 'reminder' || /^follow-up:\d+$/.test(m[2])) && (!f.reminder_at || String(r.occurred_at) < String(f.reminder_at))) {
        f.reminder_at = r.occurred_at;
      }
    }
    if (!f.last_text_at || String(r.occurred_at) > String(f.last_text_at)) f.last_text_at = r.occurred_at;
    by.set(m[1], f);
  }
  return by;
}
export const withTouchFacts = (row, facts) => ({ ...row, ...((facts && facts.get(row.id)) || { follow_ups_sent: 0, follow_up_at: null, reminder_at: null, last_text_at: null }) });

/* A GOOD TIME (owner 2026-10-31): Saturday 9 to 11 AM first, Tuesday or Thursday 5 to 7 PM second, never in quiet hours.
   From a day a text may go: that week's Saturday when it is at most two days away, else the first Tuesday or Thursday
   that comes sooner (Thursday or Friday -> Saturday; Sunday or Monday -> Tuesday; Wednesday -> Thursday). */
const SLOTS = { 6: { from: '09:00', to: '11:00', hours: '9 to 11 AM' }, 2: { from: '17:00', to: '19:00', hours: '5 to 7 PM' },
  4: { from: '17:00', to: '19:00', hours: '5 to 7 PM' } };
const DOW = (d) => new Date(String(d).slice(0, 10) + 'T12:00:00Z').getUTCDay();
export function bestSlot(fromDay) {
  const next = (want) => { let d = String(fromDay).slice(0, 10); for (let i = 0; i < 7 && !want(DOW(d)); i++) d = addBusinessDays(d, 1); return d; };
  const sat = next((w) => w === 6);
  const tt = next((w) => w === 2 || w === 4);
  const date = businessDaysBetween(String(fromDay).slice(0, 10), sat) <= 2 || sat <= tt ? sat : tt;
  const slot = SLOTS[DOW(date)];
  const words = new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }) +
    ', ' + slot.hours;
  return { date, from: slot.from, to: slot.to, words };
}
/* The day the pre-cutover history was imported: a stored date on it is the import, not the order. */
const IMPORT_DAY = '2026-08-29';

/* Calendar arithmetic on business dates: the shared helpers, never a UTC "today". */
import { addDays as addBusinessDays, daysBetween as businessDaysBetween, businessDate, businessDayOf, businessDayRange } from './business-date.mjs';
/* THE GEORGIA DAY OF A STORED VALUE (ops-integrity-1). An order's created_at / source_timestamp and a
   text's sent_at are UTC instants: sliced, an order placed after 8 PM EDT had its anniversary (and so
   its reorder due day) a day late, and "days to order" counted a day too many. A bare date is kept. */
const day = (d) => businessDayOf(d) || String(d).slice(0, 10);
const t = (d) => Date.parse(day(d) + 'T12:00:00Z');
export const daysBetween = (a, b) => businessDaysBetween(day(a), day(b));
const addDays = (d, n) => addBusinessDays(day(d), n);

/* 2026-09-27 -> '2026-27'; 2027-02-01 -> '2026-27'. */
export function seasonOf(date) {
  const y = Number(String(date).slice(0, 4)), m = Number(String(date).slice(5, 7));
  const start = m >= 7 ? y : y - 1;
  return start + '-' + String(start + 1).slice(2);
}
/* A month-day moved into the season that contains `today`. */
function inSeason(mmdd, today) {
  const start = Number(seasonOf(today).slice(0, 4));
  const m = Number(mmdd.slice(0, 2));
  return (m >= 7 ? start : start + 1) + '-' + (mmdd === '02-29' ? '02-28' : mmdd);
}
function inBurnSeason(date, [from, to]) {
  const md = String(date).slice(5, 10);
  return from <= to ? (md >= from && md <= to) : (md >= from || md <= to);
}
/* Days from today to the nearest anniversary of `date` (either side), or null. */
export function anniversaryGap(date, today) {
  if (!date) return null;
  const md = String(date).slice(5, 10) === '02-29' ? '02-28' : String(date).slice(5, 10);
  const y = Number(String(today).slice(0, 4));
  return Math.min(...[y - 1, y, y + 1].map((yy) => Math.abs(daysBetween(yy + '-' + md, today))));
}

/* STOP, QUIT, END, REVOKE, OPT OUT, CANCEL, UNSUBSCRIBE (alone, as carriers treat them), and any
   clear request not to be texted. "Stop by at 2" is not an opt-out; "stop texting me" is. */
const KEYWORDS = new Set(['stop', 'stopall', 'quit', 'end', 'revoke', 'optout', 'opt out', 'cancel',
  'unsubscribe', 'remove', 'stop please', 'please stop']);
const PHRASES = [
  /\bstop\s+(texting|messaging|contacting|sending)\b/i, /\b(don'?t|do not|dont)\s+(text|message|contact)\b/i,
  /\bremove\s+me\b/i, /\btake\s+me\s+off\b/i, /\bunsubscribe\b/i, /\bopt\s*(me\s+)?out\b/i,
  /\bno\s+more\s+(texts|messages)\b/i, /\bleave\s+me\s+alone\b/i, /\bnot\s+interested\b/i,
  /\blose\s+my\s+number\b/i, /\bwrong\s+number\b/i
];
export function optOutFrom(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  const bare = raw.toLowerCase().replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (KEYWORDS.has(bare)) return { scope: 'ALL_TEXT', method: 'REPLY_STOP', wrong_number: false };
  if (/\bwrong\s+number\b/i.test(raw)) return { scope: 'ALL_TEXT', method: 'REPLY_WORDS', wrong_number: true };
  if (PHRASES.some((p) => p.test(raw))) {
    return { scope: /\bnot\s+interested\b/i.test(raw) ? 'MARKETING_TEXT' : 'ALL_TEXT',
      method: 'REPLY_WORDS', wrong_number: false };
  }
  return null;
}

const OPEN_ORDER = `('NEW','ACKNOWLEDGED','ASSIGNED','SCHEDULED')`;
const OWED = `('UNPAID','PARTIAL','PAYMENT_UNKNOWN','AWAITING_CONFIRMATION')`;
/* Money that actually arrived for an order: CHARGED, not void, production, min(amount, received). */
const PAID_ENTRY = `(e.order_id = o.id OR e.source_key = 'HSF-ORDER-' || o.id) AND e.status != 'VOID'
  AND e.data_mode = 'PRODUCTION' AND COALESCE(e.charge_kind, 'CHARGED') != 'COMPLIMENTARY'
  AND e.amount_cents > 0 AND e.received_cents > 0`;

/* Everything the rules need, in seven reads. */
export async function gather(db, season) {
  /* Every production order with a phone, all seasons, archived history included. */
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.phone, o.customer_name, o.title, o.package, o.order_status, o.archived_at, o.created_at,
            o.requested_date, o.planned_date, o.address,
            (SELECT MIN(r.source_timestamp) FROM raw_order_sources r WHERE r.canonical_order_id = o.id) AS ordered_at,
            (SELECT MAX(rr.route_date) FROM route_stops s JOIN routes rr ON rr.id = s.route_id
              WHERE s.order_id = o.id AND s.status = 'COMPLETE') AS stop_date,
            (SELECT MAX(p.delivered_on) FROM past_deliveries p WHERE p.order_id = o.id) AS pd_date,
            (SELECT MAX(e.occurred_date) FROM revenue_entries e WHERE ${PAID_ENTRY}) AS occurred_date,
            (SELECT COALESCE(SUM(CASE WHEN e.received_cents > e.amount_cents THEN e.amount_cents ELSE e.received_cents END), 0)
               FROM revenue_entries e WHERE ${PAID_ENTRY}) AS revenue_cents
       FROM orders o
      WHERE COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION' AND o.practice_session_id IS NULL
        AND o.order_status != 'VOID' AND o.phone IS NOT NULL AND TRIM(o.phone) != ''`).all();
  const { results: open = [] } = await db.prepare(
    `SELECT id, phone, created_at, address, customer_name FROM orders
      WHERE order_status IN ${OPEN_ORDER} AND archived_at IS NULL
        AND COALESCE(data_mode, 'PRODUCTION') = 'PRODUCTION' AND practice_session_id IS NULL`).all();
  const { results: recovery = [] } = await db.prepare(
    `SELECT o.phone FROM service_recovery sr JOIN orders o ON o.id = sr.original_order_id
      WHERE sr.status IN ('OPEN','SCHEDULED') AND COALESCE(sr.data_mode, 'PRODUCTION') = 'PRODUCTION'`).all();
  const { results: owed = [] } = await db.prepare(
    `SELECT o.phone FROM revenue_entries e JOIN orders o ON o.id = e.order_id
      WHERE e.status IN ${OWED} AND e.data_mode = 'PRODUCTION'`).all();
  const { results: consent = [] } = await db.prepare(
    `SELECT phone_key, action, occurred_at FROM contact_consent_events
      WHERE data_mode = 'PRODUCTION' ORDER BY occurred_at`).all();
  /* Owner-decided history links. REJECTED rows are never read (see the header). CONFIRMED rows carry
     the identity and the ledger row; parked rows (LATER, SUGGESTED) only their form submission and
     the ledger's no-contact flag. */
  const { results: linked = [] } = await db.prepare(
    `SELECT l.id AS link_id, l.state, l.phone_key, l.order_date, l.package, l.submission_key,
            (SELECT o.id FROM orders o WHERE o.id = l.submission_key) AS anchor_order_id,
            ci.canonical_name, ci.surname, ci.surname_missing,
            lr.ledger_date, lr.due_cents, lr.paid_cents, lr.canceled, lr.free, lr.no_contact
       FROM purchase_evidence_links l
       LEFT JOIN customer_identities ci ON ci.id = l.identity_id AND ci.phone_key = l.phone_key
            AND COALESCE(ci.data_mode, 'PRODUCTION') = 'PRODUCTION'
       LEFT JOIN legacy_ledger_rows lr ON lr.fingerprint = l.ledger_fingerprint
      WHERE COALESCE(l.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND ((l.state = 'CONFIRMED' AND l.decision = 'YES' AND l.owner_confirmed = 1 AND ci.id IS NOT NULL)
             OR l.state IN ('LATER', 'SUGGESTED'))`).all();
  /* This season's rows a person already acted on: one opportunity per phone per season. */
  const { results: seasonRows = [] } = season ? await db.prepare(
    `SELECT phone_key, state, sent_at FROM reorder_opportunities
      WHERE season = ? AND data_mode = 'PRODUCTION'`).bind(season).all() : { results: [] };
  return { orders, open, recovery, owed, consent, linked, seasonRows };
}

const key = (phone) => { const p = normalizePhone(phone); return p.length === 10 ? p : null; };
const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '').slice(0, 10)) && Number.isFinite(t(d));
/* A stored date as a business day, or null when there is none or it is the history import's date. */
const realDay = (d) => { if (!d) return null; const x = day(d); return isDate(x) && x !== IMPORT_DAY ? x : null; };
/* The history import's own stamp: its UTC date or its Georgia day is IMPORT_DAY (see orderTouch). */
export const importStamp = (d) => !!d && (String(d).slice(0, 10) === IMPORT_DAY || day(d) === IMPORT_DAY);
const PACKAGES = new Set(['FRESHMAN', 'SOPHOMORE', 'JUNIOR', 'SENIOR', 'CUSTOM', 'MIXED']);
export const packageOf = (p) => { const u = String(p || '').trim().toUpperCase(); return PACKAGES.has(u) ? u : 'UNKNOWN'; };

/* One app or history order as the rules see it. `counts` = it happened (delivered, or kept as
   history), so it is a past order for priority; a canceled or still-open order does not count. */
export function orderTouch(r) {
  const archived = !!r.archived_at;
  const completed = r.order_status === 'COMPLETED';
  const revenue = Number(r.revenue_cents || 0);
  /* Only a HISTORY row carries the import's stamps. An app order's dates are real, 2026-08-29 included: that was a
     real delivery Saturday, and reading it as "no date" made two 8/29 customers look like past customers
     (reorder-season-1). */
  const real = archived ? realDay : (d) => { if (!d) return null; const x = day(d); return isDate(x) ? x : null; };
  const delivered = real(r.stop_date) || real(r.pd_date) ||
    (completed ? real(r.planned_date) || real(r.requested_date) || real(r.occurred_date) : null);
  /* A history row's own stamps are the import; only an app order's creation is its order date. THE IMPORT RAN ON THE
     EVENING OF 2026-08-28 GEORGIA TIME (reorder-easy-1): its stamps are 2026-08-29 00:04 to 03:xx UTC, so their Georgia
     day is 08-28 and realDay() let them through as a real order date. Every history customer then read as "ordered this
     season" (season 2026-27 starts 1 July), which closed their anniversary window and put them under the this-season
     rule. A history stamp on the import's UTC day is the import, whatever its Georgia day. */
  const ordered = archived ? (importStamp(r.ordered_at) ? null : realDay(r.ordered_at))
    : (realDay(r.ordered_at) || realDay(r.created_at));
  const when = delivered || ordered || realDay(r.requested_date) || realDay(r.planned_date);
  return { order_id: r.id, archived, evidence: archived ? 'HISTORY_ORDER' : revenue > 0 ? 'APP_PAID' : 'APP_ORDER',
    entry_id: r.id, name: r.customer_name, title: r.title, address: r.address || null,
    canceled: r.order_status === 'CANCELED', package: packageOf(r.package || (archived ? '' : 'JUNIOR')),
    ordered, delivered, when, revenue,
    counts: r.order_status !== 'CANCELED' && (completed || archived), from_order: true,
    no_contact: false, owed: false };
}

/* A linked purchase as the rules see it, or null when it adds nothing. CONFIRMED: the ledger row's
   money when it was paid and not canceled or free; the delivered date is the ledger's when it is a
   real date 0 to 60 days after the order, else the order date. PARKED: the form submission only. */
export function linkedPurchase(r, policy = POLICY) {
  const ordered = realDay(r.order_date || '');
  if (r.state && r.state !== 'CONFIRMED') {
    return { order_id: r.anchor_order_id || null, entry_id: r.link_id, evidence: 'HISTORY_FORM', name: null, title: null,
      surname: null, surname_missing: 0, package: packageOf(r.package), delivered: null, ordered, when: ordered,
      revenue: 0, counts: false, parked: true, no_contact: !!Number(r.no_contact || 0), owed: false };
  }
  if (!ordered) return null;
  const paid = Number(r.paid_cents || 0), due = Number(r.due_cents || 0);
  const canceled = !!Number(r.canceled || 0), free = !!Number(r.free || 0);
  const ld = realDay(r.ledger_date || '');
  const lag = ld ? daysBetween(ordered, ld) : null;
  const delivered = canceled ? null : (lag !== null && lag >= 0 && lag <= 60 ? ld : ordered);
  const revenue = paid > 0 && !canceled && !free ? (due > 0 ? Math.min(due, paid) : paid) : 0;
  return { order_id: r.anchor_order_id || null, entry_id: r.link_id, evidence: 'HISTORY_LINKED',
    name: r.canonical_name || null, title: null, surname: Number(r.surname_missing || 0) ? null : (r.surname || null),
    surname_missing: Number(r.surname_missing || 0) ? 1 : 0,
    package: packageOf(r.package), delivered, ordered, when: delivered || ordered, revenue, counts: !canceled,
    no_contact: !!Number(r.no_contact || 0),
    /* The owner's own ledger says nothing was paid for a delivery that was neither canceled nor free. */
    owed: !(paid > 0) && !canceled && !free && due > 0 };
}

const maxDate = (xs) => xs.filter(Boolean).sort().pop() || null;

/* THE SAME PERSON ON ANOTHER PHONE OR ROW (reorder-season-1). An address key: the street part (before the
   first comma), lower case, punctuation gone, the common street words shortened, starting with a house
   number ("1100 Laurel Oak Dr, Cumming" -> "1100 laurel oak dr"). A name key: the first and last word of
   the full name, titles dropped, two words at least. Either one matching is the same customer here: the
   cost of a wrong match is a text not sent, the cost of a miss is the Chas Ballingham text. */
const STREET = { street: 'st', drive: 'dr', road: 'rd', lane: 'ln', court: 'ct', circle: 'cir', avenue: 'ave', trail: 'trl',
  place: 'pl', boulevard: 'blvd', parkway: 'pkwy', terrace: 'ter', highway: 'hwy', point: 'pt', cove: 'cv', crossing: 'xing' };
export function addressKey(a) {
  const s = String(a || '').split(',')[0].toLowerCase().replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/^\d+ [a-z0-9]/.test(s)) return null;
  const words = s.replace(/\b(apt|unit|suite|ste|lot)\b.*$/, '').trim().split(' ').map((w) => STREET[w] || w);
  return words.length >= 2 ? words.join(' ') : null;
}
export function nameKey(n) {
  const w = String(n || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((x) => x && !/^(mr|mrs|ms|miss|dr|jr|sr|ii|iii)$/.test(x));
  return w.length >= 2 ? w[0] + ' ' + w[w.length - 1] : null;
}

/* Judge every contact for `today`. Pure given the gathered rows. */
export function judge(rows, today, policy = POLICY) {
  const byPhone = new Map();
  const byOrder = new Map();
  const add = (k, x) => { const l = byPhone.get(k) || []; l.push(x); byPhone.set(k, l); };
  for (const r of rows.orders || []) {
    const k = key(r.phone);
    if (!k) continue;
    const x = orderTouch(r);
    byOrder.set(r.id, x);
    add(k, x);
  }
  for (const r of rows.linked || []) {
    const k = key(r.phone_key);
    if (!k) continue;
    const p = linkedPurchase(r, policy);
    if (!p) continue;
    const same = p.order_id && byOrder.get(p.order_id);
    if (same) {
      /* The link is evidence ABOUT that order: one purchase, never two. The app's own money wins; a
         history order gains the ledger's money and the link's real order date. */
      if (p.parked) { same.no_contact = same.no_contact || p.no_contact; continue; }
      same.no_contact = same.no_contact || p.no_contact;
      same.owed = same.owed || (same.revenue === 0 && p.owed);
      if (same.revenue === 0 && p.revenue > 0) {
        Object.assign(same, { revenue: p.revenue, evidence: 'HISTORY_LINKED', entry_id: p.entry_id,
          ordered: same.ordered || p.ordered, delivered: same.delivered || p.delivered });
        same.when = same.delivered || same.ordered || same.when;
      }
      same.linked = p;
      continue;
    }
    add(k, p);
  }
  const has = (list) => new Set(list.map((x) => key(x.phone)).filter(Boolean));
  const openPhones = has(rows.open), recoveryPhones = has(rows.recovery), owedPhones = has(rows.owed);
  /* THIS SEASON'S DELIVERIES AND OPEN ORDERS, by address and by name (reorder-season-1). */
  const season0 = seasonOf(today);
  const seasonByAddr = new Map(), seasonByName = new Map();
  const remember = (m, k, x) => { if (!k) return; const l = m.get(k) || []; l.push(x); m.set(k, l); };
  for (const [, l] of byPhone) {
    for (const x of l) {
      if (!x.from_order || x.canceled || !x.delivered || seasonOf(x.delivered) !== season0) continue;
      remember(seasonByAddr, addressKey(x.address), x); remember(seasonByName, nameKey(x.name), x);
    }
  }
  const openByAddr = new Set((rows.open || []).map((o) => addressKey(o.address)).filter(Boolean));
  const openByName = new Set((rows.open || []).map((o) => nameKey(o.customer_name)).filter(Boolean));
  const consentState = new Map();
  for (const c of rows.consent) consentState.set(c.phone_key, c.action);
  const acted = new Map();
  for (const r of rows.seasonRows || []) {
    if (r.sent_at) acted.set(r.phone_key, 'ASKED_THIS_SEASON');
    else if (r.state === 'SKIPPED') acted.set(r.phone_key, 'SKIPPED_THIS_SEASON');
  }

  const season = seasonOf(today);
  const seasonEnd = (Number(season.slice(0, 4)) + 1) + '-06-30';
  const out = [];
  for (const [phone, list] of byPhone) {
    list.sort((a, b) => String(a.when || '').localeCompare(String(b.when || '')));
    const last = list[list.length - 1];
    /* The name a person reads: the app's own customer record when there is one (the owner's
       precedence), else the identity the owner confirmed, else the history order. Never invented. */
    const app = list.filter((x) => x.from_order && !x.archived).pop();
    const linkedOne = list.map((x) => (x.from_order ? x.linked : x.evidence === 'HISTORY_LINKED' ? x : null)).filter(Boolean).pop();
    const historyOrder = list.filter((x) => x.archived).pop();
    const anchor = app || historyOrder || list.filter((x) => x.order_id).pop() || last;
    const paidList = list.filter((x) => x.revenue > 0);
    const lastPaid = paidList.slice().sort((a, b) => String(a.when || '').localeCompare(String(b.when || ''))).pop() || null;
    const counted = list.filter((x) => x.counts);
    const seasons = new Set(counted.map((x) => x.when && seasonOf(x.when)).filter(Boolean));
    const lastOrderDate = maxDate(list.map((x) => x.when));
    /* WHO THIS PERSON IS, beyond the phone: every address and full name on their orders and identity. */
    const addrKeys = new Set(list.map((x) => addressKey(x.address)).filter(Boolean));
    const nameKeys = new Set(list.map((x) => nameKey(x.name)).filter(Boolean));
    /* DELIVERED THIS SEASON (reorder-season-1): on this phone, or at this address, or under this name. */
    const seasonHits = list.filter((x) => !x.canceled && x.delivered && seasonOf(x.delivered) === season0);
    for (const k of addrKeys) seasonHits.push(...(seasonByAddr.get(k) || []));
    for (const k of nameKeys) seasonHits.push(...(seasonByName.get(k) || []));
    const seasonLast = seasonHits.slice().sort((a, b) => String(a.delivered).localeCompare(String(b.delivered))).pop() || null;
    const openElsewhere = [...addrKeys].some((k) => openByAddr.has(k)) || [...nameKeys].some((k) => openByName.has(k));
    const lastDelivered = maxDate(list.map((x) => x.delivered).concat(seasonLast ? [seasonLast.delivered] : []));
    const since = lastDelivered ? daysBetween(lastDelivered, today) : null;
    const seasonInterval = seasonLast ? (policy.elapsed_days[seasonLast.package] || policy.elapsed_days.JUNIOR) : null;
    const seasonDue = seasonLast ? addDays(seasonLast.delivered, seasonInterval) : null;
    /* A CANCELED ORDER IS NOT WHEN THEY LAST BOUGHT (reorder-easy-1): the anniversary is of an order that happened. */
    const lastOrdered = list.filter((x) => !x.canceled && (x.ordered || x.when))
      .sort((a, b) => String(a.ordered || a.when).localeCompare(String(b.ordered || b.when))).pop() || null;
    const lastOrderedDate = lastOrdered ? (lastOrdered.ordered || lastOrdered.when) : null;
    const name = app ? app.name : linkedOne ? linkedOne.name : historyOrder ? historyOrder.name : last.name;
    const base = { phone_key: phone, season, anchor_order_id: anchor.order_id || null, evidence: (lastPaid || last).evidence,
      evidence_ref: (lastPaid || last).entry_id, evidence_kinds: [...new Set(list.map((x) => x.evidence)
        .concat(list.filter((x) => x.linked && !x.linked.parked).map(() => 'HISTORY_LINKED')))].sort(),
      last_paid_date: lastPaid ? (lastPaid.delivered || lastPaid.when) : null, last_order_date: lastOrderDate,
      last_delivered_date: lastDelivered, last_package: (lastPaid || last).package,
      last_amount_cents: lastPaid ? lastPaid.revenue : 0, seasons_bought: seasons.size, paid_orders: paidList.length,
      past_orders: counted.length, days_since_last: since,
      customer_name: name || null, title: app ? app.title : null,
      name_from: app ? 'APP' : linkedOne ? 'IDENTITY' : 'ORDER', surname: linkedOne ? linkedOne.surname : null,
      surname_missing: !app && linkedOne ? linkedOne.surname_missing : 0,
      priority: { past_orders: counted.length, biggest_cents: Math.max(0, ...list.map((x) => x.revenue)),
        last_season: lastOrderDate ? seasonOf(lastOrderDate) : null,
        anniversary_gap: anniversaryGap(lastOrderedDate, today) } };

    let reason = null;
    const c = consentState.get(phone);
    if (c === 'OPT_OUT') reason = 'OPTED_OUT';
    else if (c === 'WRONG_NUMBER') reason = 'WRONG_NUMBER';
    else if (list.some((x) => x.no_contact)) reason = 'NO_CONTACT';
    else if (recoveryPhones.has(phone)) reason = 'OPEN_SERVICE_ISSUE';
    else if (owedPhones.has(phone) || list.some((x) => x.owed)) reason = 'BALANCE_OWED';
    /* An order already open or coming is the customer answering before HSF asks: on this phone, or at
       this address or under this name on another (reorder-season-1). */
    else if (openPhones.has(phone) || openElsewhere) reason = 'HAS_OPEN_ORDER';
    else if (since !== null && since < policy.min_days_since_delivery) reason = 'TOO_SOON';
    /* DELIVERED THIS SEASON (reorder-season-1, owner 2026-10-27): not until the package is burned through. */
    else if (seasonDue && today < seasonDue) reason = 'DELIVERED_THIS_SEASON';
    else if (acted.has(phone)) reason = acted.get(phone);

    /* THE ANNIVERSARY OF THE LAST ORDER (owner 2026-10-05), only for a customer who has not ordered
       again this season, and the time since the last delivery: words and priority, not a gate. */
    /* A CANCELED ORDER THIS SEASON IS NOT "ORDERED THIS SEASON" (reorder-easy-1, audit 10/31: Laura Hullingham, Larry and Ryan
       Bellingham, Harrison Clellingham canceled in October and got no wood). They are asked, with their own words (draftFor). */
    const thisSeason = (x) => (x.ordered || x.when) && seasonOf(x.ordered || x.when) === season;
    const orderedThisSeason = !!seasonLast || list.some((x) => !x.canceled && thisSeason(x));
    const canceledThisSeason = !orderedThisSeason && list.some((x) => x.canceled && thisSeason(x));
    const annCandidate = !orderedThisSeason && lastOrderedDate ? inSeason(lastOrderedDate.slice(5, 10), today) : null;
    const ann = annCandidate && daysBetween(annCandidate, today) <= policy.anniversary_trail_days ? annCandidate : null;
    const annOpen = ann ? addDays(ann, -policy.anniversary_lead_days) : null;
    const annClose = ann ? addDays(ann, policy.anniversary_trail_days) : null;
    const interval = policy.elapsed_days[last.package] || policy.elapsed_days.JUNIOR;
    const due = lastDelivered ? addDays(lastDelivered, interval) : null;
    const dueClose = due ? addDays(due, policy.elapsed_window_days) : null;
    const annNow = !!ann && today >= annOpen && today <= annClose;
    const elapsedNow = !!due && today >= due && today <= dueClose && inBurnSeason(today, policy.burn_season);
    const row = { ...base, last_delivered_date: lastDelivered, anniversary_date: ann,
      elapsed_due_date: seasonDue || due, ordered_this_season: orderedThisSeason, canceled_this_season: canceledThisSeason,
      season_delivered_date: seasonLast ? seasonLast.delivered : null };

    if (reason) { out.push({ ...row, state: 'SUPPRESSED', suppress_reason: reason }); continue; }
    /* A this-season customer whose package is burned through: ELAPSED, never PAST_CUSTOMER or ANNIVERSARY. */
    if (seasonLast) {
      out.push({ ...row, state: 'ELIGIBLE', trigger_model: 'ELAPSED', eligible_on: seasonDue, window_closes_on: seasonEnd });
      continue;
    }
    const model = annNow ? 'ANNIVERSARY' : elapsedNow ? 'ELAPSED' : 'PAST_CUSTOMER';
    out.push({ ...row, state: 'ELIGIBLE', trigger_model: model,
      eligible_on: model === 'ANNIVERSARY' ? annOpen : model === 'ELAPSED' ? due : today,
      window_closes_on: model === 'ANNIVERSARY' ? annClose : model === 'ELAPSED' ? dueClose : seasonEnd });
  }
  return out;
}

/* PRIORITY (header): sendable, more past orders, bigger past order in $50 steps, most recent season,
   anniversary closest to today, then phone. Reads o.priority (today's judgement), falling back to
   the stored row's columns. */
export function priorityOf(o) {
  const p = o.priority || {};
  return {
    sendable: o.sendable === false ? 0 : 1,
    past_orders: Number(p.past_orders != null ? p.past_orders : (o.paid_orders || 0)),
    amount_step: Math.floor(Number(p.biggest_cents != null ? p.biggest_cents : (o.last_amount_cents || 0)) / 5000),
    last_season: p.last_season || (o.last_paid_date ? seasonOf(o.last_paid_date) : ''),
    anniversary_gap: p.anniversary_gap != null ? p.anniversary_gap : 999
  };
}
export function rank(list) {
  return list.slice().sort((a, b) => {
    const x = priorityOf(a), y = priorityOf(b);
    return (y.sendable - x.sendable) || (y.past_orders - x.past_orders) || (y.amount_step - x.amount_step) ||
      String(y.last_season).localeCompare(String(x.last_season)) || (x.anniversary_gap - y.anniversary_gap) ||
      String(a.phone_key || '').localeCompare(String(b.phone_key || ''));
  });
}

/* TODAY'S BATCH (owner change 9). `touches` are the due follow-ups and reminders, `asks` the ranked
   new asks, both already without anyone texted today. Due touches go first (their windows close), and
   every reorder text already marked sent today uses up one place. Marks each item in_batch. */
export function batchOf(touches, asks, size, sentToday) {
  let open = Math.max(0, Number(size) - Number(sentToday || 0));
  const take = (x) => { x.in_batch = open > 0; if (open > 0) open--; return x; };
  const t2 = touches.slice().sort((a, b) => String(a.closes_on || '').localeCompare(String(b.closes_on || '')) ||
    String(a.phone_key || '').localeCompare(String(b.phone_key || ''))).map(take);
  const a2 = asks.map(take);
  const inBatch = t2.filter((x) => x.in_batch).length + a2.filter((x) => x.in_batch).length;
  return { touches: t2, asks: a2, size: Number(size), sent_today: Number(sentToday || 0),
    open: Math.max(0, Number(size) - Number(sentToday || 0)), in_batch: inBatch, rest: t2.length + a2.length - inBatch };
}

/* The owner's daily batch size: operator_settings 'reorder' { daily_batch }, 1 to 200, default 25. */
export const validBatchSize = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= POLICY.daily_batch_range[0] && n <= POLICY.daily_batch_range[1] ? n : null;
};
export async function readBatchSize(db) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = 'reorder'`).first().catch(() => null);
  let v = null; try { v = row ? JSON.parse(row.value_json) : null; } catch { v = null; }
  return (v && validBatchSize(v.daily_batch)) || POLICY.daily_batch;
}

/* WHO WAS TEXTED TODAY, and how many reorder texts were marked sent today. Any customer text recorded
   as SENT by SMS on this business day counts: a reorder text by its opportunity's phone, any other by
   its order's phone. */
export async function textedToday(db, today) {
  const w = businessDayRange(today);
  if (!w) return { phones: new Set(), reorder_sent: 0 };
  const { results = [] } = await db.prepare(
    `SELECT c.idempotency_key, o.phone, r.phone_key
       FROM communication_events c
       LEFT JOIN orders o ON o.id = c.order_id
       LEFT JOIN reorder_opportunities r ON c.idempotency_key LIKE 'repeat:%'
            AND r.id = CASE WHEN instr(substr(c.idempotency_key, 8), ':') > 0
                            THEN substr(c.idempotency_key, 8, instr(substr(c.idempotency_key, 8), ':') - 1)
                            ELSE substr(c.idempotency_key, 8) END
      WHERE c.status = 'SENT' AND c.channel = 'SMS' AND c.occurred_at >= ? AND c.occurred_at < ?`
  ).bind(w.startIso, w.endIso).all().catch(() => ({ results: [] }));
  const phones = new Set();
  let reorderSent = 0;
  for (const r of results) {
    if (/^repeat:/.test(String(r.idempotency_key || ''))) reorderSent++;
    for (const p of [r.phone_key, key(r.phone || '')]) if (p) phones.add(p);
  }
  return { phones, reorder_sent: reorderSent };
}

const PKG = { FRESHMAN: 'Freshman', SOPHOMORE: 'Sophomore', JUNIOR: 'Junior', SENIOR: 'Senior', CUSTOM: 'custom order', MIXED: 'mixed order' };
export const packageWords = (p) => PKG[p] || 'package not recorded';
const monthYear = (d) => new Date(t(d)).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthDay = (d) => new Date(t(d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
/* The month money last arrived, and the month they last ordered (paid or not). */
export const lastPurchaseMonth = (o) => (o.last_paid_date ? monthYear(o.last_paid_date) : null);
export const lastOrderMonth = (o) => (o.last_order_date || o.last_paid_date ? monthYear(o.last_order_date || o.last_paid_date) : null);
/* Same as last time; with no recorded package HSF suggests nothing and says so. */
export const suggestedPackage = (o) => (PKG[o.last_package] && o.last_package !== 'MIXED' ? o.last_package : null);

const pastOrders = (o) => Number(o.past_orders != null ? o.past_orders : (o.paid_orders || 0));
export function whyWords(o) {
  const n = pastOrders(o);
  return [
    /* OWNER 10/13: the past package is not shown; last season's package read wrong for customers. Month only. */
    'Last order: ' + (lastOrderMonth(o) || 'date not recorded'),
    o.seasons_bought > 1 ? 'Bought in ' + o.seasons_bought + ' seasons' : (n > 1 ? n + ' orders' : n === 1 ? 'One order so far' : 'No delivered order on record'),
    o.trigger_model === 'ANNIVERSARY'
      ? 'Timing: due 14 days before ' + (o.anniversary_date ? monthDay(o.anniversary_date) : 'the date') + ', when they ordered last season'
      : o.trigger_model === 'ELAPSED' ? 'Timing: ' + o.days_since_last + ' days since their last delivery'
        : 'Timing: a past customer, any time this season'
  ];
}

/* Why this customer may be asked, in words the owner can check against his own memory: the proof,
   the timing, and that every rule is clear. "Paid" only when money actually arrived. */
export function reasonWords(o) {
  const kinds = Array.isArray(o.evidence_kinds) ? o.evidence_kinds : [o.evidence];
  const appPaid = kinds.includes('APP_PAID'), linked = kinds.includes('HISTORY_LINKED');
  const proof = appPaid && linked ? 'in the app, and last season\'s order form and paid ledger agree'
    : linked ? 'order form and your paid ledger agree (you confirmed the match)' : 'in the app';
  const lead = o.last_paid_date
    ? 'Paid for firewood in ' + monthYear(o.last_paid_date) + ', ' + proof + '. '
    : 'Ordered from HSF' + (lastOrderMonth(o) ? ' in ' + lastOrderMonth(o) : '') + ' (' +
      (kinds.includes('HISTORY_LINKED') ? 'an order form you matched to your ledger' : kinds.includes('HISTORY_ORDER')
        ? 'last season\'s order history' : kinds.includes('HISTORY_FORM') ? 'an order form' : 'in the app') +
      '; no payment on record). ';
  const timing = o.trigger_model === 'ANNIVERSARY'
    ? 'Last season they ordered around ' + (o.anniversary_date ? monthDay(o.anniversary_date) : 'this time') +
      '; due from 14 days before that' + (o.anniversary_date ? ' (' + monthDay(addDays(o.anniversary_date, -POLICY.anniversary_lead_days)) + ')' : '') +
      ', and they have not ordered again this season.'
    : o.trigger_model === 'ELAPSED' ? o.days_since_last + ' days since their last delivery.'
      : 'A past customer: asked once this season, best prospects first.';
  /* OWNER 10/13: no package words here (last season's package read wrong); 'firewood' only. */
  return lead + timing + ' Clear to ask: nothing owed, no open order or ' +
    'service issue, no stop request, not texted today, not asked this season.';
}

/* THE REORDER GREETING USES THE ONE NAME RULE (customer-name.mjs, owner rule 2026-10-06).
   The app's own customer record: its name and recorded title. A linked identity (migration 0083):
   the SURNAME the owner confirmed, and no surname at all when the importer flagged surname_missing.
   The title is the customer's LATEST RECORDED one (owner 2026-10-16): the endpoint sets `title` from
   title-carryover.mjs (same phone, same first name, any of their orders or their confirmed identity). With none
   recorded, the canonical greeting decides as for every other draft. */
/* The importer stores surnames lower-cased (a match key). The spelling a customer reads comes from
   their own name when it carries that surname; a surname typed in one case is title-cased. */
const oneCase = (w) => (w === w.toLowerCase() || w === w.toUpperCase()
  ? w.toLowerCase().replace(/(^|[\s\-'\u2019])([a-z])/g, (m, p, c) => p + c.toUpperCase()) : w);
export function salutationFor(o) {
  const parts = customerNameParts(o && o.customer_name, { title: o && o.title });
  if (o && o.name_from === 'IDENTITY') {
    if (Number(o.surname_missing || 0) || !o.surname) parts.last_name = null;
    else if (!parts.last_name || parts.last_name.toLowerCase() !== String(o.surname).trim().toLowerCase()) {
      parts.last_name = oneCase(String(o.surname).trim());
    }
  } else if (o && !parts.last_name && o.surname) {
    parts.last_name = oneCase(String(o.surname).trim());
  }
  return greetingFromParts(parts);
}

/* THE REORDER OPENER: "Hi " + the canonical greeting (owner 2026-10-06), the same opener as every
   other owner-generated draft: "Hi Mr. Smith", "Hi Nancy". Nothing usable is CUSTOMER NAME REQUIRED
   (null, no draft). */
export function reorderGreeting(o) {
  const sal = salutationFor(o);
  if (!sal.ok || !sal.salutation) return null;
  return { greeting: 'Hi ' + sal.salutation, who: sal.salutation };
}

/* EVERY REORDER TEXT ENDS WITH THE WEBSITE, ON ITS OWN LAST LINE (owner 2026-10-08), so a past
   customer can order there. Exact domain, no em dash. THE LINK IS ALONE ON THAT LINE (reorder-easy-1, owner
   2026-10-31: "when we're sending the link to the customer, it's always at the bottom... separate text for them to
   click on, not a link in the middle"): the words that point at it end the paragraph above, a blank line apart. */
export const REORDER_WEBSITE = 'highschoolfirewood.com';
export const REORDER_WEBSITE_LEAD = 'You can order anytime on our website:';
export const REORDER_WEBSITE_LINE = REORDER_WEBSITE;
const withWebsite = (body) => withoutEmDash(body + ' ' + REORDER_WEBSITE_LEAD) + '\n\n' + REORDER_WEBSITE_LINE;

/* The words, rendered when read (the sender is whoever is signed in). Never guesses a name, and
   never says "your last delivery" to a contact HSF has no delivery on record for. */
export function draftFor(o, actor) {
  const g = reorderGreeting(o);
  if (!g) return { ok: false, blocker: NAME_REQUIRED, words: LAST_NAME_NEEDED_WORDS };
  const delivered = o.trigger_model === 'ELAPSED' || !!o.last_delivered_date ||
    (o.last_delivered_date === undefined && !!o.last_paid_date);
  /* ELAPSED is a recent delivery burned through (reorder-season-1): "It has been a little while" is not true of a
     customer HSF delivered to this season, so the words name the month when it is known. */
  const fromDate = o.season_delivered_date || o.last_delivered_date || null;
  const month = fromDate ? new Date(t(fromDate)).toLocaleDateString('en-US', { month: 'long', timeZone: 'UTC' }) : null;
  /* An order this season that was canceled (reorder-easy-1): never "a little while", never "around this time before". */
  const middle = o.canceled_this_season
    ? 'I saw your firewood order with us this season didn\'t go through. If you\'d still like a delivery, we\'d be glad to get you on the schedule.'
    : o.trigger_model === 'ELAPSED'
    ? 'Hope the wood ' + (month ? 'from ' + month : 'we brought you') + ' has kept you warm. Running low? We\'d be glad to bring more whenever you\'re ready.'
    : o.trigger_model === 'ANNIVERSARY'
    ? 'You ordered firewood from us around this time before, so I wanted to check whether you need another delivery this season.'
    : delivered
      ? 'It has been a little while since your last delivery, so I wanted to check whether you need more firewood this season.'
      : 'It has been a little while since you ordered from us, so I wanted to check whether you need firewood this season.';
  return { ok: true, text: withWebsite(g.greeting + ', ' + senderPhrase(actor) + ' ' + middle) };
}

/* The one follow-up. Same greeting and sender rule, no discount, no pressure. */
export function followUpDraftFor(o, actor) {
  const g = reorderGreeting(o);
  if (!g) return { ok: false, blocker: NAME_REQUIRED, words: LAST_NAME_NEEDED_WORDS };
  return { ok: true, text: withWebsite(g.greeting + ', ' + senderPhrase(actor) +
    ' Just following up on my earlier text in case you would like another firewood delivery this season. No problem at all if not.') };
}

/* THE ONE FRIENDLY REMINDER (owner change 9, 2026-10-16), the third and last text of a season. The
   owner's words: "Hey, friendly reminder: firewood season, we usually run out. Wanted to follow up
   with you." Same greeting and sender rule as every reorder text, no discount, no offer. */
export function reminderDraftFor(o, actor) {
  const g = reorderGreeting(o);
  if (!g) return { ok: false, blocker: NAME_REQUIRED, words: LAST_NAME_NEEDED_WORDS };
  return { ok: true, text: withWebsite(g.greeting + ', ' + senderPhrase(actor) +
    ' Just a friendly reminder that it is firewood season and we usually run out, so I wanted to follow up with you.') };
}

/* THE N-TH WEEKLY FOLLOW-UP'S WORDS: the follow-up first, the friendly reminder after that (owner words both). */
export function weeklyDraftFor(o, actor, n = 1) {
  return Number(n) > 1 ? reminderDraftFor(o, actor) : followUpDraftFor(o, actor);
}

/* WHAT MAY BE DRAFTED NEXT for one opportunity: the initial ask, the one follow-up, the one
   reminder, or nothing. Pure. `o` carries the row plus follow_up_at and reminder_at (from their
   communication_events rows) and current_reason (today's suppression for the phone, if any). The
   count is the rule: after three messages in a season nothing is ever drafted again. */
export function nextMessage(o, today, policy = POLICY) {
  if (!o.sent_at) {
    return o.state === 'ELIGIBLE' || o.state === 'APPROVED' ? { kind: 'INITIAL' } : { kind: null, why: o.state };
  }
  if (o.state !== 'SENT_MANUALLY') return { kind: null, why: o.state };
  if (o.response) return { kind: null, why: 'REPLIED' };
  if (o.converted_order_id) return { kind: null, why: 'ORDERED' };
  if (o.current_reason && o.current_reason !== 'ASKED_THIS_SEASON') return { kind: null, why: o.current_reason };
  const sentOn = businessDate(Date.parse(o.sent_at));
  if (seasonOf(sentOn) !== seasonOf(today)) return { kind: null, why: 'SEASON_OVER' };
  /* EVERY WEEK UNTIL THEY ANSWER (owner 2026-10-31): seven days after the last reorder text of any kind, at the next good
     time. NOT NOW on a follow-up moves it to the next good time after that day, never sooner than the seven days. */
  const lastIso = [o.last_text_at, o.reminder_at, o.follow_up_at, o.sent_at].filter(Boolean).sort().pop();
  const last = businessDate(Date.parse(lastIso));
  const due = addDays(last, policy.follow_up_every_days);
  const nn = /^NOT_NOW:(\d{4}-\d{2}-\d{2})$/.exec(String(o.blocker || ''));
  const from = nn && addDays(nn[1], 1) > due ? addDays(nn[1], 1) : due;
  const slot = bestSlot(from);
  if (seasonOf(slot.date) !== seasonOf(sentOn)) return { kind: null, why: 'SEASON_OVER' };
  const number = Number(o.follow_ups_sent || 0) + 1;
  if (today < slot.date) return { kind: null, why: 'NOT_YET', opens_on: slot.date, best: slot, number, due_on: due };
  return { kind: 'FOLLOW_UP', opens_on: slot.date, closes_on: null, best: slot, number, due_on: due };
}

/* Rows a person has not acted on yet. HOLD is an ELIGIBLE row the owner parked (blocker). */
const LIVE = new Set(['ELIGIBLE', 'APPROVED']);
const PERMANENT = new Set(['OPTED_OUT', 'WRONG_NUMBER', 'NO_CONTACT']);
const REFRESH = ['days_since_last', 'anchor_order_id', 'trigger_model', 'eligible_on', 'window_closes_on', 'anniversary_date',
  'elapsed_due_date', 'last_paid_date', 'last_amount_cents', 'seasons_bought', 'paid_orders'];

/* Bring the table in line with today's judgement. Idempotent; never touches a row a person acted
   on (SENT_MANUALLY, SKIPPED) except to attribute a conversion. An APPROVED row that is no longer
   askable (they ordered, opted out, owe money) is suppressed like an ELIGIBLE one; if it becomes
   askable again it comes back ELIGIBLE and needs approving again. Returns the judgement. */
export async function derive(db, today) {
  const season = seasonOf(today);
  const rows = await gather(db, season);
  const judged = judge(rows, today);
  const { results: existing = [] } = await db.prepare(
    `SELECT * FROM reorder_opportunities WHERE season = ? AND data_mode = 'PRODUCTION'`).bind(season).all();
  const have = new Map(existing.map((r) => [r.phone_key, r]));
  const ts = nowIso();
  const stmts = [];
  for (const j of judged) {
    const cur = have.get(j.phone_key);
    if (!cur) {
      if (j.state !== 'ELIGIBLE') continue;
      stmts.push(db.prepare(
        `INSERT INTO reorder_opportunities
           (id, phone_key, season, anchor_order_id, evidence, evidence_ref, state, trigger_model,
            eligible_on, window_closes_on, anniversary_date, elapsed_due_date, last_paid_date, last_package,
            last_amount_cents, seasons_bought, paid_orders, days_since_last, policy_json, data_mode, created_at, updated_at)
         VALUES (?,?,?,?,?,?,'ELIGIBLE',?,?,?,?,?,?,?,?,?,?,?,?, 'PRODUCTION', ?, ?)
         ON CONFLICT (phone_key, season, data_mode) DO NOTHING`
      ).bind(newId('rro'), j.phone_key, season, j.anchor_order_id, j.evidence, j.evidence_ref, j.trigger_model,
        j.eligible_on, j.window_closes_on, j.anniversary_date, j.elapsed_due_date, j.last_paid_date, j.last_package,
        j.last_amount_cents, j.seasons_bought, j.paid_orders, j.days_since_last, JSON.stringify(POLICY), ts, ts));
    } else if (LIVE.has(cur.state) && !cur.sent_at) {
      if (j.state === 'SUPPRESSED') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'SUPPRESSED', suppress_reason = ?, updated_at = ? WHERE id = ?`)
          .bind(j.suppress_reason, ts, cur.id));
      } else if (cur.window_closes_on && today > cur.window_closes_on && j.state !== 'ELIGIBLE') {
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'EXPIRED', updated_at = ? WHERE id = ?`).bind(ts, cur.id));
      } else if (j.state === 'ELIGIBLE' && REFRESH.some((c) => (cur[c] ?? null) !== (j[c] ?? null))) {
        /* Today's facts and timing (an anniversary window that closed leaves a PAST_CUSTOMER row,
           still askable all season, owner change 9). Written only when something moved: every contact
           has a row now, and a read must not rewrite hundreds of unchanged rows. */
        stmts.push(db.prepare(`UPDATE reorder_opportunities SET days_since_last = ?, anchor_order_id = ?, trigger_model = ?,
                                 eligible_on = ?, window_closes_on = ?, anniversary_date = ?, elapsed_due_date = ?,
                                 last_paid_date = ?, last_amount_cents = ?, seasons_bought = ?, paid_orders = ?, updated_at = ? WHERE id = ?`)
          .bind(j.days_since_last, j.anchor_order_id, j.trigger_model, j.eligible_on, j.window_closes_on, j.anniversary_date,
            j.elapsed_due_date, j.last_paid_date, j.last_amount_cents, j.seasons_bought, j.paid_orders, ts, cur.id));
      }
    } else if (!cur.sent_at && j.state === 'ELIGIBLE' && (cur.state === 'EXPIRED' ||
               (cur.state === 'SUPPRESSED' && !PERMANENT.has(cur.suppress_reason)))) {
      /* Askable again: a suppression that cleared, or an old-timing EXPIRED row that was never asked
         (owner change 9: eligibility is no longer a window). */
      stmts.push(db.prepare(`UPDATE reorder_opportunities SET state = 'ELIGIBLE', suppress_reason = NULL, trigger_model = ?,
                               eligible_on = ?, window_closes_on = ?, updated_at = ? WHERE id = ?`)
        .bind(j.trigger_model, j.eligible_on, j.window_closes_on, ts, cur.id));
    }
  }
  if (stmts.length) await db.batch(stmts);
  await attribute(db, today);
  return judged;
}

/* A new order from a phone HSF asked, within 45 days of the ask, is that ask's reorder. Revenue is
   what actually arrived for it (never a tip, never an unclassified excess), so it stays 0 until the
   order is paid and is filled in on the next read after it is. */
export async function attribute(db, today) {
  const { results: sent = [] } = await db.prepare(
    `SELECT id, phone_key, sent_at, converted_order_id FROM reorder_opportunities
      WHERE data_mode = 'PRODUCTION' AND sent_at IS NOT NULL
        AND (converted_order_id IS NULL OR COALESCE(converted_revenue_cents, 0) = 0)`).all();
  if (!sent.length) return;
  const { results: orders = [] } = await db.prepare(
    `SELECT o.id, o.phone, o.package, o.created_at,
            (SELECT COALESCE(SUM(CASE WHEN e.received_cents > e.amount_cents THEN e.amount_cents ELSE e.received_cents END), 0)
               FROM revenue_entries e WHERE e.order_id = o.id AND e.status != 'VOID' AND e.data_mode = 'PRODUCTION'
                 AND COALESCE(e.charge_kind, 'CHARGED') != 'COMPLIMENTARY') AS revenue
       FROM orders o
      WHERE o.order_status NOT IN ('CANCELED','VOID') AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND o.practice_session_id IS NULL AND o.created_at >= ?`
  ).bind(sent.map((s) => s.sent_at).sort()[0]).all();
  const ts = nowIso();
  const stmts = [];
  for (const s of sent) {
    const match = orders.filter((o) => key(o.phone) === s.phone_key && o.created_at >= s.sent_at &&
      daysBetween(s.sent_at, o.created_at) <= POLICY.attribution_days)
      .sort((a, b) => (a.created_at < b.created_at ? -1 : 1))[0];
    if (!match) continue;
    stmts.push(db.prepare(
      `UPDATE reorder_opportunities SET converted_order_id = ?, converted_at = ?, days_to_order = ?,
              converted_package = ?, converted_revenue_cents = ?, updated_at = ? WHERE id = ?`
    ).bind(match.id, match.created_at, daysBetween(s.sent_at, match.created_at), match.package,
      Number(match.revenue || 0), ts, s.id));
  }
  if (stmts.length) await db.batch(stmts);
}

/* MEASUREMENT, per opportunity: eligible -> approved -> sent (and followed up) -> replied ->
   ordered -> delivered -> paid -> reorder revenue. Everything is read from what is stored: the
   opportunity row, its follow-up message, and the converted order's own delivery and money
   records (the order is the authority; nothing is copied that could drift). No name, no phone.
   REMINDED (reorder-weekly-1): the 10/16 reminder key, or a weekly follow-up after the first ('repeat:<id>:follow-up:<n>',
   sent with the friendly-reminder words since 10/31). Reading only ':reminder' left the funnel at reminded 0 for good. */
export async function measurement(db, season) {
  const { results = [] } = await db.prepare(
    `SELECT r.id, r.state, r.evidence, r.trigger_model, r.suppress_reason, r.blocker, r.created_at AS eligible_at,
            r.approved_at, r.sent_at, f.occurred_at AS follow_up_at, r.response, r.response_at,
            (SELECT MIN(c.occurred_at) FROM communication_events c
              WHERE c.idempotency_key = 'repeat:' || r.id || ':reminder'
                 OR c.idempotency_key LIKE 'repeat:' || r.id || ':follow-up:%') AS reminder_at,
            (SELECT COUNT(*) FROM communication_events c WHERE c.idempotency_key LIKE 'repeat:' || r.id || ':%') AS touches_n,
            r.converted_order_id, r.converted_at, r.converted_package, r.converted_revenue_cents,
            o.order_status AS converted_status,
            (SELECT MAX(rr.route_date) FROM route_stops s JOIN routes rr ON rr.id = s.route_id
              WHERE s.order_id = o.id AND s.status = 'COMPLETE') AS stop_date,
            (SELECT MAX(p.delivered_on) FROM past_deliveries p WHERE p.order_id = o.id) AS pd_date,
            (SELECT COALESCE(SUM(CASE WHEN e.received_cents > e.amount_cents THEN e.amount_cents ELSE e.received_cents END), 0)
               FROM revenue_entries e WHERE e.order_id = o.id AND e.status != 'VOID' AND e.data_mode = 'PRODUCTION'
                 AND COALESCE(e.charge_kind, 'CHARGED') != 'COMPLIMENTARY') AS paid_cents
       FROM reorder_opportunities r
       LEFT JOIN communication_events f ON f.idempotency_key = 'repeat:' || r.id || ':follow-up'
       LEFT JOIN orders o ON o.id = r.converted_order_id
      WHERE r.season = ? AND r.data_mode = 'PRODUCTION'
      ORDER BY r.created_at, r.id`).bind(season).all();
  return results.map((r) => {
    const paid = Number(r.paid_cents || 0) > 0;
    const deliveredOn = r.stop_date || r.pd_date || null;
    return {
      id: r.id, state: r.state, evidence: r.evidence, trigger_model: r.trigger_model,
      on_hold: r.blocker === HOLD, suppress_reason: r.suppress_reason,
      eligible_at: r.eligible_at, approved_at: r.approved_at, sent_at: r.sent_at, follow_up_at: r.follow_up_at,
      reminder_at: r.reminder_at,
      messages_sent: (r.sent_at ? 1 : 0) + Number(r.touches_n || 0),
      replied: !!(r.response && r.response !== 'NO_REPLY'), response: r.response, response_at: r.response_at,
      ordered: !!r.converted_order_id, converted_order_id: r.converted_order_id, ordered_at: r.converted_at,
      delivered: !!r.converted_order_id && (r.converted_status === 'COMPLETED' || !!deliveredOn), delivered_on: deliveredOn,
      paid: !!r.converted_order_id && paid,
      reorder_revenue_cents: r.converted_order_id && paid ? Number(r.converted_revenue_cents || 0) : 0
    };
  });
}

/* The season in one read: how many were eligible, approved, sent, followed up, replied, ordered,
   delivered and paid, and the reorder revenue that actually arrived. */
export function funnelOf(rows) {
  const n = (f) => rows.filter(f).length;
  const revenue = rows.reduce((a, r) => a + r.reorder_revenue_cents, 0);
  return {
    eligible: rows.length, approved: n((r) => !!r.approved_at), sent: n((r) => !!r.sent_at),
    followed_up: n((r) => !!r.follow_up_at), reminded: n((r) => !!r.reminder_at), replied: n((r) => r.replied), ordered: n((r) => r.ordered),
    delivered: n((r) => r.delivered), paid: n((r) => r.paid), skipped: n((r) => r.state === 'SKIPPED'),
    on_hold: n((r) => r.on_hold && LIVE.has(r.state)), suppressed: n((r) => r.state === 'SUPPRESSED'),
    expired: n((r) => r.state === 'EXPIRED'),
    reorder_revenue_cents: revenue, reorder_revenue_display: dollarStringFromCents(revenue)
  };
}

export async function metrics(db, season) {
  const rows = await measurement(db, season);
  const f = funnelOf(rows);
  const sent = f.sent, reorders = f.ordered, revenue = f.reorder_revenue_cents;
  return {
    season, opportunities: f.eligible, messages_sent: sent, follow_ups_sent: f.followed_up, reminders_sent: f.reminded, replies: f.replied,
    reorders, reorder_revenue_cents: revenue, reorder_revenue_display: dollarStringFromCents(revenue),
    conversion_rate: sent ? Math.round((reorders / sent) * 1000) / 10 : null,
    revenue_per_outreach_display: sent ? dollarStringFromCents(Math.round(revenue / sent)) : null,
    funnel: f
  };
}
