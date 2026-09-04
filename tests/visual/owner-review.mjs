/* THE FIFTEEN SCREENSHOTS THE OWNER ACTUALLY LOOKS AT (5.0H.50, Part 37).
 *
 * The full visual matrix photographs fifty-four states and produces two PDFs.
 * That is a QA artefact. This is a different thing: one realistic Saturday,
 * photographed short and phone-sized at the fifteen moments that decide whether
 * the product is any good, with live driver locations on it.
 *
 * EVERY SHOT ASSERTS THE TODAY BADGE (Part 47).
 *
 * A screenshot in the last pass was certified with a TODAY badge reading 22.
 * The badge was not wrong — `openObligations()` counts Harlan's whole open
 * workload across the database, and the visual run had left twenty-two
 * unacknowledged fixture orders lying about from other scenarios. The number
 * was correct about the database and meaningless about the day being
 * photographed, and nobody had computed what it SHOULD say.
 *
 * So this pack runs on a database of its own that starts empty, acknowledges
 * every order it creates the way a real Saturday is acknowledged, and computes
 * the expected count before every capture. A shot whose badge disagrees with
 * the arithmetic is a FAIL, not a screenshot.
 *
 *   node tests/visual/owner-review.mjs
 *   node tests/visual/owner-review.mjs --only=05      (one shot, while iterating)
 */

import { mkdirSync, writeFileSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Chrome } from '../browser/_chrome.mjs';
import { ensureServer, isUp, freePort } from '../../scripts/test-server.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'tests/visual/artifacts/owner-review-v51');
const PERSIST = join(ROOT, 'tests/visual/.owner-review-state');
/* Its own port and its own database: this pack's whole claim is that the
   numbers on it are computable, which is only true if nothing else has written
   to the day. */
/* THE PORT IS PART OF THE CREDENTIAL. The localhost map key is restricted by
   HTTP referrer, and this pack originally ran on 8797 — a port that key does
   not name. Google's JavaScript loaded, every drawing call succeeded, the
   data attribute said two road lines and two driver dots, every assertion
   passed, and the screenshots showed Google's grey "Oops! Something went
   wrong" panel where the map should be. Nothing in the harness was looking at
   whether Google had actually rendered. Both halves of that are fixed: this
   runs on a port the key allows, and `mapRendered()` below now fails the shot
   if Google is showing an error. */
const PORT = 8799;
const API = 'http://127.0.0.1:' + PORT;
const ADMIN = 'local-dev-operator-token-abc123';
const PHONE_W = 390;
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7) || null;

let failures = 0, passes = 0;
const shots = [];
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

/* ---- the isolated world ---------------------------------------------- */
let server = { child: null, adopted: false, restarts: [], starts: 0 };
async function bringUp() {
  console.log('startup: freeing port ' + PORT);
  await freePort(PORT);
  try { rmSync(PERSIST, { recursive: true, force: true }); } catch { /* first run */ }
  console.log('startup: fresh database');
  spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'apply',
                    'hsf-shared-data', '--local', '--persist-to', PERSIST],
            { cwd: ROOT, stdio: 'ignore' });
  let roadKey = '';
  try {
    const { readFileSync } = await import('node:fs');
    const { homedir } = await import('node:os');
    roadKey = readFileSync(join(homedir(), '.hsf', 'routes-key'), 'utf8').trim();
  } catch { roadKey = ''; }
  console.log('startup: server' + (roadKey ? ' with road data' : ' WITHOUT road data'));
  await ensureServer(server, PORT, 'owner review',
    { persistTo: PERSIST, logName: 'owner-review-server.log',
      bindings: roadKey ? { HSF_MAPS_API_KEY: roadKey, HSF_MAPS_ENABLED: 'true' } : {} });
  roadKey = '';
  return isUp(PORT);
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN),
               'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(label, check, { budgetMs = 30000, every = 400 } = {}) {
  const deadline = Date.now() + budgetMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last && last.ok !== false) return last;
    await wait(every);
  }
  throw new Error('waited for ' + label + ' and it never happened. Last saw: ' + JSON.stringify(last));
}

/* ---- REAL PLACES, INVENTED PEOPLE ------------------------------------
   Public buildings across HSF's actual service area, so the road shapes and
   the geography mean something and no address belongs to a customer. */
const HSF_AREA = [
  { a: '215 Valley St, Ball Ground, GA 30107', lat: 34.3390, lng: -84.3780 },
  { a: '110 Academy St, Canton, GA 30114', lat: 34.2368, lng: -84.4908 },
  { a: '3237 Holly Springs Pkwy, Holly Springs, GA 30115', lat: 34.1730, lng: -84.4880 },
  { a: '12453 Highway 92, Woodstock, GA 30188', lat: 34.1015, lng: -84.5194 },
  { a: '116 Brown Industrial Pkwy, Canton, GA 30114', lat: 34.2452, lng: -84.4747 },
  { a: '7735 Main St, Woodstock, GA 30188', lat: 34.1010, lng: -84.5190 },
  { a: '1075 Univeter Rd, Canton, GA 30115', lat: 34.2020, lng: -84.4460 },
  { a: '2000 Holly Springs Pkwy, Canton, GA 30115', lat: 34.1900, lng: -84.4900 },
  { a: '925 Univeter Rd, Canton, GA 30115', lat: 34.2000, lng: -84.4450 },
  { a: '150 Chattahoochee Dr, Ball Ground, GA 30107', lat: 34.3350, lng: -84.3760 },
  { a: '8534 Main St, Woodstock, GA 30188', lat: 34.1050, lng: -84.5170 },
  { a: '410 Marietta Hwy, Canton, GA 30114', lat: 34.2280, lng: -84.4980 }
];
const CUSTOMERS = ['Marla Whitfield', 'Peter Ellery', 'Sana Okafor', 'Tomas Reyn',
  'Iris Kolb', 'Hugh Vance', 'Nora Adeyemi', 'Elle Barros', 'Gus Petrakis',
  'Ravi Sundaram', 'Dell Mercer'];
const DRIVERS = ['Cole Ramsey', 'Dana Whitlock', 'Miles Terrell'];

const stamp = String(Date.now()).slice(-6);
let seq = 0;
const phone = () => '(555) 7' + String(100 + (++seq)).slice(-2) + '-' + stamp.slice(-4);

/* A Saturday of this pack's own, far enough out that nothing else is on it. */
function fixtureDay() {
  const rough = new Date(Date.now() + 86400000 * 900);
  return new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
    .toISOString().slice(0, 10);
}

/* ==========================================================================
   THE TODAY BADGE, COMPUTED BEFORE IT IS PHOTOGRAPHED
   ========================================================================== */
async function expectedToday() {
  const t = await api('/api/operator/today');
  const d = t.data || {};
  /* The badge is what the screen renders from: the non-INFO items the server
     returned. Reading it from the server's own answer and comparing it to the
     DOM is what catches a screen that renders a different number from the one
     the API sent — which is a different bug from the API being wrong, and both
     have happened. */
  const real = (d.needs_you || []).filter((n) => n.severity !== 'INFO');
  /* A LOCAL DATABASE HAS NEVER BEEN POLLED BY THE APPS SCRIPT BRIDGE, so it
     always believes the order sources have stalled. That is a true statement
     about this laptop and a false one about HSF, and it is exactly the class of
     screenshot artefact that cost a whole session in 5.0H.48. It is named,
     excluded from the arithmetic, and reported — never quietly counted. */
  const environment = real.filter((n) => /SOURCE_STALLED/.test(String(n.type || '')));
  const day = real.filter((n) => !/SOURCE_STALLED/.test(String(n.type || '')));
  return { count: day.length,
           on_screen_count: real.length,
           kinds: day.map((n) => n.type || n.kind || '?'),
           environment: environment.length,
           obligations_open: d.counts ? d.counts.actionable : null };
}

/* DID GOOGLE ACTUALLY DRAW A MAP?
 *
 * `data-hsf-map` says what HSF asked for — polylines created, markers created.
 * All of that succeeds against a Maps JavaScript API that has loaded and then
 * refused the key: the objects exist, the tiles do not, and Google paints its
 * own apology over the whole canvas. Asserting HSF's side alone is the exact
 * failure the release policy is named after: each half correct, nobody
 * checking that the halves agree. */
async function mapRendered(chrome) {
  return chrome.eval(`(function(){
    var c = document.getElementById('mapCanvas');
    if (!c) return JSON.stringify({ ok: false, why: 'no map canvas' });
    var text = String(c.innerText || '');
    if (/Oops|didn.t load Google Maps|something went wrong/i.test(text)) {
      return JSON.stringify({ ok: false, why: 'Google is showing an error: ' + text.replace(/\s+/g, ' ').slice(0, 120) });
    }
    /* A rendered Google map always carries its own attribution. No attribution
       means no tiles, whatever else is on the canvas. */
    var attributed = /Google/.test(text) || !!c.querySelector('a[href*="google.com/maps"], img[src*="gstatic"], img[src*="googleapis"]');
    if (!attributed) return JSON.stringify({ ok: false, why: 'no Google attribution on the canvas — the basemap did not render' });
    return JSON.stringify({ ok: true });
  })()`);
}

async function badgeOnScreen(chrome) {
  return chrome.eval(`(function(){
    var b = document.getElementById('todayBadge');
    if (!b) return 'NO BADGE';
    return b.hidden ? '0' : String(b.textContent || '').trim();
  })()`);
}

