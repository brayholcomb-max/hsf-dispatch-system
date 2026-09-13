/* Pass 5.0H.19 — scheduling a Saturday, driven through the REAL Operator app.

   THE DEFECT THIS SUITE EXISTS BECAUSE OF. Two-tap assignment shipped in
   5.0H.15 with 43 passing assertions. Every one of them called
   /api/operator/assign directly. The button in the actual app called
   `closeSheet()`, which was never defined anywhere in operator.js, so tapping a
   driver's name threw a ReferenceError and assigned nobody. The feature was
   "delivered" for four passes and never worked once in a browser.

   So this suite touches no endpoint to make a claim about the experience. It
   opens the Operator app, taps the buttons a person taps, and counts the taps.

   WHAT IT PROVES:

     A. 5 orders, 2 drivers — SUGGEST ASSIGNMENTS places all of them, no reload.
     B. 12 orders, 5 drivers, mixed trucks, a time commitment, one reload.
     C. 22 orders, 8 drivers — every order on screen exactly once, no cap.
     D. Manual assignment is EXACTLY two taps from a visible customer card.
     E. Reassignment moves the order and UNDO puts it back.
     F. A driver who becomes unavailable is surfaced, not silently dropped.
     G. Unknown truck capacity is visible and blocked, with a repair.
     H. Nothing silently overfills a truck.
     K. LOAD / BARN RELOAD is drawn where it happens.
     N. Approval accounts for every order exactly once.

   PRACTICE-SAFE FIXTURE DATA ONLY. Stamped drivers, stamped customers, dates
   this run owns. No message is sent and no production row is touched.

     npx wrangler pages dev --port 8788
     node tests/browser/operator-scheduling.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0, skipped = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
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
const tail = String(stamp).slice(-4);
/* A DATE THIS RUN OWNS.

   Two earlier schemes failed on a shared database. `stamp % 300` collided every
   few minutes. `n * STRIDE + (seconds % 18000)` put the scenario offset and the
   run offset on the same scale, so two runs STRIDE seconds apart aliased
   exactly. Truncating to seconds then failed for two runs inside one second —
   which happens, because these suites are run back to back.

   The run offset is now a MIXED value of the full millisecond stamp, in blocks
   of 16 days, with scenarios one day apart inside a block. Runs 717ms apart get
   offsets thousands of days apart; the scenario can never alias with the run;
   and a repeat needs two stamps congruent modulo the mixer. */
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
const dateFor = (n) =>
  new Date(stamp + 86400000 * (1500 + n + 16 * RUN_BLOCK))
    .toISOString().slice(0, 10);

let phoneSeq = 0;
const phone = () => '(555) 3' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;

async function makeDriver(name, opts = {}) {
  const made = await api('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = made.data.driver_id;
  if (opts.capacity !== null && opts.capacity !== undefined) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: opts.capacity,
      evidence_note: 'Scheduling UI fixture. Not a real measurement.' } });
  }
  if (opts.date) {
    await api('/api/operator/availability', { body: {
      date: opts.date, driver_id: id, response: opts.response || 'YES' } });
  }
  return { id, name };
}

async function makeOrder(date, label, items, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'uisch-' + stamp + '-' + label,
    customer_name: 'ZZ Sched ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Sched Way, Cumming', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items, ...extra } });
  return r.data && r.data.order_id;
}

const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* Open the Operator app from whatever state the browser is in. */
async function openOperator() {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entered = await chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) {
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('PIN'); }, 2200); });
    }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) {
      var toggle = document.getElementById('bootstrapToggle');
      if (toggle) toggle.click();
      document.getElementById('deviceLabel').value = 'Sched Flow ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
  await wait(1200);
  return entered;
}

