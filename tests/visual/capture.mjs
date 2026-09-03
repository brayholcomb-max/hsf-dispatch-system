/* THE VISUAL STATE MATRIX (5.0H.48B, Parts 6-10).
 *
 * Opens the real Operator and Driver apps in a real browser, walks them into
 * each state a person actually meets, and records FOUR things for every one:
 *
 *     the fixture truth   — what was put in the database
 *     the API response    — what the server said about it
 *     key DOM values      — what the page actually contains
 *     the screenshot      — what a person sees
 *
 * A screenshot alone can mislead. An API test alone can mislead. The two side
 * by side, disagreeing, cannot — which is the whole reason this exists: every
 * defect 5.0H.48 fixed was invisible to five thousand assertions and obvious in
 * one photograph.
 *
 * ISOLATION. Each scenario owns a delivery date and a set of stamped entities
 * no other scenario can reach, using the repository's mixed-block date scheme.
 * That is day isolation, not a fresh database, and this file says so rather
 * than claiming more than it does — a shared local database is what the other
 * ninety-five suites run against too.
 *
 * EVERY ARTEFACT IS LABELLED SYNTHETIC. A local database has never been polled
 * by the Apps Script bridge and a laptop has no Maps secret, so degraded states
 * appear here that are perfectly healthy in production. Each caption names the
 * fixture that caused it.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/visual/capture.mjs
 */

import { Chrome } from '../browser/_chrome.mjs';
import { OPERATOR_STATES, DRIVER_STATES } from './_scenarios.mjs';
import { writeFileSync, mkdirSync, statSync, rmSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
const ROOT = join(HERE, '..', '..');
mkdirSync(ART, { recursive: true });
let visualServer = null;
/* What to do with the BROWSER after the server comes back. The API retry is
   not enough for the Operator app: the page died with the server. */
let afterRevive = async () => {};
let ensureServer, isUp, freePort;
let startVisualServer = async () => false;
let ROAD_DATA_AVAILABLE = false;

/* A DATABASE OF ITS OWN (5.0H.49B, Part 2).
 *
 * Every scenario here asserts what the screen should say, and several of those
 * assertions are COUNTS — how many decisions TODAY has, how many orders are on
 * the day. On the shared local database those counts are whatever ninety-eight
 * suites have left behind, which is how a QA screenshot was certified with a
 * TODAY badge reading 325: a number correct about the database and meaningless
 * about the state being photographed.
 *
 * So this run gets its own port, its own persisted state, and a database that
 * starts empty and is thrown away afterwards. Isolation is structural now
 * rather than a naming convention. */
const OWN_PORT = Number(process.env.HSF_VISUAL_PORT || 8799);
/* `--only map` (or any substring) runs just the scenario blocks whose tag
   matches, for iterating on one state without photographing all of them. */
const ONLY = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7) || null;
const wants = (tag) => !ONLY || tag.includes(ONLY);
const API = (process.env.API || 'http://127.0.0.1:' + OWN_PORT).replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const api = async (path, opts = {}, attempt = 0) => {
  let res;
  try {
    res = await fetch(API + path, {
      method: opts.method || (opts.body ? 'POST' : 'GET'),
      headers: {
        Authorization: 'Bearer ' + (opts.token || ADMIN),
        'Content-Type': 'application/json',
        ...(opts.headers || {})
      },
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
  } catch (e) {
    /* A dead socket is the server, not the app. Bring it back once and retry;
       a second death in a row is reported as the failure it is. */
    if (attempt === 0 && visualServer && !(await isUp(OWN_PORT))) {
      const why = 'the visual server died before ' + path;
      visualServer.restarts.push({ at: new Date().toISOString(), why });
      console.log('SERVER RESTART — ' + why);
      if (await startVisualServer(why)) {
        try { await afterRevive(); } catch (e) { console.log('after the restart: ' + String(e && e.message || e).slice(0, 120)); }
        return api(path, opts, 1);
      }
    }
    throw e;
  }
  /* A FRESHLY RESTARTED SERVER ANSWERS BEFORE IT IS READY. wrangler's proxy
     accepts connections and returns a bare 503 for a moment after "Ready on",
     and it does not log those, so a fixture's first POST after a revival
     vanished: no driver, no error, and a sixty-second wait for a plan that
     could never be drafted. Anything that is not the worker answering is
     retried a few times; the app's own 5xx would come back as JSON. */
  if (res.status >= 500 && attempt < 4) {
    const text = await res.text().catch(() => '');
    let json = null; try { json = JSON.parse(text); } catch { json = null; }
    if (json === null) { await new Promise((r) => setTimeout(r, 700)); return api(path, opts, attempt + 1); }
    return { status: res.status, data: json };
  }
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* ONE CAPTURE AT A TIME.
 *
 * Two of these running together share a database and a set of artefact
 * filenames, so they overwrite each other's screenshots and interleave their
 * output into one log — which reads as the app disagreeing with itself when it
 * is only two runs disagreeing about whose fixtures are on screen. That cost
 * real time to diagnose, twice. */
{
  const lock = join(ART, '.capture.lock');
  try {
    const age = Date.now() - statSync(lock).mtimeMs;
    if (age < 30 * 60 * 1000) {
      console.log('\nNOT RUN — another capture is running (lock ' + Math.round(age / 1000) +
        's old). Remove ' + lock + ' if that is stale.');
      console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
      process.exit(0);
    }
  } catch { /* no lock: ours */ }
  writeFileSync(lock, String(process.pid));
  const release = () => { try { rmSync(lock, { force: true }); } catch { /* gone */ } };
  process.on('exit', release);
  process.on('SIGINT', () => { release(); process.exit(1); });
  process.on('SIGTERM', () => { release(); process.exit(1); });
}

/* Bring up the isolated server on a wiped database, then migrate it. */
const PERSIST = join(HERE, '.visual-state');
if (!process.env.API) {
  ({ ensureServer, isUp, freePort } = await import('../../scripts/test-server.mjs'));
  const { rmSync: rmDir } = await import('node:fs');
  const { spawnSync } = await import('node:child_process');
  /* OWN THE PORT. ensureServer adopts a server that is already answering, and
     a benchmark once left one behind on this port — every capture after it
     adopted that server and then wiped the database out from under it, which
     surfaced as order-creation 500s and a day screen that never appeared. A
     disposable database needs a disposable server. */
  console.log('startup: freeing port ' + OWN_PORT);
  await freePort(OWN_PORT);
  try { rmDir(PERSIST, { recursive: true, force: true }); } catch { /* first run */ }
  console.log('startup: fresh database');
  spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'migrations', 'apply',
                    'hsf-shared-data', '--local', '--persist-to', PERSIST],
            { cwd: ROOT, stdio: 'ignore' });
  /* THE ROAD-DATA KEY, FOR THIS SERVER ONLY (5.0H.49C).

     Photographing a real road route means asking Google for one. The key lives
     at ~/.hsf/routes-key on this laptop (0600), is read here, handed to the
     isolated server as a process binding, and never written to .dev.vars or to
     any log. Without the file the matrix still runs; the map scenarios then
     photograph the honest no-road-data state instead of a route. */
  const readRoadKey = async () => {
    try {
      const { readFileSync: rf } = await import('node:fs');
      const { homedir } = await import('node:os');
      return rf(join(homedir(), '.hsf', 'routes-key'), 'utf8').trim();
    } catch { return ''; }
  };
  ROAD_DATA_AVAILABLE = !!(await readRoadKey());
  console.log('startup: isolated server' + (ROAD_DATA_AVAILABLE ? ' with road data' : ''));
  visualServer = { child: null, adopted: false, restarts: [], starts: 0 };
  /* THE SERVER CAN DIE MID-RUN AND THE RUN MUST NOT.

     wrangler's dev proxy has a known way of exiting with an empty ERROR line
     partway through a long run. One such exit turned every remaining state
     into "fetch failed" — sixty photographs lost to a tooling crash that says
     nothing about the app. The release gate already restarts its server and
     re-runs; the capture does the same. The database is on disk, so the
     scenario's fixtures survive the restart; the key is re-read from the file
     each time and never kept in a variable longer than the spawn. */
  startVisualServer = async (reason) => {
    const key = await readRoadKey();
    await ensureServer(visualServer, OWN_PORT, reason,
                       { persistTo: PERSIST, logName: 'visual-server.log',
                         bindings: key ? { HSF_MAPS_API_KEY: key, HSF_MAPS_ENABLED: 'true' } : {} });
    return isUp(OWN_PORT);
  };
  await startVisualServer('visual matrix');
  if (!(await isUp(OWN_PORT))) {
    console.log('\nNOT RUN — the isolated visual server would not start');
    console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
    process.exit(0);
  }
}

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* ---- days and names this run owns ---------------------------------------- */
const stamp = Date.now();
const tag = String(stamp).slice(-5);
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
let dayN = 0;
/* A WEEK PER SCENARIO, NOT A DAY.
 *
 * This stepped one day at a time and then snapped forward to the next Saturday
 * — so seven consecutive scenarios landed on the SAME Saturday and poured their
 * fixtures into one pile. The manifest then said "6 orders, 2 drivers" beside a
 * screen showing ten customers, and the cross-checks failed on a disagreement
 * this file had manufactured itself.
 *
 * Which is the failure mode the whole matrix exists to catch, found in the
 * matrix. Day isolation is the claim this harness makes; a week apart is what
 * actually keeps it. */
function nextSaturday() {
  const rough = new Date(stamp + 86400000 * (1200 + 7 * (dayN++) + 16 * RUN_BLOCK));
  return new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
    .toISOString().slice(0, 10);
}

let seq = 0;
const phone = () => '(555) 6' + String(100 + (++seq)).slice(-2) + '-' + tag;

async function makeDriver(name, { capacity, date, response = 'YES', training = 'READY',
                                  device = true } = {}) {
  const made = await api('/api/operator/drivers', { body: {
    /* NO FIXTURE SUFFIX ON A NAME A PERSON READS.
       Names were stamped because a shared database needed them unique across
       runs. This one is wiped before every run, so "Cole Ramsey 09517" was a
       suffix protecting against a collision that can no longer happen — and it
       went straight into the review pack, where it reads as a defect. */
    display_name: name, phone: phone(),
    training_status: training, driver_tier: 1, issue_device: device } });
  const id = made.data && made.data.driver_id;
  if (!id) throw new Error('the driver "' + name + '" was not created — HTTP ' + made.status +
                           ' ' + JSON.stringify(made.data).slice(0, 160));
  if (id && capacity !== null && capacity !== undefined) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: capacity,
      evidence_note: 'Visual matrix fixture. Not a real measurement.' } });
  }
  if (id && date) {
    await api('/api/operator/availability', { body: { date, driver_id: id, response } });
  }
  return { id, name: name + ' ' + tag, device_token: made.data && made.data.device_token };
}

