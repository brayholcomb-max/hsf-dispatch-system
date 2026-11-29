/* WHERE A NOTIFICATION GOES, AND WHAT IT SAYS (notify-deeplink-1, owner 2026-10-11).
 *
 * Owner: "for the delivery notifications that come to the operator, or any notification that comes to the
 * operator on the app or to me, make sure that when it's clicked on, it opens up right to that section.
 * It's very clear, saying what it should say."
 *
 * ONE TARGET PER ALERT. Every alert (a push, and a row of the "What changed" feed) is turned into
 * ONE explicit target by targetFor(), and the target is turned into ONE address by notifyUrl().
 * Nothing else in the server builds a link into the Operator. The target names the screen and the
 * exact place on it:
 *
 *   screen     today | now | routes (the day) | orders | money | messages | more | activity
 *   date       the delivery day, when the place is a day
 *   open       the place on that screen: avail | plan | outreach | risk | fee | order | thank |
 *              recovery | dayreview | sources | cash | reorder | dayafter | ack (the order confirmation, which
 *              for a far order carries the long-distance fee: operator-release-b-3)
 *   card_key   the TODAY card this is about (obl:/exc:/drop:/late:/stop:), kept for the highlight
 *   order_id / driver_id / stop_id / item_id   what the place is about
 *
 * IMMUTABLE ROUTING TRUTH (owner addendum 2026-10-11). Every alert carries, from the moment it is
 * made and for ever after:
 *   notification_id    the operator_events ROW id of this one alert (never "the newest")
 *   task_id            the canonical work it points to (obl:<obligation> / exc:<problem> / stop:, drop:,
 *                      late:<id> / queue:<key>), when there is one. The notification is a doorway; the
 *                      obligation / problem / queue stays the single truth.
 *   target_type, target_entity_id   what kind of thing the place is and which one
 * A tap resolves through those, never through a global "current target".
 *
 * The browser half is parseDeepLink() in operator/operator.js (an ES5 copy of the grammar below,
 * extracted and run by tests/backend/notify-deeplink.test.mjs so the two cannot drift).
 *
 * THE WORDS. A title says WHAT happened and WHO (the driver's first name; the customer by the
 * canonical salutation of customer-greeting.mjs: a RECORDED title plus surname, else the first
 * name, never a guess). The body is the one thing to do, short enough for a lock screen. No em
 * dash, no internal jargon. The names ride in the notification itself, which only that phone gets.
 *
 * NOTHING HERE SENDS ANYTHING OR WRITES ANYTHING. It reads, and it describes. */
import { customerSalutation } from './customer-name.mjs';
import { businessToday, businessDate, addDays, businessClock } from './business-date.mjs';
import { cardKeyFor } from './notify-rules.mjs';
import { foldedFeeOrders, prefetchItems, packageWordsFor } from './ack-context.mjs';
import { hasNoPackage } from './no-package.mjs';
import { PROBLEMS as LOCATION_PROBLEMS } from './location-permission.mjs';

const LOCATION_PUSH = Object.fromEntries(Object.entries(LOCATION_PROBLEMS).map(([k, v]) => [k, v.push]));

/* ------------------------------------------------------------------ the grammar */

export const SCREENS = ['today', 'now', 'routes', 'orders', 'money', 'messages', 'more', 'activity'];
export const PLACES = ['avail', 'plan', 'outreach', 'risk', 'fee', 'order', 'thank', 'recovery', 'dayreview',
  'sources', 'cash', 'reorder', 'dayafter', 'ack'];
/* Query-string names in the address, in the order they are written. */
export const PARAMS = [['screen', 'to'], ['date', 'date'], ['open', 'open'], ['order_id', 'order'],
  ['driver_id', 'driver'], ['stop_id', 'stop'], ['item_id', 'item'], ['card_key', 'card'], ['task_id', 'task'],
  ['notification_id', 'ev']];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function clean(t) {
  const out = {};
  for (const [k] of PARAMS) if (t[k] !== undefined && t[k] !== null && t[k] !== '') out[k] = String(t[k]);
  return out;
}

/* THE ONE ADDRESS BUILDER. Both the push and the feed row call this and nothing else. */
export function notifyUrl(target) {
  const t = clean(target || {});
  if (!t.screen) return '/operator/#today';
  return '/operator/#' + PARAMS.filter(([k]) => t[k] !== undefined)
    .map(([k, q]) => q + '=' + encodeURIComponent(t[k])).join('&');
}

/* ------------------------------------------------------------------ words */

export function shortDay(iso) {
  const d = new Date(String(iso) + 'T12:00:00Z');
  return isNaN(d) ? String(iso || '')
    : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}
/* "today", "tomorrow", otherwise "Sat, Oct 17". */
export function dayWords(date, today) {
  if (!ISO_DAY.test(String(date || ''))) return 'that day';
  if (today && date === today) return 'today';
  if (today && date === addDays(today, 1)) return 'tomorrow';
  return shortDay(date);
}
const firstOf = (name, fallback) => {
  const w = String(name || '').trim().replace(/^zz\s+/i, '').split(/\s+/)[0];
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : fallback;
};
const possessive = (n) => n + (/s$/i.test(n) ? '’' : '’s');
/* The customer, the way the Operator would greet them. A recorded title and surname, or the first
   name. Never a guess; never nobody. */
export function customerWho(name, title) {
  const g = customerSalutation(name, { title: title || null });
  return g && g.ok && g.salutation ? g.salutation : 'A customer';
}

/* One title and one body per kind. `f` is the facts object (loadFacts). Everything below is a
   function of the alert and those facts, so a test can say exactly what a phone shows. */
const lateTime = (ev) => (/was due at (.+)$/.exec(String(ev.summary || '')) || [])[1] || null;
const openStopsOf = (ev) => (/(\d+) deliver/.exec(String(ev.summary || '')) || [])[1] || null;
/* After the customer's first name ("Brett: projected to arrive after the window by 9 min"), so no name can match. */
const finishMeasured = (ev) => /\bfinish/i.test(String(ev.summary || '').split(': ').slice(1).join(': '));

