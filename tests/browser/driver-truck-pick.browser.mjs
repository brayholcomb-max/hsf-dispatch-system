/* WHICH TRUCK ARE YOU BRINGING? (truck-pick-1, Driver 4.25.0 / v87, owner 2026-10-21)
 *
 * Lowell texted "I'll be taking my dad's truck for the deliveries". The owner: "He should be able to select which truck
 * he's choosing when he goes into the app." Walked at 390 x 844 on a real sent route:
 *
 *   a driver with two trucks opens Prepare for tomorrow and is asked "Which truck are you bringing tomorrow?" first,
 *   one big button per truck and "A different truck"; a tap records DRIVER_CHOSE on the server and the card shows
 *   "Truck: <it>" with Change; Change asks again; Start today shows the same row;
 *   "A different truck" is the typed truck form, and saving it puts that truck on his list as the day's answer;
 *   at 200% text the buttons grow and nothing scrolls sideways;
 *   a driver with one truck sees nothing new.
 *
 * Screenshots: truck-pick-* (tests/browser/artifacts).
 *
 *   node tests/browser/driver-truck-pick.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');

/* barn-checkin-1 (Driver 4.46.0) asks "I'm at the barn" first on the route's own morning. This suite is about what comes
   after it, so the phone holds his check-in for that day, as it does once he has tapped it (barn-checkin.browser covers
   the tap itself). move-stop-1 gate: these suites still expected Start today first. */
const checkedIn = (day) => chrome.eval(`(function(){ var st = null; try { st = HSF.shared.status(); } catch (e) { st = null; }
  var id = (st && st.driver && st.driver.id) || (JSON.parse(localStorage.getItem('hsfDriverIdentity_v1') || 'null') || {}).id || null;
  var d = ${JSON.stringify(day || '')} || (window.HSFApp && HSFApp.routeShape && (HSFApp.routeShape().routeDate || HSFApp.routeShape().route_date)) || '';
  if (!d) return 'NO_DAY';
  var s = JSON.parse(localStorage.getItem('hsfBarnCheckin_v1') || 'null') || { days: {}, outbox: [] }; s.days = s.days || {};
  s.days[d] = { driver: id, route_id: null, at: new Date().toISOString(), verdict: 'ON_SITE', synced: true };
  localStorage.setItem('hsfBarnCheckin_v1', JSON.stringify(s)); if (window.HSFApp) HSFApp.render(); return 1; })()`);
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const page = async () => JSON.parse(await js(`JSON.stringify((function(){
  var q = document.querySelector('#main [data-day-truck-q]');
  var row = document.querySelector('#main [data-day-truck]');
  return {
    hash: location.hash,
    h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
    question: q ? (q.querySelector('h1') || {}).textContent : null,
    options: q ? Array.prototype.map.call(q.querySelectorAll('[data-act="daytruck-pick"]'), function (b) {
      return { id: b.getAttribute('data-truck'), text: b.textContent.trim(), on: b.getAttribute('aria-pressed') === 'true',
               h: b.getBoundingClientRect().height }; }) : [],
    other: q ? !!q.querySelector('[data-act="daytruck-other"]') : false,
    row: row ? row.innerText.replace(/\\s+/g, ' ').trim() : null,
    rowTruck: row ? row.getAttribute('data-truck') : null,
    gear: !!document.querySelector('#main [data-gear="youbring"]'),
    sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
  }; })())`));
const pair = async (driverId, token, name) => {
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(name)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
};
const dayRow = async (date, driverId) => ((((await api('/api/operator/day-truck?date=' + date)).data || {}).drivers || [])
  .find((d) => d.driver_id === driverId)) || {};