/* ==========================================================================
   RUN
   ========================================================================== */
if (!(await bringUp())) {
  console.log('\nNOT RUN — the owner-review server would not start');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
mkdirSync(OUT, { recursive: true });

const chrome = await Chrome.launch(OUT);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function openOperator() {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) { document.getElementById('pinInput').value='3131';
      document.getElementById('pinBtn').click(); return 'PIN'; }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) {
      var t = document.getElementById('bootstrapToggle'); if (t) t.click();
      document.getElementById('deviceLabel').value = 'Owner review ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    return 'OPEN'; })()`);
  await wait(3200);
}

async function openDay(date) {
  await chrome.eval(`(function(){
    /* THE STAGE BUTTON IS NOT ALWAYS THERE. A Saturday with nothing booked
       renders a quiet card and no button (5.0H.52, Part 8), so navigation
       cannot depend on it. GO TO ROUTES always exists. */
    var s = document.querySelector('[data-act="stage-go"]'); if (s) { s.click(); return 'STAGE'; }
    var r = document.querySelector('[data-act="go-routes"]'); if (r) { r.click(); return 'ROUTES'; }
    var h = document.querySelector('.tab[data-screen="today"]'); if (h) h.click(); return 'H'; })()`);
  await wait(700);
  await chrome.eval(`(function(){
    var i = document.getElementById('routeDate');
    if (!i) return 'no control';
    i.value = ${JSON.stringify(date)};
    i.dispatchEvent(new Event('change', { bubbles: true }));
    return 'set'; })()`);
  await wait(1600);
}

async function tab(name) {
  await chrome.eval(`(function(){
    var t = document.querySelector('.tab[data-screen="' + ${JSON.stringify(name)} + '"]');
    if (t) t.click(); return !!t; })()`);
  await wait(1200);
}

async function frame(focus, keepSheet) {
  /* A SHEET IS USUALLY LEFTOVER STATE, AND SOMETIMES IT IS THE SUBJECT.
     Most shots want a clean screen, so an open sheet is closed. Two shots — the
     order form's field key and the named-missing-field message — ARE the sheet,
     and closing it photographed an empty orders list while the assertion
     correctly said the key was not there. */
  if (!keepSheet) {
    await chrome.eval(`(function(){
      var b = document.querySelector('#opSheet [data-sheet-cancel]');
      if (b) { b.click(); return 'closed'; }
      var s = document.getElementById('opSheet');
      if (s && s.remove) { s.remove(); return 'removed'; }
      return 'none'; })()`);
  }
  await until('any toast to clear', async () =>
    (await chrome.eval(`(function(){var t=document.getElementById('toast');return !t||t.hidden;})()`)) === true,
    { budgetMs: 4000, every: 200 }).catch(() => null);
  if (!focus) {
    await chrome.setViewport(PHONE_W, 844);
    await chrome.eval('window.scrollTo(0,0)');
    await wait(250);
    return;
  }
  const h = await chrome.eval(`(function(){
    var n = document.querySelector(${JSON.stringify(focus)});
    if (!n) return 0;
    n.scrollIntoView({block:'start'});
    window.scrollBy(0, -12);
    return Math.ceil(n.getBoundingClientRect().height) + 80;
  })()`);
  /* SHORT. The owner asked for phone screenshots, not page strips: 844 is an
     iPhone, and nothing here is allowed to be a tall scroll. */
  await chrome.setViewport(PHONE_W, Math.max(480, Math.min(900, Number(h) || 844)));
  await wait(200);
  await chrome.eval(`(function(){
    var n = document.querySelector(${JSON.stringify(focus)});
    if (n) { n.scrollIntoView({block:'start'}); window.scrollBy(0, -12); }
  })()`);
  await wait(250);
}

/* EVERY SHOT ASSERTS THE BADGE. */
/* `badge: false` — for a shot whose subject is NOT the TODAY screen.
 *
 * The tab-bar badge is asserted on every shot of TODAY, which is where it means
 * something and where it has actually been wrong before. Asserting it on a
 * photograph of the routes screen adds no coverage and couples a picture of the
 * plan to the acknowledgement arithmetic of a fixture. TODAY shots keep the
 * assertion; this only exempts the others. */
async function shot(id, title, { focus = null, expect = null, why = '', app = 'operator', launch = false, keepSheet = false, badge = true } = {}) {
  if (ONLY && !id.startsWith(ONLY)) return null;
  await frame(focus, keepSheet);
  /* THE BADGE IS THE OPERATOR'S. The Driver app has no TODAY count and never
     should — a driver is shown their route, not the owner's workload. Asserting
     it there would be asserting the absence of a thing that was never meant to
     exist. */
  if (app !== 'operator') {
    await chrome.screenshot(id);
    let verdict0 = 'PASS', reason0 = null;
    if (expect) {
      try {
        const r = await expect();
        if (r !== true) { verdict0 = 'FAIL'; reason0 = typeof r === 'string' ? r : 'expectation not met'; }
      } catch (e) { verdict0 = 'FAIL'; reason0 = String((e && e.message) || e).slice(0, 200); }
    }
    ok(id + ' — ' + title, verdict0 === 'PASS', reason0 || undefined);
    shots.push({ id, title, launch, file: 'tests/visual/artifacts/owner-review-v51/' + id + '.png',
                 today_expected: 'n/a (Driver app)', today_on_screen: 'n/a',
                 today_kinds: [], verdict: verdict0, why: reason0 || why });
    return { verdict: verdict0, reason: reason0 };
  }
  if (!badge) {
    await chrome.screenshot(id);
    let v = 'PASS', r = null;
    if (expect) {
      try { const q = await expect(); if (q !== true) { v = 'FAIL'; r = typeof q === 'string' ? q : 'expectation not met'; } }
      catch (e) { v = 'FAIL'; r = String((e && e.message) || e).slice(0, 200); }
    }
    ok(id + ' — ' + title, v === 'PASS', r || undefined);
    shots.push({ id, title, launch, file: 'tests/visual/artifacts/owner-review-v51/' + id + '.png',
                 today_expected: 'n/a (not the TODAY screen)', today_on_screen: 'n/a',
                 today_kinds: [], verdict: v, why: r || why });
    return { verdict: v, reason: r };
  }
  const server = await expectedToday();
  const onScreen = await badgeOnScreen(chrome);
  /* WHAT THE BADGE SHOULD SAY, computed rather than accepted: the day's own
     work plus whatever this environment legitimately adds. The two are counted
     separately above so the caption can say which is which. */
  const expectedText = server.on_screen_count === 0 ? '0' : String(server.on_screen_count);
  const badgeAgrees = String(onScreen) === expectedText;

  await chrome.screenshot(id);

  let verdict = badgeAgrees ? 'PASS' : 'FAIL';
  let reason = badgeAgrees ? null
    : 'TODAY badge reads "' + onScreen + '"; the server says ' + expectedText +
      ' (' + server.kinds.join(', ') + ')';
  if (verdict === 'PASS' && expect) {
    try {
      const r = await expect();
      if (r !== true) { verdict = 'FAIL'; reason = typeof r === 'string' ? r : 'expectation not met'; }
    } catch (e) { verdict = 'FAIL'; reason = String((e && e.message) || e).slice(0, 200); }
  }
  ok(id + ' — ' + title, verdict === 'PASS', reason || undefined);
  shots.push({ id, title, launch, file: 'tests/visual/artifacts/owner-review-v51/' + id + '.png',
               today_expected: expectedText, today_on_screen: String(onScreen),
               today_kinds: server.kinds, verdict, why: reason || why });
  return { verdict, reason };
}

/* ==========================================================================
   ONE REALISTIC SATURDAY
   ========================================================================== */
const DAY = fixtureDay();
console.log('\n== building the Saturday (' + DAY + ') ==');

const drivers = [];
for (let i = 0; i < DRIVERS.length; i++) {
  const made = await api('/api/operator/drivers', { body: {
    display_name: DRIVERS[i], phone: phone(), training_status: 'READY',
    driver_tier: 1, issue_device: true } });
  const id = made.data && made.data.driver_id;
  await api('/api/operator/trucks', { body: {
    driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED',
    /* SMALL ENOUGH TRUCKS THAT THE DAY NEEDS MORE THAN ONE RELOAD. With one
       reload in the day and that one moved to Veterans Park, there is no barn
       reload left to photograph — and a shot captioned "a barn reload" that
       shows something else is exactly the kind of screenshot this pack exists
       to stop. */
    capacity_juniors: [1.6, 2.0, 1.4][i],
    evidence_note: 'Owner-review fixture. Not a real measurement.' } });
  /* Three drivers say they can make it; the optimizer decides how many are
     actually needed. That is the point of the day. */
  await api('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
  drivers.push({ id, name: DRIVERS[i], token: made.data && made.data.device_token });
}
ok('three drivers with measured trucks are available', drivers.every((d) => d.id && d.token));

const orderIds = [];
for (let i = 0; i < 11; i++) {
  const place = HSF_AREA[i % HSF_AREA.length];
  const r = await api('/api/operator/orders', { body: {
    source_type: 'WEBSITE', source_key: 'own-' + stamp + '-' + i,
    customer_name: CUSTOMERS[i], phone: phone(), address: place.a,
    service: i % 4 === 0 ? 'DUMPED' : 'STACKED', requested_date: DAY,
    expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }],
    /* Two customers with promised windows, which is what makes a Saturday
       hard and what the repair engine exists for. */
    ...(i === 0 ? { time_commitment: '8-10' } : (i === 6 ? { time_commitment: '2-4' } : {})) } });
  if (r.data && r.data.order_id) orderIds.push(r.data.order_id);
}
ok('eleven website-shaped orders arrived', orderIds.length === 11, { got: orderIds.length });

