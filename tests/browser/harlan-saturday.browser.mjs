/* Pass 5.0H.23, Parts 6/9/10 — one realistic Saturday, end to end.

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

     npx wrangler pages dev --port 8788
     node tests/browser/harlan-saturday.browser.mjs */

import { Chrome } from './_chrome.mjs';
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
  ? execFileSync('sqlite3', [DB_FILE, q], { encoding: 'utf8' }).trim() : null;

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

const stamp = Date.now();
const RUN = (((stamp % 100000) * 7919) % 4000);
const date = new Date(stamp + 86400000 * (5900 + 16 * RUN)).toISOString().slice(0, 10);
let phoneSeq = 0;
const phone = () => '(555) 2' + String(10 + (++phoneSeq)).slice(-2) + '-' + String(stamp).slice(-4);

const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
   be needed: Today has to load before its stage card exists. */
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
  await wait(4500);
  return set;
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
     4 — SATURDAY: CAPACITY, SUGGEST, SEND
     ====================================================================== */
  console.log('\n== 4: Harlan builds and sends Saturday ==');
  eq('the day opens', await openDay(date), 'OK');
  artifacts.push(await chrome.screenshot('harlan-2-saturday'));

  /* Put the unmeasured driver in play so the blocker is real. */
  await api('/api/operator/assign', { body: {
    order_id: others[0], driver_id: unmeasured.id, date } });
  eq('the day reopens with that assignment', await openDay(date), 'OK');

  const blockedBoard = await api('/api/operator/assignment-board?date=' + date);
  ok('the day cannot be sent while a truck is unmeasured',
    blockedBoard.data.day.can_approve === false, blockedBoard.data.day.can_approve);
  ok('  and the reason names capacity',
    (blockedBoard.data.day.needs_capacity || []).length > 0,
    (blockedBoard.data.day.blocker_list || []).map((b) => b.kind));

  const blockerText = await chrome.eval(
    `(document.getElementById('saturdayBody') || {}).textContent || ''`);
  ok('the screen says it in words, not a code',
    /don.t know what this truck can carry|need capacity/i.test(blockerText),
    blockerText.slice(0, 400));
  ok('  and never shows the internal evidence code',
    !/CAPACITY_EVIDENCE/.test(blockerText));
  artifacts.push(await chrome.screenshot('harlan-3-capacity-blocker'));

  /* ONE TAP: what Harlan already knows. */
  const tapped = await chrome.eval(`(function(){
    var b = document.querySelector('#saturdayBody [data-act="quick-cap"][data-driver="' +
      ${JSON.stringify(unmeasured.id)} + '"][data-juniors="2"]');
    if (!b) return 'NO_BUTTON';
    b.click();
    return new Promise(function(r){ setTimeout(function(){ r('CLICKED'); }, 3500); });
  })()`);
  eq('one tap records what he knows the truck holds', tapped, 'CLICKED');

  const truck = await api('/api/operator/trucks');
  const theirs = (truck.data.drivers || []).find((r) => r.driver_id === unmeasured.id);
  eq('  stored as his estimate, not as a measurement',
    theirs.profile.capacity_evidence, 'ESTIMATED');
  eq('  at the number he tapped', Number(theirs.profile.capacity_juniors), 2);

  /* SUGGEST fills the rest of the day. */
  const suggested = await api('/api/operator/suggest-assignments', {
    body: { date, apply: true } });
  ok('SUGGEST places the day', suggested.status === 200, suggested.data && suggested.data.error);

  const afterSuggest = await api('/api/operator/assignment-board?date=' + date);
  const placed = (afterSuggest.data.orders || []).filter((c) => c.state !== 'UNASSIGNED').length;
  ok('most of the day now has a driver', placed >= 8,
    { placed, total: (afterSuggest.data.orders || []).length });

  /* ANYTHING IT COULD NOT PLACE MUST EXPLAIN ITSELF, BY NAME (Part 12).

     The screen used to say "UNASSIGNED 2" in a warning colour and stop. */
  const unplaced = afterSuggest.data.day.unassigned_list || [];
  eq('the count and the named list agree',
    unplaced.length, Number(afterSuggest.data.day.unassigned || 0));
  for (const u of unplaced) {
    ok('an unplaced order names the customer', !!u.customer_name, u);
    ok('  and says why in a sentence, not a code',
      !!u.why && /[a-z]{4}\s+[a-z]{2}/i.test(u.why) && !/[A-Z_]{6,}/.test(u.why), u.why);
    ok('  and carries something to press', !!u.action || !!u.driver_id, u);
    ok('  and says what it is worth', u.amount_due_cents !== undefined, u);
  }
  if (unplaced.length > 1) {
    ok('  biggest money first', unplaced[0].amount_due_cents >= unplaced[1].amount_due_cents,
      unplaced.map((u) => u.amount_due_cents));
  }

  /* ======================================================================
     4b — AN ORDER NOBODY CAN TAKE SAYS SO, BY NAME (Part 12)

     Its own date, because it has to be genuinely unplaceable and the main
     Saturday above is deliberately solvable. The commonest real version of
     this: customers on the books and nobody has said they can drive yet.
     ====================================================================== */
  console.log('\n== 4b: an order with nobody to deliver it explains itself ==');
  {
    const orphanDate = new Date(stamp + 86400000 * (5930 + 16 * RUN))
      .toISOString().slice(0, 10);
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
      `(document.getElementById('saturdayBody') || {}).textContent || ''`);
    ok('the screen names the customer with nobody to deliver to them',
      seen.indexOf('ZZ Orphan Big') !== -1, seen.slice(0, 400));
    ok('  and says why on the screen',
      /said they can drive|trained/i.test(seen), seen.slice(0, 400));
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
