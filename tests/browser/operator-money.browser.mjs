/* Pass 5.0H.21 — the MONEY screen, driven in a real browser.

   Two defects this holds closed, both found by following the wiring from the
   endpoint to the button rather than by testing the endpoint alone:

     THREE DEAD BUTTONS. `route_stop_id` was selected by money-by-driver's query
     and then left off every list entry, so MARK UNPAID / RESOLVE, I SEE THE
     PAYMENT and CONFIRM THE CORRECT AMOUNT rendered with an empty `data-stop`.
     The endpoint passed its tests the whole time.

     A PART PAYMENT WITH NOBODY'S NAME ON IT. A customer who paid some of the
     bill was in none of the card's lists — not unpaid, not awaiting
     verification, not a mismatch — so the card showed outstanding money and
     named nobody to call, on the screen whose entire purpose is working out who
     to call.

   Nothing here calls the money endpoints to check them. It opens the real
   MONEY screen, reads what is on it, and clicks a real button.

     node tests/browser/operator-money.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

/* The database the server writes, read directly. The capped `recent` and
   `needs_action` lists are the wrong judge for one specific row — the first
   version of this looked there, matched a PREVIOUS run's non-payer by name, and
   reported that row's status as this run's result. */
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => DB_FILE
  ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim() : null;

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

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
/* A DATE THIS RUN OWNS.

   The Operator app is a closed IIFE with no global, so its renderer cannot be
   called directly — but it does not need to be. `state.routeDate` is persisted
   in the app's own `hsfOperatorUi_v1` local-storage record and restored on
   boot, so seeding that record before the page loads is using the app's own
   state store, the same way the Driver suites seed the device token. The MONEY
   tab is then clicked for real and reads the real screen.

   The alternative — next Saturday, which is what the app opens on by default —
   was tried and is unusable: that date is shared with the seed and with every
   previous run, so each run left an approved day the next run could not
   re-approve, and the fixture's own customers were handed to other drivers. */
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
const date = new Date(stamp + 86400000 * (4300 + 16 * RUN_BLOCK)).toISOString().slice(0, 10);
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Money UI ' + stamp, phone: '(555) 833-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    capacity_evidence: 'OBSERVED', capacity_juniors: 12,
    evidence_note: 'Money UI fixture. Not a real measurement.' } });
  /* THIS FIXTURE HAS TO OWN THE DAY.

     The date is the one the app opens on, which is shared with the seed and
     with anything else that ran today. If another driver is available the
     planner may hand these two customers to them, and the card under test is
     then somebody else's — which is exactly how the first run of this test read
     a route with zero stops and looked like a product bug.

     So every other driver is marked unavailable for this date first. That is a
     fixture action through the real availability endpoint, not a database
     edit, and it is scoped to one date. */
  const roster = await api('/api/operator/drivers');
  for (const other of (roster.data.drivers || [])) {
    if (other.id === driverId) continue;
    await api('/api/operator/availability', { body: {
      date, driver_id: other.id, response: 'NO' } });
  }
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const std = (await api('/api/operator/standards')).data.standards.inputs;
  const jun = Math.round(Number(std.JUNIOR.price) * 100);

  /* Two customers: one pays part in cash, one does not pay at all. */
  const mk = async (label) => {
    const o = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'uimoney-' + stamp + '-' + label,
      customer_name: 'ZZ Money ' + label + ' ' + stamp,
      phone: '(555) 834-' + String(stamp).slice(-4),
      address: label + ' Money Way', service: 'STACKED', requested_date: date,
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await api('/api/operator/assign', { body: {
      order_id: o.data.order_id, driver_id: driverId, date } });
    return o.data.order_id;
  };
  const partId = await mk('Part');
  const unpaidId = await mk('Nonpayer');

  const offered = await api('/api/operator/plan?date=' + date);
  ok('the server offers a plan — this test cannot run without one', !!offered.data.plan,
    offered.data.reason);
  await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'uimoney-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const rt = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  const stops = rt.data.stops || [];
  const partStop = stops.find((s) => s.order_id === partId);
  const unpaidStop = stops.find((s) => s.order_id === unpaidId);
  ok('both customers are on this driver\'s day', !!partStop && !!unpaidStop,
    { stops: stops.length, looked_for: [partId, unpaidId],
      found: stops.map((s) => s.order_id) });
  if (!partStop || !unpaidStop) {
    console.log('\n---------------------------------------------');
    console.log('PASSED ' + passes + '   FAILED ' + failures);
    await chrome.close();
    process.exit(1);
  }

  const now = () => new Date().toISOString();
  /* $50 of a Junior, in cash. */
  await api('/api/driver/events', { token: driverToken, body: { events: [{
    event_id: 'uim_part_' + stamp, route_stop_id: partStop.stop_id, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'CASH', verified_amount_cents: 5000 } }] } });
  /* And one who did not pay. */
  await api('/api/driver/events', { token: driverToken, body: { events: [{
    event_id: 'uim_unpaid_' + stamp, route_stop_id: unpaidStop.stop_id, event_type: 'PAYMENT',
    client_created_at: now(), payload: { method: 'UNPAID' } }] } });
  for (const s of [partStop, unpaidStop]) {
    await api('/api/driver/events', { token: driverToken, body: { events: [{
      event_id: 'uim_done_' + s.stop_id, route_stop_id: s.stop_id,
      event_type: 'COMPLETE', client_created_at: now(), payload: {} }] } });
  }

  /* ---- the real Operator app ---- */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  /* The date this run owns, written where the app itself keeps it, before the
     app boots and reads it. */
  await chrome.eval(`(function(){
    localStorage.setItem('hsfOperatorUi_v1', JSON.stringify(
      { screen: 'money', routeDate: ${JSON.stringify(date)} }));
    return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Money Test ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* MONEY, for this day. The screen defaults to today, so it is pointed at the
     fixture's date the way the app's own date filter does. */
  /* The real MONEY tab. There is no hash routing in this app — screens switch
     on a tab click — so setting a hash does nothing, which is how the first
     version of this test read an empty screen and looked like a product bug. */
  const tabbed = await chrome.eval(`(function(){
    var tab = document.querySelector('#tabs [data-screen="money"]');
    if (!tab) return 'NO_TAB';
    tab.click();
    return 'clicked';
  })()`);
  eq('the MONEY tab exists and is clickable', tabbed, 'clicked');
  await wait(4500);

  const card = JSON.parse(await chrome.eval(`(function(){
    var host = document.getElementById('driverMoneyBody');
    return JSON.stringify({ present: !!host,
      /* textContent, not innerText: a collapsed <details> is excluded from
         innerText and this screen collapses what is already fine. */
      text: host ? (host.textContent || '') : '' });
  })()`));

  if (ok('the per-driver money card is on the screen',
      card.present && /ZZ Money UI/.test(card.text), card.text.slice(0, 300))) {
    artifacts.push(await chrome.screenshot('money-driver-card'));

    /* THE PART PAYMENT IS NAMED. */
    ok('the part-paying customer is named on the screen',
      /ZZ Money Part/.test(card.text), card.text.slice(0, 500));
    ok('  with what they still owe stated',
      /still owed|paid \$50\.00 of/i.test(card.text), card.text.slice(0, 500));

    /* THE NON-PAYER IS IN THE CHASE LIST, not "confirm it in the account". */
    ok('the customer who did not pay is named',
      /ZZ Money Nonpayer/.test(card.text), card.text.slice(0, 500));
    ok('  described as reported UNPAID, not as an unconfirmed transfer',
      /reported UNPAID/i.test(card.text) &&
      !/Nonpayer[^\n]*not yet confirmed in the account/i.test(card.text),
      card.text.slice(0, 600));

    /* THE BUTTONS HAVE SOMETHING TO ACT ON. */
    const buttons = JSON.parse(await chrome.eval(`(function(){
      var host = document.getElementById('driverMoneyBody');
      var btns = Array.prototype.slice.call(
        host.querySelectorAll('[data-act="money"]'));
      return JSON.stringify(btns.map(function(b){
        return { money: b.getAttribute('data-money'),
                 stop: b.getAttribute('data-stop') || '' }; }));
    })()`));
    ok('the card renders action buttons', buttons.length > 0, buttons.length);
    ok('  and EVERY ONE names a stop to act on',
      buttons.every((b) => b.stop && b.stop.length > 3),
      buttons.filter((b) => !b.stop || b.stop.length <= 3));
    ok('  each naming a stop from this day',
      buttons.every((b) => [partStop.stop_id, unpaidStop.stop_id].indexOf(b.stop) !== -1),
      buttons.map((b) => b.stop));

    /* ---- CLICK RESOLVE FOR REAL, AND WRITE IT OFF ----

       The first version of this assertion compared the card against `{}`, which
       is true whether the click did nothing or fabricated a full payment — the
       precise class of assertion this pass has been removing. It now records
       the card BEFORE, drives the real sheet, and asserts the specific numbers
       that must and must not change. */
    const before = await api('/api/operator/money-by-driver?date=' + date);
    const beforeCard = (before.data.drivers || []).find((d) => d.driver_id === driverId);
    const outstandingBefore = Number(beforeCard.outstanding_cents);
    const collectedBefore = Number(beforeCard.collected_cents);
    ok('before the click, the non-payer still owes', outstandingBefore > 0, beforeCard.summary);

    const target = buttons.find((b) => b.stop === unpaidStop.stop_id);
    ok('there is a button for the customer who did not pay', !!target, buttons);
    await chrome.eval(`(function(){
      var b = document.querySelector('#driverMoneyBody [data-act="money"][data-stop="' +
        ${JSON.stringify(target ? target.stop : '')} + '"]');
      if (b) b.click();
      return new Promise(function(r){ setTimeout(function(){ r(1); }, 1500); });
    })()`);

    /* THE SHEET MUST ASK. A single tap used to mark the customer paid in full. */
    const asked = JSON.parse(await chrome.eval(`(function(){
      return JSON.stringify({
        sheet: !!document.querySelector('#sheetBody'),
        paid: !!document.getElementById('unpaidGot'),
        off: !!document.getElementById('unpaidOff'),
        text: (document.querySelector('#sheetBody')
          ? document.querySelector('#sheetBody').textContent : '') });
    })()`));
    ok('resolving asks what actually happened instead of assuming',
      asked.sheet && asked.paid && asked.off, asked);
    artifacts.push(await chrome.screenshot('money-resolve-asks'));

    /* Saving without choosing must be refused — otherwise the sheet is
       decoration over the same silent assumption. */
    await chrome.eval(`(function(){
      var ok = document.querySelector('[data-sheet-ok]');
      if (ok) ok.click();
      return new Promise(function(r){ setTimeout(function(){ r(1); }, 1200); });
    })()`);
    const stillOpen = await chrome.eval(
      `!!document.querySelector('#sheetBody') && !!document.getElementById('unpaidGot')`);
    ok('  and refuses to save until one is chosen', stillOpen === true, stillOpen);

    /* WRITE IT OFF: the debt is recognised as nothing, not as paid. */
    const saved = JSON.parse(await chrome.eval(`(function(){
      document.getElementById('unpaidOff').click();
      return new Promise(function(r){ setTimeout(function(){
        var okBtn = document.querySelector('[data-sheet-ok]');
        var okCount = document.querySelectorAll('[data-sheet-ok]').length;
        if (okBtn) okBtn.click();
        setTimeout(function(){
          r(JSON.stringify({
            ok_buttons: okCount,
            sheet_still_open: !!document.querySelector('#sheetBody'),
            toast: (document.getElementById('toast') || {}).textContent || '',
            sheet_text: (document.querySelector('#sheetBody')
              ? document.querySelector('#sheetBody').textContent : '').slice(0, 200)
          }));
        }, 3500);
      }, 700); });
    })()`));
    ok('the write-off sheet saved and closed', !saved.sheet_still_open, saved);
    artifacts.push(await chrome.screenshot('money-after-click'));

    /* ---- THE SERVER IS THE JUDGE, ON SPECIFIC NUMBERS ---- */
    const after = await api('/api/operator/money-by-driver?date=' + date);
    const mine = (after.data.drivers || []).find((d) => d.driver_id === driverId);
    ok('the driver still has a card', !!mine);
    eq('writing it off recognised NO money',
      Number(mine.collected_cents), collectedBefore);
    ok('  so the deliveries are still worth what they were worth',
      Number(mine.expected_cents) === Number(beforeCard.expected_cents),
      { before: beforeCard.expected_cents, after: mine.expected_cents });
    ok('  and it was NOT booked as paid in full',
      Number(mine.collected_cents) < Number(mine.expected_cents),
      { collected: mine.collected_cents, expected: mine.expected_cents });

    /* And the ledger — the place the old behaviour overstated revenue. */
    /* NO `if`. Conditioning the assertion on finding the row meant a missing or
       deleted ledger line made the test pass while asserting nothing — the
       class of weakness this whole pass has been removing, in my own test. */
    ok('the suite can read the database the server writes', !!DB_FILE, D1_ROOT);
    const ref = 'stop:' + unpaidStop.stop_id;
    const ledger = sql(
      `SELECT status || '|' || amount_cents || '|' || received_cents ||
              '|' || COALESCE(difference_class,'')
         FROM revenue_entries WHERE source_type='APP_DELIVERY' AND source_ref='${ref}'`);
    ok('the delivery has a ledger line', !!ledger, { ref });
    const [status, amountC, receivedC, diffClass] = String(ledger).split('|');
    ok('  recording the delivery at what it was worth', Number(amountC) > 0, ledger);
    eq('  and NOTHING as received, because nothing arrived', Number(receivedC), 0);
    eq('  settled as a decision rather than left in the chase queue', status, 'ADJUSTED');
    ok('  with the difference classified, so it leaves the chase queues',
      diffClass === 'OTHER', diffClass);

    const rev = await api('/api/operator/revenue');
    ok('  and it is not in NEEDS ACTION any more',
      !(rev.data.needs_action || []).some(
        (r) => String(r.customer_name || '') === 'ZZ Money Nonpayer ' + stamp),
      { looked_for: 'ZZ Money Nonpayer ' + stamp });

    ok('the screen still accounts for every outstanding penny',
      Number(mine.outstanding_unattributed_cents) === 0,
      { outstanding: mine.outstanding_cents,
        unattributed: mine.outstanding_unattributed_cents });
  }
  /* THE HEADLINE MAY NEVER CONTRADICT THE LIST UNDER IT (5.0H.52).
   *
   * A screenshot caught "ALL THE MONEY IS IN — every delivery that has been
   * made has been paid for" sitting directly above "NEEDS ACTION: Tomas Reyn
   * $295.00 UNPAID". Both numbers were true of different scopes — the headline
   * of a year, the list of all time — and the effect was the app telling the
   * owner not to chase money it was simultaneously saying he was owed. */
  {
    const seen = await chrome.eval(`(function(){
      var m = document.getElementById('main');
      var t = m ? m.innerText : '';
      return JSON.stringify({
        claimsAllIn: /All the money is in/i.test(t),
        unpaidRows: document.querySelectorAll('[data-money="UNPAID_RECORDED"]').length,
        head: t.slice(0, 120)
      });
    })()`);
    const m = JSON.parse(String(seen));
    ok('the headline never says the money is in while something is not',
       !(m.claimsAllIn && m.unpaidRows > 0), m);
  }
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
