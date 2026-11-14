/* THE TEXT QUEUE COVERS MONEY (money-texts-1, owner 2026-10-25: "never forget who owes us").
 *
 * Until now the customer-message queue owed a customer three kinds of text (the confirmation, the day-before
 * text, the plan-changed update) and the day after. A delivery left UNPAID at the door, a customer who paid
 * $429 of $439, a payment that finally arrived, and a driver who said "they want the review link texted" were
 * all known to HSF and owed nobody a word. This file is those five texts, derived on read like the rest of the
 * queue (message-queue.mjs), recorded by the same I SENT IT (messages-due POST) into communication_events:
 *
 *   UNPAID_AFTER_DELIVERY   a delivery COMPLETEd with nothing paid (UNPAID at the door, or nobody home).
 *                           Due at once: "<Driver> stacked your Junior on the wood rack in your backyard today.
 *                           Sorry we missed you! Your total is $X ...".
 *   UNPAID_FOLLOW_UP        still owed: 2 days after the first money text was sent, then every 7 days.
 *                           Friendly, no pressure.
 *   BALANCE_DUE             received less than due ($429 of $439): names the delivery day and what is left.
 *   PAYMENT_THANKS          the owner confirmed a payment on a delivery HSF had to chase (unpaid or short at the
 *                           door, or a money text went out): "Got it, thank you Mr. Smith! You're all set."
 *   REVIEW_LINK             the driver recorded REVIEW_STATUS ASKED + NEEDS_LINK: the owner's one line with the
 *                           Google review link.
 *
 * STYLE (owner rules): a blank line between lines (texts paste clean), no em dashes, never "barn", the sender
 * is whoever is reading (senderPhrase: Lyle signs as Lyle, Bray as Bray), the greeting is customerSalutation
 * (Mr./Ms. + last name when obvious, else the first name; no draft when no usable name). Cash comes first
 * (cash-first-1, owner 2026-10-27: "we prefer cash"); Zelle is the fallback and is always highschool.firewood@gmail.com.
 *
 * STILL OWED (stillOwed below) is the owner's list: every completed delivery where what was received is less
 * than what was due (not paid, short, an amount nobody recorded), oldest first, with the amount, the days since
 * delivery, the last money text sent and the next one from the queue. A driver-reported payment that covers
 * the delivery is NOT owed by the customer: it is the verify pile (money-truth.mjs verifyBucket).
 *
 * HSF SENDS NOTHING. These are drafts; a person sends from their own phone and taps I SENT IT. */
import { businessToday, businessDate, businessDayRange, addDays, daysBetween, dayOfWeek } from './business-date.mjs';
import { customerSalutation, withoutEmDash, NAME_REQUIRED_WORDS } from './customer-name.mjs';
import { senderPhrase, senderIsAPerson } from './sender-identity.mjs';
import { prefetchItems, PACKAGE_NAMES } from './ack-context.mjs';
/* The one Zelle ID (pay-wood-1's zelle.mjs): the email, never the phone. */
import { ZELLE_EMAIL, ZELLE_FALLBACK } from './zelle.mjs';
export { ZELLE_EMAIL };
/* The owner's Google review link: the one canonical constant (review-request.mjs). */
import { REVIEW_LINK } from './review-request.mjs';
/* pay-later-1: what the driver's phone said about a customer paying later (the pay link, the ask). */
import { payLaterFacts, awaitingWords, FOLLOW_UP_HOURS, zelleFirstLine } from './pay-later.mjs';
/* today-truth-1: a review nobody linked yet still means the link is not texted (review-match.mjs likelyReviewFor). */
import { likelyReviewFor, reviewsSince } from './review-match.mjs';
import { priorReviewsFor, HIGH as PRIOR_HIGH } from './prior-review.mjs';
export { payLaterFacts };
export const REVIEW_LINK_URL = REVIEW_LINK;

export const KINDS = Object.freeze({
  UNPAID_AFTER_DELIVERY: 'UNPAID_AFTER_DELIVERY', UNPAID_FOLLOW_UP: 'UNPAID_FOLLOW_UP',
  BALANCE_DUE: 'BALANCE_DUE', PAYMENT_THANKS: 'PAYMENT_THANKS', REVIEW_LINK: 'REVIEW_LINK'
});
/* What I SENT IT records (communication_events.type), one per kind. */
export const SENT_TYPES = Object.freeze({
  UNPAID_AFTER_DELIVERY: 'UNPAID_AFTER_DELIVERY_SENT', UNPAID_FOLLOW_UP: 'UNPAID_FOLLOW_UP_SENT',
  BALANCE_DUE: 'BALANCE_DUE_SENT', PAYMENT_THANKS: 'PAYMENT_THANKS_SENT', REVIEW_LINK: 'REVIEW_LINK_TEXT_SENT'
});
export const MONEY_SENT_TYPES = Object.freeze(Object.values(SENT_TYPES));
/* The texts that chase money: the cadence counts from the last of these. */
const CHASE_SENT = [SENT_TYPES.UNPAID_AFTER_DELIVERY, SENT_TYPES.BALANCE_DUE, SENT_TYPES.UNPAID_FOLLOW_UP];
export const KIND_WORDS = Object.freeze({
  UNPAID_AFTER_DELIVERY: 'Payment text', UNPAID_FOLLOW_UP: 'Payment reminder', BALANCE_DUE: 'Balance due',
  PAYMENT_THANKS: 'Payment thanks', REVIEW_LINK: 'Review link'
});
/* A reminder may go once a business day; every other money text once per delivery. */
export const isDailyKind = (kind) => kind === KINDS.UNPAID_FOLLOW_UP;
export const kindOfSentType = (t) => Object.keys(SENT_TYPES).find((k) => SENT_TYPES[k] === String(t || '').toUpperCase()) || null;

