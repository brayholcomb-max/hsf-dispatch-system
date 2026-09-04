/* THE DECISION COMES BEFORE THE DASHBOARD (5.0H.55, Parts 6-9).
 *
 * A screenshot of the Saturday screen showed the entire first phone viewport
 * spent on a date field, a Refresh button, a proposal button with a three-line
 * explanation, two tool buttons and six metric cards — and not one word about
 * the thing Harlan opened the screen to do, which is say who can drive.
 *
 * That is not a cosmetic complaint. Every pixel above the decision is scrolling
 * a person does before they can work, on every Saturday, forever.
 *
 * The rule this suite holds, and the only one that matters:
 *
 *   THE FIRST REAL CONTENT ON THE DAY SCREEN IS THE DRIVER DECISION.
 *   Metrics may follow it. Nothing may precede it.
 *
 * It measures pixels rather than reading the DOM order, because "above the
 * fold" is a fact about a phone, not about a document.
 */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const PHONE_W = 390;   /* an iPhone 14/15; 375 is checked at the end too */

let failures = 0, passes = 0;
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
const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ---- a Saturday with drivers who have not answered yet ---- */
const runStamp = 5501 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const block = (((runStamp % 100000) * 7919) % 4000);
const rough = new Date(Date.now() + 86400000 * (3800 + 16 * block));
const DAY = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
  .toISOString().slice(0, 10);
const stamp = String(runStamp).slice(-6);

console.log('\n== a Saturday nobody has been asked about yet ==');
const drivers = [];
for (let i = 0; i < 3; i++) {
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'Decide Driver ' + i + ' ' + stamp,
    phone: '(555) 051-' + String(runStamp + i).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  drivers.push(d.data.driver_id);
}
for (let i = 0; i < 4; i++) {
  await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'dec-' + stamp + '-' + i,
    customer_name: 'Decide Customer ' + i + ' ' + stamp,
    phone: '(555) 052-' + String(runStamp + i * 7).slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
}
ok('the day exists', drivers.length === 3, drivers.length);

await chrome.setViewport(PHONE_W, 844);
await chrome.goto(API + '/operator/');
await wait(2000);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Decide ' + Date.now();
    document.getElementById('newPin').value='7171';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);
await chrome.eval(`(function(){
  var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 'STAGE';}
  var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 'ROUTES';}
  return 'NONE'; })()`);
await wait(1000);
await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
  i.value=${JSON.stringify(DAY)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
await wait(4000);

console.log('\n== the driver decision is the first thing on the screen ==');
const layout = JSON.parse(String(await chrome.eval(`(function(){
  var top = function (sel) {
    var n = document.querySelector(sel);
    if (!n) return null;
    var r = n.getBoundingClientRect();
    return Math.round(r.top + window.scrollY);
  };
  var decide = document.querySelector('.card--decide');
  var firstBtn = decide ? decide.querySelector('[data-act="avail-set"]') : null;
  return JSON.stringify({
    vh: window.innerHeight,
    decideTop: top('.card--decide'),
    firstYesTop: firstBtn ? Math.round(firstBtn.getBoundingClientRect().top + window.scrollY) : null,
    dateTop: top('#routeDate'),
    suggestTop: top('[data-act="suggest-plan"]'),
    kpiTop: top('.kpis'),
    toolsTop: top('[data-act="more-open"]'),
    heading: decide ? (decide.querySelector('.decide-h') || {}).textContent || '' : '',
    driverRows: document.querySelectorAll('.drow').length,
    yesButtons: document.querySelectorAll('[data-act="avail-set"][data-response="YES"]').length
  });
})()`)));

ok('there is a decision block', layout.decideTop !== null, layout);
ok('  headed with the actual question',
   /Who can drive/i.test(layout.heading), layout.heading);
ok('  listing the drivers', layout.driverRows >= 3, layout);
ok('  each with a YES', layout.yesButtons >= 3, layout);

/* THE MEASUREMENT THAT MATTERS. */
ok('the first YES button is above the fold on a phone',
   layout.firstYesTop !== null && layout.firstYesTop < layout.vh,
   { firstYes: layout.firstYesTop, viewport: layout.vh });

for (const [what, top] of [['the date field', layout.dateTop],
                           ['the proposal button', layout.suggestTop],
                           ['the metric cards', layout.kpiTop],
                           ['the tool buttons', layout.toolsTop]]) {
  if (top === null) { ok('  ' + what + ' is not on this screen', true); continue; }
  ok('  ' + what + ' comes after the decision, not before',
     top > layout.decideTop, { [what]: top, decision: layout.decideTop });
}

console.log('\n== and saying yes works from there ==');
{
  const before = String(await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="avail-set"][data-response="YES"]');
    return b ? b.className : 'NONE'; })()`));
  await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="avail-set"][data-response="YES"]');
    if (b) b.click(); return !!b; })()`);
  await wait(2500);
  const after = JSON.parse(String(await chrome.eval(`(function(){
    var d = document.querySelector('.card--decide');
    return JSON.stringify({
      marked: document.querySelectorAll('[data-act="avail-set"][aria-pressed="true"]').length,
      says: d ? (d.querySelector('.decide-n') || {}).textContent || '' : ''
    });
  })()`)));
  ok('the answer is recorded and shown', after.marked >= 1, { before, after });
  ok('  and the screen says how many can drive',
     /driver.{0,3} can drive|Nobody has said yes/i.test(after.says), after.says);
}

console.log('\n== and it still fits a 375px phone ==');
{
  await chrome.setViewport(375, 812);
  await wait(700);
  const narrow = JSON.parse(String(await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="avail-set"]');
    var r = b ? b.getBoundingClientRect() : null;
    return JSON.stringify({
      firstBtnTop: r ? Math.round(r.top + window.scrollY) : null,
      firstBtnH: r ? Math.round(r.height) : 0,
      vh: window.innerHeight,
      overflow: document.documentElement.scrollWidth > window.innerWidth + 2
    });
  })()`)));
  ok('the decision is still above the fold at 375px',
     narrow.firstBtnTop !== null && narrow.firstBtnTop < narrow.vh, narrow);
  ok('  the buttons are still thumb-sized', narrow.firstBtnH >= 40, narrow);
  ok('  and nothing overflows sideways', !narrow.overflow, narrow);
}

try { await chrome.close(); } catch { /* the browser is not the subject */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
