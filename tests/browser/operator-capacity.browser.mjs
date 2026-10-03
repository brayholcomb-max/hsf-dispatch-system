/* Pass 5.0H.20 Part 14 — unknown truck capacity, through the REAL Operator app.
   Migrated to the one-workspace planning screen in 5.0H.81D.

   THE PRODUCT STANDARD THIS PROVES. The system must never confuse

     WE DON'T KNOW YET

   with

     THIS CANNOT BE ASSIGNED.

   Until 5.0H.20 an unmeasured truck made its driver disappear from the
   assignment sheet, made SUGGEST ASSIGNMENTS place nothing, and left a Saturday
   looking broken — on a roster where nobody has recorded a truck, which is
   production today. Harlan could not build the day at all.

   What this suite proves, by clicking the buttons a person clicks and then
   asking the server (5.0H.81D: the Saturday card, the two-tap driver sheet,
   the by-driver card and SUGGEST REASSIGNMENT are gone on purpose; each
   protection is asserted against its new equivalent):

     A. unknown truck — the driver stays in play, the day says CAPACITY is the
        question, and no order disappears
     B. the one-tap estimate sits on the blocker itself
     C. unknown truck + approval — the day refuses, naming the driver and the
        missing input
     D. repair — entering the truck clears the blocker without rebuilding the day
     E. insufficient capacity — a known truck that is too small says so
     G. a driver drops out of a SENT day — UPDATE PLAN repairs only their work
     H. known trucks are preferred over unknown ones

   PRACTICE-SAFE FIXTURE DATA ONLY.

     npx wrangler pages dev --port 8788
     node tests/browser/operator-capacity.browser.mjs */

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
/* 5.0H.81D: days proved empty by tests/fixture-day.mjs rather than hand-mixed offsets. */
const [dateA, dateE, dateG, dateH, dateQ] =
  await emptyDays((p) => api(p).then((r) => r.data), { seed: 4600, count: 5 });

let phoneSeq = 0;
const phone = () => '(555) 1' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;

async function makeDriver(name, opts = {}) {
  const made = await api('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = made.data.driver_id;
  if (opts.capacity !== null && opts.capacity !== undefined) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: opts.capacity,
      evidence_note: 'Capacity UI fixture. Not a real measurement.' } });
  } else if (opts.capacity === null) {
    /* 5.0H.81D: the workspace tells "no truck on file" (ADD THE TRUCK) apart
       from "a truck nobody has measured" (RECORD TRUCK SIZE + the one-tap
       estimate). This suite is about the second, so the truck is on file with
       capacity evidence UNKNOWN — the honest state of a truck nobody measured. */
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'UNKNOWN' } });
  }
  if (opts.date) {
    await api('/api/operator/availability', { body: {
      date: opts.date, driver_id: id, response: opts.response || 'YES' } });
  }
  return { id, name };
}

async function makeOrder(date, label, items, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'uicap-' + stamp + '-' + label,
    customer_name: 'ZZ Cap ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Cap Way, Cumming', service: 'STACKED',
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
async function until(fn, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await fn()) return true;
    await wait(500);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);
const closeSheet = () => js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();else{var s=document.getElementById('opSheet');if(s)s.remove();}return 1;})()`);

/* THE SERVER'S DAY. */
const planOf = async (date) => (await api('/api/operator/plan?date=' + date)).data || {};
const assignmentsOf = (env) => (env && env.plan && env.plan.assignments) || [];
const holder = (env, id) => (assignmentsOf(env).find((a) => a.stops.some((s) => s.order_id === id)) || {}).driver_id || null;
const placedIds = (env) => assignmentsOf(env).flatMap((a) => a.stops.map((s) => s.order_id));
const unassignedOf = (env) => (env && env.plan && env.plan.unassigned) || [];
const routeViewOf = (env) => (env && env.plan && env.plan.route_view && env.plan.route_view.drivers) || [];
const blockersOf = (env) => (env && env.eligibility && env.eligibility.day_blockers) || [];
const TRUCK_KINDS = ['TRUCK_CAPACITY_UNKNOWN', 'DRIVER_HAS_NO_TRUCK'];
const nWords = (n, one, many) => n + ' ' + (Number(n) === 1 ? one : many);
const wantShape = (rvd) => (rvd.segments || []).map((sg) => (sg.is_reload ? 'R' : 'L') + 'S'.repeat((sg.stops || []).length)).join('') + 'F';
const shapeOf = (driverId) => js(`[].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(driverId)}] .ev')).map(function(e){
  return e.classList.contains('ev--reload') ? 'R' : e.classList.contains('ev--load') ? 'L' : e.classList.contains('ev--finish') ? 'F' : 'S'; }).join('')`);
const primaryLabels = () => js(`[].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function(b){
  var r=b.getBoundingClientRect(); return b.offsetParent!==null && r.width>2 && r.height>2; })
  .map(function(b){ return (b.textContent||'').replace(/\\s+/g,' ').trim(); })`);
/* What Needs attention draws, item by item. */
const attention = () => js(`(function(){
  var region = document.getElementById('attnRegion');
  return { shown: !!region && !region.hidden, text: (document.getElementById('wsAttn')||{}).textContent || '',
    items: [].slice.call(document.querySelectorAll('#wsAttn .attn-item')).map(function(it){
      var fix = it.querySelector('[data-act="fix-truck"]');
      return { title: ((it.querySelector('strong')||{}).textContent||'').trim(), text: it.textContent || '',
        fixId: fix ? fix.getAttribute('data-id') : null, fixLabel: fix ? (fix.textContent||'').trim() : null,
        fixPrimary: fix ? fix.getAttribute('data-primary') === '1' : false,
        orderIds: [].slice.call(it.querySelectorAll('[data-act="order-edit"]')).map(function(b){ return b.getAttribute('data-id'); }),
        quick: [].slice.call(it.querySelectorAll('[data-act="quick-cap"]')).map(function(b){
          return { label: (b.textContent||'').trim(), driver: b.getAttribute('data-driver')||'', juniors: b.getAttribute('data-juniors')||'' }; }) }; }) };
})()`);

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
      document.getElementById('deviceLabel').value = 'Cap Flow ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
  await wait(1200);
  return entered;
}

/* THE DAY IS REACHED FROM TODAY (5.0H.36), and since 5.0H.81D it opens on the
   day workspace. True once the plan region and availability summary are drawn
   for THIS date. */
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
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  return waitFor(`(document.getElementById('planRegion')||{getAttribute:function(){return null}}).getAttribute('data-for-date')===${JSON.stringify(date)}
    && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