async function makeOrder(date, name, items, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'vis-' + stamp + '-' + (seq++),
    customer_name: name, phone: phone(),
    /* A REAL, ROUTABLE PLACE IN THE SERVICE AREA. With the road key bound,
       "120 Maple Street, Canton" — no state — resolved to a Canton hours away,
       and the planner correctly concluded nobody fitted the day. Every
       synthetic order now lives at a public address HSF actually drives to. */
    address: HSF_AREA[seq % HSF_AREA.length],
    service: 'STACKED', requested_date: date,
    source_timestamp: new Date().toISOString(), items, ...extra } });
  return r.data && r.data.order_id;
}

/* REAL ROADS, NOBODY'S HOME (Part 33).
 *
 * Public buildings and parks across HSF's actual service area — Ball Ground,
 * Canton, Holly Springs, Woodstock — so the road shape on the map is genuine
 * and the geography means something, while no address belongs to a customer.
 * The names are invented; the places are city halls, libraries and parks. */
const HSF_AREA = [
  '215 Valley St, Ball Ground, GA 30107',              // Ball Ground City Hall
  '110 Academy St, Canton, GA 30114',                  // Canton City Hall
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115',  // Holly Springs City Hall
  '12453 Highway 92, Woodstock, GA 30188',             // Woodstock City Hall
  '116 Brown Industrial Pkwy, Canton, GA 30114',       // Sequoyah Regional Library
  '7735 Main St, Woodstock, GA 30188',                 // Woodstock Public Library
  '6688 Bells Ferry Rd, Woodstock, GA 30189',          // Hobgood Park
  '600 Brown Industrial Pkwy, Canton, GA 30114',       // Etowah River Park
  '7345 Cumming Hwy, Canton, GA 30115',                // Cherokee Veterans Park
  '90 North St, Canton, GA 30114'                      // Cherokee County Courthouse
];

/* Names that read like people and belong to nobody. */
const CUSTOMERS = ['Marla Whitfield', 'Peter Ellery', 'Sana Okafor', 'Tomas Reyn',
  'Iris Kolb', 'Hugh Vance', 'Nora Adeyemi', 'Ravi Sundaram', 'Elle Barros',
  'Gus Petrakis', 'Dorothy Lam', 'Aaron Steed'];
const DRIVERS = ['Cole Ramsey', 'Dana Whitlock', 'Miles Terrell', 'Jo Vance'];

/* COORDINATES FOR A SYNTHETIC DAY.
 *
 * A local database has never paid a geocoder, so fixture orders have no
 * position and the map correctly refuses to draw them. Production days DO have
 * coordinates, so a matrix that could only ever photograph the empty state
 * would be testing the wrong product.
 *
 * These are written straight into the same columns a real geocode fills, so the
 * map runs its ordinary path with no test header and no special case. They are
 * scattered around one small area: fabricated, deterministic, and never a claim
 * about where anything is.
 */
/* The intake heartbeat a real production system has and a laptop does not. */
async function seedIntake(state) {
  await api('/api/operator/test-geocode', { body: { intake: state } });
}

async function seedCoordinates(date) {
  const r = await api('/api/operator/assignment-board?date=' + date);
  const ids = ((r.data && r.data.orders) || []).map((o) => o.order_id);
  await api('/api/operator/test-geocode', { body: { date, order_ids: ids } });
}

/* ---- the browser --------------------------------------------------------- */
console.log('startup: browser');
const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const captured = [];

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
      document.getElementById('deviceLabel').value = 'Visual ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    return 'OPEN'; })()`);
  await wait(3200);
}

async function openDay(date) {
  await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]'); if (s) { s.click(); return 'OK'; }
    var h = document.querySelector('.tab[data-screen="today"]'); if (h) h.click(); return 'H'; })()`);
  await new Promise((r) => setTimeout(r, 900));
  await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]'); if (s) s.click(); })()`);
  await untilDateControl(date);
}

async function until(label, check, { budgetMs = 60000, every = 400 } = {}) {
  const deadline = Date.now() + budgetMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await check(); } catch (e) { last = String(e).slice(0, 120); }
    if (last && last.ok !== false && last !== 'false') return last;
    await new Promise((r) => setTimeout(r, every));
  }
  throw new Error('waited for ' + label + ' and it never happened. Last saw: ' +
    JSON.stringify(last).slice(0, 300));
}

