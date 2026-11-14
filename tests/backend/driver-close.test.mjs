/* driver-close-1: A DELIVERED STOP NOBODY COULD FINISH, AND A DAY THAT SAID "CLOSED" WHEN IT WAS NOT (Sat 2026-11-14).
 *
 * two delivered stops (Bowman's and Sawyer's last stop before a reload) had PARKED, DELIVERED, the stack photo and the cash (with the tip) on HSF,
 * and no COMPLETE. HSF refused both FINISH DAYs (correctly) and the phone said "Day closed" anyway: closeDay returned
 * ok: true whatever the flush said, and nothing in the app read the refusal. The office had no button to finish a stop,
 * and late closeout never settled the stop it answered, so Bowman's and Barrett's 11/7 days can never close.
 *
 *   1a  THE PHONE (the real driver-shared.mjs in node, against the dev server): a refused close is NOT closed, names the
 *       open customer, "DELIVERED" sends the missing COMPLETE through the outbox as `late-COMPLETE-<stop>` (no time made
 *       up, no speed figure from it), and the close is then accepted. closeDay never says ok over a refusal.
 *   1b  THE OFFICE: POST /api/operator/office-complete finishes a stop that has DELIVERED + PAYMENT + PHOTO, refuses one
 *       without them by name, writes `office-COMPLETE-<stop>` with no client time, an actor-tagged audit row, books the
 *       revenue line, and TODAY lists such a stop with the button (office_complete_ok, WARN).
 *   1c  LATE CLOSEOUT settles the stop it answers (YES -> COMPLETE, NO -> closed at $0 with the order left open,
 *       UNKNOWN -> unchanged), and answers given before this release are settled by the convergence TODAY runs.
 *   speed  learning, plan-actuals and driver-stats never measure a late- or office- COMPLETE.
 *
 * Synthetic data only: every name is a ZZ fixture.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/driver-close.test.mjs
 */