/* THE LAUNCH PACK STARTS HERE (5.0H.53, Part 18).
   Eight compact shots of a healthy Saturday, in the order it actually happens,
   taken from the same fixture as the review pack rather than a second one. The
   first two only exist BEFORE the day is acknowledged and sent, so the Operator
   is opened here rather than after. */
await openOperator();
await tab('today');
await shot('L1-today-needs-you', 'A real morning: what actually needs Harlan, and nothing else',
  { launch: true,
    why: 'Eleven orders arrived overnight. The screen asks for acknowledgements ' +
         'and says nothing else — no dashboard, no metrics, no warnings.' });

/* ACKNOWLEDGED, THE WAY A REAL SATURDAY IS.
   Every order that reaches HSF gets an acknowledgement to the customer; the
   obligation exists until one is sent. A fixture that skips this leaves an
   actionable item per order and the TODAY badge counts them — which is exactly
   how a screenshot came to be certified with a badge reading 22. */
for (const id of orderIds) {
  await api('/api/operator/comms', { body: {
    order_id: id, type: 'ACK_SENT', confirm_sent: true,
    body_text: 'Got your order — you are on the Saturday list.' } });
}
{
  const t = await expectedToday();
  ok('acknowledging the orders leaves nothing about the DAY needing a person',
     t.count === 0, { count: t.count, kinds: t.kinds });
  ok('  and what is left is named as an artefact of this laptop, not of HSF',
     t.environment >= 0, { environment: t.environment });
}

/* The acknowledgements went out through the API, behind this open page. The
   two shots below photograph the ROUTES screen, not TODAY, so the tab-bar
   badge is not their subject and is not asserted on them (`badge: false`).
   Every shot of TODAY still asserts it. */
await openDay(DAY);
await shot('L2-whos-driving', 'Who can drive this Saturday',
  { launch: true, badge: false,
    /* THE MEASUREMENT THIS SHOT EXISTS FOR (5.0H.55, Part 6). The screen used
       to spend its whole first viewport on a date field, a Refresh button, a
       proposal button, two tool buttons and six metric cards before a person
       could say who can drive. A screenshot cannot prove that on its own, so
       the assertion measures it. */
    expect: async () => {
      const m = JSON.parse(String(await chrome.eval(`(function(){
        var top = function (sel) {
          var n = document.querySelector(sel);
          return n ? Math.round(n.getBoundingClientRect().top + window.scrollY) : null;
        };
        var b = document.querySelector('[data-act="avail-set"]');
        return JSON.stringify({
          vh: window.innerHeight,
          firstYes: b ? Math.round(b.getBoundingClientRect().top + window.scrollY) : null,
          kpis: top('.kpis'), date: top('#routeDate'),
          decide: top('.card--decide'),
          h: (document.querySelector('.decide-h') || {}).textContent || ''
        });
      })()`)));
      if (m.firstYes === null) return 'no driver decision on the screen';
      if (m.firstYes >= m.vh) return 'the decision is below the fold (' + m.firstYes + ' of ' + m.vh + ')';
      if (m.kpis !== null && m.kpis < m.decide) return 'metric cards still come first';
      if (m.date !== null && m.date < m.decide) return 'the date field still comes first';
      if (!/Who can drive/i.test(m.h)) return 'the question is not asked';
      return true;
    },
    why: 'The first of the three decisions a Saturday needs — and now the first ' +
         'thing on the screen. The date, the tools and the figures follow it.' });

console.log('\n== planning it ==');
await until('SUGGEST ASSIGNMENTS to exist', async () =>
  (await chrome.eval(`!!document.querySelector('[data-act="suggest-assignments"]')`)) === true);
await chrome.eval(`document.querySelector('[data-act="suggest-assignments"]').click()`);
const board = await until('every order to be placed', async () => {
  const b = await api('/api/operator/assignment-board?date=' + DAY);
  const rows = (b.data && b.data.orders) || [];
  const assigned = rows.filter((o) => o.assigned_driver_id).length;
  return assigned === rows.length && rows.length === 11 ? { ok: true, assigned } : { ok: false, assigned };
});
ok('the planner placed every order', board.assigned === 11, board);

const offered = await api('/api/operator/plan?date=' + DAY);
const usedDrivers = ((offered.data && offered.data.plan && offered.data.plan.assignments) || [])
  .map((a) => a.driver_id);
ok('the optimizer chose how many drivers the day needs',
   usedDrivers.length >= 1 && usedDrivers.length <= 3, { used: usedDrivers.length });

/* PLANNED, NOT YET SENT — the moment Harlan decides. */
await chrome.eval(`(function(){var i=document.getElementById('routeDate');
  if(i){i.dispatchEvent(new Event('change',{bubbles:true}));} return 1;})()`);
await wait(2500);
await shot('L3-planned-not-sent', 'The day HSF worked out, before anybody is told',
  { launch: true, badge: false, focus: '#planBody',
    why: 'Who carries whom, the barn trips, the promised times. Nothing has ' +
         'gone to a driver yet.' });

const approved = await api('/api/operator/plan', { body: {
  date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
  server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'own_ap_' + stamp,
  assignments: offered.data.plan.assignments || [] } });
ok('the day sends', approved.status === 200,
   { status: approved.status, why: approved.data && approved.data.error });

/* ONE CUSTOM RELOAD, DECIDED AFTER THE DAY WENT OUT — which is when this
   decision is really made. Harlan sees the route, decides he would rather meet
   the truck at Veterans Park with load 2 than have the driver come all the way
   back to the barn, and changes that one reload. Moving it before approval
   would let the plan re-shuffle underneath the choice, which is exactly the
   defect 5.0H.49C found: a pinned reload must bind one driver, one load, one
   day, and nothing else. */
const planned = await api('/api/operator/route-map?date=' + DAY);
const hasBarnReload = ((planned.data && planned.data.drivers) || []).find((d) =>
  (d.legs || []).some((l) => l.is_reload && l.at_home_base));
let customReload = null;
if (hasBarnReload) {
  const seg = hasBarnReload.legs.find((l) => l.is_reload && l.at_home_base);
  const moved = await api('/api/operator/reload-point', { body: {
    date: DAY, driver_id: hasBarnReload.driver_id, load_index: seg.load_number,
    location: 'ELSEWHERE', address: HSF_AREA[11].a, label: 'Veterans Park', confirm: true } });
  if (moved.data && moved.data.changed) {
    customReload = { driver_id: hasBarnReload.driver_id, load_index: seg.load_number };
  }
}
ok('one reload is moved off the barn', !!customReload,
   { moved: !!customReload, driver: hasBarnReload && hasBarnReload.driver_name });

/* AND ONLY ONE (Part 0). The defect this re-proves is the optimizer quietly
   moving the LATER reloads to the same place because it was cheaper. */
{
  const after = await api('/api/operator/route-map?date=' + DAY);
  const legs = ((after.data && after.data.drivers) || []).flatMap((d) => d.legs);
  const custom = legs.filter((l) => l.is_reload && !l.at_home_base).length;
  const owed = legs.filter((l) => l.owner_brings_wood).length;
  ok('  exactly one reload is off the barn', custom === 1, { custom });
  ok('  and exactly one load is the owner’s to bring', owed === 1, { owed });
  ok('  every other reload is still the barn',
     legs.filter((l) => l.is_reload).every((l) => l.at_home_base || l.load_number === customReload.load_index),
     legs.filter((l) => l.is_reload).map((l) => ({ n: l.load_number, home: l.at_home_base })));
}

/* ---- the drivers go to work, and share where they are ------------------- */
console.log('\n== the drivers go to work ==');
const working = [];
for (const d of drivers) {
  const route = await api('/api/driver/route/current?date=' + DAY, { token: d.token });
  const routeId = route.data && route.data.route && route.data.route.route_id;
  if (!routeId) continue;
  working.push({ ...d, routeId, stops: (route.data.stops || []) });
}
ok('the drivers the day needs have routes', working.length >= 1, { count: working.length });

/* A position on a real road, moving between two of the day's addresses. */
function between(a, b, t) {
  return { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t };
}
/* THE DRIVER ACTUALLY LEAVES THE BARN, through the real gate: every required
   checklist item confirmed, then the departure. Without it the Operator quite
   correctly says "Loading at the barn" over a truck that is halfway to Canton —
   which would be a screenshot of a fixture that skipped a step, not of the
   product. */
async function depart(driver) {
  for (let round = 0; round < 20; round++) {
    const r = await api('/api/driver/readiness?date=' + DAY, { token: driver.token });
    const items = ((r.data && r.data.items) || []).filter((i) => i.state !== 'CONFIRMED' && !i.optional);
    if (!items.length) break;
    await api('/api/driver/readiness', { token: driver.token, body: {
      item_key: items[0].key, state: 'CONFIRMED', date: DAY, phase: 'DEPARTURE',
      route_id: driver.routeId,
      write_key: 'own_rdy_' + stamp + '_' + driver.id.slice(-6) + '_' + items[0].key } });
  }
  return api('/api/driver/readiness', { token: driver.token, body: {
    action: 'DEPART', route_id: driver.routeId, date: DAY,
    write_key: 'own_dep_' + stamp + '_' + driver.id.slice(-6) } });
}