/** Select the day, and do not return until the app is actually showing it. */
async function untilDateControl(date) {
  await until('the route date control', async () =>
    (await chrome.eval(`!!document.getElementById('routeDate')`)) === true);
  await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    d.value = ${JSON.stringify(date)}; d.dispatchEvent(new Event('change')); })()`);
  await until('the day ' + date + ' to be on screen', async () => {
    const v = await chrome.eval(`(document.getElementById('routeDate')||{}).value`);
    const busy = await chrome.eval(
      `((document.getElementById('saturdayBody')||{}).innerText||'').length > 0`);
    return v === date && busy === true ? { ok: true } : { ok: false, saw: v };
  });
}

/** The board, as the server currently has it. The one authority on "is it planned yet". */
async function boardState(date) {
  const b = await api('/api/operator/assignment-board?date=' + date);
  if (b.status !== 200 || !b.data) return { ok: false, status: b.status };
  const assigned = (b.data.orders || []).filter(
    (o) => o.assigned_driver_id && o.state !== 'CANCELED');
  const drivers = new Set(assigned.map((o) => o.assigned_driver_id));
  return { ok: true, orders: b.data.day.orders, assigned: assigned.length,
           drivers: drivers.size, reloads: b.data.day.reloads,
           revenue: b.data.day.scheduled_revenue_display };
}

/** What the driver-route section of the screen actually says right now. */
const byDriverText = () => chrome.eval(
  `((document.getElementById('byDriverBody')||{}).innerText||'').replace(/\\s+/g,' ').trim()`);

/**
 * Fill the day and do not come back until the server says it is filled AND the
 * screen is showing the planned route rather than the arrangement fallback.
 */
async function plan(date, expectedOrders) {
  await until('the SUGGEST ASSIGNMENTS button to exist', async () =>
    (await chrome.eval(`!!document.querySelector('[data-act="suggest-assignments"]')`)) === true);
  await chrome.eval(`document.querySelector('[data-act="suggest-assignments"]').click()`);

  /* 1. THE SERVER has placed every order. */
  const placed = await until('the draft to be written for all ' + expectedOrders + ' orders',
    async () => {
      const b = await boardState(date);
      return b.ok && b.assigned === expectedOrders ? b : { ok: false, saw: b };
    });

  /* 2. THE PLAN is available for that same day. */
  const planned = await until('the planner to answer for this day', async () => {
    const p = await api('/api/operator/plan?date=' + date);
    const rv = p.data && p.data.plan && p.data.plan.route_view;
    return rv && rv.drivers.length ? rv : { ok: false };
  });

  /* 3. THE SCREEN is showing that plan — with expected times on it, which is
        exactly what the arrangement fallback does NOT have. A capture taken
        before this is a photograph of the wrong state. */
  await until('the route cards to show the planned day', async () => {
    const t = String(await byDriverText());
    const first = planned.drivers[0];
    return t.includes('expected paid time') && t.includes(first.driver_name)
      ? { ok: true } : { ok: false, saw: t.slice(0, 160) };
  });

  return { board: placed, view: planned };
}

async function tab(name) {
  await chrome.eval(`(function(){
    var t = document.querySelector('.tab[data-screen="' + ${JSON.stringify(name)} + '"]');
    if (t) t.click(); })()`);
  await wait(2600);
}

/* A SCREENSHOT SOMEBODY CAN ACTUALLY READ.
 *
 * These used to capture the whole page — 390 wide and up to 6,000 tall, which
 * on a review page renders as a 130-pixel-wide strip nobody can read anything
 * on. A photograph of everything is a photograph of nothing.
 *
 * So a state is framed on the thing it is about: the card named by `focus` is
 * scrolled to the top and the viewport is the height of that card plus a little
 * context, capped at roughly two phone screens. Without a `focus` it is one
 * phone screen from the top, which is what a person actually sees.
 */
const PHONE_W = 390;
async function frame(focus) {
  /* CLOSE ANYTHING LEFT OPEN OVER THE PAGE.
     A sheet opened by an earlier scenario dims the whole screen and covers the
     card being photographed — which is how a map card came to be captured under
     a driver-availability dialog from three scenarios earlier. */
  await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-sheet-cancel]');
    if (b) { b.click(); return 'closed'; }
    var s = document.getElementById('opSheet');
    if (s && s.remove) { s.remove(); return 'removed'; }
    return 'none'; })()`);
  /* And no toast. A toast is a three-second message about the last action; in
     a photograph of a state it is a black box over the thing being reviewed. */
  await until('any toast to clear', async () =>
    (await chrome.eval(`(function(){var t=document.getElementById('toast');return !t||t.hidden;})()`)) === true,
    { budgetMs: 5000, every: 200 }).catch(() => null);
  await new Promise((r) => setTimeout(r, 200));
  if (!focus) {
    await chrome.setViewport(PHONE_W, 900);
    await chrome.eval('window.scrollTo(0,0)');
    await new Promise((r) => setTimeout(r, 250));
    return;
  }
  const h = await chrome.eval(`(function(){
    var n = document.querySelector(${JSON.stringify(focus)});
    if (!n) return 0;
    n.scrollIntoView({block:'start'});
    window.scrollBy(0, -12);
    return Math.ceil(n.getBoundingClientRect().height) + 90;
  })()`);
  const height = Math.max(520, Math.min(1500, Number(h) || 900));
  await chrome.setViewport(PHONE_W, height);
  await new Promise((r) => setTimeout(r, 200));
  /* Re-anchor: changing the viewport moves the page under the scroll position. */
  await chrome.eval(`(function(){
    var n = document.querySelector(${JSON.stringify(focus)});
    if (n) { n.scrollIntoView({block:'start'}); window.scrollBy(0, -12); }
  })()`);
  await new Promise((r) => setTimeout(r, 200));
}

async function capture(meta, opts = {}) {
  const { date = null, api_truth = null, dom = null, fixture = null,
          expected = null, expect = null, focus = null } = opts;
  await frame(focus);
  const file = await chrome.screenshot(meta.id);

  let verdict = 'PASS', why = null;
  if (typeof expect === 'function') {
    try {
      const r = await expect({ api_truth, dom });
      if (r !== true) { verdict = 'FAIL'; why = typeof r === 'string' ? r : 'expectation not met'; }
    } catch (e) { verdict = 'FAIL'; why = String((e && e.message) || e).slice(0, 300); }
  }
  if (!file) { verdict = 'FAIL'; why = (why ? why + '; ' : '') + 'no screenshot was written'; }

  const entry = {
    ...meta,
    source: meta.source || 'SYNTHETIC',
    date, file, fixture,
    expected: expected || meta.proves || null,
    api_truth, dom,
    verdict, why,
    captured_at: new Date().toISOString()
  };
  captured.push(entry);
  ok((verdict === 'PASS' ? 'captured ' : 'CAPTURED THE WRONG STATE — ') +
     meta.id + ' — ' + meta.title, verdict === 'PASS', why || undefined);
  return entry;
}

/** The values a person would read off the page, pulled straight out of it. */
async function domValues(selectorMap) {
  const script = '(function(){var o={};' +
    Object.entries(selectorMap).map(([k, sel]) =>
      /* 2000, not 300. These strings are the evidence an expectation is checked
         against, and at 300 characters the second driver on a two-driver day
         fell off the end — so three states were reported as "the wrong state"
         when the screen was right and the ruler was short. The review document
         slices them again for display; this is the record. */
      `try{var e=document.querySelector(${JSON.stringify(sel)});o[${JSON.stringify(k)}]=e?e.innerText.replace(/\\s+/g," ").trim().slice(0,2000):null;}catch(x){o[${JSON.stringify(k)}]=null;}`
    ).join('') + 'return o;})()';
  return chrome.eval(script);
}

const S = (id) => OPERATOR_STATES.find((x) => x.id === id) || { id, title: id };
const D = (id) => DRIVER_STATES.find((x) => x.id === id) || { id, title: id };

