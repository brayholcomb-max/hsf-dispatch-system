/* FINISH A STOP, AND THE NEXT CUSTOMER IS ONE PAGE (driver-flow-next-1, Driver 4.26.10 / hsf-driver-v98).
 *
 * Owner, Sun 2026-10-25, drivers on the road (they got stuck on an Edit form between stops): "When these guys are doing
 * deliveries, when they go to the next one, all they have to do is put in the address and then start sending the
 * messages." And: a review-step answer "They said they already left a review", which is recorded as ALREADY REVIEWED,
 * always asks "Thank you so much for the review you left us! Do you know anyone else who could use firewood this winter?", and gives a thank-you text with HSF's info to share.
 *
 * The real app on a real synced two-load route of HSF stops, at 390 px:
 *   A  DUMPED Juniors, Expected home UNKNOWN on every order, one order with no review status:
 *      GO -> the first customer's page (address, his map app as the one big button, the time box and one-tap minutes,
 *      no form, nothing required below the fold) -> "15 min" -> the on-my-way text is right there -> Text -> I sent it
 *      (ETA_SENT, STARTED_DRIVING) -> ... the review: "They said they already left a review" -> the referral question,
 *      which cannot be skipped -> Yes -> pulled away -> the thank-you thanks them for the review and gives
 *      highschoolfirewood.com and (404) 698-1463 (nothing about who sent them) -> I sent it -> FINISH THE STOP ->
 *      the NEXT customer's page at once ("<name> is done" on top), with the address, the map button and the minutes;
 *      HSF has REVIEW_STATUS ALREADY REVIEWED|CUSTOMER_SAID and the REFERRAL_ASK notes (the answer, then sent).
 *   B  STACKED Juniors on a day the owner RE-APPROVED (v2) before the driver started, Expected home UNKNOWN and no
 *      review status: GO -> first customer's page; finish stop 1 -> the next customer's page, no form; and the stop
 *      after the load is the Done page with the reload.
 *
 *   node tests/browser/driver-flow-next.browser.mjs
 *
 * Synthetic ZZ customers, 555-01xx numbers, invented streets only. */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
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
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* Letters only in the last name (the greeting helper reads it), unique per run. */
const tailWord = tail.split('').map((d) => 'abcdefghij'[Number(d)]).join('');
const FIRSTS = ['Lyle', 'Mike', 'David'];

async function approve(date, key, replan) {
  const offered = await api('/api/operator/plan?date=' + date + (replan ? '&replan=1' : ''));
  const p = offered.data && offered.data.plan;
  if (!p) return { status: 0, data: offered.data };
  return api('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: key,
    assignments: p.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })),
    objective: p.objective, engine: p.engine } });
}

/* A driver, a truck of 2 Juniors, 3 Junior customers (two loads) with no expected_home, approved and sent. */
async function day(label, date, service, { reviewUnknown = [], reapprove = false } = {}) {
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Flownext ' + label + ' ' + tail,
    phone: '(555) 01' + (30 + label.charCodeAt(0) % 50) + '-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 2, evidence_note: 'driver-flow-next-1 fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
  const orders = [];
  for (let i = 0; i < 3; i++) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'flownext-' + label + stamp + i,
      /* One household per scenario (weekend-1 gate 11/14): review-ref-1 knows a reviewer by phone, so A's "already
         reviewed" at the door made B's stop on the same phone a known reviewer. The label's digit keeps them apart. */
      customer_name: FIRSTS[i] + ' Zzflow' + label.toLowerCase() + 'abc'[i] + tailWord, phone: '(555) 0' + (1 + label.charCodeAt(0) % 8) + (70 + i) + '-' + tail,
      address: (40 + i) + ' Invented Flownext Rd ' + label + tail + ', Cumming', service, requested_date: date,
      ...(reviewUnknown.includes(i) ? { review_status: 'UNKNOWN' } : {}),
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    orders.push(o.data.order_id);
    await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date } });
  }
  const sent = await approve(date, 'flownext-' + label + stamp, false);
  let v2 = null;
  if (reapprove) {
    /* The owner changes the day and re-sends it before the driver starts (a v2 route). */
    await api('/api/operator/route-pins', { body: { date, order_id: orders[2], action: 'FIRST', reason: 'OWNER_DECISION' } });
    v2 = await approve(date, 'flownext-v2-' + label + stamp, true);
  }
  const cur = await api('/api/driver/route/current?date=' + date, { token: dv.data.device_token });
  return { date, token: dv.data.device_token, sent: sent.status === 200, sentData: sent.data, v2,
    routeId: cur.data && cur.data.route && cur.data.route.route_id, loads: cur.data && cur.data.route && cur.data.route.load_count,
    version: cur.data && cur.data.route && cur.data.route.version };
}