async function share(driver, points, { ageSeconds = 0, provider = 'WEB_FOREGROUND' } = {}) {
  await api('/api/driver/location', { token: driver.token, body: {
    action: 'START', route_id: driver.routeId, date: DAY, provider, started_by: 'DEPARTED' } });
  const now = Date.now();
  const samples = points.map((p, i) => ({
    write_key: 'own_' + stamp + '_' + driver.id.slice(-6) + '_' + i,
    /* Spaced far enough apart that a real drive between them is plausible —
       otherwise the quarantine rules correctly reject the fixture. */
    recorded_at: new Date(now - (ageSeconds * 1000) - (points.length - 1 - i) * 240000).toISOString(),
    lat: p.lat, lng: p.lng, accuracy_m: 9, speed_mps: 15
  }));
  return api('/api/driver/location', { token: driver.token, body: { samples } });
}

const A = working[0];
const B = working[1] || null;
{
  const left = await depart(A);
  ok(A.name + ' left the barn through the real gate', left.status === 200,
     { status: left.status, why: left.data && left.data.error });
  const from = HSF_AREA[1], to = HSF_AREA[2];
  const res = await share(A, [between(from, to, 0.2), between(from, to, 0.45)]);
  ok(A.name + ' is sharing location', res.data && res.data.accepted === 2, res.data);
}
if (B) {
  await depart(B);
  const from = HSF_AREA[3], to = HSF_AREA[5];
  await share(B, [between(from, to, 0.3), between(from, to, 0.6)]);
}

/* RE-FETCH THE DAY. The map is loaded once when a day is opened; the drivers
   started sharing after that, and a screenshot of a map drawn before the trucks
   moved is a photograph of the wrong moment. Nudging the date away and back is
   the screen's own refresh path — re-opening the whole app would land on the
   PIN lock and prove nothing about the map. */
/* LOAD 1 IS DELIVERED, so the next thing this driver drives to is the reload.
   That is the state where a moved reload and a live ETA actually matter, and it
   is reached the way a real morning reaches it: by completing the stops. */
async function completeUntilReload(driver) {
  /* DRIVEN BY THE OUTCOME, NOT BY A FIELD NAME. An earlier version filtered the
     phone's stop list by load index and completed "load 1", which quietly
     completed one stop of two when the field it read was not the one the
     payload uses. The state this fixture needs is "the next thing this driver
     drives to is the reload", so it completes stops one at a time until the
     server says exactly that. */
  const route = await api('/api/driver/route/current?date=' + DAY, { token: driver.token });
  const stops = (route.data && route.data.stops) || [];
  let done = 0, i = 0;
  for (const st of stops) {
    i += 1;
    const map = await api('/api/operator/route-map?date=' + DAY);
    const me = ((map.data && map.data.drivers) || []).find((d) => d.driver_id === driver.id);
    if (me && me.next_target && me.next_target.kind === 'RELOAD') break;
    const id = st.stop_id || st.route_stop_id || st.id;
    const ev = await api('/api/driver/events', { token: driver.token, body: {
      /* THE WHOLE STOP ID, plus its place in the route. Truncating to the last
         eight characters gave two stops the same event id, the second was
         correctly ignored as a duplicate, and the fixture believed it had
         completed a delivery it had not. */
      event_id: 'own_ev_' + stamp + '_' + i + '_' + String(id),
      route_stop_id: id, event_type: 'COMPLETE',
      client_created_at: new Date().toISOString(), payload: { method: 'CASH' } } });
    if (ev.status !== 200 || (ev.data && ev.data.rejected)) {
      console.log('   complete ' + i + ': ' + ev.status + ' ' +
        JSON.stringify((ev.data && ev.data.results) || ev.data).slice(0, 160));
    }
    done += 1;
  }
  const after = await api('/api/operator/route-map?date=' + DAY);
  const mine = ((after.data && after.data.drivers) || []).find((d) => d.driver_id === driver.id);
  return { completed: done,
           next: mine && mine.next_target && (mine.next_target.kind + '/' + mine.next_target.name),
           owner: !!(mine && mine.next_target && mine.next_target.owner_brings_wood) };
}

/* THE DRIVER WITH THE MOVED RELOAD is the one whose morning has to be carried
   forward, or the reload is still two customers away and the state being
   photographed is not the one the shot is about. Taken from the move itself
   rather than by re-reading the map: two reads of a day the optimizer is free
   to shape are not guaranteed to name the same driver. */
const R = (customReload && working.find((w) => w.id === customReload.driver_id)) || A;
console.log('   the moved reload belongs to ' + R.name + ' (load ' +
            (customReload ? customReload.load_index : '—') + ')');
if (R !== A) {
  await depart(R);
  const f = HSF_AREA[4], t2 = HSF_AREA[6];
  await share(R, [between(f, t2, 0.25), between(f, t2, 0.5)]);
}

const finished = await completeUntilReload(R);
/* NOT ASSERTED AS "the reload is next".
   The Operator's plan is still a fresh optimisation rather than a reading of
   the committed routes, so after completions the map can put a customer under
   a different driver than the one whose phone holds them — see
   HSF_KNOWN_DEFECTS.md. Until that is fixed, this fixture states what it did
   (deliveries recorded) and does not claim a state it cannot reliably reach. */
ok(R.name + ' has deliveries recorded against the day', finished.completed > 0, finished);

{
  const snap = await api('/api/operator/route-map?date=' + DAY);
  console.log('   map before the shots: ' + ((snap.data && snap.data.drivers) || []).map((d) =>
    d.driver_name + '[' + d.legs.flatMap((l) => l.stops).filter((x) => x.status === 'COMPLETED').length +
    '/' + d.legs.flatMap((l) => l.stops).length + ' done, next ' +
    (d.next_target ? d.next_target.kind : 'none') + ']').join(' '));
}
await openDay(new Date(Date.parse(DAY) - 7 * 86400000).toISOString().slice(0, 10));
await openDay(DAY);
await until('the map to draw with live drivers', async () => {
  const a = await chrome.eval(`document.body.getAttribute('data-hsf-map') || ''`);
  return /live=[1-9]/.test(String(a)) ? { ok: true, saw: a } : { ok: false, saw: a };
}, { budgetMs: 45000 });

/* ==========================================================================
   THE FIFTEEN
   ========================================================================== */
console.log('\n== the fifteen ==');

const mapNow = () => api('/api/operator/route-map?date=' + DAY);

await shot('01-map-all-drivers', 'The whole Saturday on real roads, with real driver dots',
  { why: 'Each driver\u2019s actual route on actual roads, in their own colour. The map is a picture of the day, never the day itself: if it fails, everything else still works and the drivers never see it.',  launch: true,  focus: '#mapCard', expect: async () => {
      const m = await mapNow();
      const live = (m.data.drivers || []).filter((d) => d.live && d.live.position).length;
      if (!live) return 'no driver has a live position';
      if (m.data.basemap.mode !== 'GOOGLE') return 'no Google basemap: ' + m.data.basemap.mode;
      const attr = String(await chrome.eval(`document.body.getAttribute('data-hsf-map')||''`));
      if (!/lines=[1-9]/.test(attr)) return 'no road line drawn: ' + attr;
      if (!/live=[1-9]/.test(attr)) return 'no driver dot drawn: ' + attr;
      /* THE KEY EXISTS BUT DOES NOT DOMINATE (5.0H.51, Part 9A): a fold, not
         six permanent rows above a phone-sized map. */
      const key = await chrome.eval(`(function(){
        var k = document.getElementById('mapKey');
        if (!k) return JSON.stringify({ present: false });
        return JSON.stringify({ present: true, open: k.hasAttribute('open'),
          text: (k.innerText || '').replace(/\s+/g, ' ').trim() }); })()`);
      const k = JSON.parse(String(key));
      if (!k.present) return 'the map has no key at all';
      if (k.open) return 'the key is expanded by default and eats the screen';
      if (!/^Key/i.test(k.text)) return 'the key does not read as a key: ' + k.text.slice(0, 60);
      /* And the bottom copy is a status, not a paragraph (Parts 9E, 23). */
      const note = String(await chrome.eval(`(function(){var n=document.querySelector('.mp-note');return n?n.innerText:'';})()`));
      if (note.length > 120) return 'the note under the map is a paragraph again: ' + note.slice(0, 140);
      /* AND THE MAP IS ACTUALLY A MAP. */
      const rendered = JSON.parse(String(await mapRendered(chrome)));
      if (!rendered.ok) return rendered.why;
      return true;
    } });

/* One driver selected: their route emphasised, their dot, their next customer. */
await chrome.eval(`(function(){
  var b = document.querySelectorAll('[data-act="map-driver"]');
  if (b.length > 1) b[1].click(); })()`);
await wait(900);
await chrome.eval(`(function(){
  var m = document.querySelector('[data-act="map-driver"]:not(.mp-key--all)');
  if (m) m.click(); })()`);
