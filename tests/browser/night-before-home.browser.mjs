/* THE NIGHT BEFORE, THE PHANTOM STOP, THE WORDS AT THE DOOR, AND FULL SCREEN (livefix-3-store-4, Driver 4.20.14 / v80).
 *
 * On the real Driver app in a real browser, against the dev server, at 390 and 320 px wide:
 *   1. TOBIN (2026-10-15): a phone "started" on an earlier day with no route, holding a blank stop typed by hand,
 *      downloads a route for a later day with ONE customer. Home holds one stop, shows no shift progress, no
 *      "0 of 2", no "Go to"; it says Prepare for <customer> with the route's day, and that opens Ready for
 *      tomorrow. The Stops tile and the Stops screen do not invite starting; the customer can be looked at but
 *      not driven to (no ETA text the night before). (Fails on 7e27767d.)
 *   2. a phone that already HOLDS the route with the stray stop in it is tidied on the next sync.
 *   3. on the route's own day Home is the normal flow again: START TODAY, Stops 0 of 1 done.
 *   4. a route with several stops says Prepare for tomorrow: N stops (and the weekday when it is not tomorrow).
 *   5. the agenda and the moisture wording are on the screen, large, not folded away, each with its own
 *      required tap; the step does not move on without it.
 *   6. one full-screen viewer: a package photo and a QR code open full screen and close on a tap, Escape and
 *      Back; the QR is large on a white quiet zone; the order opens in big type with no phone number.
 * Creates ZZ fixture drivers, trucks and orders on an empty far-future fixture Saturday.
 *
 * driver-redesign-1 (Driver 4.23.0, owner-approved design 2026-10-18): the same rules on the redrawn screens. The
 * night before, Home is one title and ONE red button (no tiles: they moved to Help); the agenda is five tick rows in
 * the SOP's own words, the moisture words on a light card, each with its own answer; the design's order is agenda,
 * moisture, placement.
 *
 *   node tests/browser/night-before-home.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { TICK_GEAR_JS } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const until = async (cond, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(cond)) return true; await wait(150); } return false; };
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const vis = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return false; var r = e.getBoundingClientRect(); var cs = getComputedStyle(e);
  return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && !e.closest('details:not([open])'); })()`);
const mainText = () => js(`(document.getElementById('main') || document.body).innerText + '\\n' + ((document.getElementById('actionbar') || {}).innerText || '')`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const shiftNow = async () => JSON.parse(await js(`JSON.stringify((function(){ var s = HSFApp.getShift(); return { stops: s.stops.map(function (x) { return { id: x.id, name: x.name, shared: !!x.sharedOrderId }; }),
  startedAt: s.startedAt, startRouteSent: s.startRouteSent, manualMode: !!s.manualMode, routeDate: s.sharedRoute && s.sharedRoute.route_date }; })())`));
const hScroll = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);
/* Pretend today is a given business day: only "today" moves; any instant asked about keeps its real day. */
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);