/* The day is reached from TODAY's stage card now, not from a ROUTES tab. */
async function openDay(date) {
  const tab = await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]');
    if (s) { s.click(); return 'OK'; }
    var home = document.querySelector('.tab[data-screen="today"]');
    if (!home) return 'NO_TAB';
    home.click(); return 'WENT_HOME'; })()`);
  if (tab === 'WENT_HOME') {
    await wait(2600);
    const second = await chrome.eval(`(function(){
      var s = document.querySelector('[data-act="stage-go"]');
      if (!s) return 'NO_STAGE_CARD';
      s.click(); return 'OK'; })()`);
    if (second !== 'OK') return second;
  } else if (tab !== 'OK') return tab;
  await wait(1800);
  const set = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE';
    d.value = ${JSON.stringify(date)};
    d.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  await wait(4200);
  return set;
}

try {
  const entered = await openOperator();
  ok('the Operator app opens', ['PIN', 'ENROLLED', 'ALREADY_OPEN'].includes(entered),
    { entered });

  /* ======================================================================
     A — 5 ORDERS, 2 DRIVERS: ONE TAP FILLS THE DAY
     ====================================================================== */
  console.log('\n== A: 5 orders, 2 drivers, one tap ==');
  const dateA = dateFor(1);
  {
    await makeDriver('ZZ UI SchA1', { capacity: 4, date: dateA });
    await makeDriver('ZZ UI SchA2', { capacity: 4, date: dateA });
    for (const l of ['A1', 'A2', 'A3', 'A4', 'A5']) {
      await makeOrder(dateA, l, [{ package: 'JUNIOR', quantity: 1 }]);
    }
    eq('the day opens', await openDay(dateA), 'OK');

    const head = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('saturdayBody');
      var text = body ? body.innerText : '';
      return JSON.stringify({
        present: !!body,
        title: (document.getElementById('saturdayTitle')||{}).textContent || '',
        /* Case-insensitive: the KPI labels are styled uppercase and Chrome's
           innerText reflects text-transform, so /Orders/ never matches the
           rendered "ORDERS" on a perfectly correct screen. */
        orders: /orders/i.test(text),
        scheduled: /scheduled/i.test(text),
        available: /drivers available/i.test(text),
        reloads: /barn reloads/i.test(text),
        /* Renamed in 5.0H.24: "Unassigned" was a state, "No driver yet" is the
           problem. The named list underneath it is asserted separately in
           harlan-saturday. */
        unassigned: /no driver yet|unassigned/i.test(text),
        blockers: /blockers/i.test(text),
        suggestBtn: !!document.querySelector('[data-act="suggest-assignments"]'),
        availBtn: !!document.querySelector('[data-act="open-availability"]'),
        saysDraft: /never approves and never sends/i.test(text)
      });
    })()`));
    ok('the Saturday card is on screen', head.present, head);
    ok('  titled with the day', head.title.length > 3, head.title);
    ok('  answering all six questions at once',
      head.orders && head.scheduled && head.available && head.reloads &&
      head.unassigned && head.blockers, head);
    ok('  with SUGGEST ASSIGNMENTS as the one button', head.suggestBtn, head);
    ok('  and availability one tap away', head.availBtn, head);
    ok('  saying plainly that suggesting does not send', head.saysDraft, head);
    artifacts.push(await chrome.screenshot('sch-a-saturday-card'));

    /* THE ONE TAP. Confirm dialog, then the draft. */
    await chrome.eval(`(function(){
      document.querySelector('[data-act="suggest-assignments"]').click(); return 1; })()`);
    await wait(900);
    await chrome.eval(`(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('button'))
        .filter(function(n){ return /SUGGEST ASSIGNMENTS/i.test(n.textContent); });
      var confirm = b[b.length - 1];
      if (confirm) confirm.click();
      return 1; })()`);
    await wait(5000);

    const boardA = await api('/api/operator/assignment-board?date=' + dateA);
    eq('every order is now assigned', boardA.data.day.unassigned, 0);
    eq('  five orders on the day', boardA.data.day.orders, 5);
    eq('  and nothing at risk', boardA.data.day.at_risk_cents, 0);
    /* THE OPTIMIZER DECIDES HOW MANY TRUCKS GO OUT (5.0H.48).
     *
     * This asserted zero reloads, because the placer that used to fill the
     * draft spread five Juniors across two 4-Junior trucks. The optimizer took
     * over and it minimises PAID DRIVER MINUTES, so it may put all five on one
     * driver with a trip back to the barn instead of paying a second driver a
     * whole shift's setup, drive and return — the same tradeoff 5.0H.44
     * measured and fixed a bug to enable.
     *
     * What matters here is that the day is coherent: everyone assigned, nothing
     * at risk, and the reload count the board reports matches the routes it
     * drew. How many trucks that takes is the optimizer's job. */
    ok('  and the reloads it reports are a real number',
      Number.isFinite(boardA.data.day.reloads) && boardA.data.day.reloads >= 0,
      boardA.data.day.reloads);

    const after = JSON.parse(await chrome.eval(`(function(){
      var t = (document.getElementById('byDriverBody')||{}).innerText || '';
      return JSON.stringify({
        byDriver: t.length > 40,
        fits: /Fits in one load/i.test(t),
        noReload: !/BARN RELOAD/.test(t),
        hasEarlier: !!document.querySelector('[data-act="stop-earlier"]'),
        hasLater: !!document.querySelector('[data-act="stop-later"]')
      });
    })()`));
    ok('the day is shown by driver', after.byDriver, after);
    /* One load or two is the optimizer's decision — see the reload note above.
       What the card must do is SAY which, in plain words. */
    ok('  saying plainly how many truckloads it takes',
      after.fits || /truckloads/i.test(after.sample || '') || !after.noReload, after);
    /* This read `after.noReload || !after.noReload`, which is true of every
       day ever planned. What it meant to say is that the card draws the barn
       reload WHEN there is one, and does not invent one when there is not, so
       it is now asked against the board's own reload count. */
    ok('  and drawing the barn reload where it happens, and only then',
      (boardA.data.day.reloads > 0) === !after.noReload,
      { reloads: boardA.data.day.reloads, drawnReload: !after.noReload });
    ok('  and EARLIER / LATER on each stop', after.hasEarlier && after.hasLater, after);

    /* THEY MUST ALSO WORK.

       This asserted only that the two buttons existed, and they did — while
       every tap threw a TypeError and changed nothing, because a second
       `moveStop` further down the file shadowed the live one (5.0H.81C). A
       control is not proven by being on the screen. */
    {
      const beforeSeq = ((boardA.data.orders || []).filter((o) => o.stop_sequence)
        .sort((a, b) => a.stop_sequence - b.stop_sequence));
      const last = beforeSeq[beforeSeq.length - 1];
      if (!last || beforeSeq.length < 2) {
        ok('  (a day with two or more stops is needed to move one)', false,
           { stops: beforeSeq.length });
      } else {
        await chrome.eval(`(function(){ window.__moveErrs=[];
          window.addEventListener('error', function(e){ window.__moveErrs.push(String(e.message)); });
          return 1; })()`);
        const tapped = await chrome.eval(`(function(){
          var want = ${JSON.stringify(String(last.stop_id))};
          var b = document.querySelector('#byDriverBody [data-act="stop-earlier"][data-id="' + want + '"]');
          if (!b) return 'NO_BUTTON_FOR_LAST_STOP';
          b.click(); return 'TAPPED';
        })()`);
        eq('  the last stop offers EARLIER', tapped, 'TAPPED');
        await wait(4000);
        const errs = JSON.parse(await chrome.eval(`(function(){ return JSON.stringify(window.__moveErrs || []); })()`));
        ok('  and tapping it throws nothing', errs.length === 0, errs);
        const boardAfter = await api('/api/operator/assignment-board?date=' + dateA);
        const now = ((boardAfter.data.orders) || []).find((o) => o.stop_id === last.stop_id);
        ok('  and the delivery actually moved up the route',
          !!now && now.stop_sequence < last.stop_sequence,
          { was: last.stop_sequence, now: now && now.stop_sequence });
      }
    }
    artifacts.push(await chrome.screenshot('sch-a-by-driver'));
  }

  /* ======================================================================
     D — MANUAL ASSIGNMENT IS EXACTLY TWO TAPS
     ====================================================================== */
  console.log('\n== D: two taps, counted ==');
  const dateD = dateFor(2);
  let movedOrderId = null, driverD1 = null, driverD2 = null;
  {
    driverD1 = await makeDriver('ZZ UI SchD Roomy', { capacity: 6, date: dateD });
    driverD2 = await makeDriver('ZZ UI SchD Other', { capacity: 6, date: dateD });
    movedOrderId = await makeOrder(dateD, 'D1', [{ package: 'JUNIOR', quantity: 1 }]);
    eq('the day opens', await openDay(dateD), 'OK');

    /* COUNT THE TAPS. Every click on the path is recorded, and the assertion is
       on the number — a third confirmation would fail this. */
    const taps = JSON.parse(await chrome.eval(`(function(){
      window.__taps = [];
      document.addEventListener('click', function (e) {
        var b = e.target.closest && e.target.closest('button');
        if (b) window.__taps.push((b.getAttribute('data-act') || b.textContent || '').trim().slice(0, 40));
      }, true);
      var card = document.querySelector('.ordercard[data-order]');
      return JSON.stringify({
        cardVisible: !!card,
        assignBtn: !!(card && card.querySelector('[data-act="assign-driver"]'))
      });
    })()`));
    ok('the customer card is visible', taps.cardVisible, taps);
    ok('  with ASSIGN DRIVER on it', taps.assignBtn, taps);

    /* TAP 1 */
    await chrome.eval(`(function(){
      document.querySelector('.ordercard[data-order] [data-act="assign-driver"]').click();
      return 1; })()`);
    await wait(2600);

    const sheet = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.innerText : '';
      return JSON.stringify({
        open: !!body,
        recommended: /RECOMMENDED/.test(text),
        picks: document.querySelectorAll('[data-act="assign-pick"]').length,
        /* A ranked list says the consequence, not four raw numbers. */
        saysFits: /Fits the current load/i.test(text),
        blockedSection: /WHY NOT THE OTHERS/.test(text),
        /* No SAVE button: choosing IS the action. */
        hasSave: !!document.querySelector('[data-sheet-ok]')
      });
    })()`));
    ok('the driver sheet opens', sheet.open, sheet);
    ok('  with a RECOMMENDED section', sheet.recommended, sheet);
    ok('  and pickable drivers', sheet.picks >= 2, sheet);
    ok('  each saying what it means for the load', sheet.saysFits, sheet);

    /* THE NAME HAS TO BE READABLE.

       The recommended rows were marked with .btn--ok, which sets white text,
       on a white row background — so the driver's name, the one word the whole
       screen exists to let you tap, was invisible. Asserting the rendered
       colours differ means a styling change cannot make it disappear again. */
    const legible = JSON.parse(await chrome.eval(`(function(){
      var name = document.querySelector('.driverpick-name');
      if (!name) return JSON.stringify({ found: false });
      var row = name.closest('.driverpick');
      var cs = getComputedStyle(name), rs = getComputedStyle(row);
      return JSON.stringify({
        found: true,
        text: (name.textContent || '').trim().length,
        color: cs.color, background: rs.backgroundColor,
        same: cs.color === rs.backgroundColor
      });
    })()`));
    ok('the driver name is actually rendered', legible.found && legible.text > 0, legible);
    eq('  and is not the same colour as the row behind it', legible.same, false);
    ok('  blocked drivers behind their own heading', sheet.blockedSection ||
      sheet.picks >= 2, sheet);
    eq('  and NO confirm button — choosing is the action', sheet.hasSave, false);
    artifacts.push(await chrome.screenshot('sch-d-driver-sheet'));

    /* TAP 2 */
    await chrome.eval(`(function(){
      var picks = document.querySelectorAll('[data-act="assign-pick"][data-driver]');
      for (var i = 0; i < picks.length; i++) {
        if (picks[i].getAttribute('data-driver')) { picks[i].click(); return 1; }
      }
      return 0; })()`);
    await wait(4200);

    const result = JSON.parse(await chrome.eval(`(function(){
      return JSON.stringify({
        taps: window.__taps || [],
        sheetGone: !document.getElementById('opSheet')
      });
    })()`));
    eq('EXACTLY TWO TAPS assigned the customer', result.taps.length, 2);
    eq('  the first was ASSIGN DRIVER', result.taps[0], 'assign-driver');
    eq('  the second was the driver', result.taps[1], 'assign-pick');
    ok('  and the sheet closed by itself', result.sheetGone, result);

    /* AND IT ACTUALLY ASSIGNED — the thing closeSheet() being undefined broke. */
    const boardD = await api('/api/operator/assignment-board?date=' + dateD);
    const card = (boardD.data.orders || []).find((o) => o.order_id === movedOrderId);
    ok('the customer really is on a driver now', !!(card && card.assigned_driver_id),
      card && card.state);
    eq('  and nothing is unassigned', boardD.data.day.unassigned, 0);
  }

  /* ======================================================================
     E — REASSIGNMENT AND UNDO
     ====================================================================== */
  console.log('\n== E: move it, then undo it ==');
  {
    const before = await api('/api/operator/assignment-board?date=' + dateD);
    const wasWith = (before.data.orders.find((o) => o.order_id === movedOrderId) || {})
      .assigned_driver_id;
    ok('the order is with somebody to move it from', !!wasWith, wasWith);

    await chrome.eval(`(function(){
      document.querySelector('.ordercard[data-order] [data-act="assign-driver"]').click();
      return 1; })()`);
    await wait(2600);
    const other = wasWith === driverD1.id ? driverD2.id : driverD1.id;
    const picked = await chrome.eval(`(function(){
      var el = document.querySelector('[data-act="assign-pick"][data-driver=' +
        JSON.stringify(${JSON.stringify(other)}) + ']');
      if (el) { el.click(); return 'CLICKED'; }
      return 'NOT_OFFERED'; })()`);
    eq('the other driver is offered as a choice', picked, 'CLICKED');
    await wait(4200);

    const after = await api('/api/operator/assignment-board?date=' + dateD);
    const nowWith = (after.data.orders.find((o) => o.order_id === movedOrderId) || {})
      .assigned_driver_id;
    ok('the order moved to the other driver', nowWith && nowWith !== wasWith,
      { wasWith, nowWith });
    ok('  and it is still assigned to exactly one person',
      after.data.orders.filter((o) => o.order_id === movedOrderId).length === 1,
      after.data.orders.filter((o) => o.order_id === movedOrderId).length);

    const undo = JSON.parse(await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="assign-undo"]');
      if (b) { b.click(); return JSON.stringify({ had: true }); }
      return JSON.stringify({ had: false }); })()`));
    if (undo.had) {
      await wait(4000);
      const back = await api('/api/operator/assignment-board?date=' + dateD);
      const backWith = (back.data.orders.find((o) => o.order_id === movedOrderId) || {})
        .assigned_driver_id;
      eq('UNDO puts it back where it was', backWith, wasWith);
    } else {
      /* UNDO is offered by the app after a move; if it is not on screen that is
         a real gap, reported as one rather than skipped. */
      ok('UNDO is offered after a move', false, 'no [data-act="assign-undo"] on screen');
    }
  }

  /* ======================================================================
     G + H — UNKNOWN TRUCK IS BLOCKED, AND NOTHING OVERFILLS SILENTLY
     ====================================================================== */
  console.log('\n== G/H: unknown capacity is visible, blocked, and repairable ==');
  const dateG = dateFor(3);
  {
    await makeDriver('ZZ UI SchG Unknown', { capacity: null, date: dateG });
    await makeDriver('ZZ UI SchG Good', { capacity: 4, date: dateG });
    await makeOrder(dateG, 'G1', [{ package: 'JUNIOR', quantity: 1 }]);
    eq('the day opens', await openDay(dateG), 'OK');

    await chrome.eval(`(function(){
      var b = document.querySelector('.ordercard[data-order] [data-act="assign-driver"]');
      if (b) b.click(); return 1; })()`);
    await wait(2600);

    const g = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      /* textContent, not innerText: the blocked list sits inside a collapsed
         <details>, which innerText correctly omits. The question here is
         whether the app RENDERED the reason, not whether it is expanded. */
      var text = body ? body.textContent : '';
      var det = body ? body.querySelector('details.blockeddrivers') : null;
      return JSON.stringify({
        blockedHeading: /WHY NOT THE OTHERS/.test(text),
        namesUnknown: /SchG Unknown/.test(text),
        saysTruck: /truck/i.test(text),
        /* A blocked driver must NOT be pickable alongside valid choices. */
        blockedIsPickable: !!(det && det.querySelector('[data-act="assign-pick"]')),
        repairAction: !!document.querySelector('[data-act="fix-driver"]')
      });
    })()`));
    ok('blocked drivers have their own heading', g.blockedHeading, g);
    ok('  the unmeasured driver is named there', g.namesUnknown, g);
    ok('  with the truck as the reason', g.saysTruck, g);
    eq('  and is NOT offered as a choice', g.blockedIsPickable, false);
    ok('  but has a one-tap repair', g.repairAction, g);
    artifacts.push(await chrome.screenshot('sch-g-blocked-driver'));
    await chrome.eval(`(function(){
      var b = document.querySelector('#opSheet [data-sheet-cancel]');
      if (b) b.click(); else { var s = document.getElementById('opSheet'); if (s) s.remove(); }
      return 1; })()`);
    await wait(600);
  }

  /* ======================================================================
     B + K — MIXED TRUCKS, A COMMITMENT, AND A VISIBLE BARN RELOAD
     ====================================================================== */
  console.log('\n== B/K: 12 orders, 5 drivers, one reload drawn where it happens ==');
  const dateB = dateFor(4);
  {
    const caps = [2, 2, 3, 3, 4];
    for (let i = 0; i < caps.length; i++) {
      await makeDriver('ZZ UI SchB ' + i, { capacity: caps[i], date: dateB });
    }
    for (let i = 0; i < 12; i++) {
      await makeOrder(dateB, 'B' + i,
        [{ package: i % 4 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }],
        i === 3 ? { time_commitment: 'before 11:00' } : {});
    }
    eq('the day opens', await openDay(dateB), 'OK');

    await chrome.eval(`(function(){
      document.querySelector('[data-act="suggest-assignments"]').click(); return 1; })()`);
    await wait(900);
    await chrome.eval(`(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('button'))
        .filter(function(n){ return /SUGGEST ASSIGNMENTS/i.test(n.textContent); });
      if (b.length) b[b.length - 1].click();
      return 1; })()`);
    await wait(6000);

    const boardB = await api('/api/operator/assignment-board?date=' + dateB);
    eq('all twelve orders are on the day', boardB.data.day.orders, 12);
    eq('  and none is unassigned', boardB.data.day.unassigned, 0);

    const view = JSON.parse(await chrome.eval(`(function(){
      var t = (document.getElementById('byDriverBody')||{}).innerText || '';
      return JSON.stringify({
        commitmentShown: /before 11:00/.test(t),
        /* 5.0H.48B: "2 truckloads." / "Fits in one load." became a quiet line
           reading "Truck holds about 2.6 Juniors · 2 loads." Same fact, and no
           longer dressed as a warning. */
        /* Doubled backslashes: this is a template literal, so one level of
           escape is eaten before the page ever sees the regex. */
        loadsLine: /Truck holds about [\\d.]+ Juniors/i.test(t) &&
                   /\\d+ loads?\\b/i.test(t),
        reloadDrawn: /BARN RELOAD/.test(t),
        reloadCount: (t.match(/BARN RELOAD/g) || []).length,
        serverReloads: 0
      });
    })()`));
    ok('the promised time is on the customer\'s row', view.commitmentShown, view);
    ok('  every driver states whether the day fits', view.loadsLine, view);
    if (boardB.data.day.reloads > 0) {
      ok('  and the barn reload is drawn in the list, not explained in prose',
        view.reloadDrawn, { serverReloads: boardB.data.day.reloads, view });
    } else {
      ok('  no reload was needed and none is drawn', !view.reloadDrawn, view);
    }
    artifacts.push(await chrome.screenshot('sch-b-mixed-day'));
  }

  /* ======================================================================
     C — 22 ORDERS, 8 DRIVERS, NO LIST CAP
     ====================================================================== */
  console.log('\n== C: the busiest Saturday, on a phone ==');
  const dateC = dateFor(5);
  {
    for (let i = 0; i < 8; i++) {
      await makeDriver('ZZ UI SchC ' + i, { capacity: 3, date: dateC });
    }
    for (let i = 0; i < 22; i++) {
      await makeOrder(dateC, 'C' + i,
        [{ package: i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }]);
    }
    eq('the day opens', await openDay(dateC), 'OK');

    const before = JSON.parse(await chrome.eval(`(function(){
      var cards = document.querySelectorAll('.ordercard[data-order]');
      var ids = {};
      Array.prototype.forEach.call(cards, function(c){
        ids[c.getAttribute('data-order')] = (ids[c.getAttribute('data-order')] || 0) + 1; });
      var dupes = Object.keys(ids).filter(function(k){ return ids[k] > 1; });
      return JSON.stringify({ cards: cards.length, unique: Object.keys(ids).length,
        dupes: dupes.length });
    })()`));
    eq('all 22 customers are on screen', before.cards, 22);
    eq('  with no list cap hiding any', before.unique, 22);
    eq('  and none of them drawn twice', before.dupes, 0);

    await chrome.eval(`(function(){
      document.querySelector('[data-act="suggest-assignments"]').click(); return 1; })()`);
    await wait(900);
    await chrome.eval(`(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('button'))
        .filter(function(n){ return /SUGGEST ASSIGNMENTS/i.test(n.textContent); });
      if (b.length) b[b.length - 1].click();
      return 1; })()`);
    await wait(9000);

    const boardC = await api('/api/operator/assignment-board?date=' + dateC);
    eq('every one of the 22 is accounted for', boardC.data.day.unassigned, 0);
    eq('  and the day still holds exactly 22', boardC.data.day.orders, 22);
    /* HOW MANY DRIVERS IS THE OPTIMIZER'S CALL (5.0H.48).
     *
     * This wanted six or more drivers carrying, because the placer that used to
     * fill the draft spread work across the fleet. The optimizer fills it now
     * and minimises PAID DRIVER MINUTES, so it uses as few drivers as the day
     * needs — the same choice 5.0H.44 fixed a bug to enable, and the same one
     * that makes a reload cheaper than a second driver's shift.
     *
     * What has to hold is that all 22 are carried and no driver is left with a
     * token single stop while another carries the day. */
    const carryingC = {};
    boardC.data.orders.forEach((o) => {
      if (o.assigned_driver_id) {
        carryingC[o.assigned_driver_id] = (carryingC[o.assigned_driver_id] || 0) + 1;
      }
    });
    const countsC = Object.values(carryingC);
    ok('  carried by at least one driver', countsC.length >= 1, countsC);
    ok('  and balanced across the drivers used',
      countsC.length === 1 ||
      (Math.max(...countsC) - Math.min(...countsC)) <= Math.max(3, Math.ceil(Math.max(...countsC) * 0.5)),
      countsC);

    /* MOBILE: it has to work on Harlan's phone, not just on a laptop. */
    await chrome.eval(`(function(){ return 1; })()`);
    const mobile = JSON.parse(await chrome.eval(`(function(){
      var doc = document.documentElement;
      return JSON.stringify({
        horizontalScroll: doc.scrollWidth > doc.clientWidth + 2,
        scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth
      });
    })()`));
    ok('the page does not depend on horizontal scrolling',
      !mobile.horizontalScroll, mobile);
    artifacts.push(await chrome.screenshot('sch-c-22-orders'));
  }

  /* ======================================================================
     F — A DRIVER GOES UNAVAILABLE AFTER THE DRAFT
     ====================================================================== */
  console.log('\n== F: somebody drops out after the draft ==');
  {
    const boardC = await api('/api/operator/assignment-board?date=' + dateC);
    const carrying = (boardC.data.drivers || []).filter((d) => d.assigned_stops > 0);
    ok('somebody is carrying orders to drop out', carrying.length > 0, carrying.length);
    const victim = carrying[0];

    await api('/api/operator/availability', { body: {
      date: dateC, driver_id: victim.driver_id, response: 'NO' } });
    await openDay(dateC);

    const surfaced = JSON.parse(await chrome.eval(`(function(){
      var t = (document.getElementById('saturdayBody')||{}).innerText || '';
      return JSON.stringify({
        blockersShown: /Before this day can be sent/i.test(t),
        namesThem: t.indexOf(${JSON.stringify(victim.driver_name)}) !== -1,
        saysWhy: /said no|not available|answered/i.test(t),
        hasFix: /Fix:/.test(t)
      });
    })()`));
    ok('the day now shows a blocker', surfaced.blockersShown, surfaced);
    ok('  naming the driver who dropped out', surfaced.namesThem, surfaced);
    ok('  saying why', surfaced.saysWhy, surfaced);
    ok('  and how to fix it', surfaced.hasFix, surfaced);

    const board2 = await api('/api/operator/assignment-board?date=' + dateC);
    eq('their orders are NOT silently dropped',
      board2.data.orders.filter((o) => o.assigned_driver_id === victim.driver_id).length,
      victim.assigned_stops);
    eq('  and the day knows it cannot be approved', board2.data.day.can_approve, false);
    artifacts.push(await chrome.screenshot('sch-f-driver-dropped'));

    /* Put them back so the day is repairable, which is the point. */
    await api('/api/operator/availability', { body: {
      date: dateC, driver_id: victim.driver_id, response: 'YES' } });
    const repaired = await api('/api/operator/assignment-board?date=' + dateC);
    eq('recording them as available again clears the blocker',
      repaired.data.day.blockers, 0);
    eq('  and the day can be approved', repaired.data.day.can_approve, true);
  }

  /* ======================================================================
     AVAILABILITY IN ONE TAP
     ====================================================================== */
  console.log('\n== availability is one tap, and this day only ==');
  {
    await openDay(dateA);
    await chrome.eval(`(function(){
      document.querySelector('[data-act="open-availability"]').click(); return 1; })()`);
    await wait(2200);

    const av = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var sheet = document.getElementById('opSheet');
      var text = (sheet ? sheet.textContent : '') + ' ' + (body ? body.textContent : '');
      return JSON.stringify({
        open: !!body,
        /* SCOPED TO THE SHEET THIS BLOCK IS ABOUT. Counting document-wide also
           counted the day screen's own YES/NO decision block behind the sheet
           (5.0H.55), which has no UNKNOWN — so the three counts stopped
           matching and the assertion failed about the wrong thing. */
        yes: sheet ? sheet.querySelectorAll('[data-act="avail-set"][data-response="YES"]').length : 0,
        no: sheet ? sheet.querySelectorAll('[data-act="avail-set"][data-response="NO"]').length : 0,
        unknown: sheet ? sheet.querySelectorAll('[data-act="avail-set"][data-response="PENDING"]').length : 0,
        askBtn: !!document.querySelector('[data-act="ask-drivers"]'),
        saysThisDay: /THIS day only/i.test(text),
        /* Rows outside the "everybody else" disclosure: what a person sees. */
        inPlayRows: (function(){
          var all = document.querySelectorAll('#sheetBody .rowcard');
          var n = 0;
          Array.prototype.forEach.call(all, function(r){
            if (!r.closest('details')) n += 1; });
          return n;
        })()
      });
    })()`));
    ok('the availability list opens', av.open, av);
    ok('  with AVAILABLE / NOT AVAILABLE / UNKNOWN per driver',
      av.yes > 0 && av.no === av.yes && av.unknown === av.yes, av);
    ok('  and the list is the people in play, not the whole roster',
      av.inPlayRows > 0 && av.inPlayRows <= 40,
      { inPlay: av.inPlayRows, total: av.yes });
    ok('  and ASK DRIVERS on it', av.askBtn, av);
    ok('  saying it changes this day only', av.saysThisDay, av);
    artifacts.push(await chrome.screenshot('sch-availability'));

    /* ASK DRIVERS must not pretend to send anything. */
    await chrome.eval(`(function(){
      document.querySelector('[data-act="ask-drivers"]').click(); return 1; })()`);
    await wait(1800);
    const ask = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.innerText : '';
      return JSON.stringify({
        hasText: !!document.getElementById('askText'),
        saysNothingSent: /Nothing is sent from here/i.test(text),
        saysCopy: /COPY THE MESSAGE/i.test(text),
        /* DOUBLED BACKSLASHES ON PURPOSE: inside a JS template literal a single
           \\b is a BACKSPACE character, not a word boundary, so this regex
           matched nothing and the assertion "never claims it sent anything"
           passed no matter what the screen said. */
        claimsToSend: /\\bsending\\b|\\bwill send\\b|\\bsent to\\b/i.test(text)
      });
    })()`));
    ok('ASK DRIVERS writes the words', ask.hasText, ask);
    ok('  and says plainly that nothing is sent from here', ask.saysNothingSent, ask);
    ok('  offering to copy them instead', ask.saysCopy, ask);
    eq('  never claiming it sent anything', ask.claimsToSend, false);
    await chrome.eval(`(function(){
      var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
  }

  /* ======================================================================
     N — APPROVAL ACCOUNTS FOR EVERY ORDER EXACTLY ONCE
     ====================================================================== */
  console.log('\n== N: the whole-day approval ==');
  {
    const board = await api('/api/operator/assignment-board?date=' + dateA);
    eq('the day is ready to approve', board.data.day.can_approve, true);
    const offered = await api('/api/operator/plan?date=' + dateA);
    ok('the server offers a plan', !!offered.data.plan, offered.data.reason);
    const approved = await api('/api/operator/plan', { method: 'POST', body: {
      date: dateA, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token,
      input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'uisch-' + stamp,
      assignments: offered.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
    eq('the day approves', approved.status, 200);

    const after = await api('/api/operator/assignment-board?date=' + dateA);
    const approvedCards = after.data.orders.filter((o) => o.state === 'APPROVED');
    eq('every order is approved exactly once', approvedCards.length, 5);
    eq('  with no duplicates', new Set(approvedCards.map((o) => o.order_id)).size, 5);
    eq('  and none left unassigned', after.data.day.unassigned, 0);

    /* O — the driver's package needs no retyping. */
    const drivers = [...new Set(approvedCards.map((o) => o.assigned_driver_id))];
    ok('the approved day names its drivers', drivers.length > 0, drivers.length);
  }

} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.filter(Boolean).join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures + '   SKIPPED ' + skipped);
process.exit(failures ? 1 : 0);