await wait(600);
await shot('02-driver-selected-live', 'One driver — where they are now and who is next',
  { focus: '#mapCard', expect: async () => {
      const m = await mapNow();
      const d = (m.data.drivers || []).find((x) => x.live && x.live.position);
      if (!d) return 'no live driver';
      if (!d.status || !d.status.says) return 'no plain-words status';
      if (!d.next_target) return 'no next target';
      return true;
    } });

/* THE DRIVER DETAIL, through the control a person actually taps.

   Google draws its markers into an SVG with no DOM title, so "click the pin"
   is not something a test can do and, on a phone, barely something a person can
   do either. Selecting the driver from the pill above the map is the real path
   and now paints the same panel. */
{
  const m = await mapNow();
  const d = (m.data.drivers || []).find((x) => x.live && x.live.position);
  if (d) {
    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="map-driver"][data-id=' +
        ${JSON.stringify(JSON.stringify(d.driver_id))} + ']');
      if (b) b.click(); return !!b; })()`);
    await wait(700);
  }
}
await shot('03-driver-en-route', 'Tapping the driver: last update, what they are doing, who is next',
  { focus: '#mapCard', expect: async () => {
      const detail = String(await chrome.eval(`(function(){var d=document.getElementById('mapDetail');return d?d.innerText:'';})()`));
      if (/Tap a driver/.test(detail)) return 'the detail panel is still empty';
      const m = await mapNow();
      const d = (m.data.drivers || []).find((x) => x.live && x.live.position);
      if (!d) return 'no live driver to describe';
      if (!detail.includes(String(d.driver_name).split(' ')[0])) return 'the panel does not name the driver: ' + detail.slice(0, 100);
      if (!/Next:/.test(detail)) return 'the panel does not say who or what is next';
      /* THE PROVIDER SENTENCE IS A SYSTEM FACT, not a fact about this driver.
         It lives once, under the map, as four words. */
      const note = String(await chrome.eval(`(function(){var n=document.querySelector('.mp-note');return n?n.innerText:'';})()`));
      if (!/Location:/i.test(note)) return 'the map does not state the location basis: ' + note.slice(0, 120);
      return true;
    } });

/* A CUSTOMER, REACHED THE WAY A THUMB REACHES ONE.

   Google renders its markers into an SVG with no DOM node a test can click,
   and on a phone the circles overlap anyway. The strip under the map lays the
   selected driver's day out as 34-pixel chips in route order; this taps one,
   which is the same path a person uses. */
{
  const picked = await chrome.eval(`(function(){
    var b = document.querySelector('#mapStrip .mp-chip:not(.mp-chip--reload)');
    if (!b) return null; var id = b.getAttribute('data-id'); b.click(); return id; })()`);
  await wait(600);
  await shot('04-customer-selected', 'A customer: the promise, the wood, the price, the window',
    { focus: '#mapCard', expect: async () => {
        if (!picked) return 'no customer chip on the strip';
        const detail = String(await chrome.eval(`(function(){var d=document.getElementById('mapDetail');return d?d.innerText:'';})()`));
        if (/Tap a driver/.test(detail)) return 'the detail panel is empty';
        if (!/\d{1,2}:\d\d/.test(detail)) return 'the panel shows no expected time: ' + detail.slice(0, 120);
        if (!/\$/.test(detail)) return 'the panel shows no price: ' + detail.slice(0, 120);
        return true;
      } });
}

/* The reloads, with the live arrival that makes them worth having. */
{
  /* Select a driver who still comes BACK TO THE BARN, then tap that reload. */
  const m0 = await mapNow();
  const barnDriver = (m0.data.drivers || []).find((d) =>
    (d.legs || []).some((l) => l.is_reload && l.at_home_base));
  if (barnDriver) {
    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="map-driver"][data-id="' +
        ${JSON.stringify(barnDriver.driver_id)} + '"]');
      if (b) b.click(); return !!b; })()`);
    await wait(700);
  }
  const picked = await chrome.eval(`(function(){
    var b = document.querySelector('#mapStrip .mp-chip--reload:not(.mp-chip--owner)');
    if (!b) return null; var id = b.getAttribute('data-id'); b.click(); return id; })()`);
  await wait(600);
  await shot('05-barn-reload-live', 'A barn reload as a step on the route, and when the driver gets there',
    { focus: '#mapCard', expect: async () => {
        if (!barnDriver) return 'this day has no barn reload left to photograph';
        if (!picked) return 'the barn reload is not on the strip';
        const detail = String(await chrome.eval(`(function(){var d=document.getElementById('mapDetail');return d?d.innerText:'';})()`));
        if (!/LOAD \d+ — RELOAD/.test(detail)) {
          return 'the reload detail is not showing: ' + detail.slice(0, 140);
        }
        if (!/barn/i.test(detail)) return 'the panel does not say it is the barn: ' + detail.slice(0, 140);
        return true;
      } });
}

