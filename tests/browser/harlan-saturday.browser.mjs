/* Pass 5.0H.23, Parts 6/9/10 — one realistic Saturday, end to end.
   Migrated to the one-workspace planning screen in 5.0H.81D.

   THE QUESTION THIS SUITE ASKS is not "do the endpoints work" — 3,000 backend
   assertions already answer that. It is the one the product is actually judged
   on:

     A customer orders. Harlan never types it in. The app tells him only what he
     has to decide. Drivers get the right work. The money reconciles.

   So the order does NOT get inserted into the database. It arrives through
   `/api/intake/bridge` in exactly the shape `apps-script/Code.gs` posts — same
   `source_id`, same `spreadsheet_id`, same `{row_number, values}` rows keyed by
   the sheet's own header strings. Everything from that endpoint inward is the
   real production path.

   WHAT THIS CANNOT PROVE, and does not claim to: the Google half. Installing
   and authorizing the Apps Script needs the HSF Google account, and until
   somebody does that, `last_poll_at` stays null and no customer order reaches
   the app on its own. This suite proves that the moment it IS switched on,
   everything behind it works.

   A REALISTIC SATURDAY, not a benchmark (Part 10): a dozen orders, several
   drivers, a mixed order, a stated preference, a real promised window, a truck
   nobody has measured, an owner estimate, a reload, cash, an electronic
   payment, and a correction.

   5.0H.81D: the Saturday card, its quick-cap buttons and SUGGEST ASSIGNMENTS
   are gone on purpose. The blocker and the one-tap estimate live in Needs
   attention, and the plan is read rather than requested.

     npx wrangler pages dev --port 8788
     node tests/browser/harlan-saturday.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => DB_FILE
  ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim() : null;

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const health = await api('/api/health').catch(() => ({ status: 0 }));
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
/* 5.0H.81D: the main Saturday and the no-driver Saturday are proved empty by
   tests/fixture-day.mjs instead of `5900 + 16 * RUN` / `5930 + 16 * RUN`. */
const [date, orphanDate] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 5900, count: 2 });
let phoneSeq = 0;
const phone = () => '(555) 2' + String(10 + (++phoneSeq)).slice(-2) + '-' + String(stamp).slice(-4);

const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (expr) => chrome.eval(expr);

async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
async function until(fn, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await wait(500);
  }
  return false;
}

/* THE SERVER'S DAY. */
const planOf = async (d) => (await api('/api/operator/plan?date=' + d)).data || {};
const assignmentsOf = (env) => (env && env.plan && env.plan.assignments) || [];
const placedIds = (env) => assignmentsOf(env).flatMap((a) => a.stops.map((s) => s.order_id));
const unassignedOf = (env) => (env && env.plan && env.plan.unassigned) || [];
const routeViewOf = (env) => (env && env.plan && env.plan.route_view && env.plan.route_view.drivers) || [];
const blockersOf = (env) => (env && env.eligibility && env.eligibility.day_blockers) || [];
const nWords = (n, one, many) => n + ' ' + (Number(n) === 1 ? one : many);
const primaryLabels = () => js(`[].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function(b){
  var r=b.getBoundingClientRect(); return b.offsetParent!==null && r.width>2 && r.height>2; })
  .map(function(b){ return (b.textContent||'').replace(/\\s+/g,' ').trim(); })`);
const attention = () => js(`(function(){
  return { text: (document.getElementById('wsAttn')||{}).textContent || '',
    items: [].slice.call(document.querySelectorAll('#wsAttn .attn-item')).map(function(it){
      return { title: ((it.querySelector('strong')||{}).textContent||'').trim(),
        says: ((it.querySelector('p.sub')||{}).textContent||'').trim(),
        orderIds: [].slice.call(it.querySelectorAll('[data-act="order-edit"]')).map(function(b){ return b.getAttribute('data-id'); }) }; }) };
})()`);

/* The bridge secret this deployment is running with. Read from the local dev
   vars, never printed. */
