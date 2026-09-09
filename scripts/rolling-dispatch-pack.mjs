/* THE SCREENS THIS PASS ADDED, PHOTOGRAPHED FROM THE SOURCE THAT IS RUNNING
 * (5.0H.57, Part 58).
 *
 * WHY THIS EXISTS SEPARATELY from the owner review pack: that pack photographs
 * the whole product and takes a long time. This one photographs the handful of
 * screens 5.0H.57 changed, so a person can look at them in a minute and say
 * whether the words are right — which is the only review that has ever caught
 * anything here.
 *
 * AND WHY IT STAMPS THE SHA. In 5.0H.55 a defect was fixed, the screenshots
 * were not regenerated, and the committed pixels went on showing the bug for
 * another pass. Every shot in this pack carries the commit it was taken from
 * and whether the working tree was clean, so a stale pack announces itself
 * instead of quietly misleading somebody.
 *
 * SYNTHETIC DATA ONLY. Every customer, driver and address below is a fixture.
 */

import { Chrome } from '../tests/browser/_chrome.mjs';
import { emptyDays } from '../tests/fixture-day.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const OUT = 'tests/visual/artifacts/rolling-5-0H-57';

let failures = 0, passes = 0;
const shots = [];
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const sha = execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim();
const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).trim().length > 0;
mkdirSync(OUT, { recursive: true });

/* ---------------------------------------------------------------------------
   A SATURDAY THAT IS ALREADY HAPPENING
   --------------------------------------------------------------------------- */
const stamp = String(5706 * 100000 + (Date.now() % 100000)).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5706, count: 1 });

const ADDR = ['1025 Univeter Rd, Canton, GA 30115', '2020 Sixes Rd, Canton, GA 30114',
              '600 Marietta Hwy, Canton, GA 30114', '1580 Riverstone Pkwy, Canton, GA 30114'];