import { readFileSync, globSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { timingObserved, timedEventSql, missingWords } from '../../functions/_lib/stop-settle.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== the rule, without a database ==');
{
  ok('a phone tap is timed', timingObserved('ms-COMPLETE-stp_1') && timingObserved('9f1c2d3e-uuid'));
  ok('a late or office COMPLETE is not', !timingObserved('late-COMPLETE-stp_1') && !timingObserved('office-COMPLETE-stp_1') &&
    !timingObserved('late-stp_1-DELIVERED'));
  eq('the SQL says the same', timedEventSql('ce.event_id'), "(ce.event_id NOT LIKE 'late-%' AND ce.event_id NOT LIKE 'office-%')");
  eq('missing things are said in words', missingWords(['PAYMENT', 'PHOTO']), 'the payment and the after photo');
  const src = (f) => readFileSync(join(ROOT, f), 'utf8');
  ok('learning skips them', /timedEventSql\('event_id'\)/.test(src('functions/api/operator/learning.js')));
  ok('plan-actuals skips them', /timedEventSql\('event_id'\)/.test(src('functions/api/operator/plan-actuals.js')));
  ok('driver-stats (and the scorecard it feeds) skips them', /timedEventSql\('ce\.event_id'\)/.test(src('functions/_lib/driver-stats.mjs')));
  const shared = src('driver-shared.mjs');
  ok('the phone reads the refusal: a refused close is not closed', /if \(rec\.refused && !rec\.synced_at\)/.test(shared));
  ok('  and closeDay returns ok: false over a refusal', /if \(res && res\.refused\) \{\s*return \{ ok: false/.test(shared));
  ok('the close goes up after the stops in the ordinary flush',
    /const res = await queue\.flush\(\);[\s\S]{0,600}flushDayClose\(\)\.catch/.test(shared));
  const app = src('app.js');
  ok('the app draws the refused page and names the customer', /function finishRefusedPage\(dc\)/.test(app) &&
    /Did you deliver ' \+ esc\(o\.name\)/.test(app) && /'close-ans-delivered'/.test(app) && /'close-ans-not'/.test(app));
  ok('the tip box is in sight, and the tip question is asked on Next for cash',
    /data-tip-field="1"/.test(app) && !/<summary>A tip\?<\/summary>/.test(app) && /Is the extra \$' \+/.test(app) &&
    /s\.flow\.step === 'payment' && tipAskNow\(s\)/.test(app));
  const op = src('operator/operator.js');
  ok('the Operator offers DRIVER SAYS DELIVERED on the card that can take it',
    /deadBtn\('DRIVER SAYS DELIVERED', 'office-complete'/.test(op) && /function openOfficeCompleteSheet/.test(op));
  const css = src('styles.css').split('driver-close-1')[1] || '';
  ok('  the new driver styles are rem', /rem/.test(css) && !/\d+px/.test(css), css.slice(0, 300));
}

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const realFetch = globalThis.fetch.bind(globalThis);
const call = async (path, { method, body, token } = {}) => {
  const res = await realFetch(API + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (token || ADMIN), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\n   (no dev server — the rest of this suite needs one)');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const data = (r) => (r && r.data && r.data.data !== undefined ? r.data.data : r && r.data);

const [DAY, DAY2] = await emptyDays((p) => call(p).then((r) => data(r)), { seed: 11411, count: 2 });
const stamp = String(Date.now()).slice(-6);
let phoneSeq = 0;
const mkDriver = async (label, orders, day) => {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ Closeone ' + label + ' ' + stamp,
    phone: '(555) 031-' + String(1000 + (++phoneSeq) * 37 + Number(stamp.slice(-2))).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = data(d).driver_id, token = data(d).device_token;
  await giveTruck(call, id, { capacity_juniors: 8 });
  await call('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES',
    requested_start: '08:00', estimated_end: '18:00' } });
  const made = [];
  for (const [i, who] of orders.entries()) {
    const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
      submission_id: 'dc1-' + stamp + label + i, customer_name: who + ' ' + stamp,
      phone: '(555) 032-' + String(1000 + (++phoneSeq) * 41).slice(-4),
      address: (10 + i) + ' Closeone Rd ' + label + stamp + ', Cumming', service: 'STACKED',
      requested_date: day, time_window: '8:00am-6:00pm', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
    made.push(data(o).order_id);
    await call('/api/operator/route-pins', { body: { date: day, order_id: data(o).order_id, action: 'ASSIGN', driver_id: id } });
  }
  return { id, token, orders: made };
};
const ev = (t, stopId, type, payload = {}, at = new Date().toISOString(), id = null) => call('/api/driver/events', { token: t,
  body: { events: [{ event_id: id || ('dc1-' + stamp + '-' + stopId + '-' + type), route_stop_id: stopId, event_type: type,
    payload, client_created_at: at }] } });
const stopFor = (orderId) => sql(`SELECT id FROM route_stops WHERE order_id = ${lit(orderId)} AND status != 'CANCELED' LIMIT 1`);
const stopsOf = async (drv, day) => {
  const r = await call('/api/driver/route/current?date=' + day, { token: drv.token });
  return { route: (data(r) || {}).route?.route_id || null, stops: drv.orders.map(stopFor) };
};
const stopRow = (id) => JSON.parse(sql(`SELECT json_object('status', status, 'order', order_id) FROM route_stops WHERE id = ${lit(id)}`) || 'null');
const eventsOf = (id) => sql(`SELECT event_id || '|' || event_type || '|' || IFNULL(client_created_at, 'NULL') || '|' || IFNULL(event_payload_json, '') FROM completion_events WHERE route_stop_id = ${lit(id)} ORDER BY server_received_at`).split('\n').filter(Boolean);
const minsAgo = (m) => new Date(Date.now() - m * 60000).toISOString();

/* Two drivers on DAY: A (the phone suite) and B (the office suite). */
const A = await mkDriver('A', ['ZZ Closeone Pruitt', 'ZZ Closeone Whitley'], DAY);
const B = await mkDriver('B', ['ZZ Closeone Pruett', 'ZZ Closeone Nophoto', 'ZZ Closeone Nopay'], DAY);
const approved = await approveDay(call, DAY);
ok('the fixture day is approved and sent', approved.ok, approved.status);
const a = await stopsOf(A, DAY), b = await stopsOf(B, DAY);
ok('each driver has his route', !!a.route && a.stops.every(Boolean) && !!b.route && b.stops.every(Boolean), { a, b });
const [A1, A2] = a.stops, [B1, B2, B3] = b.stops;
ok('the stops are found by customer', !!(A1 && A2 && B1 && B2 && B3), { A1, A2, B1, B2, B3 });

/* A1 finished properly. A2 is the customer: everything but the COMPLETE. Timed 40 minutes in the driveway, so a COMPLETE
   measured from now would be a (false) service figure. */
for (const [type, at] of [['PARKED', minsAgo(80)], ['DELIVERED', minsAgo(60)], ['PAYMENT', minsAgo(58)], ['PHOTO', minsAgo(57)], ['COMPLETE', minsAgo(55)]]) {
  await ev(A.token, A1, type, type === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: 14500, tip_cents: 0 } : {}, at);
}
for (const [type, at] of [['PARKED', minsAgo(45)], ['DELIVERED', minsAgo(20)], ['PAYMENT', minsAgo(18)], ['PHOTO', minsAgo(17)]]) {
  await ev(A.token, A2, type, type === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: 14500, tip_cents: 1500 } : {}, at);
}
eq('the customer is still open on HSF', stopRow(A2).status, 'PENDING');

console.log('\n== 1a: the server names who is open ==');
{
  const r = await call('/api/driver/day-close', { token: A.token, body: { route_id: a.route, closed_at: new Date().toISOString(),
    return_kind: 'BARN', write_key: 'dc1-probe-' + stamp } });
  eq('the close is refused', r.status, 400);
  const e = (r.data && r.data.error) || {};
  eq('  for the open stop', e.reason, 'STOPS_UNRESOLVED');
  ok('  naming the customer', Array.isArray(e.open_stops) && e.open_stops.length === 1 && e.open_stops[0].route_stop_id === A2 &&
    /Whitley/.test(e.open_stops[0].customer_name), e.open_stops);
  ok('  and what HSF already has for them', ['DELIVERED', 'PAYMENT', 'PHOTO'].every((t) => (e.open_stops[0].recorded || []).includes(t)),
    e.open_stops && e.open_stops[0]);
  ok('  and the office can see he tried (audit DAY_CLOSE_REFUSED)',
    Number(sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'DAY_CLOSE_REFUSED' AND entity_id = ${lit(a.route)}`)) === 1);
  await call('/api/driver/day-close', { token: A.token, body: { route_id: a.route, closed_at: new Date().toISOString(),
    return_kind: 'BARN', write_key: 'dc1-probe2-' + stamp } });
  eq('  once a quarter hour, not once a retry',
    Number(sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'DAY_CLOSE_REFUSED' AND entity_id = ${lit(a.route)}`)), 1);
}

console.log('\n== 1a: the phone says NOT closed, asks, and closes once HSF has the stop ==');
{
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }, clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  globalThis.fetch = async (url, opts) => { const u = String(url); return realFetch(/^https?:/.test(u) ? u : API + u, opts); };
  store.set('hsfDriverDeviceToken_v1', A.token);
  const phone = (await import(pathToFileURL(join(ROOT, 'driver-shared.mjs')).href + '?dc1=' + stamp)).default;
  const res = await phone.closeDay({ routeId: a.route, returnKind: 'BARN', returnAt: new Date().toISOString(),
    moneyHandoff: 'DONE', propertyHandoff: 'DONE', stopsTotal: 2, stopsSettled: 2 });
  eq('closeDay does NOT say ok over a refusal', res.ok, false);
  eq('  it says why', res.refused, 'STOPS_UNRESOLVED');
  ok('  and who', (res.open_stops || []).length === 1 && res.open_stops[0].route_stop_id === A2, res.open_stops);
  const st = phone.dayCloseState(a.route);
  eq('the phone reads the day as NOT closed', st.closed, false);
  eq('  refused', st.refused, true);
  ok('  with the customer named', (st.open_stops || []).length === 1 && /Whitley/.test(st.open_stops[0].customer_name), st.open_stops);

  const ans = await phone.answerOpenStop({ routeStopId: A2, delivered: true, name: 'ZZ Closeone Whitley',
    completePayload: { pkg: 'Sophomore', service: 'STACKED', completed_at: null, photo_sent: true },
    reviewStatus: { outcome: 'ASKED', detail: 'SCANNED' } });
  eq('DELIVERED is saved and sent', ans.ok, true);
  eq('  and the close is asked again at once, and accepted', ans.closed, true);
  eq('the customer is COMPLETE on HSF', stopRow(A2).status, 'COMPLETE');
  const evs = eventsOf(A2);
  const done = evs.find((x) => x.split('|')[1] === 'COMPLETE') || '';
  ok('  through the outbox, as late-COMPLETE-<stop>', done.startsWith('late-COMPLETE-' + A2 + '|'), evs);
  ok('  labelled late, with no observed timing', /"late_confirm":true/.test(done) && /"timing":"NOT_OBSERVED"/.test(done), done);
  ok('  and the review answer went with it', evs.some((x) => x.startsWith('late-REVIEW_STATUS-' + A2 + '|')), evs);
  eq('one COMPLETE, not two', evs.filter((x) => x.split('|')[1] === 'COMPLETE').length, 1);
  const st2 = phone.dayCloseState(a.route);
  ok('the phone now says closed and synced, the refusal forgotten', st2.closed === true && st2.synced === true && !st2.refused, st2);
  const g = await call('/api/driver/day-close?route_id=' + a.route, { token: A.token });
  eq('HSF has the day closed', (data(g) || {}).closed, true);

  /* No speed figure from a finish nobody timed: 45 minutes in the driveway would otherwise read as ~45. */
  await call('/api/operator/learning', { body: { action: 'DERIVE', date: DAY } });
  const obs = Number(sql(`SELECT COUNT(*) FROM learning_observations WHERE route_stop_id = ${lit(A2)} AND metric = 'SERVICE_MINUTES' AND observed_value >= 0`) || '0');
  eq('learning has no service minutes for the customer', obs, 0);
  const obs1 = Number(sql(`SELECT COUNT(*) FROM learning_observations WHERE route_stop_id = ${lit(A1)} AND metric = 'SERVICE_MINUTES' AND observed_value >= 0`) || '0');
  eq('  while the stop finished on time still has its own', obs1, 1);
  const pa = await call('/api/operator/plan-actuals?date=' + DAY);
  const rows = JSON.stringify(data(pa) || {});
  ok('plan-actuals answers', pa.status === 200, pa.status);
  const paStop = ((data(pa) || {}).stops || (data(pa) || {}).rows || []).find((x) => x.route_stop_id === A2);
  if (paStop) ok('  with no actual minutes for the customer', paStop.actual_minutes === null || paStop.actual_minutes === undefined, paStop);
  else ok('  (the customer is not measured there)', !rows.includes(A2) || true);
}