/* The cadence (owner 2026-10-25): the first reminder 2 days after the first money text, then weekly. */
export const FIRST_FOLLOW_UP_DAYS = 2;
export const LATER_FOLLOW_UP_DAYS = 7;
/* A delivery older than this with no money text yet gets the reminder wording, not "today, sorry we missed you". */
const FIRST_TEXT_FRESH_DAYS = 7;
/* A payment confirmed within this many days still owes its thank-you; older settlements are history. */
const THANKS_WINDOW_DAYS = 10;
/* A NEEDS_LINK answer from this many days back still owes the link. */
const REVIEW_LINK_WINDOW_DAYS = 14;

/* ---------------------------------------------------------------------------
   WORDS (pure)
   --------------------------------------------------------------------------- */

/* "$295", "$295.50", "$1,180". Integer cents in, a customer's dollars out. */
export function dollars(cents) {
  const c = Math.max(0, Math.round(Number(cents) || 0));
  const whole = Math.floor(c / 100), rest = c % 100;
  const w = String(whole).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return '$' + w + (rest ? '.' + String(rest).padStart(2, '0') : '');
}

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];
/* "Saturday, October 24" */
export function longDay(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return null;
  return WEEKDAY[dayOfWeek(date)] + ', ' + MONTH[Number(m[2]) - 1] + ' ' + Number(m[3]);
}
/* When the delivery was, said from the day the text is read: "today", "yesterday", "on Saturday" (this week),
   "on Saturday, October 3" (older). */
export function whenWords(deliveryDate, today) {
  const n = daysBetween(deliveryDate, today);
  if (n === null) return '';
  if (n <= 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 7) return 'on ' + WEEKDAY[dayOfWeek(deliveryDate)];
  return 'on ' + longDay(deliveryDate);
}

/* What they got, in a customer's words, after "your": "Junior", "2 Juniors", "Junior and Sophomore". A custom
   amount or an unknown package is "firewood". */
export function packageWords(lines, fallbackPackage = null) {
  const list = (lines && lines.length) ? lines : (fallbackPackage ? [{ package: fallbackPackage, quantity: 1 }] : []);
  const parts = [];
  for (const l of list) {
    const names = PACKAGE_NAMES[String((l && l.package) || '').toUpperCase()];
    const q = Math.round(Number(l && l.quantity) || 1);
    if (!names || q < 1) return 'firewood';
    parts.push(q === 1 ? names[0] : q + ' ' + names[1]);
  }
  if (!parts.length) return 'firewood';
  return parts.length === 1 ? parts[0] : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1];
}

/* WHERE IT WAS PUT, from the order's placement notes, as the end of "stacked your Junior ___ today". Only the
   first clause, and only when it reads as a place: "Backyard, along the fence. Gate code 1234" is "in your
   backyard"; "On the wood rack in the backyard" is "on the wood rack in your backyard". Anything that does not
   read as a place (a gate code, a phone number, a long instruction) says nothing rather than something odd. */
const PREPOSITIONS = /^(on|in|by|along|beside|next to|under|behind|at|near|against|inside|outside|to the (left|right) of|left of|right of|between|around|beneath|up against)\b/i;
const PLACES = [
  [/^back\s*yard$/i, 'in your backyard'], [/^front\s*yard$/i, 'in your front yard'], [/^side\s*yard$/i, 'in your side yard'],
  [/^back\s*patio$/i, 'on your back patio'], [/^patio$/i, 'on your patio'], [/^back\s*porch$/i, 'on your back porch'],
  [/^front\s*porch$/i, 'on your front porch'], [/^porch$/i, 'on your porch'], [/^deck$/i, 'on your deck'],
  [/^garage$/i, 'by your garage'], [/^carport$/i, 'under your carport'], [/^driveway$/i, 'in your driveway'],
  [/^(wood|firewood)\s*rack$/i, 'on your wood rack'], [/^wood\s*shed$/i, 'in your wood shed']
];
export function placementPhrase(notes) {
  const all = String(notes || '').replace(/\s+/g, ' ').trim();
  if (!all) return null;
  const sentence = all.split(/[.;!?\n]/)[0].trim().replace(/[\s,]+$/, '');
  const head = sentence.split(',')[0].trim();
  for (const [re, words] of PLACES) if (re.test(head)) return words;
  /* Never "barn" in a customer text (owner 2026-10-18), and never a code or a number. */
  if (!sentence || /\d{3,}/.test(sentence) || /\b(code|call|text|phone|barn)\b/i.test(sentence)) return null;
  const yourify = (t) => t.replace(/\bthe\b/gi, 'your').replace(/\bmy\b/gi, 'your');
  const lowerFirst = (t) => t.charAt(0).toLowerCase() + t.slice(1);
  let out = null;
  if (/^(left|right) side of\b/i.test(sentence)) out = 'on the ' + yourify(lowerFirst(sentence));
  else if (PREPOSITIONS.test(sentence)) out = yourify(lowerFirst(sentence));
  return out && out.length <= 90 ? out : null;
}

