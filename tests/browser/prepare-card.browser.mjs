/* HOME LEADS WITH THE NEXT ROUTE (practice-eta-1, Driver 4.24.2 / v86, owner 2026-10-21).
 *
 * From the moment a route is sent until it is time to start it, Home is that route's "Prepare for <day>" card:
 * "<Day>: be at the barn by H:MM", the stops, and Prepare for <day> (or "You're set for <day>." once prepared).
 * On the route's own day Start today takes over, and it still asks for the wheelbarrow, the strap and the meter
 * fresh, whatever was ticked days before. With two routes coming up the nearest leads and the later one is a
 * quiet line. Practice never hides the card: after practice, Home is the prepare card again.
 *
 * Walked for a route 1 day out, 3 days out, later today, prepared early, and after practice, at 390 x 844.
 * Screenshots: prepare-card-* (tests/browser/artifacts).
 *
 *   node tests/browser/prepare-card.browser.mjs */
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
const js = (src) => chrome.eval(src);
/* barn-checkin-1 (Driver 4.46.0) asks "I'm at the barn" first on the route's own morning. This suite is about what comes
   after it, so the phone holds his check-in for that day, as it does once he has tapped it (barn-checkin.browser covers
   the tap itself). move-stop-1 gate: this suite still expected Start today first. */
const checkedIn = (day) => chrome.eval(`(function(){ var st = null; try { st = HSF.shared.status(); } catch (e) { st = null; }
  var id = (st && st.driver && st.driver.id) || (JSON.parse(localStorage.getItem('hsfDriverIdentity_v1') || 'null') || {}).id || null;
  var d = ${JSON.stringify(day || '')} || (window.HSFApp && HSFApp.routeShape && (HSFApp.routeShape().routeDate || HSFApp.routeShape().route_date)) || '';
  if (!d) return 'NO_DAY';
  var s = JSON.parse(localStorage.getItem('hsfBarnCheckin_v1') || 'null') || { days: {}, outbox: [] }; s.days = s.days || {};
  s.days[d] = { driver: id, route_id: null, at: new Date().toISOString(), verdict: 'ON_SITE', synced: true };
  localStorage.setItem('hsfBarnCheckin_v1', JSON.stringify(s)); if (window.HSFApp) HSFApp.render(); return 1; })()`);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const dayName = (d) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
const home = async () => {
  await render('#/home'); await wait(500);
  return JSON.parse(await js(`JSON.stringify((function(){
    var mains = Array.prototype.filter.call(document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary'), function (b) { return b.offsetParent !== null; });
    return { kicker: ((document.querySelector('#main .rd-kicker') || {}).textContent || '').trim(), h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
      main: mains.map(function (b) { return b.innerText.replace(/\\s+/g, ' ').trim(); }), text: (document.getElementById('main') || {}).innerText || '',
      later: (document.querySelector('[data-later-route]') || {}).textContent || '' }; })())`));
};

async function sendDay(date, driverId, tag) {
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES', requested_start: '06:45' } });
  await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'prep-' + tag + stamp, customer_name: 'Pat Zzprep' + tag + tail,
    phone: '(555) 022' + tag.length + '-' + tail, address: (10 + tag.length) + ' Invented Prep Rd, Cumming, GA 30040', service: 'STACKED', requested_date: date,
    expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const offered = await api('/api/operator/plan?date=' + date);
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'prep-' + tag + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
    objective: offered.data.plan.objective, engine: offered.data.plan.engine } });
  return sent.status === 200;
}