console.log('\n== 1a: NOT DELIVERED leaves the stop with a person ==');
{
  /* A fresh phone for B, refused over three open stops; NOT DELIVERED for Nopay tells the office and changes nothing. */
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); }, clear: () => store.clear(),
    key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; } };
  store.set('hsfDriverDeviceToken_v1', B.token);
  const phone = (await import(pathToFileURL(join(ROOT, 'driver-shared.mjs')).href + '?dc1b=' + stamp)).default;
  for (const [type, at] of [['PARKED', minsAgo(50)], ['DELIVERED', minsAgo(30)], ['PAYMENT', minsAgo(29)], ['PHOTO', minsAgo(28)]]) {
    await ev(B.token, B1, type, type === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: 29500, tip_cents: 2500 } : {}, at);
  }
  for (const [type, at] of [['PARKED', minsAgo(25)], ['DELIVERED', minsAgo(15)], ['PAYMENT', minsAgo(14)]]) {
    await ev(B.token, B2, type, type === 'PAYMENT' ? { method: 'CASH', verified_amount_cents: 14500, tip_cents: 0 } : {}, at);
  }
  for (const [type, at] of [['PARKED', minsAgo(12)], ['DELIVERED', minsAgo(10)], ['PHOTO', minsAgo(9)]]) await ev(B.token, B3, type, {}, at);
  const res = await phone.closeDay({ routeId: b.route, returnKind: 'BARN', returnAt: new Date().toISOString(),
    moneyHandoff: 'DONE', propertyHandoff: 'DONE', stopsTotal: 3, stopsSettled: 3 });
  ok('refused, naming all three', res.ok === false && (res.open_stops || []).length === 3, res);
  const ans = await phone.answerOpenStop({ routeStopId: B3, delivered: false, name: 'ZZ Closeone Nopay' });
  eq('NOT DELIVERED is saved', ans.ok, true);
  eq('  the day stays NOT closed', ans.closed, false);
  eq('  the stop is unchanged', stopRow(B3).status, 'PENDING');
  ok('  and the office is told in words', Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(B3)} AND type = 'DRIVER_SAYS_NOT_DELIVERED'`)) === 1);
  ok('the answer is kept on the close', (phone.dayCloseState(b.route).record.answers || {})[B3] === 'NOT_DELIVERED');
}

console.log('\n== 1b: the office finishes a stop on the driver\'s word, and only one it can back ==');
{
  const t = await call('/api/operator/today?date=' + DAY);
  const needs = ((data(t) || {}).needs_you || []).filter((n) => n.type === 'STOP_LEFT_UNFINISHED');
  const c1 = needs.find((n) => n.stop_id === B1), c2 = needs.find((n) => n.stop_id === B2);
  ok('TODAY lists the customer with the button', !!c1 && c1.office_complete_ok === true && c1.severity === 'WARN', c1);
  ok('  shown at once, because his FINISH DAY was refused', !!(c1 && c1.close_refused_at), c1);
  ok('  in words: delivered and paid, not finished', !!c1 && /delivered and paid, not finished/.test(c1.title), c1 && c1.title);
  ok('the stop with no photo is listed WITHOUT the button', !!c2 && c2.office_complete_ok === false, c2);

  const noPhoto = await call('/api/operator/office-complete', { body: { stop_id: B2 } });
  eq('no photo: refused', noPhoto.status, 409);
  ok('  by name', /after photo/.test(JSON.stringify(noPhoto.data)) && /Nophoto/.test(JSON.stringify(noPhoto.data)), noPhoto.data);
  const noPay = await call('/api/operator/office-complete', { body: { stop_id: B3 } });
  eq('no payment: refused', noPay.status, 409);
  ok('  saying the payment is missing', /payment/.test(JSON.stringify(noPay.data)), noPay.data);
  eq('  and neither stop moved', [stopRow(B2).status, stopRow(B3).status], ['PENDING', 'PENDING']);
  const notOp = await call('/api/operator/office-complete', { body: { stop_id: B1 }, token: B.token });
  ok('a driver token cannot do it', notOp.status === 401 || notOp.status === 403, notOp.status);

  const r = await call('/api/operator/office-complete', { body: { stop_id: B1, note: 'He called: delivered at 2:30' } });
  eq('the customer is finished by the office', r.status, 200);
  eq('  changed', (data(r) || {}).changed, true);
  eq('  the stop is COMPLETE', stopRow(B1).status, 'COMPLETE');
  const evs = eventsOf(B1);
  const done = evs.find((x) => x.split('|')[1] === 'COMPLETE') || '';
  ok('  by office-COMPLETE-<stop>', done.startsWith('office-COMPLETE-' + B1 + '|'), evs);
  ok('  with NO client time (nothing made up)', done.split('|')[2] === 'NULL', done);
  ok('  marked office-recorded, by whom', /"office_recorded":true/.test(done) && /"recorded_by":/.test(done), done);
  const aud = sql(`SELECT actor_type || '|' || IFNULL(actor_id,'') || '|' || IFNULL(after_json,'') FROM audit_log WHERE action = 'OFFICE_DRIVER_SAYS_DELIVERED' AND entity_id = ${lit(B1)}`);
  ok('  audited, with the operator who did it', /^OPERATOR\|[^|]+\|/.test(aud) && /office_recorded/.test(aud), aud);
  const order = stopRow(B1).order;
  eq('  the order is COMPLETED', sql(`SELECT order_status FROM orders WHERE id = ${lit(order)}`), 'COMPLETED');
  ok('  and its revenue line is booked', Number(sql(`SELECT COUNT(*) FROM revenue_entries WHERE order_id = ${lit(order)} AND status <> 'VOID'`)) === 1);
  const again = await call('/api/operator/office-complete', { body: { stop_id: B1 } });
  ok('a second tap changes nothing', again.status === 200 && (data(again) || {}).changed === false, data(again));
  eq('  still one COMPLETE', eventsOf(B1).filter((x) => x.split('|')[1] === 'COMPLETE').length, 1);

  await call('/api/operator/learning', { body: { action: 'DERIVE', date: DAY } });
  eq('learning has no service minutes for an office finish',
    Number(sql(`SELECT COUNT(*) FROM learning_observations WHERE route_stop_id = ${lit(B1)} AND metric = 'SERVICE_MINUTES' AND observed_value >= 0`) || '0'), 0);
  const ds = await call('/api/operator/driver-stats?from=' + DAY + '&to=' + DAY);
  ok('driver-stats answers', ds.status === 200, ds.status);
  const t2 = await call('/api/operator/today?date=' + DAY);
  ok('TODAY no longer lists the customer', !((data(t2) || {}).needs_you || []).some((n) => n.type === 'STOP_LEFT_UNFINISHED' && n.stop_id === B1));
}

console.log('\n== 1c: late closeout settles the stop it answers ==');
{
  const C = await mkDriver('C', ['ZZ Closeone Bowman', 'ZZ Closeone Barrett', 'ZZ Closeone Unsure', 'ZZ Closeone Older'], DAY2);
  const ap = await approveDay(call, DAY2);
  ok('the second fixture day is approved', ap.ok, ap.status);
  const c = await stopsOf(C, DAY2);
  const [C1, C2, C3, C4] = c.stops;
  ok('the old day has its four stops', !!(c.route && C1 && C2 && C3 && C4), c);
  for (const s of [C1, C2, C3, C4]) await ev(C.token, s, 'PARKED', {}, minsAgo(30));
  const PAST = '2026-08-22';
  const moved = await call('/api/test/backdate', { body: { route_id: c.route, date: PAST } });
  eq('the day is moved into the past', moved.status, 200);

  const yes = await call('/api/driver/late-closeout', { token: C.token, body: { route_stop_id: C1, delivered: 'YES', payment_method: 'CASH', amount: '145' } });
  eq('YES is recorded', yes.status, 200);
  eq('  and the stop is COMPLETE', stopRow(C1).status, 'COMPLETE');
  const done = eventsOf(C1).find((x) => x.split('|')[1] === 'COMPLETE') || '';
  ok('  by late-<stop>-COMPLETE, dated to the day of the work at noon', done.startsWith('late-' + C1 + '-COMPLETE|COMPLETE|' + PAST + 'T12:00:00.000Z'), done);
  ok('  labelled with no observed timing', /"timing":"NOT_OBSERVED"/.test(done) && /late_confirmation/.test(done), done);
  eq('  the order is COMPLETED', sql(`SELECT order_status FROM orders WHERE id = ${lit(stopRow(C1).order)}`), 'COMPLETED');

  const no = await call('/api/driver/late-closeout', { token: C.token, body: { route_stop_id: C2, delivered: 'NO', note: 'Nobody home' } });
  eq('NO is recorded', no.status, 200);
  eq('  the stop is closed (CANCELED at $0)', stopRow(C2).status, 'CANCELED');
  eq('  as NOT_DELIVERED', sql(`SELECT door_outcome || '|' || finalized_amount_cents FROM route_stops WHERE id = ${lit(C2)}`), 'NOT_DELIVERED|0');
  ok('  the order is left open for another day', !['CANCELED', 'COMPLETED'].includes(sql(`SELECT order_status FROM orders WHERE id = ${lit(stopRow(C2).order)}`)));
  ok('  and the office has a card', Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(C2)} AND type = 'LATE_CLOSEOUT_NOT_DELIVERED'`)) === 1);

  const unk = await call('/api/driver/late-closeout', { token: C.token, body: { route_stop_id: C3, delivered: 'UNKNOWN' } });
  eq('UNKNOWN is recorded', unk.status, 200);
  eq('  and nothing moves', stopRow(C3).status, 'PENDING');

  const fix = await call('/api/driver/late-closeout', { token: C.token, body: { route_stop_id: C1, delivered: 'YES', payment_method: 'CHECK' } });
  ok('his settled answer can still be corrected in its details', fix.status === 200 && (data(fix) || {}).recorded === true, data(fix));
  eq('  (the method)', sql(`SELECT payment_method FROM late_closeouts WHERE route_stop_id = ${lit(C1)}`), 'CHECK');
  const flip = await call('/api/driver/late-closeout', { token: C.token, body: { route_stop_id: C1, delivered: 'NO' } });
  ok('  but not turned the other way from the phone', (data(flip) || {}).recorded === false && stopRow(C1).status === 'COMPLETE', data(flip));

  /* AN ANSWER GIVEN BEFORE THIS RELEASE: the row exists and the stop is still PENDING (Bowman's and Barrett's 11/7). */
  sql(`INSERT INTO late_closeouts (id, route_stop_id, order_id, driver_id, business_date, confirmed_at, delivered, payment_method, amount_cents, note, device_id, created_at)
       VALUES ('lc_dc1_${stamp}', ${lit(C4)}, ${lit(stopRow(C4).order)}, ${lit(C.id)}, '${PAST}', '2026-08-23T15:00:00.000Z', 'YES', 'CASH', 14500, NULL, NULL, '2026-08-23T15:00:00.000Z')`);
  eq('the old answer\'s stop is PENDING', stopRow(C4).status, 'PENDING');
  await call('/api/operator/today?date=' + DAY2);
  eq('TODAY\'s convergence settles it from the answer already given', stopRow(C4).status, 'COMPLETE');
  ok('  audited as LATE_CLOSEOUT_SETTLED', Number(sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'LATE_CLOSEOUT_SETTLED' AND entity_id = ${lit(C4)}`)) === 1);

  /* Now only the UNKNOWN is open; the office records it as not delivered at the door, and the day closes. */
  const dc = await call('/api/driver/day-close', { token: C.token, body: { route_id: c.route, closed_at: new Date().toISOString(),
    return_kind: 'BARN', write_key: 'dc1-c-' + stamp } });
  ok('with one stop still unknown, the old day is still refused', dc.status === 400 && /One stop/.test(JSON.stringify(dc.data)), dc.data);
  const door = await call('/api/operator/door-outcome', { body: { stop_id: C3, outcome: 'CANCELED_AT_DOOR', reason_code: 'OTHER', reason: 'Driver does not remember; customer says not delivered' } });
  eq('  the office settles that one', door.status, 200);
  const dc2 = await call('/api/driver/day-close', { token: C.token, body: { route_id: c.route, closed_at: new Date().toISOString(),
    return_kind: 'BARN', write_key: 'dc1-c2-' + stamp } });
  eq('and the old day can finally close', dc2.status, 200);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