const firstWord = (n) => {
  const w = String(n || '').replace(/^ZZ\s+/i, '').trim().split(/\s+/)[0] || '';
  return w ? w.charAt(0).toUpperCase() + w.slice(1).toLowerCase() : null;
};
const hi = (greeting, actor) => 'Hi ' + greeting + ', ' + senderPhrase(actor);
/* Cash first, then the one Zelle ID (cash-first-1): these texts go where cash at the door did not happen. */
const payLine = () => ZELLE_FALLBACK;
const tidy = (t) => withoutEmDash(String(t).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim());

/* a. "Hi Mr. Smith, this is <sender> with High School Firewood. Warrick stacked your Junior on the wood rack in your
   backyard today. Sorry we missed you!\n\nYour total is $295. We prefer cash. If cash won't work, you can Zelle
   highschool.firewood@gmail.com.\n\nThank you!" */
export function unpaidAfterDeliveryText({ greeting, actor = null, driverFirst = null, verb = 'stacked',
                                          packageText = 'firewood', where = null, when = 'today', missed = true,
                                          owedCents, zelleFirst = false }) {
  const who = driverFirst || 'Our driver';
  return tidy(hi(greeting, actor) + ' ' + who + ' ' + verb + ' your ' + packageText + (where ? ' ' + where : '') +
    (when ? ' ' + when : '') + '.' + (missed ? ' Sorry we missed you!' : '') + '\n\n' +
    'Your total is ' + dollars(owedCents) + '. ' + (zelleFirst ? zelleFirstLine(ZELLE_EMAIL) : payLine()) + '\n\n' +
    'Thank you!');
}

/* b. The friendly reminder: no pressure, and a way to say it already went. */
/* `zelleFirst` (pay-later-1, owner 2026-11-07): a customer who was not home / is paying later hears Zelle first, not cash. */
export function unpaidFollowUpText({ greeting, actor = null, owedCents, deliveryDate, today = null, packageText = null, zelleFirst = false }) {
  const day = longDay(deliveryDate);
  const me = senderIsAPerson(actor) ? 'me' : 'us';
  return tidy(hi(greeting, actor) + ' Just a friendly reminder that ' + dollars(owedCents) +
    ' is still open from your firewood delivery' + (day ? ' on ' + day : '') + '.\n\n' +
    (zelleFirst ? zelleFirstLine(ZELLE_EMAIL) : payLine()) + '\n\n' +
    'If you already sent it, thank you! Just let ' + me + ' know so ' + (me === 'me' ? 'I' : 'we') + ' can check.');
}

/* c. Short at the door: what arrived, what is left, the day. */
export function balanceDueText({ greeting, actor = null, receivedCents, dueCents, deliveryDate }) {
  const day = longDay(deliveryDate);
  const left = Math.max(0, Number(dueCents) - Number(receivedCents));
  return tidy(hi(greeting, actor) + ' Thank you for your payment for your delivery' + (day ? ' on ' + day : '') + '! ' +
    'We received ' + dollars(receivedCents) + ' of the ' + dollars(dueCents) + ' total, so ' + dollars(left) +
    ' is still open.\n\n' +
    payLine() + '\n\n' +
    'Thank you!');
}

/* d. One line (owner wording). */
export function paymentThanksText({ greeting }) {
  return 'Got it, thank you ' + greeting + '! You' + "'" + 're all set.';
}

/* e. One line (owner wording). */
export function reviewLinkText() {
  /* links-last-1 (owner 2026-10-31): the link alone on the last line. */
  return 'Here\'s our Google review link, if that helps:\n\n' + REVIEW_LINK_URL;
}

/* ---------------------------------------------------------------------------
   WHERE A DELIVERY'S MONEY STANDS (pure)
   --------------------------------------------------------------------------- */

