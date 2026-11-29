/* NOTIFICATIONS OPEN STRAIGHT TO THEIR PLACE (notify-deeplink-1, owner 2026-10-11).
 *
 * Owner: "for the delivery notifications that come to the operator, or any notification that comes to the operator on
 * the app or to me, make sure that when it's clicked on, it opens up right to that section. It's very
 * clear, saying what it should say."
 *
 *   1  the service worker's click handler, with fake clients: focus an open Operator window and navigate
 *      it; open a new one when there is none; two notifications each open their OWN target; a refused
 *      navigate falls back to a message the app understands
 *   2  the service worker's push handler: each push shows its own alert; an open app is told to re-read
 *      in place, and one notification is shown, never two for the same alert (foreground)
 *   3  EVERY kind has a target, and an address the router accepts (the router's own parser, extracted
 *      from operator/operator.js and run here)
 *   4  the words: names present, no "was due to by now", no em dash, short, the one thing to do
 *   5  ROUTING CONTRACT: A opens A, B opens B, A then B one second apart stay distinct, a feed row opens
 *      its exact task; the push and the feed row are built by the same function
 *   6  duplicate suppression: one occurrence, one push; an escalation is the only second one
 *   7  foreground: the same task synced again is still one task, one card, one active alert
 *   8  the dead kinds are gone
 *
 *   node tests/backend/notify-deeplink.test.mjs
 */
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb, ins } from './_memory-db.mjs';
import { raiseMany, dischargeMany } from '../../functions/_lib/obligations.mjs';
import { syncOperatorEvents, dispatchPending, latestPushFor, eventFeed, EVENT_WORDS, PUSH } from '../../functions/_lib/operator-events.mjs';
import { writeRules, NOTIFY_KINDS } from '../../functions/_lib/notify-rules.mjs';
import { PUSH_KINDS, WORDS, notificationFor, targetFor, notifyUrl, alertStatus, kindOf, dayWords } from '../../functions/_lib/notify-target.mjs';
import { businessToday, addDays, businessMinutes } from '../../functions/_lib/business-date.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };
const today = businessToday();
const iso = (ms) => new Date(ms).toISOString();
function eastern(date, hh, mm) {
  let t = Date.parse(date + 'T12:00:00Z');
  for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000;
  return t;
}
function phones(raw) {
  const at = new Date().toISOString();
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
}
const stub = () => { const hits = []; return { hits, fetchImpl: async (url) => { hits.push(url); return { status: 201 }; } }; };

/* THE ROUTER'S OWN PARSER, taken out of operator/operator.js between its markers and run here. */
const opSrc = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
const parserSrc = opSrc.slice(opSrc.indexOf('/* DEEPLINK-PARSER-BEGIN */'), opSrc.indexOf('/* DEEPLINK-PARSER-END */'));
const parseDeepLink = new Function(parserSrc + '\n return parseDeepLink;')();
const hashOf = (url) => url.slice(url.indexOf('#'));