export const WORDS = {
  /* new-order-push-1 (Lyle, 2026-11-02): the one push Lyle's phone gets. Who ordered, what, and for when, so the lock
     screen alone says what it is; the tap opens that order's confirmation, ready to send. Never an address or an amount. */
  NEW_ORDER: (ev, f) => {
    const day = ISO_DAY.test(String(f.requestedDate || '')) ? dayWords(f.requestedDate, f.today) : null;
    const what = f.packageWords || null;
    const said = what ? what + (day ? ' for ' + day : ', no day picked yet') : (day ? 'For ' + day : 'No day picked yet');
    return {
      title: 'New order: ' + f.who,
      body: f.noPackage ? (day ? 'For ' + day + '. ' : '') + 'No package picked. Tap to open the order.'
        : said.charAt(0).toUpperCase() + said.slice(1) + '. Tap to send the confirmation.' };
  },
  DRIVER_REQUIRED: (ev, f) => ({
    title: 'A driver is needed ' + dayWords(ev.delivery_date, f.today),
    body: 'Nobody is lined up to drive yet. Tap to see who is free.' }),
  /* ARRIVE OR FINISH (promise-arrival-1, production 2026-10-24). A texted window is an arrival window and the body says
     "arrive"; only a done-by promise (the customer's own window, "we will be there before it") says "finish". The
     alert row has no column for it, so the summary promise-risk wrote is read, the way lateTime reads its time:
     operator-events builds it from levelWords, which says "finish" only for a done-by. */
  PROMISE_TIGHT: (ev, f) => ({
    title: possessive(f.who) + ' delivery is getting tight',
    body: (finishMeasured(ev) ? 'It will finish near the end of their window.'
      : 'The driver will arrive near the end of their window.') + ' Tap to see what to tell them.' }),
  PROMISE_URGENT: (ev, f) => ({
    title: possessive(f.who) + ' delivery is about to be late',
    body: (finishMeasured(ev) ? 'It is about to finish after their window.'
      : 'The driver is about to arrive after their window.') + ' Tap to text them.' }),
  PROMISE_MISS: (ev, f) => ({
    title: possessive(f.who) + ' delivery will be late',
    body: (finishMeasured(ev) ? 'It is on track to finish after their window.'
      : 'The driver is on track to arrive after their window.') + ' Tap to text them.' }),
  REPAIR_APPROVAL: (ev, f) => ({
    title: 'New plan for ' + dayWords(ev.delivery_date, f.today) + ' needs you',
    body: 'HSF re-ordered the routes. Tap to review and approve.' }),
  DRIVER_DROPPED: (ev, f) => {
    const n = openStopsOf(ev);
    return {
      title: f.driverFirst + ' dropped out for ' + dayWords(ev.delivery_date, f.today),
      body: (n ? n + (n === '1' ? ' delivery still needs' : ' deliveries still need') + ' a driver. '
        : 'Deliveries still need a driver. ') + 'Tap to find one.' };
  },
  SYSTEM_FAILURE: () => ({
    title: 'New orders are not coming in',
    body: 'Order sync is off. Tap to turn it back on.' }),
  COMMITTED_DRIVER_CHANGED: (ev, f) => ({
    title: f.driverFirst + ' changed plans for ' + dayWords(ev.delivery_date, f.today),
    body: 'He had said yes. Tap to see who else can drive.' }),
  ROUTE_NOT_STARTED: (ev, f) => {
    const t = lateTime(ev);
    return {
      title: f.driverFirst + ' hasn’t left the barn',
      body: (t ? 'He was due to leave at ' + t + '. ' : 'He is past the planned start. ') + 'Tap to see where he is.' };
  },
  /* release-c location: the problem is the event's level; the words are the card's own (location-permission.mjs). */
  DRIVER_LOCATION_OFF: (ev, f) => ({
    title: f.driverFirst + ' ' + (LOCATION_PUSH[ev.level] || 'is not sharing location properly'),
    body: 'HSF may not see his truck ' + dayWords(ev.delivery_date, f.today) + '. Tap to see what to tell him.' }),
  /* live-track-1: during his route, HSF cannot see the truck. Opens his red card on TODAY, whose first action is TEXT him. */
  DRIVER_LOCATION_DENIED: (ev, f) => ({
    title: f.driverFirst + ' ' + (LOCATION_PUSH[ev.level] || 'has location off'),
    body: 'His route is going and HSF cannot see his truck. Tap to text him.' }),
  /* release-c gear: from 7 PM the night before (gear-check.mjs). Opens his card on TODAY, whose one action is TEXT him. */
  DRIVER_GEAR_NOT_CONFIRMED: (ev, f) => ({
    /* A lock screen holds 48 characters of title: the three are named in the body. */
    title: f.driverFirst + ' hasn\u2019t confirmed his gear',
    body: 'For ' + dayWords(ev.delivery_date, f.today) + '. No wheelbarrow, strap or blower/broom = he can\u2019t drive. Tap to text him.' }),
  ROUTE_NO_SHOW: (ev, f) => ({
    title: f.driverFirst + ' hasn’t started his route',
    body: 'It is 45 minutes past the planned start. Tap to call ' + f.driverFirst + '.' }),
  CUSTOMER_COMPLAINT: (ev, f) => ({
    title: f.who + (f.excType === 'DAMAGE' ? ' reported damage' : ' reported a problem'),
    body: 'A driver logged it at the delivery. Tap to see what happened.' }),
  REVIEW_LOW: (ev, f) => ({
    title: f.who + ' left a low review',
    body: 'Tap to read it and text them back.' }),
  /* Owner 2026-10-11: Lyle hears the moment an order is known to need a fee, because the customer must be
     told BEFORE the plan is sent. The drive and the policy's fee are in the words; the tap opens the fee
     sheet with the text finished. */
  LONG_DISTANCE_QUOTE_NEEDED: (ev, f) => ({
    title: 'Fee needed: ' + possessive(f.who) + ' order',
    body: (f.minutes ? f.minutes + ' minutes away. ' : '') + (f.feeText
      ? 'Text them the ' + f.feeText + ' fee before we plan the day. Tap to open it.'
      : 'Too far for our usual price. Tap to call about the fee.') }),
  LONG_DISTANCE_UNPRICED: (ev, f) => ({
    title: 'Fee still not set: ' + possessive(f.who) + ' order',
    body: 'Their route already went out. Tap to text the ' + (f.feeText ? f.feeText + ' ' : '') + 'fee.' }),
  LONG_DISTANCE_UNMEASURED: (ev, f) => ({
    title: 'Can\u2019t measure the drive for ' + possessive(f.who) + ' order',
    body: 'Check the address. Tap to open the order.' }),
  LONG_DISTANCE_NO_ANSWER: (ev, f) => ({
    title: f.who + ' hasn’t answered the fee text',
    body: 'It has been over a day. Tap to record what they said.' }),
  PAYMENT_MISMATCH: (ev, f) => ({
    title: possessive(f.who) + ' payment doesn’t match',
    body: 'What was paid is not what was due. Tap to look at it.' }),
  /* The day-after aggregate (owner-approved, 2026-10-11): ONE push each ET morning, never one per
     customer. A customer who has an issue is a different push, with that customer in it. */
  DAY_AFTER_READY: (ev) => {
    const n = Number.isFinite(Number(ev.count)) && ev.count !== null && ev.count !== undefined ? Number(ev.count)
      : Number((/^(\d+) customer follow-ups? /.exec(String(ev.summary || '')) || [])[1]);
    return {
      title: n === 1 ? '1 customer follow-up is ready' : (n > 1 ? n + ' customer follow-ups are ready' : 'Customer follow-ups are ready'),
      body: 'Tap to start with the first customer.' };
  },
  CUSTOMER_ISSUE_OPEN: (ev, f) => ({
    title: f.who + ' has an issue',
    body: 'It was raised from the day-after text. Tap to open their case.' }),
  /* security-1 (owner 2026-11-29): a new phone chose a driver's name and sees nothing until it is approved. */
  DRIVER_PHONE_APPROVAL: (ev) => {
    const first = (/^New phone for ([^:]+):/.exec(String(ev.summary || '')) || [])[1] || 'a driver';
    return {
      title: 'New phone for ' + first + ' needs approval',
      body: 'It sees nothing until you approve it. Tap to approve or deny.' };
  },
  REORDER_DUE: (ev) => {
    const n = Number.isFinite(Number(ev.count)) && ev.count !== null && ev.count !== undefined ? Number(ev.count)
      : Number((/^(\d+) past customers? /.exec(String(ev.summary || '')) || [])[1]);
    return {
      title: n === 1 ? '1 past customer can reorder' : (n > 1 ? n + ' past customers can reorder' : 'Past customers can reorder'),
      body: 'Tap to look over the reorder texts and send them.' };
  }
};
/* The kinds a phone can be told about. The two truck kinds (DRIVER_TRUCK_CHANGE, DRIVER_NEEDS_TRUCK)
   are gone: nothing in the code raised either of them. */