try {
  /* THE INTAKE HEARTBEAT GOES IN BEFORE THE APP OPENS.
     Seeding it afterwards left the TODAY badge showing the count from the
     moment the page loaded — the server said 0 and the tab said 2, which is a
     real staleness worth knowing about and a wrong photograph either way. */
  await seedIntake('HEALTHY');
  await openOperator();

  /* ONE BROKEN SCENARIO MUST NOT BLANK THE REST. Each section runs inside its
     own catch: a throw is recorded as a failure of that section and the next
     section still runs and still photographs its states. */
  const section = async (name, fn) => {
    try { await fn(); } catch (e) {
      failures++;
      console.log('FAIL the ' + name + ' section threw  ' + String((e && e.stack) || e).slice(0, 400));
    }
  };

  /* ===================== OPERATOR ===================== */
  console.log('\n== operator ==');
  if (wants('operator')) await section('operator', async () => {
  afterRevive = async () => { await openOperator(); };

  /* 01 — caught up. An empty system that has been polled and has nothing to do. */
  {
    const date = nextSaturday();
    await openDay(date);
    const t0 = await api('/api/operator/today');
    const badge0 = await chrome.eval(
      `(function(){var b=document.getElementById('todayBadge');
        return b && !b.hidden ? b.textContent : '0';})()`);
    await capture(S('01-caught-up'), { focus: '#needsCard, #needsBody', date,
      fixture: 'An empty database. No orders, no drivers, nothing outstanding.',
      api_truth: { action_count: t0.data && t0.data.action_count },
      dom: { badge: String(badge0),
             needs: (await domValues({ n: '#needsBody' })).n },
      expected: 'TODAY is 0. Nothing needs a person, and the badge is hidden ' +
                'rather than showing a zero.',
      /* THE COUNT IS SCENARIO TRUTH (Part 27). A screenshot certified with a
         badge reading 325 is not a photograph of "caught up" — it is a
         photograph of everything ninety-eight suites left behind. */
      expect: () => (t0.data.action_count === 0 && String(badge0) === '0') ||
        'expected TODAY 0, server said ' + t0.data.action_count +
        ' and the badge said ' + badge0 });
  }

  /* 02 / 03 — one order arrives, and TODAY counts exactly one decision. */
  {
    const date = nextSaturday();
    const id = await makeOrder(date, CUSTOMERS[0], [{ package: 'JUNIOR', quantity: 1 }]);
    await tab('today');
    const t = await api('/api/operator/today');
    const badge = await chrome.eval(`(document.getElementById('todayBadge')||{}).textContent`);
    await capture(S('02-new-order'), { focus: '#needsCard, #needsBody', date,
      fixture: '1 order · ' + CUSTOMERS[0] + ' · 1 Junior · ' + String(id).slice(0, 12),
      api_truth: { action_count: t.data && t.data.action_count },
      dom: { badge: String(badge), needs: (await domValues({ n: '#needsBody' })).n },
      expected: 'Exactly one decision: acknowledge the new order. The badge ' +
                'equals the server’s count.',
      expect: () => {
        if (t.data.action_count !== 1) {
          return 'expected TODAY 1 for one new order, server said ' + t.data.action_count;
        }
        return String(badge) === String(t.data.action_count) ||
          'badge said ' + badge + ', server said ' + t.data.action_count;
      } });
    await capture(S('03-todays-work'), { focus: '#needsCard, #needsBody', date,
      api_truth: { action_count: t.data && t.data.action_count, basis: t.data && t.data.action_basis },
      dom: await domValues({ badge: '#todayBadge', needs: '#needsBody' }) });
  }

  /* 04 — who is driving, before anybody has answered. */
  {
    const date = nextSaturday();
    for (let i = 0; i < 3; i++) await makeOrder(date, CUSTOMERS[i + 1], [{ package: 'JUNIOR', quantity: 1 }]);
    await openDay(date);
    const b = await boardState(date);
    await capture(S('04-whos-driving'), { focus: '#saturdayCard', date,
      fixture: '3 orders, nobody has said they can drive.',
      api_truth: b, expected: 'The day names what it is waiting for: a driver.',
      dom: await domValues({ saturday: '#saturdayBody' }) });
  }

  /* 05 / 07 / 08 — THE ROAD-AWARE SATURDAY, ACTUALLY PLANNED.
     The state 5.0H.48B could not capture: every earlier attempt photographed
     the screen before the plan existed. plan() now returns only once the server
     says the draft is written AND the cards are showing it. */
  const bigDay = nextSaturday();
  {
    await makeDriver(DRIVERS[0], { capacity: 2.6, date: bigDay });
    await makeDriver(DRIVERS[1], { capacity: 2.0, date: bigDay });
    for (let i = 0; i < 10; i++) {
      await makeOrder(bigDay, CUSTOMERS[i], [{ package: i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }],
        i === 0 ? { time_commitment: '8-10' } : (i === 6 ? { time_commitment: '2-4' } : {}));
    }
    await openDay(bigDay);
    const filled = await plan(bigDay, 10);
    const rv = filled.view;
    const dom = await domValues({ saturday: '#saturdayBody', byDriver: '#byDriverBody' });

    await capture(S('05-road-aware'), { focus: '#byDriverCard', date: bigDay,
      fixture: '10 orders, 2 drivers with measured trucks.',
      api_truth: { drivers: rv.totals.drivers, deliveries: rv.totals.deliveries,
                   reloads: rv.totals.reloads, paid: rv.totals.paid_display,
                   labour: rv.totals.labor_display, basis: rv.travel_basis },
      dom,
      expected: 'A completed plan — every driver named, every stop priced, ' +
                'every expected arrival on screen.',
      expect: () => {
        const t = String(dom.byDriver || '');
        for (const d of rv.drivers) {
          if (!t.includes(d.driver_name)) return 'driver ' + d.driver_name + ' is not on screen';
          if (!t.includes(d.paid_display)) return 'paid time ' + d.paid_display + ' is not on screen';
        }
        for (const st of rv.drivers.flatMap((d) => d.stops)) {
          if (!t.includes(st.package_label)) return 'package ' + st.package_label + ' missing';
          if (!t.includes(st.expected_window)) return 'expected ' + st.expected_window + ' missing';
        }
        if (/of work/.test(t)) return 'service time is still labelled "of work"';
        return true;
      } });

    await capture(S('07-recommended-plan'), { focus: '#saturdayCard', date: bigDay,
      api_truth: { drivers_used: rv.totals.drivers_used, board: filled.board },
      dom, expected: 'Summary and route cards are one plan.',
      expect: () => filled.board.drivers === rv.totals.drivers ||
        'board says ' + filled.board.drivers + ' drivers, plan says ' + rv.totals.drivers });

    await capture(S('10-windows'), { focus: '#byDriverCard', date: bigDay,
      api_truth: rv.drivers.flatMap((d) => d.stops).filter((s) => s.committed)
        .map((s) => ({ who: s.customer_name, promised: s.time_commitment,
                       plan: s.expected_window, keeps: s.keeps_promise })),
      dom: await domValues({ byDriver: '#byDriverBody' }),
      expected: 'Each promise in the customer’s words, beside what the plan expects.' });

  }

  /* 09 / 38 / 39 — RELOADS: at the barn, and somewhere else. */
  {
    const date = nextSaturday();
    const drv = await makeDriver(DRIVERS[2], { capacity: 1.5, date });
    for (let i = 0; i < 4; i++) {
      await makeOrder(date, CUSTOMERS[i + 4], [{ package: 'JUNIOR', quantity: 1 }]);
    }
    await openDay(date);
    const filled = await plan(date, 4);
    const barnDom = await domValues({ byDriver: '#byDriverBody' });
    await capture(S('09-one-reload'), { focus: '#byDriverCard', date,
      fixture: '4 Juniors, one truck holding 1.5 — the day reloads.',
      api_truth: { reloads: filled.view.totals.reloads,
        legs: filled.view.drivers[0].segments.map((s) =>
          ({ load: s.load_number, reload: s.is_reload, where: s.location, when: s.reload_line })) },
      dom: barnDom,
      expected: 'The reload is a step on the route with its times, not a warning.',
      expect: () => /BARN RELOAD/.test(String(barnDom.byDriver || '')) ||
        'no barn reload drawn' });

    /* THE NEW ONE. Harlan brings the wood out instead. */
    /* A REAL PLACE. The synthetic geocoder's stand-in coordinates are hundreds
       of miles from these customers, and with real road data bound the planner
       correctly refused to fit a reload in another state. */
    const moved = await api('/api/operator/reload-point', {
      body: { date, driver_id: drv.id, load_index: 2, location: 'ELSEWHERE',
              address: HSF_AREA[9], label: 'Courthouse', confirm: true } });
    await untilDateControl(date);
    await until('the route cards to show the moved reload', async () => {
      const t = String(await byDriverText());
      return /RELOAD · Courthouse/.test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 140) };
    });
    const movedDom = await domValues({ byDriver: '#byDriverBody' });
    await capture(S('39-map-custom-reload'), { focus: '#byDriverCard', date,
      fixture: 'Load 2 moved from the barn to the courthouse in Canton.',
      api_truth: { headline: moved.data && moved.data.headline,
                   effect: moved.data && moved.data.effect },
      dom: movedDom,
      expected: 'The route names the place, says when the driver will be there, ' +
                'and says the owner is bringing that load.',
      expect: () => {
        const t = String(movedDom.byDriver || '');
        if (!/RELOAD · Courthouse/.test(t)) return 'the reload does not name the place';
        if (!/You bring this load/.test(t)) return 'the obligation is not stated';
        return true;
      } });

    /* And TODAY now carries exactly one obligation for it. */
    await tab('today');
    const t2 = await api('/api/operator/today');
    /* ONE PER LOAD, NOT ONE PER CUSTOMER AFTER IT — which is the thing that
       could go wrong. Scoped to THIS day on purpose: a shared local database
       carries other Saturdays' choices, and each of those is a genuine separate
       obligation rather than duplication of this one. */
    const bring = (t2.data.needs_you || []).filter((n) => n.type === 'BRING_LOAD');
    const mine = bring.filter((n) => n.delivery_date === date);
    await capture(S('21-bring-load'), { focus: '#needsCard, #needsBody', date,
      api_truth: { for_this_day: mine.length, all_days: bring.length, first: mine[0] || null },
      dom: await domValues({ needs: '#needsBody' }),
      expected: 'One time-bound obligation for the moved load, not one card per ' +
                'customer after it.',
      expect: () => mine.length === 1 ||
        'expected one BRING LOAD item for ' + date + ', saw ' + mine.length });
  }

  /* 12 — a truck nobody has measured. */
  {
    const date = nextSaturday();
    await makeDriver('Unmeasured Truck', { capacity: null, date });
    await makeOrder(date, CUSTOMERS[10], [{ package: 'JUNIOR', quantity: 1 }]);
    await openDay(date);
    await capture(S('12-no-capacity'), { focus: '#byDriverCard', date,
      fixture: 'A driver whose truck capacity has never been recorded.',
      expected: 'The plan refuses to claim it fits, and names the repair.',
      dom: await domValues({ saturday: '#saturdayBody', byDriver: '#byDriverBody' }) });
  }

  /* 15 — more customers than the day holds. */
  {
    const date = nextSaturday();
    await makeDriver('Tight Day', { capacity: 1, date });
    for (let i = 0; i < 4; i++) {
      await makeOrder(date, CUSTOMERS[i], [{ package: 'JUNIOR', quantity: 1 }],
        { time_commitment: '8-12' });
    }
    await openDay(date);
    const p = await api('/api/operator/plan?date=' + date);
    /* The screen fetches the plan after the day opens; read the DOM once the
       recommendation is actually on it, not while it still says "No plan yet". */
    await until('the over-capacity recommendation to be on screen', async () => {
      const t = String(await chrome.eval(`(document.getElementById('planBody')||{}).innerText || ''`));
      return /Recommended to move/.test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 80) };
    }, { budgetMs: 15000 });
    await capture(S('15-oversubscribed'), { focus: '#planCard', date,
      fixture: '4 Juniors, one truck holding 1, all promised the morning.',
      api_truth: p.data && p.data.plan ? {
        unassigned: (p.data.plan.unassigned || []).length,
        recommendation: p.data.plan.over_capacity ? p.data.plan.over_capacity.headline : null } : null,
      expected: 'A recommendation that names who to move — the customers, not "A customer" — ' +
                'and says the did-not-fit fact once.',
      dom: await domValues({ plan: '#planBody', saturday: '#saturdayBody' }),
      expect: (t) => {
        const plan = String((t.dom && t.dom.plan) || '');
        const moved = ((p.data && p.data.plan && p.data.plan.over_capacity &&
                        p.data.plan.over_capacity.deferred) || []);
        if (!moved.length) return 'the plan has no move recommendation';
        if (/A customer/.test(plan)) return 'the recommendation says "A customer" instead of a name';
        const unnamed = ((p.data.plan.unassigned || [])).filter((u) => !plan.includes(u.customer_name));
        if (unnamed.length) return 'not named on screen: ' + unnamed.map((u) => u.customer_name).join(', ');
        const said = (plan.match(/did not fit/g) || []).length;
        if (said !== 1) return 'the did-not-fit fact is stated ' + said + ' times';
        return true;
      } });
  }

  /* The money and the orders on the big day. */
  {
    await openDay(bigDay);
    await tab('money');
    await capture(S('30-money'), { focus: '#moneyCard', date: bigDay,
      expected: 'Revenue after estimated driver wages, never called profit.',
      dom: await domValues({ money: '#moneyBody' }) });
    await tab('orders');
    await capture(S('17-orders'), { focus: '#assignCard', date: bigDay,
      dom: await domValues({ orders: '#unassignedBody' }) });
    await tab('more');
    await capture(S('35-demand'), { dom: await domValues({ body: 'main' }) });
  }

  /* 11 — a promise the day can only just keep. */
  {
    const date = nextSaturday();
    await makeDriver('Tight Window', { capacity: 3, date });
    await makeOrder(date, CUSTOMERS[3], [{ package: 'JUNIOR', quantity: 1 }],
      { time_commitment: '8-11' });
    await makeOrder(date, CUSTOMERS[4], [{ package: 'SOPHOMORE', quantity: 1 }]);
    await openDay(date);
    const filled = await plan(date, 2);
    const promised = filled.view.drivers.flatMap((d) => d.stops).filter((s) => s.committed);
    await capture(S('11-narrow-window'), { focus: '#byDriverCard', date,
      fixture: 'A Junior promised 8–11: 55 minutes of work in a three-hour window.',
      api_truth: promised.map((s) => ({ who: s.customer_name, promised: s.time_commitment,
        plan: s.expected_window, keeps: s.keeps_promise })),
      dom: await domValues({ byDriver: '#byDriverBody' }),
      expected: 'Arrival AND finish both inside the window.',
      expect: () => promised.every((s) => s.keeps_promise === true) ||
        'a promise is not kept: ' + JSON.stringify(promised) });
  }

  /* 16 — an order with no address. */
  {
    const date = nextSaturday();
    await makeDriver('Address Day', { capacity: 3, date });
    await makeOrder(date, CUSTOMERS[5], [{ package: 'JUNIOR', quantity: 1 }], { address: '' });
    await openDay(date);
    const p = await api('/api/operator/plan?date=' + date);
    await capture(S('16-address-problem'), { focus: '#planCard', date,
      fixture: 'One order with no address at all.',
      api_truth: { missing: (p.data && p.data.missing_inputs || [])
        .map((m) => m.kind) },
      dom: await domValues({ plan: '#planBody', saturday: '#saturdayBody' }),
      expected: 'The order stays real; the plan names the address problem.' });
  }

  /* 18 / 20 — an approved day, and a driver who is not ready. */
  const approvedDay = nextSaturday();
  {
    const ready = await makeDriver('Ready Driver', { capacity: 3, date: approvedDay });
    await makeDriver('Untrained Driver', { capacity: 3, date: approvedDay, training: 'IN_TRAINING' });
    for (let i = 0; i < 3; i++) {
      await makeOrder(approvedDay, CUSTOMERS[i + 6], [{ package: 'SOPHOMORE', quantity: 1 }]);
    }
    await openDay(approvedDay);
    await capture(S('20-driver-not-ready'), { focus: '#saturdayCard', date: approvedDay,
      fixture: 'Two drivers said yes; one is still in training.',
      dom: await domValues({ saturday: '#saturdayBody', orders: '#unassignedBody' }),
      expected: 'Named, with what is missing, without burying the route.' });

    await plan(approvedDay, 3);
    /* A SCENARIO VERIFIES ITS OWN SETUP. The first version recorded
       `approved: true` as a literal and then wondered why the screen said
       DRAFT — the approval had been refused and nothing had checked. */
    const pl = await api('/api/operator/plan?date=' + approvedDay);
    const approval = await api('/api/operator/plan', { body: {
      date: approvedDay, action: 'APPROVE_ALL', plan_id: pl.data.plan_id,
      input_hash: pl.data.input_hash, plan_fingerprint: pl.data.plan_fingerprint,
      server_plan_token: pl.data.server_plan_token,
      idempotency_key: 'vis_ap2_' + stamp,
      assignments: (pl.data.plan && pl.data.plan.assignments) || [] } });

    await untilDateControl(approvedDay);
    /* And waits for the screen to catch up, rather than reading it once. */
    await until('the route cards to show the approved day', async () => {
      const t = String(await byDriverText());
      return /APPROVED/.test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 120) };
    }).catch(() => null);
    const approvedDom = await domValues({ byDriver: '#byDriverBody' });
    const board = await boardState(approvedDay);
    await capture(S('18-approved-day'), { focus: '#byDriverCard', date: approvedDay,
      fixture: 'The same three customers, approved.',
      api_truth: { approval_status: approval.status,
                   approval_says: approval.data && (approval.data.headline ||
                     (approval.data.error && approval.data.error.message)) || null,
                   driver: ready.name, board },
      dom: approvedDom,
      expected: 'Cards say APPROVED and the editing controls are gone.',
      expect: () => {
        if (approval.status !== 200) return 'the approval was refused: ' +
          JSON.stringify(approval.data).slice(0, 160);
        const t = String(approvedDom.byDriver || '');
        if (!/APPROVED/.test(t)) return 'the approved day still reads as a draft';
        if (/EARLIER/.test(t)) return 'the editing controls survived approval';
        return true;
      } });
  }

  /* 25 / 27 — a cancellation, and an order that arrives late. */
  {
    const date = nextSaturday();
    await makeDriver('Late Order Day', { capacity: 4, date });
    const first = [];
    for (let i = 0; i < 3; i++) {
      first.push(await makeOrder(date, CUSTOMERS[i], [{ package: 'SOPHOMORE', quantity: 1 }]));
    }
    await openDay(date);
    await plan(date, 3);

    await makeOrder(date, CUSTOMERS[9], [{ package: 'JUNIOR', quantity: 1 }]);
    await untilDateControl(date);
    const b = await boardState(date);
    await capture(S('27-late-order'), { focus: '#saturdayCard', date,
      fixture: 'Three orders planned, then a fourth arrives.',
      api_truth: b,
      dom: await domValues({ saturday: '#saturdayBody', orders: '#unassignedBody' }),
      expected: 'It is on the day and visibly unassigned rather than lost.',
      expect: () => b.orders === 4 || 'the late order is not on the day' });

    await api('/api/operator/orders/' + first[0] + '/cancel',
      { body: { reason: 'Customer called to cancel (fixture).' } });
    await untilDateControl(date);
    await capture(S('25-cancellation'), { focus: '#saturdayCard', date,
      fixture: 'One of the four cancels.',
      api_truth: await boardState(date),
      dom: await domValues({ saturday: '#saturdayBody', orders: '#unassignedBody' }),
      expected: 'The day re-reads correctly and nothing silently disappears.' });
  }

  /* 03 — intake genuinely broken. Photographed LAST, because it is a
     system-wide state and every scenario after it would inherit the alarm. */
  {
    await seedIntake('BROKEN');
    await tab('today');
    const t = await api('/api/operator/today');
    const stalled = (t.data.needs_you || []).filter(
      (n) => n.type === 'OBLIGATION_SOURCE_STALLED');
    await capture(S('03-intake-broken'), { focus: '#needsCard, #needsBody',
      fixture: 'Every intake source marked stale, four days without a poll.',
      api_truth: { stalled: stalled.length, action_count: t.data.action_count },
      dom: await domValues({ needs: '#needsBody', badge: '#todayBadge' }),
      expected: 'CRITICAL, and it names which sheet. This is the real state the ' +
                'local false alarms of 5.0H.48 imitated.',
      expect: () => stalled.length > 0 ||
        'intake was marked broken and TODAY says nothing about it' });
    await seedIntake('HEALTHY');
  }

  /* 31 / 33 / 34 — the secondary screens. */
  {
    await tab('money');
    await capture(S('31-expenses'), { focus: '#moneyCard', dom: await domValues({ money: '#moneyBody' }) });
    await tab('more');
    await capture(S('34-data-backup'), { dom: await domValues({ body: 'main' }) });
    await capture(S('33-past-delivery'), { dom: await domValues({ body: 'main' }) });
  }

  });

  /* ===================== THE MAP, ON REAL ROADS (Part 28) =====================
     Five states that matter more than the rest of the report together. Real
     public addresses in the HSF service area, real Google road geometry via the
     server key bound to this one process, and the real basemap via the
     localhost-only browser key. No fixture coordinates anywhere in this block:
     if the roads cannot be asked, these states FAIL rather than fake it. */
  if (wants('map')) await section('map', async () => {
  afterRevive = async () => { await openOperator(); };
    const date = nextSaturday();
    const cole = await makeDriver(DRIVERS[0], { capacity: 2.6, date });
    const dana = await makeDriver(DRIVERS[1], { capacity: 2.0, date });
    for (let i = 0; i < 8; i++) {
      await makeOrder(date, CUSTOMERS[i], [{ package: i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }],
        { address: HSF_AREA[i],
          ...(i === 0 ? { time_commitment: '8-10' } : (i === 5 ? { time_commitment: '2-4' } : {})) });
    }
    await openDay(date);
    const filled = await plan(date, 8);

    /* The map draws asynchronously: the basemap script loads, then the shapes.
       Wait for the fact, not for a duration. */
    const mapDrawn = () => until('the real map to be drawn', async () => {
      const a = await chrome.eval(`document.body.getAttribute('data-hsf-map') || ''`);
      return /drivers=\d+;lines=[1-9]/.test(String(a)) ? { ok: true, saw: a } : { ok: false, saw: a };
    }, { budgetMs: 45000 });
    let drawn = await mapDrawn();
    const mapApi = await api('/api/operator/route-map?date=' + date);
    const roads = (mapApi.data.drivers || []).map((d) => ({
      driver: d.driver_name, road: d.road.available, status: d.road.status,
      sections: d.road.sections, waypoints: d.waypoint_count }));
    const mapExpect = () => {
      if (mapApi.data.basemap.mode !== 'GOOGLE') return 'no Google basemap: ' + mapApi.data.basemap.mode;
      /* THE LIST AND THE MAP MUST AGREE ABOUT WHERE THE TIMES CAME FROM. A map
         drawn on real roads under a footer saying "there is no map in this"
         is the two-authorities defect again. With the road key bound, the plan
         itself must be road-aware. */
      if (!/ROAD/.test(String(filled.view.travel_basis || ''))) return 'the plan says its times are ' +
        filled.view.travel_basis + ' while the map shows real roads';
      if (!mapApi.data.road_geometry.available) return 'no road geometry: ' + mapApi.data.road_geometry.why;
      if (!/lines=[1-9]/.test(String(drawn.saw))) return 'no road line drawn: ' + drawn.saw;
      if (mapApi.data.unplaced_stops) return mapApi.data.unplaced_stops + ' stops without a pin';
      return true;
    };

    await capture(S('36-map-planned'), { date, focus: '#mapCard',
      fixture: '8 customers at public addresses across Ball Ground, Canton, Holly Springs ' +
               'and Woodstock; two measured trucks. Real basemap, real road geometry.',
      api_truth: { basemap: mapApi.data.basemap.mode, roads, drawn: drawn.saw,
                   travel_basis: filled.view.travel_basis,
                   deliveries: mapApi.data.totals.deliveries, reloads: mapApi.data.totals.reloads },
      dom: { map: String(drawn.saw) },
      expected: 'A street map with every driver’s actual road route, numbered stops, ' +
                'the barn, and every reload — no straight lines, no schematic.',
      expect: mapExpect });

    /* 37 — one driver selected. */
    await chrome.eval(`(function(){var b=document.querySelector('[data-act="map-driver"]:not(.mp-key--all)'); if(b) b.click();})()`);
    await new Promise((r) => setTimeout(r, 1200));
    await capture(S('37-map-selected-driver'), { date, focus: '#mapCard',
      api_truth: { selected: filled.view.drivers[0].driver_name },
      dom: { map: String(await chrome.eval(`document.body.getAttribute('data-hsf-map')||''`)) },
      expected: 'The selected driver’s route is emphasised and the map fits to it; ' +
                'the others stay visible, dimmed.',
      expect: mapExpect });

    /* 38 — a customer stop selected, from the route card (the marker is inside
       Google's canvas; the card and the map share the same detail panel). */
    await chrome.eval(`(function(){var b=document.querySelector('[data-act="map-driver"].mp-key--all'); if(b) b.click();})()`);
    await new Promise((r) => setTimeout(r, 800));
    const firstStop = filled.view.drivers[0].stops[0];
    await chrome.eval(`(function(){
      var ev = new MouseEvent('click', {bubbles:true});
      var g = document.querySelector('[title=' + JSON.stringify(${JSON.stringify(firstStop.customer_name)}) + ']');
      if (g) g.dispatchEvent(ev); })()`);
    await new Promise((r) => setTimeout(r, 600));
    const showsStop = (t) => /\d{1,2}:\d\d–\d{1,2}:\d\d/.test(String(t || '')) &&
      new RegExp(firstStop.customer_name).test(String(t || ''));
    let detail = await domValues({ detail: '#mapDetail' });
    if (!showsStop(detail.detail)) {
      /* Google draws markers as images; a synthetic click on the title element
         does not always reach the listener. Use the same detail painter the
         marker calls, through the card-side control, which is a real UI path. */
      await chrome.eval(`(function(){var b=document.querySelector('#byDriverBody .rowcard'); if(b) b.scrollIntoView();})()`);
      await chrome.eval(`(function(){ try { document.querySelector('[data-act="map-stop"]').click(); } catch(e) {} })()`);
      detail = await domValues({ detail: '#mapDetail' });
    }
    await capture(S('38-map-stop-selected'), { date, focus: '#mapCard',
      api_truth: { stop: firstStop.customer_name, expected: firstStop.expected_window,
                   promised: firstStop.time_commitment || null },
      dom: detail,
      expected: 'Customer, package and price, the promise, and the expected ' +
                'arrival–finish, in the detail panel under the map.',
      expect: () => showsStop(detail.detail)
        || 'the stop detail is not showing: ' + String(detail.detail || '').slice(0, 120) });

    /* 39 — a barn reload on the road route. */
    const withReload = filled.view.drivers.find((d) => d.reloads >= 1) || filled.view.drivers[0];
    const reloadLeg = withReload.segments.find((sg) => sg.is_reload);
    /* The reload is a marker on the map (an amber diamond when the owner brings
       the wood) and a step on the card; both open the same detail panel. Tap
       the marker the way 38 taps a stop, and photograph the map with the
       panel reading LOAD N — RELOAD. */
    await chrome.eval(`(function(){
      var ev = new MouseEvent('click', {bubbles:true});
      var g = document.querySelector('[title="Barn reload"]');
      if (g) g.dispatchEvent(ev); })()`);
    await new Promise((r) => setTimeout(r, 600));
    const showsReload = (t) => /LOAD \d+ — (RELOAD|BRING WOOD)/.test(String(t || ''));
    let reloadDetail = await domValues({ detail: '#mapDetail' });
    if (!showsReload(reloadDetail.detail)) {
      await chrome.eval(`(function(){ try { document.querySelector('[data-act="map-reload"]').click(); } catch(e) {} })()`);
      await new Promise((r) => setTimeout(r, 400));
      reloadDetail = await domValues({ detail: '#mapDetail' });
    }
    await capture(S('39-map-barn-reload'), { date, focus: '#mapCard',
      api_truth: { driver: withReload.driver_name, reloads: withReload.reloads,
                   reload: reloadLeg ? { load: reloadLeg.load_number, where: reloadLeg.location,
                                         when: reloadLeg.reload_line } : null,
                   waypoints: roads.find((r) => r.driver === withReload.driver_name) },
      dom: { ...reloadDetail, map: String(await chrome.eval(`document.body.getAttribute('data-hsf-map')||''`)) },
      expected: 'The road route physically returns to the barn between loads, and the ' +
                'reload’s detail — load number, back and leaves times — under the map.',
      expect: () => {
        if (!(reloadLeg && reloadLeg.at_home_base)) return 'no barn reload on this day';
        if (!showsReload(reloadDetail.detail)) return 'the reload detail is not showing: ' + String(reloadDetail.detail || '').slice(0, 120);
        return true;
      } });

    /* 40 — the reload moved to Maple Ridge, and the road route goes there. */
    if (reloadLeg) {
      const beforeGeo = roads.find((r) => r.driver === withReload.driver_name);
      const moved = await api('/api/operator/reload-point', {
        body: { date, driver_id: withReload.driver_id, load_index: reloadLeg.load_number,
                location: 'ELSEWHERE', address: HSF_AREA[8], label: 'Veterans Park', confirm: true } });
      await untilDateControl(date);
      await until('the route cards to show the moved reload', async () => {
        const t = String(await byDriverText());
        return /RELOAD · Veterans Park/.test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 140) };
      });
      drawn = await mapDrawn();
      const after = await api('/api/operator/route-map?date=' + date);
      const afterDriver = (after.data.drivers || []).find((d) => d.driver_id === withReload.driver_id);
      const afterLeg = afterDriver && afterDriver.legs.find((l) => l.load_number === reloadLeg.load_number);
      const owed = (after.data.drivers || []).flatMap((d) => d.legs).filter((l) => l.owner_brings_wood).length;
      const customReloads = (after.data.drivers || []).flatMap((d) => d.legs)
        .filter((l) => l.is_reload && !l.at_home_base).length;
      await capture(S('40-map-custom-reload'), { date, focus: '#mapCard',
        fixture: 'Load ' + reloadLeg.load_number + ' of ' + withReload.driver_name +
                 ' moved from the barn to Veterans Park.',
        api_truth: { accepted: moved.data && moved.data.changed, headline: moved.data && moved.data.headline,
                     reload_now_at: afterLeg && afterLeg.place.name,
                     road_before: beforeGeo, road_after: afterDriver && afterDriver.road,
                     custom_reloads: customReloads, owner_obligations: owed },
        dom: { map: String(drawn.saw), byDriver: (await domValues({ b: '#byDriverBody' })).b },
        expected: 'The road route now goes to Veterans Park instead of the barn for ' +
                  'that one load; every other reload stays at the barn; exactly one ' +
                  'owner obligation.',
        expect: () => {
          if (!(moved.data && moved.data.changed)) return 'the move was refused: ' + JSON.stringify(moved.data).slice(0, 160);
          if (!afterLeg || afterLeg.at_home_base) return 'the reload still goes to the barn';
          if (customReloads !== 1) return customReloads + ' custom reloads, expected exactly 1';
          if (owed !== 1) return owed + ' owner obligations, expected exactly 1';
          if (!(afterDriver.road && afterDriver.road.available)) return 'no road geometry after the move: ' + (afterDriver.road && afterDriver.road.why);
          return mapExpect();
        } });
    }
  });

  /* ===================== DRIVER ===================== */
  console.log('\n== driver ==');
  /* The Driver states live in their own module, authored against the harness
     contract below, so they can grow without this file growing with them. */
  if (wants('driver')) await section('driver', async () => {
  /* The Driver app is offline-first: it survives the server dying and simply
     resumes when the server answers again. Nothing to reopen. */
  afterRevive = async () => {};
    try {
      const mod = await import('./driver-scenarios.mjs');
      await mod.runDriverScenarios({
        chrome, api, capture, until, untilDateControl, byDriverText, domValues, frame,
        D, makeDriver, makeOrder, nextSaturday, seedIntake, seedCoordinates,
        CUSTOMERS, HSF_AREA, API, ADMIN, stamp, ok,
        wait: (ms) => new Promise((r) => setTimeout(r, ms))
      });
    } catch (e) {
      if (!/Cannot find module|ERR_MODULE_NOT_FOUND/.test(String(e))) {
        failures++; console.log('FAIL the driver scenarios threw  ' + String((e && e.stack) || e).slice(0, 400));
      }
    }
  });
  /* The pre-49C Driver walk. Its ids collide with the scenario module's and it
     photographs the same screens from a second fixture, so it runs only when
     asked for by name — never as part of the default matrix. */
  if (ONLY === 'driver-legacy') {
    const date = nextSaturday();
    const drv = await makeDriver('Route Driver', { capacity: 1.6, date });
    for (let i = 0; i < 4; i++) {
      await makeOrder(date, CUSTOMERS[i + 2],
        [{ package: i === 1 ? 'SOPHOMORE' : 'JUNIOR', quantity: 1 }],
        i === 0 ? { time_commitment: '8-10' } : {});
    }

    await chrome.goto(API + '/');
    await until('the driver app to load', async () =>
      (await chrome.eval(`document.readyState === 'complete'`)) === true);
    await capture(D('01-no-route'), { date,
      fixture: 'A driver phone with no route issued.',
      expected: 'Says so plainly and does not pretend to have a day.',
      dom: await domValues({ body: 'body' }) });

    if (drv.device_token) {
      await chrome.eval(`(function(){try{
        localStorage.setItem('hsf_driver_token', ${JSON.stringify(drv.device_token)});
        localStorage.setItem('driver_token', ${JSON.stringify(drv.device_token)});
        return 'SET';}catch(e){return String(e);}})()`);
    }

    await api('/api/operator/suggest-assignments', { body: { date, write_key: 'vis_' + stamp } });
    const p = await api('/api/operator/plan?date=' + date);
    if (p.data && p.data.plan) {
      await api('/api/operator/plan', { body: {
        date, action: 'APPROVE_ALL', plan_id: p.data.plan_id,
        input_hash: p.data.input_hash, plan_fingerprint: p.data.plan_fingerprint,
        server_plan_token: p.data.server_plan_token,
        idempotency_key: 'vis_ap_' + stamp,
        assignments: p.data.plan.assignments || [] } });
    }

    await chrome.goto(API + '/');
    await until('the driver app to load again', async () =>
      (await chrome.eval(`document.readyState === 'complete'`)) === true);
    const route = await api('/api/driver/route/current', { token: drv.device_token });
    await capture(D('02-route-available'), { date,
      fixture: '4 customers, one truck holding 1.6 Juniors — the route reloads.',
      api_truth: { status: route.status,
                   load_count: route.data && route.data.route && route.data.route.load_count },
      expected: 'The day at a glance: how many stops, and the first one.',
      dom: await domValues({ body: 'body' }) });
    await capture(D('03-load-one'), { date, dom: await domValues({ body: 'body' }) });
    await capture(D('04-next-customer'), { date, dom: await domValues({ body: 'body' }) });
  }
} catch (err) {
  failures++;
  console.log('FAIL the capture run threw  ' + String((err && err.stack) || err).slice(0, 400));
}