const BRIDGE = (() => {
  try {
    const raw = execFileSync('grep', ['^HSF_BRIDGE_SECRET', '.dev.vars'], { encoding: 'utf8' });
    return raw.split('=').slice(1).join('=').replace(/["']/g, '').trim();
  } catch { return ''; }
})();

/* A row exactly as the Apps Script would send it: keyed by the SHEET's own
   header strings, every value a string, nothing normalised on the way. */
async function submitWebsiteOrder(values, rowNumber) {
  const res = await fetch(API + '/api/intake/bridge', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + BRIDGE, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source_id: 'SOURCE_A',
      spreadsheet_id: '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx',
      sheet_name: 'Orders',
      rows: [{ row_number: rowNumber, values }]
    })
  });
  return { status: res.status, data: await res.json().catch(() => null) };
}

async function openOperator() {
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  return chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Harlan Saturday ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
}

async function openTab(screen) {
  const r = await chrome.eval(`(function(){
    var t = document.querySelector('.tab[data-screen="${screen}"]');
    if (!t) return 'NO_TAB';
    t.click(); return 'OK'; })()`);
  await wait(2200);
  return r;
}

/* Harlan reaches the delivery day from TODAY's stage card since 5.0H.36 —
   ROUTES is no longer a tab, because a tab is a standing job. Two renders may
   be needed: Today has to load before its stage card exists. Since 5.0H.81D
   the day is ready when the workspace has drawn the plan and availability for
   THIS date, rather than after a fixed sleep. */