/* =================================================================== 1-2. THE SERVICE WORKER */
const swSrc = readFileSync(join(ROOT, 'operator/sw.js'), 'utf8');
function loadSw({ clients = [], fetchImpl, sub = { endpoint: 'https://push.test/lyle' } } = {}) {
  const listeners = {}, shown = [], opened = [];
  const self = {
    addEventListener: (n, f) => { listeners[n] = f; },
    skipWaiting() {}, clients: {
      claim() {}, matchAll: async () => clients,
      openWindow: async (u) => { opened.push(u); return { url: u }; }
    },
    registration: {
      pushManager: { getSubscription: async () => sub },
      showNotification: async (title, o) => { shown.push({ title, ...o }); }
    }
  };
  vm.runInNewContext(swSrc, { self, fetch: fetchImpl || (async () => ({ ok: false })), JSON, Promise, Date });
  const click = async (data) => {
    let closed = false, waited = null;
    listeners.notificationclick({ notification: { close() { closed = true; }, data }, waitUntil(p) { waited = p; } });
    await waited;
    return closed;
  };
  const push = async () => { let waited = null; listeners.push({ waitUntil(p) { waited = p; } }); await waited; };
  return { listeners, shown, opened, click, push };
}
const fakeClient = (url, { navigateFails = false } = {}) => {
  const c = { url, navigated: [], focused: 0, posted: [],
    navigate: async (u) => { if (navigateFails) throw new Error('refused'); c.navigated.push(u); return c; },
    focus: async () => { c.focused++; return c; }, postMessage: (m) => c.posted.push(m) };
  return c;
};
console.log('\n== 1. a tap: focus the open Operator and send it to THAT notification’s place ==');
{
  const A = { url: '/operator/#to=now&date=2026-10-12&driver=drv_a&ev=oev_a', notification_id: 'oev_a', task_id: 'late:r_a' };
  const B = { url: '/operator/#to=routes&date=2026-10-13&open=avail&ev=oev_b', notification_id: 'oev_b', task_id: 'obl:o_b' };
  const open = fakeClient('https://x.test/operator/');
  const other = fakeClient('https://x.test/somewhere-else/');
  const sw = loadSw({ clients: [other, open] });
  const closed = await sw.click(A);
  eq('an open Operator window is navigated to the tapped notification’s own address, and focused', [open.navigated, open.focused, other.navigated, closed], [[A.url], 1, [], true]);
  eq('  no second window is opened', sw.opened, []);
  const fresh = loadSw({ clients: [other] });
  await fresh.click(B);
  eq('no Operator window open: a new one is opened at the address', fresh.opened, [B.url]);
  /* Two notifications, two taps, whichever order: each opens its own place (the "newest row wins" race). */
  const w = fakeClient('https://x.test/operator/');
  const two = loadSw({ clients: [w] });
  await two.click(B); await two.click(A); await two.click(B);
  eq('three taps on two notifications open B, then A, then B (each its own)', w.navigated, [B.url, A.url, B.url]);
  const refusing = fakeClient('https://x.test/operator/', { navigateFails: true });
  const fb = loadSw({ clients: [refusing] });
  await fb.click(A);
  eq('a browser that refuses navigate() still gets there: the app is sent a message with the address, and focused',
     [refusing.posted, refusing.focused], [[{ type: 'hsf-open', url: A.url }], 1]);
  const bare = loadSw({ clients: [] });
  await bare.click(undefined);
  eq('a notification with no data opens the Operator, never nothing', bare.opened, ['/operator/']);
  /* The app reacts to a hash change while open, not only on load. */
  ok('the app listens for hashchange and for the service worker’s message',
     /addEventListener\('hashchange'/.test(opSrc) && /m\.type === 'hsf-open'/.test(opSrc) && /m\.type === 'hsf-alert'/.test(opSrc));
}

console.log('\n== 2. a push: its own alert on the lock screen; an open app re-reads in place, no second banner ==');
{
  const answers = [
    { title: 'A driver is needed tomorrow', body: 'Nobody is lined up to drive yet. Tap to see who is free.', tag: 'hsf-driver_required-2026-10-13',
      url: '/operator/#to=routes&date=2026-10-13&open=avail&ev=oev_b', notification_id: 'oev_b', task_id: 'obl:o_b', target: { screen: 'routes' } },
    { title: 'Silas hasn’t left the barn', body: 'He was due to leave at 8:33 AM. Tap to see where he is.', tag: 'hsf-route_not_started-r1',
      url: '/operator/#to=now&date=2026-10-12&driver=drv_a&ev=oev_a', notification_id: 'oev_a', task_id: 'late:r1', target: { screen: 'now' } }
  ];
  let i = 0;
  const visible = fakeClient('https://x.test/operator/');
  const sw = loadSw({ clients: [visible], fetchImpl: async () => ({ ok: true, json: async () => answers[i++] }) });
  await sw.push(); await sw.push();
  eq('two pushes show two notifications, each with its own words', sw.shown.map((n) => n.title), answers.map((a) => a.title));
  eq('  each carries its own address, alert id and task, and a tag of its own (so they stack, not replace)',
     sw.shown.map((n) => [n.data.url, n.data.notification_id, n.data.task_id, n.tag]),
     answers.map((a) => [a.url, a.notification_id, a.task_id, a.tag]));
  ok('  the two tags differ', sw.shown[0].tag !== sw.shown[1].tag);
  eq('  the open app is told an alert landed (so it re-reads TODAY in place), once per push, and shows no banner of its own',
     visible.posted.map((m) => [m.type, m.notification_id]), [['hsf-alert', 'oev_b'], ['hsf-alert', 'oev_a']]);
  eq('  one system notification per push, never two for the same alert', sw.shown.length, 2);
  const offline = loadSw({ clients: [], fetchImpl: async () => { throw new Error('no signal'); } });
  await offline.push();
  eq('no signal: the plain fallback is shown (a push that shows nothing loses the subscription)',
     [offline.shown.length, offline.shown[0].data.url, /No em/.test(offline.shown[0].body)], [1, '/operator/#today', false]);
}

/* =================================================================== 3. EVERY KIND HAS A TARGET */
console.log('\n== 3. every kind has a target, and an address the router accepts ==');
const D = addDays(today, 1);
const base = { id: 'oev_x', dedupe_key: 'dk', state_key: 'sk', delivery_date: null, summary: '', level: null, obligation_id: null };
/* [ the alert, its facts, the screen and place it must open ] */
const CASES = [
  ['DRIVER_REQUIRED', { event_type: 'DRIVER_REQUIRED', push_category: 'DRIVER_REQUIRED', source: 'OBLIGATION', subject_type: 'delivery_date', subject_id: D, delivery_date: D, obligation_id: 'obl_1' }, {}, 'routes', 'avail'],
  ['STAFFING_SHORT (feed)', { event_type: 'STAFFING_SHORT', source: 'OBLIGATION', subject_type: 'delivery_date', subject_id: D, delivery_date: D, obligation_id: 'obl_1' }, {}, 'routes', 'avail'],
  ['STAFFING_GETTING_TIGHT (feed)', { event_type: 'STAFFING_GETTING_TIGHT', source: 'OBLIGATION', subject_type: 'delivery_date', subject_id: D, delivery_date: D, obligation_id: 'obl_1' }, {}, 'routes', 'avail'],
  ['REPAIR_APPROVAL', { event_type: 'ROUTE_REPAIR_NEEDS_APPROVAL', push_category: 'REPAIR_APPROVAL', source: 'OBLIGATION', subject_type: 'delivery_date', subject_id: D, delivery_date: D, obligation_id: 'obl_2' }, {}, 'routes', 'plan'],
  ['DRIVER_DROPPED', { event_type: 'DRIVER_DROPPED_OUT', push_category: 'DRIVER_DROPPED', source: 'ROUTE', subject_type: 'route', subject_id: 'rte_1', delivery_date: D, summary: 'Silas is no longer driving — 3 deliveries still on the route' }, { driver_id: 'drv_s', driverFirst: 'Silas' }, 'routes', 'avail'],
  ['ROUTE_NOT_STARTED', { event_type: 'ROUTE_NOT_STARTED', push_category: 'ROUTE_NOT_STARTED', source: 'ROUTE_LATE', subject_type: 'route', subject_id: 'rte_1', delivery_date: today, summary: 'Silas has not left the barn — was due at 8:33 AM' }, { driver_id: 'drv_s', driverFirst: 'Silas' }, 'now', undefined],
  ['ROUTE_NO_SHOW', { event_type: 'ROUTE_NOT_STARTED', push_category: 'ROUTE_NO_SHOW', source: 'ROUTE_LATE', subject_type: 'route', subject_id: 'rte_1', delivery_date: today }, { driver_id: 'drv_s', driverFirst: 'Silas' }, 'now', undefined],
  /* release-c location: a driver whose phone is not on Always opens his card on NOW for that day. */
  ['DRIVER_LOCATION_OFF', { event_type: 'DRIVER_LOCATION_NOT_ALWAYS', push_category: 'DRIVER_LOCATION_OFF', source: 'ROUTE_LOCATION', subject_type: 'route', subject_id: 'rte_1', delivery_date: today, level: 'NOT_ALWAYS' }, { driver_id: 'drv_s', driverFirst: 'Silas' }, 'now', undefined],
  /* live-track-1: location off / no position during his route opens his red card on TODAY (TEXT him). */
  ['DRIVER_LOCATION_DENIED', { event_type: 'DRIVER_LOCATION_NOT_ALWAYS', push_category: 'DRIVER_LOCATION_DENIED', source: 'ROUTE_LOCATION', subject_type: 'route', subject_id: 'rte_1', delivery_date: today, level: 'NO_FIX' }, { driver_id: 'drv_s', driverFirst: 'Silas' }, 'today', undefined],
  /* release-c gear: a driver who has not confirmed his wheelbarrow and strap opens his card on TODAY (TEXT him). */
  ['DRIVER_GEAR_NOT_CONFIRMED', { event_type: 'DRIVER_GEAR_NOT_CONFIRMED', push_category: 'DRIVER_GEAR_NOT_CONFIRMED', source: 'ROUTE_GEAR', subject_type: 'route', subject_id: 'rte_1', delivery_date: D }, { driver_id: 'drv_s', driverFirst: 'Silas' }, 'today', undefined],
  ['PROMISE_TIGHT', { event_type: 'PROMISE_GETTING_TIGHT', push_category: 'PROMISE_TIGHT', source: 'PROMISE_RISK', subject_type: 'route_stop', subject_id: 'stp_1', delivery_date: today }, { driver_id: 'drv_s', who: 'Mr. Smith', order_id: 'ord_1' }, 'now', 'risk'],
  ['PROMISE_URGENT', { event_type: 'PROMISE_GETTING_TIGHT', push_category: 'PROMISE_URGENT', source: 'PROMISE_RISK', subject_type: 'route_stop', subject_id: 'stp_1', delivery_date: today }, { driver_id: 'drv_s', who: 'Mr. Smith', order_id: 'ord_1' }, 'now', 'risk'],
  ['PROMISE_MISS', { event_type: 'PROJECTED_PROMISE_MISS', push_category: 'PROMISE_MISS', source: 'PROMISE_RISK', subject_type: 'route_stop', subject_id: 'stp_1', delivery_date: today }, { driver_id: 'drv_s', who: 'Mr. Smith', order_id: 'ord_1' }, 'now', 'risk'],
  ['LONG_DISTANCE_UNPRICED', { event_type: 'LONG_DISTANCE_FEE_DECISION', push_category: 'LONG_DISTANCE_UNPRICED', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_f', obligation_id: 'obl_3' }, { who: 'Nancy', order_id: 'ord_f' }, 'today', 'fee'],
  ['LONG_DISTANCE_QUOTE_NEEDED', { event_type: 'LONG_DISTANCE_FEE_DECISION', push_category: 'LONG_DISTANCE_QUOTE_NEEDED', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_f', obligation_id: 'obl_3' }, { who: 'Nancy', order_id: 'ord_f' }, 'today', 'fee'],
  /* operator-release-b-3 (owner 2026-10-12): the fee alert for an order whose CONFIRMATION is still unsent opens the confirmation. */
  ['LONG_DISTANCE_QUOTE_NEEDED (confirmation unsent)', { event_type: 'LONG_DISTANCE_FEE_DECISION', push_category: 'LONG_DISTANCE_QUOTE_NEEDED', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_f', obligation_id: 'obl_3' }, { who: 'Nancy', order_id: 'ord_f', ack_unsent: true }, 'today', 'ack'],
  ['LONG_DISTANCE_NO_ANSWER', { event_type: 'LONG_DISTANCE_NO_ANSWER', push_category: 'LONG_DISTANCE_NO_ANSWER', source: 'FEE_QUOTE', subject_type: 'order', subject_id: 'ord_f', obligation_id: null }, { who: 'Nancy', order_id: 'ord_f' }, 'today', 'fee'],
  ['LONG_DISTANCE_UNMEASURED', { event_type: 'LONG_DISTANCE_FEE_DECISION', push_category: 'LONG_DISTANCE_UNMEASURED', level: 'UNMEASURED', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_f', obligation_id: 'obl_3' }, { who: 'Nancy', order_id: 'ord_f' }, 'today', 'order'],
  ['DISTANCE_NOT_MEASURED (feed)', { event_type: 'DISTANCE_NOT_MEASURED', push_category: 'LONG_DISTANCE_UNMEASURED', level: 'UNMEASURED', source: 'DISTANCE', subject_type: 'order', subject_id: 'ord_f' }, { who: 'Nancy', order_id: 'ord_f' }, 'today', 'order'],
  ['CUSTOMER_COMPLAINT', { event_type: 'CUSTOMER_COMPLAINT', push_category: 'CUSTOMER_COMPLAINT', source: 'EXCEPTION', subject_type: 'exception', subject_id: 'exc_1', delivery_date: today }, { who: 'Mr. Smith', order_id: 'ord_1', excType: 'COMPLAINT' }, 'today', 'order'],
  ['REVIEW_LOW', { event_type: 'CUSTOMER_ISSUE', push_category: 'REVIEW_LOW', source: 'OBLIGATION', subject_type: 'review_event', subject_id: 'rev_1', obligation_id: 'obl_4' }, { who: 'Nancy', obl: { type: 'REVIEW_SERVICE_FOLLOW_UP', entity_id: 'rev_1' } }, 'today', 'thank'],
  ['CUSTOMER_ISSUE_OPEN', { event_type: 'CUSTOMER_ISSUE', push_category: 'CUSTOMER_ISSUE_OPEN', source: 'RECOVERY', subject_type: 'service_recovery', subject_id: 'rec_1' }, { who: 'Mr. Smith' }, 'today', 'recovery'],
  /* security-1: a driver phone waiting for approval opens TODAY, where its card has APPROVE and Deny. */
  ['DRIVER_PHONE_APPROVAL', { event_type: 'DRIVER_PHONE_NEEDS_APPROVAL', push_category: 'DRIVER_PHONE_APPROVAL', source: 'PAIR', subject_type: 'driver_pair_request', subject_id: 'dpr_1', summary: 'New phone for Sam: waiting for approval' }, {}, 'today', undefined],
  ['REORDER_DUE', { event_type: 'REORDER_DUE', push_category: 'REORDER_DUE', source: 'REORDER', subject_type: 'reorder_day', subject_id: today, summary: '3 past customers are due for a reorder text', count: 3 }, {}, 'messages', 'reorder'],
  ['DAY_AFTER_READY', { event_type: 'DAY_AFTER_READY', push_category: 'DAY_AFTER_READY', source: 'DAY_AFTER', subject_type: 'queue', subject_id: today, summary: '6 customer follow-ups are ready', count: 6 }, {}, 'today', 'dayafter'],
  ['PAYMENT_MISMATCH', { event_type: 'PAYMENT_MISMATCH', push_category: 'PAYMENT_MISMATCH', source: 'EXCEPTION', subject_type: 'exception', subject_id: 'exc_2', delivery_date: today }, { who: 'Mr. Smith', order_id: 'ord_1' }, 'money', undefined],
  ['SYSTEM_FAILURE', { event_type: 'SYSTEM_FAILURE', push_category: 'SYSTEM_FAILURE', source: 'OBLIGATION', subject_type: 'source', subject_id: 'ORDER_SYNC', obligation_id: 'obl_5' }, {}, 'more', 'sources'],
  ['COMMITTED_DRIVER_CHANGED', { event_type: 'COMMITTED_DRIVER_CHANGED', push_category: 'COMMITTED_DRIVER_CHANGED', source: 'OBLIGATION', subject_type: 'driver_day', subject_id: D + '|drv_s', delivery_date: D, obligation_id: 'obl_6' }, { driver_id: 'drv_s', driverFirst: 'Silas' }, 'routes', 'outreach'],
  /* feed-only kinds */
  /* new-order-push-1 (2026-11-02): a new order is a push now, Lyle's only one; it opens the confirmation, ready to send. */
  ['NEW_ORDER', { event_type: 'NEW_ORDER', push_category: 'NEW_ORDER', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_n', obligation_id: 'obl_7' }, { order_id: 'ord_n', who: 'Mr. Pensworth', packageWords: 'a Sophomore' }, 'today', 'ack'],
  ['NEW_ORDER (from the order, before TODAY raised it)', { event_type: 'NEW_ORDER', push_category: 'NEW_ORDER', source: 'ORDER', subject_type: 'order', subject_id: 'ord_n' }, { order_id: 'ord_n' }, 'today', 'ack'],
  ['NEW_ORDER (no package picked)', { event_type: 'NEW_ORDER', push_category: 'NEW_ORDER', source: 'ORDER', subject_type: 'order', subject_id: 'ord_n' }, { order_id: 'ord_n', noPackage: true }, 'orders', 'order'],
  ['DRIVER_AVAILABILITY_CHANGED (feed)', { event_type: 'DRIVER_AVAILABILITY_CHANGED', source: 'AVAILABILITY', subject_type: 'driver', subject_id: 'drv_s', delivery_date: D }, { driver_id: 'drv_s' }, 'routes', 'avail'],
  ['ROUTE_REPAIR_APPLIED (feed)', { event_type: 'ROUTE_REPAIR_APPLIED', source: 'REPAIR', subject_type: 'delivery_date', subject_id: D, delivery_date: D }, {}, 'routes', 'plan'],
  ['ROUTE_NEEDS_APPROVAL (feed)', { event_type: 'ROUTE_NEEDS_APPROVAL', source: 'OBLIGATION', subject_type: 'route', subject_id: 'rte_1', delivery_date: D, obligation_id: 'obl_8' }, {}, 'routes', 'plan'],
  ['TRUCK_CAPACITY_ISSUE (feed)', { event_type: 'TRUCK_CAPACITY_ISSUE', source: 'OBLIGATION', subject_type: 'truck', subject_id: 'trk_1', obligation_id: 'obl_9' }, {}, 'today', undefined],
  ['TRUCK_INFO_NEEDED (feed)', { event_type: 'TRUCK_INFO_NEEDED', source: 'OBLIGATION', subject_type: 'truck', subject_id: 'trk_1', obligation_id: 'obl_9' }, {}, 'today', undefined],
  ['BUSINESS_CASH_OUTSTANDING (feed)', { event_type: 'BUSINESS_CASH_OUTSTANDING', source: 'CUSTODY', subject_type: 'driver', subject_id: 'drv_s', delivery_date: today }, {}, 'money', 'cash'],
  ['PRIOR_DAY_REVIEW_DUE (feed)', { event_type: 'PRIOR_DAY_REVIEW_DUE', source: 'OBLIGATION', subject_type: 'delivery_date', subject_id: today, delivery_date: today, obligation_id: 'obl_10' }, {}, 'today', 'dayreview'],
  ['DRIVER_CORRECTION_PROPOSED (feed)', { event_type: 'DRIVER_CORRECTION_PROPOSED', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_c', obligation_id: 'obl_11' }, { order_id: 'ord_c' }, 'orders', 'order'],
  ['PAYMENT_TO_VERIFY (feed)', { event_type: 'PAYMENT_TO_VERIFY', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_p', obligation_id: 'obl_12' }, {}, 'money', undefined],
  ['UNPAID_DELIVERY (feed)', { event_type: 'UNPAID_DELIVERY', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_p', obligation_id: 'obl_13' }, {}, 'money', undefined],
  ['FOLLOW_UPS_WAITING (feed)', { event_type: 'FOLLOW_UPS_WAITING', source: 'OBLIGATION', subject_type: 'order', subject_id: 'ord_q', obligation_id: 'obl_14' }, {}, 'messages', undefined],
  ['DRIVER_OUTREACH_NEEDED (feed)', { event_type: 'DRIVER_OUTREACH_NEEDED', source: 'OBLIGATION', subject_type: 'delivery_date', subject_id: D, delivery_date: D, obligation_id: 'obl_15' }, {}, 'routes', 'outreach'],
  ['COMMITTED_SHIFT_AT_RISK (feed)', { event_type: 'COMMITTED_SHIFT_AT_RISK', source: 'OBLIGATION', subject_type: 'driver_day', subject_id: D + '|drv_s', delivery_date: D, obligation_id: 'obl_16' }, {}, 'routes', 'outreach'],
  ['WORK_OFFER_SENT (feed)', { event_type: 'WORK_OFFER_SENT', source: 'OUTREACH', subject_type: 'driver', subject_id: 'drv_s', delivery_date: D }, {}, 'routes', 'outreach'],
  ['DRIVER_CONFIRMED (feed)', { event_type: 'DRIVER_CONFIRMED', source: 'OUTREACH', subject_type: 'driver', subject_id: 'drv_s', delivery_date: D }, {}, 'routes', 'outreach'],
  ['DRIVER_DECLINED (feed)', { event_type: 'DRIVER_DECLINED', source: 'OUTREACH', subject_type: 'driver', subject_id: 'drv_s', delivery_date: D }, {}, 'routes', 'outreach'],
  ['SOFT_AVAILABILITY_RECEIVED (feed)', { event_type: 'SOFT_AVAILABILITY_RECEIVED', source: 'OUTREACH', subject_type: 'driver', subject_id: 'drv_s', delivery_date: D }, {}, 'routes', 'outreach'],
  ['PLANNER_FAILURE (feed)', { event_type: 'PLANNER_FAILURE', source: 'SYSTEM', subject_type: 'delivery_date', subject_id: D, delivery_date: D }, {}, 'routes', 'plan']
];
{
  const pushKindsCovered = new Set(CASES.map((c) => c[0]));
  ok('every push kind is in the table below', PUSH_KINDS.every((k) => pushKindsCovered.has(k)), PUSH_KINDS.filter((k) => !pushKindsCovered.has(k)));
  const feedTypes = new Set(CASES.map((c) => c[1].event_type));
  ok('  and every feed event type the app can show is too', Object.keys(EVENT_WORDS).every((t) => feedTypes.has(t) || ['ROUTE_NOT_STARTED', 'CUSTOMER_COMPLAINT'].includes(t) || feedTypes.has(t)),
     Object.keys(EVENT_WORDS).filter((t) => !feedTypes.has(t)));
  for (const [label, ev, facts, screen, place] of CASES) {
    const e = { ...base, ...ev };
    const t = targetFor(e, { today, ...facts });
    const url = notifyUrl(t);
    const parsed = parseDeepLink(hashOf(url));
    ok(label + ': opens ' + screen + (place ? ' / ' + place : ''), t.screen === screen && t.open === place && !!parsed && parsed.screen === screen && parsed.open === place, { t, url, parsed });
    ok('  the router accepts every part of the address (nothing dropped)',
       !!parsed && ['date', 'order_id', 'driver_id', 'stop_id', 'item_id', 'card_key', 'task_id', 'notification_id', 'open']
         .every((k) => (t[k] || undefined) === (parsed[k] || undefined)), { t, parsed });
    ok('  it carries its own alert id and a target type', t.notification_id === 'oev_x' && !!t.target_type && !!t.target_entity_id, t);
  }
  /* The kinds that need data say so: no driver, no order -> the screen that holds it, never a dead end. */
  const noDriver = targetFor({ ...base, event_type: 'ROUTE_NOT_STARTED', source: 'ROUTE_LATE', subject_type: 'route', subject_id: 'rte_9', delivery_date: today }, { today });
  eq('a late driver we cannot name opens TODAY at the card, not nowhere', [noDriver.screen, noDriver.card_key], ['today', 'late:rte_9']);
  const noDay = targetFor({ ...base, event_type: 'DRIVER_REQUIRED', source: 'OBLIGATION', subject_type: 'delivery_date', subject_id: 'x', obligation_id: 'obl_1' }, { today });
  eq('  a driver-needed alert with no day opens TODAY', noDay.screen, 'today');
  /* The parser refuses garbage rather than guessing. */
  eq('the router ignores an unknown screen, an unknown place and an id with markup',
     [parseDeepLink('#to=nowhere'), parseDeepLink('#to=today&open=evil'), parseDeepLink('#to=now&driver=' + encodeURIComponent('<b>'))],
     [null, { screen: 'today' }, { screen: 'now' }]);
  eq('  and still reads the old address shapes as no new-style target (the legacy path handles them)',
     [parseDeepLink('#card=obl%3Aobl_1&open=today'), parseDeepLink('#reorders'), parseDeepLink('#day:2026-10-10')], [null, null, null]);
}

/* =================================================================== 4. THE WORDS */
console.log('\n== 4. the words: what happened, to whom, the one thing to do ==');
{
  const w = (kind, ev, facts) => notificationFor({ ...base, push_category: kind, event_type: kind, subject_id: 's1', ...ev }, { today, ...facts });
  const late = w('ROUTE_NOT_STARTED', { source: 'ROUTE_LATE', summary: 'Silas has not left the barn — was due at 8:33 AM', delivery_date: today }, { driverFirst: 'Silas' });
  eq('a driver who has not left (the owner’s own example)', [late.title, late.body],
     ['Silas hasn’t left the barn', 'He was due to leave at 8:33 AM. Tap to see where he is.']);
  const noshow = w('ROUTE_NO_SHOW', { source: 'ROUTE_LATE', delivery_date: today }, { driverFirst: 'Warrick' });
  eq('  a no-show has a referent for "call"', [noshow.title, noshow.body],
     ['Warrick hasn’t started his route', 'It is 45 minutes past the planned start. Tap to call Warrick.']);
  const dropped = w('DRIVER_DROPPED', { source: 'ROUTE', delivery_date: D, summary: 'Silas is no longer driving Sat — 3 deliveries still on the route' }, { driverFirst: 'Silas' });
  ok('  a dropped driver names the driver AND the day', /^Silas dropped out for /.test(dropped.title) && dropped.title.indexOf(dayWords(D, today)) !== -1, dropped);
  eq('    and how many deliveries need him replaced', dropped.body, '3 deliveries still need a driver. Tap to find one.');
  const smith = w('PROMISE_MISS', { source: 'PROMISE_RISK' }, { who: 'Mr. Smith' });
  eq('a customer with a RECORDED title is Mr. Smith', smith.title, 'Mr. Smith’s delivery will be late');
  const nancy = w('PROMISE_TIGHT', { source: 'PROMISE_RISK' }, { who: 'Nancy' });
  eq('  one with none on file is the first name, never a guess', nancy.title, 'Nancy’s delivery is getting tight');
  const unknown = w('LONG_DISTANCE_QUOTE_NEEDED', { source: 'FEE_QUOTE' }, {});
  eq('  a customer HSF cannot name is "A customer", never a made-up name', unknown.title, 'Fee needed: A customer\u2019s order');
  const low = w('REVIEW_LOW', { source: 'OBLIGATION' }, { who: 'Nancy' });
  eq('a low review has its own words, not "reported a problem"', [low.title, low.body], ['Nancy left a low review', 'Tap to read it and text them back.']);
  const comp = w('CUSTOMER_COMPLAINT', { source: 'EXCEPTION' }, { who: 'Mr. Smith', excType: 'COMPLAINT' });
  eq('  and a complaint from a delivery says so', comp.title, 'Mr. Smith reported a problem');
  const dmg = w('CUSTOMER_COMPLAINT', { source: 'EXCEPTION' }, { who: 'Mr. Smith', excType: 'DAMAGE' });
  eq('  damage is damage', dmg.title, 'Mr. Smith reported damage');
  eq('the day-after morning push is the count', w('DAY_AFTER_READY', { source: 'DAY_AFTER', summary: '6 customer follow-ups are ready', count: 6 }, {}).title, '6 customer follow-ups are ready');
  eq('  and one customer reads naturally', w('DAY_AFTER_READY', { source: 'DAY_AFTER', summary: '1 customer follow-up is ready', count: 1 }, {}).title, '1 customer follow-up is ready');
  eq('a customer who has an issue is named', w('CUSTOMER_ISSUE_OPEN', { source: 'RECOVERY' }, { who: 'Mr. Smith' }).title, 'Mr. Smith has an issue');

  /* Every push kind, with a driver and a customer in hand. */
  const facts = { driverFirst: 'Silas', who: 'Mr. Smith' };
  const all = PUSH_KINDS.map((k) => [k, w(k, { source: 'X', summary: '3 deliveries; 6 customer follow-ups; was due at 8:33 AM', count: 3, delivery_date: D }, facts)]);
  ok('every kind has a title and a body', all.every(([, n]) => n && n.title && n.body), all.filter(([, n]) => !n || !n.title).map((x) => x[0]));
  ok('  no em dash anywhere (title, body)', all.every(([, n]) => !/—/.test(n.title + n.body)), all.filter(([, n]) => /—/.test(n.title + n.body)).map((x) => x[0]));
  ok('  the old unclear words are gone ("was due to by now", "Call them", "Open TODAY", "HSF:")',
     all.every(([, n]) => !/was due to by now|Call them|Open TODAY|Open ORDERS|^HSF:/.test(n.title + ' ' + n.body)));
  ok('  a lock screen: titles at most 48 characters, bodies at most 90, with real names', all.every(([, n]) => n.title.length <= 48 && n.body.length <= 90),
     all.filter(([, n]) => n.title.length > 48 || n.body.length > 90).map(([k, n]) => [k, n.title.length, n.body.length]));
  ok('  no jargon: none of the internal names, ids or the word "obligation"', all.every(([, n]) => !/obligation|exception|_|route_stop|card|dedupe/i.test(n.title + n.body)));
  ok('  the body always says the one thing to do ("Tap to ...")', all.every(([, n]) => /Tap to /.test(n.body)));
  ok('  a driver kind names the driver; a customer kind names the customer',
     ['ROUTE_NOT_STARTED', 'ROUTE_NO_SHOW', 'DRIVER_DROPPED', 'COMMITTED_DRIVER_CHANGED'].every((k) => all.find((x) => x[0] === k)[1].title.startsWith('Silas')) &&
     ['PROMISE_TIGHT', 'PROMISE_URGENT', 'PROMISE_MISS', 'CUSTOMER_COMPLAINT', 'REVIEW_LOW', 'CUSTOMER_ISSUE_OPEN', 'LONG_DISTANCE_UNPRICED', 'LONG_DISTANCE_QUOTE_NEEDED', 'LONG_DISTANCE_NO_ANSWER', 'PAYMENT_MISMATCH']
       .every((k) => /Mr\. Smith/.test(all.find((x) => x[0] === k)[1].title)));
  eq('the days are words a person says', [dayWords(today, today), dayWords(D, today), dayWords(addDays(today, 5), today).length > 5], ['today', 'tomorrow', true]);
  const hlp = opSrc.slice(opSrc.indexOf('The notification says what happened'), opSrc.indexOf('The notification says what happened') + 1400)
    .replace(/'\s*\+\s*'/g, '').replace(/\s+/g, ' ');
  ok('the "This phone" help text is true: names the driver or customer, never a number/address/amount, and says a tap opens the place',
     /who it is about/.test(hlp) && /first name/.test(hlp) && /never a phone number, an address or an amount/.test(hlp) && /opens right to the place/.test(hlp) && /says who and when/.test(hlp), hlp.slice(0, 700));
  ok('  and the old help text ("No customer name", "was due to by now") is gone', !/No customer\s+name|was due to by now/.test(opSrc));
}

/* =================================================================== 5. THE ROUTING CONTRACT */
console.log('\n== 5. routing contract: A opens A, B opens B, one second apart; a feed row opens its exact task ==');
const NOWMS = Date.now();
let raw, db;
{
  ({ raw, db } = freshDb());
  phones(raw);
  await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
  const dayA = addDays(today, 1), dayB = addDays(today, 2);
  await raiseMany(db, [
    { type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: dayA, urgency: 'HIGH', summary: 'STAFFING SHORT' },
    { type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: dayB, urgency: 'HIGH', summary: 'STAFFING SHORT' }
  ]);
  const t0 = new Date().toISOString();
  await syncOperatorEvents(db, ENV, { now: t0, today, throttle: false, push: false });
  /* Two alerts pushed one second apart (A at T, B at T+1s). */
  const rows = raw.prepare(`SELECT id, state_key FROM operator_events WHERE push_category = 'DRIVER_REQUIRED' ORDER BY state_key`).all();
  const [rowA, rowB] = rows;
  raw.prepare(`UPDATE operator_events SET occurred_at = ? WHERE id = ?`).run(iso(NOWMS - 1000), rowA.id);
  raw.prepare(`UPDATE operator_events SET occurred_at = ? WHERE id = ?`).run(iso(NOWMS), rowB.id);
  const s = stub();
  const sent = await dispatchPending(db, ENV, { now: iso(NOWMS + 100), fetchImpl: s.fetchImpl });
  eq('both alerts were pushed to Bray (staffing is his: owner rule 2026-10-11)', [sent.length, s.hits.filter((u) => /bray$/.test(u)).length], [2, 2]);
  /* Push order is by pushed_at; make them one second apart exactly. */
  raw.prepare(`UPDATE operator_events SET pushed_at = ? WHERE id = ?`).run(iso(NOWMS - 900), rowA.id);
  raw.prepare(`UPDATE operator_events SET pushed_at = ? WHERE id = ?`).run(iso(NOWMS + 100), rowB.id);
  raw.prepare(`UPDATE operator_settings SET value_json = '"2020-01-01T00:00:00.000Z"' WHERE key = 'push_claim_epoch'`).run();
  const first = await latestPushFor(db, 'https://push.test/bray', { now: NOWMS + 200 });
  const second = await latestPushFor(db, 'https://push.test/bray', { now: NOWMS + 200 });
  const third = await latestPushFor(db, 'https://push.test/bray', { now: NOWMS + 200 });
  ok('the phone’s first fetch is alert A (oldest first), its second is alert B, its third is nothing',
     first.notification_id === rowA.id && second.notification_id === rowB.id && third === null, [first && first.notification_id, second && second.notification_id, rowA.id, rowB.id]);
  const pa = parseDeepLink(hashOf(first.url)), pb = parseDeepLink(hashOf(second.url));
  eq('A opens A’s day, B opens B’s day: distinct places, distinct alerts', [pa.date, pb.date, pa.notification_id === rowA.id, pb.notification_id === rowB.id, first.url !== second.url],
     [dayA, dayB, true, true, true]);
  ok('  and each carries its own task (the staffing obligation for its own day)', pa.task_id !== pb.task_id && /^obl:/.test(pa.task_id) && /^obl:/.test(pb.task_id), [pa.task_id, pb.task_id]);
  /* Jittered: B fetched before A would be handed A to the first fetch, B to the second: the PAIR (words + place) is always one alert. */
  ok('  words and place always belong to the same alert (the day a person reads is the day the tap opens)',
     first.title.indexOf(dayWords(dayA, today)) !== -1 && second.title.indexOf(dayWords(dayB, today)) !== -1 &&
     pa.date === dayA && pb.date === dayB, [first.title, second.title]);
  /* A SECOND phone of the same person gets its own copy of the line. */
  const other = await latestPushFor(db, 'https://push.test/lyle', { now: NOWMS + 200 });
  eq('Lyle’s phone is told nothing about Bray’s alerts (staffing is Bray’s; owner rule 2026-10-11)', other, null);

  /* THE FEED ROW OPENS ITS EXACT TASK, by the same builder. */
  const feed = await eventFeed(db, { identity: 'BRAY' });
  const fa = feed.find((r) => r.id === rowA.id), fb = feed.find((r) => r.id === rowB.id);
  eq('the feed row of A has the very address its push has', [fa.url, fb.url], [first.url, second.url]);
  eq('  and the routing contract: notification_id is the row id, task_id the obligation, a target type and entity',
     [fa.notification_id === rowA.id, /^obl:/.test(fa.task_id), fa.target.target_type, fa.target.target_entity_id], [true, true, 'delivery_date', dayA]);
  const todayBody = await (await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' }, params: {}, waitUntil: () => {} })).json();
  const keysA = (todayBody.needs_you || []).flatMap((n) => n.card_keys || []);
  ok('  and that task is the TODAY card (the notification is a doorway into the canonical work, not a second copy)',
     keysA.includes(fa.task_id) && keysA.includes(fb.task_id), keysA);
  const st = await alertStatus(db, rowA.id);
  eq('the alert endpoint answers for THAT alert by its id: still open, same address', [st.open, st.url === first.url, st.notification_id], [true, true, rowA.id]);
  eq('  an unknown id is nothing, not somebody else’s alert', await alertStatus(db, 'oev_nope'), null);
}

console.log('\n== 5b. REORDER_DUE is in BOTH feeds, and whoever acts first clears it for both ==');
{
  const { raw: r, db: d } = freshDb();
  phones(r);
  await writeRules(d, { quiet: { on: false } }, { actor: 'TEST' });
  ins(r, 'operator_events', { id: 'oev_rr', event_type: 'REORDER_DUE', severity: 'ATTENTION', action_required: 1, occurred_at: new Date().toISOString(), subject_type: 'reorder_day',
    subject_id: today, owner: 'OPERATOR', summary: '3 past customers are due for a reorder text', open_screen: 'reorders', state_key: 'REORDER_DUE:' + today,
    dedupe_key: 'REORDER_DUE:' + today + '#DUE', level: 'DUE', source: 'REORDER', push_category: 'REORDER_DUE', created_at: new Date().toISOString() });
  const j = (await eventFeed(d, { identity: 'OPERATOR' })).filter((e) => e.event_type === 'REORDER_DUE');
  const b = (await eventFeed(d, { identity: 'BRAY' })).filter((e) => e.event_type === 'REORDER_DUE');
  eq('the reorder reminder is in Lyle\u2019s feed AND in Bray\u2019s, the same row, the same address', [j.length, b.length, j[0].url === b[0].url, j[0].id === b[0].id], [1, 1, true, true]);
  eq('  and opens Customer messages at the reorder rows', [b[0].target.screen, b[0].target.open, b[0].task_id], ['messages', 'reorder', 'queue:reorders']);
  const anyOther = (await eventFeed(d, { identity: 'BRAY' })).filter((e) => e.owner === 'OPERATOR' && e.event_type !== 'REORDER_DUE');
  eq('  and it is the only Lyle-owned kind that crosses over', anyOther.length, 0);
  eq('while customers are due, the tap is open for both', [(await alertStatus(d, 'oev_rr')).open], [true]);
  ins(r, 'reorder_opportunities', { id: 'rro_x', phone_key: '4045550100', season: '2026', evidence: 'x', state: 'SENT_MANUALLY', sent_at: new Date().toISOString(), sent_by: 'BRAY',
    policy_json: '{}', data_mode: 'PRODUCTION', created_at: new Date().toISOString(), updated_at: new Date().toISOString() });
  const st = await alertStatus(d, 'oev_rr');
  ok('  once Bray handles the last one, Lyle\u2019s tap says so: who and when', st.open === false && /^Already handled: every reorder text was sent or skipped by Bray at /.test(st.line), st);
}

/* =================================================================== 6. DUPLICATE SUPPRESSION */
console.log('\n== 6. duplicate suppression: one occurrence, one push ==');
{
  const { raw: r, db: d } = freshDb();
  phones(r);
  await writeRules(d, { quiet: { on: false } }, { actor: 'TEST' });
  const day = addDays(today, 1);
  await raiseMany(d, [{ type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: day, urgency: 'HIGH', summary: 'STAFFING SHORT' }]);
  const s = stub();
  for (let i = 0; i < 4; i++) {
    await syncOperatorEvents(d, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
    await dispatchPending(d, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl });
  }
  eq('the same occurrence, synced and dispatched four times: ONE push', s.hits.length, 1);
  /* It clears, and comes back: the same row reopens, and does not buzz again. */
  await dischargeMany(d, [{ type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: day, evidence: 'STAFFING_ENOUGH' }]);
  await syncOperatorEvents(d, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  await raiseMany(d, [{ type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: day, urgency: 'HIGH', summary: 'STAFFING SHORT' }]);
  await syncOperatorEvents(d, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  await dispatchPending(d, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl });
  eq('  the same occurrence clearing and coming back: still one push, one active alert',
     [s.hits.length, r.prepare(`SELECT COUNT(*) AS n FROM operator_events WHERE state_key = ? AND resolved_at IS NULL`).get('STAFFING:' + day).n], [1, 1]);
  eq('  the ledger holds exactly one delivered row for it', r.prepare(`SELECT COUNT(*) AS n FROM notification_sends WHERE delivered > 0`).get().n, 1);
  /* A different occurrence (another day) is its own alert. */
  await raiseMany(d, [{ type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: addDays(today, 2), urgency: 'HIGH', summary: 'STAFFING SHORT' }]);
  await syncOperatorEvents(d, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  await dispatchPending(d, ENV, { now: new Date().toISOString(), fetchImpl: s.fetchImpl });
  eq('  a DIFFERENT day is a different occurrence: its own push', s.hits.length, 2);
  eq('  and only one ACTIVE alert per occurrence (never a stack of the same one)',
     r.prepare(`SELECT state_key, COUNT(*) AS n FROM operator_events WHERE resolved_at IS NULL GROUP BY state_key HAVING n > 1`).all(), []);
}

/* =================================================================== 7. FOREGROUND */
console.log('\n== 7. foreground: the canonical task updates in place, never a duplicate ==');
{
  const { raw: r, db: d } = freshDb();
  phones(r);
  const day = addDays(today, 1);
  await raiseMany(d, [{ type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: day, urgency: 'HIGH', summary: 'STAFFING SHORT' }]);
  const readToday = async () => (await (await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }),
    env: { HSF_DB: d, HSF_OPERATOR_TOKEN: 't' }, params: {}, waitUntil: () => {} })).json());
  const obl = () => r.prepare(`SELECT id FROM operator_obligations WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).all().map((x) => x.id);
  const b1 = await readToday();
  const key = 'obl:' + obl()[0];
  const n1 = (b1.needs_you || []).filter((n) => (n.card_keys || []).includes(key)).length;
  // The alert "lands" while the app is open: the server syncs its feed, the app re-reads TODAY.
  await syncOperatorEvents(d, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  await syncOperatorEvents(d, ENV, { now: new Date().toISOString(), today, throttle: false, push: false });
  const b2 = await readToday();
  const n2 = (b2.needs_you || []).filter((n) => (n.card_keys || []).includes(key)).length;
  eq('an alert landing while the app is open: still ONE obligation and ONE card for the task', [obl().length, n1, n2], [1, 1, 1]);
  eq('  and one active alert row for it', r.prepare(`SELECT COUNT(*) AS n FROM operator_events WHERE obligation_id = ? AND resolved_at IS NULL`).get(obl()[0]).n, 1);
  ok('  the app’s own handler re-reads in place and adds no card or banner of its own',
     /function refreshForAlert\(\)/.test(opSrc) && /renderToday\(\{ quiet: true \}\)/.test(opSrc.slice(opSrc.indexOf('function refreshForAlert()'), opSrc.indexOf('function refreshForAlert()') + 500)) &&
     !/toast\([^)]*hsf-alert/.test(opSrc));
}

/* =================================================================== 8. THE DEAD KINDS */
console.log('\n== 8. the dead kinds are gone ==');
{
  for (const k of ['DRIVER_TRUCK_CHANGE', 'DRIVER_NEEDS_TRUCK']) {
    ok(k + ' is not a notification kind, a push, a rule, a phone category or a feed word',
       !PUSH[k] && !PUSH_KINDS.includes(k) && !NOTIFY_KINDS.some((x) => x.category === k) && !EVENT_WORDS[k] &&
       !new RegExp("'" + k + "'").test(readFileSync(join(ROOT, 'functions/api/operator/push-subscription.js'), 'utf8')));
  }
  eq('a low review is its own kind, split out of CUSTOMER_COMPLAINT, owned by Lyle (lyle-texts-1: he answers customers)',
     [kindOf({ push_category: 'REVIEW_LOW' }), kindOf({ push_category: 'CUSTOMER_COMPLAINT', event_type: 'CUSTOMER_ISSUE' }), kindOf({ push_category: 'CUSTOMER_COMPLAINT', event_type: 'CUSTOMER_COMPLAINT' }),
      NOTIFY_KINDS.find((k) => k.category === 'REVIEW_LOW').owner], ['REVIEW_LOW', 'REVIEW_LOW', 'CUSTOMER_COMPLAINT', 'OPERATOR']);
  const { normalizeRules } = await import('../../functions/_lib/notify-rules.mjs');
  const inherited = normalizeRules({ kinds: { CUSTOMER_COMPLAINT: { on: false } } });
  eq('  a rule saved for CUSTOMER_COMPLAINT before the split still governs low reviews', [inherited.kinds.CUSTOMER_COMPLAINT.on, inherited.kinds.REVIEW_LOW.on], [false, false]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