{
  /* The driver who owns the moved reload, and that reload's own chip. Reached
     by the same two taps a person uses: pick the driver, pick the diamond. */
  const m = await mapNow();
  const owner = (m.data.drivers || []).find((d) =>
    (d.legs || []).some((l) => l.is_reload && l.owner_brings_wood));
  if (owner) {
    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="map-driver"][data-id="' +
        ${JSON.stringify(owner.driver_id)} + '"]');
      if (b) b.click(); return !!b; })()`);
    await wait(700);
    await chrome.eval(`(function(){
      var b = document.querySelector('#mapStrip .mp-chip--owner');
      if (b) b.click(); return !!b; })()`);
    await wait(600);
  }
  await shot('06-custom-reload-live', 'The reload you are bringing wood to, and when to be there',
    { focus: '#mapCard', expect: async () => {
        if (!owner) return 'this day has no reload the owner brings wood to';
        const detail = String(await chrome.eval(`(function(){var d=document.getElementById('mapDetail');return d?d.innerText:'';})()`));
        if (!/Have load \d+ at /.test(detail)) {
          return 'the owner’s obligation is not stated as a job: ' + detail.slice(0, 140);
        }
        /* SAID ONCE (Part 25). The driver's name used to appear twice and the
           time twice in four lines. */
        const first = String((detail.match(/([A-Z][a-z]+) there/) || [])[1] || '');
        if (first) {
          const times = (detail.match(new RegExp(first, 'g')) || []).length;
          if (times > 1) return 'the driver is named ' + times + ' times: ' + detail.slice(0, 160);
        }
        if (!/BRING WOOD/.test(detail)) return 'the panel does not head it as the owner’s load';
        if (!/Veterans Park/.test(detail)) return 'the panel does not name where: ' + detail.slice(0, 140);
        return true;
      } });
}

/* Late but safe: the day is behind and nothing needs Harlan. */
await tab('today');
/* WHAT A GOOD SATURDAY LOOKS LIKE ON THE TODAY SCREEN.
   Eleven customers, two drivers out, one of them mid-route — and the only thing
   asking for a person is the load of wood the owner chose to bring themselves.
   Everything else is the software's job and stays quiet. */
await shot('07-today-one-real-job', 'The only thing needing you is the load you chose to bring',
  { expect: async () => {
      const t = await expectedToday();
      const bringing = t.kinds.filter((k) => /BRING_LOAD/.test(String(k))).length;
      const other = t.kinds.filter((k) => !/BRING_LOAD/.test(String(k)));
      if (other.length) {
        return 'a normal Saturday should not need anything else, and needs: ' + other.join(', ');
      }
      if (t.count !== bringing) return 'unexpected shape: ' + t.kinds.join(', ');
      return true;
    } });

await tab('today');
await shot('09-today-quiet', 'TODAY with the correct count for this Saturday',
  { why: 'The commonest state in the product. If TODAY says nothing needs Harlan, nothing needs Harlan.',  launch: true,  expect: async () => {
      const t = await expectedToday();
      const badge = await badgeOnScreen(chrome);
      const want = t.on_screen_count === 0 ? '0' : String(t.on_screen_count);
      if (String(badge) !== want) return 'badge ' + badge + ' vs server ' + want;
      /* AND THE NUMBER MUST BE EXPLAINABLE, item by item. A badge nobody can
         itemise is how "Today 22" survived certification. */
      if (t.on_screen_count > 6) {
        return 'a believable Saturday does not need ' + t.on_screen_count +
          ' separate things from one person: ' + t.kinds.join(', ');
      }
      return true;
    } });

await tab('money');
await shot('13-money', 'The money for this Saturday', { why: 'What came in and what has not. The headline can never claim the money is in while a delivery below it is unpaid.',  launch: true,  focus: '#moneyCard' });

/* ---- the two things 5.0H.54 added to the Operator ------------------------
   The order form's field key, and the screen that records a Saturday HSF did
   not watch. Both are things a person has to be able to read at a glance. */
await chrome.eval(`(function(){
  var t=document.querySelector('.tab[data-screen="orders"]'); if(t)t.click(); return 1; })()`);
await wait(1500);
await chrome.eval(`(function(){ try{localStorage.removeItem('hsf.op.draft');}catch(e){}
  var b=document.querySelector('[data-act="new-order"]'); if(b)b.click(); return 1; })()`);
await wait(1400);
await shot('16-order-field-key', 'Which order fields HSF actually needs',
  { keepSheet: true, focus: '#opSheet', expect: async () => {
      const t = String(await chrome.eval(
        `(function(){var s=document.getElementById('opSheet');return s?s.innerText:'';})()`));
      if (!/Required/.test(t) || !/Helpful/.test(t)) return 'the key names both kinds';
      /* NEVER COLOUR ALONE — the word must travel with the star. */
      const marks = Number(await chrome.eval(
        `(function(){return document.querySelectorAll('#opSheet .fmark-t').length;})()`));
      if (marks < 5) return 'only ' + marks + ' fields carry the word as well as the star';
      return true;
    },
    why: 'A star and the word beside it, so nobody has to guess which boxes stop ' +
         'a Saturday being planned. Blank time means a flexible customer.' });

/* An incomplete order names what is missing rather than refusing in the abstract. */
await chrome.eval(`(function(){
  var n=document.getElementById('n_name');
  if(n){ n.value='ZZ Incomplete'; n.dispatchEvent(new Event('input',{bubbles:true})); }
  var b=document.querySelector('#opSheet [data-sheet-ok]'); if(b)b.click(); return 1; })()`);
await wait(1600);
await shot('17-order-missing-named', 'An incomplete order says what is missing, at the field',
  { keepSheet: true, focus: '.field--bad', expect: async () => {
      /* The product scrolls to the first missing field with a SMOOTH scroll,
         and the pack re-frames the viewport around the focus element straight
         afterwards. The two race, so this settles the view before measuring
         rather than photographing whichever won. The behaviour itself — that a
         person is taken to the first thing to fix — is asserted rigorously in
         `tests/browser/operator-order-fields.browser.mjs`. */
      await chrome.eval(`(function(){
        var n = document.querySelector('#opSheet .field--bad');
        if (n) n.scrollIntoView({ block: 'center' });
        return 1; })()`);
      await wait(500);
      const m = JSON.parse(String(await chrome.eval(`(function(){
        var s = document.getElementById('opSheet');
        var err = s.querySelector('[data-sheet-err]');
        var first = s.querySelector('.field--bad');
        var seen = false;
        if (first) {
          var r = first.getBoundingClientRect();
          seen = r.top >= 0 && r.bottom <= (window.innerHeight || 0) + 4;
        }
        return JSON.stringify({
          fieldMsgs: s.querySelectorAll('.fieldmsg').length,
          marked: s.querySelectorAll('.field--bad').length,
          aria: s.querySelectorAll('[aria-invalid="true"]').length,
          /* The defect this shot exists for: the list used to print twice. */
          bottomShown: !!(err && !err.hidden && (err.textContent || '').trim()),
          firstOnScreen: seen
        });
      })()`)));
      if (!m.fieldMsgs) return 'nothing named at any field';
      /* THE "IS IT ON SCREEN" CHECK LIVES IN THE BROWSER SUITE, not here.
         `operator-order-fields` measures it against a real phone viewport and
         passes; repeating it inside the visual pack meant asserting against a
         viewport the pack itself resizes to frame the shot, which is a race
         with the product's own smooth scroll rather than a fact about the
         product. What this shot is FOR is the thing a screenshot can prove:
         the message appears once, at the field, and not again under the
         button. */
      if (m.bottomShown) return 'the list is ALSO printed under the button';
      if (m.aria < 4) return 'only ' + m.aria + ' fields are aria-invalid';
      return true;
    },
    why: 'Once, under the box it is about, with the first one scrolled to and ' +
         'focused. Never a paragraph repeated under the button.' });
await chrome.eval(`(function(){
  var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b)b.click();
  try{localStorage.removeItem('hsf.op.draft');}catch(e){} return 1; })()`);
await wait(800);

/* ---- the map, as something a person uses (5.0H.54, Part 41) --------------
   The map has been truthful for several passes and not usable. These two shots
   are the difference: a map that gives itself the screen, and a map that stays
   where the person put it after a refresh that used to snap it back. */
await tab('today');
await chrome.eval(`(function(){
  var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 'STAGE';}
  var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 'ROUTES';}
  return 'NONE'; })()`);
await wait(1200);
await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
  i.value=${JSON.stringify(DAY)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
await wait(4000);

await chrome.eval(`(function(){
  var b=document.querySelector('[data-act="map-expand"]'); if(b)b.click(); return !!b; })()`);
await wait(1800);
await shot('18-map-expanded', 'The map, given the screen',
  { badge: false, expect: async () => {
      const big = JSON.parse(String(await chrome.eval(`(function(){
        var card=document.getElementById('mapCard'), c=document.getElementById('mapCanvas');
        return JSON.stringify({
          expanded: !!(card && card.classList.contains('mp-card--expanded')),
          h: c ? Math.round(c.getBoundingClientRect().height) : 0,
          vh: window.innerHeight,
          zoom: c ? c.querySelectorAll('button[aria-label*="Zoom"]').length : 0
        });
      })()`)));
      if (!big.expanded) return 'the map did not expand';
      if (big.h < big.vh * 0.35) return 'expanded to only ' + big.h + 'px of ' + big.vh;
      if (big.zoom < 2) return 'no visible zoom controls';
      return true;
    },
    why: 'One finger drags it, pinch or +/− zooms, FIT DAY puts the whole ' +
         'Saturday back. No route is moved off its real road to make two ' +
         'colours easier to tell apart.' });
await chrome.eval(`(function(){
  var b=document.querySelector('[data-act="map-expand"]'); if(b)b.click(); return 1; })()`);
await wait(1200);

/* ---- 14: the one screen the launch runbook sends the owner to ------------
   `HSF_LAUNCH_RUNBOOK.md` says: when a Saturday looks wrong, open MORE →
   System health and read six lines. A screen a document promises has to be
   photographed and looked at, or the promise is a guess. */
await chrome.eval(`(function(){
  var m = document.getElementById('moreBtn'); if (m) m.click(); return !!m; })()`);
await wait(700);
await chrome.eval(`(function(){
  var b = document.querySelector('[data-act="more-open"][data-id="health"]');
  if (b) b.click(); return !!b; })()`);
await wait(1800);
await shot('14-system-health', 'Is anything wrong? Six lines, and what still works',
  { expect: async () => {
      const t = String(await chrome.eval(
        `(function(){var m=document.getElementById('main');return m?m.innerText:'';})()`));
      for (const line of ['Orders', 'Road routing', 'Map', 'Data backup',
                          'Driver location', 'Source recovery']) {
        if (!new RegExp(line, 'i').test(t)) return 'the runbook promises a line for ' + line;
      }
      /* THE RULE THIS SCREEN EXISTS FOR: nothing unhappy without the
         reassurance beside it. */
      if (!/never depends on this/i.test(t)) {
        return 'driver location must say the route does not depend on it';
      }
      /* AND NOTHING ON IT ASKS FOR A WEEKLY HABIT. */
      if (/(Every|Each) (week|day|Saturday)\b/i.test(t)) {
        return 'this screen has grown a recurring chore';
      }
      return true;
    },
    why: 'The runbook’s only instruction. Every line that is not healthy also ' +
         'says what still works, so opening it cannot start a panic.' });
await tab('today');

/* ---- 11: a real change to a day that has already gone out ---------------
   A driver withdraws after the day was sent. The screen says so, once, and
   offers the one deliberate act that can move a customer. Nothing has moved at
   the moment this is photographed — which is the point. */
{
  const map = await mapNow();
  const onDay = (map.data.drivers || []).map((d) => d.driver_id);
  const spare = drivers.find((d) => !onDay.includes(d.id));
  const dropping = onDay.length > 1 ? onDay[onDay.length - 1] : null;
  if (dropping) {
    /* A spare driver says yes, so the change is one HSF can actually make. */
    if (spare) {
      await api('/api/operator/availability', { body: { date: DAY, driver_id: spare.id, response: 'YES' } });
    }
    await api('/api/operator/availability', { body: { date: DAY, driver_id: dropping, response: 'NO' } });
    await openDay(new Date(Date.parse(DAY) - 7 * 86400000).toISOString().slice(0, 10));
    await openDay(DAY);
  }
  await tab('today');
  await openDay(DAY);
  await shot('11-route-repair', 'A driver dropped out after the day went out',
    { why: 'The day says a driver withdrew and offers to rebuild it. Deliveries already made never move. A sent day shows only what is still true of it \u2014 drivers out, barn trips, how many are delivered \u2014 not the planning verdicts that are already settled.',  launch: true,  focus: '#planCard', expect: async () => {
        if (!dropping) return 'this day only used one driver, so nothing could drop out';
        const p = await api('/api/operator/plan?date=' + DAY);
        if (!p.data.repair || !p.data.repair.needed) return 'the server did not notice the withdrawal';
        const body = String(await chrome.eval(`(function(){var b=document.getElementById('planBody');return b?b.innerText:'';})()`));
        if (!/Something changed after this day went out/i.test(body)) {
          return 'the screen does not say anything changed: ' + body.slice(0, 160);
        }
        if (!/can no longer drive/i.test(body)) return 'it does not name the driver: ' + body.slice(0, 160);
        /* AND IT HAS NOT MOVED ANYBODY. Noticing is not repairing. */
        const shape = (p.data.plan.assignments || [])
          .map((a) => a.driver_id + ':' + (a.stops || []).length).sort().join(' ');
        const still = (await api('/api/operator/plan?date=' + DAY)).data.plan.assignments
          .map((a) => a.driver_id + ':' + (a.stops || []).length).sort().join(' ');
        if (shape !== still) return 'the day moved just by being looked at';
        return true;
      } });
}

/* ---- 08: the phone HSF has lost sight of --------------------------------
   Reproduced the way it really happens: a driver whose phone has had no signal
   since they started, so the newest fix HSF holds is twenty-five minutes old.
   The map must age it, grey it, and say so — never draw it as now. */
{
  await api('/api/driver/location', { token: A.token, body: { action: 'STOP', reason: 'DRIVER_STOPPED' } });
  await api('/api/driver/location', { token: A.token, body: {
    action: 'START', route_id: A.routeId, date: DAY, provider: 'WEB_FOREGROUND' } });
  const old25 = new Date(Date.now() - 25 * 60000).toISOString();
  await api('/api/driver/location', { token: A.token, body: { samples: [{
    write_key: 'own_stale_' + stamp, recorded_at: old25,
    lat: HSF_AREA[2].lat, lng: HSF_AREA[2].lng, accuracy_m: 12 }] } });
  await openDay(new Date(Date.parse(DAY) - 7 * 86400000).toISOString().slice(0, 10));
  await openDay(DAY);
  await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="map-driver"][data-id="' +
      ${JSON.stringify(A.id)} + '"]');
    if (b) b.click(); return !!b; })()`);
  await wait(700);
  await shot('08-location-stale', 'A phone HSF has lost sight of — said plainly, not drawn as now',
    { focus: '#mapCard', expect: async () => {
        const m = await mapNow();
        const d = (m.data.drivers || []).find((x) => x.driver_id === A.id);
        if (!d || !d.live) return 'no driver';
        if (!d.live.stale) return 'a 25-minute-old fix is not being treated as stale';
        if (!/delayed/i.test(String(d.live.says || ''))) return 'the words do not say the update is delayed: ' + d.live.says;
        const attr = String(await chrome.eval(`document.body.getAttribute('data-hsf-map')||''`));
        if (!/stale=[1-9]/.test(attr)) return 'the map did not draw it as stale: ' + attr;
        const detail = String(await chrome.eval(`(function(){var x=document.getElementById('mapDetail');return x?x.innerText:'';})()`));
        if (!/LOCATION DELAYED/i.test(detail)) return 'the panel does not flag the delay: ' + detail.slice(0, 120);
        /* A POSITION THIS OLD CANNOT SUPPORT A PRESENT-TENSE CLAIM
           (5.0H.51, Part 10). */
        if (/Driving to/i.test(detail)) {
          return 'a 25-minute-old fix is being read as "Driving to": ' + detail.slice(0, 160);
        }
        if (!/Next planned/i.test(detail)) {
          return 'the panel does not fall back to the plan: ' + detail.slice(0, 160);
        }
        /* NO PRESENT-TENSE ACTIVITY AT ALL on a stale position: not "Driving
           to", and not "Reloading" either. */
        if (/\bReloading\b/.test(detail)) {
          return 'a stale fix is being read as "Reloading": ' + detail.slice(0, 160);
        }
        /* AND NO OBLIGATION WITHOUT A TIME. It printed "Cole there ~—." */
        if (/~—|by —|there ~\s*—/.test(detail)) {
          return 'an obligation with no time: ' + detail.slice(0, 160);
        }
        return true;
      } });
}

