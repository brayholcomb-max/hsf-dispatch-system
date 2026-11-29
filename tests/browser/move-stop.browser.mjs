/* MOVE A STOP TO ANOTHER DRIVER, ON THE REAL APPS (move-stop-1, Operator 5.0H.189.0 / Driver 4.52.0 / hsf-driver-v129,
 * migration 0129; owner Sunday 2026-11-22 5:10 PM: "You need to have better infrastructure so we can next time get the
 * order to Mose. This is ridiculous.").
 *
 * On a real route sent for the business TODAY (MOVE A STOP is a live-day tool), at 390 x 844:
 *   OPERATOR  TODAY's "Something changed today?" has MOVE A STOP TO ANOTHER DRIVER first. One task per screen: whose stop
 *             (Desmond), which stop (his three; Henry Ashby, whose ETA text he had sent), who takes it (ranked; Mose, who
 *             said yes and has no route, with a barn trip), check and send (Mose's day with Ashby NEW, what Desmond keeps),
 *             then the drafted customer text to copy or open in Messages. HSF has the stop_moves row and Ashby on Mose.
 *   DRIVER    Desmond's phone (his ETA text for Ashby on it): Ashby leaves the phone at once, Home says he went to another
 *             driver until OK. Mose's phone: "NEW STOP added by the office" on Home and on the route list until he opens it.
 *             Desmond's FINISH DAY with two stops still open: "The office moved these / I'm not doing them" lets him finish;
 *             the day closes, the stops stay PENDING (owed) and the office has one problem per stop.
 *
 * Screenshots (believable made-up names): tests/browser/artifacts/move-stop-01..11-*-390.png.
 *
 *     node tests/browser/move-stop.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { businessToday, businessMinutes } from '../../functions/_lib/business-date.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0, notRun = 0;
const J = JSON.stringify;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + J(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + J(a), J(a) === J(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: j && j.data !== undefined && j.ok !== undefined ? j.data : j };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = [['app.js', 'deploy/app.js'], ['driver-shared.mjs', 'deploy/driver-shared.mjs'], ['driver-sync.mjs', 'deploy/driver-sync.mjs'],
    ['operator/operator.js', 'deploy/operator/operator.js']]
    .filter(([a, b]) => { try { return readFileSync(a, 'utf8') !== readFileSync(b, 'utf8'); } catch { return true; } });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/ is behind the source for ' + stale.map((x) => x[0]).join(', ')); process.exit(1); }
}
const DB_FILE = (() => {
  try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
if (!DB_FILE) { console.log('\nNOT RUN — no local D1 file to read the rows from'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");

/* A live-day tool: the route is for the business TODAY. Too close to midnight Eastern it would straddle two days. */
if (businessMinutes(Date.now()) < 30 || businessMinutes(Date.now()) > 22 * 60 + 30) {
  console.log('\nNOT RUN — too close to midnight Eastern for a route planned from now'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const D = businessToday();
const board = await api('/api/operator/assignment-board?date=' + D);
if (((board.data && (board.data.orders || board.data.cards)) || []).length) {
  console.log('\nNOT RUN — today already has orders on this database, so a plan for it would not be this suite’s alone');
  console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
/* The barn on the map and its return limit as late as the setting allows, for this suite's life (put back in finally). */
const barnBefore = sql(`SELECT COALESCE(latitude, 'NULL') || '|' || COALESCE(longitude, 'NULL') FROM load_points WHERE id = 'barn';`);
sql(`UPDATE load_points SET latitude = 34.3101, longitude = -84.1702 WHERE id = 'barn';`);
const barnSettingBefore = sql(`SELECT value_json FROM operator_settings WHERE key = 'barn';`);
{
  let v = {}; try { v = barnSettingBefore ? JSON.parse(barnSettingBefore) : {}; } catch { v = {}; }
  sql(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('barn', ${lit(J({ ...v, latest_return: '22:00' }))},
    ${lit(new Date().toISOString())}, 'test:move-stop') ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json;`);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const waitFor = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`!!(${expr})`)) return true; await wait(250); } return false; };
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
const sheetText = () => js(`(function(){ var s = document.getElementById('opSheet'); return ((s || document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const mainText = () => js(`((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' ')`).then(String);
const shot = async (name) => { await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 7000); await wait(300); await chrome.screenshot(name); };
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const phone = async (drv) => {
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(drv.token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(drv.id)}, name: ${J(drv.name)} })); return 1; })()`);
  await chrome.goto(API + '/?mv=' + Date.now()); await wait(2500);
  await syncNow();
};
const shiftOrders = () => js(`JSON.stringify(HSFApp.getShift().stops.map(function (s) { return s.sharedOrderId; }))`).then((x) => JSON.parse(x));

const ROUTES = [];
let ORDERS = [];
try {
  await chrome.setViewport(390, 844);
  console.log('\n== the world: Desmond’s route sent for today; Mose said yes with no route ==');
  const mkDriver = async (name, cap) => {
    const d = (await api('/api/operator/drivers', { body: { display_name: name + ' ' + tail, phone: '(555) 01' + String(cap) + '-' + tail,
      training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
    await api('/api/operator/trucks', { body: { driver_id: d.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: cap, evidence_note: 'move-stop fixture. Not a real measurement.', name: 'Truck',
      year: '2017', make: 'Ford', model: 'F-250' } });
    return { id: d.driver_id, token: d.device_token, name: name + ' ' + tail };
  };
  const desmond = await mkDriver('Desmond Reeves', 6);
  const max = await mkDriver('Mose Oakley', 4);
  await api('/api/operator/availability', { body: { date: D, driver_id: desmond.id, response: 'YES' } });
  const mkOrder = async (customer, street) => {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'mvs-' + stamp + '-' + street.slice(0, 6),
      customer_name: customer, phone: '(555) 019-' + String(1000 + Math.floor(Math.random() * 8999)).slice(-4), address: street + ', Cumming, GA 30040',
      service: 'STACKED', payment_preference: 'CASH', requested_date: D, source_timestamp: new Date().toISOString(),
      items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
    const id = o.data && o.data.order_id;
    await api('/api/operator/assign', { body: { order_id: id, driver_id: desmond.id, date: D } });
    return id;
  };
  const ASHBY = await mkOrder('Henry Ashby', '12 Invented Quarry Rd');
  const VANT = await mkOrder('Paul Vantrease', '48 Invented Saddle Ln');
  const HOLL = await mkOrder('Grace Hollins', '77 Invented Orchard Ct');
  ORDERS = [ASHBY, VANT, HOLL];
  await api('/api/operator/crew-intent', { body: { date: D, mode: 'DEFAULT', starts_from: 'NOW' } });
  const offered = await api('/api/operator/plan?date=' + D + '&replan=1');
  const unplacedWhy = (((offered.data && offered.data.plan && offered.data.plan.unassigned) || [])[0] || {}).why_not_placed || {};
  if (offered.status === 200 && unplacedWhy.code === 'BARN_RETURN') throw { notRun: 'too late in the day to plan a route for today' };
  const sent = await api('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'mvs-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
    objective: offered.data.plan.objective, engine: offered.data.plan.engine } });
  ok('today is sent', sent.status === 200, { status: sent.status, data: sent.data && (sent.data.error || sent.data.reason) });
  const DROUTE = sql(`SELECT id FROM routes WHERE driver_id = ${lit(desmond.id)} AND route_date = ${lit(D)} AND status = 'APPROVED';`);
  if (DROUTE) ROUTES.push(DROUTE);
  const stopOf = (oid) => sql(`SELECT s.id FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ${lit(oid)} AND r.route_date = ${lit(D)} AND s.status = 'PENDING' LIMIT 1;`);
  const S_ASHBY = stopOf(ASHBY);
  eq('  Desmond has all three on his sent route', sql(`SELECT COUNT(*) FROM route_stops WHERE route_id = ${lit(DROUTE)} AND status = 'PENDING';`), '3');
  /* Mose says yes after the day went out: a spare, on no route (Sunday: "get the order to Mose"). */
  await api('/api/operator/availability', { body: { date: D, driver_id: max.id, response: 'YES', estimated_end: '22:30' } });
  /* Desmond has texted Ashby his ETA (on HSF, and on his phone below). */
  await api('/api/driver/events', { token: desmond.token, body: { events: [{ event_id: 'mvs-' + stamp + '-eta', route_stop_id: S_ASHBY,
    event_type: 'ETA_SENT', client_created_at: new Date().toISOString(), payload: {} }] } });

  console.log('\n== Desmond’s phone, before ==');
  await phone(desmond);
  eq('his phone holds the three', (await shiftOrders()).sort(), [ASHBY, VANT, HOLL].sort());
  await js(`(function(){ var a = HSFApp, sh = a.getShift(); var s = sh.stops.find(function (x) { return x.sharedOrderId === ${J(ASHBY)}; });
    s.flow.etaTextSent = true; s.flow.startedDriving = true; a.saveShift(); return 1; })()`);

  console.log('\n== Operator: MOVE A STOP ==');
  /* The same browser profile is Desmond's phone too: the Operator keeps its own keys, so nothing is cleared here. */
  await chrome.goto(API + '/operator/'); await wait(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Move stop ' + ${J(tail)};
    var np = document.getElementById('newPin'); if (np) np.value = '3131';
    document.getElementById('secretInput').value = ${J(OP)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  ok('Operator 5.0H.189.0', /OPERATOR_BUILD = 'Operator 5\.0H\.189\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));
  ok('TODAY: "Something changed today?" has MOVE A STOP TO ANOTHER DRIVER, before A DRIVER IS OUT',
    await waitFor(`document.querySelector('[data-rcv-tools] [data-act="mv-open"]')`, 30000) &&
    await js(`(function(){ var b = document.querySelectorAll('[data-rcv-tools] .btn'); return b[0] && b[0].getAttribute('data-act') === 'mv-open'; })()`));
  await js(`(function(){ var c = document.querySelector('[data-rcv-tools]'); if (c) c.scrollIntoView({ block: 'center' }); return 1; })()`);
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('move-stop-01-today-390');
  eq('MOVE A STOP', await click('[data-rcv-tools] [data-act="mv-open"]'), 'OK');
  ok('step 1 of 4: whose stop? Desmond, 3 stops left', await waitFor(`document.querySelector('#opSheet [data-mv-step="driver"] [data-act="mv-driver"][data-id="${desmond.id}"]')`, 10000) &&
    /3 stops left/.test(await sheetText()), await sheetText());
  await shot('move-stop-02-whose-390');
  eq('  Desmond', await click(`#opSheet [data-act="mv-driver"][data-id="${desmond.id}"]`), 'OK');
  ok('step 2 of 4: which stop? his three, each "Move to another driver"', await waitFor(`document.querySelectorAll('#opSheet [data-mv-step="stop"] [data-act="mv-stop"]').length === 3`, 15000),
    await sheetText());
  ok('  Ashby says Desmond had set off for it', /Henry Ashby.*had set off for it/.test(await sheetText()), await sheetText());
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('move-stop-03-which-390');
  eq('  Henry Ashby', await click(`#opSheet [data-act="mv-stop"][data-id="${ASHBY}"]`), 'OK');
  ok('step 3 of 4: who takes it? ranked drivers with Mose, and Hold', await waitFor(`document.querySelector('#opSheet [data-mv-step="who"] [data-act="mv-pick"][data-id="${max.id}"]')`, 30000) &&
    await has('#opSheet [data-act="mv-pick"][data-id="HOLD"]'), await sheetText());
  const maxSays = await js(`(document.querySelector('#opSheet [data-act="mv-pick"][data-id="${max.id}"]') || {}).innerText || ''`);
  ok('  Mose: a barn trip first, there about a time, starts his day', /barn trip, then there about \d{1,2}:\d{2} [AP]M/.test(maxSays) && /starts Mose’s day/.test(maxSays), maxSays);
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('move-stop-04-who-390');
  eq('  Mose', await click(`#opSheet [data-act="mv-pick"][data-id="${max.id}"]`), 'OK');
  ok('step 4 of 4: check: Mose’s day with Ashby NEW, what Desmond keeps (2 stops, as sent)', await waitFor(`document.querySelector('#opSheet [data-mv-step="check"] [data-mv-effect="${max.id}"] .la-stop--new')`, 30000) &&
    await has('#opSheet [data-mv-keeps="2"]') && /keeps 2 stops, as sent/.test(await sheetText()), await sheetText());
  ok('  the ETA line: "Desmond already texted Henry Ashby an arrival time; the customer text below replaces it." (no reason asked)',
    await has('#opSheet [data-mv-notice="ETA_ALREADY_TEXTED"]') && /already texted Henry Ashby an arrival time; the customer text below replaces it/.test(await sheetText()) &&
    !(await has('#mvReason [data-mv-warn="ETA_ALREADY_TEXTED"]')), await sheetText());
  ok('  the customer text is shown, and HSF does not send it', /The customer text \(HSF does not send it\)/.test(await sheetText()) &&
    /Mose will be bringing your Sophomore today/.test(await sheetText()), await sheetText());
  if (await has('#mvReason')) await js(`(function(){ var r = document.getElementById('mvReason'); r.value = 'Mose said yes by phone'; r.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  const okLabel = await js(`(document.querySelector('#opSheet [data-sheet-ok]') || {}).textContent || ''`);
  ok('  the button says where it goes: SEND TO MOSE’S PHONE (or SEND ANYWAY with a reason)', /^(SEND TO MOSE’S PHONE|SEND ANYWAY)$/.test(okLabel), okLabel);
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('move-stop-05-check-390');
  eq('SEND', await click('#opSheet [data-sheet-ok]'), 'OK');
  ok('done: "Moved", with TEXT HENRY and Copy the text', await waitFor(`document.querySelector('#opSheet [data-mv-step="done"] [data-act="mv-text-open"]')`, 30000) &&
    await has('#opSheet [data-act="mv-text-copy"]') && /TEXT HENRY/.test(await sheetText()), await sheetText());
  await shot('move-stop-06-done-390');
  const MROUTE = sql(`SELECT id FROM routes WHERE driver_id = ${lit(max.id)} AND route_date = ${lit(D)} AND status = 'APPROVED';`);
  if (MROUTE) ROUTES.push(MROUTE);
  eq('HSF: Ashby is PENDING on Mose’s sent route', sql(`SELECT COUNT(*) FROM route_stops WHERE route_id = ${lit(MROUTE)} AND order_id = ${lit(ASHBY)} AND status = 'PENDING';`), '1');
  eq('  a stop_moves row: Desmond to Mose, CLOSED on Desmond’s route (he had texted the ETA)',
    sql(`SELECT outcome || '|' || left_as FROM stop_moves WHERE order_id = ${lit(ASHBY)} AND from_driver_id = ${lit(desmond.id)} AND to_driver_id = ${lit(max.id)};`), 'MOVED|CLOSED');
  eq('  Desmond keeps Vantrease and Hollins, as sent', sql(`SELECT COUNT(*) FROM route_stops WHERE route_id = ${lit(DROUTE)} AND status = 'PENDING';`), '2');
  eq('  a draft text, never sent', sql(`SELECT status FROM recovery_texts WHERE order_id = ${lit(ASHBY)} ORDER BY created_at DESC LIMIT 1;`), 'DRAFT');

  console.log('\n== Desmond’s phone, after ==');
  await chrome.goto(API + '/?mv2=' + Date.now()); await wait(2500);
  await syncNow();
  eq('Ashby leaves his phone at once (his ETA text did not hold it)', (await shiftOrders()).sort(), [VANT, HOLL].sort());
  await render('#/home'); await wait(800);
  ok('Home says Henry Ashby went to another driver', await has('[data-problem="moved-away"]') && /Henry Ashby went to another driver/.test(await mainText()), (await mainText()).slice(0, 400));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('move-stop-07-driver-moved-away-390');
  eq('  OK', await click('[data-problem="moved-away"] [data-act="moved-away-ok"]'), 'OK'); await wait(500);
  ok('  and it is gone', !(await has('[data-problem="moved-away"]')));

  console.log('\n== Mose’s phone ==');
  await phone(max);
  eq('Ashby is on Mose’s phone', await shiftOrders(), [ASHBY]);
  await render('#/home'); await wait(800);
  ok('Home: "NEW STOP added by the office", Henry Ashby, from Desmond’s route', await has('[data-problem="office-added"]') &&
    /NEW STOP added by the office/.test(await mainText()) && /was on Desmond’s route/.test(await mainText()), (await mainText()).slice(0, 400));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('move-stop-08-driver-new-stop-390');
  await render('#/stops'); await wait(700);
  ok('the route list marks it "NEW · added by the office"', await has('[data-office-added-row]') && /NEW · added by the office/i.test(await mainText()), (await mainText()).slice(0, 300));
  await shot('move-stop-09-driver-route-list-390');
  await render('#/home'); await wait(500);
  eq('Open the new stop', await click('[data-problem="office-added"] [data-act="goto-stop"]'), 'OK'); await wait(900);
  await render('#/home'); await wait(700);
  ok('  once opened, the banner is gone', !(await has('[data-problem="office-added"]')));

  console.log('\n== Desmond finishes his day with two stops still open ==');
  /* He left the barn (a close needs a departure). */
  let dep = await api('/api/driver/readiness', { token: desmond.token, body: { date: D, action: 'DEPART', route_id: DROUTE } });
  for (const m of ((dep.data && dep.data.error && dep.data.error.missing) || [])) {
    await api('/api/driver/readiness', { token: desmond.token, body: { date: D, item_key: m.key, state: 'CONFIRMED', phase: 'DEPARTURE',
      route_id: DROUTE, write_key: 'mvs-' + stamp + '-rdy-' + m.key } });
  }
  await api('/api/driver/readiness', { token: desmond.token, body: { date: D, action: 'DEPART', route_id: DROUTE } });
  await phone(desmond);
  await js(`(function(){ var a = HSFApp, sh = a.getShift(); sh.startedAt = sh.startedAt || Date.now() - 3600000; sh.returnConfirmedAt = null; sh.returnKind = '';
    a.saveShift(); location.hash = '#/endroute'; a.render(); return 1; })()`);
  await wait(1200);
  await click('[data-act="confirm-return-barn"]'); await wait(1500);
  await waitFor(`document.querySelector('[data-act="finish-cash"]:not([disabled])')`, 15000);
  await click('[data-act="finish-cash"]'); await wait(1500);
  for (const k of ['HSF_SHIRT', 'MOISTURE_METER', 'EXTRA_WOOD']) { await click('[data-act="finish-gear"][data-key="' + k + '"][data-v="RETURNED"]'); await wait(600); }
  await waitFor(`document.querySelector('[data-act="finish-gear-next"]:not([disabled])')`, 15000);
  await click('[data-act="finish-gear-next"]'); await wait(1200);
  ok('FINISH DAY is grey: 2 stops are still open', await js(`!!(document.querySelector('#actionbar [data-act="finish-day"]') || {}).disabled`) &&
    /2 stops are still open/.test(await mainText()), (await mainText()).slice(0, 400));
  ok('  and not a dead end: "The office moved these / I’m not doing them"', await has('[data-problem="open-stops"] [data-act="finish-leave-open"]'), (await mainText()).slice(0, 400));
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('move-stop-10-finish-open-390');
  eq('The office moved these', await click('[data-act="finish-leave-open"]'), 'OK'); await wait(600);
  ok('  it names them and says they stay owed', await waitFor(`document.querySelector('[data-leave-list="2"]')`, 5000));
  eq('  "The office moved them to another driver"', await click('[data-act="leave-open-why"][data-v="OFFICE_MOVED"]'), 'OK'); await wait(900);
  ok('  the page says he is leaving them open, and FINISH DAY is live', await has('[data-left-open="2"]') &&
    await js(`!(document.querySelector('#actionbar [data-act="finish-day"]') || {}).disabled`), (await mainText()).slice(0, 400));
  eq('FINISH DAY', await click('#actionbar [data-act="finish-day"]'), 'OK');
  ok('the day closes', await waitFor(`document.querySelector('[data-day-closed="1"]')`, 20000), (await mainText()).slice(0, 400));
  await shot('move-stop-11-closed-390');
  eq('HSF has the day closed', sql(`SELECT COUNT(*) FROM route_day_close WHERE route_id = ${lit(DROUTE)};`), '1');
  eq('  Vantrease and Hollins are still PENDING (owed), nothing recorded there',
    sql(`SELECT COUNT(*) FROM route_stops WHERE route_id = ${lit(DROUTE)} AND status = 'PENDING';`) + '|' +
    sql(`SELECT COUNT(*) FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id WHERE s.route_id = ${lit(DROUTE)} AND s.status = 'PENDING';`), '2|0');
  eq('  the office has one problem per stop (DRIVER_LEFT_STOP)', sql(`SELECT COUNT(*) FROM exceptions e JOIN route_stops s ON s.id = e.route_stop_id
    WHERE s.route_id = ${lit(DROUTE)} AND e.type = 'DRIVER_LEFT_STOP' AND e.resolved = 0;`), '2');
} catch (err) {
  if (err && err.notRun) { notRun++; console.log('\nNOT RUN — ' + err.notRun); }
  else { failures++; console.log('FAIL the run threw  ' + String((err && err.stack) || err)); }
} finally {
  try {
    const [lat, lng] = barnBefore.split('|');
    sql(`UPDATE load_points SET latitude = ${lat === 'NULL' || lat === '' ? 'NULL' : Number(lat)}, longitude = ${lng === 'NULL' || lng === '' ? 'NULL' : Number(lng)} WHERE id = 'barn';`);
    sql(barnSettingBefore ? `UPDATE operator_settings SET value_json = ${lit(barnSettingBefore)} WHERE key = 'barn';`
      : `DELETE FROM operator_settings WHERE key = 'barn';`);
    for (const r of ROUTES) sql(`UPDATE driver_tracking_sessions SET ended_at = ${lit(new Date().toISOString())}, ended_by = 'DRIVER_STOPPED' WHERE route_id = ${lit(r)} AND ended_at IS NULL;
      UPDATE routes SET status = 'CANCELED' WHERE id = ${lit(r)};`);
    for (const o of ORDERS) sql(`UPDATE orders SET archived_at = ${lit(new Date().toISOString())}, archive_reason = 'move-stop browser fixture' WHERE id = ${lit(o)};`);
    sql(`DELETE FROM operator_settings WHERE key = ${lit('crew_intent:' + D)};`);
  } catch (e) { console.log('   (cleanup: ' + String(e.message || e).slice(0, 200) + ')'); }
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + (notRun ? '   NOT RUN ' + notRun : ''));
process.exit(failures ? 1 : 0);