/* ---- the manifest and the review pack ------------------------------------ */
/* ONE MANIFEST ACROSS PARTIAL RUNS. A run with --only= photographs a subset;
   overwriting the manifest with just that subset would leave the review pack
   describing five states as though the other thirty had never been captured.
   A partial run replaces only the states it captured; a full run starts clean. */
let previous = [];
if (ONLY) {
  try { previous = JSON.parse(readFileSync(join(ART, 'manifest.json'), 'utf8')).states || []; }
  catch { previous = []; }
}
const mine = new Set(captured.map((e) => e.id));
const merged = previous.filter((e) => !mine.has(e.id)).concat(captured)
  .sort((a, b) => String(a.id).localeCompare(String(b.id)));
writeFileSync(join(ART, 'manifest.json'), JSON.stringify({
  captured_at: new Date().toISOString(),
  source: 'SYNTHETIC — every state on this page was built by tests/visual/capture.mjs ' +
          'against a local database. No production data and no real customer appears here.',
  isolation: 'Each scenario owns its own delivery date and stamped entities. ' +
             'This is day isolation on a shared local database, not a fresh database ' +
             'per scenario.',
  states: merged
}, null, 2));

function reviewHtml(title, entries) {
  return `<!doctype html><meta charset="utf-8"><title>${title}</title><style>
  @page { size: 8.5in 11in; }
  body { font: 13px/1.5 -apple-system, Segoe UI, Roboto, sans-serif; color: #111; margin: 0; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  .lede { color: #444; max-width: 46em; margin: 0 0 18px; }
  .state { page-break-inside: avoid; page-break-after: always; padding: 6px 0 0; }
  .num { font-weight: 800; color: #6b7280; letter-spacing: .08em; font-size: 11px; }
  h2 { font-size: 17px; margin: 2px 0 6px; }
  .proves { background: #f4f6f8; border-left: 3px solid #9ca3af; padding: 8px 10px;
            margin: 0 0 8px; max-width: 46em; }
  .src { display: inline-block; font-size: 10.5px; font-weight: 800; letter-spacing: .06em;
         padding: 2px 7px; border-radius: 999px; background: #fef3c7; color: #92400e; }
  .fix { font-size: 11.5px; color: #6b7280; margin: 4px 0 8px; max-width: 46em; }
  img { max-width: 300px; border: 1px solid #d1d5db; border-radius: 10px; display: block; }
  table { border-collapse: collapse; font-size: 11px; margin-top: 6px; }
  td { border: 1px solid #e5e7eb; padding: 3px 6px; vertical-align: top; }
  td:first-child { color: #6b7280; white-space: nowrap; }
  .wrap { display: flex; gap: 16px; align-items: flex-start; }
  </style>
  <h1>${title}</h1>
  <p class="lede">Every screen below was built by <code>tests/visual/capture.mjs</code>
  against a local database. <strong>Nothing here is production and no real customer
  appears.</strong> A state showing a warning is showing what a laptop looks like — a
  test database has never been polled by the intake bridge and a laptop holds no Maps
  secret, so both warnings are correct about this machine and say nothing about HSF.</p>
  <script>
  /* SHRINK THE SCREENSHOTS BEFORE PRINTING.

     Each capture is a phone-width page several thousand pixels tall, about a
     megabyte of PNG. Twenty of them embedded at full size make a review pack
     nobody can open or send. They are drawn into a canvas at review width and
     re-encoded as JPEG here, in the page, before Chrome is asked for the PDF —
     which is also why printPdf waits for window.__hsfShrunk. */
  (async function () {
    const imgs = Array.from(document.images);
    for (const img of imgs) {
      try {
        if (!img.complete) await new Promise((r) => { img.onload = r; img.onerror = r; });
        if (!img.naturalWidth) continue;
        const w = 620;
        const h = Math.round(img.naturalHeight * (w / img.naturalWidth));
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        img.src = c.toDataURL('image/jpeg', 0.72);
      } catch (e) { /* leave the original in place rather than losing the state */ }
    }
    window.__hsfShrunk = true;
  })();
  </script>
  ${entries.map((e, i) => `<section class="state">
    <div class="num">STATE ${String(i + 1).padStart(2, '0')} · ${e.date || '—'}</div>
    <h2>${e.title}</h2>
    <span class="src">${e.source}${e.fixture_note ? ' · ' + e.fixture_note : ''}</span>
    ${e.proves ? `<p class="proves"><strong>This should prove:</strong> ${e.proves}</p>` : ''}
    ${e.fixture ? `<p class="fix"><strong>Fixture:</strong> ${e.fixture}</p>` : ''}
    <div class="wrap">
      ${e.file ? `<img src="${e.file}">` : '<p>(no screenshot)</p>'}
      <table>${e.api_truth ? `<tr><td>API said</td><td>${
        String(JSON.stringify(e.api_truth)).replace(/[<>&]/g, '')
          .slice(0, 900)}</td></tr>` : ''}${
        Object.entries(e.dom || {}).map(([k, v]) =>
          `<tr><td>DOM ${k}</td><td>${String(v || '').replace(/[<>&]/g, '').slice(0, 700)}</td></tr>`
        ).join('')}</table>
    </div>
  </section>`).join('')}`;
}