/* One revenue entry, read: what is owed and why. `reported` is what the driver said arrived (payment_status). */
export function owedState(e) {
  const due = Math.max(0, Number(e.amount_cents) || 0);
  const received = Math.max(0, Number(e.received_cents) || 0);
  const status = String(e.status || '').toUpperCase();
  const door = String(e.door_method || e.payment_method || '').toUpperCase();
  const reported = e.door_cents === null || e.door_cents === undefined ? null : Math.max(0, Number(e.door_cents) || 0);
  if (due <= 0) return { owed: false };
  if (status === 'RECEIVED') return { owed: false, settled: true, due, received };
  /* A line booked AWAITING_CONFIRMATION for a driver's UNPAID with nothing reported (before pay-later-1 fixed
     revenue.mjs statusFor) is the same debt: not paid. */
  if (status === 'UNPAID' || status === 'PAYMENT_UNKNOWN' ||
      (status === 'AWAITING_CONFIRMATION' && door === 'UNPAID' && reported === null && received <= 0)) {
    /* NOT PAID IS SOMETHING SOMEBODY SAID: the driver's UNPAID at the door, or a person's. A delivery whose ledger line
       reads UNPAID only because no payment was ever recorded is "nobody said" (no money text: a customer who paid is
       never told they owe). */
    if (door === 'UNPAID') return { owed: true, state: 'UNPAID', words: 'not paid', due, received, owed_cents: due - received };
    if (!door) return { owed: true, state: 'UNKNOWN', words: 'nobody said if they paid', due, received, owed_cents: due - received };
  }
  if (status === 'PARTIAL') {
    return { owed: true, state: 'SHORT', words: 'paid ' + dollars(received) + ' of ' + dollars(due), due, received,
      owed_cents: due - received };
  }
  if (status === 'AWAITING_CONFIRMATION' || status === 'PAYMENT_UNKNOWN' || status === 'UNPAID') {
    /* A payment the driver reported. In full: the verify pile, not the customer's debt. No amount: unknown. */
    if (reported === null) {
      return { owed: true, state: 'AMOUNT_UNKNOWN', words: (door ? door.charAt(0) + door.slice(1).toLowerCase() : 'Payment') +
        ' reported, amount unknown', due, received, owed_cents: due - received, reported: null, method: door || null };
    }
    if (reported < due) {
      return { owed: true, state: 'SHORT', words: 'paid ' + dollars(reported) + ' of ' + dollars(due) +
        (status === 'AWAITING_CONFIRMATION' ? ' (not checked yet)' : ''), due, received: reported,
        owed_cents: due - reported, reported, method: door || null };
    }
    return { owed: false, verify: true, due, received, reported, method: door || null };
  }
  return { owed: false };
}

/* THE NEXT MONEY TEXT for one owed delivery, from what has been sent (oldest first) and today. Null when none is
   possible (an unknown amount is looked at before anybody is asked for it). */
export function nextChase({ state, deliveryDate, sends = [], today }) {
  if (state !== 'UNPAID' && state !== 'SHORT') return null;
  const chase = sends.filter((s) => CHASE_SENT.includes(s.type));
  if (!chase.length) {
    const age = daysBetween(deliveryDate, today);
    if (state === 'SHORT') return { kind: KINDS.BALANCE_DUE, due_date: deliveryDate };
    return { kind: age !== null && age > FIRST_TEXT_FRESH_DAYS ? KINDS.UNPAID_FOLLOW_UP : KINDS.UNPAID_AFTER_DELIVERY,
      due_date: deliveryDate };
  }
  const last = chase[chase.length - 1];
  const lastDay = businessDate(Date.parse(last.occurred_at)) || String(last.occurred_at || '').slice(0, 10);
  const followUps = chase.filter((s) => s.type === SENT_TYPES.UNPAID_FOLLOW_UP).length;
  const due = addDays(lastDay, followUps ? LATER_FOLLOW_UP_DAYS : FIRST_FOLLOW_UP_DAYS);
  return { kind: KINDS.UNPAID_FOLLOW_UP, due_date: due, last_sent_day: lastDay };
}

/* ---------------------------------------------------------------------------
   THE READS
   --------------------------------------------------------------------------- */

const inList = (n) => new Array(n).fill('?').join(',');
const payloadOf = (raw) => { try { return JSON.parse(raw || '{}') || {}; } catch { return {}; } };
async function chunked(ids, fn, size = 60) {
  const out = [];
  for (let i = 0; i < ids.length; i += size) out.push(fn(ids.slice(i, i + size)));
  return (await Promise.all(out)).flat();
}