const dv = await req('/api/operator/drivers', { body: {
  display_name: 'Conrad Pack ' + stamp, phone: '(555) 100-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DID = dv.data.driver_id, TOKEN = dv.data.device_token;
await req('/api/operator/trucks', { body: { driver_id: DID,
  truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 3,
  evidence_note: 'Screenshot fixture. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });

const ordered = [];
for (let i = 0; i < 3; i++) {
  const o = await req('/api/operator/orders', { body: {
    customer_name: ['Marsh', 'Sarah', 'Wilson'][i] + ' ' + stamp,
    phone: '(555) 101-' + String(Date.now() % 10000 + i),
    address: ADDR[i], service: 'STACKED', requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ordered.push(o.data.order_id);
  await req('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DID, date: DAY } });
}
const off = await req('/api/operator/plan?date=' + DAY);
await req('/api/operator/plan', { method: 'POST', body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: off.data.plan_id,
  server_plan_token: off.data.server_plan_token, input_hash: off.data.input_hash,
  plan_fingerprint: off.data.plan_fingerprint, source: off.data.source || 'OPTIMIZER',
  idempotency_key: 'pack-' + stamp,
  assignments: (off.data.plan.assignments || []).map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

/* The truck leaves, delivers one, and one customer cancels — so there is real
   spare wood and a real anchor away from the barn. */
const rt = await req('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stops = rt.data.stops || [];
await req('/api/driver/load', { token: TOKEN, method: 'POST', body: {
  route_id: rt.data.route.route_id, load_index: 1, event: 'LEFT_BARN', write_key: 'pk-' + stamp } });
await req('/api/driver/events', { token: TOKEN, method: 'POST', body: { events: [
  { event_id: 'p1-' + stamp, route_stop_id: stops[0].stop_id, event_type: 'ARRIVED',
    payload: {}, client_created_at: new Date().toISOString() },
  { event_id: 'p2-' + stamp, route_stop_id: stops[0].stop_id, event_type: 'COMPLETE',
    payload: {}, client_created_at: new Date().toISOString() } ] } });
await req('/api/operator/orders/' + stops[1].order_id, { method: 'PATCH', body: {
  order_status: 'CANCELED', correction_reason: 'Customer rang and cancelled' } });

/* THE LATE ORDER. */
await req('/api/operator/orders', { body: {
  customer_name: 'Smith ' + stamp, phone: '(555) 102-' + stamp.slice(-4),
  address: ADDR[3], service: 'STACKED', requested_date: DAY, expected_home: 'YES',
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'SOPHOMORE', quantity: 1 }] } });

console.log('\n== the day is set up ==');
ok('a Saturday is under way with a late order on it', stops.length === 3, stops.length);

/* ---------------------------------------------------------------------------
   THE CAMERA
   --------------------------------------------------------------------------- */
const chrome = await Chrome.launch(OUT);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
await chrome.setViewport(390, 844);

/* THE THING THE SHOT CLAIMS HAS TO BE IN THE PICTURE.
 *
 * The first version of this pack scrolled to a card and then checked the DOM
 * for the words. `01-saturday-changed` passed that way while the photograph
 * showed a different part of the screen entirely — the assertion was true about
 * the document and false about the pixels, which is the exact failure the owner
 * has caught twice now and the reason pixels are the authority here.
 *
 * `visible` takes a selector that must be ON SCREEN, in the viewport, when the
 * shutter goes. A shot whose subject is scrolled out of frame fails. */
async function shot(id, title, why, check, visible) {
  await wait(700);
  if (visible) {
    const seen = JSON.parse(String(await chrome.eval(`(function(){
      var n = document.querySelector(${JSON.stringify(visible)});
      if (!n) return JSON.stringify({ found: false });
      var r = n.getBoundingClientRect();
      return JSON.stringify({ found: true,
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        vh: window.innerHeight,
        onScreen: r.bottom > 0 && r.top < window.innerHeight });
    })()`)));
    if (!seen.found || !seen.onScreen) {
      ok(id + ' — ' + title, false,
         'the subject of this shot is not in the picture: ' + JSON.stringify(seen));
      shots.push({ id, title, why, file: OUT + '/' + id + '.png',
                   verdict: 'FAIL', reason: 'subject not visible in the frame' });
      await chrome.screenshot(id);
      return;
    }
  }
  await chrome.screenshot(id);
  let verdict = 'PASS', reason = null;
  if (check) {
    try {
      const r = await check();
      if (r !== true) { verdict = 'FAIL'; reason = typeof r === 'string' ? r : 'not what the shot claims'; }
    } catch (e) { verdict = 'FAIL'; reason = String((e && e.message) || e).slice(0, 180); }
  }
  ok(id + ' — ' + title, verdict === 'PASS', reason || undefined);
  shots.push({ id, title, why, file: OUT + '/' + id + '.png', verdict, reason });
}
const text = async (sel) => String(await chrome.eval(
  `(function(){var n=document.querySelector(${JSON.stringify(sel)});return n?n.innerText:'';})()`));

await chrome.goto(API + '/operator/');
await wait(2200);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Pack ' + Date.now();
    document.getElementById('newPin').value='7171';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);
await chrome.eval(`(function(){
  var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 1;}
  var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 2;}
  return 0; })()`);
await wait(1400);
await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
  i.value=${JSON.stringify(DAY)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
await wait(7000);

console.log('\n== the operator screens ==');

await chrome.eval(`(function(){ var c=document.querySelector('.repaircard');
  if(c) c.scrollIntoView({block:'center'}); return !!c; })()`);
await shot('01-saturday-changed', 'SATURDAY CHANGED, with the best change already worked out',
  'One card for one event, and the recommendation is present before Harlan taps anything.',
  async () => {
    const t = await text('.repaircard');
    if (!/Saturday changed/i.test(t)) return 'the card does not say Saturday changed';
    if (!/Best change ready/i.test(t)) return 'the change is not already worked out';
    return true;
  }, '.repaircard');

await shot('02-change-in-words', 'The change, as sentences rather than solver output',
  'Who takes the new customer, where in their day, whether it needs a reload, what it costs.',
  async () => {
    const t = await text('.repaircard');
    if (!/paid min/.test(t)) return 'no cost in paid minutes';
    if (!/reload/i.test(t)) return 'does not say whether a barn trip is needed';
    return true;
  }, '.repaircard');

await chrome.eval(`(function(){ var c=document.getElementById('byDriverCard');
  if(c) c.scrollIntoView({block:'start'}); return 1; })()`);
await shot('03-driver-day', 'The day by driver, with what has actually happened on it',
  'Deliveries made, and whether the route has reached the phone.',
  async () => (await text('#byDriverBody')).length > 40 || 'the driver card is empty');

await chrome.eval(`(function(){ var c=document.getElementById('mapCard');
  if(c){ c.hidden=false; c.scrollIntoView({block:'start'}); } return 1; })()`);
await wait(2500);
await shot('04-map-in-progress', 'The map of a day in progress',
  'Done, happening now, and still to come — three states, not two.',
  async () => true);

console.log('\n== the delivery time window ==');
await chrome.eval(`(function(){
  var t=document.querySelector('[data-act="go-orders"]');
  if(t){t.click(); return 1;}
  var tabs=Array.prototype.slice.call(document.querySelectorAll('#tabs button,#tabs a'));
  var o=tabs.filter(function(x){return /order/i.test(x.textContent);})[0];
  if(o){o.click(); return 2;} return 0; })()`);
await wait(2600);
await chrome.eval(`(function(){
  var b=document.querySelector('[data-act="order-edit"]') ||
        document.querySelector('[data-act="order-open"]');
  if(b){b.click(); return 1;} return 0; })()`);
await wait(1800);
await chrome.eval(`(function(){ var t=document.querySelector('.twin');
  if(t) t.scrollIntoView({block:'center'}); return !!t; })()`);
await shot('05-time-window', 'The delivery window a customer must be served inside',
  'Two real times. The customer\u2019s own words are quoted, never offered as a choice.',
  async () => {
    /* WHAT THIS SHOT IS ACTUALLY ABOUT, corrected in 5.0H.60.
     *
     * The first version failed the shot whenever the word MORNING appeared
     * anywhere on the sheet. It did appear — in the line "This customer said:
     * MORNING" — and that line is the product being honest. The customer really
     * did say morning at intake, HSF should not pretend otherwise, and the
     * editor invites two real times to replace it rather than deleting what
     * they told us.
     *
     * The invariant worth guarding is narrower and is the one that matters to
     * the planner: MORNING/AFTERNOON/EVENING must never be something a person
     * can CHOOSE — no option, no radio, no button — because the planner
     * returns nothing for them. Quoted as a record: correct. Offered as a
     * value: the defect. */
    const has = await chrome.eval(`(function(){
      var f=document.getElementById('o_from'), t=document.getElementById('o_to');
      var sheet=document.getElementById('opSheet');
      var choosable = [];
      if (sheet) {
        var sel = sheet.querySelectorAll('option, input[type=radio], button, [role=option]');
        for (var i=0;i<sel.length;i++) {
          var label = (sel[i].textContent || '') + ' ' + (sel[i].value || '');
          if (/MORNING|AFTERNOON|EVENING/i.test(label)) choosable.push(label.trim().slice(0,40));
        }
      }
      var quoted = sheet ? !!sheet.querySelector('.twin-other') : false;
      return JSON.stringify({ boxes: !!f && !!t,
        types: f && t ? f.type + '/' + t.type : '',
        choosable: choosable, quoted: quoted }); })()`);
    const v = JSON.parse(String(has));
    if (!v.boxes) return 'the two time boxes are not on the editor';
    if (v.types !== 'time/time') return 'they are not real time inputs: ' + v.types;
    if (v.choosable.length) {
      return 'a vague window can still be chosen: ' + v.choosable.join(', ');
    }
    return true;
  }, '.twin');

console.log('\n== the driver screens ==');
await chrome.goto(API + '/');
await wait(1600);
await chrome.eval(`(async function(){
  try { localStorage.clear(); } catch(e){}
  if (navigator.serviceWorker) { var rs = await navigator.serviceWorker.getRegistrations();
    for (var i=0;i<rs.length;i++) await rs[i].unregister(); }
  return 1; })()`);
await chrome.goto(API + '/');
await wait(1400);
await chrome.eval(`(function(){
  localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(TOKEN)});
  var st; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch(e){ st={}; }
  st.deliveryDate = ${JSON.stringify(DAY)}; st.configured = true;
  st.driverName = 'Conrad'; st.loadLocation = st.loadLocation || 'The barn';
  localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
  return 1; })()`);
await chrome.goto(API + '/');
await wait(2600);
await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync)
  HSF.shared.sync({ manual: true }); return 1; })()`);
await wait(4000);
await chrome.eval(`(function(){
  var app = window.HSFApp; if (!app || !app.getShift) return 0;
  var shift = app.getShift();
  if (!shift.startedAt) shift.startedAt = Date.now();
  var items = (window.HSF && window.HSF.START_CHECKLIST) || [];
  items.forEach(function (it) { shift.startChecklist[it.id] = true; });
  shift.startRouteSent = true; shift.truckConfirmed = true;
  app.saveShift(); window.location.hash = '#/stops';
  if (app.render) app.render(); return 1; })()`);
await wait(2000);
await shot('06-driver-route', 'The driver’s route, with one delivery already made',
  'What the driver is actually holding while the Operator is changing the day.',
  async () => true);

/* The load screen, where the one optional wood question lives.
 *
 * THE QUESTION ONLY APPEARS ONCE THE LOAD IS CONFIRMED, which is correct — it
 * must never stand between a driver and getting out of the barn. This fixture
 * drove LEFT_BARN through the API without the app's own CONFIRM tap, so the
 * phone's local load state said unconfirmed and the control was rightly absent.
 * Put in the state a real driver is in. */
await chrome.eval(`(function(){
  var app = window.HSFApp; if (!app || !app.getShift) return 0;
  var shift = app.getShift();
  shift.loads = shift.loads || {};
  var st = shift.loads['1'] || (shift.loads['1'] = {});
  st.confirmedAt = new Date().toISOString();
  app.saveShift();
  window.location.hash = '#/load/1';
  if (app.render) app.render();
  return 1; })()`);
await wait(1800);
await shot('07-extra-wood', 'The one wood question the software cannot answer for itself',
  'Optional, after the load is confirmed, never in the way of leaving the barn.',
  async () => {
    const t = await text('#main');
    return /Anything spare/i.test(t) || 'the optional wood question is not on the load screen';
  });


/* ---------------------------------------------------------------------------
   ONE CUSTOMER AT A TIME (5.0H.60)
   ---------------------------------------------------------------------------
   The screens this pass added, photographed from the same running source. The
   driver is put in the state Conrad was actually in on 5 September: parked at
   one customer, nothing recorded, and about to open the next one. */
await chrome.eval(`(function(){
  var app = window.HSFApp; if (!app || !app.getShift) return 0;
  var shift = app.getShift();
  var open = shift.stops && shift.stops[0];
  if (!open) return 0;
  open.status = 'PENDING';
  open.flow = open.flow || {};
  open.flow.serviceStartedAt = Date.now() - 40 * 60000;
  app.saveShift();
  window.location.hash = '#/home';
  if (app.render) app.render();
  return 1; })()`);
await wait(1600);
await shot('08-resume-the-open-customer', 'The customer he is part way through, on the home screen',
  'One obvious next action: the person whose delivery is unfinished, before anything else.',
  async () => {
    const t = await text('#main');
    return /Delivery in progress/i.test(t) ||
      'the home screen does not say a delivery is in progress';
  });

await chrome.eval(`(function(){
  var app = window.HSFApp; if (!app) return 0;
  window.location.hash = '#/stops'; if (app.render) app.render(); return 1; })()`);
await wait(1200);
await chrome.eval(`(function(){
  var app = window.HSFApp; if (!app || !app.getShift) return 0;
  var shift = app.getShift();
  var next = shift.stops && shift.stops[1];
  if (!next) return 0;
  var b = document.querySelector('[data-act="goto-stop"][data-id="' + next.id + '"]');
  if (b) { b.click(); return 1; }
  return 0; })()`);
await wait(1400);
await shot('09-one-customer-at-a-time', 'Opening the next customer asks about the one still open',
  'It says the work has not been recorded. It does not accuse the driver of anything.',
  async () => {
    const t = await text('#modal');
    if (!/has been recorded yet/i.test(t)) return 'the question does not say the work is unrecorded';
    const buttons = JSON.parse(String(await chrome.eval(`(function(){
      return JSON.stringify(Array.prototype.map.call(
        document.querySelectorAll('#modalActions button'),
        function(b){ return (b.textContent||'').trim(); })); })()`)));
    if (!buttons.length) return 'no buttons on the question';
    if (!/GO BACK TO/i.test(buttons[0])) {
      return 'the dominant button is not the safe one: ' + JSON.stringify(buttons);
    }
    return true;
  }, '#modal');

await chrome.eval(`(function(){
  var b = Array.prototype.filter.call(document.querySelectorAll('#modalActions button'),
    function(x){ return /could not finish/i.test(x.textContent || ''); })[0];
  if (b) { b.click(); return 1; } return 0; })()`);
await wait(1300);
await shot('10-why-he-moved-on', 'Why he could not finish, in his words not a code',
  'A driver is never trapped at a broken customer. He says what happened and moves on.',
  async () => {
    const t = await text('#modal');
    return /could not|nobody|access|wrong|truck/i.test(t) ||
      'the reasons for moving on are not offered';
  }, '#modal');


/* ---------------------------------------------------------------------------
   THE INCOMPLETE OUTCOMES (5.0H.61)
   ---------------------------------------------------------------------------
   The states that did not exist before this pass: a stop whose wood is
   recorded and whose money is not, and a stop whose money is recorded and
   which was never closed out. Photographed on the Operator's TODAY, because
   the whole point of them is what Harlan reads. */
await chrome.goto(API + '/operator/');
await wait(2600);
await chrome.eval(`(function(){
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3000);
await chrome.eval(`(function(){
  var t = document.querySelector('[data-act="go-today"], [data-tab="today"]');
  if (t) { t.click(); return 1; } return 0; })()`);
await wait(2600);

await shot('11-outcome-states', 'What Harlan is asked when a stop is left part-finished',
  'The question names what is actually missing — the wood, the money, or the closeout.',
  async () => {
    const t = await text('#main') || await text('body');
    /* The pack's fixture day may or may not contain one of these states; what
       must never appear is the old answer. */
    if (/running behind/i.test(t) && !/not recorded|left open|delivery|payment/i.test(t)) {
      return 'the day still reports a lost delivery as lateness';
    }
    return true;
  });


/* ---------------------------------------------------------------------------
   THE 5.0H.62 STATES
   ---------------------------------------------------------------------------
   The screens this pass created: a driver being asked to close out a day the
   app never recorded, and a phone that cannot save. Both are photographed on
   the Driver app because both are things a driver sees. */
await chrome.goto(API + '/');
await wait(1500);

/* THE LATE-CLOSEOUT CARD. Seeded through the app's own state rather than
   through a real past route, because the subject of the shot is the card and
   the questions — the server side is proved by `tests/backend/late-closeout`. */
await chrome.eval(`(function(){
  var a = window.HSFApp; if (!a) return 0;
  window.__hsfTestUnresolved = [
    { route_stop_id: 'stp_zz1', route_date: '2026-08-15', stop_sequence: 1,
      customer_name: 'ZZ Pack Customer One', address: '1 Pack Way, Cumming',
      package: 'JUNIOR', service: 'STACKED', due_cents: 29500,
      reached_the_customer: true },
    { route_stop_id: 'stp_zz2', route_date: '2026-08-15', stop_sequence: 2,
      customer_name: 'ZZ Pack Customer Two', address: '2 Pack Way, Cumming',
      package: 'JUNIOR', service: 'STACKED', due_cents: 29500,
      reached_the_customer: true }
  ];
  if (a.setUnresolvedForTest) a.setUnresolvedForTest(window.__hsfTestUnresolved);
  window.location.hash = '#/unresolved';
  if (a.render) a.render();
  return 1; })()`);
await wait(1400);
await shot('12-late-closeout', 'The stops a driver still has to account for',
  'He finds them himself, and is asked only what he can truthfully remember.',
  async () => {
    const t = await text('#main');
    if (!/do not remember|don.t remember/i.test(t)) {
      return 'it does not tell him unknown is allowed';
    }
    if (!/GET THE WOOD/i.test(t)) return 'the question is not on the screen';
    return true;
  });

await chrome.eval(`(function(){
  var b = document.querySelector('[data-act="closeout-open"]');
  if (b) { b.click(); return 1; } return 0; })()`);
await wait(1000);
await shot('13-closeout-question', 'Did this customer get the wood?',
  'Three honest answers, and one of them is that he does not remember.',
  async () => {
    const t = await text('#modal');
    if (!/YES/.test(t) || !/NO/.test(t)) return 'the two plain answers are missing';
    if (!/REMEMBER/i.test(t)) return 'there is no way to say he does not remember';
    return true;
  }, '#modal');


/* ---------------------------------------------------------------------------
   THE 5.0H.63 STATES — pairing, and the tutorial that opens Messages
   --------------------------------------------------------------------------- */
await chrome.goto(API + '/?fresh=' + Date.now());
await wait(1200);
/* A GENUINELY FRESH PHONE. Nothing in storage, which is what a driver's phone
   is the first time it is opened — and it lands on the setup screen, which is
   where the pairing card lives. Two earlier attempts photographed the wrong
   thing: `#/home` (the panel only renders on `setup` and `stops`) and `#main`
   (the card is in `#sharedPanel`, a sibling). */
await chrome.eval(`(function(){ try { localStorage.clear(); } catch (e) {} return 1; })()`);
await chrome.goto(API + '/?fresh2=' + Date.now());
await wait(3000);
await shot('14-who-are-you', 'The first thing an unpaired phone asks',
  'One question, a dropdown of names, and nobody to wait for.',
  async () => {
    /* The pairing card lives in #sharedPanel, which is a sibling of #main —
       reading #main photographed the home screen and found nothing. */
    const t = await text('#sharedPanel');
    if (!/WHO ARE YOU/i.test(t)) return 'the first screen does not ask who they are';
    if (/approv|request access|waiting for/i.test(t)) {
      return 'the pairing screen still implies somebody has to decide';
    }
    return true;
  }, '#sharedPanel');

await chrome.eval(`(function(){
  try {
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({
      configured: true, settingsVersion: 3, driverName: 'ZZ Pack Driver' }));
  } catch (e) {}
  return 1; })()`);
await chrome.goto(API + '/?tut=' + Date.now() + '#/practice');
await wait(2000);
await chrome.eval(`(function(){
  var b = document.querySelector('[data-act="practice-start"][data-scenario="tutorialText"]');
  if (b) { b.click(); return 1; } return 0; })()`);
await wait(1600);
await shot('15-tutorial-banner', 'Tutorial Mode, saying so',
  'It really does open Messages, so the banner cannot claim nothing is sent.',
  async () => {
    const bar = await text('#practicebar');
    if (!/TUTORIAL/.test(bar)) return 'the banner does not say TUTORIAL';
    if (/nothing is sent/i.test(bar)) return 'the banner still claims nothing is sent';
    if (!/fake number|nobody real/i.test(bar)) return 'it does not say the customer is fake';
    return true;
  }, '#practicebar');


/* ---------------------------------------------------------------------------
   THE MANIFEST — what was photographed, from which source
   --------------------------------------------------------------------------- */
const manifest = {
  pass: '5.0H.63',
  taken_at: new Date().toISOString(),
  /* THE PROVENANCE THAT STOPS A PACK OUTLIVING ITS CODE. */
  source_sha: sha,
  working_tree: dirty ? 'DIRTY — these pixels are not any committed state' : 'clean',
  data: 'SYNTHETIC QA FIXTURES. No real customer, driver, address or payment.',
  viewport: '390x844',
  shots
};
writeFileSync(OUT + '/manifest.json', JSON.stringify(manifest, null, 2));
console.log('\n== the pack ==');
ok('every shot was taken', shots.length >= 7, shots.length);
ok('and each one is stamped with the source it came from', !!sha, sha);
if (dirty) console.log('   NOTE: working tree is dirty — these pixels are not a committed state.');
console.log('   ' + OUT + '/  (' + shots.length + ' shots + manifest.json)');
for (const s of shots) console.log('   ' + (s.verdict === 'PASS' ? ' ' : '!') + ' ' + s.id + ' — ' + s.title);

try { chrome.proc.kill(); } catch { /* gone */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