async function makeDriver(name, orders, day) {
  const dv = await api('/api/operator/drivers', { body: { display_name: name + ' ' + tail, phone: '(555) 016-' + tail.slice(0, 3) + orders.length,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Night-before fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: day, driver_id: driverId, response: 'YES' } });
  const orderIds = [];
  for (let i = 0; i < orders.length; i++) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'nbh-' + stamp + name.replace(/\W/g, '') + i,
      customer_name: orders[i], phone: '(555) 01' + (60 + i) + '-' + tail, address: (70 + i) + ' Invented Night Ln, Cumming',
      service: 'STACKED', requested_date: day, payment_preference: 'CASH', expected_home: 'YES',
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    orderIds.push(o.data.order_id);
    await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: day } });
  }
  return { driverId, token: dv.data.device_token, orderIds };
}
async function pairPhone(token, name, extra = '') {
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1200);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: ${J(name)},
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); ${extra} return 1; })()`);
  await chrome.goto(API + '/'); await wait(2000);
  await js(TICK_GEAR_JS);
}
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };

try {
  await chrome.setViewport(390, 844);
  const [DAY, DAY2] = await emptyDays(async (p) => (await api(p)).data, { seed: 10614, count: 2 });
  const MIKE = 'ZZ Mike Nightly ' + tail;
  const one = await makeDriver('ZZ Nightone', [MIKE], DAY);
  const two = await makeDriver('ZZ Nighttwo', ['ZZ Ann Twostop ' + tail, 'ZZ Bo Twostop ' + tail], DAY2);
  const approve = async (day) => {
    const offered = await api('/api/operator/plan?date=' + day);
    return api('/api/operator/plan', { method: 'POST', body: { date: day, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'nbh-' + stamp + day, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  };
  const sent = await approve(DAY);
  const sent2 = await approve(DAY2);
  ok('the fixture days (' + DAY + ', ' + DAY2 + ', later than today) are approved', sent.status === 200 && sent2.status === 200, [sent.data, sent2.data]);

  console.log('\n== 1. Tobin: started on an earlier day with no route, a blank stop typed by hand, then a one-customer route for a later day ==');
  /* What the phone held at 6:48 PM: a start (the start notice or a chosen no-route day), and a blank stop that
     Add a stop put on the phone, made an hour ago today (its id carries the time, like the app's own). */
  const blankId = 's' + (Date.now() - 3600e3).toString(36) + 'tobin1';
  /* The phone's "today" is the evening before the fixture day (fixture Saturdays are decades ahead; a route
     more than 14 days out keeps the old behaviour, see section 3b). */
  const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
  const EVE = addDays(DAY, -1);
  await pairPhone(one.token, 'ZZ Nightone', `localStorage.setItem('hsf_driver_shift_v1', JSON.stringify({ driverName: 'ZZ Nightone',
      startedAt: Date.now() - 3500e3, startedDay: ${J(EVE)}, startRouteSent: true, manualMode: true, startChecklist: { truck: true },
      stops: [{ id: ${J(blankId)}, name: '', address: '', phone: '', status: 'PENDING', flow: { step: 'navigate' }, result: {} }] }));`);
  /* The app syncs by itself on open, so the route has usually arrived by now; a manual sync makes sure. */
  await setToday(EVE);
  await syncNow();
  await render('#/home'); await wait(500);
  let sh = await shiftNow();
  eq('after the route arrives the phone holds exactly the route\'s stop (1, not 2)', sh.stops.map((s) => s.shared), [true]);
  eq('  and it is the route\'s customer', sh.stops.map((s) => s.name), [MIKE]);
  eq('  for the fixture day', sh.routeDate, DAY);
  eq('the start from the earlier day is taken back (no start, no start notice, no no-route day)', [sh.startedAt, sh.startRouteSent, sh.manualMode], [null, false, false]);
  const home = await mainText();
  ok('Home shows no shift progress line', !(await js(`!!document.querySelector('#main .shiftline')`)), home.slice(0, 300));
  ok('  and no "0 of 2" / "of 1 stops" anywhere', !/\b\d+ of \d+ stops?\b/.test(home) && !/0 of 2/.test(home), home.slice(0, 400));
  ok('  and no "Go to" a customer', !/Go to /i.test(home), home.slice(0, 400));
  ok('  and no START TODAY', !/START TODAY/.test(home));
  const dayName = new Date(DAY + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const prep = await js(`(function(){ var w = document.querySelector('#main [data-home][data-night-before]'); var b = document.querySelector('#actionbar .btn--primary');
    return w && b ? { act: b.getAttribute('data-act'), text: b.innerText.replace(/\\s+/g, ' ').trim(), cls: b.className, day: w.getAttribute('data-night-before'),
      card: w.innerText } : null; })()`);
  ok('Home the night before: the day, the barn or the route, and ONE button: Prepare for tomorrow',
    !!prep && prep.text === 'Prepare for tomorrow' && /btn--primary/.test(prep.cls) && prep.card.toLowerCase().indexOf(dayName.toLowerCase()) > -1 && prep.day === DAY, prep);
  eq('  it is the only red button on Home', await js(`document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary').length`), 1);
  ok('  no em dash in what it says', !!prep && (prep.text + prep.card).indexOf('\u2014') === -1, prep);
  ok('  "1 stop", and no tiles (they are on Help)', /\b1 stop\b/.test(prep && prep.card) && !(await js(`!!document.querySelector('#main .hubgrid')`)), prep);
  ok('Help has what the tiles had (Prepare is Home\'s button; the departure checklist, practice, settings, photos)', await (async () => {
    await render('#/help'); await wait(300);
    const h = await js(`['goto-readiness','goto-practice','goto-setup','goto-resources'].every(function (a) { return !!document.querySelector('#main [data-act="' + a + '"]'); })`);
    await render('#/home'); await wait(300); return h; })());
  ok('no sideways scroll at 390', !(await hScroll()));
  await chrome.screenshot('night-before-home-390');  ok('no sideways scroll at 390', !(await hScroll()));
  await chrome.screenshot('night-before-home-390');
  await chrome.setViewport(320, 700); await render(); await wait(400);
  ok('no sideways scroll at 320, and the Prepare button is not cut off', !(await hScroll()) &&
    await js(`(function(){ var b = document.querySelector('#actionbar .btn--primary'); var r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1 && b.scrollWidth <= b.clientWidth + 2; })()`));
  await chrome.screenshot('night-before-home-320');
  await chrome.setViewport(390, 844); await render(); await wait(300);
  eq('tapping it opens Prepare for tomorrow', [await click('#actionbar .btn--primary'), await js('location.hash')], ['OK', '#/checkapp']);
  await wait(600);
  ok('  which has the wheelbarrow and the strap and the stops', /My wheelbarrow/.test(await mainText()) && /My strap/.test(await mainText()) && (await mainText()).indexOf(MIKE) > -1);
  await render('#/stops'); await wait(500);
  const bar = await js(`(function(){ var b = document.querySelector('#actionbar button'); return b ? b.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
  ok('the Stops screen\'s big button is Prepare, not Go to', bar.indexOf('Prepare for tomorrow') === 0, bar);
  const sid = sh.stops[0].id;
  await render('#/stop/' + sid); await wait(500);
  ok('the customer can be looked at the night before', await js(`!!document.querySelector('[data-stop-preview]')`));
  ok('  with no START DRIVING and no ETA text to send', !(await js(`!!document.querySelector('[data-act="start-driving"], [data-act="prearrival-text"]')`)));
  ok('  and it says when the route starts', new RegExp('This route is for ' + dayName + '\\. Start it that morning\\.').test(await mainText()));
  ok('the START actions refuse a later day\'s route (start-route-now)', await js(`(function(){ var t0 = HSFApp.getShift().startedAt; document.body.insertAdjacentHTML('beforeend', '<button id="zzStart" data-act="start-route-now"></button>');
    document.getElementById('zzStart').click(); document.getElementById('zzStart').remove(); return HSFApp.getShift().startedAt === t0 && !HSFApp.getShift().startedAt; })()`));
  ok('  and the start notice (mark-startroute-sent)', await js(`(function(){ document.body.insertAdjacentHTML('beforeend', '<button id="zzNotice" data-act="mark-startroute-sent"></button>');
    document.getElementById('zzNotice').click(); document.getElementById('zzNotice').remove(); return !HSFApp.getShift().startedAt && !HSFApp.getShift().startRouteSent; })()`));

  console.log('\n== 2. a phone that already holds the route with a stray stop in it ==');
  await js(`(function(){ var s = HSFApp.getShift(); s.stops.push({ id: ${J('s' + (Date.now() - 86400e3 * 2).toString(36) + 'tobin2')}, name: '', address: '', phone: '',
    status: 'PENDING', flow: { step: 'navigate' }, result: {} }); s.startedAt = Date.now() - 86400e3 * 2; s.startedDay = ${J(addDays(DAY, -3))};
    s.startRouteSent = true; HSFApp.saveShift(); return 1; })()`);
  await chrome.goto(API + '/#/home'); await wait(2200);
  await setToday(EVE);
  await syncNow(); await render('#/home'); await wait(400);
  sh = await shiftNow();
  eq('the next sync takes the stray stop off, and the old start with it', [sh.stops.length, sh.startedAt], [1, null]);
  ok('  Home is the night before again', !!(await js(`!!document.querySelector('#main [data-home][data-night-before]')`)));

  console.log('\n== 3. on the route\'s own day: the normal flow, exactly as before ==');
  await setToday(DAY); await checkedIn(DAY); await render('#/home'); await wait(400);
  ok('Home offers Start today', await js(`!!document.querySelector('#actionbar [data-act="goto-start"].btn--primary')`), (await mainText()).slice(0, 300));
  ok('  and no night-before Home', !(await js(`!!document.querySelector('#main [data-home][data-night-before]')`)));
  await render('#/stop/' + sid); await wait(400);
  /* driver-parity-1: a real stop starts with its arrival-time text (the map buttons are there to read the time). */
  ok('  and the stop is a real stop (drive there: the arrival-time text, the map buttons)', !(await js(`!!document.querySelector('[data-stop-preview]')`)) && /Google Maps/.test(await mainText()) && /your arrival time/.test(await mainText()));
  await setToday(null);

  console.log('\n== 3b. a route dated more than 14 days out keeps the old behaviour (the gate\'s fixture days) ==');
  await render('#/home'); await wait(300);
  ok('with the real date (' + DAY + ' is decades ahead) Home is the ordinary START TODAY, no Prepare card',
    !(await js(`!!document.querySelector('#main [data-home][data-night-before]')`)) && await js(`!!document.querySelector('#actionbar [data-act="goto-start"]')`));
  await setToday(addDays(DAY, -14)); await render('#/home'); await wait(300);
  ok('  14 days before it, it is the Prepare card', await js(`!!document.querySelector('#main [data-home][data-night-before]')`));
  await setToday(addDays(DAY, -15)); await render('#/home'); await wait(300);
  ok('  15 days before it, the old behaviour', !(await js(`!!document.querySelector('#main [data-home][data-night-before]')`)));
  await setToday(null);

  console.log('\n== 4. several stops: Prepare for tomorrow: N stops ==');
  await pairPhone(two.token, 'ZZ Nighttwo');
  await setToday(addDays(DAY2, -3));
  await syncNow(); await render('#/home'); await wait(400);
  const dayName2 = new Date(DAY2 + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  let label = await js(`(function(){ var b = document.querySelector('#actionbar .btn--primary'); return b ? b.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
  eq('two stops, days away: Prepare for ' + dayName2, label, 'Prepare for ' + dayName2);
  ok('  and Home counts both customers', /\b2 stops\b/.test(await mainText()));
  const eve = await js(`HSFBusinessDate.addDays(${J(DAY2)}, -1)`);
  await setToday(eve); await render('#/home'); await wait(300);
  label = await js(`(function(){ var b = document.querySelector('#actionbar .btn--primary'); return b ? b.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
  eq('the evening before: Prepare for tomorrow', label, 'Prepare for tomorrow');
  await chrome.screenshot('night-before-home-two-stops-390');
  await setToday(null);

  console.log('\n== 5. the agenda and the moisture words, in their face ==');
  await setToday(DAY2);
  const s2 = (await shiftNow()).stops[0].id;
  await js(`(function(){ var s = HSFApp.stopById(${J(s2)}); s.flow.parked = true; s.flow.startedDriving = true; s.flow.present = true; s.flow.cardReviewed = true;
    s.flow.enoughWood = true; s.flow.step = 'agenda'; s.flow.far = 'agenda'; s.flow.checks = {}; HSFApp.saveShift(); location.hash = '#/stop/' + ${J(s2)}; HSFApp.render(); return 1; })()`);
  await wait(500);
  /* Owner walkthrough round 2 (2026-10-22): the agenda is the one statement shown big on the door page before he walks
     up, in the owner's words; the agenda page asks one question, "Did you say it?", Yes or No. */
  await js(`(function(){ var s = HSFApp.stopById(${J(s2)}); s.flow.step = 'door'; s.flow.present = null; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  const stmt = JSON.parse(await js(`JSON.stringify((function(){ var b = document.querySelector('[data-agenda-statement]'); if (!b) return null;
    return { text: b.textContent, size: parseFloat(getComputedStyle(b).fontSize), folded: !!b.closest('details') }; })())`));
  ok('the agenda is on the door page, in the owner\'s words, big, not folded away', !!stmt && /In order to make the best use of your time/.test(stmt.text) &&
    /show me where you want the wood/.test(stmt.text) && /100% satisfied, we.ll collect payment/.test(stmt.text) && /Does that work for you\?/.test(stmt.text) &&
    stmt.size >= 24 && !stmt.folded && stmt.text.indexOf('\u2014') === -1, stmt);
  ok('no sideways scroll on the door at 390', !(await hScroll()));
  await chrome.screenshot('agenda-step-390');
  await click('#actionbar [data-act="flow-present"][data-v="yes"]'); await wait(500);
  const q = await js(`(function(){ var s = HSFApp.stopById(${J(s2)}); return JSON.stringify({ step: s.flow.step, h1: (document.querySelector('#main h1') || {}).textContent,
    yes: !!document.querySelector('#actionbar [data-act="agenda-said"][data-v="yes"]'), no: !!document.querySelector('#actionbar [data-act="agenda-said"][data-v="no"]'),
    placement: !!document.querySelector('[data-act="rd-placement"]') }); })()`).then((x) => JSON.parse(x));
  ok('then one question, "Did you say it?", Yes / No; placement is a later page', q.step === 'agenda' && q.h1 === 'Did you say it?' && q.yes && q.no && !q.placement, q);
  await chrome.goto(API + '/#/stop/' + s2); await wait(2000);
  ok('a reload keeps him on the question', await js(`HSFApp.stopById(${J(s2)}).flow.step`) === 'agenda');
  await click('#actionbar [data-act="agenda-said"][data-v="no"]'); await wait(500);
  eq('  "No" is recorded and the stop goes on to the moisture test', [await js(`HSFApp.stopById(${J(s2)}).flow.agendaSaid`), await js(`HSFApp.stopById(${J(s2)}).flow.step`)], ['NO', 'moisture']);
  eq('  and the agenda does not count as said', await js(`!!HSFApp.stopById(${J(s2)}).flow.checks.agenda`), false);
  await js(`(function(){ var s = HSFApp.stopById(${J(s2)}); s.flow.step = 'agenda'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(300);
  await click('#actionbar [data-act="agenda-said"][data-v="yes"]'); await wait(500);
  eq('  "Yes" (said after all): recorded, counted as said', [await js(`HSFApp.stopById(${J(s2)}).flow.agendaSaid`), await js(`!!HSFApp.stopById(${J(s2)}).flow.checks.agenda`)], ['YES', true]);
  const ms = await js(`(function(){ var b = document.querySelector('[data-say="moisture"]'); if (!b) return null; return { words: b.textContent, folded: !!b.closest('details'),
    size: parseFloat(getComputedStyle(b).fontSize), bg: getComputedStyle(b).backgroundColor }; })()`);
  ok('the moisture words are on the screen, large, not folded away, on a light card', !!ms && !ms.folded && ms.size >= 19 && /use the moisture meter yourself/.test(ms.words) && ms.bg !== 'rgb(22, 24, 29)', ms);
  ok('  its answers: They tested a piece, or They didn\'t want to', /They tested a piece/.test(await js(`(document.querySelector('#actionbar .btn--primary') || {}).innerText || ''`)) && /They didn.t want to/.test(await mainText()));
  await chrome.screenshot('moisture-step-390');
  await click('#actionbar .btn--primary[data-act="rd-moisture"]'); await wait(400);
  eq('after the tap the page moves on to placement', await js(`HSFApp.stopById(${J(s2)}).flow.step`), 'placement');
  await click('#actionbar [data-act="rd-placement"]'); await wait(400);
  eq('  and placement on to the count', await js(`HSFApp.stopById(${J(s2)}).flow.step`), 'count');
  ok('the close-out rows still read the same fields', await js(`(function(){ var c = HSFApp.stopById(${J(s2)}).flow.checks; return !!(c.placement && c.agenda && c.moisture); })()`));

  console.log('\n== 6. one full-screen viewer: photos, QR codes, the order ==');
  for (const [w, h] of [[390, 844], [320, 700]]) {
    await chrome.setViewport(w, h);
    await render('#/resources'); await wait(500);
    ok(w + ': the pictures are buttons for a screen reader', await js(`(function(){ var i = document.querySelector('.rd-res-row img'); return !!i && i.getAttribute('role') === 'button' && i.getAttribute('tabindex') === '0' && /Show full screen/.test(i.getAttribute('aria-label')); })()`));
    await click('.rd-res-row img'); await wait(300);
    const pz = await js(`(function(){ var z = document.getElementById('zoomView'); var i = z && z.querySelector('.zoom-img'); if (!z || z.hidden || !i) return null; var r = i.getBoundingClientRect(); var zr = z.getBoundingClientRect();
      return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, full: zr.width >= innerWidth - 1 && zr.height >= innerHeight - 1, bg: getComputedStyle(z).backgroundColor, role: z.getAttribute('role'),
        close: (function(){ var c = z.querySelector('.zoom-close'); var cr = c.getBoundingClientRect(); return c.textContent.indexOf('CLOSE') === 0 && cr.right <= innerWidth + 1 && cr.top >= 0 && cr.height >= 44; })() }; })()`);
    ok(w + ': a package photo opens full screen on black, with a big CLOSE', !!pz && pz.full && pz.bg === 'rgb(0, 0, 0)' && pz.role === 'dialog' && pz.close && (pz.w >= pz.vw - 30 || pz.h >= pz.vh - 220), pz);
    ok(w + ':   no sideways scroll', !(await hScroll()));
    await click('#zoomView .zoom-img'); await wait(300);
    ok(w + ':   a tap on the picture closes it', await js(`document.getElementById('zoomView').hidden`));
    await click('.rd-qr img'); await wait(300);
    const qz = await js(`(function(){ var z = document.getElementById('zoomView'); var i = z && z.querySelector('.zoom-img--qr'); if (!z || z.hidden || !i) return null; var r = i.getBoundingClientRect(); var cs = getComputedStyle(i);
      return { w: r.width, vw: innerWidth, bg: cs.backgroundColor, pad: parseFloat(cs.paddingLeft), natural: i.naturalWidth }; })()`);
    ok(w + ': a QR code opens large (at least 90% of the width) on a white quiet zone', !!qz && qz.w >= qz.vw * 0.9 - 24 && qz.bg === 'rgb(255, 255, 255)' && qz.pad >= 16, qz);
    if (w === 390) await chrome.screenshot('fullscreen-qr-390');
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await wait(300);
    ok(w + ':   Escape closes it', await js(`document.getElementById('zoomView').hidden`));
    await click('.rd-qr img'); await wait(300);
    await js(`history.back()`); await wait(600);
    ok(w + ':   Back closes it and stays on the same screen', (await js(`document.getElementById('zoomView').hidden`)) && (await js('location.hash')) === '#/resources');
  }
  await chrome.setViewport(390, 844);
  await render('#/stop/' + s2); await wait(500);
  await render('#/help'); await wait(400);
  eq('Show the customer their order is on Help, for the stop he is at', await js(`!!document.querySelector('[data-zoom-order]')`), true);
  const cps0 = await js(`(HSFApp.getShift().stops[0].flow || {}).step`);
  await click('[data-zoom-order]'); await wait(300);
  const oz = await js(`(function(){ var z = document.getElementById('zoomView'); var o = z && z.querySelector('.zoom-order'); if (!z || z.hidden || !o) return null;
    return { text: o.innerText, name: parseFloat(getComputedStyle(o.querySelector('.zoom-order-name')).fontSize), dd: parseFloat(getComputedStyle(o.querySelector('dd')).fontSize), bg: getComputedStyle(z).backgroundColor }; })()`);
  ok('the order fills the phone in big type', !!oz && oz.name >= 30 && oz.dd >= 26 && oz.bg === 'rgb(255, 255, 255)', oz);
  ok('  the customer\'s name as the app shows it, the address line, the package, pieces, stacking and the amount',
    !!oz && oz.text.indexOf(await js(`HSFApp.stopById(${J(s2)}).name`)) > -1 && /Invented Night Ln/.test(oz.text) && /Junior/i.test(oz.text) && /PIECES/i.test(oz.text) && /Stacked/.test(oz.text) && /\$\d/.test(oz.text), oz && oz.text);
  ok('  and no phone number', !!oz && !/\(555\)|555-|01\d\d-/.test(oz.text), oz && oz.text);
  ok('  nothing about the stop changed by looking', (await js(`(HSFApp.getShift().stops[0].flow || {}).step`)) === cps0);
  ok('  no sideways scroll', !(await hScroll()));
  await chrome.screenshot('fullscreen-order-390');
  await chrome.setViewport(320, 700); await wait(300);
  ok('  at 320 the order fits (no sideways scroll, CLOSE on screen)', !(await hScroll()) &&
    await js(`(function(){ var c = document.querySelector('#zoomView .zoom-close').getBoundingClientRect(); return c.right <= innerWidth + 1 && c.left >= 0; })()`));
  await click('#zoomView .zoom-close'); await wait(300);
  ok('  CLOSE closes it', await js(`document.getElementById('zoomView').hidden`));
  await chrome.setViewport(390, 844);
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