try {
  await chrome.setViewport(390, 844);
  /* emptyDays' days are not adjacent or ordered: the nearest is D1. */
  const [D1, D2] = (await emptyDays(async (p) => (await api(p)).data, { seed: 12102, count: 2 })).sort();
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Prep Driver ' + tail, phone: '(555) 0229-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Prepare-card fixture. Not a real measurement.' } });
  ok('two routes are sent (' + D1 + ', ' + D2 + ')', await sendDay(D1, driverId, 'a') && await sendDay(D2, driverId, 'bb'));

  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J('ZZ Prep Driver ' + tail)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
  await setToday(addDays(D1, -1));
  await syncNow();
  eq('the phone holds the nearest route', await js(`HSFApp.getShift().sharedRoute && HSFApp.getShift().sharedRoute.routeDate`), D1);

  console.log('\n== 1 day out ==');
  let h = await home();
  eq('  "Tomorrow, <day>"', h.kicker, 'Tomorrow, ' + dayName(D1));
  ok('  be at the barn by H:MM', /^Be at the barn by \d{1,2}:\d{2} (AM|PM)$/.test(h.h1), h.h1);
  ok('  the stops', /\b1 stop\b/.test(h.text), h.text);
  eq('  Prepare for tomorrow', h.main, ['Prepare for tomorrow']);
  ok('  the later route is a quiet line', h.later === 'Also coming up: ' + dayName(D2) + '.', h.later);
  await chrome.screenshot('prepare-card-1-day-out');

  console.log('\n== 3 days out ==');
  await setToday(addDays(D1, -3));
  h = await home();
  eq('  "<Day>"', h.kicker, dayName(D1));
  ok('  be at the barn by H:MM', /^Be at the barn by /.test(h.h1), h.h1);
  eq('  Prepare for <day>', h.main, ['Prepare for ' + dayName(D1)]);
  await chrome.screenshot('prepare-card-3-days-out');
  /* Prepared three days early: the ticks are kept. */
  await click('#actionbar [data-act="goto-checkapp"]'); await wait(600);
  await click('[data-gear="youbring"] input[data-key="barrow"]'); await wait(300);
  await click('[data-gear="youbring"] input[data-key="strap"]'); await wait(300);
  /* release-m-2 (owner 2026-10-24): the blower or broom is the third, on the same level. */
  await click('[data-gear="youbring"] input[data-key="blower"]'); await wait(300);
  await click('#actionbar [data-act="rd-ready"]'); await wait(1500);
  h = await home();
  eq('  prepared: You\'re set for <day>', h.h1, 'You’re set for ' + dayName(D1) + '.');
  await chrome.screenshot('prepare-card-3-days-out-set');

  console.log('\n== after practice ==');
  await setToday(addDays(D1, -1));
  await render('#/practice'); await wait(600);
  await click('[data-act="practice-start"][data-scenario="typical"]'); await wait(700);
  ok('  in practice', await js(`HSFApp.isPracticeMode()`));
  await render('#/practice'); await wait(400);
  await click('[data-act="practice-exit"]'); await wait(800);
  h = await home();
  ok('  practice left: Home is the prepare card again', /^Tomorrow, /.test(h.kicker) && (/^Be at the barn by /.test(h.h1) || /^You’re set for /.test(h.h1)), h);
  eq('  the route is still the one the phone holds', await js(`HSFApp.getShift().sharedRoute && HSFApp.getShift().sharedRoute.routeDate`), D1);
  await chrome.screenshot('prepare-card-after-practice');

  console.log('\n== later today: Start today takes over, and asks fresh ==');
  await setToday(D1); await checkedIn(D1);
  h = await home();
  eq('  Today, <day>', h.kicker, 'Today, ' + dayName(D1));
  eq('  Start today', h.main, ['Start today']);
  ok('  the later route is still named quietly', h.later === 'Also coming up: ' + dayName(D2) + '.', h.later);
  await chrome.screenshot('prepare-card-later-today');
  await click('#actionbar [data-act="goto-start"]'); await wait(1500);
  const ticks = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main [data-gear="barn"] .rd-tick'), function (b) { return [b.getAttribute('data-key'), b.getAttribute('aria-pressed')]; }))`));
  ok('  ticked days early, Start today still asks the wheelbarrow, the strap, the blower or broom and the meter fresh', ticks.length >= 4 && ticks.every((t) => t[1] === 'false'), ticks);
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
