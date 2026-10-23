/* Pass 5.0H.19 — scheduling a Saturday, driven through the REAL Operator app.
   Migrated to the one-workspace planning screen in 5.0H.81D.

   THE DEFECT THIS SUITE EXISTS BECAUSE OF. Two-tap assignment shipped in
   5.0H.15 with 43 passing assertions. Every one of them called
   /api/operator/assign directly. The button in the actual app called
   `closeSheet()`, which was never defined anywhere in operator.js, so tapping a
   driver's name threw a ReferenceError and assigned nobody. The feature was
   "delivered" for four passes and never worked once in a browser.

   So this suite touches no endpoint to make a claim about the experience. It
   opens the Operator app, taps the buttons a person taps, counts the taps, and
   then asks the SERVER whether the day it plans agrees with what was drawn.

   WHAT IT PROVES (5.0H.81D: the Saturday card, SUGGEST ASSIGNMENTS, the order
   cards, the two-tap driver sheet and EARLIER/LATER are gone on purpose; each
   protection below is asserted against its new equivalent):

     A. 5 orders, 2 drivers — the plan is there with no suggest step, the
        workspace says what the server planned, ↑ really moves a stop.
     B. 12 orders, 5 drivers, mixed trucks, a time commitment, reloads drawn.
     C. 22 orders, 8 drivers — every order on the review exactly once, no cap.
     D. Moving a customer to another driver is counted taps from the stop.
     E. Reassignment moves the order and UNDO puts it back.
     F. A driver who becomes unavailable is surfaced, not silently dropped.
     G. A driver with no usable truck is visible, blocked, with a repair.
     K. LOAD / BARN RELOAD is drawn where it happens.
     N. Approval accounts for every order exactly once.

   PRACTICE-SAFE FIXTURE DATA ONLY. Stamped drivers, stamped customers, dates
   this run proves empty. No message is sent and no production row is touched.

     npx wrangler pages dev --port 8788
     node tests/browser/operator-scheduling.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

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

const health = await api('/api/health').catch(() => ({ status: 0 }));
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* DAYS THIS RUN PROVES EMPTY (5.0H.81D). The hand-mixed `1500 + n + 16 *
   RUN_BLOCK` scheme kept two runs of this suite apart but not this suite and
   another one; tests/fixture-day.mjs asks the server instead. */
const [dateA, dateD, dateG, dateB, dateC] =
  await emptyDays((p) => api(p).then((r) => r.data), { seed: 1500, count: 5 });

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
const js = (expr) => chrome.eval(expr);

async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
async function until(fn, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await wait(500);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);

/* THE SERVER'S DAY. Every claim about the screen is checked against these. */
const planOf = async (date) => (await api('/api/operator/plan?date=' + date)).data || {};
const assignmentsOf = (env) => (env && env.plan && env.plan.assignments) || [];
const orderOf = (env, driverId) => ((assignmentsOf(env).find((a) => a.driver_id === driverId) || { stops: [] })
  .stops).map((s) => s.order_id);
const holder = (env, id) => (assignmentsOf(env).find((a) => a.stops.some((s) => s.order_id === id)) || {}).driver_id || null;
const placedIds = (env) => assignmentsOf(env).flatMap((a) => a.stops.map((s) => s.order_id));
const unassignedOf = (env) => (env && env.plan && env.plan.unassigned) || [];
const routeViewOf = (env) => (env && env.plan && env.plan.route_view && env.plan.route_view.drivers) || [];
const blockersOf = (env) => (env && env.eligibility && env.eligibility.day_blockers) || [];
const pinsOf = async (date) => ((await api('/api/operator/route-pins?date=' + date)).data || {}).pins || [];
const nWords = (n, one, many) => n + ' ' + (Number(n) === 1 ? one : many);
const wantShape = (rvd) => (rvd.segments || []).map((sg) => (sg.is_reload ? 'R' : 'L') + 'S'.repeat((sg.stops || []).length)).join('') + 'F';
const shapeOf = (driverId) => js(`[].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(driverId)}] .ev')).map(function(e){
  return e.classList.contains('ev--reload') ? 'R' : e.classList.contains('ev--load') ? 'L' : e.classList.contains('ev--finish') ? 'F' : 'S'; }).join('')`);
const primaryLabels = () => js(`[].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function(b){
  var r=b.getBoundingClientRect(); return b.offsetParent!==null && r.width>2 && r.height>2; })
  .map(function(b){ return (b.textContent||'').replace(/\\s+/g,' ').trim(); })`);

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
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
  await wait(1200);
  return entered;
}

/* THE DAY WORKSPACE (5.0H.81D), reached from TODAY's stage card as before.
   Returns true once the plan region and the availability summary are drawn for
   THIS date — the same readiness tests/browser/day-workspace.browser.mjs uses. */
async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await wait(2200);
  /* WAIT FOR THE BUTTON, NOT A CLOCK (RI1-DECISION, 2026-09-25). The pause above is a guess at
     how long TODAY takes to draw; on CI it took longer, this tap found no stage button, and the day
     never opened (operator-scheduling 2/2 in clean worlds, run 36124194996). */
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  /* SAY WHERE TODAY'S BUTTON WENT (RI1-DECISION, 2026-09-25). In clean worlds on CI this suite
     failed 2/2 here with "Cannot set properties of null" — the stage button had led somewhere with
     no date field, and the null told nobody where. Now it fails with the stage it pressed, the
     screen it landed on and what that screen says. */
  if (!(await waitFor(`document.getElementById('routeDate')`, 10000))) {
    const where = await js(`JSON.stringify({
      stage_go: [].map.call(document.querySelectorAll('[data-act="stage-go"]'), function (b) {
        return (b.getAttribute('data-stage') || '?') + ': ' + b.textContent.trim().slice(0, 50); }),
      tab: ((document.querySelector('.tab.active, .tab[aria-selected="true"], .tab[aria-current]') || {}).textContent || '').trim(),
      headings: [].filter.call(document.querySelectorAll('h1, h2'), function (h) { return h.offsetParent !== null; })
        .map(function (h) { return h.textContent.trim().slice(0, 70); }).slice(0, 6)
    })`);
    throw new Error('the day workspace never opened for ' + date + ' — TODAY\'s stage button led to ' + where);
  }
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  return waitFor(`(document.getElementById('planRegion')||{getAttribute:function(){return null}}).getAttribute('data-for-date')===${JSON.stringify(date)}
    && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
/* The same date again does not reload by itself: REFRESH, and wait until the
   plan region has really been repainted (the marker is gone). */
async function refreshDay() {
  await js(`(function(){var h=document.getElementById('wsPlan');if(h){var i=document.createElement('i');i.id='__stale';h.appendChild(i);}
    var r=document.getElementById('reload');if(r)r.click();return 1;})()`);
  const ok1 = await waitFor(`!document.getElementById('__stale') && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
  await wait(1500);
  return ok1;
}
async function openReview() {
  await click('[data-act="open-review"]');
  return waitFor(`document.querySelector('#reviewRoutes .route, #reviewRoutes .plan-big')`, 30000);
}
const editDone = () => waitFor(`!document.querySelector('.rvedit--busy') && document.querySelector('.rvedit--ok, .rvedit--no, .rvedit--unknown')`, 60000);
async function waitForDomOrder(driverId, want) {
  return waitFor(`JSON.stringify([].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(driverId)}] .ev--stop')).map(function(r){return r.getAttribute('data-stop');}))===${JSON.stringify(JSON.stringify(want))}`, 30000);
}

