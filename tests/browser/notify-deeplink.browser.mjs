/* EVERY ALERT OPENS STRAIGHT TO ITS PLACE, IN A REAL BROWSER (notify-deeplink-1, owner 2026-10-11).
 *
 * "...make sure that when it's clicked on, it opens up right to that section. It's very clear."
 *
 * For each kind of alert, the address its push (and its "What changed" row) carries is built from a REAL
 * event on the dev server's own database, then the real Operator app is started at that address, twice:
 *
 *   FRESH     the app is not open: a cold load at the address (a tap with the app closed)
 *   OPEN      the app is already open on TODAY and the address arrives as a hash change (the
 *             service worker's client.navigate() on an app that is open)
 *
 * at 390 px and at 320 px wide, and the right place must be on screen: the driver on NOW with a CALL
 * button; the day at the section that fixes it; the text-the-customer sheet with the finished text; the
 * fee sheet; the order; the review; the make-up case; the reorder texts; the day-after queue at the first
 * ranked customer; the money screen; the order sources; the drivers sheet. Then the same alerts after
 * somebody handled them: the place opens and ONE plain line says who and when (never the old "not on your
 * TODAY" toast).
 *
 * The data are real rows (an approved route, a late driver, a complaint, a far order, a review, a make-up
 * case, deliveries done yesterday), written with the server's own libraries into the dev database and
 * removed again at the end. The ONE stubbed answer is the live forecast: a promise at risk needs a
 * moving truck, so the Fetch domain adds that one card to TODAY's answer for that one case.
 *
 *   node tests/browser/notify-deeplink.browser.mjs        (API=http://127.0.0.1:8788)
 */