const chrome = await Chrome.launch('tests/browser/artifacts');
const tap = (sel) => chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if(b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const has = (sel) => chrome.eval(`!!document.querySelector(${J(sel)})`);
const hash = async () => String(await chrome.eval('location.hash'));
const text = async () => String(await chrome.eval(`((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' ')`));
const renderError = async () => String(await chrome.eval(`window.__lastRenderError ? window.__lastRenderError.screen + ': ' + window.__lastRenderError.message : ''`));
const act = (a, data) => chrome.eval(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', ${J(a)});
  var d = ${J(data || {})}; Object.keys(d).forEach(function (k) { b.setAttribute('data-' + k, d[k]); });
  document.getElementById('main').appendChild(b); b.click(); return location.hash; })()`);
async function home() { await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400); }
async function phone(d, name) {
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1500);
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(d.token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, deliveryDate: ${J(d.date)}, driverName: ${J(name)},
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  await wait(2500);
  await chrome.eval(SPY);
}
/* Messages, as the phone hands it the words: the clipboard answers, and an sms: link is caught instead of followed. */
const SPY = `(function(){
  window.__sms = []; window.__clip = [];
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__clip.push(t); return Promise.resolve(); } } }); } catch (e) {}
  var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
  try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); },
    set: function (v) { var s = String(v); if (s.indexOf('sms:') === 0) { window.__sms.push(s); return; } hs.set.call(loc, s); } }); } catch (e) {}
  return 1; })()`;
const lastSms = async () => String(await chrome.eval(`(window.__sms || []).slice(-1)[0] || (HSFApp.lastSmsUrl ? HSFApp.lastSmsUrl() : '') || ''`));
async function startDay(wood) {
  await chrome.eval(`(function(){ location.hash = '#/readiness'; HSFApp.render(); return 1; })()`); await wait(1500);
  for (let i = 0; i < 40; i++) { if ((await tap('[data-act="rdy-confirm"]')) !== 'OK') { await wait(600); if ((await tap('[data-act="rdy-confirm"]')) !== 'OK') break; } await wait(450); }
  await home(); await tap('[data-act="goto-start"]'); await wait(1500);
  for (let i = 0; i < 40; i++) {
    const sel = '[data-act="toggle-start"][aria-pressed="false"]:not([disabled]), [data-act="rdy-toggle"][aria-pressed="false"]';
    if ((await tap(sel)) !== 'OK') { await wait(600); if ((await tap(sel)) !== 'OK') break; }
    await wait(350);
    if (await has('[data-act="load-wood"]')) { await tap('[data-act="load-wood"][data-v="' + wood + '"]'); await wait(700); }
  }
  await wait(1200);
  await tap('[data-act="start-route-now"]'); await wait(900);
  for (let i = 0; i < 3 && (await hash()).indexOf('#/load/1') !== 0; i++) { await home(); await tap('[data-act="goto-load"][data-id="1"]'); await wait(700); }
  if (await has('[data-act="load-wood"]')) { await tap('[data-act="load-wood"][data-v="' + wood + '"]'); await wait(700); }
}
const events = (stopId) => sql(`SELECT group_concat(event_type, ',') FROM (SELECT event_type FROM completion_events WHERE route_stop_id = ${lit(stopId)} ORDER BY server_received_at, rowid)`);
async function flushUntil(stopId, re) {
  let got = '';
  for (let t = 0; t < 15; t++) {
    await chrome.eval(`(function(){ try { return Promise.resolve(HSF.shared.flush ? HSF.shared.flush() : HSF.shared.sync({ manual: false })).then(function(){ return 1; }); } catch (e) { return 1; } })()`);
    await wait(1000);
    got = events(stopId);
    if (re.test(got)) break;
  }
  return got;
}
const stopOnPage = async () => JSON.parse(String(await chrome.eval(`(function(){ var id = location.hash.split('/')[2]; var s = HSFApp.getShift().stops.find(function (x) { return x.id === id; });
  return JSON.stringify(s ? { id: s.id, shared: s.sharedStopId, order: s.sharedOrderId, name: s.name, eh: s.expectedHome, rs: s.reviewStatus,
    service: s.service, ver: s.sharedRouteVersion, step: s.flow.step, status: s.status } : null); })()`)) || 'null');

/* THE NEXT CUSTOMER'S ONE PAGE: the address big, his map app as the one big button, the time box and the minutes, no
   form; the map button and the time are above the fold (no hidden required field). */
async function nextPage(where) {
  const h = await hash();
  ok(where + ': the customer\'s stop, never the Edit form', /^#\/stop\//.test(h) && h.indexOf('stopedit') === -1, h);
  const p = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){
    var main = document.getElementById('main'); var bar = document.getElementById('actionbar');
    var vh = window.innerHeight - (bar ? bar.getBoundingClientRect().height : 0);
    var nav = document.querySelector('#main .rd-nav a[data-nav-app], #main .rd-nav [data-nav-app]');
    var time = document.querySelector('#main input[type="time"]');
    var addr = document.querySelector('#main .rd-addr');
    var r = function (el) { return el ? Math.round(el.getBoundingClientRect().bottom) : 99999; };
    return { eta: !!document.querySelector('[data-eta-page]'), addr: addr ? addr.innerText.replace(/\\s+/g, ' ') : '',
      addrFont: addr ? parseFloat(getComputedStyle(addr).fontSize) : 0,
      nav: !!nav, navMain: !!(nav && /rd-nav-big/.test(nav.className)), navHref: nav ? (nav.getAttribute('href') || nav.getAttribute('data-act') || '') : '',
      navBottom: r(nav), timeBottom: r(time), minBottom: r(document.querySelector('[data-eta-minutes]')), vh: Math.round(vh), minutes: document.querySelectorAll('[data-act="rd-eta-min"]').length,
      selects: main.querySelectorAll('select').length, editForm: !!document.querySelector('[data-act="stopedit-save"], [data-bind$=".expectedHome"]'),
      choose: /Choose:/.test(main.innerText), main: bar ? bar.innerText.trim() : '' }; })())`)));
  ok(where + ':   the arrival-time page ("Text <name> your arrival time")', p.eta, p);
  ok(where + ':   the address, big', /Invented Flownext Rd/.test(p.addr) && p.addrFont >= 18, p);
  ok(where + ':   one big button opens his map app at that address', p.nav && p.navMain && /maps\.apple\.com|google\.com\/maps|waze\.com/.test(p.navHref), p);
  ok(where + ':   one-tap minutes for the time', p.minutes >= 6, p);
  ok(where + ':   the map button and the minutes are on screen without scrolling (the time box just under)', p.navBottom <= p.vh && p.minBottom <= p.vh && p.timeBottom < 99999, p);
  ok(where + ':   no form: no dropdown, no Edit card, no "Choose:"', !p.selects && !p.editForm && !p.choose, p);
  eq(where + ':   no screen error', await renderError(), '');
  return p;
}
/* "15 min" -> the on-my-way text is right there, at the top, ready to send. */
async function minutesThenText(where, first) {
  eq(where + ': tap "15 min"', await tap('[data-act="rd-eta-min"][data-v="15"]'), 'OK'); await wait(700);
  const t = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var ta = document.querySelector('#main textarea[data-bind$=".flow.prearrivalText"]');
    var bar = document.getElementById('actionbar'); var vh = window.innerHeight - (bar ? bar.getBoundingClientRect().height : 0);
    return { text: ta ? ta.value : '', top: ta ? Math.round(ta.getBoundingClientRect().top) : 99999, vh: Math.round(vh),
      main: bar ? (bar.querySelector('.rd-main') || {}).getAttribute('data-act') : '' }; })())`)));
  ok(where + ':   the on-my-way text, on screen, with the time', /headed your way now and expect to arrive around \d{1,2}:\d{2} (AM|PM)/.test(t.text) && t.top < t.vh, t);
  ok(where + ':   addressed to ' + first + ' by title and last name', /Good (morning|afternoon|evening), Mr\. Zzflow/.test(t.text), t.text.slice(0, 80));
  eq(where + ':   the one main button texts it', t.main, 'rd-eta-text');
  await chrome.eval(`(function(){ window.__sms = []; if (HSFApp.clearSmsForTest) HSFApp.clearSmsForTest(); return 1; })()`);
  eq(where + ': Text <name>', await tap('[data-act="rd-eta-text"]'), 'OK'); await wait(800);
  ok(where + ':   Messages opens with the words', /^sms:.*body=Good/.test(await lastSms()), await lastSms());
  eq(where + ': I sent it. Start driving', await tap('#actionbar [data-act="start-driving"]'), 'OK'); await wait(900);
  ok(where + ':   Drive there, with I\'m parked', await has('[data-act="rd-parked"]'), (await text()).slice(0, 200));
}
/* Everything at the door already done (the suites that walk every page are driver-parity and dp1-driver-taps), down to
   the given page. */
async function fastForward(stopId, to) {
  await chrome.eval(`(function(id, to){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === id; }); var f = s.flow;
    if (!f.mapsArrival) f.mapsArrival = '10:00'; f.etaTextSent = true; f.etaTextOpenedAt = f.etaTextOpenedAt || Date.now(); f.startedDriving = true; f.parked = true;
    f.cardReviewed = true; f.enoughWood = true; f.present = true; f.serviceStartedAt = f.serviceStartedAt || Date.now(); f.agendaSaid = 'YES';
    ['agenda','moisture','placement','delivered','neat','cleanup','photo','shown'].forEach(function (k) { f.checks[k] = true; });
    f.loads[0] = [180]; f.visual = ['MATCHES']; f.photoSent = true;
    s.result.payMethod = 'CASH'; s.result.amountCollected = String(s.amountDue || '').replace(/[^0-9.]/g, '') || '295.00';
    if (to === 'complete') { f.pulledAway = true; f.thankYouSent = true; s.result.reviewOutcome = 'NOT ASKED'; s.result.issue = 'fixture'; }
    f.step = to; f.far = to; HSFApp.saveShift(); location.hash = '#/stop/' + id; HSFApp.render(); return 1; })(${J(stopId)}, ${J(to)})`);
  await wait(700);
}

async function run(label, service, wood, seed, opts) {
  console.log('\n== ' + label + ': ' + service + ' Juniors, ' + wood + ' wood' + (opts.reapprove ? ', a re-approved (v2) route' : '') + ' ==');
  const [DATE] = await emptyDays(async (p) => (await api(p)).data, { seed, count: 1 });
  const D = await day(label, DATE, service, opts);
  ok('a two-load day of ' + service + ' Juniors is sent', D.sent && D.routeId && Number(D.loads) === 2, { sent: D.sent, loads: D.loads, d: D.sentData && J(D.sentData).slice(0, 200) });
  if (opts.reapprove) ok('  and the owner re-sent it: version 2', D.v2 && D.v2.status === 200 && Number(D.version) >= 2, { v2: D.v2 && D.v2.status, version: D.version, e: D.v2 && D.v2.data && D.v2.data.error });
  eq('  HSF sends Review status as UNKNOWN on every stop', sql(`SELECT group_concat(DISTINCT json_extract(operational_snapshot_json, '$.review_status')) FROM route_stops WHERE route_id = ${lit(D.routeId)}`), 'UNKNOWN');
  eq('  HSF sends Expected home as UNKNOWN on every stop', sql(`SELECT group_concat(DISTINCT json_extract(operational_snapshot_json, '$.expected_home')) FROM route_stops WHERE route_id = ${lit(D.routeId)}`), 'UNKNOWN');
  await phone(D, 'ZZ Flownext ' + label);
  if (opts.reapprove) {
    const vers = String(await chrome.eval(`JSON.stringify(HSFApp.getShift().stops.map(function (s) { return s.sharedRouteVersion; }))`));
    ok('  the phone holds the v2 route', JSON.parse(vers).length === 3 && JSON.parse(vers).every((v) => Number(v) === Number(D.version)), vers);
  }
  await startDay(wood);
  eq('the day leads to load 1', (await hash()).indexOf('#/load/1'), 0);
  eq('LOAD READY', await tap('[data-act="load-confirm"]'), 'OK'); await wait(900);
  eq('GO (LEFT THE BARN)', await tap('[data-act="load-left-barn"]'), 'OK'); await wait(3500);
  const S1 = await stopOnPage();
  ok('  an HSF stop with Expected home unknown', !!S1 && !!S1.order && S1.eh === '', S1);
  await nextPage('after GO');
  await chrome.screenshot('flownext-' + label + '-1-after-go-390');
  await minutesThenText('stop 1', S1 && S1.name);
  const got1 = await flushUntil(S1.shared, /ETA_SENT.*STARTED_DRIVING|STARTED_DRIVING.*ETA_SENT/);
  ok('  HSF has ETA_SENT and STARTED_DRIVING for stop 1', /ETA_SENT/.test(got1) && /STARTED_DRIVING/.test(got1), got1);
  return { D, S1 };
}

async function finishAndExpectNext(where, S, nextIdHint) {
  eq(where + ': FINISH THE STOP', await tap('#actionbar [data-act="finish-stop"]'), 'OK'); await wait(1600);
  const st = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === ${J(S.id)}; }); return { status: s.status }; })())`)));
  eq(where + ':   stop recorded COMPLETE', st.status, 'COMPLETE');
  const N = await stopOnPage();
  ok(where + ':   lands on the NEXT customer, not the Done page or a form', !!N && N.id !== S.id && N.status === 'PENDING' && (!nextIdHint || N.id === nextIdHint), { hash: await hash(), N });
  ok(where + ':   "' + (S.name || '') + ' is done." on top of it', await has('[data-just-done="' + S.id + '"]') && /is done\./.test(await text()), (await text()).slice(0, 200));
  await nextPage(where + ' (next customer)');
  return N;
}