try {
  const entered = await openOperator();
  ok('the Operator app opens', ['PIN', 'ENROLLED', 'ALREADY_OPEN'].includes(entered),
    { entered });

  /* ======================================================================
     A — 5 ORDERS, 2 DRIVERS: THE PLAN IS ALREADY THERE
     ====================================================================== */
  console.log('\n== A: 5 orders, 2 drivers, no suggest step ==');
  {
    const a1 = await makeDriver('ZZ UI SchA1', { capacity: 4, date: dateA });
    const a2 = await makeDriver('ZZ UI SchA2', { capacity: 4, date: dateA });
    /* The TEAM is the roster's preferred drivers, and the group text has a first step only when there is a team (or the day is
       short). These two are the team for day A, so ASK DRIVERS below has a step to show. */
    for (const t of [a1, a2]) await api('/api/operator/roster', { body: { driver_id: t.id, preferred_group: true } });
    for (const l of ['A1', 'A2', 'A3', 'A4', 'A5']) {
      await makeOrder(dateA, l, [{ package: 'JUNIOR', quantity: 1 }]);
    }
    ok('the day opens', await openDay(dateA));

    const envA = await planOf(dateA);
    const rvA = routeViewOf(envA);
    const boardA0 = await api('/api/operator/assignment-board?date=' + dateA);
    const head = await js(`(function(){
      var region = document.getElementById('planRegion');
      var attn = document.getElementById('attnRegion');
      return {
        present: !!(region && region.offsetParent !== null),
        forDate: region ? region.getAttribute('data-for-date') : null,
        title: (document.getElementById('dayTitle')||{}).textContent || '',
        planH: (document.getElementById('planH')||{}).textContent || '',
        drivers: [].slice.call(document.querySelectorAll('#wsPlan .plan-driver')).map(function(d){
          return { name: ((d.querySelector('.plan-driver-name')||{}).textContent||'').trim(),
                   facts: ((d.querySelector('.plan-driver-facts')||{}).textContent||'').trim(),
                   done: ((d.querySelector('.plan-driver-done')||{}).textContent||'').trim() }; }),
        counts: ((document.querySelector('#wsAvail .avl-counts')||{}).textContent||'').trim(),
        attnHidden: !attn || attn.hidden,
        suggestBtn: !!document.querySelector('[data-act="suggest-assignments"], [data-act="suggest-plan"]')
      };
    })()`);
    const primaryA = await primaryLabels();

    /* 5.0H.81D: the Saturday card is gone; the plan region is the day's summary. */
    ok('the plan region is on screen with HSF\'s plan, one row per planned driver',
      head.present && rvA.length > 0 && head.drivers.length === rvA.length, { dom: head.drivers.length, server: rvA.length });
    ok('  titled with the day, and stamped with this date', head.title.length > 3 && head.forDate === dateA,
      { title: head.title, forDate: head.forDate });
    /* 5.0H.81D: the six KPIs are now per-driver facts that must equal the server's route_view. */
    const yesOnBoard = ((boardA0.data && boardA0.data.drivers) || []).filter((d) => d.availability === 'YES').length;
    const factsMatch = rvA.every((d) => {
      const row = head.drivers.find((x) => x.name === d.driver_name);
      return !!row && row.facts.includes(nWords(d.deliveries, 'delivery', 'deliveries')) &&
        row.facts.includes(nWords(d.loads, 'load', 'loads')) &&
        (!d.reloads || row.facts.includes(nWords(d.reloads, 'reload', 'reloads'))) &&
        (!d.route_end || row.done.includes(d.route_end));
    });
    /* A yes the plan does not use is owed "he isn't needed" (operator-walkthrough-fixes-1): one quiet item each. */
    const plannedIds = new Set(rvA.map((d) => d.driver_id));
    const unusedYesA = ((boardA0.data && boardA0.data.drivers) || []).filter((d) => d.availability === 'YES' &&
      !plannedIds.has(d.driver_id) && !d.needs_truck_choice && !(Number(d.assigned_stops) > 0));
    const nnIdsA = await js(`[].map.call(document.querySelectorAll('#wsAttn [data-act="tell-not-needed"]'),function(b){return b.getAttribute('data-id');})`);
    ok('  every yes the plan leaves out has "TELL ... HE ISN\'T NEEDED", and nobody else does',
      JSON.stringify(nnIdsA.slice().sort()) === JSON.stringify(unusedYesA.map((d) => d.driver_id).sort()), { dom: nnIdsA, server: unusedYesA.map((d) => d.driver_name) });
    ok('  answering the day\'s questions with the server\'s own numbers',
      factsMatch && head.counts.startsWith(yesOnBoard + ' yes') &&
      head.attnHidden === (unassignedOf(envA).length === 0 && blockersOf(envA).length === 0 && unusedYesA.length === 0),
      { dom: head, server: rvA.map((d) => [d.driver_name, d.deliveries, d.loads, d.reloads, d.route_end]), yesOnBoard });
    /* 5.0H.81D: SUGGEST ASSIGNMENTS removed — the plan is read, so the one action is REVIEW PLAN. */
    ok('  with REVIEW PLAN as the one primary action, and no suggest step',
      JSON.stringify(primaryA) === JSON.stringify(['REVIEW PLAN']) && !head.suggestBtn,
      { primary: primaryA, suggestBtn: head.suggestBtn });
    /* 5.0H.81D: availability is one tap from the workspace summary — proved by the sheet opening on this day's drivers. */
    await click('#wsAvail [data-act="open-availability"]');
    ok('  and availability one tap away',
      await waitFor(`document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(a1.id)}]')`));
    await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();else{var s=document.getElementById('opSheet');if(s)s.remove();}return 1;})()`);
    await wait(500);
    /* 5.0H.81D: "suggesting never sends" → reading the plan never sends: the server has not approved the day. */
    ok('  and looking at the plan does not send it',
      envA.day_approved === false && !/Sent/i.test(head.planH), { day_approved: envA.day_approved, planH: head.planH });
    artifacts.push(await chrome.screenshot('sch-a-workspace'));

    /* 5.0H.81D: board.unassigned only counted drafts SUGGEST wrote; the plan is the day now. */
    ok('every order is placed in the plan',
      unassignedOf(envA).length === 0 && placedIds(envA).length === 5,
      { unassigned: unassignedOf(envA).length, placed: placedIds(envA).length, reason: envA.reason });
    eq('  five orders on the day', boardA0.data.day.orders, 5);
    /* 5.0H.81D: "at risk" is read from the plan's own promise check. */
    ok('  and nothing at risk',
      rvA.every((d) => (d.segments || []).every((sg) => (sg.stops || []).every((s) => s.keeps_promise !== false))),
      rvA.map((d) => d.driver_name));
    /* THE OPTIMIZER DECIDES HOW MANY TRUCKS GO OUT (5.0H.48). One load or two
       is its call. What must hold is that the reload count it reports is the
       reloads its own routes contain. */
    ok('  and the reloads it reports are a real number',
      rvA.length > 0 && rvA.every((d) => Number.isFinite(d.reloads) && d.reloads >= 0 &&
        d.reloads === (d.segments || []).filter((sg) => sg.is_reload).length),
      rvA.map((d) => ({ reloads: d.reloads, segments: (d.segments || []).length })));

    ok('review opens', await openReview());
    const routesA = await js(`[].slice.call(document.querySelectorAll('#reviewRoutes .route')).map(function(r){
      return { id: r.getAttribute('data-route'), facts: ((r.querySelector('.rt-facts')||{}).textContent||'').trim() }; })`);
    /* 5.0H.81D: #byDriverCard → REVIEW, one section.route per server driver. */
    ok('the day is shown by driver',
      JSON.stringify(routesA.map((r) => r.id).sort()) === JSON.stringify(rvA.map((d) => d.driver_id).sort()),
      { dom: routesA.map((r) => r.id), server: rvA.map((d) => d.driver_id) });
    ok('  saying plainly how many truckloads it takes',
      rvA.every((d) => { const r = routesA.find((x) => x.id === d.driver_id); return !!r && r.facts.includes(nWords(d.loads, 'load', 'loads')); }),
      routesA);
    const shapesA = [];
    for (const d of rvA) shapesA.push({ id: d.driver_id, dom: await shapeOf(d.driver_id), want: wantShape(d) });
    /* This once read `after.noReload || !after.noReload`, true of every day.
       Now the drawn events must be the server's segments, reload for reload. */
    ok('  and drawing the barn reload where it happens, and only then',
      shapesA.every((s) => s.dom === s.want), shapesA);

    /* 5.0H.81D: EARLIER/LATER → EDIT ROUTE's ↑/↓ on every stop. */
    await click('[data-act="edit-route"]');
    ok('  and ↑ / ↓ (EARLIER / LATER) on each stop',
      await waitFor(`document.querySelectorAll('#reviewRoutes [data-act="stop-up"]').length === ${placedIds(envA).length} &&
        document.querySelectorAll('#reviewRoutes [data-act="stop-down"]').length === ${placedIds(envA).length}`));

    /* THEY MUST ALSO WORK.

       This asserted only that the two buttons existed, and they did — while
       every tap threw a TypeError and changed nothing, because a second
       `moveStop` further down the file shadowed the live one (5.0H.81C). A
       control is not proven by being on the screen. */
    {
      const busy = assignmentsOf(envA).slice().sort((x, y) => y.stops.length - x.stops.length)[0];
      const beforeSeq = busy ? orderOf(await planOf(dateA), busy.driver_id) : [];
      const last = beforeSeq[beforeSeq.length - 1];
      if (!last || beforeSeq.length < 2) {
        ok('  (a day with two or more stops is needed to move one)', false,
           { stops: beforeSeq.length });
      } else {
        await js(`(function(){ window.__moveErrs=[];
          window.addEventListener('error', function(e){ window.__moveErrs.push(String(e.message)); });
          return 1; })()`);
        const tapped = await click('#reviewRoutes [data-act="stop-up"][data-id="' + last + '"]');
        /* 5.0H.81D: EARLIER → ↑ on the last stop. */
        eq('  the last stop offers ↑ (EARLIER)', tapped, true);
        ok('  and the move answers', await editDone());
        const errs = await js(`window.__moveErrs || []`);
        ok('  and tapping it throws nothing', errs.length === 0, errs);
        const afterSeq = orderOf(await planOf(dateA), busy.driver_id);
        /* 5.0H.81D: stop_sequence on the board → the server plan's order for that driver. */
        ok('  and the delivery actually moved up the route',
          JSON.stringify(afterSeq) === JSON.stringify(beforeSeq.slice(0, -2).concat([last, beforeSeq[beforeSeq.length - 2]])),
          { was: beforeSeq, now: afterSeq });
        ok('  as a decision the server stored',
          (await pinsOf(dateA)).some((p) => p.order_id === last), await pinsOf(dateA));
        ok('  and the screen shows that same order', await waitForDomOrder(busy.driver_id, afterSeq));
        artifacts.push(await chrome.screenshot('sch-a-review-moved'));
        await click('[data-act="pin-reset"]');
        await waitFor(`!document.querySelector('.rv-mine')`, 60000);
        eq('  and BACK TO HSF\'S PLAN clears it again', (await pinsOf(dateA)).length, 0);
      }
    }
    await click('[data-act="close-review"]');
    await wait(600);
  }

  /* ======================================================================
     D — MOVING A CUSTOMER TO ANOTHER DRIVER, TAPS COUNTED
     ====================================================================== */
  console.log('\n== D: another driver, taps counted ==');
  let movedId = null, driverD1 = null, driverD2 = null;
  {
    driverD1 = await makeDriver('ZZ UI SchD Roomy', { capacity: 6, date: dateD });
    driverD2 = await makeDriver('ZZ UI SchD Other', { capacity: 6, date: dateD });
    const declined = await makeDriver('ZZ UI SchD Declined', { capacity: 6, date: dateD, response: 'NO' });
    movedId = await makeOrder(dateD, 'D1', [{ package: 'JUNIOR', quantity: 1 }]);
    ok('the day opens', await openDay(dateD));

    const envD = await planOf(dateD);
    const fromD = holder(envD, movedId);
    const toD = fromD === driverD1.id ? driverD2.id : driverD1.id;
    ok('review opens', await openReview());

    /* COUNT THE TAPS. Every click on the path is recorded, and the assertion is
       on the number — a confirmation step would fail this. */
    await js(`(function(){
      window.__taps = [];
      if (!window.__tapHook) {
        window.__tapHook = 1;
        document.addEventListener('click', function (e) {
          var b = e.target.closest && e.target.closest('button');
          if (b) window.__taps.push((b.getAttribute('data-act') || b.textContent || '').trim().slice(0, 40));
        }, true);
      }
      return 1; })()`);

    /* 5.0H.81D: the order card → the customer's stop on the route HSF put it on. */
    ok('the customer\'s stop is visible',
      !!fromD && await waitFor(`document.querySelector('.route[data-route=${JSON.stringify(fromD)}] .ev--stop[data-stop=${JSON.stringify(movedId)}]')`),
      { holder: fromD, reason: envD.reason });

    /* TAP 1 */
    await click('.ev--stop[data-stop="' + movedId + '"] [data-act="stop-open"]');
    /* 5.0H.81D: ASSIGN DRIVER on the card → ANOTHER DRIVER in the tapped stop's actions. */
    ok('  with ANOTHER DRIVER on it', await waitFor(`document.querySelector('.ev--open [data-act="stop-driver"]')`));

    /* TAP 2 */
    await click('.ev--open [data-act="stop-driver"]');
    ok('the driver sheet opens', await waitFor(`document.querySelector('#opSheet [data-act="stop-assign"]')`));

    const sheet = await js(`(function(){
      var sh = document.getElementById('opSheet');
      return {
        rows: [].slice.call(sh.querySelectorAll('[data-act="stop-assign"]')).map(function(b){
          return { driver: b.getAttribute('data-driver'), id: b.getAttribute('data-id'),
                   sub: ((b.querySelector('.sub')||{}).textContent||'').trim() }; }),
        stopDriver: (document.querySelector('.ev--stop[data-stop=${JSON.stringify(movedId)}]')||{getAttribute:function(){return null}}).getAttribute('data-driver'),
        hasSave: !!sh.querySelector('[data-sheet-ok]')
      };
    })()`);
    const rvD = routeViewOf(envD);
    /* 5.0H.81D: the RECOMMENDED section → HSF has already chosen; the stop is drawn with the server's holder. */
    ok('  with HSF\'s recommendation already applied', !!fromD && sheet.stopDriver === fromD,
      { dom: sheet.stopDriver, server: fromD });
    /* 5.0H.81D: "pickable drivers" → exactly the other drivers who said yes. */
    ok('  and pickable drivers: every other driver who said yes',
      JSON.stringify(sheet.rows.map((r) => r.driver).sort()) === JSON.stringify([toD]) &&
      sheet.rows.every((r) => r.id === movedId), sheet.rows);
    /* 5.0H.81D: "Fits the current load" → each choice states that driver's planned day, as the server has it. */
    ok('  each saying what it means for that driver\'s day',
      sheet.rows.length > 0 && sheet.rows.every((r) => {
        const p = rvD.find((d) => d.driver_id === r.driver);
        return p ? r.sub.includes(nWords(p.deliveries, 'delivery', 'deliveries')) : /No deliveries yet/.test(r.sub);
      }), { rows: sheet.rows, server: rvD.map((d) => [d.driver_id, d.deliveries]) });

    /* THE NAME HAS TO BE READABLE.

       The recommended rows were once white text on a white row, so the
       driver's name — the one word the sheet exists to let you tap — was
       invisible. The colour is compared with the nearest painted background
       behind it, so a transparent row cannot make this pass by default. */
    const legible = await js(`(function(){
      var name = document.querySelector('#opSheet .sheetpick strong');
      if (!name) return { found: false };
      var cs = getComputedStyle(name), bg = null, n = name.parentElement;
      while (n) { var b = getComputedStyle(n).backgroundColor;
        if (b && b !== 'rgba(0, 0, 0, 0)' && b !== 'transparent') { bg = b; break; } n = n.parentElement; }
      bg = bg || 'rgb(255, 255, 255)';
      return { found: true, text: (name.textContent || '').trim().length, color: cs.color, background: bg, same: cs.color === bg };
    })()`);
    ok('the driver name is actually rendered', legible.found && legible.text > 0, legible);
    eq('  and is not the same colour as the row behind it', legible.same, false);
    /* 5.0H.81D: WHY NOT THE OTHERS removed — a driver who said no is simply not a choice. */
    ok('  drivers who cannot take it are not offered', !sheet.rows.some((r) => r.driver === declined.id), sheet.rows);
    eq('  and NO confirm button — choosing is the action', sheet.hasSave, false);
    artifacts.push(await chrome.screenshot('sch-d-driver-sheet'));

    /* TAP 3 */
    await click('#opSheet [data-act="stop-assign"][data-driver="' + toD + '"]');
    ok('  choosing answers', await editDone());

    const result = await js(`({ taps: window.__taps || [], sheetGone: !document.getElementById('opSheet') })`);
    /* 5.0H.81D: two taps from a card → three from the route: the stop, ANOTHER DRIVER, the driver. */
    eq('EXACTLY THREE TAPS moved the customer', result.taps.length, 3);
    eq('  the first was the stop', result.taps[0], 'stop-open');
    eq('  the last was the driver', result.taps[2], 'stop-assign');
    ok('  and the sheet closed by itself', result.sheetGone, result);

    /* AND IT ACTUALLY MOVED — the thing closeSheet() being undefined broke. */
    const envD2 = await planOf(dateD);
    /* 5.0H.81D: board.assigned_driver_id → the server plan's holder and its stored decision. */
    eq('the customer really is on the chosen driver now', holder(envD2, movedId), toD);
    ok('  as a stored decision for that driver',
      (await pinsOf(dateD)).some((p) => p.order_id === movedId && p.target_driver_id === toD), await pinsOf(dateD));
    eq('  and nothing is unassigned', unassignedOf(envD2).length, 0);
  }

  /* ======================================================================
     E — REASSIGNMENT AND UNDO
     ====================================================================== */
  console.log('\n== E: move it, then undo it ==');
  {
    const wasWith = holder(await planOf(dateD), movedId);
    ok('the order is with somebody to move it from', !!wasWith, wasWith);

    const other = wasWith === driverD1.id ? driverD2.id : driverD1.id;
    await click('.ev--stop[data-stop="' + movedId + '"] [data-act="stop-open"]');
    await waitFor(`document.querySelector('.ev--open [data-act="stop-driver"]')`);
    await click('.ev--open [data-act="stop-driver"]');
    const offered = await waitFor(`document.querySelector('#opSheet [data-act="stop-assign"][data-driver=${JSON.stringify(other)}]')`);
    ok('the other driver is offered as a choice', offered);
    await click('#opSheet [data-act="stop-assign"][data-driver="' + other + '"]');
    ok('  and choosing answers', await editDone());

    const after = await planOf(dateD);
    /* 5.0H.81D: checked on the server plan rather than the board's drafts. */
    ok('the order moved to the other driver', holder(after, movedId) === other,
      { wasWith, nowWith: holder(after, movedId) });
    ok('  and it is still assigned to exactly one person',
      placedIds(after).filter((id) => id === movedId).length === 1,
      placedIds(after).filter((id) => id === movedId).length);

    if (await waitFor(`document.querySelector('[data-act="edit-undo"]')`, 5000)) {
      await click('[data-act="edit-undo"]');
      await waitFor(`!document.querySelector('.rvedit--busy') && document.querySelector('.rvedit')`, 60000);
      await waitFor(`!document.querySelector('.rvedit--busy')`, 60000);
      eq('UNDO puts it back where it was', holder(await planOf(dateD), movedId), wasWith);
      ok('  and the screen shows it back on that route',
        await waitFor(`document.querySelector('.route[data-route=${JSON.stringify(wasWith)}] .ev--stop[data-stop=${JSON.stringify(movedId)}]')`, 30000));
    } else {
      /* UNDO is offered by the app after a move; if it is not on screen that is
         a real gap, reported as one rather than skipped. */
      ok('UNDO is offered after a move', false, 'no [data-act="edit-undo"] on screen');
    }
    await click('[data-act="close-review"]');
    await wait(600);
  }

  /* ======================================================================
     G + H — A DRIVER WITH NO USABLE TRUCK IS BLOCKED, AND REPAIRABLE
     ====================================================================== */
  console.log('\n== G/H: unknown capacity is visible, blocked, and repairable ==');
  {
    const unknownG = await makeDriver('ZZ UI SchG Unknown', { capacity: null, date: dateG });
    await makeDriver('ZZ UI SchG Good', { capacity: 4, date: dateG });
    const orderG = await makeOrder(dateG, 'G1', [{ package: 'JUNIOR', quantity: 1 }]);
    ok('the day opens', await openDay(dateG));

    const envG = await planOf(dateG);
    const blk = blockersOf(envG).find((b) => b.driver_id === unknownG.id) || null;
    const unknownName = 'ZZ UI SchG Unknown ' + stamp;
    const g = await js(`(function(){
      var region = document.getElementById('attnRegion');
      return { shown: !!region && !region.hidden,
        items: [].slice.call(document.querySelectorAll('#wsAttn .attn-item')).map(function(it){
          var fix = it.querySelector('[data-act="fix-truck"]');
          return { text: it.textContent || '', fixId: fix ? fix.getAttribute('data-id') : null,
                   fixLabel: fix ? (fix.textContent||'').trim() : null }; }) };
    })()`);
    const item = g.items.find((x) => x.text.indexOf(unknownName) !== -1) || null;
    /* 5.0H.81D: the sheet's WHY NOT THE OTHERS heading → the Needs attention region. */
    ok('blocked drivers have their own place on the day', g.shown && g.items.length > 0, g);
    ok('  the unmeasured driver is named there', !!item, { items: g.items.map((x) => x.text.slice(0, 120)) });
    ok('  with the truck as the reason',
      !!item && /truck/i.test(item.text) && !!blk && /^(DRIVER_HAS_NO_TRUCK|TRUCK_CAPACITY_UNKNOWN)$/.test(blk.kind),
      { kind: blk && blk.kind, text: item && item.text.slice(0, 160) });
    /* 5.0H.81D: fix-driver in the sheet → fix-truck on the attention item, and it must open that driver's truck form. */
    const wantLabel = blk && blk.kind === 'DRIVER_HAS_NO_TRUCK' ? 'ADD THE TRUCK' : 'RECORD TRUCK SIZE';
    await click('#wsAttn [data-act="fix-truck"][data-id="' + unknownG.id + '"]');
    ok('  but has a one-tap repair',
      !!item && item.fixId === unknownG.id && item.fixLabel === wantLabel &&
      /* 5.0H.81E: the truck form asks for the bed; no capacity field to guess. */
      await waitFor(`document.querySelector('#sheetBody #t_len')`, 15000),
      { fixId: item && item.fixId, label: item && item.fixLabel, want: wantLabel });
    artifacts.push(await chrome.screenshot('sch-g-blocked-driver'));
    await js(`(function(){
      var b = document.querySelector('#opSheet [data-sheet-cancel]');
      if (b) b.click(); else { var s = document.getElementById('opSheet'); if (s) s.remove(); }
      return 1; })()`);
    await wait(600);

    /* A blocked driver must NOT be pickable alongside valid choices. 5.0H.81D:
       the plan must not carry work on them, and the stop's ANOTHER DRIVER sheet
       must not offer them. */
    let offeredUnknown = false;
    if (await openReview()) {
      await click('.ev--stop[data-stop="' + orderG + '"] [data-act="stop-open"]');
      if (await waitFor(`document.querySelector('.ev--open [data-act="stop-driver"]')`, 5000)) {
        await click('.ev--open [data-act="stop-driver"]');
        await waitFor(`document.querySelector('#opSheet')`, 5000);
        offeredUnknown = await js(`!!document.querySelector('#opSheet [data-act="stop-assign"][data-driver=${JSON.stringify(unknownG.id)}]')`);
        await js(`(function(){var b=document.querySelector('#opSheet [data-sheet-cancel]');if(b)b.click();else{var s=document.getElementById('opSheet');if(s)s.remove();}return 1;})()`);
      }
      await click('[data-act="close-review"]');
      await wait(600);
    }
    eq('  and is NOT offered as a choice', offeredUnknown || holder(envG, orderG) === unknownG.id, false);
  }

  /* ======================================================================
     B + K — MIXED TRUCKS, A COMMITMENT, AND A VISIBLE BARN RELOAD
     ====================================================================== */
  console.log('\n== B/K: 12 orders, 5 drivers, reloads drawn where they happen ==');
  {
    const caps = [2, 2, 3, 3, 4];
    for (let i = 0; i < caps.length; i++) {
      await makeDriver('ZZ UI SchB ' + i, { capacity: caps[i], date: dateB });
    }
    const idsB = [];
    for (let i = 0; i < 12; i++) {
      idsB.push(await makeOrder(dateB, 'B' + i,
        [{ package: i % 4 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }],
        i === 3 ? { time_commitment: 'before 11:00' } : {}));
    }
    ok('the day opens', await openDay(dateB));

    const boardB = await api('/api/operator/assignment-board?date=' + dateB);
    eq('all twelve orders are on the day', boardB.data.day.orders, 12);
    const envB = await planOf(dateB);
    /* 5.0H.81D: no SUGGEST tap; the server's plan must already place all twelve. */
    ok('  and none is unassigned', unassignedOf(envB).length === 0 && placedIds(envB).length === 12,
      { unassigned: unassignedOf(envB).length, placed: placedIds(envB).length });

    ok('review opens', await openReview());
    const rvB = routeViewOf(envB);
    const promisedStop = rvB.flatMap((d) => (d.segments || []).flatMap((sg) => sg.stops || []))
      .find((s) => s.order_id === idsB[3]) || null;
    const view = await js(`(function(){
      return {
        promisedRow: ((document.querySelector('.ev--stop[data-stop=${JSON.stringify(idsB[3])}]')||{}).textContent||''),
        routes: [].slice.call(document.querySelectorAll('#reviewRoutes .route')).map(function(r){
          return { id: r.getAttribute('data-route'),
                   facts: ((r.querySelector('.rt-facts')||{}).textContent||''),
                   reloads: r.querySelectorAll('.ev--reload').length }; })
      };
    })()`);
    /* 5.0H.81D: the by-driver row → the review stop, which must carry the server's promise words. */
    ok('the promised time is on the customer\'s row',
      !!promisedStop && !!promisedStop.time_commitment && /promised|MISSES/i.test(view.promisedRow) &&
      view.promisedRow.indexOf(promisedStop.time_commitment) !== -1,
      { row: view.promisedRow, server: promisedStop && promisedStop.time_commitment });
    /* 5.0H.81D: "Truck holds about N Juniors · N loads" → .rt-facts loads, equal to the server per driver. */
    ok('  every driver states how many loads the day takes',
      rvB.length > 0 && rvB.every((d) => { const r = view.routes.find((x) => x.id === d.driver_id);
        return !!r && r.facts.includes(nWords(d.loads, 'load', 'loads')); }),
      { dom: view.routes, server: rvB.map((d) => [d.driver_id, d.loads]) });
    const serverReloads = rvB.reduce((n, d) => n + (d.segments || []).filter((sg) => sg.is_reload).length, 0);
    const perDriverReloadsMatch = rvB.every((d) => { const r = view.routes.find((x) => x.id === d.driver_id);
      return !!r && r.reloads === (d.segments || []).filter((sg) => sg.is_reload).length; });
    if (serverReloads > 0) {
      ok('  and the barn reload is drawn in the route, not explained in prose',
        perDriverReloadsMatch, { serverReloads, dom: view.routes });
    } else {
      ok('  no reload was needed and none is drawn',
        perDriverReloadsMatch && view.routes.every((r) => r.reloads === 0), view.routes);
    }
    artifacts.push(await chrome.screenshot('sch-b-mixed-day'));
    await click('[data-act="close-review"]');
    await wait(600);
  }

  /* ======================================================================
     C — 22 ORDERS, 8 DRIVERS, NO LIST CAP
     ====================================================================== */
  console.log('\n== C: the busiest Saturday, on a phone ==');
  {
    for (let i = 0; i < 8; i++) {
      await makeDriver('ZZ UI SchC ' + i, { capacity: 3, date: dateC });
    }
    const idsC = [];
    for (let i = 0; i < 22; i++) {
      idsC.push(await makeOrder(dateC, 'C' + i,
        [{ package: i % 3 === 0 ? 'JUNIOR' : 'SOPHOMORE', quantity: 1 }]));
    }
    ok('the day opens', await openDay(dateC));
    const envC = await planOf(dateC);
    ok('review opens', await openReview());

    const seen = await js(`[].slice.call(document.querySelectorAll('#reviewRoutes .ev--stop')).map(function(r){ return r.getAttribute('data-stop'); })`);
    const placedC = placedIds(envC);
    const unC = unassignedOf(envC).map((u) => u.order_id);
    /* 5.0H.81D: .ordercard count → the review's stop rows, which must be exactly the server's placed stops. */
    ok('all 22 customers are on screen',
      JSON.stringify(seen.slice().sort()) === JSON.stringify(placedC.slice().sort()) && seen.length + unC.length === 22,
      { onScreen: seen.length, placed: placedC.length, unassigned: unC.length });
    eq('  with no list cap hiding any', new Set(seen.concat(unC).filter((id) => idsC.includes(id))).size, 22);
    eq('  and none of them drawn twice', seen.length - new Set(seen).size, 0);

    eq('every one of the 22 is accounted for', unC.length, 0);
    const boardC = await api('/api/operator/assignment-board?date=' + dateC);
    eq('  and the day still holds exactly 22', boardC.data.day.orders, 22);
    /* HOW MANY DRIVERS IS THE OPTIMIZER'S CALL (5.0H.48). It minimises paid
       driver minutes, so it uses as few drivers as the day needs. What has to
       hold is that all 22 are carried and no driver is left with a token
       single stop while another carries the day. 5.0H.81D: counted from the
       server plan, not board drafts. */
    const countsC = assignmentsOf(envC).map((a) => a.stops.length).filter((n) => n > 0);
    ok('  carried by at least one driver', countsC.length >= 1, countsC);
    ok('  and balanced across the drivers used',
      countsC.length === 1 ||
      (Math.max(...countsC) - Math.min(...countsC)) <= Math.max(3, Math.ceil(Math.max(...countsC) * 0.5)),
      countsC);

    /* MOBILE: it has to work on Harlan's phone, not just on a laptop. */
    const mobile = await js(`(function(){
      var doc = document.documentElement;
      return { horizontalScroll: doc.scrollWidth > doc.clientWidth + 2,
               scrollWidth: doc.scrollWidth, clientWidth: doc.clientWidth };
    })()`);
    ok('the page does not depend on horizontal scrolling',
      !mobile.horizontalScroll, mobile);
    artifacts.push(await chrome.screenshot('sch-c-22-orders'));
    await click('[data-act="close-review"]');
    await wait(600);
  }

  /* ======================================================================
     F — A DRIVER GOES UNAVAILABLE AFTER THE PLAN
     ====================================================================== */
  console.log('\n== F: somebody drops out after the plan ==');
  {
    const envF0 = await planOf(dateC);
    const carrying = assignmentsOf(envF0).filter((a) => a.stops.length > 0);
    ok('somebody is carrying orders to drop out', carrying.length > 0, carrying.length);
    const victim = carrying[0] || { driver_id: null, stops: [] };
    const victimIds = victim.stops.map((s) => s.order_id);
    const boardF0 = await api('/api/operator/assignment-board?date=' + dateC);
    const victimName = ((boardF0.data.drivers || []).find((d) => d.driver_id === victim.driver_id) || {}).driver_name || '';

    await api('/api/operator/availability', { body: {
      date: dateC, driver_id: victim.driver_id, response: 'NO' } });
    await openDay(dateC);
    await refreshDay();

    const envF = await planOf(dateC);
    const boardF = await api('/api/operator/assignment-board?date=' + dateC);
    const unF = unassignedOf(envF).map((u) => u.order_id);
    const surfaced = await js(`(function(){
      return {
        noDriver: [].slice.call(document.querySelectorAll('#wsAttn .attn-item')).filter(function(it){
          return /has no driver/.test((it.querySelector('strong')||{}).textContent||''); }).map(function(it){
          return (it.querySelector('[data-act="order-edit"]')||{getAttribute:function(){return null}}).getAttribute('data-id'); }),
        /* The plan itself, without the crew control (#crewCtl, SAT-CREW 9/29 on main), which names a
           driver who said NO on purpose: "Not committed for this day ... <name> (no)". That sentence
           is the truth about why he is off the plan, not him being on it. */
        planText: (function(){ var w = document.getElementById('wsPlan'); if (!w) return '';
          var c = w.cloneNode(true); var crew = c.querySelector('#crewCtl'); if (crew) crew.remove(); return c.textContent || ''; })(),
        crewSays: ((document.querySelector('#wsPlan .crew-notcommitted')||{}).textContent || ''),
        counts: ((document.querySelector('#wsAvail .avl-counts')||{}).textContent||'').trim()
      };
    })()`);
    const primaryF = await primaryLabels();
    /* 5.0H.81D: "Before this day can be sent" → #wsAttn items for deliveries nobody can take, with one primary;
       when the rest of the fleet still carries everything, the plan simply no longer needs them. */
    ok('the day now shows what the drop-out left behind',
      unF.length
        ? surfaced.noDriver.length === Math.min(unF.length, 5) && surfaced.noDriver.every((id) => unF.includes(id)) &&
          JSON.stringify(primaryF) === JSON.stringify(['OPEN ORDER'])
        : surfaced.noDriver.length === 0 && JSON.stringify(primaryF) === JSON.stringify(['REVIEW PLAN']),
      { serverUnassigned: unF, dom: surfaced.noDriver, primary: primaryF });
    /* 5.0H.81D: naming the driver → the plan the workspace draws no longer contains them. */
    ok('  and the driver who dropped out is off the plan',
      !!victimName && !assignmentsOf(envF).some((a) => a.driver_id === victim.driver_id && a.stops.length > 0) &&
      surfaced.planText.indexOf(victimName) === -1, { victimName });
    ok('  and the crew control says why, by name: not committed, answered no',
      !!victimName && surfaced.crewSays.indexOf(victimName + ' (no)') !== -1, { crewSays: surfaced.crewSays.slice(0, 300) });
    const noOnBoard = (boardF.data.drivers || []).filter((d) => d.availability === 'NO').length;
    ok('  saying why: availability counts them among the no answers',
      ((boardF.data.drivers || []).find((d) => d.driver_id === victim.driver_id) || {}).availability === 'NO' &&
      /* 5.0H.81D loop 1: counts are labelled ("N yes · N no · N not asked"), read by label. */
      Number((String(surfaced.counts).match(/(\d+) no\b/) || [])[1]) === noOnBoard, { counts: surfaced.counts, noOnBoard });

    /* 5.0H.81D: "Fix:" → the availability sheet shows their CAN'T answer, with CAN DRIVE one tap away. */
    await click('#wsAvail [data-act="open-availability"]');
    ok('  and how to fix it',
      await waitFor(`document.querySelector('#opSheet [data-act="avail-set"][data-response="NO"][data-driver=${JSON.stringify(victim.driver_id)}].btn--danger') &&
        document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(victim.driver_id)}]')`));

    /* 5.0H.81D: board drafts → every order they carried is still placed or named as unplaced by the server. */
    eq('their orders are NOT silently dropped',
      victimIds.filter((id) => placedIds(envF).includes(id) || unF.includes(id)).length,
      victimIds.length);
    /* 5.0H.81D: board.can_approve → the plan they were on is refused by the server. */
    const stale = await api('/api/operator/plan', { method: 'POST', body: {
      date: dateC, action: 'APPROVE_ALL', plan_id: envF0.plan_id,
      server_plan_token: envF0.server_plan_token,
      input_hash: envF0.input_hash, plan_fingerprint: envF0.plan_fingerprint,
      idempotency_key: 'uisch-f-' + stamp,
      assignments: assignmentsOf(envF0).map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
    ok('  and the day knows the plan they were on cannot be approved', stale.status >= 400,
      { status: stale.status, body: JSON.stringify(stale.data).slice(0, 200) });
    artifacts.push(await chrome.screenshot('sch-f-driver-dropped'));

    /* Put them back — by tapping, the way Harlan would — so the day is repairable. */
    await click('#opSheet [data-act="avail-set"][data-response="YES"][data-driver="' + victim.driver_id + '"]');
    const backYes = await until(async () => {
      const b = await api('/api/operator/availability?date=' + dateC);
      return ((b.data && b.data.drivers) || []).some((d) => d.driver_id === victim.driver_id && d.response === 'YES');
    });
    const envR = await planOf(dateC);
    /* 5.0H.81D: board.blockers → the server plan with nothing unplaced and no day blocker. */
    ok('recording them as available again clears the blocker',
      backYes && unassignedOf(envR).length === 0 && blockersOf(envR).length === 0,
      { backYes, unassigned: unassignedOf(envR).length, blockers: blockersOf(envR).map((b) => b.kind) });
    await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();else{var s=document.getElementById('opSheet');if(s)s.remove();}return 1;})()`);
    await wait(600);
    /* 5.0H.81D: board.can_approve → REVIEW offers APPROVE & SEND and no "Fix that before sending". */
    ok('  and the day can be approved',
      await openReview() &&
      await waitFor(`document.querySelector('#reviewBar [data-act="approve-all"]') && !/Fix that before sending/.test(document.getElementById('reviewBar').textContent)`, 30000),
      await js(`((document.getElementById('reviewBar')||{}).textContent||'').trim()`));
    await click('[data-act="close-review"]');
    await wait(600);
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
        /* SCOPED TO THE SHEET THIS BLOCK IS ABOUT (5.0H.55). */
        yes: sheet ? sheet.querySelectorAll('[data-act="avail-set"][data-response="YES"]').length : 0,
        no: sheet ? sheet.querySelectorAll('[data-act="avail-set"][data-response="NO"]').length : 0,
        /* availability-truth-1 (contract): the third button is NOT ASKED (response NOT_ASKED), no longer PENDING. */
        unknown: sheet ? sheet.querySelectorAll('[data-act="avail-set"][data-response="NOT_ASKED"]').length : 0,
        askBtn: !!document.querySelector('#sheetBody [data-act="outreach-open"]'),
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
    ok('  with CAN DRIVE / CAN\u2019T DRIVE / NOT ASKED per driver',
      av.yes > 0 && av.no === av.yes && av.unknown === av.yes, av);
    ok('  and the list is the people in play, not the whole roster',
      av.inPlayRows > 0 && av.inPlayRows <= 40,
      { inPlay: av.inPlayRows, total: av.yes });
    ok('  and ASK DRIVERS on it', av.askBtn, av);
    ok('  saying it changes this day only', av.saysThisDay, av);
    artifacts.push(await chrome.screenshot('sch-availability'));

    /* ASK DRIVERS goes to the ONE group text (owner rule 2026-10-11): the drivers sheet with TEXT THE TEAM / I SENT IT.
       The older ASK DRIVERS sheet with its own drafted message and COPY THE MESSAGE is deleted. */
    await chrome.eval(`(function(){
      document.querySelector('#sheetBody [data-act="outreach-open"]').click(); return 1;})()`);
    await wait(2500);
    const ask = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.innerText : '';
      return JSON.stringify({
        oldSheet: !!document.getElementById('askText') || /COPY THE MESSAGE/i.test(text),
        groupText: /TEXT THE (TEAM|REST)|EVERYONE/.test(text) && !!body.querySelector('[data-round]'),
        saysNotSent: /HSF does not send these/i.test(text),
        claimsToSend: /\\bwill send\\b|\\bsent to\\b/i.test(text)
      });
    })()`));
    ok('ASK DRIVERS opens the one group text', ask.groupText, ask);
    ok('  not the deleted ASK DRIVERS sheet with its own message', ask.oldSheet === false, ask);
    ok('  and says plainly that HSF does not send it', ask.saysNotSent, ask);
    eq('  never claiming it sent anything', ask.claimsToSend, false);
    await chrome.eval(`(function(){
      var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
  }

  /* ======================================================================
     N — APPROVAL ACCOUNTS FOR EVERY ORDER EXACTLY ONCE
     ====================================================================== */
  console.log('\n== N: the whole-day approval ==');
  {
    const offered = await api('/api/operator/plan?date=' + dateA);
    /* 5.0H.81D: board.can_approve → nothing unplaced, no day blocker, and REVIEW offers APPROVE & SEND. */
    await openDay(dateA);
    ok('the day is ready to approve',
      !!(offered.data && offered.data.plan) && unassignedOf(offered.data).length === 0 &&
      blockersOf(offered.data).length === 0 && await openReview() &&
      await waitFor(`document.querySelector('#reviewBar [data-act="approve-all"]')`, 30000),
      { unassigned: unassignedOf(offered.data).length, blockers: blockersOf(offered.data).map((b) => b.kind) });
    await click('[data-act="close-review"]');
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