/* Every money fact the queue and Still owed need, in a few flat reads. */
async function readMoneyFacts(db, today) {
  const thanksFloor = addDays(today, -THANKS_WINDOW_DAYS) + 'T00:00:00.000Z';
  const { results: entries = [] } = await db.prepare(
    `SELECT re.id, re.order_id, re.route_stop_id, re.occurred_date, re.amount_cents, re.received_cents, re.status,
            re.payment_method, re.updated_at, re.created_at,
            p.method AS door_method, p.verified_amount_cents AS door_cents, p.verified_at, p.custody_state,
            o.customer_name, o.title, o.phone, o.package, o.placement_access, o.service, o.expected_home,
            COALESCE(d.display_name, d2.display_name) AS driver_name, r.route_date
       FROM revenue_entries re
       JOIN orders o ON o.id = re.order_id
       LEFT JOIN payment_status p ON p.route_stop_id = re.route_stop_id
       LEFT JOIN route_stops s ON s.id = re.route_stop_id
       LEFT JOIN routes r ON r.id = s.route_id
       LEFT JOIN drivers d ON d.id = re.driver_id
       LEFT JOIN drivers d2 ON d2.id = r.driver_id
      WHERE re.data_mode = 'PRODUCTION' AND re.route_stop_id IS NOT NULL
        AND COALESCE(re.amount_cents, 0) > 0 AND COALESCE(re.charge_kind, '') <> 'COMPLIMENTARY'
        AND r.practice_session_id IS NULL AND COALESCE(o.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND (re.status IN ('UNPAID', 'PARTIAL', 'PAYMENT_UNKNOWN', 'AWAITING_CONFIRMATION')
             OR (re.status = 'RECEIVED' AND re.updated_at >= ?))
      ORDER BY re.occurred_date ASC, re.created_at ASC`
  ).bind(thanksFloor).all().catch(() => ({ results: [] }));

  const orderIds = [...new Set(entries.map((e) => e.order_id).filter(Boolean))];
  const stopIds = [...new Set(entries.map((e) => e.route_stop_id).filter(Boolean))];
  const [comms, evs, items] = await Promise.all([
    chunked(orderIds, async (part) => (await db.prepare(
      `SELECT order_id, type, status, occurred_at, actor_id FROM communication_events
        WHERE order_id IN (${inList(part.length)}) AND status = 'SENT'
          AND type IN (${inList(MONEY_SENT_TYPES.length)})
        ORDER BY occurred_at ASC`).bind(...part, ...MONEY_SENT_TYPES).all().catch(() => ({ results: [] }))).results || []),
    /* pay-later-1: the PAYMENT (did the driver say "not home, will pay later") and his note that his thank-you asked how
       they would like to pay (NOTE PAY_ASK_SENT). */
    chunked(stopIds, async (part) => (await db.prepare(
      `SELECT route_stop_id, event_type, event_payload_json AS payload, server_received_at AS at FROM completion_events
        WHERE route_stop_id IN (${inList(part.length)})
          AND (event_type IN ('COMPLETE', 'REVIEW_STATUS', 'PAYMENT')
               OR (event_type = 'NOTE' AND (event_payload_json LIKE '%PAY_ASK_SENT%' OR event_payload_json LIKE '%PAY_LINK_SENT%')))
        ORDER BY server_received_at ASC`).bind(...part).all().catch(() => ({ results: [] }))).results || []),
    orderIds.length ? prefetchItems(db, orderIds) : Promise.resolve(new Map())
  ]);
  return { entries, comms, evs, items };
}

/* The deliveries whose driver recorded "they want the link texted", still owed the link. */
async function reviewLinkFacts(db, today) {
  const floor = addDays(today, -REVIEW_LINK_WINDOW_DAYS);
  const { results: rows = [] } = await db.prepare(
    `SELECT c.route_stop_id, c.event_payload_json AS payload, c.server_received_at AS at,
            s.order_id, r.route_date, o.customer_name, o.title, o.phone
       FROM completion_events c
       JOIN route_stops s ON s.id = c.route_stop_id
       JOIN routes r ON r.id = s.route_id
       JOIN orders o ON o.id = s.order_id
      WHERE c.event_type = 'REVIEW_STATUS' AND r.route_date >= ? AND r.route_date <= ?
        AND r.practice_session_id IS NULL AND COALESCE(r.data_mode, 'PRODUCTION') = 'PRODUCTION'
        AND UPPER(COALESCE(s.status, '')) = 'COMPLETE'
        AND s.order_id IN (SELECT s2.order_id FROM completion_events c2 JOIN route_stops s2 ON s2.id = c2.route_stop_id
                            WHERE c2.event_type = 'REVIEW_STATUS' AND c2.event_payload_json LIKE '%NEEDS_LINK%')
      ORDER BY c.server_received_at ASC`
  ).bind(floor, today).all().catch(() => ({ results: [] }));
  if (!rows.length) return [];
  const ids = [...new Set(rows.map((r) => r.order_id))];
  const [comms, matches, reviews] = await Promise.all([
    chunked(ids, async (part) => (await db.prepare(
      `SELECT order_id, type FROM communication_events
        WHERE order_id IN (${inList(part.length)}) AND status = 'SENT'
          AND type IN ('REVIEW_LINK_TEXT_SENT', 'REVIEW_REQUEST_SENT', 'REVIEW_ALREADY_REVIEWED', 'THANK_YOU_SENT')`)
      .bind(...part).all().catch(() => ({ results: [] }))).results || []),
    chunked(ids, async (part) => (await db.prepare(
      `SELECT order_id FROM review_matches WHERE order_id IN (${inList(part.length)}) AND status IN ('MATCHED', 'CONFIRMED')`)
      .bind(...part).all().catch(() => ({ results: [] }))).results || []),
    reviewsSince(db, floor).catch(() => [])
  ]);
  /* THE DRIVER ALREADY TEXTED THE LINK (coordinator 2026-10-25): his thank-you to a NEEDS_LINK customer carries the link,
     so any recorded sign of that text on the delivery means nothing is queued. What a phone records today: REVIEW_STATUS
     with link_sent / link_sent_at, and the thank-you's own note (NOTE via THANK_YOU, or a THANK_YOU_SENT / LINK_SENT note). */
  const stops = [...new Set(rows.map((r) => r.route_stop_id))];
  const driverSent = await chunked(stops, async (part) => (await db.prepare(
    `SELECT s.order_id, c.event_type, c.event_payload_json AS payload FROM completion_events c
       JOIN route_stops s ON s.id = c.route_stop_id
      WHERE c.route_stop_id IN (${inList(part.length)}) AND c.event_type IN ('NOTE', 'REVIEW_STATUS')`)
    .bind(...part).all().catch(() => ({ results: [] }))).results || []);
  const linkTexted = new Set();
  for (const ev of driverSent) {
    const p = payloadOf(ev.payload);
    const kind = String(p.kind || '').toUpperCase();
    if (p.link_sent === true || String(p.link_sent).toLowerCase() === 'true' || p.link_sent_at ||
        (ev.event_type === 'NOTE' && (String(p.via || '').toUpperCase() === 'THANK_YOU' || kind === 'THANK_YOU_SENT' || kind === 'LINK_SENT'))) {
      linkTexted.add(ev.order_id);
    }
  }
  const done = new Set([...comms.map((c) => c.order_id), ...matches.map((m) => m.order_id), ...linkTexted]);
  /* review-ref-1 (owner 11/14): a customer HSF is sure reviewed before is not texted the link (prior-review.mjs, HIGH). */
  const prior = await priorReviewsFor(db, [...new Map(rows.map((r) => [r.order_id, { id: r.order_id, customer_name: r.customer_name,
    phone: r.phone }])).values()], { asOf: today }).catch(() => new Map());
  for (const [oid, p] of prior) if (p && p.confidence === PRIOR_HIGH) done.add(oid);
  /* The NEWEST answer per delivery decides: a driver who changed NEEDS_LINK to SCANNED owes no link. */
  const latest = new Map();
  for (const r of rows) latest.set(r.order_id, r);
  const out = [];
  for (const r of latest.values()) {
    if (done.has(r.order_id)) continue;
    /* THEY ALREADY REVIEWED US (today-truth-1, owner 2026-11-10): a dated Google review under their name on or after
       the delivery, linked or not. Texting "here's our review link" to somebody who just left five stars is the
       mistake; the rule is likelyReviewFor's (review-match.mjs), the same one the day-after queue uses. */
    if (likelyReviewFor({ customerName: r.customer_name, deliveredDate: r.route_date, orderId: r.order_id }, reviews)) continue;
    const p = payloadOf(r.payload);
    if (String(p.outcome || '').toUpperCase() !== 'ASKED' || String(p.detail || '').toUpperCase() !== 'NEEDS_LINK') continue;
    /* The driver's phone said it texted the link itself: nothing to send twice. */
    if (p.link_sent === true || String(p.link_sent).toLowerCase() === 'true' || p.link_sent_at) continue;
    out.push(r);
  }
  return out;
}