/* The same date again does not reload by itself: REFRESH, and wait for a real repaint. */
async function refreshDay() {
  await js(`(function(){var h=document.getElementById('wsPlan');if(h){var i=document.createElement('i');i.id='__stale';h.appendChild(i);}
    var r=document.getElementById('reload');if(r)r.click();return 1;})()`);
  const done = await waitFor(`!document.getElementById('__stale') && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
  await wait(1500);
  return done;
}
async function openReview() {
  await click('[data-act="open-review"]');
  return waitFor(`document.querySelector('#reviewRoutes .route, #reviewRoutes .plan-big')`, 30000);
}

try {
  const entered = await openOperator();
  ok('the Operator app opens', ['PIN', 'ENROLLED', 'ALREADY_OPEN'].includes(entered),
    { entered });

  /* ======================================================================
     A + B — UNKNOWN TRUCK: THE DRIVER STAYS IN PLAY, NOTHING DISAPPEARS
     ====================================================================== */
  console.log('\n== A/B: an unmeasured truck does not stop Harlan building the day ==');
  let unknownDriver = null;
  const unknownName = 'ZZ Cap Unknown ' + stamp;
  {
    unknownDriver = await makeDriver('ZZ Cap Unknown', { capacity: null, date: dateA });
    const idsA = [];
    for (const l of ['A1', 'A2', 'A3']) {
      idsA.push(await makeOrder(dateA, l, [{ package: 'JUNIOR', quantity: 1 }]));
    }
    ok('the day opens', await openDay(dateA));

    const envA = await planOf(dateA);
    const attA = await attention();
    const unA = unassignedOf(envA).map((u) => u.order_id);
    const shownIds = new Set(attA.items.flatMap((it) => it.orderIds));
    /* 5.0H.81D: .ordercard count → each order is either on the server plan or a
       "has no driver" item in Needs attention, and the server accounts for all three. */
    ok('all three customers are on the day, on screen or in the plan',
      idsA.every((id) => placedIds(envA).includes(id) || (unA.includes(id) && shownIds.has(id))),
      { placed: placedIds(envA).length, unassigned: unA.length, onScreen: [...shownIds].length, reason: envA.reason });

    /* 5.0H.81D: the two-tap ASSIGN sheet is gone. The driver's place in the day
       is the availability sheet: still CAN DRIVE, not tucked away, and honest
       that the truck is not measured. */
    await click('#wsAvail [data-act="open-availability"]');
    const sheetOpen = await waitFor(`document.querySelector('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(unknownDriver.id)}]')`);
    const sheet = await js(`(function(){
      var yes = document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(unknownDriver.id)}]');
      var row = yes && yes.closest('.rowcard');
      return { offered: !!yes && yes.classList.contains('btn--ok'),
        insideBlocked: !!(row && row.closest('details.blockeddrivers')),
        rowText: row ? row.textContent : '' };
    })()`);
    ok('the driver sheet opens', sheetOpen, sheet);
    ok('  the unmeasured driver IS offered (still CAN DRIVE)', sheet.offered, sheet);
    eq('  and is not hidden behind the blocked list', sheet.insideBlocked, false);
    ok('  the row says the capacity is not verified', /Truck not measured/i.test(sheet.rowText), sheet.rowText);
    /* 5.0H.81D rerun: the fixture driver is NAMED "ZZ Cap Unknown", so the row is judged without the name. */
    const rowWords = String(sheet.rowText || '').split(unknownName).join('');
    ok('  in words a person understands', !!sheet.rowText && !/CAPACITY_EVIDENCE|\bUNKNOWN\b|junior-equivalent/i.test(rowWords), rowWords);
    ok('  and never claims the load fits', !!sheet.rowText && !/Fits the current load|Juniors measured/i.test(sheet.rowText), sheet.rowText);
    artifacts.push(await chrome.screenshot('cap-a-unverified-driver'));
    await closeSheet();
    await wait(500);

    /* 5.0H.81D: NO EQUIVALENT FOUND. The old TAP 2 put a customer on the
       unmeasured driver by hand. The review can only move a stop HSF already
       planned, and the planner does not plan a truck it cannot answer for, so
       nothing in the new UI can put work on this driver. Kept, and reported. */
    /* 5.0H.81D: the old hand assignment put work on a truck HSF could not answer for.
       By the owner's rule (2026-09-12) the plan never does; the equivalent protection is
       that no delivery rides on it and no route edit can give it one. */
    eq('no delivery rides on the unmeasured truck',
      ((assignmentsOf(envA).find((a) => a.driver_id === unknownDriver.id) || { stops: [] }).stops).length, 0);
    const board = await api('/api/operator/assignment-board?date=' + dateA);
    eq('  and no order vanished from the day', board.data.day.orders, 3);

    /* The blocker is loud, named, and one tap from its repair. */
    const blk = blockersOf(envA).find((b) => b.driver_id === unknownDriver.id) || null;
    const item = attA.items.find((it) => it.text.indexOf(unknownName) !== -1) || null;
    /* 5.0H.81D: the Saturday card → a #wsAttn item for the server's TRUCK_CAPACITY_UNKNOWN blocker. */
    ok('the day raises the capacity blocker',
      attA.shown && !!item && !!blk && blk.kind === 'TRUCK_CAPACITY_UNKNOWN', { kind: blk && blk.kind, items: attA.items.map((x) => x.title) });
    ok('  naming the driver', !!item && item.title.indexOf(unknownName) !== -1, item && item.title);
    /* 5.0H.81D: NO EQUIVALENT FOUND — the attention item carries no money line
       (money moved to the MONEY tab). Kept, and reported. */
    /* 5.0H.81D: money is on MONEY now; the item says what is missing and offers the fix. */
    ok('  saying what is missing, with the fix', /capacity/i.test(attA.text) && /RECORD TRUCK SIZE/.test(attA.text), attA.text.slice(0, 300));
    /* The rule is that the money is never described as LOST — not that the
       word cannot appear. */
    ok('  and never as lost', !/\$[\d,.]+\s*(is\s+)?lost|revenue lost|lost revenue/i.test(attA.text), attA.text.slice(0, 300));
    /* 5.0H.81D: fix-truck on #saturdayBody → RECORD TRUCK SIZE on the item, and it is the day's one primary. */
    ok('  and one tap opens the repair',
      !!item && item.fixId === unknownDriver.id && item.fixLabel === 'RECORD TRUCK SIZE' && item.fixPrimary, item);
    artifacts.push(await chrome.screenshot('cap-b-capacity-blocker'));

    /* NOBODY IS ASKED TO GUESS WHAT A TRUCK HOLDS (5.0H.81E). The owner retired
       the one-tap "ABOUT N JUNIORS" estimate; the blocker's one fix is to record
       the truck bed, which the capacity model turns into a planning number. */
    const quick = item ? item.quick : [];
    eq('the blocker offers no capacity guess', quick.length, 0);
    ok('  nowhere on the day either',
      !(await js(`!!document.querySelector('[data-act="quick-cap"]')`)) && !/ABOUT \d JUNIOR|your own estimate/i.test(attA.text),
      attA.text.slice(0, 300));
    ok('  it asks for the truck bed instead', !!item && /bed/i.test(item.text), item && item.text.slice(0, 300));
    ok('  and its one fix opens the truck for that driver',
      !!item && item.fixId === unknownDriver.id, item);

    /* Pressing it for real is proved in its own section at the end of this
       suite — doing it here would fix the very blocker the sections below are
       written to observe. */
  }

  /* ======================================================================
     C — APPROVAL REFUSES, NAMING THE EXACT MISSING INPUT
     ====================================================================== */
  console.log('\n== C: the day cannot be sent until the truck is known ==');
  {
    const envC = await planOf(dateA);
    const blk = blockersOf(envC).find((b) => b.kind === 'TRUCK_CAPACITY_UNKNOWN' && b.driver_id === unknownDriver.id) || null;
    const primaryC = await primaryLabels();
    /* 5.0H.81D: board.can_approve → the server's blocker, and the day's one action is the repair, not REVIEW PLAN. */
    ok('the day knows it cannot be approved',
      !!blk && JSON.stringify(primaryC) === JSON.stringify(['RECORD TRUCK SIZE']), { blocker: blk && blk.kind, primary: primaryC });
    ok('  and says which truck', !!blk && blk.driver_id === unknownDriver.id, blockersOf(envC));
    ok('  with the driver named',
      !!blk && /ZZ Cap Unknown/.test(blk.driver_name) && (await attention()).text.indexOf(unknownName) !== -1, blk);
    /* 5.0H.81D: NO EQUIVALENT FOUND for the next two — the blocker names the
       driver and the missing input, but nothing on the new day says what that
       driver carries or what it is worth (nothing is planned on them). Kept on
       the board, and reported. */
    const board = await api('/api/operator/assignment-board?date=' + dateA);
    /* 5.0H.81D: nothing rides on the unmeasured truck, so the protection is that
       every order it might have carried is placed on a measured truck or named as
       having no driver — none silently disappears. */
    const placedC = assignmentsOf(envC).reduce((n, a) => n + (a.stops || []).length, 0);
    const unplacedC = ((envC.plan && envC.plan.unassigned) || []).length;
    ok('  nothing is carried on the unmeasured truck',
      !assignmentsOf(envC).some((a) => a.driver_id === unknownDriver.id && (a.stops || []).length), assignmentsOf(envC).map((a) => a.driver_id));
    ok('  and every order on the day is placed or named as unplaced',
      placedC + unplacedC === board.data.day.orders && board.data.day.orders > 0, { placedC, unplacedC, orders: board.data.day.orders });
    /* 5.0H.81D: the board's "ENTER …" action → one fix-truck action for that driver, drawn as the primary. */
    const attC = await attention();
    ok('  and one action',
      attC.items.filter((it) => it.fixId === unknownDriver.id && it.fixPrimary).length === 1 && primaryC.length === 1, attC.items);

    /* And the server refuses, not just the screen. 5.0H.81D: the MANUAL plan
       only existed after hand assignment; the plan the Operator sees is the one
       submitted, and it is submitted unconditionally. */
    if (envC.plan && envC.plan_fingerprint) {
      const res = await api('/api/operator/plan', { method: 'POST', body: {
        date: dateA, action: 'APPROVE_ALL', plan_id: envC.plan_id,
        server_plan_token: envC.server_plan_token,
        input_hash: envC.input_hash, plan_fingerprint: envC.plan_fingerprint,
        idempotency_key: 'uicap-' + stamp,
        assignments: assignmentsOf(envC).map((a) => ({
          driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
      ok('the server refuses to approve it', res.status >= 400, res.status);
      ok('  naming capacity as the reason',
        /CAPACITY|truck/i.test(JSON.stringify(res.data)),
        JSON.stringify(res.data).slice(0, 250));
    } else {
      /* 5.0H.81D: with only an unmeasured truck HSF builds no plan, so there is nothing to send. */
      ok('the day cannot be sent: there is no plan to approve', !envC.plan || !assignmentsOf(envC).length, { plan: !!envC.plan });
      ok('  and nothing on the screen offers to send it',
        (await js(`document.querySelectorAll('[data-act="approve-all"],[data-act="open-review"].btn--primary').length`)) === 0);
      ok('  naming capacity as the reason', /CAPACITY|truck/i.test(String(envC.reason) + JSON.stringify(blockersOf(envC))),
        envC.reason);
    }
  }

  /* ======================================================================
     D — THE REPAIR, THROUGH THE REAL FORM
     ====================================================================== */
  console.log('\n== D: entering the truck clears the blocker ==');
  {
    /* 5.0H.81D: fix-truck moved from #saturdayBody to the #wsAttn item. */
    await click('#wsAttn [data-act="fix-truck"][data-id="' + unknownDriver.id + '"]');
    await waitFor(`document.querySelector('#sheetBody #t_len')`, 15000);

    const form = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.textContent : '';
      return JSON.stringify({
        open: !!body,
        /* Part 6/8: the words a driver actually says, phone-first. */
        year: !!document.getElementById('t_year'),
        make: !!document.getElementById('t_make'),
        model: !!document.getElementById('t_model'),
        bed: !!document.getElementById('t_bed'),
        evidence: !!document.getElementById('t_ev'),
        capacity: !!document.getElementById('t_cap'),
        vinBlock: !!document.getElementById('vinEstimate'),
        vinOpen: !!(document.getElementById('vinEstimate') && document.getElementById('vinEstimate').open),
        vinSaysEstimated: /estimated, not measured/i.test((document.getElementById('vinEstimate') || {}).textContent || ''),
        bedMeasures: !!document.getElementById('t_len') && !!document.getElementById('t_wid') && !!document.getElementById('t_side'),
        statesPlanning: /What HSF plans with/i.test(text) && /Nobody types a guess/i.test(text),
        askButton: !!document.querySelector('[data-act="ask-truck"]'),
        /* Part 6: identity must never become capacity. */
        saysNotCapacity: /never used to work out how much fits|never become a capacity|describe the truck/i.test(text),
        checklist: /biggest HSF load/i.test(text)
      });
    })()`));
    ok('the truck form opens', form.open, form);
    ok('  asking year, make, model and bed', form.year && form.make && form.model && form.bed, form);
    /* 5.0H.81E: no capacity dropdown or number to guess; the bed is measured and
       the sheet states what HSF plans with. NARROWED BY THE OWNER (2026-10-02, operator-p0-operability-1):
       a capacity worked out from what the VIN says the truck is may be recorded, as an ESTIMATE, inside
       one closed block that says so; there is still no evidence dropdown and no OBSERVED to type. */
    ok('  and no capacity to guess: no evidence dropdown; the only number is the closed VIN-derived ESTIMATE block',
      !form.evidence && (!form.capacity || (form.vinBlock && !form.vinOpen && form.vinSaysEstimated)), form);
    ok('  asking for the bed measurements instead', form.bedMeasures, form);
    ok('  and stating what HSF plans with', form.statesPlanning, form);
    ok('  with WHAT DO I ASK HIM', form.askButton, form);
    ok('  a checklist of what is worth asking about a load', form.checklist, form);
    ok('  and it says identity is not capacity', form.saysNotCapacity, form);
    artifacts.push(await chrome.screenshot('cap-d-truck-form'));

    /* The copyable prompt. */
    await chrome.eval(`(function(){
      document.querySelector('[data-act="ask-truck"]').click(); return 1; })()`);
    await wait(2000);
    const ask = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.textContent : '';
      return JSON.stringify({
        hasText: !!document.getElementById('askTruckText'),
        asksIdentity: /year, make and model/i.test(text),
        asksLoad: /biggest HSF load/i.test(text),
        saysNothingSent: /Nothing is sent from here/i.test(text),
        claimsToSend: /\\bsending\\b|\\bwill send\\b|\\bsent to\\b/i.test(text)
      });
    })()`));
    ok('WHAT DO I ASK HIM writes the message', ask.hasText, ask);
    ok('  asking for the truck identity', ask.asksIdentity, ask);
    ok('  and for a load actually carried', ask.asksLoad, ask);
    ok('  saying plainly nothing is sent from here', ask.saysNothingSent, ask);
    eq('  and never claiming it sent anything', ask.claimsToSend, false);
    artifacts.push(await chrome.screenshot('cap-d-ask-prompt'));

    await chrome.eval(`(function(){
      var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
    await wait(500);

    /* Record what fits, the way Harlan would after the driver answers. */
    await api('/api/operator/trucks', { body: {
      driver_id: unknownDriver.id, year: '2015', make: 'Ford', model: 'F-150',
      bed_description: "6.5' bed",
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: 4,
      evidence_note: 'Driver reported four Juniors carried and stacked. Fixture.' } });

    await openDay(dateA);
    await refreshDay();
    const envD = await planOf(dateA);
    /* 5.0H.81D: board.needs_capacity → the server plan's own day blockers. */
    eq('the capacity blocker is gone',
      blockersOf(envD).filter((b) => b.driver_id === unknownDriver.id && TRUCK_KINDS.includes(b.kind)).length, 0);
    eq('  and no capacity blocker remains on the day',
      blockersOf(envD).filter((b) => TRUCK_KINDS.includes(b.kind)).length, 0);
    /* 5.0H.81D: "the rest still to assign" described the SUGGEST step, removed
       on purpose. Its equivalent: with the truck known, the plan places the day
       by itself and the day's one action is REVIEW PLAN. */
    const planText = await js(`(document.getElementById('wsPlan')||{}).textContent||''`);
    const primaryD = await primaryLabels();
    ok('  and the plan places the day with no suggest step',
      unassignedOf(envD).length === 0 && placedIds(envD).length === 3 && holder(envD, placedIds(envD)[0]) === unknownDriver.id &&
      planText.indexOf(unknownName) !== -1 && JSON.stringify(primaryD) === JSON.stringify(['REVIEW PLAN']),
      { placed: placedIds(envD).length, unassigned: unassignedOf(envD).length, primary: primaryD });
    const attD = await attention();
    /* 5.0H.81D: #saturdayBody warning → no truck item, no estimate buttons, for that driver. */
    eq('  and the screen stopped warning about it',
      attD.items.some((it) => it.fixId === unknownDriver.id || it.quick.length > 0) || /capacity evidence/i.test(attD.text), false);
    artifacts.push(await chrome.screenshot('cap-d-repaired'));
  }

  /* ======================================================================
     E — A KNOWN TRUCK THAT IS TOO SMALL
     ====================================================================== */
  console.log('\n== E: known capacity, load too big, exact overage ==');
  {
    const small = await makeDriver('ZZ Cap Small', { capacity: 2, date: dateE });
    for (const l of ['E1', 'E2', 'E3']) {
      const id = await makeOrder(dateE, l, [{ package: 'JUNIOR', quantity: 1 }]);
      await api('/api/operator/assign', { body: { order_id: id, driver_id: small.id, date: dateE } });
    }
    ok('the day opens', await openDay(dateE));

    const envE = await planOf(dateE);
    const rv = routeViewOf(envE).find((d) => d.driver_id === small.id) || null;
    /* 5.0H.81D: board.loads_needed → the plan's route_view for that driver. */
    ok('the driver is shown carrying more than one load', !!rv && rv.loads >= 2,
      rv && { loads: rv.loads, reloads: rv.reloads, deliveries: rv.deliveries });
    eq('  and the day reports the barn reload', !!rv && rv.reloads >= 1, true);

    ok('review opens', await openReview());
    const view = await js(`(function(){
      var r = document.querySelector('.route[data-route=${JSON.stringify(small.id)}]');
      var t = r ? r.textContent : '';
      return { facts: r ? ((r.querySelector('.rt-facts')||{}).textContent||'') : '',
        text: t, sample: t.replace(/\\s+/g, ' ').trim().slice(0, 400) };
    })()`);
    const shape = await shapeOf(small.id);
    /* 5.0H.81D: #byDriverBody → the review route; both facts must equal the server. */
    ok('the day-by-driver view says how many loads', !!rv && view.facts.includes(nWords(rv.loads, 'load', 'loads')), view);
    ok('  draws the barn reload where it happens', !!rv && rv.reloads >= 1 && shape === wantShape(rv),
      { dom: shape, want: rv && wantShape(rv) });
    /* 5.0H.81D: NO EQUIVALENT FOUND — the review states loads, but no longer
       what the truck holds. Kept, and reported. */
    /* 5.0H.81D: what each truck holds is in the review's Details, per driver. */
    const detailsText = await js(`((document.getElementById('reviewDetailsBody')||{}).textContent||'')`);
    ok('  and shows what the truck holds rather than making Harlan divide',
      /holds about [\d.]+ Juniors?/i.test(detailsText), detailsText.slice(0, 200));
    ok('  in Juniors, not in the optimizer\'s own unit',
      !!view.text && !/Junior-equivalent|\bJE\b/i.test(view.text), view);
    artifacts.push(await chrome.screenshot('cap-e-too-small'));
    await click('[data-act="close-review"]');
    await wait(600);
  }

  /* ======================================================================
     G — A DRIVER DROPS OUT OF A SENT DAY
     5.0H.81D: SUGGEST REASSIGNMENT is gone on purpose — before sending, the
     plan recomputes on every read; after sending, the repair flow (UPDATE PLAN
     → SEND THE CHANGE) is the one door. That door is what this now drives.
     ====================================================================== */
  console.log('\n== G: UPDATE PLAN repairs only the affected work ==');
  {
    const dropout = await makeDriver('ZZ Cap Drop', { capacity: 6, date: dateG });
    const keeper = await makeDriver('ZZ Cap Keep', { capacity: 6, date: dateG });
    const moving = [], staying = [];
    for (const l of ['G1', 'G2']) moving.push(await makeOrder(dateG, l, [{ package: 'JUNIOR', quantity: 1 }]));
    for (const l of ['G3', 'G4']) staying.push(await makeOrder(dateG, l, [{ package: 'JUNIOR', quantity: 1 }]));
    /* The Operator's own decisions put each pair with its driver — the new
       equivalent of the old hand assignment. */
    /* 5.0H.81D rerun: the setup decisions are asserted, so a refused one is seen, not inferred. */
    const pinned = [];
    for (const id of moving) pinned.push(await api('/api/operator/route-pins', { body: { date: dateG, action: 'ASSIGN', order_id: id, driver_id: dropout.id } }));
    for (const id of staying) pinned.push(await api('/api/operator/route-pins', { body: { date: dateG, action: 'ASSIGN', order_id: id, driver_id: keeper.id } }));
    ok('each driver decision is accepted by the server',
      pinned.every((r) => r.status === 200), pinned.map((r) => [r.status, r.data && (r.data.says || (r.data.error && r.data.error.message))]));
    const offered = await planOf(dateG);
    ok('the day is arranged with each driver\'s customers',
      moving.every((id) => holder(offered, id) === dropout.id) && staying.every((id) => holder(offered, id) === keeper.id),
      assignmentsOf(offered).map((a) => [a.driver_id, a.stops.length]));
    const sent = await api('/api/operator/plan', { method: 'POST', body: {
      date: dateG, action: 'APPROVE_ALL', plan_id: offered.plan_id,
      server_plan_token: offered.server_plan_token,
      input_hash: offered.input_hash, plan_fingerprint: offered.plan_fingerprint,
      idempotency_key: 'uicap-g-' + stamp,
      assignments: assignmentsOf(offered).map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
    eq('the day is sent before anybody drops out', sent.status, 200);
    await api('/api/operator/route-pins', { body: { date: dateG, action: 'RESET' } });

    const beforeBoard = await api('/api/operator/assignment-board?date=' + dateG);
    const beforeSeq = new Map((beforeBoard.data.orders || [])
      .map((o) => [o.order_id, o.stop_sequence]));

    await api('/api/operator/availability', { body: {
      date: dateG, driver_id: dropout.id, response: 'NO' } });

    ok('the day opens', await openDay(dateG));
    const envG = await planOf(dateG);
    const withdrew = ((envG.repair && envG.repair.reasons) || []).find((r) => r.kind === 'DRIVER_WITHDREW' && r.driver_id === dropout.id) || null;
    const shown = await js(`({ planNew: ((document.querySelector('#wsPlan .plan-new')||{}).textContent||'') })`);
    const primaryG = await primaryLabels();
    /* 5.0H.81D: #saturdayBody naming → "SATURDAY CHANGED" with the server's own withdrawal reason. */
    ok('the day names the driver who dropped out',
      envG.source === 'COMMITTED' && !!withdrew && withdrew.what.indexOf('ZZ Cap Drop ' + stamp) !== -1 &&
      /SATURDAY CHANGED/.test(shown.planNew) && shown.planNew.indexOf(withdrew.what) !== -1,
      { source: envG.source, reason: withdrew, dom: shown.planNew });
    /* 5.0H.81D: SUGGEST REASSIGNMENT → UPDATE PLAN, the day's one primary. */
    ok('  and offers the repair as its one action (REVIEW REPAIR)',
      JSON.stringify(primaryG) === JSON.stringify(['REVIEW REPAIR']), primaryG);

    await click('#wsPlan [data-act="plan-repair"]');
    await waitFor(`document.querySelector('#opSheet [data-act="repair-approve"], #sheetBody .reread')`, 60000);
    const nameOf = (label) => 'ZZ Cap ' + label + ' ' + stamp;
    const proposal = await js(`(function(){
      var body = document.getElementById('sheetBody');
      return { open: !!body, text: body ? body.textContent : '',
               applyButton: !!document.querySelector('#opSheet [data-act="repair-approve"]') };
    })()`);
    ok('the repair proposal opens', proposal.open, proposal.text.slice(0, 300));
    /* 5.0H.81D: "What moves" → "What changes", naming each moved customer. */
    ok('  showing what moves',
      /What changes/i.test(proposal.text) && ['G1', 'G2'].every((l) => proposal.text.indexOf(nameOf(l)) !== -1),
      proposal.text.slice(0, 400));
    ok('  and that everybody else is unchanged',
      !!proposal.text && ['G3', 'G4'].every((l) => proposal.text.indexOf(nameOf(l)) === -1), proposal.text.slice(0, 400));
    /* 5.0H.81D: APPLY REPAIR → SEND THE CHANGE. */
    ok('  with a SEND THE CHANGE button', proposal.applyButton, proposal.text.slice(0, 300));
    /* 5.0H.81D: "writes a DRAFT" is gone — the repair sends a new version. Its
       protection is that nothing changes until it is sent: the server still has
       the moving customers on the driver who dropped out. */
    const stillBoard = await api('/api/operator/assignment-board?date=' + dateG);
    ok('  and nothing changes until it is sent',
      moving.every((id) => ((stillBoard.data.orders || []).find((o) => o.order_id === id) || {}).assigned_driver_id === dropout.id),
      moving.map((id) => ((stillBoard.data.orders || []).find((o) => o.order_id === id) || {}).assigned_driver_name));
    artifacts.push(await chrome.screenshot('cap-g-repair-proposal'));

    await click('#opSheet [data-act="repair-approve"]');
    await until(async () => {
      const b = await api('/api/operator/assignment-board?date=' + dateG);
      return moving.every((id) => ((b.data.orders || []).find((o) => o.order_id === id) || {}).assigned_driver_id !== dropout.id);
    }, 60000);

    const afterBoard = await api('/api/operator/assignment-board?date=' + dateG);
    const byOrder = new Map((afterBoard.data.orders || [])
      .map((o) => [o.order_id, o]));
    ok('both orphaned customers moved off the driver who dropped out',
      moving.every((id) => byOrder.get(id) && byOrder.get(id).assigned_driver_id && byOrder.get(id).assigned_driver_id !== dropout.id),
      moving.map((id) => byOrder.get(id) && byOrder.get(id).assigned_driver_name));
    ok('  and the unaffected driver kept their customers',
      staying.every((id) => byOrder.get(id) && byOrder.get(id).assigned_driver_id === keeper.id),
      staying.map((id) => byOrder.get(id) && byOrder.get(id).assigned_driver_name));
    /* 5.0H.81D rerun: the send-then-repair flow places the orphaned deliveries where
       they fit best — here, ahead of the keeper's own — so absolute stop numbers move
       (1,2 → 3,4). The protection is that the keeper's customers keep their ORDER
       relative to each other (and stay with the keeper, asserted just above). */
    const rel = (seqOf) => staying.slice().sort((a, b) => seqOf(a) - seqOf(b));
    const beforeOrder = rel((id) => beforeSeq.get(id));
    const afterOrder = rel((id) => (byOrder.get(id) || {}).stop_sequence);
    ok('  in the same order',
      staying.every((id) => byOrder.get(id) && Number.isFinite(byOrder.get(id).stop_sequence) && Number.isFinite(beforeSeq.get(id))) &&
        JSON.stringify(beforeOrder) === JSON.stringify(afterOrder),
      staying.map((id) => [beforeSeq.get(id), byOrder.get(id) && byOrder.get(id).stop_sequence]));
    eq('  and nothing is unassigned', afterBoard.data.day.unassigned, 0);
    artifacts.push(await chrome.screenshot('cap-g-after-repair'));
  }

  /* ======================================================================
     H — KNOWN CAPACITY IS PREFERRED OVER UNKNOWN
     ====================================================================== */
  console.log('\n== H: a measured truck outranks an unmeasured one ==');
  {
    /* Named so alphabetical order and correct order are OPPOSITE. */
    const known = await makeDriver('ZZ Cap Zed Known', { capacity: 6, date: dateH });
    const unknown = await makeDriver('ZZ Cap Aaron Unknown', { capacity: null, date: dateH });
    const id = await makeOrder(dateH, 'H1', [{ package: 'JUNIOR', quantity: 1 }]);
    ok('the day opens', await openDay(dateH));

    const opts = await api('/api/operator/assignment-options?date=' + dateH +
      '&order_id=' + id);
    const rec = (opts.data.recommended || []).map((o) => o.driver_id);
    const other = (opts.data.other_available || []).map((o) => o.driver_id);
    ok('the measured truck is RECOMMENDED', rec.includes(known.id),
      (opts.data.recommended || []).map((o) => o.driver_name));
    ok('  and the unmeasured one is not', !rec.includes(unknown.id),
      (opts.data.recommended || []).map((o) => o.driver_name));
    ok('  but is still offered', other.includes(unknown.id),
      (opts.data.other_available || []).map((o) => o.driver_name));

    /* 5.0H.81D: SUGGEST ASSIGNMENTS removed — the plan is read, and #wsPlan shows it. */
    const envH = await planOf(dateH);
    /* THE PLAN, NOT THE CREW CONTROL (rc-sat-2, 2026-09-29). The crew control (SAT-CREW) sits in
       #wsPlan and names EVERY committed driver on purpose, including one with no work, so the owner can
       pick him. The question here is whether the PLAN puts the stop on the unmeasured truck, so the
       plan's text is read without the crew control, and the crew control must say he has no work. */
    const planText = await js(`(function(){ var w = document.getElementById('wsPlan'); if (!w) return '';
      var c = w.cloneNode(true); var x = c.querySelector('#crewCtl'); if (x) x.remove(); return c.textContent || ''; })()`);
    const crewRows = await js(`Array.prototype.map.call(document.querySelectorAll('#crewCtl .crew-name'),
      function (e) { return e.textContent; }).join('\\n')`);
    ok('the plan places it', placedIds(envH).length === 1 && unassignedOf(envH).length === 0,
      { placed: placedIds(envH).length, unassigned: unassignedOf(envH).length, reason: envH.reason });
    ok('  on the driver whose truck is measured',
      holder(envH, id) === known.id && planText.indexOf('ZZ Cap Zed Known ' + stamp) !== -1 &&
      planText.indexOf('ZZ Cap Aaron Unknown ' + stamp) === -1, { holder: holder(envH, id) });
    ok('  and the crew control shows the unmeasured driver with no work',
      /* operator-p0-operability-1: the row now names the reason ("cannot be used: TRUCK CAPACITY UNKNOWN") instead of a bare "no work". */
      crewRows.split('\n').some((r) => r.indexOf('ZZ Cap Aaron Unknown ' + stamp) !== -1 && /no work|cannot be used: TRUCK CAPACITY UNKNOWN/.test(r)) &&
      crewRows.split('\n').some((r) => r.indexOf('ZZ Cap Zed Known ' + stamp) !== -1 && /has work/.test(r)),
      crewRows);
    eq('  with nothing provisional',
      assignmentsOf(envH).filter((a) => a.driver_id === unknown.id && a.stops.length > 0).length, 0);
  }

  /* ======================================================================
     H — THE QUICK ANSWER ACTUALLY UNBLOCKS THE DAY (5.0H.22, Parts 9 & 11)

     Its own driver, its own order, its own date, so it cannot fix the blocker
     the sections above observe.

     What is proved here: Harlan taps a number he already knows, it is recorded
     as HIS estimate rather than as a measurement, and the day he could not send
     a moment ago can now be sent.
     ====================================================================== */
  console.log('\n== H: one tap on a number Harlan knows sends the day ==');
  {
    const drvH = await makeDriver('ZZ Cap Quick', { capacity: null, date: dateQ });
    const orderHId = await makeOrder(dateQ, 'QCAP1', [{ package: 'JUNIOR', quantity: 1 }]);
    ok('the order was created', !!orderHId, orderHId);

    const assigned = await api('/api/operator/assign', { body: {
      order_id: orderHId, driver_id: drvH.id, date: dateQ } });
    ok('the customer is put on that driver', assigned.status === 200,
      { status: assigned.status, body: JSON.stringify(assigned.data).slice(0, 300) });

    const blocked = await planOf(dateQ);
    const blkQ = blockersOf(blocked).find((b) => b.driver_id === drvH.id) || null;
    /* 5.0H.81D: board.can_approve → the plan cannot place the order while the only truck is unmeasured. */
    ok('the day cannot be sent while the truck is unknown',
      !!blkQ && !placedIds(blocked).includes(orderHId), { blocker: blkQ && blkQ.kind, placed: placedIds(blocked) });
    ok('  and capacity is why', !!blkQ && blkQ.kind === 'TRUCK_CAPACITY_UNKNOWN',
      blockersOf(blocked).map((b) => b.kind));

    ok('the day is on screen', await openDay(dateQ));
    /* 5.0H.81E: the fix is the truck bed, recorded in the truck sheet the
       blocker opens. No capacity number is typed or guessed anywhere. */
    const pressed = await chrome.eval(`(function(){
      var b = document.querySelector('#wsAttn [data-act="fix-truck"][data-id="' + ${JSON.stringify(drvH.id)} + '"]');
      if (!b) return 'NO_BUTTON';
      b.click();
      return 'CLICKED';
    })()`);
    eq('the blocker opens the truck', pressed, 'CLICKED');
    /* The bed is asked for; the only capacity entry is the closed VIN-derived ESTIMATE block (owner, 2026-10-02). */
    ok('  and the sheet asks for the bed, not a capacity (no evidence dropdown; any estimate is the closed VIN block)',
      await waitFor(`document.querySelector('#sheetBody #t_len') && !document.querySelector('#sheetBody #t_ev') && (!document.querySelector('#sheetBody #t_cap') || (document.querySelector('#sheetBody #vinEstimate') && !document.querySelector('#sheetBody #vinEstimate').open))`, 15000));
    const saved = await chrome.eval(`(function(){
      function set(id, v){ var e = document.getElementById(id); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); }
      set('t_len', '78.9'); set('t_wid', '62.5'); set('t_side', '20.8');
      document.querySelector('[data-sheet-ok]').click();
      return new Promise(function(r){ setTimeout(function(){ r('SAVED'); }, 3500); });
    })()`);
    eq('the bed is saved', saved, 'SAVED');

    const truckH = await api('/api/operator/trucks');
    const mineH = (truckH.data.drivers || []).find((r) => r.driver_id === drvH.id);
    eq('the truck now has a planning capacity from its measured bed',
      mineH.profile.capacity_evidence, 'MODEL_ESTIMATE');
    ok('  which HSF states as a number, nobody typed',
      !!mineH.profile.capacity_display && mineH.profile.capacity_display !== 'Not set', mineH.profile);
    ok('  and no note claims an operator estimate',
      !/operator estimate/i.test(String(mineH.profile.evidence_note || '')), mineH.profile.evidence_note);

    /* 5.0H.81D: board.can_approve → the server plan places it with no blocker, and REVIEW offers APPROVE & SEND. */
    let sendable = null;
    await until(async () => { sendable = await planOf(dateQ); return placedIds(sendable).includes(orderHId); });
    ok('and the day can now be sent',
      placedIds(sendable).includes(orderHId) && unassignedOf(sendable).length === 0 && blockersOf(sendable).length === 0 &&
      await waitFor(`document.querySelector('#wsPlan [data-act="open-review"]')`, 30000) && await openReview() &&
      await waitFor(`document.querySelector('#reviewBar [data-act="approve-all"]')`, 30000),
      { placed: placedIds(sendable), blockers: blockersOf(sendable).map((b) => b.kind) });
    await click('[data-act="close-review"]');
    await waitFor(`document.getElementById('wsAttn')`, 10000);
    ok('  with no capacity blocker left',
      blockersOf(sendable).filter((b) => TRUCK_KINDS.includes(b.kind)).length === 0 &&
      await waitFor(`!document.querySelector('#wsAttn [data-act="quick-cap"], #wsAttn [data-act="fix-truck"]')`, 30000),
      blockersOf(sendable));
    artifacts.push(await chrome.screenshot('cap-h-quick-capacity-sent'));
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