export const PUSH_KINDS = Object.keys(WORDS);
export const isPushKind = (c) => PUSH_KINDS.indexOf(String(c || '')) !== -1;

/* An alert recorded before the low-review split still says CUSTOMER_COMPLAINT with a review's
   CUSTOMER_ISSUE event type behind it: it is a low review. */
export function kindOf(ev) {
  const c = ev && ev.push_category;
  if (c === 'CUSTOMER_COMPLAINT' && ev.event_type === 'CUSTOMER_ISSUE') return 'REVIEW_LOW';
  return c || (ev && ev.event_type) || null;
}

/* ------------------------------------------------------------------ facts */

const chunks = (a, n) => { const out = []; for (let i = 0; i < a.length; i += n) out.push(a.slice(i, i + n)); return out; };
async function rowsIn(db, sql, ids) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  const out = [];
  for (const part of chunks(list, 40)) {
    const { results = [] } = await db.prepare(sql.replace('(?)', '(' + part.map(() => '?').join(',') + ')'))
      .bind(...part).all().catch(() => ({ results: [] }));
    out.push(...results);
  }
  return out;
}
/* The alert's identity: its row id. (An event that has not been saved yet falls back to its
   dedupe key; dispatchPushes attaches the row id before anything is sent.) */
const keyOf = (ev) => ev.id || ev.dedupe_key;

/* What the words and the places need, read in a handful of batched reads for any number of alerts.
   Returns Map(alert key -> facts). A fact that cannot be found is simply absent: the words fall
   back to "A customer" / "A driver", and the target falls back to the card on TODAY. */
