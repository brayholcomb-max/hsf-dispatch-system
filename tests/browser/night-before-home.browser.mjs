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
  const prep = await js(`(function(){ var w = document.querySelector('#main [data-night-before]'); var b = w && w.querySelector('button');
    return b ? { act: b.getAttribute('data-act'), text: b.innerText.replace(/\\s+/g, ' ').trim(), cls: b.className, day: w.getAttribute('data-night-before') } : null; })()`);
  /* release-c-1 (owner 2026-10-16): the card is redesigned: the customer's name on the card, the day above it, and the one
     button says Prepare for tomorrow (release-c-driver.browser.mjs walks the card itself). */
  const dayName = new Date(DAY + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  const cardText = await js(`(document.querySelector('#main .nightcard') || {}).innerText || ''`);
  ok('the one primary card names the customer and the day, and its button says Prepare for tomorrow',
    !!prep && prep.text === 'Prepare for tomorrow' && /btn--primary/.test(prep.cls) && cardText.indexOf(MIKE) > -1 && cardText.toLowerCase().indexOf(dayName.toLowerCase()) > -1 && prep.day === DAY, [prep, cardText]);
  eq('  it is the only primary button on Home', await js(`document.querySelectorAll('#main .btn--primary').length`), 1);
  ok('  no em dash in what it says', !!prep && prep.text.indexOf('—') === -1, prep);
  const tile = await js(`(function(){ var b = document.querySelector('#main .hubgrid [data-act="goto-stops"]'); return b ? b.innerText.replace(/\\s+/g, ' ').trim() : null; })()`);
  ok('the Stops tile says the day and the count, not "0 of 1 done"', tile === 'Stops ' + dayName + ': 1 stop', tile);
  ok('every other tile is still there (Ready for tomorrow, Before you leave, Practice Mode, Settings)',
    await js(`['goto-checkapp','goto-readiness','goto-practice','goto-setup','goto-resources'].every(function (a) { return !!document.querySelector('#main .hubgrid [data-act="' + a + '"]'); })`));
  ok('no sideways scroll at 390', !(await hScroll()));
  await chrome.screenshot('night-before-home-390');
  await chrome.setViewport(320, 700); await render(); await wait(400);
  ok('no sideways scroll at 320, and the Prepare button is not cut off', !(await hScroll()) &&
    await js(`(function(){ var b = document.querySelector('#main [data-night-before] button'); var r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1 && b.scrollWidth <= b.clientWidth + 2; })()`));
  await chrome.screenshot('night-before-home-320');
  await chrome.setViewport(390, 844); await render(); await wait(300);
  eq('tapping it opens Ready for tomorrow', [await click('#main [data-night-before] button'), await js('location.hash')], ['OK', '#/checkapp']);
  await wait(600);
  ok('  which has the YOU BRING check-off and the route and offline checks', /YOU BRING/i.test(await mainText()) && /Offline ready/.test(await mainText()));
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
  ok('  Home is the Prepare card again', !!(await js(`!!document.querySelector('#main [data-night-before]')`)) && !(await js(`!!document.querySelector('#main .shiftline')`)));

  console.log('\n== 3. on the route\'s own day: the normal flow, exactly as before ==');
  await setToday(DAY); await render('#/home'); await wait(400);
  ok('Home offers START TODAY', await js(`!!document.querySelector('#main [data-act="goto-start"].btn--primary')`), (await mainText()).slice(0, 300));
  ok('  and no Prepare card', !(await js(`!!document.querySelector('#main [data-night-before]')`)));
  eq('  the Stops tile counts again', await js(`document.querySelector('#main .hubgrid [data-act="goto-stops"]').innerText.replace(/\\s+/g, ' ').trim()`), 'Stops 0 of 1 done');
  await render('#/stop/' + sid); await wait(400);
  ok('  and the stop is a real stop (navigation, the arrival time)', !(await js(`!!document.querySelector('[data-stop-preview]')`)) && /Open navigation/i.test(await mainText()));
  await setToday(null);

  console.log('\n== 3b. a route dated more than 14 days out keeps the old behaviour (the gate\'s fixture days) ==');
  await render('#/home'); await wait(300);
  ok('with the real date (' + DAY + ' is decades ahead) Home is the ordinary START TODAY, no Prepare card',
    !(await js(`!!document.querySelector('#main [data-night-before]')`)) && await js(`!!document.querySelector('#main [data-act="goto-start"]')`));
  await setToday(addDays(DAY, -14)); await render('#/home'); await wait(300);
  ok('  14 days before it, it is the Prepare card', await js(`!!document.querySelector('#main [data-night-before]')`));
  await setToday(addDays(DAY, -15)); await render('#/home'); await wait(300);
  ok('  15 days before it, the old behaviour', !(await js(`!!document.querySelector('#main [data-night-before]')`)));
  await setToday(null);

  console.log('\n== 4. several stops: Prepare for tomorrow: N stops ==');
  await pairPhone(two.token, 'ZZ Nighttwo');
  await setToday(addDays(DAY2, -3));
  await syncNow(); await render('#/home'); await wait(400);
  const dayName2 = new Date(DAY2 + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  let label = await js(`(function(){ var b = document.querySelector('#main [data-night-before] button'); return b ? b.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
  eq('two stops, days away: Prepare for ' + dayName2, label, 'Prepare for ' + dayName2);
  eq('  and the card names both customers', await js(`Array.prototype.map.call(document.querySelectorAll('#main .nightcard-who a'), function (a) { return a.textContent; }).length`), 2);
  const eve = await js(`HSFBusinessDate.addDays(${J(DAY2)}, -1)`);
  await setToday(eve); await render('#/home'); await wait(300);
  label = await js(`(function(){ var b = document.querySelector('#main [data-night-before] button'); return b ? b.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
  eq('the evening before: Prepare for tomorrow', label, 'Prepare for tomorrow');
  await chrome.screenshot('night-before-home-two-stops-390');
  await setToday(null);

  console.log('\n== 5. the agenda and the moisture words, in their face ==');
  await setToday(DAY2);
  const s2 = (await shiftNow()).stops[0].id;
  await js(`(function(){ var s = HSFApp.stopById(${J(s2)}); s.flow.parked = true; s.flow.startedDriving = true; s.flow.present = true; s.flow.cardReviewed = true;
    s.flow.enoughWood = true; s.flow.step = 'agenda'; s.flow.far = 'agenda'; s.flow.checks = {}; HSFApp.saveShift(); location.hash = '#/stop/' + ${J(s2)}; HSFApp.render(); return 1; })()`);
  await wait(500);
  const say = await js(`(function(){ var b = document.querySelector('.saythis[data-say="agenda"]'); if (!b) return null; var w = b.querySelector('.saythis-words');
    return { head: b.querySelector('.saythis-head').textContent, words: w.textContent, size: parseFloat(getComputedStyle(w).fontSize), folded: !!b.closest('details'),
      top: b.getBoundingClientRect().top, bg: getComputedStyle(b).backgroundColor, color: getComputedStyle(w).color }; })()`);
  ok('the agenda is on the screen under "Say something like this to the customer", not folded away', !!say && say.head === 'Say something like this to the customer' && !say.folded, say);
  ok('  with the one example in the owner\'s words, on the screen', !!say && say.words.indexOf('In order to make the best use of your time, I\'d love to show you to the truck') > -1 &&
    /100% satisfied, we.ll collect payment\. Does that work for you\? Let me know if you have any questions\./.test(say.words) && say.words.indexOf('—') === -1, say);
  ok('  large (20px or more) and white on dark', !!say && say.size >= 20 && say.color === 'rgb(255, 255, 255)', say);
  const pts = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('.saythis[data-say="agenda"] .saypoint'), function (b) {
    return { key: b.getAttribute('data-key'), text: b.innerText.replace(/\\s+/g, ' ').trim(), on: b.getAttribute('aria-pressed'), imp: b.classList.contains('saypoint--important') }; }))`));
  eq('five points, as questions, in the owner\'s order', pts.map((p) => p.key), ['agenda_time', 'agenda_truck', 'agenda_where', 'agenda_payment', 'agenda_works']);
  ok('  1 open with the best use of their time, 2 the truck and the wood, 3 where they want it, 4 stacking then payment, 5 does that work',
    /Did you open with: In order to make the best use of your time\?/.test(pts[0].text) && /show them to the truck and talk a little about the wood\?/.test(pts[1].text) &&
    /they.ll show you where they want the wood\?/.test(pts[2].text) && /do the stacking, and once they.re 100% satisfied, you.ll collect payment\?/.test(pts[3].text) &&
    /Did you ask: Does that work for you\? Let me know if you have any questions\./.test(pts[4].text), pts);
  ok('  the payment point, and only it, is marked IMPORTANT', pts.map((p) => p.imp).join() === 'false,false,false,true,false' && /IMPORTANT 4\. /.test(pts[3].text), pts);
  ok('  none ticked yet', pts.every((p) => p.on === 'false'));
  ok('  the example and the note sit below the points, visible', await js(`(function(){ var e = document.querySelector('.saythis-example'); var p = document.querySelectorAll('.saypoint'); return !!e && e.getBoundingClientRect().top > p[p.length - 1].getBoundingClientRect().top && !e.closest('details'); })()`));
  ok('  "Your own words are fine. Hit all five points." is said small', /Your own words are fine\. Hit all five points\./.test(await mainText()) && await js(`parseFloat(getComputedStyle(document.querySelector('.saythis-note')).fontSize) <= 14`));
  ok('  and placement is the next step, with its own tap (release-c-1: the agenda comes first)', !(await js(`!!document.querySelector('[data-act="flow-work-check"][data-key="placement"]')`)));
  ok('no sideways scroll on the agenda step at 390', !(await hScroll()));
  await chrome.screenshot('agenda-step-390');
  for (const k of ['agenda_time', 'agenda_truck', 'agenda_where', 'agenda_works']) { await click('[data-key="' + k + '"]'); await wait(350); }
  const stuck = await js(`(function(){ var s = HSFApp.stopById(${J(s2)}); var b = document.querySelector('#actionbar .btn--primary'); return { step: s.flow.step, agenda: !!s.flow.checks.agenda, bar: b ? b.innerText.trim() : '', dis: b ? b.disabled : null }; })()`);
  ok('four of five points do not move on: the agenda is not said yet', stuck.step === 'agenda' && !stuck.agenda && /Tick all five agenda points/.test(stuck.bar) && stuck.dis === true, stuck);
  await chrome.goto(API + '/#/stop/' + s2); await wait(2000);
  ok('a reload keeps the four ticks', await js(`document.querySelectorAll('.saypoint[aria-pressed="true"]').length`) === 4);
  await click('[data-key="agenda_payment"]'); await wait(500);
  eq('with all five ticked the step moves on to placement', await js(`HSFApp.stopById(${J(s2)}).flow.step`), 'placement');
  await click('[data-act="flow-work-check"][data-key="placement"]'); await wait(400);
  eq('  and the placement tap moves on to moisture', await js(`HSFApp.stopById(${J(s2)}).flow.step`), 'moisture');
  eq('  and the agenda counts as said', await js(`!!HSFApp.stopById(${J(s2)}).flow.checks.agenda`), true);
  const ms = await js(`(function(){ var b = document.querySelector('.saythis[data-say="moisture"]'); if (!b) return null; return { words: b.querySelector('.saythis-words').textContent, folded: !!b.closest('details'),
    size: parseFloat(getComputedStyle(b.querySelector('.saythis-words')).fontSize) }; })()`);
  ok('the moisture words are on the screen, large, not folded away', !!ms && !ms.folded && ms.size >= 20 && /use the moisture meter yourself/.test(ms.words), ms);
  ok('  its tap: I SAID IT AND THE CUSTOMER TESTED A PIECE', /I SAID IT AND THE CUSTOMER TESTED A PIECE/.test(await js(`(document.querySelector('[data-key="moisture"]') || {}).innerText || ''`)));
  ok('  the rain and high-reading guidance stays folded below', await js(`(function(){ var d = document.querySelector('#main details.help'); return !!d && !d.open && /rain/.test(d.textContent); })()`));
  ok('  CONTINUE waits for the tap', await js(`(function(){ var b = document.querySelector('#actionbar .btn--primary'); return !!b && b.disabled; })()`));
  await chrome.screenshot('moisture-step-390');
  await click('[data-act="flow-work-check"][data-key="moisture"]'); await wait(400);
  eq('after the tap the step moves on to the count', await js(`HSFApp.stopById(${J(s2)}).flow.step`), 'count');
  ok('the close-out rows still read the same fields', await js(`(function(){ var c = HSFApp.stopById(${J(s2)}).flow.checks; return !!(c.placement && c.agenda && c.moisture); })()`));
  ok('no em dash in the words added on these steps', await js(`['.saythis-head', '.saythis-note'].every(function (q) { return Array.prototype.every.call(document.querySelectorAll(q), function (e) { return e.textContent.indexOf('\\u2014') === -1; }); })`));

  console.log('\n== 6. one full-screen viewer: photos, QR codes, the order ==');
  for (const [w, h] of [[390, 844], [320, 700]]) {
    await chrome.setViewport(w, h);
    await render('#/resources'); await wait(500);
    ok(w + ': the pictures are buttons for a screen reader', await js(`(function(){ var i = document.querySelector('.refphoto img'); return !!i && i.getAttribute('role') === 'button' && i.getAttribute('tabindex') === '0' && /Show full screen/.test(i.getAttribute('aria-label')); })()`));
    await click('.refphoto img'); await wait(300);
    const pz = await js(`(function(){ var z = document.getElementById('zoomView'); var i = z && z.querySelector('.zoom-img'); if (!z || z.hidden || !i) return null; var r = i.getBoundingClientRect(); var zr = z.getBoundingClientRect();
      return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight, full: zr.width >= innerWidth - 1 && zr.height >= innerHeight - 1, bg: getComputedStyle(z).backgroundColor, role: z.getAttribute('role'),
        close: (function(){ var c = z.querySelector('.zoom-close'); var cr = c.getBoundingClientRect(); return c.textContent.indexOf('CLOSE') === 0 && cr.right <= innerWidth + 1 && cr.top >= 0 && cr.height >= 44; })() }; })()`);
    ok(w + ': a package photo opens full screen on black, with a big CLOSE', !!pz && pz.full && pz.bg === 'rgb(0, 0, 0)' && pz.role === 'dialog' && pz.close && (pz.w >= pz.vw - 30 || pz.h >= pz.vh - 220), pz);
    ok(w + ':   no sideways scroll', !(await hScroll()));
    await click('#zoomView .zoom-img'); await wait(300);
    ok(w + ':   a tap on the picture closes it', await js(`document.getElementById('zoomView').hidden`));
    await click('figure.qr img'); await wait(300);
    const qz = await js(`(function(){ var z = document.getElementById('zoomView'); var i = z && z.querySelector('.zoom-img--qr'); if (!z || z.hidden || !i) return null; var r = i.getBoundingClientRect(); var cs = getComputedStyle(i);
      return { w: r.width, vw: innerWidth, bg: cs.backgroundColor, pad: parseFloat(cs.paddingLeft), natural: i.naturalWidth }; })()`);
    ok(w + ': a QR code opens large (at least 90% of the width) on a white quiet zone', !!qz && qz.w >= qz.vw * 0.9 - 24 && qz.bg === 'rgb(255, 255, 255)' && qz.pad >= 16, qz);
    if (w === 390) await chrome.screenshot('fullscreen-qr-390');
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`); await wait(300);
    ok(w + ':   Escape closes it', await js(`document.getElementById('zoomView').hidden`));
    await click('figure.qr img'); await wait(300);
    await js(`history.back()`); await wait(600);
    ok(w + ':   Back closes it and stays on the same screen', (await js(`document.getElementById('zoomView').hidden`)) && (await js('location.hash')) === '#/resources');
  }
  await chrome.setViewport(390, 844);
  await render('#/stop/' + s2); await wait(500);
  eq('the order button is on the stop (with the quick tools)', await js(`!!document.querySelector('.qtools') && !!document.querySelector('[data-zoom-order]')`), true);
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
