/* DP1 (2026-09-30) — GO IS THE DEPARTURE. Driven through the real Driver app, checked on the server.
 *
 * WHAT WAS WRONG, measured on production (fbdbb52): leaving the barn was LEAVE THE BARN at the
 * bottom of the departure checklist (the only control that told the server) plus START THE ROUTE
 * plus the load's GO. Drivers tap GO, because it is where the next step is, and the server never
 * heard: `departed=false`, the departure time pay is computed from was never written, and the
 * Operator's TODAY read "ROUTES GO OUT TODAY … Nothing needs you" with the truck on the road.
 *
 * THIS SUITE HOLDS:
 *   5. one GO tap records the departure (and the home screen offers GO once the truck is loaded);
 *   6. GO with no signal keeps the phone's time of the tap, and the server gets that time;
 *   7. reconnecting (twice) and tapping again records ONE departure, at the same time;
 *   8. the Operator's TODAY sees the truck on the road after GO (read from the Operator side only).
 *      The subject is today's already-approved route when there is one (a Saturday in the gate:
 *      dev-seed's demo route), else a route this suite books for an empty today. Never skipped.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/dp1-one-departure.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { approvePhone } from './_approve-phone.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: Object.assign({ Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' }, opts.headers || {}),
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const auditFor = async (routeId) => (((await api('/api/operator/export?entity=audit_log')).data || {}).rows || [])
  .filter((r) => r.entity_id === routeId);
const departures = (rows) => rows.filter((r) => r.action === 'ROUTE_DEPARTED' || r.action === 'ROUTE_DEPARTED_WITH_OUTSTANDING');

/* A driver, a truck of `cap` Juniors, `n` Junior customers on `date`, approved and sent. */
async function day(label, date, { cap = 2, n = 3 } = {}) {
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Dpgo ' + label + ' ' + tail,
    phone: '(555) 01' + (40 + label.charCodeAt(0) % 50) + '-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: cap,
    evidence_note: 'DP1 departure fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });
  for (let i = 0; i < n; i++) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dpgo-' + label + stamp + i,
      customer_name: 'ZZ Dpgo Cust ' + label + i + ' ' + tail, phone: '(555) 01' + (60 + i) + '-' + tail,
      address: (20 + i) + ' Invented Gate Rd ' + label + tail + ', Cumming', service: 'STACKED', requested_date: date,
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date } });
  }
  /* The send check refuses a plan whose times have already passed (PAST_TIMES, approve-send-truth; the dev server honours the
     test clock only through X-HSF-Test-Now). This suite books TODAY, so on the afternoon or evening of the day it would be
     refused by the wall clock, not by anything it is testing. The plan is offered and sent at 5-6 AM Georgia time, before any
     time on the route. */
  const earlyToday = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) + 'T10:00:00Z';
  const nowHdr = date === new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) ? { 'X-HSF-Test-Now': earlyToday } : {};
  const offered = await api('/api/operator/plan?date=' + date, { headers: nowHdr });
  const sent = offered.data && offered.data.plan ? await api('/api/operator/plan', { method: 'POST', headers: nowHdr, body: { date, action: 'APPROVE_ALL',
    plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'dpgo-' + label + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } }) : { status: 0, data: offered.data };
  const cur = await api('/api/driver/route/current?date=' + date, { token: dv.data.device_token });
  return { date, driverId, token: dv.data.device_token, sent: sent.status === 200, sentData: sent.data,
    routeId: cur.data && cur.data.route && cur.data.route.route_id, loads: cur.data && cur.data.route && cur.data.route.load_count };
}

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
async function network(online) {
  await chrome.send('Network.enable', {});
  await chrome.send('Network.emulateNetworkConditions', { offline: !online, latency: online ? 40 : 0,
    downloadThroughput: online ? 1500000 : 0, uploadThroughput: online ? 750000 : 0 });
  await chrome.eval(`(function(){ try { window.dispatchEvent(new Event(${J(online ? 'online' : 'offline')})); } catch(e){} return 1; })()`);
}
async function phone(d, name) {
  await network(true);
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){}
    return 1; })()`);
  await chrome.goto(API + '/'); await wait(1500);
  await chrome.eval(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(d.token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: ${J(name)},
      truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  await wait(2500);
}
const tap = (sel) => chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if(b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const hash = () => chrome.eval('location.hash');
const modal = () => chrome.eval(`!document.getElementById('modalBackdrop').hidden ? document.getElementById('modalBody').innerText : ''`);
async function home() { await chrome.eval(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400); }
/* START TODAY's questions (the wheelbarrow and the strap, fresh), answered by real taps; then, because this suite is
   about a CLEAN departure, the rest of the departure checklist, which driver-redesign-1 moved to Help (#/readiness),
   answered there with I HAVE IT. A driver who skips it leaves anyway, recorded with what was outstanding. */
async function startDay(full = true) {
  if (full) {
    await chrome.eval(`(function(){ location.hash = '#/readiness'; HSFApp.render(); return 1; })()`); await wait(1500);
    for (let i = 0; i < 40; i++) {
      if ((await tap('[data-act="rdy-confirm"]')) !== 'OK') { await wait(600); if ((await tap('[data-act="rdy-confirm"]')) !== 'OK') break; }
      await wait(450);
    }
  }
  await checkedIn(null);
  await home();
  await tap('[data-act="goto-start"]'); await wait(1500);
  for (let i = 0; i < 40; i++) {
    const r = await tap('[data-act="toggle-start"][aria-pressed="false"]:not([disabled]), [data-act="rdy-toggle"][aria-pressed="false"]');
    if (r !== 'OK') { await wait(600); if ((await tap('[data-act="toggle-start"][aria-pressed="false"]:not([disabled]), [data-act="rdy-toggle"][aria-pressed="false"]')) !== 'OK') break; }
    await wait(350);
    await answerWood();
  }
  await wait(1500);
}
/* wood-at-barn-1: the load screen (and a one-load day's "loaded" tick) asks which wood is on the truck first. */
async function answerWood() {
  if (await chrome.eval(`!!document.querySelector('[data-act="load-wood"]')`)) {
    await tap('[data-act="load-wood"].btn--primary'); await wait(700);
  }
}
async function toLoad1() {
  await tap('[data-act="start-route-now"]'); await wait(900);
  for (let i = 0; i < 3 && (await hash()).indexOf('#/load/1') !== 0; i++) {
    await home();
    await tap('[data-act="goto-load"][data-id="1"]'); await wait(700);
  }
  await answerWood();
}

try {
  await chrome.setViewport(390, 844);
  const [D1, D2] = await emptyDays(async (p) => (await api(p)).data, { seed: 7731, count: 2 });

  console.log('\n== 5. ONE GO TAP RECORDS THE DEPARTURE ==');
  const A = await day('A', D1);
  ok('a two-load day is sent to the driver', A.sent && A.routeId && Number(A.loads) === 2, { sent: A.sent, loads: A.loads, d: A.sentData && J(A.sentData).slice(0, 200) });
  await phone(A, 'ZZ Dpgo A');
  await startDay();
  await toLoad1();
  eq('the start of the day leads to load 1', (await hash()).indexOf('#/load/1'), 0);
  eq('LOAD READY is tapped once', await tap('[data-act="load-confirm"]'), 'OK');
  await wait(800);
  await home();
  const primary = await chrome.eval(`(function(){ var b=document.querySelector('#actionbar .btn--primary'); return b ? { act: b.getAttribute('data-act'), text: b.textContent.trim() } : null; })()`);
  eq('loaded and still at the barn, the next action on home is Go', primary, { act: 'load-left-barn', text: 'Go' });
  const beforeGo = await api('/api/driver/readiness?date=' + D1, { token: A.token });
  eq('before GO the server has no departure', beforeGo.data.departed, false);
  const tapAt = Date.now();
  eq('ONE tap: Go', await tap('#actionbar .btn--primary'), 'OK');
  await wait(3500);
  eq('  nothing else is asked', await modal(), '');
  /* driver-walkthrough-fixes-1: GO lands on the next stop (its arrival-time text), not the stop list. */
  /* (A fixture stop with an unfinished card opens on its card first, exactly as "Go to <name>" does.) */
  ok('  and the driver is on the route, at the next stop', /^#\/(stop|stopedit)\//.test(await hash()), await hash());
  const afterGo = await api('/api/driver/readiness?date=' + D1, { token: A.token });
  eq('that one tap recorded the departure on the server', afterGo.data.departed, true);
  ok('  at the time of the tap', Math.abs(Date.parse(afterGo.data.departed_at) - tapAt) < 5000, { at: afterGo.data.departed_at, tapAt });
  eq('  as one clean departure', departures(await auditFor(A.routeId)).map((r) => r.action), ['ROUTE_DEPARTED']);
  eq('no screen offers LEAVE THE BARN', await chrome.eval(`document.querySelectorAll('[data-act="rdy-leave"]').length`), 0);
  await chrome.screenshot('dp1-go-on-the-route');

  console.log('\n== 6 + 7. GO WITH NO SIGNAL KEEPS THE PHONE TIME; RECONNECTING RECORDS IT ONCE ==');
  const B = await day('B', D2);
  ok('a second two-load day is sent', B.sent && B.routeId && Number(B.loads) === 2, { sent: B.sent, loads: B.loads });
  await phone(B, 'ZZ Dpgo B');
  await startDay();
  await toLoad1();
  await tap('[data-act="load-confirm"]'); await wait(800);
  await network(false);
  const tapB = Date.now();
  eq('GO with no signal', await tap('[data-act="load-left-barn"]'), 'OK');
  await wait(2500);
  eq('  nothing is asked', await modal(), '');
  const q = JSON.parse(String(await chrome.eval(`localStorage.getItem('hsfDepartureQueue_v1') || '[]'`)));
  eq('the departure is saved on the phone', q.length, 1);
  const deviceTime = q[0] && q[0].clientDepartedAt;
  ok('  with the phone time of the tap', !!deviceTime && Math.abs(Date.parse(deviceTime) - tapB) < 3000, { deviceTime, tapB: new Date(tapB).toISOString() });
  ok('  as an ordinary departure, not a leave-anyway', q[0] && q[0].leavingAnyway === false, q[0]);
  eq('the server has not heard yet', (await api('/api/driver/readiness?date=' + D2, { token: B.token })).data.departed, false);
  await wait(4000);                                              // on the road before the bar comes back
  await network(true);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes(); }).then(function(){ return 1; }); })()`);
  await wait(4000);
  const b1 = await api('/api/driver/readiness?date=' + D2, { token: B.token });
  eq('on reconnect the departure is recorded', b1.data.departed, true);
  eq('  at the phone time of the tap, not the time the signal came back', b1.data.departed_at, deviceTime);
  /* Reconnect again, twice, and tap GO once more: the same departure. */
  await network(false); await network(true);
  await chrome.eval(`(function(){ return Promise.all([HSF.shared.sync({ manual: true }), HSF.shared.flushBarnOutboxes && HSF.shared.flushBarnOutboxes()]).then(function(){ return 1; }); })()`);
  await chrome.eval(`(function(){ location.hash = '#/load/1'; HSFApp.render(); return 1; })()`); await wait(500);
  await tap('[data-act="load-left-barn"]');
  await wait(3000);
  const b2 = await api('/api/driver/readiness?date=' + D2, { token: B.token });
  eq('a second reconnect and a second tap do not move the time', b2.data.departed_at, deviceTime);
  eq('  and there is exactly one departure record', departures(await auditFor(B.routeId)).length, 1);
  eq('  and the phone queue is empty', JSON.parse(String(await chrome.eval(`localStorage.getItem('hsfDepartureQueue_v1') || '[]'`))).length, 0);

  console.log('\n== 8. THE OPERATOR SEES THE TRUCK ON THE ROAD ==');
  /* THE SUBJECT IS ALWAYS SOMEBODY'S REAL ROUTE FOR TODAY, AND THIS HALF ALWAYS RUNS.

     TODAY only reads a run for business today, so the subject has to be a route dated today. When
     today already has an approved route that has not left, that route is used exactly as it is — its
     driver's phone is paired through the ordinary name list, the day is started, and GO is tapped
     once. Nothing is approved. Otherwise the suite books one of its own for today. (On a Saturday the
     dev seed's demo day IS today, but the gate's cutover cancels that route and marks its orders
     pre-cutover, so the suite books its own: release-m-2, 2026-10-24, when that approval was refused
     over the pre-cutover orders until day-commit.mjs stopped demanding them.)
     If no subject can be set up, this FAILS; it never skips. */
  const today = String((await api('/api/operator/today')).data.date || '');
  ok('the server says what business today is', /^\d{4}-\d{2}-\d{2}$/.test(today), today);
  const departureRows = async (routeId) => ((((await api('/api/operator/export?entity=route_departures')).data || {}).rows) || [])
    .filter((r) => r.route_id === routeId && r.departed_at);
  const approvedToday = (((await api('/api/operator/routes?date=' + today)).data || {}).routes || [])
    .filter((r) => r.status === 'APPROVED' && r.route_date === today && !r.practice_session_id);
  let subject = null;
  for (const r of approvedToday) {
    if (!(await departureRows(r.id)).length) { subject = { routeId: r.id, driverId: r.driver_id, own: false }; break; }
  }
  if (!subject && approvedToday.length) {
    throw new Error('section 8 has no subject: every approved route for ' + today + ' has already left');
  }
  if (!subject) {
    const C = await day('C', today, { cap: 8, n: 1 });
    /* The approval is the whole of today, so the planner may put the suite's one order on another driver who
       said yes for today (on a Saturday, the dev seed's demo crew). The subject is then that route: one this
       approval just created, for today, with this suite's customer on it. */
    const made = ((C.sentData && C.sentData.routes) || []).filter((r) => r && r.route_id);
    const theirs = C.routeId ? null : (made.find((r) => r.driver_id === C.driverId) || made[0] || null);
    if (!C.sent || !(C.routeId || theirs)) throw new Error('section 8 could not book its own route for an empty ' + today + ': ' + J(C.sentData).slice(0, 300));
    subject = C.routeId ? { routeId: C.routeId, driverId: C.driverId, own: true } : { routeId: theirs.route_id, driverId: theirs.driver_id, own: true };
  }
  console.log('   subject: ' + (subject.own ? 'this suite\'s own route' : 'the approved route already booked for today') +
    ' ' + subject.routeId + ' (driver ' + subject.driverId + ')');

  const cycle = async () => { const d = (await api('/api/operator/today?date=' + today + '&focus=' + today)).data || {};
    return (d.saturday && d.saturday.cycle) || d.cycle || null; };
  const runStep = (c) => ((c && c.steps) || []).find((s) => s.step === 'ROUTES_COMPLETE') || null;
  const c0 = await cycle();
  if (runStep(c0) && runStep(c0).state === 'RUNNING') {
    console.log('   (another route left today already, so "before" cannot be read for this truck alone)');
  } else eq('before GO the Operator reads the routes as not started', runStep(c0) && runStep(c0).state, 'WAITING');
  eq('before GO this route has no departure', (await departureRows(subject.routeId)).length, 0);

  /* Pair a fresh phone as the subject's driver through the ordinary name list.

     A NEW PHONE, WIPED WITH NO APP RUNNING. Clearing localStorage from inside the previous driver's
     app left that app alive until the navigation, and its own save-on-leave could write the old
     driver's settings back, so the "fresh" phone sometimes opened configured, on home, with no name
     list (2 runs in about 12 under load). The origin is wiped from about:blank, through the browser. */
  await network(true);
  await chrome.goto('about:blank');
  await chrome.send('Storage.clearDataForOrigin', { origin: new URL(API).origin, storageTypes: 'all' });
  await chrome.goto(API + '/'); await wait(1500);
  const fresh = await chrome.eval(`JSON.stringify({ token: !!localStorage.getItem('hsfDriverDeviceToken_v1'),
    settings: localStorage.getItem('hsf_driver_settings_v1'), hash: location.hash })`);
  ok('the phone starts unpaired', !JSON.parse(fresh).token, fresh);
  /* Up to a minute: a slow first fetch backs off (DP1), and a loaded gate machine is slow. */
  let listed = false;
  for (let i = 0; i < 600 && !listed; i++) {
    listed = await chrome.eval(`!!document.querySelector('[data-act="shared-pick-name"][data-driver="' + ${J(subject.driverId)} + '"]')`);
    if (!listed) await wait(100);
  }
  ok('the subject\'s driver is on the phone\'s name list', listed, listed ? subject.driverId :
    await chrome.eval(`JSON.stringify({ hash: location.hash, panel: ((document.getElementById('sharedPanel')||{}).innerText||'').slice(0, 200),
      token: !!localStorage.getItem('hsfDriverDeviceToken_v1') })`));
  if (!listed) throw new Error('section 8 could not pair a phone as the subject\'s driver');
  await chrome.eval(`(function(){ document.querySelector('[data-act="shared-pick-name"][data-driver="' + ${J(subject.driverId)} + '"]').click(); return 1; })()`);
  ok('  the Operator approves the phone (security-1)', await approvePhone(api, subject.driverId));
  let paired = false;
  for (let i = 0; i < 400 && !paired; i++) {
    paired = await chrome.eval(`!!localStorage.getItem('hsfDriverDeviceToken_v1') && !!window.HSFApp && (HSFApp.getShift().stops || []).length > 0`);
    if (!paired) await wait(150);
  }
  ok('choosing the name pairs the phone and brings the route', paired);
  const subjectToken = await chrome.eval(`localStorage.getItem('hsfDriverDeviceToken_v1')`);
  /* The once-per-phone truck form (design-perf checkpoint D2), not a daily tap. */
  await chrome.eval(`(function(){ var st = {}; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) {}
    st.configured = true; st.truck = Object.assign({}, st.truck || {}, { year: '2015', make: 'Invented', model: 'Hauler' });
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st)); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2200);
  await chrome.eval(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  await wait(2500);
  eq('the phone holds the subject route', await chrome.eval(`(function(){ var r = HSFApp.routeShape(); return r.route_id || r.routeId || null; })()`), subject.routeId);

  /* driver-redesign-1 (owner's decision 2026-10-18): this driver answers START TODAY only (the wheelbarrow, the
     strap, the moisture meter), never the Help checklist. That is the departure check now: an ordinary departure. */
  await startDay(false);
  /* START THE ROUTE is the departure on a one-load day; on a reload day it opens load 1, whose GO is. */
  eq('START THE ROUTE', await tap('[data-act="start-route-now"]'), 'OK');
  await wait(1200);
  let goControl = 'START THE ROUTE';
  await answerWood();
  if ((await hash()).indexOf('#/load/1') === 0) {
    eq('  on a reload day it opens load 1: LOAD READY', await tap('[data-act="load-confirm"]'), 'OK');
    await wait(800);
    eq('  and GO, once', await tap('[data-act="load-left-barn"]'), 'OK');
    goControl = 'GO';
  }
  /* The departure goes up behind the navigation (it is queued first); give the round trip time to
     land, and stop early the moment it has, or the moment the phone asks something. */
  let asked = '', landed = false;
  const g0 = Date.now();
  while (Date.now() - g0 < 20000) {
    asked = await modal();
    landed = (await departureRows(subject.routeId)).length > 0;
    if (asked || landed) break;
    await wait(500);
  }
  console.log('   departure landed after ' + (Date.now() - g0) + ' ms' + (asked ? '; the phone asked: ' + asked.replace(/\s+/g, ' ').slice(0, 200) : ''));
  eq('  nothing else is asked', asked, '');
  await wait(1000);
  const rows = await departureRows(subject.routeId);
  eq('after ' + goControl + ' THIS route has exactly one departure', rows.length, 1);
  eq('  and exactly one departure record in the audit', departures(await auditFor(subject.routeId)).length, 1);
  eq('  an ORDINARY departure after START TODAY alone (nothing recorded as outstanding)',
     departures(await auditFor(subject.routeId)).map((r) => r.action), ['ROUTE_DEPARTED']);
  eq('  and the driver\'s own read says he has left', (await api('/api/driver/readiness?date=' + today, { token: subjectToken })).data.departed, true);
  const c1 = await cycle();
  eq('after GO the Operator reads the truck as on the road', runStep(c1) && runStep(c1).state, 'RUNNING');
  ok('  and TODAY does not say "ROUTES GO OUT TODAY … Nothing needs you"',
     !(c1 && c1.concern && c1.concern.code === 'NOT_STARTED'), c1 && c1.concern);
  ok('  it says ON THE ROAD when that is the card', !(c1 && c1.stage === 'ROUTES_COMPLETE') || c1.concern.code === 'ON_THE_ROAD', c1 && c1.concern);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await network(true); } catch { /* page gone */ }
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