export async function loadFacts(db, events, { now = Date.now() } = {}) {
  const today = businessToday(now);
  const evs = (events || []).filter(Boolean);
  const stopIds = evs.filter((e) => e.source === 'PROMISE_RISK').map((e) => e.subject_id);
  const excIds = evs.filter((e) => e.source === 'EXCEPTION').map((e) => e.subject_id);
  const routeIds = evs.filter((e) => e.source === 'ROUTE' || e.source === 'ROUTE_LATE' || e.source === 'ROUTE_LOCATION' ||
    e.source === 'ROUTE_GEAR').map((e) => e.subject_id);
  const oblIds = evs.map((e) => e.obligation_id).filter(Boolean);
  const recoveryIds = evs.filter((e) => e.source === 'RECOVERY').map((e) => e.subject_id);

  const [stops, excs, routes, obls, recs] = await Promise.all([
    rowsIn(db, `SELECT s.id, s.order_id, s.route_id, r.driver_id, r.route_date, d.display_name AS driver_name, d.phone AS driver_phone
                  FROM route_stops s JOIN routes r ON r.id = s.route_id LEFT JOIN drivers d ON d.id = r.driver_id
                 WHERE s.id IN (?)`, stopIds),
    rowsIn(db, `SELECT e.id, e.type, e.resolved, e.resolved_by, e.resolved_at, e.resolution_note,
                       COALESCE(e.order_id, s.order_id) AS order_id, r.route_date, r.driver_id
                  FROM exceptions e LEFT JOIN route_stops s ON s.id = e.route_stop_id LEFT JOIN routes r ON r.id = s.route_id
                 WHERE e.id IN (?)`, excIds),
    rowsIn(db, `SELECT r.id, r.driver_id, r.route_date, d.display_name AS driver_name, d.phone AS driver_phone
                  FROM routes r LEFT JOIN drivers d ON d.id = r.driver_id WHERE r.id IN (?)`, routeIds),
    rowsIn(db, `SELECT id, type, entity_type, entity_id, completed_at, completed_by, evidence_ref, summary, detail FROM operator_obligations WHERE id IN (?)`, oblIds),
    rowsIn(db, `SELECT id, original_order_id, status, updated_at FROM service_recovery WHERE id IN (?)`, recoveryIds)
  ]);
  const recBy = new Map(recs.map((r) => [r.id, r]));
  const stopBy = new Map(stops.map((r) => [r.id, r]));
  const excBy = new Map(excs.map((r) => [r.id, r]));
  const routeBy = new Map(routes.map((r) => [r.id, r]));
  const oblBy = new Map(obls.map((r) => [r.id, r]));

  /* Orders (names), reviews (low reviews) and drivers named only inside an obligation's entity. */
  const orderIds = [
    ...stops.map((r) => r.order_id), ...excs.map((r) => r.order_id),
    ...obls.filter((o) => o.entity_type === 'order').map((o) => o.entity_id),
    ...evs.filter((e) => e.source === 'FEE_QUOTE' || e.source === 'DISTANCE' || e.source === 'ORDER').map((e) => e.subject_id),
    ...recs.map((r) => r.original_order_id)
  ];
  const reviewIds = obls.filter((o) => o.type === 'REVIEW_SERVICE_FOLLOW_UP').map((o) => o.entity_id);
  const commitDrivers = obls.filter((o) => o.entity_type === 'driver_day')
    .map((o) => String(o.entity_id).split('|')[1] || String(o.entity_id).split(':')[0]);
  const availDrivers = evs.filter((e) => e.source === 'AVAILABILITY' || e.source === 'OUTREACH').map((e) => e.subject_id);
  const [orders, reviews, drivers] = await Promise.all([
    rowsIn(db, `SELECT id, customer_name, title, package, service, requested_date, planned_date FROM orders WHERE id IN (?)`, orderIds),
    rowsIn(db, `SELECT re.id, re.reviewer_name, o.customer_name, o.title
                  FROM review_events re LEFT JOIN review_matches m ON m.review_event_id = re.id
                  LEFT JOIN orders o ON o.id = m.order_id WHERE re.id IN (?)`, reviewIds),
    rowsIn(db, `SELECT id, display_name, phone FROM drivers WHERE id IN (?)`, [...commitDrivers, ...availDrivers])
  ]);
  const orderBy = new Map(orders.map((r) => [r.id, r]));
  const reviewBy = new Map(reviews.map((r) => [r.id, r]));
  const driverBy = new Map(drivers.map((r) => [r.id, r]));

  const out = new Map();
  for (const ev of evs) {
    const f = { today, who: 'A customer', driverFirst: 'A driver' };
    const obl = ev.obligation_id ? oblBy.get(ev.obligation_id) : null;
    if (obl) f.obl = obl;
    let order = null;
    if (ev.source === 'PROMISE_RISK') {
      const s = stopBy.get(ev.subject_id);
      if (s) { f.stop = s; f.driver_id = s.driver_id; f.driverFirst = firstOf(s.driver_name, 'A driver'); f.route_date = s.route_date; order = orderBy.get(s.order_id) || null; f.order_id = s.order_id; }
    } else if (ev.source === 'EXCEPTION') {
      const x = excBy.get(ev.subject_id);
      if (x) { f.exc = x; f.excType = x.type; f.order_id = x.order_id; f.route_date = x.route_date; order = orderBy.get(x.order_id) || null; }
    } else if (ev.source === 'ROUTE' || ev.source === 'ROUTE_LATE' || ev.source === 'ROUTE_LOCATION' || ev.source === 'ROUTE_GEAR') {
      const r = routeBy.get(ev.subject_id);
      if (r) { f.route = r; f.driver_id = r.driver_id; f.driverFirst = firstOf(r.driver_name, 'A driver'); f.driver_phone = r.driver_phone; f.route_date = r.route_date; }
    } else if (ev.source === 'RECOVERY') {
      const r = recBy.get(ev.subject_id);
      if (r) { f.recovery = r; f.order_id = r.original_order_id; order = orderBy.get(r.original_order_id) || null; }
    } else if (ev.source === 'FEE_QUOTE' || ev.source === 'DISTANCE' || ev.source === 'ORDER') {
      order = orderBy.get(ev.subject_id) || null; f.order_id = ev.subject_id;
    } else if (obl && obl.entity_type === 'order') {
      order = orderBy.get(obl.entity_id) || null; f.order_id = obl.entity_id;
    } else if (obl && obl.type === 'REVIEW_SERVICE_FOLLOW_UP') {
      const rv = reviewBy.get(obl.entity_id);
      if (rv) { f.review = rv; order = rv.customer_name ? rv : { customer_name: rv.reviewer_name, title: null }; }
    } else if (obl && obl.entity_type === 'driver_day') {
      const id = String(obl.entity_id).split('|')[1] || String(obl.entity_id).split(':')[0];
      const d = driverBy.get(id);
      if (d) { f.driver_id = d.id; f.driverFirst = firstOf(d.display_name, 'A driver'); f.driver_phone = d.phone; }
    } else if (ev.source === 'AVAILABILITY' || ev.source === 'OUTREACH') {
      const d = driverBy.get(ev.subject_id);
      if (d) { f.driver_id = d.id; f.driverFirst = firstOf(d.display_name, 'A driver'); }
    }
    if (order) f.who = customerWho(order.customer_name, order.title);
    /* The drive and the policy's fee, as the card already says them (raiseDistanceObligations writes both). */
    if (obl && obl.type === 'LONG_DISTANCE_PRICE_REQUIRED') {
      const m = /(\d+) min one way/.exec(String(obl.detail || '')) || [];
      const fee = /long-distance fee: (\$[\d,.]+)/.exec(String(obl.summary || '')) || [];
      if (m[1]) f.minutes = m[1];
      if (fee[1]) f.feeText = fee[1];
    }
    if (ev.event_type === 'NEW_ORDER' && order) {
      f.requestedDate = order.planned_date || order.requested_date || null;
      f.noPackage = hasNoPackage(order);
      f.newOrder = order;
    }
    out.set(keyOf(ev), f);
  }
  /* WHAT A NEW ORDER IS FOR (new-order-push-1): its package in the confirmation's own words ("a Junior and a Sophomore"),
     in one read for every new-order alert at once. */
  const newOrders = evs.filter((e) => e.event_type === 'NEW_ORDER').map((e) => out.get(keyOf(e))).filter((f) => f && f.newOrder);
  if (newOrders.length) {
    const items = await prefetchItems(db, newOrders.map((f) => f.newOrder.id)).catch(() => new Map());
    for (const f of newOrders) {
      f.packageWords = await packageWordsFor(db, f.newOrder, items).catch(() => null);
      delete f.newOrder;
    }
  }
  /* WHICH FEE ALERTS ARE ABOUT AN ORDER WHOSE CONFIRMATION IS STILL UNSENT AND CARRIES THE FEE (operator-release-b-3). */
  const feeFacts = evs.filter((e) => e.event_type === 'LONG_DISTANCE_FEE_DECISION').map((e) => out.get(keyOf(e))).filter((f) => f && f.order_id);
  if (feeFacts.length) {
    const folded = await foldedFeeOrders(db, feeFacts.map((f) => f.order_id)).catch(() => new Set());
    for (const f of feeFacts) if (folded.has(f.order_id)) f.ack_unsent = true;
  }
  return out;
}