import { DatabaseSync } from 'node:sqlite';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { ins, d1Over } from '../backend/_memory-db.mjs';
import { raiseMany } from '../../functions/_lib/obligations.mjs';
import { quoteOrder, raiseDistanceObligations } from '../../functions/api/operator/distance.js';
import { syncOperatorEvents, eventFeed } from '../../functions/_lib/operator-events.mjs';
import { businessToday, addDays, businessMinutes, dayOfWeek } from '../../functions/_lib/business-date.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const call = async (path, { method, body, token = ADMIN } = {}) => {
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const DB_FILE = (() => {
  try {
    return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
if (!DB_FILE) { console.log('\nNOT RUN — cannot find the dev database'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const raw = new DatabaseSync(DB_FILE);
raw.exec('PRAGMA busy_timeout = 15000');
const db = d1Over(raw);

const RUN = 'zzdl' + String(Date.now()).slice(-5);
const today = businessToday();
const D1 = addDays(today, 1);
/* THE DAY THE STAFFING ALERTS ARE ABOUT, two or more days out and never a Friday, Saturday or Sunday.
   It used to be today + 2, which on a Thursday is the dev seed's Saturday: a driver already says YES
   there, the day counts as covered, and the confirmed-driver-changed alert closes itself as DAY_COVERED
   (correct product behaviour), so the deep link landed on "Already handled". 10/22 gate. */
let D2 = addDays(today, 2);
while ([0, 5, 6].includes(dayOfWeek(D2))) D2 = addDays(D2, 1);
const NOW = new Date().toISOString();
const nowMin = businessMinutes();
const lateOk = nowMin >= 25;                       // a driver cannot be 25 minutes late before 12:25 AM
const q = (id) => `${RUN}_${id}`;
let extraObligation = null;

/* ------------------------------------------------------------------ the fixtures */
const person = (id, name, extra = {}) => ins(raw, 'drivers', { id: q(id), display_name: name, phone: '(555) 010-4242', active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: NOW, updated_at: NOW, ...extra });
const order = (id, name, date, extra = {}) => ins(raw, 'orders', { id: q(id), canonical_key: 'k_' + q(id), customer_name: name, phone: '(555) 010-0177', address: '12 Fixture Rd, Cumming, GA 30040',
  package: 'JUNIOR', service: 'STACKED', order_status: 'ASSIGNED', requested_date: date, planned_date: date, amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW, ...extra });
const hh = (m) => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');

person('silas', 'Silas Browsertest');
order('o1', 'Nancy Fields', today);
ins(raw, 'order_items', { id: q('o1i'), order_id: q('o1'), package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
ins(raw, 'routes', { id: q('r1'), route_date: today, driver_id: q('silas'), status: 'APPROVED', version: 1, created_at: NOW, updated_at: NOW,
  planned_schedule_json: JSON.stringify({ starts_at_barn: '08:00', load_segments: [{ segment: 1, leaves_barn: hh(Math.max(0, nowMin - 25)) }] }) });
ins(raw, 'route_stops', { id: q('s1'), route_id: q('r1'), order_id: q('o1'), stop_sequence: 1, load_index: 1, status: 'PENDING', created_at: NOW, updated_at: NOW });
ins(raw, 'driver_availability', { id: q('av1'), driver_id: q('silas'), delivery_date: today, response: 'YES', created_at: NOW, updated_at: NOW });
/* a problem a driver reported, and a payment that does not match */
ins(raw, 'exceptions', { id: q('xc'), route_stop_id: q('s1'), order_id: q('o1'), severity: 'CRITICAL', type: 'COMPLAINT', message: 'fixture', resolved: 0, created_at: NOW });
ins(raw, 'exceptions', { id: q('xp'), route_stop_id: q('s1'), order_id: q('o1'), severity: 'WARN', type: 'PAYMENT_MISMATCH', message: 'fixture', resolved: 0, created_at: NOW });
/* a driver who dropped out of tomorrow, with a delivery still on the route */
person('drop', 'Warrick Dropout');
order('o2', 'Dave Brown', D1);
ins(raw, 'routes', { id: q('r2'), route_date: D1, driver_id: q('drop'), status: 'APPROVED', version: 1, created_at: NOW, updated_at: NOW });
ins(raw, 'route_stops', { id: q('s2'), route_id: q('r2'), order_id: q('o2'), stop_sequence: 1, load_index: 1, status: 'PENDING', created_at: NOW, updated_at: NOW });
ins(raw, 'driver_availability', { id: q('av2'), driver_id: q('drop'), delivery_date: D1, response: 'NO', created_at: NOW, updated_at: NOW });
/* a long-distance customer, measured at 51 minutes, with the fee text not sent yet */
order('far', 'Colin Fixture', addDays(today, 3), { order_status: 'ACKNOWLEDGED', title: 'Mr.' });
ins(raw, 'order_items', { id: q('fari'), order_id: q('far'), package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
await quoteOrder({}, db, raw.prepare('SELECT * FROM orders WHERE id = ?').get(q('far')), { statedRoad: { minutes: 51, miles: 28 } });
/* a second long-distance customer, whose fee card the menu test snoozes */
order('far2', 'Hank Faraway', addDays(today, 3), { order_status: 'ACKNOWLEDGED' });
ins(raw, 'order_items', { id: q('far2i'), order_id: q('far2'), package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
await quoteOrder({}, db, raw.prepare('SELECT * FROM orders WHERE id = ?').get(q('far2')), { statedRoad: { minutes: 53, miles: 29 } });
await raiseDistanceObligations(db);
/* a poor review, matched to a customer with a phone */
order('o3', 'Pat Reviewer', addDays(today, -3), { order_status: 'COMPLETED' });
ins(raw, 'review_events', { id: q('rv'), source: 'GOOGLE', reviewer_name: 'Pat Reviewer', normalized_name: 'pat reviewer', rating: 2, review_text: 'fixture', review_date: addDays(today, -1), imported_at: NOW });
ins(raw, 'review_matches', { id: q('rm'), review_event_id: q('rv'), order_id: q('o3'), status: 'MATCHED', confidence: 0.99, created_at: NOW });
await raiseMany(db, [{ type: 'REVIEW_SERVICE_FOLLOW_UP', entityType: 'review_event', entityId: q('rv'), urgency: 'HIGH', summary: 'A poor review needs an answer' }]);
/* a customer who has an issue */
order('o4', 'Eve Issue', addDays(today, -1), { order_status: 'COMPLETED', title: 'Ms.' });
ins(raw, 'service_recovery', { id: q('rec'), original_order_id: q('o4'), original_date: addDays(today, -1), reason: 'Short on wood', status: 'OPEN', data_mode: 'PRODUCTION', entered_by: 'BRAY', created_at: NOW, updated_at: NOW });
/* a day that needs a driver (an order and nobody yet), a new plan the planner may not apply on its own, and a
   confirmed driver who changed plans */
order('o5', 'Frank Future', D2, { order_status: 'ACKNOWLEDGED' });
ins(raw, 'order_items', { id: q('o5i'), order_id: q('o5'), package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
ins(raw, 'repair_attempts', { id: q('ra'), delivery_date: D2, trigger_kind: 'DRIVER_WITHDREW', verdict: 'NEEDS_APPROVAL', reasons_json: '[]', started_at: NOW, finished_at: NOW });
await raiseMany(db, [
  { type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: D2, urgency: 'HIGH', summary: 'STAFFING SHORT' },
  { type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: D2, urgency: 'HIGH', summary: 'A new plan is ready' },
  { type: 'DRIVER_COMMITMENT_CHANGED', entityType: 'driver_day', entityId: D2 + '|' + q('silas'), urgency: 'CRITICAL', summary: 'A confirmed driver changed plans' },
  { type: 'SOURCE_STALLED', entityType: 'source', entityId: 'ORDER_SYNC', urgency: 'CRITICAL', summary: 'Order sync is off' }
]);
/* deliveries done yesterday, owed a day-after text (on yesterday's own route, so today's route has not "started") */
ins(raw, 'routes', { id: q('r0'), route_date: addDays(today, -1), driver_id: q('silas'), status: 'APPROVED', version: 1, created_at: NOW, updated_at: NOW });
['Alma Afternoon', 'Ben Bakeman', 'Cora Carpenter'].forEach((n, i) => {
  order('da' + i, n, addDays(today, -1), { order_status: 'COMPLETED' });
  ins(raw, 'route_stops', { id: q('das' + i), route_id: q('r0'), order_id: q('da' + i), stop_sequence: 20 + i, status: 'COMPLETE', created_at: NOW, updated_at: NOW });
  const at = addDays(today, -1) + 'T19:00:0' + i + '.000Z';
  ins(raw, 'completion_events', { event_id: q('cev' + i), route_stop_id: q('das' + i), event_type: 'COMPLETE', event_payload_json: '{}', client_created_at: at, server_received_at: at });
});
await syncOperatorEvents(db, {}, { now: new Date().toISOString(), today, throttle: false, push: false });
/* a promise at risk (the alert row only: the live forecast is the one stubbed answer) */
ins(raw, 'operator_events', { id: q('evrisk'), event_type: 'PROJECTED_PROMISE_MISS', severity: 'URGENT', action_required: 1, occurred_at: NOW, subject_type: 'route_stop',
  subject_id: q('s1'), delivery_date: today, owner: 'OPERATOR', summary: 'Nancy: projected to miss the promise by 12 min', open_screen: 'today', state_key: 'RISK:' + q('s1'),
  dedupe_key: 'RISK:' + q('s1') + '#MISS', level: 'MISS', source: 'PROMISE_RISK', push_category: 'PROMISE_MISS', created_at: NOW });


function cleanup() {
  const like = RUN + '_%';
  const tables = ['operator_events', 'operator_obligations', 'delivery_fee_quotes', 'order_distance_quotes', 'completion_events', 'exceptions', 'route_stops', 'routes',
    'driver_availability', 'review_matches', 'review_events', 'service_recovery', 'order_items', 'orders', 'drivers'];
  const del = (t, col) => { try { raw.prepare(`DELETE FROM ${t} WHERE ${col} LIKE ?`).run(like); } catch { /* a table without that column */ } };
  try {
    raw.prepare(`DELETE FROM operator_events WHERE subject_id LIKE ? OR obligation_id IN (SELECT id FROM operator_obligations WHERE entity_id LIKE ?)`).run(like, '%' + RUN + '_%');
    raw.prepare(`DELETE FROM operator_obligations WHERE entity_id LIKE ?`).run('%' + RUN + '_%');
    if (extraObligation) {
      raw.prepare(`DELETE FROM operator_events WHERE obligation_id = ?`).run(extraObligation);
      raw.prepare(`DELETE FROM operator_obligations WHERE id = ?`).run(extraObligation);
      raw.prepare(`DELETE FROM operator_settings WHERE key = ?`).run('task_snooze:obl:' + extraObligation);
    }
    raw.prepare(`DELETE FROM delivery_fee_quotes WHERE order_id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM order_distance_quotes WHERE order_id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM operator_settings WHERE key LIKE ?`).run('%' + RUN + '_%');
    raw.prepare(`DELETE FROM communication_events WHERE order_id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM completion_events WHERE route_stop_id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM route_departures WHERE route_id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM exceptions WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM repair_attempts WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM route_stops WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM routes WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM driver_availability WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM review_matches WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM review_events WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM service_recovery WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM order_items WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM orders WHERE id LIKE ?`).run(like);
    raw.prepare(`DELETE FROM drivers WHERE id LIKE ?`).run(like);
  } catch (e) { console.log('   (cleanup: ' + String(e.message).slice(0, 120) + ')'); }
  void tables; void del;
}
process.on('exit', () => { try { cleanup(); } catch { /* the database may be gone */ } });

/* ------------------------------------------------------------------ the addresses, from the real events */
const feed = await eventFeed(db, { identity: 'ADMIN', limit: 200, days: 30 });
const row = (pred) => feed.find((r) => !r.resolved_at && pred(r));
const find = (label, pred) => { const r = row(pred); ok('setup: a real alert exists for ' + label, !!r, feed.map((x) => x.event_type + ':' + x.subject_id).slice(0, 40)); return r; };
const A = {
  late: lateOk ? find('a driver who has not left', (r) => r.event_type === 'ROUTE_NOT_STARTED' && r.subject_id === q('r1')) : null,
  dropped: find('a dropped driver', (r) => r.event_type === 'DRIVER_DROPPED_OUT' && r.subject_id === q('r2')),
  risk: find('a promise at risk', (r) => r.id === q('evrisk')),
  fee: find('a long-distance fee text', (r) => r.event_type === 'LONG_DISTANCE_FEE_DECISION' && r.subject_id === q('far')),
  fee2: find('a second long-distance fee text', (r) => r.event_type === 'LONG_DISTANCE_FEE_DECISION' && r.subject_id === q('far2')),
  complaint: find('a complaint', (r) => r.event_type === 'CUSTOMER_COMPLAINT' && r.subject_id === q('xc')),
  payment: find('a payment mismatch', (r) => r.event_type === 'PAYMENT_MISMATCH' && r.subject_id === q('xp')),
  review: find('a low review', (r) => r.event_type === 'CUSTOMER_ISSUE' && r.source === 'OBLIGATION' && r.subject_id === q('rv')),
  issue: find('a customer with an issue', (r) => r.event_type === 'CUSTOMER_ISSUE' && r.source === 'RECOVERY' && r.subject_id === q('rec')),
  need: find('a driver still needed', (r) => r.event_type === 'DRIVER_REQUIRED' && r.subject_id === D2),
  plan: find('a new plan awaiting approval', (r) => r.event_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && r.subject_id === D2),
  changed: find('a confirmed driver who changed plans', (r) => r.event_type === 'COMMITTED_DRIVER_CHANGED' && String(r.subject_id).indexOf(q('silas')) !== -1),
  sync: find('order sync off', (r) => r.event_type === 'SYSTEM_FAILURE')
};
/* The two that are not rows of the feed until the notifier raises them: built by the same function. */
const { notifyUrl, targetFor } = await import('../../functions/_lib/notify-target.mjs');
const reorderUrl = notifyUrl(targetFor({ id: 'oev_zz_reorder', event_type: 'REORDER_DUE', source: 'REORDER', subject_type: 'reorder_day', subject_id: today, push_category: 'REORDER_DUE' }, { today }));
const dayAfterUrl = notifyUrl(targetFor({ id: 'oev_zz_dayafter', event_type: 'DAY_AFTER_READY', source: 'DAY_AFTER', subject_type: 'queue', subject_id: today, push_category: 'DAY_AFTER_READY' }, { today }));
console.log('   fixtures ' + RUN + ' on ' + DB_FILE.split('/').pop().slice(0, 12) + ', ' + feed.length + ' alerts in the feed');

/* ------------------------------------------------------------------ the browser */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { cleanup(); console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 25000) {
  const t = Date.now();
  while (Date.now() - t < ms) { if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); }
  return false;
}
/* Stub for the one forecast-dependent answer: add a promise-at-risk card to TODAY's answer. */
let stubRisk = false;
chrome.ws.addEventListener('message', async (ev) => {
  let m; try { m = JSON.parse(ev.data); } catch { return; }
  if (m.method !== 'Fetch.requestPaused') return;
  const p = m.params;
  try {
    if (!stubRisk || p.responseStatusCode === undefined) {
      await chrome.send('Fetch.continueRequest', { requestId: p.requestId }); return;
    }
    if (/\/api\/operator\/alert/.test(p.request.url)) {
      /* The server\u2019s own evaluation of the forecast (no moving truck here) would close the alert; it is open. */
      const st = { notification_id: q('evrisk'), kind: 'PROMISE_MISS', open: true };
      await chrome.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
        body: Buffer.from(JSON.stringify(st)).toString('base64') });
      return;
    }
    const body = await chrome.send('Fetch.getResponseBody', { requestId: p.requestId });
    const text = body.base64Encoded ? Buffer.from(body.body, 'base64').toString('utf8') : body.body;
    const j = JSON.parse(text); const d = j.data || j;
    d.needs_you = (d.needs_you || []).concat([{ id: 'risk_zz', type: 'PROMISE_AT_RISK', severity: 'CRITICAL', urgent: true, title: 'Nancy — projected to miss the promise by 12 min',
      detail: 'Promised 10-11. Forecast to arrive 11:12 AM with Silas.', route_stop_id: q('s1'), order_id: q('o1'), driver_id: q('silas'), promise_level: 'MISS', slack_minutes: -12, minutes_over: 12,
      customer_update: { reason: 'NEEDED', text: 'Hi Nancy, this is Lyle with High School Firewood. Your delivery is running about 12 minutes past the window we gave you; we expect to be there by 11:15. Sorry for the wait.', why: null, sends_itself: false },
      recommended_action: 'Text Nancy. The update is written below. HSF does not send it.', card_keys: ['stop:' + q('s1')], owner: 'OPERATOR' }]);
    await chrome.send('Fetch.fulfillRequest', { requestId: p.requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(j.data ? { ...j, data: d } : d)).toString('base64') });
  } catch { try { await chrome.send('Fetch.continueRequest', { requestId: p.requestId }); } catch { /* gone */ } }
});
await chrome.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/operator/today*', requestStage: 'Response' }, { urlPattern: '*/api/operator/alert*', requestStage: 'Response' }] });

async function enroll(identity) {
  await chrome.goto('about:blank');
  await chrome.goto(API + '/operator/');
  await js(`(function(){try{localStorage.clear();sessionStorage.clear();}catch(e){}return 1;})()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value='DL '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  return waitFor(`!document.getElementById('tabs').hidden`, 60000);
}
const GONE_TOAST = `!/not on your TODAY/.test((document.getElementById('toast')||{textContent:''}).textContent)`;
const noSideways = `document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`;
const inView = (sel) => `(function(){var n=document.querySelector(${JSON.stringify(sel)});if(!n)return false;var r=n.getBoundingClientRect();return r.height>0&&r.top<innerHeight&&r.bottom>0&&r.left>=-1&&r.right<=innerWidth+1;})()`;
/* innerText applies the screen\u2019s upper-casing, so the words are matched without case. */
const sheetHas = (re) => `(function(){var s=document.getElementById('opSheet');if(!s)return false;var t=s.innerText+' '+[].map.call(s.querySelectorAll('input,textarea'),function(i){return i.value}).join(' ');return new RegExp(${re}.source, 'i').test(t);})()`;

/* [ label, who, address, the probe that says the right place is on screen ] */
const urlOf = (r) => r.url;
const lyle = [
  A.late && ['a driver who has not left: NOW, on that driver, with a CALL button', urlOf(A.late),
    `/his day so far/i.test((document.getElementById('nowTitle')||{innerText:''}).innerText) && /silas/i.test(document.getElementById('nowList').innerText) && ${inView('a[data-call="driver"]')} && /^tel:/.test(document.querySelector('a[data-call="driver"]').getAttribute('href')) && /call silas/i.test(document.querySelector('a[data-call="driver"]').innerText)`],
  ['a driver who dropped out: the day, at who is available', urlOf(A.dropped),
    `document.getElementById('routeDate') && document.getElementById('routeDate').value === ${JSON.stringify(D1)} && ${inView('#availRegion')} && document.getElementById('availRegion').classList.contains('exc--focus')`],
  ['a driver still needed: the day, at who is available', urlOf(A.need),
    `document.getElementById('routeDate') && document.getElementById('routeDate').value === ${JSON.stringify(D2)} && ${inView('#availRegion')}`],
  ['a new plan awaiting approval: the day, at the plan', urlOf(A.plan),
    `document.getElementById('routeDate') && document.getElementById('routeDate').value === ${JSON.stringify(D2)} && ${inView('#planRegion')} && document.getElementById('planRegion').classList.contains('exc--focus')`],
  ['a promise about to be missed: the text to the customer, finished, on NOW', urlOf(A.risk),
    `${sheetHas('/running about 12 minutes past the window/')} && !!document.querySelector('#opSheet .riskmsg') && /copy the text/i.test(document.getElementById('opSheet').innerText) && /i sent it/i.test(document.getElementById('opSheet').innerText) && /his day so far/i.test((document.getElementById('nowTitle')||{innerText:''}).innerText)`],
  ['a long-distance customer: the fee sheet for that order, with the text', urlOf(A.fee),
    `${sheetHas('/Text Colin|Colin/')} && !!document.getElementById('fee_msg') && /long-distance/i.test(document.getElementById('fee_msg').value)`],
  ['a complaint from a delivery: that order', urlOf(A.complaint), sheetHas('/Nancy Fields/')],
  ['a customer who has an issue: that customer’s make-up case', urlOf(A.issue), sheetHas('/Make-up delivery/') + ' && ' + sheetHas('/Eve Issue/')],
  ['past customers due a reorder text: Customer messages, at the reorder rows', reorderUrl,
    `!!document.querySelector('#main .msgq-head') && /showing reorder texts/i.test(document.getElementById('main').innerText)`]
].filter(Boolean);
const bray = [
  ['a low review: the follow-up sheet for that review', urlOf(A.review), `${sheetHas('/Follow up on a review/')} && ${sheetHas('/Pat Reviewer/')}`],
  ['a payment that does not match: the money screen', urlOf(A.payment), `document.querySelector('.tab--on') && document.querySelector('.tab--on').getAttribute('data-screen') === 'money'`],
  ['order sync off: Order sources', urlOf(A.sync), `/order sources/i.test(document.getElementById('main').innerText)`],
  ['a confirmed driver changed plans: the drivers for that day', urlOf(A.changed), `${sheetHas('/Drivers for/')}`],
  ['the day-after texts are ready: the queue, at the first ranked customer', dayAfterUrl,
    `!!document.querySelector('#opSheet #daBody') && /customer: /i.test(document.getElementById('daHead').innerText)`],
  ['past customers due a reorder text (Bray too)', reorderUrl, `!!document.querySelector('#main .msgq-head') && /showing reorder texts/i.test(document.getElementById('main').innerText)`]
];

async function closeSheets() { await js(`(function(){var b=document.getElementById('opSheet');if(b)b.remove();return 1;})()`); }
/* NO PHONE ASKS FOR A PIN ON A COLD START (operator-no-pin-1, 5.0H.134). Before, a phone set up with a PIN
   asked for it here; now every enrolled phone opens straight into the app. This waits for the app and counts
   any cold start that showed a PIN card or the sign-in screen instead, which the suite asserts never happens. */
let coldStarts = 0, coldStartsAsked = [];
async function openedStraightIn(url) {
  coldStarts++;
  for (let i = 0; i < 40; i++) {
    const st = await js(`(function(){var t=document.getElementById('tabs');if(t&&!t.hidden)return 'app';
      var pc=document.getElementById('pinCard');if(pc&&!pc.hidden)return 'pin';
      var ec=document.getElementById('enrollCard'),nc=document.getElementById('nameCard');
      if((ec&&!ec.hidden)||(nc&&!nc.hidden))return 'signin';return 'wait';})()`);
    if (st === 'app') return true;
    if (st === 'pin' || st === 'signin') { coldStartsAsked.push(st + ' ' + url); return false; }
    await wait(250);
  }
  coldStartsAsked.push('never opened ' + url);
  return false;
}
async function openFresh(url) {
  await chrome.goto('about:blank');
  await chrome.goto(API + url);
  await openedStraightIn(url);
}
async function openWhileOpen(url) {
  await chrome.goto(API + '/operator/');
  await openedStraightIn('/operator/');
  await closeSheets();
  await js(`(function(){window.__hsfLastFocus=null;location.hash=${JSON.stringify(url.slice(url.indexOf('#')))};return 1;})()`);
}
async function runKinds(label, list) {
  for (const w of [390, 320]) {
    await chrome.setViewport(w, 844);
    for (const [name, url, probe] of list) {
      if (!url) continue;
      stubRisk = /promise/.test(name);
      await openFresh(url);
      const a = await waitFor(probe, 14000);
      ok(label + ' ' + w + 'px, FRESH app: ' + name, a && await js(noSideways) && await js(GONE_TOAST),
         a ? { sideways: !(await js(noSideways)) } : { url, text: (await js('document.getElementById("main").innerText')).slice(0, 200), sheet: await js('(document.getElementById("opSheet")||{innerText:""}).innerText.slice(0,200)') });
      if (w === 390) await chrome.screenshot('notify-deeplink-' + w + '-' + name.replace(/[^a-z]+/gi, '-').slice(0, 40));
      await openWhileOpen(url);
      const b = await waitFor(probe, 14000);
      ok(label + ' ' + w + 'px, OPEN app (hash change): ' + name, b && await js(noSideways) && await js(GONE_TOAST),
         b ? { sideways: !(await js(noSideways)) } : { url, text: (await js('document.getElementById("main").innerText')).slice(0, 200), sheet: await js('(document.getElementById("opSheet")||{innerText:""}).innerText.slice(0,200)') });
      stubRisk = false;
    }
  }
}

console.log('\n== Lyle: every alert opens its place ==');
ok('the Operator app opens as Lyle', await enroll('OPERATOR'));
await runKinds('Lyle', lyle);

console.log('\n== Bray: every alert opens its place ==');
ok('the Operator app opens as Bray', await enroll('BRAY'));
await runKinds('Bray', bray);

console.log('\n== a phone that was set up with a PIN opens an alert straight in (operator-no-pin-1) ==');
{
  await chrome.setViewport(390, 844);
  const KEY = 'hsfOperatorDevice_v1';
  const now = JSON.parse(await js(`localStorage.getItem('${KEY}') || 'null'`));
  const oldShape = now && { token: now.token, identity: now.identity, pinHash: 'a'.repeat(64), label: 'old PIN phone' };
  await js(`(function(){localStorage.setItem('${KEY}', ${JSON.stringify(JSON.stringify(oldShape))});return 1;})()`);
  const pick = bray.find((x) => x[1]);
  await openFresh(pick[1]);
  ok('the old PIN phone opens the alert\'s place with no PIN: ' + pick[0], await waitFor(pick[2], 14000));
  const after = JSON.parse(await js(`localStorage.getItem('${KEY}') || 'null'`));
  ok('  and is now an open phone with the same token and no PIN hash',
    !!after && after.token === now.token && after.open === true && !('pinHash' in after), after && Object.keys(after));
  await closeSheets();
}
ok('no cold start asked for a PIN or a sign-in (' + coldStarts + ' cold starts)', coldStartsAsked.length === 0, coldStartsAsked);

console.log('\n== after somebody handled it: the place opens and ONE plain line says who and when ==');
{
  await chrome.setViewport(390, 844);
  ok('the Operator app opens as Lyle again', await enroll('OPERATOR'));
  const noteIs = (re) => `(function(){var n=document.getElementById('alertNote');if(!n||n.hidden)return false;return ${re}.test(n.innerText);})()`;
  const handled = [
    /* the fee was answered: the ORDER opens, and says what happened */
    ['a long-distance fee already answered: the order opens and says what happened', urlOf(A.fee), async () => {
      await call('/api/operator/delivery-fee', { body: { action: 'SENT', order_id: q('far') } });
      await call('/api/operator/delivery-fee', { body: { action: 'OUTCOME', order_id: q('far'), outcome: 'ACCEPTED' } });
    }, `${sheetHas('/Already handled: Mr\\. Fixture said yes to the fee by the owner at /')}`],
    ['a complaint already fixed: the order opens and says who fixed it', urlOf(A.complaint), async () => {
      await call('/api/operator/task-action', { body: { task_id: 'exc:' + q('xc'), action: 'RESOLVE' } });
    }, `${sheetHas('/Already handled: the problem was marked fixed by the owner at /')}`],
    ['a driver who has since left the barn: NOW, with the line', A.late && urlOf(A.late), async () => {
      ins(raw, 'route_departures', { id: q('dep'), route_id: q('r1'), driver_id: q('silas'), delivery_date: today, departed_at: new Date().toISOString(), created_at: NOW, updated_at: NOW });
    }, `${noteIs('/^Already handled: Silas left the barn at /')} && /his day so far/i.test((document.getElementById('nowTitle')||{innerText:''}).innerText)`],
    ['a day that now has its driver: the day, with the line', urlOf(A.need), async () => {
      const id = raw.prepare(`SELECT id FROM operator_obligations WHERE type = 'DAY_STAFFING' AND entity_id = ? AND completed_at IS NULL`).get(D2);
      await call('/api/operator/task-action', { body: { task_id: 'obl:' + id.id, action: 'RESOLVE' } });
    }, `${noteIs('/^Already handled: this was marked done by the owner at /')} && document.getElementById('routeDate').value === ${JSON.stringify(D2)}`]
  ];
  for (const [name, url, doIt, probe] of handled) {
    if (!url) continue;
    await doIt();
    for (const mode of ['FRESH', 'OPEN']) {
      if (mode === 'FRESH') await openFresh(url); else await openWhileOpen(url);
      const good = await waitFor(probe, 14000);
      const toastGone = await js(GONE_TOAST);
      ok(name + ' (' + mode + ')', good && toastGone,
         { note: await js('(document.getElementById("alertNote")||{innerText:""}).innerText'), sheet: await js('(document.getElementById("opSheet")||{innerText:""}).innerText.slice(0,300)'), toast: await js('(document.getElementById("toast")||{textContent:""}).textContent') });
    }
    await chrome.screenshot('notify-deeplink-handled-' + name.replace(/[^a-z]+/gi, '-').slice(0, 30));
  }
  /* the note goes away when the person goes elsewhere, and can be dismissed */
  await openFresh(urlOf(A.need));
  await waitFor(`!document.getElementById('alertNote').hidden`, 20000);
  await js(`document.querySelector('#alertNote [data-act="alert-note-ok"]').click()`);
  ok('the line can be dismissed with OK', await waitFor(`document.getElementById('alertNote').hidden`, 5000));
}

console.log('\n== the "..." menu: snooze, resolve and don\u2019t ask again, in one place on every card and alert sheet ==');
{
  await chrome.setViewport(390, 844);
  await openFresh('/operator/');
  await waitFor(`!document.getElementById('tabs').hidden`, 30000);
  await js(`document.querySelector('.tab[data-screen="today"]').click()`);
  await waitFor(`document.querySelectorAll('#main .taskmenu').length >= 1`, 30000);
  const menu = await js(`(function(){var m=document.querySelector('#main .taskmenu[data-task-menu^="obl:"]');if(!m)return null;
    return {snoozes:m.querySelectorAll('[data-act="task-snooze"]').length, resolve:!!m.querySelector('[data-do="task-resolve"]'), dont:!!m.querySelector('[data-do="task-dont"]'),
      label:m.querySelector('summary').getAttribute('aria-label')};})()`);
  ok('every card has the same "..." menu: three snooze times, RESOLVE, DON\u2019T ASK AGAIN', menu && menu.snoozes === 3 && menu.resolve && menu.dont,
     menu || await js(`({cards:[].map.call(document.querySelectorAll('#main [data-card]'),function(n){return n.getAttribute('data-card')}).slice(0,12),exc:document.querySelectorAll('#main .exc').length,menus:document.querySelectorAll('.taskmenu').length,text:document.getElementById('main').innerText.slice(0,300)})`));
  const measure = () => js(`(function(){var all=[].slice.call(document.querySelectorAll('#main .taskmenu summary'));var best={w:0,h:0};
    all.forEach(function(s){var r=s.getBoundingClientRect();if(r.height>best.h){best={w:r.width,h:r.height};}});return best;})()`);
  let sizes = await measure();
  /* operator-redesign-1: the cards are on Other things, one per page; open it at a card that carries the menu. */
  if (!sizes.h) { await js(`(function(){var m=document.querySelector('#main .exc .taskmenu summary');if(!m)return 0;if(!m.id)m.id='__menuSummary';return window.__hsfShowCard('#__menuSummary');})()`); await wait(800); sizes = await measure(); }
  ok('  and its button is a real touch target (44 px)', sizes.w >= 43.5 && sizes.h >= 43.5, sizes);
  ok('the alert\u2019s own sheet carries the same menu at the bottom (the fee sheet)', await (async () => { await openFresh(urlOf(A.fee2)); await waitFor(sheetHas('/Hank|Faraway/'), 20000);
    return waitFor(`!!document.querySelector('#opSheet .taskmenu')`, 15000); })());
  /* SNOOZE a task from the card: it leaves TODAY (the server hides it until its time). */
  await openFresh('/operator/');
  await waitFor(`!document.getElementById('tabs').hidden`, 30000);
  await js(`document.querySelector('.tab[data-screen="today"]').click()`);
  await waitFor(`document.querySelectorAll('#main .taskmenu[data-task-menu^="obl:"]').length >= 1`, 30000);
  const key = await js(`(function(){var m=document.querySelector('#main .taskmenu[data-task-menu^="obl:"]');return m?m.getAttribute('data-task-menu'):null;})()`);
  ok('a task to snooze is on TODAY', !!key);
  if (key) await js(`(function(){var m=document.querySelector('#main .taskmenu[data-task-menu=${JSON.stringify(key)}]');m.open=true;m.querySelector('[data-act="task-snooze"][data-preset="TOMORROW"]').click();return 1;})()`);
  ok('SNOOZE from the card hides it from TODAY', await waitFor(`!document.querySelector('[data-card~=${JSON.stringify(key)}]') || !document.querySelector('[data-task-menu=${JSON.stringify(key)}]')`, 20000), key);
  const sn = raw.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`).get('task_snooze:' + key);
  ok('  the server holds the snooze (until tomorrow 8 AM Eastern)', !!sn && Date.parse(JSON.parse(sn.value_json).until) > Date.now(), sn);
  raw.prepare(`DELETE FROM operator_settings WHERE key = ?`).run('task_snooze:' + key);
}

console.log('\n== VIEW ALL, from Bray\u2019s screen ==');
{
  ok('the Operator app opens as Bray', await enroll('BRAY'));
  await waitFor(`document.getElementById('viewAllLine')`, 30000);
  const line = await js(`(document.getElementById('viewAllLine')||{innerText:''}).innerText`);
  ok('Bray is told how many of Lyle\u2019s are held back, with a VIEW ALL button', /Lyle has \d+ more/i.test(line) && /view all/i.test(line), line);
  const had = await js(`!!document.querySelector('[data-card~="${A.fee2.task_id}"]')`);
  await js(`document.querySelector('#viewAllLine [data-act="view-all-toggle"]').click()`);
  const shown = await waitFor(`!!document.querySelector('[data-card~="${A.fee2.task_id}"]') && /back to mine/i.test(document.getElementById('viewAllLine').innerText)`, 20000);
  ok('VIEW ALL brings Lyle\u2019s long-distance fee card onto Bray\u2019s screen (and BACK TO MINE says so)', !had && shown,
     { had, shown, line: await js(`(document.getElementById('viewAllLine')||{innerText:'none'}).innerText`), cards: await js(`[].map.call(document.querySelectorAll('#main [data-card]'),function(n){return n.getAttribute('data-card')}).slice(0,10)`) });
  await wait(700);                       // a double tap within 350 ms is ignored by design
  await js(`document.querySelector('#viewAllLine [data-act="view-all-toggle"]').click()`);
  ok('  BACK TO MINE puts it away again', await waitFor(`!document.querySelector('[data-card~="${A.fee2.task_id}"]')`, 20000));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
chrome.close();
cleanup();
process.exit(failures ? 1 : 0);