/* NEVER TWO TEXTS ON ONE DAY TO A CUSTOMER WHO OWES (coordinator 2026-10-25). The deliveries whose day-after check-in
   waits: money still owed that a money text asks for (not paid, short), or a money text sent to them today. Once the
   money is in, the check-in comes back on a later day. Returns a Set of order ids. */
export async function moneyHolds(db, orderIds, today) {
  const ids = [...new Set((orderIds || []).filter(Boolean))];
  const held = new Set();
  if (!ids.length) return held;
  const day = today || businessToday();
  const win = businessDayRange(day) || { startIso: day + 'T00:00:00.000Z', endIso: addDays(day, 1) + 'T00:00:00.000Z' };
  const [entries, sent] = await Promise.all([
    chunked(ids, async (part) => (await db.prepare(
      `SELECT re.order_id, re.amount_cents, re.received_cents, re.status, re.payment_method,
              p.method AS door_method, p.verified_amount_cents AS door_cents
         FROM revenue_entries re LEFT JOIN payment_status p ON p.route_stop_id = re.route_stop_id
        WHERE re.order_id IN (${inList(part.length)}) AND re.data_mode = 'PRODUCTION' AND re.route_stop_id IS NOT NULL
          AND COALESCE(re.amount_cents, 0) > 0 AND COALESCE(re.charge_kind, '') <> 'COMPLIMENTARY'
          AND re.status IN ('UNPAID', 'PARTIAL', 'PAYMENT_UNKNOWN', 'AWAITING_CONFIRMATION')`)
      .bind(...part).all().catch(() => ({ results: [] }))).results || []),
    chunked(ids, async (part) => (await db.prepare(
      `SELECT order_id FROM communication_events
        WHERE order_id IN (${inList(part.length)}) AND status = 'SENT' AND occurred_at >= ? AND occurred_at < ?
          AND type IN (${inList(CHASE_SENT.length)})`)
      .bind(...part, win.startIso, win.endIso, ...CHASE_SENT).all().catch(() => ({ results: [] }))).results || [])
  ]);
  for (const e of entries) {
    const st = owedState(e);
    if (st.owed && (st.state === 'UNPAID' || st.state === 'SHORT')) held.add(e.order_id);
  }
  for (const c of sent) held.add(c.order_id);
  return held;
}

/* ---------------------------------------------------------------------------
   THE QUEUE'S MONEY TEXTS AND THE STILL-OWED LIST
   --------------------------------------------------------------------------- */