/* ------------------------------------------------------------------ targets */

const DAY = (ev, f) => (ISO_DAY.test(String(ev.delivery_date || '')) ? ev.delivery_date
  : (ISO_DAY.test(String(f.route_date || '')) ? f.route_date : null));

/* THE ONE TARGET OF ONE ALERT. Every event type the feed can carry is here; the default is the
   TODAY card the alert is about. A place the data cannot name (no driver, no order) falls back to
   the screen that holds it, never to a toast. */
export function targetFor(ev, f = {}) {
  return withType(rawTarget(ev, f));
}
/* target_type / target_entity_id: what the place IS, derived from the place. */
function withType(t) {
  let target_type = 'screen', target_entity_id = t.screen;
  if (t.open === 'risk') { target_type = 'route_stop'; target_entity_id = t.stop_id; }
  else if (t.open === 'fee' || t.open === 'order' || t.open === 'ack') { target_type = 'order'; target_entity_id = t.order_id; }
  else if (t.open === 'thank') { target_type = 'review_event'; target_entity_id = t.item_id; }
  else if (t.open === 'recovery') { target_type = 'service_recovery'; target_entity_id = t.item_id; }
  else if (t.open === 'avail' || t.open === 'plan' || t.open === 'outreach' || t.open === 'dayreview') { target_type = 'delivery_date'; target_entity_id = t.date; }
  else if (t.open === 'sources') { target_type = 'source'; target_entity_id = 'ORDER_SYNC'; }
  else if (t.open === 'reorder') { target_type = 'queue'; target_entity_id = 'reorders'; }
  else if (t.open === 'dayafter') { target_type = 'queue'; target_entity_id = 'dayafter'; }
  else if (t.open === 'cash') { target_type = 'delivery_date'; target_entity_id = t.date; }
  else if (t.screen === 'now') { target_type = 'driver'; target_entity_id = t.driver_id; }
  else if (t.screen === 'messages') { target_type = 'queue'; target_entity_id = 'messages'; }
  else if (t.screen === 'money' && t.order_id) { target_type = 'order'; target_entity_id = t.order_id; }
  return { ...t, target_type, target_entity_id: target_entity_id || t.screen };
}
function rawTarget(ev, f) {
  if (!ev) return { screen: 'today' };
  const kind = kindOf(ev);
  const card_key = cardKeyFor(ev) || undefined;
  const notification_id = keyOf(ev) || undefined;
  const date = DAY(ev, f);
  const base = { card_key, task_id: card_key, notification_id };
  const dayOr = (open, extra = {}) => (date
    ? { screen: 'routes', date, open, ...extra, ...base }
    : { screen: 'today', ...extra, ...base });
  switch (ev.event_type) {
    case 'NEW_ORDER': {
      /* new-order-push-1: the confirmation, ready to send (the same place a fee alert opens while it is unsent). An order
         with no package has no confirmation yet: the order itself opens. */
      const order_id = f.order_id || (ev.subject_type === 'order' ? ev.subject_id : undefined);
      if (!order_id) return { screen: 'orders', ...base };
      return f.noPackage ? { screen: 'orders', open: 'order', order_id, ...base } : { screen: 'today', open: 'ack', order_id, ...base };
    }
    case 'DRIVER_REQUIRED': case 'STAFFING_SHORT': case 'STAFFING_GETTING_TIGHT':
      return dayOr('avail');
    case 'DRIVER_AVAILABILITY_CHANGED':
      return dayOr('avail', { driver_id: f.driver_id || ev.subject_id });
    case 'DRIVER_DROPPED_OUT':
      return dayOr('avail', { driver_id: f.driver_id });
    case 'ROUTE_REPAIR_NEEDS_APPROVAL': case 'ROUTE_REPAIR_APPLIED': case 'PLANNER_FAILURE':
      return dayOr('plan');
    case 'ROUTE_NEEDS_APPROVAL':
      return dayOr('plan');
    case 'DRIVER_OUTREACH_NEEDED': case 'COMMITTED_SHIFT_AT_RISK': case 'COMMITTED_DRIVER_CHANGED':
    case 'WORK_OFFER_SENT': case 'DRIVER_CONFIRMED': case 'DRIVER_DECLINED': case 'SOFT_AVAILABILITY_RECEIVED':
      return dayOr('outreach', { driver_id: f.driver_id });
    case 'ROUTE_NOT_STARTED':
    case 'DRIVER_LOCATION_NOT_ALWAYS':
      /* live-track-1: location off / no position on his route opens his red card on TODAY, whose first action is TEXT him. */
      if (ev.push_category === 'DRIVER_LOCATION_DENIED') return { screen: 'today', ...base };
      /* His card on NOW, for that day: what is wrong, what to tell him, and CALL. */
      return f.driver_id && date
        ? { screen: 'now', date, driver_id: f.driver_id, ...base }
        : { screen: 'today', ...base };
    case 'PROMISE_GETTING_TIGHT': case 'PROJECTED_PROMISE_MISS': {
      const stop_id = ev.subject_id;
      const day = date || f.today;
      if (f.driver_id && day === f.today) {
        return { screen: 'now', date: day, driver_id: f.driver_id, open: 'risk', stop_id, order_id: f.order_id, ...base };
      }
      return { screen: 'today', open: 'risk', stop_id, order_id: f.order_id, ...base };
    }
    case 'LONG_DISTANCE_FEE_DECISION': case 'LONG_DISTANCE_NO_ANSWER': {
      const order_id = f.order_id || (ev.obligation_id && f.obl && f.obl.entity_type === 'order' ? f.obl.entity_id : undefined);
      /* A drive that could not be measured has no fee to text: the order opens, at its address. */
      /* AN UNSENT CONFIRMATION CARRIES THE FEE (owner 2026-10-12): while it is unsent, the fee alert opens the
         confirmation, which is the one text that tells them. Once it is sent the fee sheet is the place again. */
      const place = ev.level === 'UNMEASURED' || ev.push_category === 'LONG_DISTANCE_UNMEASURED' ? 'order'
        : (f.ack_unsent ? 'ack' : 'fee');
      return order_id ? { screen: 'today', open: place, order_id, ...base } : { screen: 'today', ...base };
    }
    case 'DISTANCE_NOT_MEASURED':
      return f.order_id ? { screen: 'today', open: 'order', order_id: f.order_id, ...base } : { screen: 'today', ...base };
    case 'CUSTOMER_ISSUE': {
      if (ev.source === 'RECOVERY') return { screen: 'today', open: 'recovery', item_id: ev.subject_id, ...base };
      const review = f.obl && f.obl.type === 'REVIEW_SERVICE_FOLLOW_UP' ? f.obl.entity_id : ev.subject_id;
      return { screen: 'today', open: 'thank', item_id: review, ...base };
    }
    case 'CUSTOMER_COMPLAINT':
      return f.order_id ? { screen: 'today', open: 'order', order_id: f.order_id, ...base } : { screen: 'today', ...base };
    case 'PAYMENT_MISMATCH':
      return { screen: 'money', ...(date ? { date } : {}), order_id: f.order_id, ...base };
    case 'PAYMENT_TO_VERIFY': case 'UNPAID_DELIVERY':
      return { screen: 'money', order_id: ev.subject_type === 'order' ? ev.subject_id : undefined, ...base };
    case 'BUSINESS_CASH_OUTSTANDING':
      return { screen: 'money', ...(date ? { date } : {}), open: 'cash', driver_id: ev.subject_id !== 'unknown' ? ev.subject_id : undefined, ...base };
    case 'PRIOR_DAY_REVIEW_DUE':
      return date ? { screen: 'today', open: 'dayreview', date, ...base } : { screen: 'today', ...base };
    case 'DRIVER_CORRECTION_PROPOSED':
      return f.order_id ? { screen: 'orders', open: 'order', order_id: f.order_id, ...base } : { screen: 'today', ...base };
    case 'FOLLOW_UPS_WAITING':
      return { screen: 'messages', ...base };
    case 'SYSTEM_FAILURE':
      return { screen: 'more', open: 'sources', ...base };
    case 'REORDER_DUE':
      return { screen: 'messages', open: 'reorder', ...base, task_id: 'queue:reorders' };
    case 'DAY_AFTER_READY':
      /* The queue at his first ranked customer: the sheet opens on whoever is first when it is tapped. */
      return { screen: 'today', open: 'dayafter', ...base, task_id: 'queue:dayafter' };
    default:
      return { screen: 'today', ...base };
  }
}