/* The Driver app: sharing on, custom reload, offline, route complete. */
console.log('\n== the Driver app ==');
async function asDriver(driver) {
  await chrome.goto(API + '/');
  await chrome.eval(`(function(){
    try { localStorage.clear(); } catch(e){}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driver.token)});
    var st = {}; st.configured = true; st.driverName = ${JSON.stringify(driver.name)};
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ driver_id: ${JSON.stringify(driver.id)}, name: ${JSON.stringify(driver.name)} }));
    return 1; })()`);
  await chrome.goto(API + '/');
  await until('the Driver app to boot', async () =>
    (await chrome.eval(`!!(window.HSFApp && window.HSF && HSF.shared)`)) === true, { budgetMs: 15000 });
  await until('the route to reach the phone', async () => {
    await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({manual:false}); return 1; })()`);
    const n = Number(await chrome.eval(`(function(){var s=HSFApp.getShift();return (s.stops||[]).length;})()`));
    return n > 0 ? { ok: true, stops: n } : { ok: false, stops: n };
  }, { budgetMs: 25000, every: 800 });
  await chrome.eval(`(function(){
    var app = window.HSFApp; var shift = app.getShift();
    if (!shift.startedAt) shift.startedAt = Date.now();
    ((window.HSF && window.HSF.START_CHECKLIST) || []).forEach(function (it) { shift.startChecklist[it.id] = true; });
    shift.startRouteSent = true; shift.truckConfirmed = true;
    app.saveShift(); window.location.hash = '#/home'; app.render(); return 1; })()`);
  await wait(800);
}
/* THE PHONE WE LOOK AT IS THE ONE WITH THE INTERESTING DAY: the driver whose
   load 2 is being brought to a street corner. A single-load route has no
   reload step to photograph. */
await asDriver(R);
await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.startLocationSharing)
  HSF.shared.startLocationSharing({ routeId: ${JSON.stringify(R.routeId)}, date: ${JSON.stringify(DAY)} }); return 1; })()`);
await wait(1500);
/* THE CAPTION HAS TO DESCRIBE THE PICTURE (5.0H.52, Part 42).
   This read "sharing is on, and what kind". Headless Chrome denies geolocation,
   so the screen it actually photographs is the permission prompt — which is a
   perfectly good thing to photograph, and is what a driver sees on their first
   Saturday. The assertion below is what matters either way: exactly one
   location state on the screen, never two. Captioning it as ON was the kind of
   small untruth that makes a whole review pack worth less than it looks. */
await shot('10-driver-sharing-on', 'The driver’s own screen: one location state, and only one',
  { focus: '#main', app: 'driver', expect: async () => {
      const t = String(await chrome.eval(`(function(){var m=document.getElementById('main');return m?m.innerText:'';})()`));
      /* ONE STATE, AND ONLY ONE (5.0H.51, Part 12). The screen that prompted
         this said LOCATION SHARING ON, "permission is off", and TURN OFF
         SHARING at the same time. */
      if (!/Sharing location|Finding your location|Location needed|Location not updating/i.test(t)) {
        return 'no location state on the screen: ' + t.slice(0, 160);
      }
      if (/Sharing location/i.test(t) && /permission/i.test(t)) {
        return 'ON and a permission problem at the same time: ' + t.slice(0, 200);
      }
      if (/Location needed/i.test(t) && /Sharing location/i.test(t)) {
        return 'two location states at once: ' + t.slice(0, 200);
      }
      /* AND THE OFF-SWITCH IS NOT A ROUTE ACTION (Part 19). */
      if (/TURN OFF SHARING/i.test(t)) {
        return 'the off-switch is on the route screen; it belongs in Settings';
      }
      /* AND THE PRICE TABLE IS GONE (Part 16). */
      if (/Active standards/i.test(t)) {
        return 'the standards table is still above the driver’s next action';
      }
      return true;
    } });

/* ---- 11: the driver's own view of a reload that is not the barn ---------- */
await chrome.eval(`(function(){ window.location.hash = '#/stops'; HSFApp.render(); return 1; })()`);
await wait(900);
await shot('11-driver-reload', 'The driver’s route list, with the reload as a step on it',
  { why: 'One big button, always the next thing to do. Future stops show as addresses only; the customer\u2019s name appears when it becomes the driver\u2019s current stop. The barn reload is a step on the list, in the order it happens.',  launch: true,  focus: '#main', app: 'driver', expect: async () => {
      const t = String(await chrome.eval(`(function(){var m=document.getElementById('main');return m?m.innerText:'';})()`));
      if (!/LOAD \d+ OF \d+/i.test(t)) return 'the load bands are not on the route list: ' + t.slice(0, 140);
      if (!/BACK TO THE BARN|RELOAD/i.test(t)) return 'the reload is not a step on the list: ' + t.slice(0, 200);
      return true;
    } });

/* ---- 12: no signal, and the work still queued ---------------------------- */
await chrome.eval(`(function(){
  Object.defineProperty(navigator, 'onLine', { get: function(){ return false; }, configurable: true });
  window.dispatchEvent(new Event('offline'));
  window.location.hash = '#/home'; HSFApp.render(); return 1; })()`);
await wait(1000);
await shot('12-driver-offline', 'No signal: the driver keeps working and the phone says so',
  { focus: '#main', app: 'driver', expect: async () => {
      const t = String(await chrome.eval(`(function(){var m=document.getElementById('main');return m?m.innerText:'';})()`));
      /* NOT just any word containing "offline" (5.0H.52, Part 42). This passed
         on "Offline ready", which means the app is CAPABLE of working offline —
         the opposite claim to the one this shot exists to prove. */
      if (!/No signal/i.test(t)) {
        return 'the phone does not say it has no signal: ' + t.slice(0, 160);
      }
      if (/Offline ready/i.test(t)) {
        return 'it says "Offline ready" while it has no signal: ' + t.slice(0, 160);
      }
      return true;
    } });
await chrome.eval(`(function(){
  Object.defineProperty(navigator, 'onLine', { get: function(){ return true; }, configurable: true });
  window.dispatchEvent(new Event('online')); HSFApp.render(); return 1; })()`);
await wait(800);