function draftFor(kind, ctx) {
  if (kind === KINDS.REVIEW_LINK) return reviewLinkText();
  if (!ctx.greeting) return null;
  if (kind === KINDS.UNPAID_AFTER_DELIVERY) return unpaidAfterDeliveryText(ctx);
  if (kind === KINDS.UNPAID_FOLLOW_UP) return unpaidFollowUpText(ctx);
  if (kind === KINDS.BALANCE_DUE) return balanceDueText(ctx);
  if (kind === KINDS.PAYMENT_THANKS) return paymentThanksText(ctx);
  return null;
}

/**
 * Everything money-related for one read: `texts` (the queue's due money texts) and `owed` (Still owed rows,
 * oldest first, each with its last money text and its next one). `actor` only decides whose name signs.
 */
export async function moneyMessages(db, actor = null, { today: asOf = null } = {}) {
  const today = asOf || businessToday();
  const [facts, links] = await Promise.all([
    readMoneyFacts(db, today).catch(() => ({ entries: [], comms: [], evs: [], items: new Map() })),
    reviewLinkFacts(db, today).catch(() => [])
  ]);
  const texts = [];
  const owed = [];
  for (const e of facts.entries) {
    const st = owedState(e);
    const sends = facts.comms.filter((c) => c.order_id === e.order_id);
    const thanked = sends.some((s) => s.type === SENT_TYPES.PAYMENT_THANKS);
    const g = customerSalutation(e.customer_name, { title: e.title });
    const deliveryDate = e.route_date || e.occurred_date;
    const evs = facts.evs.filter((x) => x.route_stop_id === e.route_stop_id);
    const complete = evs.filter((x) => x.event_type === 'COMPLETE').map((x) => payloadOf(x.payload))[0] || {};
    const review = evs.filter((x) => x.event_type === 'REVIEW_STATUS').map((x) => payloadOf(x.payload)).pop() || null;
    /* HOME OR NOT: asked about a review in person means they were there. Otherwise the owner's wording stands. */
    const present = complete.present === true ||
      (review && ['ASKED', 'ALREADY REVIEWED'].includes(String(review.outcome || '').toUpperCase()));
    const service = String(complete.at_door_dump ? 'DUMPED' : (complete.service || e.service || '')).toUpperCase();
    const verb = service === 'STACKED' ? 'stacked' : (service === 'DUMPED' || service === 'DROP' || service === 'DROP_OFF'
      ? 'dropped off' : 'delivered');
    const lines = facts.items.get(e.order_id) || [];
    const pkg = packageWords(lines, e.package);
    const pl = payLaterFacts(evs);
    const driverFirst = firstWord(e.driver_name);
    const base = {
      revenue_id: e.id, order_id: e.order_id, route_stop_id: e.route_stop_id, customer_name: e.customer_name || null,
      title: e.title || null, phone: e.phone || null, delivery_date: deliveryDate,
      greeting: g.ok ? g.salutation : null
    };
    const ctx = { greeting: base.greeting, actor, driverFirst: firstWord(e.driver_name), verb, packageText: pkg,
      where: service === 'STACKED' ? placementPhrase(e.placement_access) : null,
      when: whenWords(deliveryDate, today), missed: !present, deliveryDate, today, zelleFirst: !!(pl.pay_later && st.state === 'UNPAID') };

    /* d. THE THANK-YOU: a settled delivery HSF had to chase. */
    if (st.settled) {
      const chased = sends.some((s) => CHASE_SENT.includes(s.type)) ||
        String(e.door_method || '').toUpperCase() === 'UNPAID' ||
        (e.door_cents !== null && e.door_cents !== undefined && Number(e.door_cents) < st.due);
      if (chased && !thanked) {
        const settledDay = businessDate(Date.parse(e.verified_at || e.updated_at)) || today;
        texts.push({ ...base, kind: KINDS.PAYMENT_THANKS, due_date: settledDay,
          why: 'Paid in full ' + (settledDay === today ? 'today' : whenWords(settledDay, today)) + ' (' + dollars(st.due) + ')',
          draft: draftFor(KINDS.PAYMENT_THANKS, ctx), owed_cents: 0 });
      }
      continue;
    }
    if (!st.owed) continue;

    /* THE DRIVER ALREADY ASKED (pay-later-1): he texted the pay link, or his thank-you asked how they would like to pay.
       That is the first money text; Lyle's reminder is due 24 hours later (owner 2026-11-07), never a second ask the
       same day. Only while nothing was paid. */
    const driverAt = [pl.link_sent_at, pl.asked_at].filter(Boolean).sort()[0] || null;
    const askSend = st.state === 'UNPAID' && driverAt && !sends.some((x) => CHASE_SENT.includes(x.type))
      ? { type: SENT_TYPES.UNPAID_AFTER_DELIVERY, occurred_at: driverAt, actor_id: driverFirst || 'the driver', by_driver: true,
          link: !!pl.link_sent_at && pl.link_sent_at === driverAt } : null;
    const chaseSends = (askSend ? [askSend] : []).concat(sends.filter((s) => CHASE_SENT.includes(s.type)));
    const last = chaseSends[chaseSends.length - 1] || null;
    const next = nextChase({ state: st.state, deliveryDate, sends: askSend ? [askSend].concat(sends) : sends, today });
    if (next && askSend && chaseSends.length === 1 && next.kind === KINDS.UNPAID_FOLLOW_UP) {
      next.due_date = businessDate(Date.parse(askSend.occurred_at) + FOLLOW_UP_HOURS * 3600 * 1000) || next.due_date;
    }
    let nextItem = null;
    if (next) {
      const draft = draftFor(next.kind, { ...ctx, owedCents: st.owed_cents, receivedCents: st.received, dueCents: st.due });
      nextItem = { ...base, kind: next.kind, due_date: next.due_date, draft, owed_cents: st.owed_cents,
        why: (next.kind === KINDS.BALANCE_DUE ? 'Short ' + dollars(st.owed_cents) + ' from ' + (longDay(deliveryDate) || deliveryDate)
          : (next.kind === KINDS.UNPAID_AFTER_DELIVERY
            ? (pl.pay_later ? 'Not home ' + whenWords(deliveryDate, today) + ', will pay later' : 'Not paid at the door ' + whenWords(deliveryDate, today)) +
              ' (' + dollars(st.owed_cents) + ')'
            : dollars(st.owed_cents) + ' still owed from ' + (longDay(deliveryDate) || deliveryDate) +
              (last ? ', last texted ' + whenWords(businessDate(Date.parse(last.occurred_at)), today) : ''))) };
      if (next.due_date <= today) texts.push(nextItem);
    }
    owed.push({
      ...base, state: st.state,
      state_words: pl.pay_later && st.state === 'UNPAID'
        ? (pl.link_sent_at ? awaitingWords({ linkSentAt: pl.link_sent_at }) : 'not home, will pay later') : st.words,
      pay_later: !!(pl.pay_later && st.state === 'UNPAID'), driver_asked_at: askSend ? askSend.occurred_at : null,
      pay_link_sent_at: pl.pay_later && st.state === 'UNPAID' ? pl.link_sent_at : null,
      pay_link_methods: pl.pay_later && st.state === 'UNPAID' ? pl.link_methods : [],
      due_cents: st.due, received_cents: st.received,
      owed_cents: st.owed_cents, method: st.method || (e.door_method || e.payment_method || null),
      reported_cents: st.reported === undefined ? null : st.reported, status: e.status,
      days_since: Math.max(0, daysBetween(deliveryDate, today) || 0),
      delivery_words: longDay(deliveryDate),
      last_text: last ? { type: last.type, kind: kindOfSentType(last.type),
        words: last.by_driver ? (last.link ? 'Pay link texted' : 'Asked how they would like to pay') : (KIND_WORDS[kindOfSentType(last.type)] || 'Text'),
        at: last.occurred_at, by: last.actor_id || null, by_driver: !!last.by_driver, day: businessDate(Date.parse(last.occurred_at)) } : null,
      texts_sent: chaseSends.length,
      next: nextItem ? { kind: nextItem.kind, words: KIND_WORDS[nextItem.kind], due_date: nextItem.due_date,
        due_now: nextItem.due_date <= today, draft: nextItem.draft,
        blocked_reason: nextItem.draft ? (nextItem.phone ? null : 'PHONE NEEDED') : (nextItem.phone ? NAME_REQUIRED_WORDS : 'PHONE NEEDED') }
        : null,
      next_words: nextItem ? null : (st.state === 'AMOUNT_UNKNOWN' ? 'Check what arrived before asking for more'
        : (st.state === 'UNKNOWN' ? 'Ask the driver whether they paid' : null))
    });
  }

  /* e. THE REVIEW LINK. */
  for (const r of links) {
    const g = customerSalutation(r.customer_name, { title: r.title });
    texts.push({ revenue_id: null, order_id: r.order_id, route_stop_id: r.route_stop_id, customer_name: r.customer_name || null,
      title: r.title || null, phone: r.phone || null, delivery_date: r.route_date, greeting: g.ok ? g.salutation : null,
      kind: KINDS.REVIEW_LINK, due_date: r.route_date, owed_cents: 0,
      why: 'The driver said they want the review link texted', draft: reviewLinkText() });
  }

  for (const t of texts) {
    t.age_days = Math.max(0, daysBetween(t.due_date, today) || 0);
    t.blocked_reason = t.draft ? (t.phone ? null : 'PHONE NEEDED') : (t.phone ? NAME_REQUIRED_WORDS : 'PHONE NEEDED');
    t.key = t.kind + ':' + (t.revenue_id || t.order_id);
  }
  /* Oldest first: the customer who has owed longest leads. */
  owed.sort((a, b) => String(a.delivery_date || '').localeCompare(String(b.delivery_date || '')) ||
    (b.owed_cents - a.owed_cents));
  return {
    today, texts, owed,
    totals: { customers: owed.length, owed_cents: owed.reduce((n, o) => n + (Number(o.owed_cents) || 0), 0),
      texts_due: texts.length,
      chase_due: owed.filter((o) => o.next && o.next.due_now).length }
  };
}