/* The fixed place a kind of alert lands, for the documentation and the tests. */
export function addressOf(ev, f = {}) { return notifyUrl(targetFor(ev, f)); }
/* Compatibility name: the address a tap on this alert goes to. */
export function deepLinkFor(ev, f = {}) { return addressOf(ev, f); }

/* ------------------------------------------------------------------ the notification itself */

const safeTag = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').slice(0, 64);

/* What a phone shows for one alert: { title, body, tag, url, target, event_id }. The same target
   and address as the feed row of the same alert, because both come from targetFor / notifyUrl. */
export function notificationFor(ev, f = {}) {
  const kind = kindOf(ev);
  const w = WORDS[kind];
  if (!w) return null;
  const facts = { today: businessToday(), who: 'A customer', driverFirst: 'A driver', ...f };
  const words = w(ev, facts);
  const target = targetFor(ev, facts);
  return {
    title: words.title, body: words.body,
    /* One notification per alert: two alerts of the same kind about different people stack on the
       lock screen instead of one replacing the other, and each opens its own place. */
    tag: 'hsf-' + safeTag(kind + '-' + (ev.subject_id || keyOf(ev))),
    url: notifyUrl(target), target, notification_id: keyOf(ev) || null, task_id: target.task_id || null, kind
  };
}