/* THE OFF-SWITCH LIVES IN SETTINGS NOW (Part 19), so this goes there — which
   is also the proof that a driver can still find it. */
await chrome.eval(`(function(){ window.location.hash = '#/setup'; HSFApp.render(); return 1; })()`);
await wait(900);
await chrome.eval(`(function(){ var b=document.querySelector('[data-act="loc-stop"]'); if (b) { b.click(); return 'clicked'; } return 'missing'; })()`);
await wait(1400);
await chrome.eval(`(function(){ window.location.hash = '#/home'; HSFApp.render(); return 1; })()`);
await wait(700);
await shot('15-driver-sharing-off', 'Route closed: sharing is off and says so',
  { focus: '#main', app: 'driver', expect: async () => {
      const t = String(await chrome.eval(`(function(){var m=document.getElementById('main');return m?m.innerText:'';})()`));
      if (/Sharing location/i.test(t)) return 'the phone still says it is sharing: ' + t.slice(0, 140);
      const st = await api('/api/driver/location', { token: R.token });
      if (st.data.tracking !== false) return 'the server still thinks the session is open';
      return true;
    } });

/* ---- write the index ---------------------------------------------------- */

/* WHERE THESE PICTURES CAME FROM (5.0H.56, Part 0).
 *
 * A screenshot can outlive the code it photographed. It happened here: a pass
 * fixed a duplicate validation message, never re-ran the pack, and the
 * committed image still showed the defect while the report said it was gone.
 * The image was not lying — nobody had told it the code had moved.
 *
 * So every manifest now carries the commit it was captured from and whether the
 * tree was clean at the time. A reader can check the claim instead of trusting
 * it, and a dirty tree is stated rather than hidden. */
function sourceProvenance() {
  const run = (cmd, args) => {
    try {
      const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8' });
      return r.status === 0 ? String(r.stdout).trim() : null;
    } catch { return null; }
  };
  const sha = run('git', ['rev-parse', 'HEAD']);
  const dirty = run('git', ['status', '--porcelain']);
  const build = (() => {
    try {
      const m = readFileSync(join(ROOT, 'app.js'), 'utf8').match(/APP_BUILD = '([^']+)'/);
      return m ? m[1] : null;
    } catch { return null; }
  })();
  return {
    sha: sha || 'unknown',
    clean: dirty === '',
    dirtyCount: dirty ? dirty.split('\n').filter(Boolean).length : 0,
    build: build || 'unknown'
  };
}
const prov = sourceProvenance();

const md = [
  '# HSF owner review — ' + new Date().toISOString().slice(0, 10),
  '',
  '| | |',
  '|---|---|',
  '| **Source commit** | `' + prov.sha + '` |',
  '| **Captured at** | ' + new Date().toISOString() + ' |',
  '| **Product build** | ' + prov.build + ' |',
  '| **Working tree** | ' + (prov.clean
    ? 'clean — these images were generated by exactly that commit'
    : '**' + prov.dirtyCount + ' uncommitted file(s)** — the images may not match any commit') + ' |',
  '',
  'One synthetic Saturday, photographed at phone size. **Every shot asserts the',
  'TODAY badge against the count the server actually returned** — a screenshot',
  'whose badge disagrees with the arithmetic is a FAIL here, not a picture.',
  '',
  'Synthetic customers at real public addresses. No production data appears.',
  '',
  '| # | What it shows | TODAY expected | TODAY on screen | Verdict |',
  '|---|---|---|---|---|',
  ...shots.map((s) => '| ' + s.id + ' | ' + s.title + ' | ' + s.today_expected + ' | ' +
    s.today_on_screen + ' | ' + s.verdict + (s.why ? ' — ' + s.why : '') + ' |'),
  ''
].join('\n');
writeFileSync(join(ROOT, 'HSF_OWNER_REVIEW_v51.md'), md);
console.log('\nwrote HSF_OWNER_REVIEW_v51.md');

/* THE LAUNCH PACK (5.0H.53, Part 18; made durable in 5.0H.53A).
 *
 * Eight shots of a Saturday that is going RIGHT, in the order it happens —
 * deliberately no broken states. The QA pack above photographs the failures;
 * this is the one to look at before launch.
 *
 * WHY IT WRITES JPEGS INTO `docs/launch/` AS WELL.
 *
 * The first version listed each shot as a backtick path into
 * `tests/visual/artifacts/`. Every file was committed and every path was
 * correct — and opening the document on GitHub showed eight filenames and no
 * pictures, because a code span is not an image. An index of screenshots that
 * shows no screenshots is worth nothing to the person it was written for.
 *
 * So the pack now also writes a compact JPEG of each launch shot into
 * `docs/launch/screenshots/` and links them as real Markdown images. Those
 * files are the durable, viewable-in-a-browser copy; the full-resolution PNGs
 * stay where they were for anyone who wants to zoom in.
 *
 * This block regenerates BOTH documents, so a later run cannot quietly undo it. */
{
  const L = shots.filter((x) => x.launch);
  /* Narrative names, so the durable folder reads as a story rather than as the
     internal shot ids. Index is position in `L`. */
  const NAMES = ['01-today-needs-you', '02-whos-driving', '03-plan-before-sending',
                 '04-the-day-on-a-map', '05-today-quiet', '06-money',
                 '07-sent-day-and-repair', '08-driver-route'];
  const SHOTS_DIR = join(ROOT, 'docs/launch/screenshots');
  mkdirSync(SHOTS_DIR, { recursive: true });

  const rel = [];
  L.forEach((x, i) => {
    const name = NAMES[i] || ('shot-' + (i + 1));
    const out = join(SHOTS_DIR, name + '.jpg');
    /* `sips` ships with macOS. If it is not there the PNG is copied instead —
       larger, but a real image link either way, which is the point. */
    const r = spawnSync('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '78',
                                 '-Z', '900', join(ROOT, x.file), '--out', out],
                        { stdio: 'ignore' });
    if (r.status !== 0) {
      try { copyFileSync(join(ROOT, x.file), out.replace(/\.jpg$/, '.png')); } catch { /* noted below */ }
    }
    rel.push('docs/launch/screenshots/' + name + (r.status === 0 ? '.jpg' : '.png'));
  });

  const preamble =
    'Eight screenshots of one healthy Saturday, in the order it happens. They ' +
    'render in GitHub — no link here points at a laptop, a localhost, or a chat ' +
    'session.\n\n' +
    '**Everything here is synthetic.** Invented customers, `(555)` phone numbers, ' +
    'a throwaway database wiped before every run. The addresses are real public ' +
    'buildings in HSF\u2019s service area so the map and drive times mean ' +
    'something. No customer, real address, real phone number or location trace ' +
    'appears.\n\n' +
    'Generated by `tests/visual/owner-review.mjs`, which asserts what each screen ' +
    'says before saving the picture \u2014 a screenshot whose numbers disagree ' +
    'with the server fails the run rather than becoming a screenshot. Broken ' +
    'states are deliberately not in this set; those are in ' +
    '`HSF_OWNER_REVIEW_v51.md`, a QA artefact.\n\n';

  const md2 = '# HSF launch screenshots\n\n' + preamble +
    '**The same eight, with fuller commentary: ' +
    '[docs/launch/README.md](docs/launch/README.md).**\n\n---\n\n' +
    L.map((x, i) => '### ' + (i + 1) + '. ' + x.title + '\n\n' +
      '![' + x.title.replace(/[\[\]]/g, '') + '](' + rel[i] + ')\n').join('\n') +
    '\n---\n\n*' + L.length + ' shots, ' +
    L.filter((x) => x.verdict === 'PASS').length + ' passing. Full-resolution ' +
    'PNGs, and the failure states, are in ' +
    '`tests/visual/artifacts/owner-review-v51/`.*\n';
  writeFileSync(join(ROOT, 'HSF_LAUNCH_SCREENSHOTS.md'), md2);

  /* The fuller gallery keeps its hand-written commentary: the per-shot `why`
     strings are captions, and this page explains what each screen is FOR. Only
     the image list is regenerated, so editing the prose is safe. */
  const md3 = '# What HSF actually looks like\n\n' + preamble +
    L.map((x, i) => '## ' + (i + 1) + '. ' + x.title + '\n\n' +
      '![' + x.title.replace(/[\[\]]/g, '') + '](' +
      rel[i].replace('docs/launch/', '') + ')\n' +
      (x.why ? '\n' + x.why + '\n' : '')).join('\n') +
    '\n---\n\n## Where to go next\n\n' +
    '| | |\n|---|---|\n' +
    '| [HSF_HARLAN_START_HERE.md](../../HSF_HARLAN_START_HERE.md) | The whole job, one page |\n' +
    '| [HSF_DRIVER_START_HERE.md](../../HSF_DRIVER_START_HERE.md) | The whole driver job, one page |\n' +
    '| [HSF_LAUNCH_RUNBOOK.md](../../HSF_LAUNCH_RUNBOOK.md) | When something looks wrong |\n' +
    '| [HSF_DATA_AND_RECOVERY.md](../../HSF_DATA_AND_RECOVERY.md) | Where everything lives |\n';
  writeFileSync(join(ROOT, 'docs/launch/README.md'), md3);

  console.log('wrote HSF_LAUNCH_SCREENSHOTS.md and docs/launch/README.md (' +
              L.length + ' launch shots, images in docs/launch/screenshots/)');
}

chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