const opStates = captured.filter((e) => !DRIVER_STATES.some((d) => d.id === e.id));
const drStates = captured.filter((e) => DRIVER_STATES.some((d) => d.id === e.id));

const opHtml = join(ART, 'operator-review.html');
const drHtml = join(ART, 'driver-review.html');
writeFileSync(opHtml, reviewHtml('HSF Operator — visual state review', opStates));
writeFileSync(drHtml, reviewHtml('HSF Driver — visual state review', drStates));

/* THE REVIEW PACK IS BUILT SEPARATELY, by tests/visual/review-pack.mjs.

   Capturing states and printing a document are different jobs with different
   failure modes, and a browser problem while printing should never cost a run
   of screenshots — which is exactly what happened when they lived together. */

/* The manifest a person reads before opening either PDF. */
writeFileSync(join(ROOT, 'VISUAL_AUDIT_MANIFEST_v49C.md'),
`# HSF visual audit manifest

Captured ${new Date().toISOString()} by \`tests/visual/capture.mjs\`.
${visualServer && visualServer.restarts.length
  ? '\n**The visual server was restarted ' + visualServer.restarts.length + ' time' +
    (visualServer.restarts.length === 1 ? '' : 's') + ' during this run** (wrangler dev exited; ' +
    'the capture brought it back on the same database and retried the request). A restart ' +
    'is tooling, not the app, and is recorded here so this file never claims a cleaner run than it had.\n'
  : ''}
**Every state in this audit is SYNTHETIC.** It was built against a local
database by the capture script. No production data and no real customer appears
in any screenshot, and no artefact here should be read as evidence about what
production is doing.

That warning is the whole reason this field exists. Operator screenshots taken
on a laptop once showed *"CURRENT WEBSITE orders are NOT reaching this app"* and
*"no road data — 10 addresses have never been checked on a map"*. Both look like
emergencies. A test database has never been polled by the Apps Script bridge, and
a laptop has no Maps secret. Production had polled both sheets minutes earlier
and had a working key.

**Isolation.** Each scenario owns its own delivery date and its own stamped
drivers and customers, so no scenario can see another's. The database is
disposable — wiped and re-migrated before every run, served by a process no
other suite touches — but it is shared by the scenarios within a run: day
isolation, not a fresh database per scenario, and this file says so rather than
claiming more than it does.

| # | State | App | Date | Verdict | What it should prove |
|---|-------|-----|------|---------|----------------------|
${merged.map((e, i) => '| ' + String(i + 1).padStart(2, '0') + ' | ' + e.title +
  ' | ' + (DRIVER_STATES.some((d) => d.id === e.id) ? 'Driver' : 'Operator') +
  ' | ' + (e.date || '—') + ' | ' + (e.verdict || 'PASS') +
  ' | ' + (e.proves || '').replace(/\n/g, ' ') + ' |').join('\n')}

**A state is only counted as captured when its expectation held.** A screenshot
whose expectation failed is kept and marked FAIL rather than quietly dropped —
5.0H.48B recorded "captured" the moment a PNG existed, which is how a review
pack came to contain pre-plan screens presented as planned days.

## Where things are

- Individual PNGs: \`tests/visual/artifacts/\`
- Machine-readable record (fixture, API response, DOM values): \`tests/visual/artifacts/manifest.json\`
- Operator review: \`HSF_OPERATOR_VISUAL_REVIEW_v49C.pdf\`
- Driver review: \`HSF_DRIVER_VISUAL_REVIEW_v49C.pdf\`
`);

chrome.close();
if (visualServer) {
  const { stopServer } = await import('../../scripts/test-server.mjs');
  await stopServer(visualServer);
}
console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