/* ------------------------------------------------------------------ already handled */

const WHO = { OPERATOR: 'Lyle', LYLE: 'Lyle', BRAY: 'Bray', ADMIN: 'the owner', SYSTEM: 'HSF', DRIVER: 'the driver' };
export function whoWords(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const key = s.toUpperCase().replace(/^SYSTEM:.*$/, 'SYSTEM');
  if (WHO[key]) return WHO[key];
  return /^[A-Za-z]{2,20}$/.test(s) ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : 'HSF';
}
function whenWords(iso, today) {
  const t = Date.parse(iso || '');
  if (!isFinite(t)) return null;
  const clock = businessClock(t);
  const day = businessDate(t);
  return day === today ? clock : shortDay(day) + ', ' + clock;
}
const line = (what, who, when) => 'Already handled: ' + what + (who ? ' by ' + who : '') + (when ? ' at ' + when : '') + '.';

const OBLIGATION_DONE = {
  DAY_STAFFING: 'a driver was lined up for that day',
  ROUTE_REPAIR_NEEDS_APPROVAL: 'the new plan was approved',
  APPROVE_ROUTE: 'the route was approved', REAPPROVE: 'the route was approved again',
  REVIEW_SERVICE_FOLLOW_UP: 'the review follow-up was sent',
  LONG_DISTANCE_PRICE_REQUIRED: 'the long-distance fee was settled',
  SOURCE_STALLED: 'order sync was fixed',
  DRIVER_OUTREACH: 'the drivers for that day were sorted out',
  DRIVER_SHIFT_CHANGED: 'the changed shift was dealt with',
  DRIVER_COMMITMENT_CHANGED: 'the driver change was dealt with',
  DAY_REVIEW: 'that day was reviewed',
  ORDER_CORRECTION_PROPOSED: 'the driver’s correction was answered',
  VERIFY_PAYMENT: 'the payment was checked', FOLLOW_UP_UNPAID: 'the unpaid delivery was followed up',
  TRUCK_CAPACITY_CONCERN: 'the truck was looked at', GET_TRUCK_INFO: 'the truck details were filled in',
  CUSTOMER_FOLLOW_UP: 'the customer text was handled', ACKNOWLEDGE: 'the order was acknowledged'
};
const FEE_OUTCOME = { ACCEPTED: 'said yes to the fee', DECLINED_FEE: 'said no to the fee',
  DECLINED_TOTAL: 'said no to the total', DECLINED_OTHER: 'said no', NO_RESPONSE: 'did not answer the fee text' };

/* Is this alert still something to do, and if not, ONE plain line: who handled it and when.
   Returns { open: true } or { open: false, line, by, at }. Never throws. */