try {
  await chrome.setViewport(390, 844);

  /* ================= A: DUMPED, ALREADY REVIEWED ================= */
  const A = await run('A', 'DUMPED', 'MEXICAN', 9851, { reviewUnknown: [0, 1, 2] });
  console.log('\n== A: "They said they already left a review" ==');
  await fastForward(A.S1.id, 'review');
  ok('the review page: Ask for a review', /Ask for a review/.test(await text()), (await text()).slice(0, 200));
  ok('  with "They said they already left a review"', await has('[data-act="rd-review"][data-v="said"]'));
  await chrome.screenshot('flownext-A-2-review-390');
  eq('They said they already left a review', await tap('[data-act="rd-review"][data-v="said"]'), 'OK'); await wait(700);
  let r = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === ${J(A.S1.id)}; }); return { o: s.result.reviewOutcome, d: s.result.reviewDetail, step: s.flow.step, ra: s.flow.referralAnswer || null }; })())`)));
  eq('  recorded ALREADY REVIEWED (the customer said so)', [r.o, r.d], ['ALREADY REVIEWED', 'CUSTOMER_SAID']);
  ok('  the referral question, in the owner\'s words', /Do you know anyone else who could use firewood this winter\?/.test(await text()) && r.step === 'review', { r, t: (await text()).slice(0, 300) });
  await chrome.screenshot('flownext-A-3-referral-ask-390');
  /* It cannot be skipped silently: Next does not move, and nothing else is offered but Yes / No. */
  await act('step-next', { id: A.S1.id }); await wait(500);
  r = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === ${J(A.S1.id)}; }); return { step: s.flow.step, ra: s.flow.referralAnswer || null }; })())`)));
  ok('  Next without an answer stays on the question', r.step === 'review' && !r.ra && /Do you know anyone/.test(await text()), r);
  ok('  the only ways on are Yes and No', await has('#actionbar [data-act="rd-referral"][data-v="yes"]') && await has('#actionbar [data-act="rd-referral"][data-v="no"]'));
  await chrome.eval(`(function(){ var i = document.querySelector('input[data-bind$=".flow.referralWho"]'); if (!i) return 0; i.value = 'Neighbor Pat'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await wait(300);
  eq('  Yes', await tap('#actionbar [data-act="rd-referral"][data-v="yes"]'), 'OK'); await wait(700);
  ok('  on to pulling away', /Pull away first/.test(await text()), (await text()).slice(0, 200));
  eq('I have pulled away', await tap('#actionbar [data-act="flow-pulledaway"]'), 'OK'); await wait(700);
  const thanks = String(await chrome.eval(`(document.querySelector('#main textarea[data-bind$=".flow.thankYouText"]') || {}).value || ''`));
  ok('the thank-you thanks them for the review', /Thank you for leaving us a review\./.test(thanks), thanks);
  ok('  and gives our info to share: highschoolfirewood.com and (404) 698-1463', /highschoolfirewood\.com/.test(thanks) && /\(404\) 698-1463/.test(thanks) && /passed along our info/.test(thanks), thanks);
  ok('  nothing about who sent them, no driver, no em dash, no barn', !/sent you|mention|Flownext A|driver|—|barn/i.test(thanks), thanks);
  ok('  a blank line between every line', thanks.split('\n').every((l, i) => i % 2 === 1 ? l === '' : l.trim() !== ''), J(thanks));
  ok('  one text: no second referral note on the page', !(await has('[data-referral-text]')));
  ok('  the page says what the text does', await has('[data-reviewed-thanks]'));
  await chrome.screenshot('flownext-A-4-reviewed-thank-you-390');
  await chrome.eval(`(function(){ window.__sms = []; if (HSFApp.clearSmsForTest) HSFApp.clearSmsForTest(); return 1; })()`);
  eq('Text <name> thank you', await tap('#actionbar [data-act="rd-thanks-text"]'), 'OK'); await wait(700);
  ok('  Messages opens with the review thanks and the website', /leaving%20us%20a%20review/.test(await lastSms()) &&
    /highschoolfirewood\.com/.test(decodeURIComponent(await lastSms())), await lastSms());
  eq('I sent the thank-you', await tap('[data-key="thankYouSent"]'), 'OK'); await wait(600);
  /* The next customer on this load is the one after stop 1. */
  await finishAndExpectNext('A stop 1', A.S1);
  await chrome.screenshot('flownext-A-5-next-customer-390');
  const evA = await flushUntil(A.S1.shared, /REVIEW_STATUS/);
  ok('HSF has the stop COMPLETE and REVIEW_STATUS', /COMPLETE/.test(evA) && /REVIEW_STATUS/.test(evA), evA);
  let rv = '';
  for (let t = 0; t < 8 && !/ALREADY/.test(rv); t++) { rv = sql(`SELECT json_extract(event_payload_json, '$.outcome') || '|' || json_extract(event_payload_json, '$.detail') FROM completion_events WHERE route_stop_id = ${lit(A.S1.shared)} AND event_type = 'REVIEW_STATUS' ORDER BY rowid DESC LIMIT 1`); if (!/ALREADY/.test(rv)) await wait(1000); }
  eq('  REVIEW_STATUS: ALREADY REVIEWED, the customer said so', rv, 'ALREADY REVIEWED|CUSTOMER_SAID');
  const notes = sql(`SELECT group_concat(json_extract(event_payload_json, '$.answer') || ':' || json_extract(event_payload_json, '$.sent') || ':' || ifnull(json_extract(event_payload_json, '$.who'), ''), ',') FROM (SELECT event_payload_json FROM completion_events WHERE route_stop_id = ${lit(A.S1.shared)} AND event_type = 'NOTE' AND json_extract(event_payload_json, '$.kind') = 'REFERRAL_ASK' ORDER BY rowid)`);
  ok('  REFERRAL_ASK: the answer at the door (yes, who), then our info sent with the thank-you', /YES:0:Neighbor Pat/.test(notes) && /YES:1:Neighbor Pat/.test(notes), notes);

  /* The next customer, the same one page, minutes and text. */
  const N1s = await stopOnPage();
  eq('  the next customer has a blank review status (sent UNKNOWN), and was not stopped for it', N1s.rs, '');
  await minutesThenText('stop 2', N1s.name);
  const got2 = await flushUntil(N1s.shared, /ETA_SENT.*STARTED_DRIVING|STARTED_DRIVING.*ETA_SENT/);
  ok('  HSF has ETA_SENT and STARTED_DRIVING for stop 2', /ETA_SENT/.test(got2) && /STARTED_DRIVING/.test(got2), got2);
  /* wood-early-1 (owner 2026-10-26): parked, the first question is the wood he is stacking, the barn's answer (secondary)
     lit; one tap and the door is next. */
  eq('stop 2: I\'m parked', await tap('#actionbar [data-act="rd-parked"]'), 'OK'); await wait(700);
  ok('  "Which wood are you stacking?", the load\'s secondary wood lit, with the call hint', /Which wood are you stacking\?/.test(await text()) &&
    await has('[data-act="rd-wood-door"][data-v="MEXICAN"].btn--primary') && await has('[data-wood-help]'), (await text()).slice(0, 300));
  eq('  he confirms it', await tap('[data-act="rd-wood-door"][data-v="MEXICAN"]'), 'OK'); await wait(600);
  ok('  then the door', /Walk to the door/.test(await text()), (await text()).slice(0, 200));
  /* Stop 2 is the last on load 1: finishing it says the reload (the Done page), not a customer. */
  await fastForward(N1s.id, 'complete');
  eq('stop 2: FINISH THE STOP', await tap('#actionbar [data-act="finish-stop"]'), 'OK'); await wait(1500);
  ok('  the last stop of the load: the Done page with the reload', /^#\/done\//.test(await hash()) && /reload/i.test(await text()), { h: await hash(), t: (await text()).slice(0, 200) });
  eq('  no screen error', await renderError(), '');

  /* ================= B: STACKED, re-approved v2 ================= */
  const B = await run('B', 'STACKED', 'NORMAL', 9863, { reviewUnknown: [0, 1, 2], reapprove: true });
  ok('  stop 1 is on the v2 route', Number(B.S1.ver) === Number(B.D.version), B.S1);
  await fastForward(B.S1.id, 'complete');
  /* referral-any-1 (owner 2026-10-31): nothing was recorded at the door (no review asked), and the customer said yes to
     referring friends anyway. The last page still offers our info in the thank-you, off; ticking it is the yes. */
  console.log('\n== B stop 1: no referral recorded at the door, the thank-you can still carry our info (referral-any-1) ==');
  const tyText = async () => String(await chrome.eval(`(document.querySelector('#main textarea[data-bind$=".flow.thankYouText"]') || {}).value || ''`));
  const flowOf = async (id) => JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var s = HSFApp.getShift().stops.find(function (x) { return x.id === ${J(id)}; });
    return { step: s.flow.step, ra: s.flow.referralAnswer || null, asked: !!s.flow.referralAsked, inc: s.flow.referralInclude, o: s.result.reviewOutcome || '', d: s.result.reviewDetail || '' }; })())`)));
  ok('the last page offers our info, off', await has('[data-referral-include="off"] [data-key="referralInclude"][aria-pressed="false"]') &&
    /said yes to referring friends: put our info in it/.test(await text()), (await text()).slice(0, 500));
  ok('  and the thank-you has none of it yet', !/698-1463|highschoolfirewood/.test(await tyText()), await tyText());
  eq('  tick it', await tap('[data-key="referralInclude"]'), 'OK'); await wait(600);
  let fB = await flowOf(B.S1.id);
  ok('  on: recorded as their yes, and our info is the end of the text', fB.ra === 'YES' && await has('[data-referral-include="on"]') &&
    /passed along our info:\n\n\(404\) 698-1463\n\nhighschoolfirewood\.com$/.test(await tyText()), { fB, t: await tyText() });
  const NB = await finishAndExpectNext('B stop 1', B.S1);
  await flushUntil(B.S1.shared, /NOTE/);
  let nB = '';
  for (let t = 0; t < 8 && !/YES/.test(nB); t++) { nB = sql(`SELECT group_concat(json_extract(event_payload_json, '$.answer') || ':' || json_extract(event_payload_json, '$.sent') || ':' || ifnull(json_extract(event_payload_json, '$.via'), ''), ',') FROM (SELECT event_payload_json FROM completion_events WHERE route_stop_id = ${lit(B.S1.shared)} AND event_type = 'NOTE' AND json_extract(event_payload_json, '$.kind') = 'REFERRAL_ASK' ORDER BY rowid)`); if (!/YES/.test(nB)) await wait(1000); }
  eq('  HSF has the REFERRAL_ASK yes, from the thank-you page', nB, 'YES:0:THANK_YOU_PAGE');
  ok('  the next customer is on the v2 route too, review status blank, not stopped for it', Number(NB.ver) === Number(B.D.version) && NB.rs === '' && NB.eh === '', NB);
  await chrome.screenshot('flownext-B-next-customer-v2-390');
  /* Home's "Go to <name>" opens the same page. */
  await home();
  ok('Home: Go to <name>', await has('[data-act="rd-go"][data-id="' + NB.id + '"]'), (await text()).slice(0, 200));
  await tap('[data-act="rd-go"][data-id="' + NB.id + '"]'); await wait(700);
  await nextPage('Home Go to');
  await minutesThenText('B stop 2', NB.name);

  /* ================= C: A REFERRAL INSTEAD OF A REVIEW (referral-any-1, owner 2026-10-31) ================= */
  /* "I told him not to ask for a review... 'ask for the referral.' He did, they said yes, but it's not in the text." */
  console.log('\n== C: "Did you ask for a review or a referral?" A referral instead of a review ==');
  await fastForward(NB.id, 'review');
  ok('the review page: Ask for a review, its answers unchanged (I asked / I didn\'t ask)', /Ask for a review/.test(await text()) &&
    await has('#actionbar .btn--primary[data-act="rd-review"][data-v="asked"]') && await has('#actionbar [data-act="rd-review"][data-v="not"]'), (await text()).slice(0, 200));
  ok('  and one quiet button: I asked for a referral', await has('#main [data-act="rd-referral-asked"][data-v="on"]:not(.btn--primary)') && /I asked for a referral/.test(await text()));
  await chrome.screenshot('flownext-C-1-review-or-referral-390');
  eq('I asked for a referral', await tap('[data-act="rd-referral-asked"][data-v="on"]'), 'OK'); await wait(600);
  ok('  what did they say: Yes / No, in the owner\'s words, still the review step', /Did .+ say yes to referring friends\?/.test(await text()) &&
    /Would you be willing to refer us to your friends\? If so, we can send you our contact information\./.test(await text()) &&
    await has('#actionbar [data-act="rd-referral"][data-v="yes"]') && await has('#actionbar [data-act="rd-referral"][data-v="no"]') &&
    (await flowOf(NB.id)).step === 'review', (await text()).slice(0, 300));
  ok('  with a way back: I didn\'t ask for a referral', await has('[data-act="rd-referral-asked"][data-v="off"]'));
  await chrome.screenshot('flownext-C-2-referral-answer-390');
  await chrome.eval(`(function(){ var i = document.querySelector('input[data-bind$=".flow.referralWho"]'); if (!i) return 0; i.value = 'Neighbor Sam'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await wait(300);
  eq('  Yes', await tap('#actionbar [data-act="rd-referral"][data-v="yes"]'), 'OK'); await wait(700);
  let fC = await flowOf(NB.id);
  ok('  recorded yes, and back to the review answer (nothing about the review was assumed)', fC.ra === 'YES' && fC.step === 'review' && fC.o === '' &&
    /Ask for a review/.test(await text()) && await has('[data-referral-recorded="YES"]'), { fC, t: (await text()).slice(0, 300) });
  eq('I didn\'t ask (for the review)', await tap('#actionbar [data-act="rd-review"][data-v="not"]'), 'OK'); await wait(600);
  ok('  Why didn\'t you ask? (the reason the owner reads), the referral shown as recorded', /Why didn.t you ask\?/.test(await text()) && await has('[data-referral-recorded="YES"]'), (await text()).slice(0, 300));
  await chrome.eval(`(function(){ var i = document.querySelector('textarea[data-bind$=".result.issue"]'); if (!i) return 0; i.value = 'The owner said to ask for a referral today.'; i.dispatchEvent(new Event('input', { bubbles: true })); i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await wait(400);
  eq('  Next', await tap('#actionbar [data-act="step-next"]'), 'OK'); await wait(700);
  ok('  on to pulling away', /Pull away first/.test(await text()), (await text()).slice(0, 200));
  eq('I have pulled away', await tap('#actionbar [data-act="flow-pulledaway"]'), 'OK'); await wait(700);
  let tC = await tyText();
  ok('the thank-you carries our info, on by default after the yes', await has('[data-referral-include="on"] [data-key="referralInclude"][aria-pressed="true"]') &&
    /Put our info in it \(.+ said yes to referring friends\)/.test(await text()), (await text()).slice(0, 500));
  ok('  the reviewed thank-you\'s words, the phone, the website alone on the last line', /passed along our info:\n\n\(404\) 698-1463\n\nhighschoolfirewood\.com$/.test(tC), tC);
  ok('  a blank line between every line, nothing about the driver, no discount, no review link', tC.split('\n').every((l, i) => i % 2 === 1 ? l === '' : l.trim() !== '') &&
    !/driver|discount|Flownext|sent you|https?:/i.test(tC), J(tC));
  ok('  one text: no separate referral note', !(await has('[data-referral-text]')));
  await chrome.screenshot('flownext-C-3-thank-you-with-our-info-390');
  eq('  turn it off', await tap('[data-key="referralInclude"]'), 'OK'); await wait(500);
  ok('  off: the text has none of it', !/698-1463|highschoolfirewood/.test(await tyText()) && await has('[data-referral-include="off"]'), await tyText());
  eq('  and back on', await tap('[data-key="referralInclude"]'), 'OK'); await wait(500);
  ok('  on again', /highschoolfirewood\.com$/.test(await tyText()), await tyText());
  await chrome.eval(`(function(){ window.__sms = []; return 1; })()`);
  eq('Text <name> thank you', await tap('#actionbar [data-act="rd-thanks-text"]'), 'OK'); await wait(700);
  ok('  Messages opens with our phone and website', /highschoolfirewood\.com/.test(decodeURIComponent(await lastSms())) && /698-1463/.test(decodeURIComponent(await lastSms())), await lastSms());
  eq('I sent the thank-you', await tap('[data-key="thankYouSent"]'), 'OK'); await wait(600);
  eq('FINISH THE STOP', await tap('#actionbar [data-act="finish-stop"]'), 'OK'); await wait(1600);
  await flushUntil(NB.shared, /COMPLETE/);
  let nC = '';
  for (let t = 0; t < 8 && !/YES:1/.test(nC); t++) { nC = sql(`SELECT group_concat(json_extract(event_payload_json, '$.answer') || ':' || json_extract(event_payload_json, '$.sent') || ':' || ifnull(json_extract(event_payload_json, '$.who'), '') || ':' || json_extract(event_payload_json, '$.asked'), ',') FROM (SELECT event_payload_json FROM completion_events WHERE route_stop_id = ${lit(NB.shared)} AND event_type = 'NOTE' AND json_extract(event_payload_json, '$.kind') = 'REFERRAL_ASK' ORDER BY rowid)`); if (!/YES:1/.test(nC)) await wait(1000); }
  eq('  HSF has REFERRAL_ASK: yes at the door (who), then our info sent with the thank-you', nC, 'YES:0:Neighbor Sam:1,YES:1:Neighbor Sam:1');
  let rvC = '';
  for (let t = 0; t < 8 && !/NOT ASKED/.test(rvC); t++) { rvC = sql(`SELECT json_extract(event_payload_json, '$.outcome') FROM completion_events WHERE route_stop_id = ${lit(NB.shared)} AND event_type = 'REVIEW_STATUS' ORDER BY rowid DESC LIMIT 1`); if (!/NOT ASKED/.test(rvC)) await wait(1000); }
  eq('  and the review: NOT ASKED, as he said', rvC, 'NOT ASKED');

  /* ================= D: BOTH (review link texted + referral yes) ================= */
  console.log('\n== D: both: they want the review link texted, and said yes to a referral ==');
  const S3 = JSON.parse(String(await chrome.eval(`JSON.stringify((function(){ var ids = ${J([B.S1.id, NB.id])}; var s = HSFApp.getShift().stops.find(function (x) { return ids.indexOf(x.id) === -1; }); return s ? { id: s.id } : null; })())`)));
  ok('a third stop to walk', !!S3, S3);
  if (S3) {
    await fastForward(S3.id, 'review');
    eq('I asked (for the review)', await tap('#actionbar [data-act="rd-review"][data-v="asked"]'), 'OK'); await wait(600);
    ok('  What happened when you asked? with I asked for a referral', /What happened when you asked\?/.test(await text()) && await has('[data-act="rd-referral-asked"][data-v="on"]'), (await text()).slice(0, 300));
    eq('  I asked for a referral', await tap('[data-act="rd-referral-asked"][data-v="on"]'), 'OK'); await wait(600);
    eq('  Yes', await tap('#actionbar [data-act="rd-referral"][data-v="yes"]'), 'OK'); await wait(600);
    let fD = await flowOf(S3.id);
    ok('  back on What happened (the review still to answer)', fD.step === 'review' && fD.o === 'ASKED' && fD.ra === 'YES' && /What happened when you asked\?/.test(await text()), fD);
    eq('  They want the link texted', await tap('.rd-choice[data-act="review-agreed"][data-v="link"]'), 'OK'); await wait(700);
    ok('  on to pulling away', /Pull away first/.test(await text()), (await text()).slice(0, 200));
    eq('I have pulled away', await tap('#actionbar [data-act="flow-pulledaway"]'), 'OK'); await wait(700);
    const tD = await tyText();
    const L = tD.split('\n\n');
    ok('the review link alone on the very last line, the website alone on its own line above the review sentence',
      /^https?:\/\/\S+$/.test(L[L.length - 1]) && L[L.length - 2] === 'Thank you for being willing to leave a review. Here is the link:' &&
      L[L.length - 3] === 'highschoolfirewood.com' && L[L.length - 4] === '(404) 698-1463', L);
    ok('  a blank line between every line', tD.split('\n').every((l, i) => i % 2 === 1 ? l === '' : l.trim() !== ''), J(tD));
    await chrome.screenshot('flownext-D-thank-you-both-390');
  }
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.stack || e)));
} finally {
  try { await chrome.close(); } catch {}
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