async function openDay(d) {
  if (await openTab('today') !== 'OK') return 'NO_TAB';
  const reached = await chrome.eval(`(function(){
    return new Promise(function(resolve){
      var tries = 0;
      (function step(){
        if (document.getElementById('routeDate')) return resolve('OK');
        var s = document.querySelector('[data-act="stage-go"]');
        if (s) s.click();
        if (++tries < 12) return void setTimeout(step, 700);
        resolve('NO_STAGE_CARD');
      })();
    });
  })()`);
  if (reached !== 'OK') return reached;
  const set = await chrome.eval(`(function(){
    var el = document.getElementById('routeDate');
    if (!el) return 'NO_DATE';
    el.value = ${JSON.stringify(d)};
    el.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  if (set !== 'OK') return set;
  const drawn = await waitFor(`(document.getElementById('planRegion')||{getAttribute:function(){return null}}).getAttribute('data-for-date')===${JSON.stringify(d)}
    && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
  return drawn ? 'OK' : 'NOT_DRAWN';
}

try {
  ok('the suite can read the database the server writes', !!DB_FILE, D1_ROOT);
  ok('a bridge secret is available to post as the Apps Script would', !!BRIDGE);

  /* ======================================================================
     1 — THE ORDER ARRIVES BY ITSELF

     Nothing is inserted. A row goes to the bridge in the shape the poller
     sends, and the app is asked whether a customer appeared.
     ====================================================================== */
  console.log('\n== 1: a website order arrives without Harlan typing it ==');
  const smithName = 'ZZ Web Smith ' + stamp;
  const submitted = await submitWebsiteOrder({
    'Timestamp': new Date().toISOString(),
    'Your name': smithName,
    'Phone number': phone(),
    'Delivery address': '412 Rigsby Ave, Cumming',
    'Which package?': 'Junior',
    'Stacked or dumped?': 'Stacked',
    'What date would you like it?': date,
    'Time preference': 'Afternoon',
    'Anything else we should know?': 'Gate code 4417, wood goes by the shed'
  }, 1000 + (stamp % 5000));
  eq('the bridge accepts the row', submitted.status, 200);

  const orderId = sql(
    `SELECT id FROM orders WHERE customer_name='${smithName}' LIMIT 1`);
  ok('a canonical order was created from it', !!orderId, { submitted: submitted.data });
  eq('  exactly one, not two', sql(
    `SELECT COUNT(*) FROM orders WHERE customer_name='${smithName}'`), '1');

  /* Every field the customer typed has to survive the trip. */
  const row = sql(
    `SELECT COALESCE(package,'?') || '|' || COALESCE(service,'?') || '|' ||
            COALESCE(requested_date,'?') || '|' || COALESCE(time_window,'?') || '|' ||
            COALESCE(address,'?') || '|' || COALESCE(amount_due_cents,-1) || '|' ||
            COALESCE(notes,'?')
       FROM orders WHERE id='${orderId}'`);
  const [pkg, svc, reqDate, win, addr, cents, notes] = String(row).split('|');
  eq('  the package is right', pkg, 'JUNIOR');
  eq('  the service is right', svc, 'STACKED');
  eq('  the date is right', reqDate, date);
  eq('  the time preference is right', win, 'AFTERNOON');
  ok('  the address is right', /412 Rigsby/.test(addr), addr);
  eq('  and it is priced at the Junior rate', cents, '29500');
  ok('  the customer\'s note survived', /Gate code 4417/.test(notes), notes);

  /* THE SHEET ROW IS STILL THE RECORD, and the same row again is not a
     second delivery. */
  ok('the raw source row is kept', Number(sql(
    `SELECT COUNT(*) FROM raw_order_sources WHERE canonical_order_id='${orderId}'`)) >= 1);
  const again = await submitWebsiteOrder({
    'Timestamp': new Date().toISOString(),
    'Your name': smithName,
    'Phone number': phone(),
    'Delivery address': '412 Rigsby Ave, Cumming',
    'Which package?': 'Junior',
    'Stacked or dumped?': 'Stacked',
    'What date would you like it?': date,
    'Time preference': 'Afternoon',
    'Anything else we should know?': 'Gate code 4417, wood goes by the shed'
  }, 1000 + (stamp % 5000));
  eq('the same sheet row sent twice is accepted', again.status, 200);
  eq('  and still only one order exists', sql(
    `SELECT COUNT(*) FROM orders WHERE customer_name='${smithName}'`), '1');

  /* ======================================================================
     2 — THE REST OF A REALISTIC SATURDAY
     ====================================================================== */
  console.log('\n== 2: a realistic Saturday takes shape ==');
  const mk = async (label, items, extra = {}) => {
    const r = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'sat-' + stamp + '-' + label,
      customer_name: 'ZZ Sat ' + label + ' ' + stamp,
      phone: phone(), address: label + ' Saturday Rd, Cumming', service: 'STACKED',
      requested_date: date, source_timestamp: new Date().toISOString(),
      items, ...extra } });
    return r.data && r.data.order_id;
  };
  const mixedId = await mk('Mixed',
    [{ package: 'SOPHOMORE', quantity: 1 }, { package: 'JUNIOR', quantity: 1 }],
    { time_window: 'MORNING' });
  const promisedId = await mk('Promised', [{ package: 'JUNIOR', quantity: 1 }],
    { time_commitment: 'before 11:00' });
  const others = [];
  for (const l of ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']) {
    others.push(await mk(l, [{ package: l === 'C' ? 'SOPHOMORE' : 'JUNIOR', quantity: 1 }]));
  }
  ok('a mixed order is on the day', !!mixedId);
  ok('a promised-window order is on the day', !!promisedId);
  eq('the day has eleven customers in total', sql(
    `SELECT COUNT(*) FROM orders WHERE COALESCE(planned_date, requested_date)='${date}'
       AND order_status NOT IN ('CANCELED')`), '11');

  /* Drivers: two measured, one deliberately never measured. */
  const mkDriver = async (name, cap) => {
    const d = await api('/api/operator/drivers', { body: {
      display_name: 'ZZ ' + name + ' ' + stamp, phone: phone(),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    const id = d.data.driver_id;
    if (cap !== null) {
      await api('/api/operator/trucks', { body: { driver_id: id,
        capacity_evidence: 'OBSERVED', capacity_juniors: cap,
        evidence_note: 'Saturday fixture. Not a real measurement.' } });
    } else {
      /* 5.0H.81D: the truck is on file but nobody has measured it. The
         workspace offers the one-tap estimate for exactly that state
         (TRUCK_CAPACITY_UNKNOWN); "no truck at all" is a different repair. */
      await api('/api/operator/trucks', { body: { driver_id: id, capacity_evidence: 'UNKNOWN' } });
    }
    await api('/api/operator/availability', { body: { date, driver_id: id, response: 'YES' } });
    return { id, token: d.data.device_token, name };
  };
  const bowman = await mkDriver('Bowman', 6);
  const sawyer = await mkDriver('Sawyer', 4);
  const unmeasured = await mkDriver('Unmeasured', null);
  ok('three drivers can drive', !!bowman.id && !!sawyer.id && !!unmeasured.id);

  /* ======================================================================
     3 — HARLAN OPENS THE APP
     ====================================================================== */
  console.log('\n== 3: Harlan opens the app ==');
  eq('the Operator app opens', await openOperator(), 'UNLOCKED');

  eq('ORDERS opens', await openTab('orders'), 'OK');
  const ordersText = await chrome.eval(
    `(document.getElementById('main') || {}).textContent || ''`);
  ok('the website customer is on screen without anyone typing them in',
    ordersText.indexOf(smithName) !== -1, ordersText.slice(0, 300));
  artifacts.push(await chrome.screenshot('harlan-1-orders'));

  /* The order says what it wants in words, not codes. */
  ok('their time preference reads as a preference, not a promise',
    /nothing promised/i.test(ordersText), ordersText.slice(0, 400));

  /* ======================================================================
     4 — SATURDAY: CAPACITY, THE PLAN, SEND
     ====================================================================== */
  console.log('\n== 4: Harlan builds and sends Saturday ==');
  eq('the day opens', await openDay(date), 'OK');
  artifacts.push(await chrome.screenshot('harlan-2-saturday'));

  /* Put the unmeasured driver in play so the blocker is real. */
  await api('/api/operator/assign', { body: {
    order_id: others[0], driver_id: unmeasured.id, date } });
  eq('the day reopens with that assignment', await openDay(date), 'OK');

  const blockedPlan = await planOf(date);
  const blk = blockersOf(blockedPlan).find((b) => b.driver_id === unmeasured.id) || null;
  const primary4 = await primaryLabels();
  /* 5.0H.81D: the owner's rule (2026-09-12) is that the canonical truck capacity
     plans the day, so HSF never puts work on a truck it cannot answer for, and a
     day the measured trucks cover can be sent. The protection is therefore: no
     delivery rides on the unmeasured truck, and the screen says why that truck is
     idle — without blocking a day that does not depend on it. */
  const onUnmeasured = ((blockedPlan.plan && blockedPlan.plan.assignments) || [])
    .filter((a) => a.driver_id === unmeasured.id).reduce((n, a) => n + (a.stops || []).length, 0);
  const attnText = await chrome.eval(`((document.getElementById('wsAttn')||{}).textContent||'')`);
  ok('no delivery rides on a truck whose size is unknown',
    !!blk && onUnmeasured === 0 && attnText.indexOf(unmeasured.name || '') !== -1 && /RECORD TRUCK SIZE/.test(attnText),
    { blocker: blk && blk.kind, onUnmeasured, primary: primary4, attn: attnText.slice(0, 200) });
  ok('  and the reason names capacity', !!blk && blk.kind === 'TRUCK_CAPACITY_UNKNOWN',
    blockersOf(blockedPlan).map((b) => b.kind));

  /* 5.0H.81D: #saturdayBody → #wsAttn, which must carry the server's own sentence. */
  const blockerText = (await attention()).text;
  ok('the screen says it in words, not a code',
    !!blk && blockerText.indexOf(blk.what) !== -1 && /truck/i.test(blockerText),
    blockerText.slice(0, 400));
  ok('  and never shows the internal evidence code',
    !!blockerText && !/CAPACITY_EVIDENCE|TRUCK_CAPACITY_UNKNOWN/.test(blockerText));
  artifacts.push(await chrome.screenshot('harlan-3-capacity-blocker'));

  /* 5.0H.81E: NOBODY GUESSES WHAT A TRUCK HOLDS. The fix is the truck bed,
     recorded in the sheet the blocker opens; the model turns it into capacity. */
  ok('there is no capacity guess to tap', !(await chrome.eval(`!!document.querySelector('[data-act="quick-cap"]')`)));
  const opened = await chrome.eval(`(function(){
    var b = document.querySelector('#wsAttn [data-act="fix-truck"][data-id="' + ${JSON.stringify(unmeasured.id)} + '"]');
    if (!b) return 'NO_BUTTON';
    b.click();
    return 'CLICKED';
  })()`);
  eq('the blocker opens the truck', opened, 'CLICKED');
  await waitFor(`document.querySelector('#sheetBody #t_len')`, 15000);
  const savedBed = await chrome.eval(`(function(){
    function set(id, v){ var e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }
    set('t_len', '78.9'); set('t_wid', '62.5'); set('t_side', '20.8');
    document.querySelector('[data-sheet-ok]').click();
    return new Promise(function(r){ setTimeout(function(){ r('SAVED'); }, 3500); });
  })()`);
  eq('the measured bed is saved', savedBed, 'SAVED');

  const truck = await api('/api/operator/trucks');
  const theirs = (truck.data.drivers || []).find((r) => r.driver_id === unmeasured.id);
  eq('  and HSF works out what it holds from the bed',
    theirs.profile.capacity_evidence, 'MODEL_ESTIMATE');
  ok('  as a planning number nobody typed',
    !!theirs.profile.capacity_display && theirs.profile.capacity_display !== 'Not set', theirs.profile);

  /* 5.0H.81D: SUGGEST ASSIGNMENTS removed — the plan is read. It must fill the
     day with no suggest step, and the workspace must draw that plan. */
  let afterPlan = await planOf(date);
  await until(async () => {
    afterPlan = await planOf(date);
    return !blockersOf(afterPlan).some((b) => b.driver_id === unmeasured.id);
  });
  const drawn = await waitFor(`document.querySelectorAll('#wsPlan .plan-driver').length === ${routeViewOf(afterPlan).length}`, 30000);
  ok('the plan fills the day with no suggest step',
    !!afterPlan.plan && routeViewOf(afterPlan).length > 0 && drawn,
    { reason: afterPlan.reason, drivers: routeViewOf(afterPlan).length, drawn });

  ok('most of the day now has a driver', placedIds(afterPlan).length >= 8,
    { placed: placedIds(afterPlan).length, total: 11 });

  /* ANYTHING IT COULD NOT PLACE MUST EXPLAIN ITSELF, BY NAME (Part 12).

     The screen used to say "UNASSIGNED 2" in a warning colour and stop.
     5.0H.81D: the server's plan.unassigned against the "has no driver" items in
     Needs attention (the region shows five items, then points to ORDERS). */
  const unplaced = unassignedOf(afterPlan);
  await waitFor(`document.querySelectorAll('#wsAttn .attn-item').length >= ${Math.min(unplaced.length, 5)}`, 15000);
  const att4 = await attention();
  const noDriver = att4.items.filter((it) => /has no driver$/.test(it.title));
  eq('the count and the named list agree', noDriver.length, Math.min(unplaced.length, 5));
  unplaced.forEach((u, i) => {
    const it = noDriver.find((x) => x.orderIds.includes(u.order_id)) || null;
    const onScreen = i < 5;
    ok('an unplaced order names the customer',
      !!u.customer_name && (!onScreen || (!!it && it.title.indexOf(u.customer_name) !== -1)), { u, it });
    ok('  and says why in a sentence, not a code',
      !onScreen || (!!it && /[a-z]{4}\s+[a-z]{2}/i.test(it.says) && !/[A-Z_]{6,}/.test(it.says)), it && it.says);
    ok('  and carries something to press', !onScreen || (!!it && it.orderIds.includes(u.order_id)), it);
    ok('  and says what it is worth', u.revenue_cents !== undefined, u);
  });
  if (unplaced.length > 1) {
    /* 5.0H.81D: NO EQUIVALENT FOUND — the attention list keeps the server's
       order and does not sort by money. Kept on the server's list, and reported. */
    ok('  biggest money first', (unplaced[0].revenue_cents || 0) >= (unplaced[1].revenue_cents || 0),
      unplaced.map((u) => u.revenue_cents));
  }

  /* ======================================================================
     4b — AN ORDER NOBODY CAN TAKE SAYS SO (Part 12)

     Its own date, because it has to be genuinely unplaceable and the main
     Saturday above is deliberately solvable. The commonest real version of
     this: customers on the books and nobody has said they can drive yet.
     ====================================================================== */
  console.log('\n== 4b: an order with nobody to deliver it explains itself ==');
  {
    const bigId = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'orphan-' + stamp,
      customer_name: 'ZZ Orphan Big ' + stamp, phone: phone(),
      address: '9 Orphan Rd, Cumming', service: 'STACKED',
      requested_date: orphanDate, source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    const smallId = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'orphan2-' + stamp,
      customer_name: 'ZZ Orphan Small ' + stamp, phone: phone(),
      address: '10 Orphan Rd, Cumming', service: 'STACKED',
      requested_date: orphanDate, source_timestamp: new Date().toISOString(),
      items: [{ package: 'FRESHMAN', quantity: 1 }] } });
    ok('two customers are booked on a day with no drivers',
      !!bigId.data.order_id && !!smallId.data.order_id);

    const orphanBoard = await api('/api/operator/assignment-board?date=' + orphanDate);
    const list = orphanBoard.data.day.unassigned_list || [];
    eq('both are reported as needing a driver', list.length, 2);
    eq('  and the count agrees with the list',
      Number(orphanBoard.data.day.unassigned), list.length);

    for (const u of list) {
      ok('each names the customer', !!u.customer_name, u);
      ok('  and says why in plain words', /said they can drive|trained/i.test(u.why), u.why);
      ok('  with no internal code in the reason', !/[A-Z_]{6,}/.test(u.why), u.why);
      ok('  and something to press', !!u.action, u);
      ok('  and what it is worth', Number(u.amount_due_cents) > 0, u);
    }
    ok('the expensive one is listed first',
      list[0].amount_due_cents >= list[1].amount_due_cents,
      list.map((u) => u.customer_name + '=' + u.amount_due_cents));

    /* And it is on the screen, not just in the payload. */
    eq('the day opens', await openDay(orphanDate), 'OK');
    const seen = await chrome.eval(
      `(document.getElementById('wsPlan') || {}).textContent || ''`);
    const primaryO = await primaryLabels();
    /* 5.0H.81D: customer names are deliberately not drawn on the workspace.
       The equivalent: the plan region says NEED A DRIVER for exactly the
       deliveries the server has booked. */
    ok('the screen says the booked customers have nobody to deliver to them',
      /NEED A DRIVER/.test(seen) && seen.indexOf(nWords(list.length, 'delivery', 'deliveries') + ' booked') !== -1,
      seen.slice(0, 400));
    /* 5.0H.81D: the why is "nobody has said yes yet", with UPDATE AVAILABILITY as the one action. */
    /* 5.0H.81D loop 1: "nobody has said yes" is said once, by the availability region. */
    const availSeen = await chrome.eval(`(document.getElementById('wsAvail') || {}).textContent || ''`);
    ok('  and says why on the screen',
      /nobody has said yes/i.test(availSeen) && JSON.stringify(primaryO) === JSON.stringify(['UPDATE AVAILABILITY']),
      { text: availSeen.slice(0, 200), primary: primaryO });
    artifacts.push(await chrome.screenshot('harlan-5-nobody-to-deliver'));
  }

  /* ======================================================================
     5 — SEND IT, AND THE DRIVER GETS THE RIGHT WORK
     ====================================================================== */
  console.log('\n== 5: the drivers get their day ==');
  const offered = await api('/api/operator/plan?date=' + date);
  ok('a plan is offered', !!offered.data.plan, offered.data.reason);
  const sent = await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'harlan-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('Saturday is sent to the drivers', sent.status, 200);

  /* Find whichever driver got the website customer. */
  let owner = null, ownerStop = null;
  for (const d of [bowman, sawyer, unmeasured]) {
    const rt = await api('/api/driver/route/current?date=' + date, { token: d.token });
    const s = (rt.data.stops || []).find((x) => x.order_id === orderId);
    if (s) { owner = d; ownerStop = s; break; }
  }
  ok('the website customer is on a real driver\'s phone', !!owner && !!ownerStop,
    { looked_for: orderId });
  ok('  with their actual address', /412 Rigsby/.test(
    String(ownerStop.snapshot && ownerStop.snapshot.address)), ownerStop.snapshot);
  eq('  and the right amount', Number(ownerStop.snapshot.amount_due_cents), 29500);
  ok('  and the note the customer left',
    /Gate code 4417/.test(JSON.stringify(ownerStop.snapshot)), 'note missing');

  /* ======================================================================
     6 — THE DELIVERY, THE MONEY, AND A CORRECTION
     ====================================================================== */
  console.log('\n== 6: delivered, corrected, paid, reconciled ==');
  const now = () => new Date().toISOString();

  /* A correction at the door: they took two Juniors, not one. */
  const corrected = await api('/api/driver/order-correction', { token: owner.token, body: {
    route_stop_id: ownerStop.stop_id,
    items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'They took a second Junior while I was there',
    write_key: 'harlan_corr_' + stamp,
    expected_revision: ownerStop.order_revision ??
      (ownerStop.snapshot && ownerStop.snapshot.order_revision) } });
  eq('a correction at the door is accepted', corrected.status, 200);
  /* P2R: the driver PROPOSES; the money moves when a person approves it. */
  eq('  as a proposal', corrected.data && corrected.data.proposed, true);
  eq('  and until then the finalized amount has NOT moved', sql(
    `SELECT COALESCE(finalized_amount_cents, 0) FROM route_stops WHERE id='${ownerStop.stop_id}'`) === '59000', false);
  const approvedCorr = await api('/api/operator/correction-proposals', { method: 'POST',
    body: { proposal_id: corrected.data.proposal_id, decision: 'APPROVE' } });
  eq('Harlan approves it', approvedCorr.data && approvedCorr.data.status, 'APPROVED');
  eq('  and the finalized amount follows it', sql(
    `SELECT finalized_amount_cents FROM route_stops WHERE id='${ownerStop.stop_id}'`),
    '59000');

  /* Cash, in full, for the corrected amount. */
  await api('/api/driver/events', { token: owner.token, body: { events: [{
    event_id: 'harlan_pay_' + stamp, route_stop_id: ownerStop.stop_id,
    event_type: 'PAYMENT', client_created_at: now(),
    payload: { method: 'CASH', verified_amount_cents: 59000, tip_cents: 1000 } }] } });
  await api('/api/driver/events', { token: owner.token, body: { events: [{
    event_id: 'harlan_done_' + stamp, route_stop_id: ownerStop.stop_id,
    event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });

  const money = await api('/api/operator/money-by-driver?date=' + date);
  const card = (money.data.drivers || []).find((d) => d.driver_id === owner.id);
  ok('the money screen has that driver', !!card);
  ok('  counting the corrected amount, not the booked one',
    Number(card.collected_cents) >= 59000,
    { collected: card.collected_cents });
  eq('  the tip is the driver\'s and counted separately',
    Number(card.tips_cents), 1000);
  eq('  and every outstanding penny has a name on it',
    Number(card.outstanding_unattributed_cents), 0);

  eq('the ledger records the corrected sale', sql(
    `SELECT amount_cents FROM revenue_entries
      WHERE source_type='APP_DELIVERY' AND source_ref='stop:${ownerStop.stop_id}'`),
    '59000');

  artifacts.push(await chrome.screenshot('harlan-4-money'));

  /* ======================================================================
     7 — A CANCELLATION STILL BEHAVES
     ====================================================================== */
  console.log('\n== 7: a cancellation on a sent day ==');
  const rtOwner = await api('/api/driver/route/current?date=' + date, { token: owner.token });
  const victim = (rtOwner.data.stops || []).find((s) => s.order_id !== orderId);
  if (victim) {
    await api('/api/operator/orders/' + victim.order_id, { method: 'PATCH', body: {
      order_status: 'CANCELED', correction_reason: 'Customer called it off' } });
    const after = await api('/api/driver/route/current?date=' + date, { token: owner.token });
    ok('the cancelled customer drops off the driver\'s phone',
      !(after.data.stops || []).some((s) => s.order_id === victim.order_id));
    const stale = await api('/api/driver/events', { token: owner.token, body: { events: [{
      event_id: 'harlan_stale_' + stamp, route_stop_id: victim.stop_id,
      event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
    const verdict = ((stale.data && stale.data.results) || [])[0] || {};
    eq('  and a stale phone cannot deliver to them', verdict.code, 'STOP_CANCELED');
    eq('  told not to keep trying', verdict.retry, false);
  } else {
    ok('a second stop existed to cancel', false, 'no second stop on this route');
  }
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.filter(Boolean).join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