export async function handledLine(db, ev, f = {}, { now = Date.now() } = {}) {
  const today = f.today || businessToday(now);
  try {
    /* A row that only stepped up to a worse level of the same state is still open. */
    if (ev.resolved_at && (ev.resolved_reason === 'ESCALATED' || ev.resolved_reason === 'CHANGED')) {
      const cur = await db.prepare(`SELECT id FROM operator_events WHERE state_key = ? AND resolved_at IS NULL`)
        .bind(ev.state_key).first().catch(() => null);
      if (cur) return { open: true };
    }
    const done = (what, rawWho, at) => {
      const who = whoWords(rawWho);
      return { open: false, line: line(what, who === 'HSF' ? 'HSF' : who, whenWords(at, today)), by: who, at: at || null };
    };
    if (f.obl && f.obl.completed_at) {
      if (f.obl.type === 'LONG_DISTANCE_PRICE_REQUIRED' && f.order_id) {
        const q = await db.prepare(`SELECT outcome, outcome_at, outcome_by FROM delivery_fee_quotes
                                     WHERE order_id = ? AND outcome IS NOT NULL ORDER BY quoted_at DESC LIMIT 1`)
          .bind(f.order_id).first().catch(() => null);
        if (q && FEE_OUTCOME[q.outcome]) return done(f.who + ' ' + FEE_OUTCOME[q.outcome], q.outcome_by || f.obl.completed_by, q.outcome_at || f.obl.completed_at);
      }
      if (f.obl.evidence_ref === 'MANUAL_RESOLVE') return done('this was marked done', f.obl.completed_by, f.obl.completed_at);
      if (f.obl.evidence_ref === 'MANUAL_DONT_ASK_AGAIN') return done('this was set aside and will not be asked again', f.obl.completed_by, f.obl.completed_at);
      return done(OBLIGATION_DONE[f.obl.type] || 'this was taken care of', f.obl.completed_by, f.obl.completed_at);
    }
    if (ev.event_type === 'NEW_ORDER' && (f.order_id || ev.subject_id)) {
      /* new-order-push-1: the order is handled once its confirmation went out. */
      const c = await db.prepare(`SELECT actor_id, occurred_at FROM communication_events
                                   WHERE order_id = ? AND type = 'ACK_SENT' AND status = 'SENT' ORDER BY occurred_at LIMIT 1`)
        .bind(String(f.order_id || ev.subject_id)).first().catch(() => null);
      if (c) return done(f.who + '\u2019s order was confirmed', c.actor_id, c.occurred_at);
    }
    if (ev.source === 'DISTANCE') {
      const o = await db.prepare(`SELECT distance_state, order_status FROM orders WHERE id = ?`).bind(ev.subject_id).first().catch(() => null);
      if (o && ['UNCHECKED', 'NEEDS_REVIEW'].indexOf(String(o.distance_state)) === -1) {
        return { open: false, line: line('the drive to ' + f.who + '\u2019s order was measured', null, whenWords(ev.resolved_at || new Date(now).toISOString(), today)), by: null, at: null };
      }
    }
    if (ev.source === 'RECOVERY' && f.recovery && ['FULFILLED', 'CANCELLED', 'CANCELED'].indexOf(String(f.recovery.status)) !== -1) {
      return { open: false, line: line('the make-up for ' + f.who + ' is ' + (f.recovery.status === 'FULFILLED' ? 'done' : 'closed'), null, whenWords(f.recovery.updated_at, today)), by: null, at: f.recovery.updated_at || null };
    }
    if (ev.source === 'DAY_AFTER') {
      const { messageQueue, DAY_AFTER_TYPES } = await import('./message-queue.mjs');
      const q = await messageQueue(db, { identity: 'BRAY' }, { dayAfterOnly: true }).catch(() => null);
      const left = q ? q.items.filter((i) => DAY_AFTER_TYPES.has(i.type)).length : null;
      if (left === 0) {
        const c = await db.prepare(`SELECT actor_id, occurred_at FROM communication_events
                                     WHERE type IN ('FOLLOW_UP_SENT','FOLLOW_UP_SKIPPED','REVIEW_REQUEST_SENT','REVIEW_NOT_NOW','REVIEW_ALREADY_REVIEWED','THANK_YOU_SENT','REFERRAL_ASK_SENT')
                                     ORDER BY occurred_at DESC LIMIT 1`).first().catch(() => null);
        return c ? done('every day-after text was sent or skipped', c.actor_id, c.occurred_at)
          : { open: false, line: 'Already handled: every day-after text was sent or skipped.', by: null, at: null };
      }
      return { open: true };
    }
    if (ev.source === 'EXCEPTION' && f.exc && Number(f.exc.resolved)) {
      return done('the problem was marked fixed', f.exc.resolved_by, f.exc.resolved_at);
    }
    if (ev.source === 'FEE_QUOTE') {
      const q = await db.prepare(`SELECT outcome, outcome_at, outcome_by FROM delivery_fee_quotes WHERE id = ?`)
        .bind(String(ev.state_key || '').replace(/^LDNA:/, '')).first().catch(() => null);
      if (q && q.outcome) return done(f.who + ' ' + (FEE_OUTCOME[q.outcome] || 'answered'), q.outcome_by, q.outcome_at);
    }
    if (ev.source === 'PROMISE_RISK') {
      const c = await db.prepare(`SELECT actor_id, occurred_at FROM communication_events
                                   WHERE route_stop_id = ? AND type = 'CUSTOMER_UPDATE_SENT' AND status = 'SENT'
                                   ORDER BY occurred_at DESC LIMIT 1`).bind(ev.subject_id).first().catch(() => null);
      const s = await db.prepare(`SELECT status, completed_at FROM route_stops WHERE id = ?`).bind(ev.subject_id).first().catch(() => null);
      if (s && String(s.status).toUpperCase() === 'COMPLETE') return { open: false, line: line('the delivery was made', null, whenWords(s.completed_at, today)), by: null, at: s.completed_at || null };
      if (ev.resolved_at && c) return done(f.who + ' was told about the new time', c.actor_id, c.occurred_at);
      if (ev.resolved_at) return { open: false, line: 'Already handled: the delivery is back inside its promised time.', by: null, at: ev.resolved_at };
    }
    if (ev.source === 'ROUTE_LATE' && f.route) {
      const d = await db.prepare(`SELECT departed_at FROM route_departures WHERE route_id = ? AND departed_at IS NOT NULL`)
        .bind(ev.subject_id).first().catch(() => null);
      if (d) return { open: false, line: line(f.driverFirst + ' left the barn', null, whenWords(d.departed_at, today)), by: null, at: d.departed_at };
    }
    if (ev.source === 'REORDER') {
      const r = await db.prepare(`SELECT sent_by, sent_at, approved_by, approved_at FROM reorder_opportunities
                                   WHERE sent_at IS NOT NULL OR approved_at IS NOT NULL
                                   ORDER BY COALESCE(sent_at, approved_at) DESC LIMIT 1`).first().catch(() => null);
      const due = await db.prepare(`SELECT COUNT(*) AS n FROM reorder_opportunities WHERE state IN ('ELIGIBLE','APPROVED') AND sent_at IS NULL`)
        .first().catch(() => null);
      if (r && due && Number(due.n) === 0) return done('every reorder text was sent or skipped', r.sent_by || r.approved_by, r.sent_at || r.approved_at);
    }
    if (ev.resolved_at) {
      return { open: false, line: line('this cleared on its own', null, whenWords(ev.resolved_at, today)), by: null, at: ev.resolved_at };
    }
    /* A snoozed task is still there; it is only out of the way until its time. Say so, and let the tap land. */
    const tk = f.task_id || cardKeyFor(ev);
    if (tk) {
      const sn = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).bind('task_snooze:' + tk).first().catch(() => null);
      let v = null; try { v = sn ? JSON.parse(sn.value_json) : null; } catch { v = null; }
      if (v && v.until && Date.parse(v.until) > now) {
        return { open: true, note: 'Snoozed' + (whoWords(v.by) ? ' by ' + whoWords(v.by) : '') + ' until ' + whenWords(v.until, today) + '.' };
      }
    }
    return { open: true };
  } catch {
    return { open: true };
  }
}

/* The whole answer to "I tapped this alert": its place, and whether it is still open. */
export async function alertStatus(db, key, { now = Date.now() } = {}) {
  const ev = await db.prepare(`SELECT * FROM operator_events WHERE dedupe_key = ? OR id = ?`).bind(String(key), String(key))
    .first().catch(() => null);
  if (!ev) return null;
  const facts = (await loadFacts(db, [ev], { now })).get(keyOf(ev)) || {};
  const target = targetFor(ev, facts);
  const h = await handledLine(db, ev, facts, { now });
  return { notification_id: keyOf(ev), kind: kindOf(ev), target, url: notifyUrl(target), ...h };
}