try {
  await chrome.setViewport(390, 844);
  /* One sent day per driver, so the planner cannot put one driver's customer on the other's route. */
  const [D1, D2] = (await emptyDays(async (p) => (await api(p)).data, { seed: 6107, count: 2 })).sort();
  const mk = async (name, phone) => (await api('/api/operator/drivers', { body: { display_name: name, phone,
    training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
  const truck = async (driverId, extra) => {
    const r = await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
      evidence_note: 'Truck-pick fixture. Not a real measurement.', ...extra } });
    return r.data && (r.data.truck_id || (r.data.truck && r.data.truck.id));
  };
  const two = await mk('Lowell Zzpickb ' + tail, '(555) 035-' + tail);
  const one = await mk('Solo Zzpickb ' + tail, '(555) 036-' + tail);
  const FRONTIER = await truck(two.driver_id, { name: 'Truck', year: '2016', make: 'Nissan', model: 'Frontier' });
  const SOLO_TRUCK = await truck(one.driver_id, { name: 'ZZ Ranger', year: '2019', make: 'Ford', model: 'Ranger' });

  /* Each day is sent while the driver has one truck, the way Lowell's was. */
  const sendDay = async (date, d, i) => {
    await api('/api/operator/availability', { body: { date, driver_id: d.driver_id, response: 'YES', requested_start: '06:45' } });
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'tpick-' + i + stamp,
      customer_name: 'Pat Zztruckpick' + i + tail, phone: '(555) 037' + i + '-' + tail, address: (20 + i) + ' Invented Pick Rd, Cumming, GA 30040',
      service: 'STACKED', requested_date: date, expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await api('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: d.driver_id, date } });
    const offered = await api('/api/operator/plan?date=' + date);
    const sent = await api('/api/operator/plan', { body: { date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'tpick-' + i + '-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
      objective: offered.data.plan.objective, engine: offered.data.plan.engine } });
    return sent.status;
  };
  eq('the two-truck driver\u2019s day is sent', await sendDay(D1, two, 0), 200);
  eq('the one-truck driver\u2019s day is sent', await sendDay(D2, one, 1), 200);
  /* Then his father's truck goes on his list. */
  const SILVERADO = await truck(two.driver_id, { add: true, name: "Dad's Silverado", year: '2018', make: 'Chevrolet', model: 'Silverado 1500' });
  ok('the two-truck driver now has his father’s too', !!SILVERADO && SILVERADO !== FRONTIER, { FRONTIER, SILVERADO });

  console.log('\n== two trucks: Prepare for tomorrow asks which one first ==');
  await pair(two.driver_id, two.device_token, 'Lowell Zzpickb ' + tail);
  await setToday(addDays(D1, -1));
  await syncNow();
  eq('the phone holds the route', await js(`HSFApp.getShift().sharedRoute && HSFApp.getShift().sharedRoute.routeDate`), D1);
  await render('#/checkapp'); await wait(1800); await render(); await wait(400);
  let p = await page();
  eq('  the question', p.question, 'Which truck are you bringing tomorrow?');
  eq('  one button per truck, by name', p.options.map((o) => o.text).sort(), ['2016 Nissan Frontier', "Dad's Silverado"].sort());
  ok('  big enough to tap', p.options.every((o) => o.h >= 56), p.options);
  ok('  nothing is picked for him', p.options.every((o) => !o.on), p.options);
  eq('  and "A different truck"', p.other, true);
  eq('  the gear ticks wait for the answer (one task per screen)', p.gear, false);
  await chrome.screenshot('truck-pick-1-question');

  await click(`[data-act="daytruck-pick"][data-truck="${SILVERADO}"]`); await wait(1800); await render(); await wait(300);
  p = await page();
  eq('  tapped: the card shows the truck', p.row, "Truck: Dad's Silverado Change");
  eq('  for the Silverado', p.rowTruck, SILVERADO);
  eq('  and the gear ticks are next', p.gear, true);
  let r = await dayRow(D1, two.driver_id);
  eq('  the server has his answer', r.chosen_truck_id, SILVERADO);
  eq('  as his own choice', r.chosen_by, 'DRIVER_CHOSE');
  eq('  which the Operator labels', r.chosen_by_words, 'Lowell chose');
  const board = await api('/api/operator/assignment-board?date=' + D1);
  const br = ((board.data && board.data.drivers) || []).find((d) => d.driver_id === two.driver_id) || {};
  eq('  the Operator’s list says "(Lowell chose)" beside the truck', [br.truck_described_as, br.truck_chosen_words], ["Dad's Silverado", 'Lowell chose']);
  await chrome.screenshot('truck-pick-2-chosen');

  console.log('\n== Change asks again ==');
  await click('#main [data-act="daytruck-change"]'); await wait(500);
  p = await page();
  eq('  the question again', p.question, 'Which truck are you bringing tomorrow?');
  eq('  with the Silverado marked', p.options.filter((o) => o.on).map((o) => o.id), [SILVERADO]);
  await click(`[data-act="daytruck-pick"][data-truck="${FRONTIER}"]`); await wait(1800); await render(); await wait(300);
  p = await page();
  eq('  now the Frontier', p.row, 'Truck: 2016 Nissan Frontier Change');
  eq('  on the server too', (await dayRow(D1, two.driver_id)).chosen_truck_id, FRONTIER);

  console.log('\n== at 200% text ==');
  await js(`(function(){ document.documentElement.style.fontSize = '200%'; return 1; })()`);
  await click('#main [data-act="daytruck-change"]'); await wait(500);
  p = await page();
  ok('  the buttons grow with the text', p.options.every((o) => o.h >= 100), p.options);
  eq('  and nothing scrolls sideways', p.sideways, false);
  await chrome.screenshot('truck-pick-3-large-text');
  await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);

  console.log('\n== "A different truck" is the typed form, and it goes on his list ==');
  await click('#main [data-act="daytruck-other"]'); await wait(700);
  eq('  the truck form', (await page()).hash, '#/truck');
  await js(`(function(){
    function set(bind, v) { var e = document.querySelector('[data-bind="' + bind + '"]'); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }
    set('settings.truck.year', '2015'); set('settings.truck.make', 'Toyota'); set('settings.truck.model', 'Tundra ' + ${J(tail)});
    return 1; })()`);
  await click('[data-act="truck-reason"][data-v="TEMPORARY TRUCK"]'); await wait(300);
  await click('[data-act="truck-impact"][data-v="UNKNOWN"]'); await wait(300);
  eq('  saved', await click('#actionbar [data-act="truck-change-save"]'), 'OK');
  await wait(2000); await render(); await wait(400);
  p = await page();
  eq('  back on the Prepare card', p.hash, '#/checkapp');
  eq('  showing the truck he typed', p.row, 'Truck: 2015 Toyota Tundra ' + tail + ' Change');
  r = await dayRow(D1, two.driver_id);
  ok('  it is his answer on the server', r.chosen_by === 'DRIVER_CHOSE' && r.chosen_truck_id && r.chosen_truck_id !== FRONTIER &&
    r.chosen_truck_id !== SILVERADO, r);
  eq('  and the third truck on his list', (r.options || []).length, 3);
  ok('  with capacity UNKNOWN until HSF knows', (r.options || []).some((o) => o.truck_id === r.chosen_truck_id && o.capacity_evidence === 'UNKNOWN'), r.options);

  console.log('\n== Start today shows the same answer ==');
  await setToday(D1); await checkedIn(D1);
  await render('#/start'); await wait(1500); await render(); await wait(300);
  p = await page();
  eq('  "Truck: <it>" with Change on Start today', p.row, 'Truck: 2015 Toyota Tundra ' + tail + ' Change');
  await chrome.screenshot('truck-pick-4-start');
  await setToday(null);

  console.log('\n== one truck: nothing new ==');
  await pair(one.driver_id, one.device_token, 'Solo Zzpickb ' + tail);
  await setToday(addDays(D2, -1));
  await syncNow();
  eq('the one-truck phone holds the route', await js(`HSFApp.getShift().sharedRoute && HSFApp.getShift().sharedRoute.routeDate`), D2);
  await render('#/checkapp'); await wait(1800); await render(); await wait(300);
  p = await page();
  eq('  no question', p.question, null);
  eq('  no truck row', p.row, null);
  eq('  Prepare for tomorrow as before', p.h1, 'Prepare for tomorrow');
  eq('  the gear ticks are right there', p.gear, true);
  await setToday(D2); await checkedIn(D2);
  await render('#/start'); await wait(1200);
  p = await page();
  eq('  Start today asks no truck question', p.question, null);
  ok('  and keeps its old truck line', /Different truck today\? Tap here/.test(await js(`(document.getElementById('main') || {}).innerText || ''`)));
  eq('  the server has no choice for him (one truck needs none)', (await dayRow(D2, one.driver_id)).chosen_by, 'AUTO_ONLY_TRUCK');
  void SOLO_TRUCK;
  await chrome.screenshot('truck-pick-5-one-truck');
  await setToday(null);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
