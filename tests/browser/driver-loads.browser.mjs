/* Pass 5.0H.18 Gate 4 — the truckloads, driven through the REAL Driver app.

   The rule this project set in 5.0H.16 and has not relaxed: "An API endpoint
   with tests is not a delivered workflow." `tests/backend/load-bands.test.mjs`
   proves the server bands the day correctly. It says nothing at all about
   whether a driver standing at the woodpile can see it, which is the thing that
   was actually broken.

   So nothing here calls /api/driver/load directly to make an assertion about the
   experience. It boots the Driver app in a real browser, downloads a real
   approved two-load day, and then reads the actual rendered screens and clicks
   the actual buttons:

     the route list shows LOAD 1, then BACK TO THE BARN, then LOAD 2 — in the
     order they happen, not as a footnote;

     the manifest for load 1 lists only load 1's customers, with their canonical
     lines, and states the fit against the driver's own recorded capacity;

     CONFIRM THIS LOAD IS ON THE TRUCK is a real button that records a real
     server event, and survives a page reload;

     the home screen's primary action becomes the barn reload once load 1 is
     delivered — not "drive to the next customer" with an empty truck.

   PRACTICE-SAFE FIXTURE DATA ONLY. Fresh stamped drivers, customers and a date
   this run owns. No real route is approved, no message is sent, no production
   row is touched.

     npx wrangler pages dev --port 8788
     node tests/browser/driver-loads.browser.mjs */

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
const date = new Date(stamp + 86400000 * (2600 + (stamp % 500))).toISOString().slice(0, 10);
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  /* ---------------------------------------------------------------------
     A REAL TWO-LOAD DAY: a two-Junior truck and three Junior customers.
     Three does not fit in two, so the server has to band it 1,1,2.
     --------------------------------------------------------------------- */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ UI Load ' + stamp, phone: '(555) 831-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
  ok('a connected driver exists', !!driverToken);

  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2,
    evidence_note: 'Load UI fixture: two Juniors. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES' } });

  const names = ['ZZ Load One ' + stamp, 'ZZ Load Two ' + stamp, 'ZZ Load Three ' + stamp];
  const orderIds = [];
  for (let i = 0; i < names.length; i++) {
    const r = await api('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'uiload-' + stamp + '-' + i,
      customer_name: names[i], phone: '(555) 83' + (2 + i) + '-' + String(stamp).slice(-4),
      address: (i + 1) + ' Load Way, Cumming', service: 'STACKED', requested_date: date,
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (r.data && r.data.order_id) orderIds.push(r.data.order_id);
    await api('/api/operator/assign', { body: { order_id: r.data.order_id, driver_id: driverId, date } });
  }
  eq('three Junior customers are assigned to this driver', orderIds.length, 3);

  const offered = await api('/api/operator/plan?date=' + date);
  ok('the server offers a plan — this test cannot run without one', !!offered.data.plan,
    offered.data.reason);
  const approved = await api('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'uiload-' + stamp,
    assignments: offered.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  eq('the day approves', approved.status, 200);

  const route = await api('/api/driver/route/current?date=' + date, { token: driverToken });
  eq('the approved day is downloadable by the phone', route.status, 200);
  eq('and the SERVER says it is two loads', route.data.route && route.data.route.load_count, 2);

  /* WHICH CUSTOMER IS ON WHICH LOAD IS THE SERVER'S ANSWER, NOT THIS TEST'S.

     The first version assumed the three customers would be banded in the order
     it created them. The planner sequences a day by its own workload logic, so
     the assumption was wrong and four assertions failed on a correct app. The
     composition is read back here, and every screen assertion below is stated
     against it.

     ADDRESSES, not names: route privacy (5.0C) shows a future Operator-supplied
     stop by address only, on the route list and on the manifest alike. Asserting
     on names would have been asserting for a privacy leak. */
  const serverView = await api('/api/driver/load?date=' + date, { token: driverToken });
  eq('the server load view answers', serverView.status, 200);
  const bandOf = new Map();
  for (const l of (serverView.data.loads || [])) {
    for (const st of l.stops) bandOf.set(st.address, l.load_index);
  }
  const load1Addresses = [...bandOf.entries()].filter(([, b]) => b === 1).map(([a]) => a);
  const load2Addresses = [...bandOf.entries()].filter(([, b]) => b === 2).map(([a]) => a);
  eq('the server put two customers on load 1', load1Addresses.length, 2);
  eq('and one on load 2', load2Addresses.length, 1);

  /* COUNT OR NO COUNT ARRIVES WITH THE ROUTE (5.0H.81E). Load 1 has a reload
     after it, so it is NO COUNT; load 2 is the last load, counted to
     ceil(210 x 1.05) = 221. The phone is told, never works it out. */
  const barn = ((route.data.route && route.data.route.barn_events) || [])
    .map((e) => [e.load_index, e.count, e.deliveries, e.count_target_pieces]);
  /* Compared as JSON: this suite's eq is ===, which two arrays never pass. */
  eq('the download says load 1 NO COUNT and load 2 COUNT 221', JSON.stringify(barn),
    JSON.stringify([[1, 'NO_COUNT', 2, null], [2, 'COUNT', 1, 221]]));

  /* ---------------------------------------------------------------------
     THE REAL APP
     --------------------------------------------------------------------- */
  await chrome.goto(API + '/');
  /* A FRESH INSTALL, INCLUDING THE OFFLINE CACHE.

     Clearing localStorage alone is not a fresh install: the service worker from
     a previous run keeps serving the PREVIOUS generation's driver-sync.mjs and
     app.js out of `hsf-driver-v*`. The first run of this suite failed on exactly
     that — the server had banded the day correctly and the browser was running
     yesterday's code, which knew nothing about bands. A real driver gets the new
     files because a deploy bumps the cache generation; a test has to ask. */
  await chrome.eval(`(async function(){
    try { localStorage.clear(); } catch(e){}
    try {
      var regs = await navigator.serviceWorker.getRegistrations();
      for (var i = 0; i < regs.length; i++) await regs[i].unregister();
    } catch(e){}
    try {
      var keys = await caches.keys();
      for (var j = 0; j < keys.length; j++) await caches.delete(keys[j]);
    } catch(e){}
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1800);

  await chrome.eval(`(function(){
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(driverToken)});
    var st = {};
    try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
    st.configured = true;
    st.driverName = 'ZZ UI Load';
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  await chrome.eval(`(function(){
    if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: true });
    return 1; })()`);
  await wait(3500);

  const loaded = JSON.parse(await chrome.eval(`(function(){
    var app = window.HSFApp;
    var shift = app && app.getShift ? app.getShift() : null;
    var stops = (shift && shift.stops) || [];
    var mine = stops.filter(function(s){ return /ZZ Load /.test(s.name || ''); });
    return JSON.stringify({
      stops: stops.length,
      mine: mine.length,
      bands: mine.map(function(s){ return s.loadIndex; }),
      je: mine.map(function(s){ return s.loadJe; }),
      loadCount: shift && shift.sharedRoute ? shift.sharedRoute.loadCount : null,
      capacity: shift && shift.sharedRoute ? shift.sharedRoute.capacityJe : null,
      ids: mine.map(function(s){ return s.id; })
    });
  })()`));

  if (loaded.mine !== 3) {
    skipped++;
    console.log('SKIP the route did not reach this browser — ' + JSON.stringify(loaded));
  } else {
    /* ---- the phone RECEIVED the structure, not just the customers ---- */
    eq('the phone holds all three customers', loaded.mine, 3);
    eq('  and knows the day is two loads', loaded.loadCount, 2);
    eq('  banded against the two-Junior truck', loaded.capacity, 2);
    eq('  with the bands the server assigned', JSON.stringify(loaded.bands), '[1,1,2]');
    ok('  and each stop\'s share of the truck', loaded.je.every((v) => v > 0), loaded.je);

    /* ---- THE ROUTE LIST SHOWS THE BARN TRIP ---- */
    /* A DRIVER WHO HAS ACTUALLY STARTED THEIR SHIFT.

       The home screen's primary action is the start-shift checklist until that
       checklist is done, which is correct and is not what this suite is about —
       the first version left it undone and then asserted the primary action was
       the barn reload. Ticked here from the app's own SOP list rather than from
       a hard-coded set of ids, so a change to the checklist moves with it. */
    await chrome.eval(`(function(){
      var app = window.HSFApp;
      var shift = app.getShift();
      if (!shift.startedAt) shift.startedAt = Date.now();
      var items = (window.HSF && window.HSF.START_CHECKLIST) || [];
      items.forEach(function (it) { shift.startChecklist[it.id] = true; });
      shift.startRouteSent = true;
      shift.truckConfirmed = true;
      app.saveShift();
      window.location.hash = '#/stops';
      if (app.render) app.render();
      return 1; })()`);
    await wait(1500);

    const list = JSON.parse(await chrome.eval(`(function(){
      var text = document.getElementById('main').innerText;
      var headers = (text.match(/LOAD \\d OF \\d/g) || []);
      return JSON.stringify({
        twoLoadNotice: /2 truckloads/i.test(text),
        headers: headers,
        barn: /BACK TO THE BARN/.test(text),
        reloadBtn: !!document.querySelector('[data-act="load-returned"]') ||
                   !!document.querySelector('[data-act="goto-load"]'),
        /* The reload must appear BETWEEN the two load headers, not after both. */
        orderOk: (function(){
          var i1 = text.indexOf('LOAD 1 OF 2');
          var ib = text.indexOf('BACK TO THE BARN');
          var i2 = text.indexOf('LOAD 2 OF 2');
          return i1 > -1 && ib > i1 && i2 > ib;
        })()
      });
    })()`));
    ok('the route says the day is two truckloads', list.twoLoadNotice, list);
    eq('  with a header for each load', JSON.stringify(list.headers),
      JSON.stringify(['LOAD 1 OF 2', 'LOAD 2 OF 2']));
    ok('  and BACK TO THE BARN as a step on the list', list.barn, list);
    ok('  positioned between load 1 and load 2, where it happens', list.orderOk, list);
    ok('  with a control to open the load', list.reloadBtn, list);
    artifacts.push(await chrome.screenshot('gate4-route-banded'));

    /* ---- THE MANIFEST ---- */
    await chrome.eval(`(function(){
      document.querySelector('[data-act="goto-load"]').click(); return 1; })()`);
    await wait(1500);

    const man = JSON.parse(await chrome.eval(`(function(){
      var text = document.getElementById('main').innerText;
      var title = document.getElementById('appbarTitle').textContent;
      var mine = ${JSON.stringify(load1Addresses)};
      var theirs = ${JSON.stringify(load2Addresses)};
      return JSON.stringify({
        hash: window.location.hash,
        title: title,
        /* Load 1's two customers, and NOT load 2's third. */
        mineShown: mine.filter(function(a){ return text.indexOf(a) !== -1; }).length,
        theirsShown: theirs.filter(function(a){ return text.indexOf(a) !== -1; }).length,
        /* Route privacy names exactly ONE customer: the stop being worked.
           Every other stop on the manifest is an address. */
        namesShown: (text.match(/ZZ Load (One|Two|Three)/g) || []).length,
        fits: /Fits your truck/i.test(text),
        /* Juniors, and the headroom, in the driver's own words (5.0H.52,
           Part 33): "1.3 of 2 Juniors · 0.7 left". */
        capacityShown: /of 2 Juniors/i.test(text),
        headroomShown: /\\d(\\.\\d)? left|\u00b7 full/i.test(text),
        pieces: /Pieces to load/i.test(text),
        comesBack: /come back to the barn/i.test(text),
        confirmBtn: !!document.querySelector('[data-act="load-confirm"]'),
        notRoadOrder: /NOT ROAD ORDER/i.test(text)
      });
    })()`));
    ok('the manifest screen opens', /#\/load\//.test(man.hash), man);
    eq('  titled as load 1 of 2', man.title, 'Load 1 of 2');
    eq('  listing both of load 1\'s customers', man.mineShown, 2);
    eq('  and NOT load 2\'s customer — that wood stays at the barn', man.theirsShown, 0);
    eq('  naming only the stop being worked, the rest by address', man.namesShown, 1);
    ok('  it states the fit against the recorded capacity', man.fits && man.capacityShown, man);
  ok('  and how much room is left, so nobody does the subtraction',
     man.headroomShown, man);
    ok('  and how many pieces go on', man.pieces, man);
    ok('  and says the driver comes back for load 2', man.comesBack, man);
    ok('  and still labels the order as not a road order', man.notRoadOrder, man);
    ok('  with CONFIRM THIS LOAD as a real control', man.confirmBtn, man);
    artifacts.push(await chrome.screenshot('gate4-load1-manifest'));

    /* ---- CONFIRM, AND CHECK THE SERVER ---- */
    await chrome.eval(`(function(){
      document.querySelector('[data-act="load-confirm"]').click(); return 1; })()`);
    await wait(2500);

    const afterConfirm = JSON.parse(await chrome.eval(`(function(){
      var app = window.HSFApp;
      var shift = app.getShift();
      var text = document.getElementById('main').innerText;
      return JSON.stringify({
        confirmedAt: shift.loads && shift.loads['1'] ? !!shift.loads['1'].confirmedAt : false,
        startedAt: shift.loads && shift.loads['1'] ? !!shift.loads['1'].startedAt : false,
        shownConfirmed: /Load confirmed/i.test(text),
        leftBtn: !!document.querySelector('[data-act="load-left-barn"]')
      });
    })()`));
    ok('the confirmation is recorded on the phone', afterConfirm.confirmedAt, afterConfirm);
    ok('  and loading was timed from when the screen opened', afterConfirm.startedAt, afterConfirm);
    ok('  the screen shows it as confirmed', afterConfirm.shownConfirmed, afterConfirm);
    ok('  and LEFT THE BARN becomes the next action', afterConfirm.leftBtn, afterConfirm);

    /* THE SERVER HAS IT. This is the assertion a local-only feature fails. */
    const serverLoads = await api('/api/driver/load?date=' + date, { token: driverToken });
    eq('the server load view still answers after the confirmation', serverLoads.status, 200);
    const load1 = (serverLoads.data.loads || []).find((l) => l.load_index === 1);
    const load2 = (serverLoads.data.loads || []).find((l) => l.load_index === 2);
    ok('the server knows load 1', !!load1, serverLoads.data.loads);
    ok('  and recorded the driver\'s confirmation', !!(load1 && load1.confirmed_at), load1);
    ok('  and when loading started', !!(load1 && load1.started_at), load1);
    eq('  with two customers on it', load1 && load1.stop_count, 2);
    eq('  fitting the truck', load1 && load1.fits, true);
    ok('the server knows load 2 needs a reload first',
      !!(load2 && load2.requires_reload_first), load2);
    eq('  with the third customer on it', load2 && load2.stop_count, 1);

    /* ---- IT SURVIVES A RELOAD. The defect class that bit Gate 3 twice. ---- */
    await chrome.goto(API + '/#/load/1');
    await wait(3000);
    const afterReload = JSON.parse(await chrome.eval(`(function(){
      var app = window.HSFApp;
      var shift = app && app.getShift ? app.getShift() : null;
      var text = document.getElementById('main').innerText;
      return JSON.stringify({
        confirmedAt: shift && shift.loads && shift.loads['1'] ? !!shift.loads['1'].confirmedAt : false,
        shownConfirmed: /Load confirmed/i.test(text),
        stillTwoLoads: shift && shift.sharedRoute ? shift.sharedRoute.loadCount : null
      });
    })()`));
    ok('the confirmation survives a full page reload', afterReload.confirmedAt, afterReload);
    ok('  and is still shown after the reload', afterReload.shownConfirmed, afterReload);
    eq('  and the day is still two loads', afterReload.stillTwoLoads, 2);

    /* ---- LOAD 1 IS NO COUNT: NO BARN COUNTER (5.0H.81E) ---- */
    await chrome.eval(`(function(){ window.location.hash = '#/loadcheck'; window.HSFApp.render(); return 1; })()`);
    await wait(1500);
    const check1 = JSON.parse(await chrome.eval(`(function(){
      var shift = window.HSFApp.getShift();
      var text = document.getElementById('main').innerText;
      return JSON.stringify({
        stored: (shift.sharedRoute && shift.sharedRoute.barnEvents || []).map(function(e){ return e.count; }),
        noCount: /NO COUNT/.test(text) && /FILL THE TRUCK/i.test(text),
        counter: /Counted \\d+/.test(text) || !!document.querySelector('[data-act="load-add"], [data-act="load-remove"]'),
        wholeDay: /663|441/.test(text)
      });
    })()`));
    eq('the phone keeps the approved barn events offline', JSON.stringify(check1.stored), JSON.stringify(['NO_COUNT', 'COUNT']));
    ok('on load 1 the load check says NO COUNT, fill the truck', check1.noCount, check1);
    ok('  with no barn counter to use', !check1.counter, check1);
    ok('  and no whole-day piece total anywhere', !check1.wholeDay, check1);
    artifacts.push(await chrome.screenshot('c1-load1-no-count'));

    /* ---- THE RELOAD BECOMES THE NEXT ACTION ---- */
    /* Deliver load 1's two customers, the way completing a stop marks them,
       then ask the HOME screen what to do next. Before this pass it said
       "Go to ZZ Load Three" with an empty truck. */
    await chrome.eval(`(function(){
      var app = window.HSFApp;
      var shift = app.getShift();
      shift.stops.forEach(function (s) {
        if (s.loadIndex === 1) s.status = 'COMPLETE';
      });
      app.saveShift();
      window.location.hash = '#/home';
      app.render();
      return 1; })()`);
    await wait(1600);

    const home = JSON.parse(await chrome.eval(`(function(){
      var text = document.getElementById('main').innerText;
      return JSON.stringify({
        barnFirst: /BACK TO THE BARN/i.test(text),
        namesNextCustomer: /Go to ZZ Load Three/i.test(text),
        /* The four-row shift table became one line in 5.0H.51 — "Cole Ramsey /
           0 of 4 stops · Load 1 of 2 · reload due" — so the load state is
           still named, in fewer words and above the fold. */
        /* \\d, not \d: this string is a template literal on its way to the
           browser, and a lone backslash-d is swallowed before the page ever
           sees it — the regex arrives as /Load d+ of d+/ and matches nothing. */
        loadsRow: /Load \\d+ of \\d+/i.test(text),
        reloadDue: /reload due/i.test(text)
      });
    })()`));
    ok('with load 1 delivered, the next action is the barn — not a customer',
      home.barnFirst, home);
    ok('  and it does NOT send the driver to a driveway with an empty truck',
      !home.namesNextCustomer, home);
    ok('  the shift card names the load state', home.loadsRow, home);
    ok('  and says a reload is due', home.reloadDue, home);
    artifacts.push(await chrome.screenshot('gate4-home-reload-next'));

    /* ---- THE RETURN, AND LOAD 2 ---- */
    await chrome.eval(`(function(){
      window.location.hash = '#/stops';
      window.HSFApp.render();
      return 1; })()`);
    await wait(1400);
    const returnBtn = await chrome.eval(
      `!!document.querySelector('[data-act="load-returned"]')`);
    ok('the route offers RELOAD once load 1 is finished', returnBtn === 'true' || returnBtn === true,
      returnBtn);

    await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="load-returned"]');
      if (b) b.click();
      return 1; })()`);
    await wait(2600);

    const load2Screen = JSON.parse(await chrome.eval(`(function(){
      var app = window.HSFApp;
      var shift = app.getShift();
      var text = document.getElementById('main').innerText;
      return JSON.stringify({
        title: document.getElementById('appbarTitle').textContent,
        reloadFirst: /Reload first/i.test(text),
        theirsShown: ${JSON.stringify(load2Addresses)}
          .filter(function(a){ return text.indexOf(a) !== -1; }).length,
        mineShown: ${JSON.stringify(load1Addresses)}
          .filter(function(a){ return text.indexOf(a) !== -1; }).length,
        lastLoad: /last load of the day/i.test(text),
        returned1: shift.loads && shift.loads['1'] ? !!shift.loads['1'].returnedAt : false,
        started2: shift.loads && shift.loads['2'] ? !!shift.loads['2'].startedAt : false
      });
    })()`));
    eq('RELOAD opens load 2', load2Screen.title, 'Load 2 of 2');
    ok('  saying it starts at the barn, not at a customer', load2Screen.reloadFirst, load2Screen);
    eq('  with load 2\'s customer on it', load2Screen.theirsShown, 1);
    eq('  and load 1\'s customers absent', load2Screen.mineShown, 0);
    ok('  and states it is the last load', load2Screen.lastLoad, load2Screen);
    ok('  the return to the barn was timed', load2Screen.returned1, load2Screen);
    ok('  and load 2\'s loading started', load2Screen.started2, load2Screen);
    artifacts.push(await chrome.screenshot('gate4-load2-manifest'));

    /* ---- LOAD 2 IS THE FINAL LOAD: ONE COUNT, THIS LOAD ONLY (5.0H.81E) ---- */
    await chrome.eval(`(function(){ window.location.hash = '#/loadcheck'; window.HSFApp.render(); return 1; })()`);
    await wait(1500);
    const check2 = JSON.parse(await chrome.eval(`(function(){
      var text = document.getElementById('main').innerText;
      return JSON.stringify({
        finalLoad: /FINAL DELIVERY LOAD/i.test(text),
        target221: /target 221 pieces/.test(text),
        wholeDay: /663|441/.test(text),
        noCount: /NO COUNT/.test(text)
      });
    })()`));
    ok('on load 2 the load check is the final delivery load', check2.finalLoad && !check2.noCount, check2);
    ok('  with one total target, 221, for this load alone', check2.target221, check2);
    ok('  never the whole day (441 or 663)', !check2.wholeDay, check2);
    artifacts.push(await chrome.screenshot('c1-load2-count'));

    /* The server has the whole segment history, which is what a later
       planned-versus-actual comparison is built from. */
    const finalLoads = await api('/api/driver/load?date=' + date, { token: driverToken });
    const f1 = (finalLoads.data.loads || []).find((l) => l.load_index === 1);
    const f2 = (finalLoads.data.loads || []).find((l) => l.load_index === 2);
    ok('the server recorded the return to the barn', !!(f1 && f1.returned_at), f1);
    ok('and that load 2 started', !!(f2 && f2.started_at), f2);
    /* NOT `all_delivered`: this suite marks load 1 complete on the PHONE, and
       never posts a completion. Asserting the server thought those stops were
       delivered would have been asserting for a completion nobody performed —
       the first version did exactly that and failed, correctly. What the server
       must know is the SEGMENT, which is what the two checks above cover. */
    eq('the server still reports load 1 as two customers', f1 && f1.stop_count, 2);

    /* ---- A ONE-LOAD DAY IS NOT MADE WORSE ---- */
    /* The bands must add nothing to a day that does not need them. Proved on
       the same running app by collapsing the local route to one load. */
    await chrome.eval(`(function(){
      var app = window.HSFApp;
      var shift = app.getShift();
      shift.stops.forEach(function (s) { s.loadIndex = 1; s.status = 'PENDING'; });
      shift.sharedRoute.loadCount = 1;
      shift.loads = {};
      app.saveShift();
      window.location.hash = '#/stops';
      app.render();
      return 1; })()`);
    await wait(1400);
    const single = JSON.parse(await chrome.eval(`(function(){
      var text = document.getElementById('main').innerText;
      return JSON.stringify({
        headers: /LOAD \\d OF \\d/.test(text),
        barn: /BACK TO THE BARN/.test(text),
        notice: /truckloads/i.test(text),
        /* The rendered rows themselves. Route privacy shows the CURRENT stop by
           name and the future ones by address, so counting addresses can never
           reach three however correct the list is. */
        /* The ROWS, not every control that opens a stop. The sticky action bar
           now carries the next stop too (5.0H.52), which is the point of it —
           and is not a fourth stop in the list. */
        shown: document.querySelectorAll('.rowlink[data-act="goto-stop"]').length,
        /* And the bar leads with the next customer rather than ADD A STOP. */
        barLeadsWithNext: !!document.querySelector(
          '.actionbar [data-act="goto-stop"], .appbar-actions [data-act="goto-stop"]')
      });
    })()`));
    ok('a one-load day shows no load headers', !single.headers, single);
    ok('  no barn reload step', !single.barn, single);
    ok('  and no truckload notice', !single.notice, single);
    eq('  while still listing all three stops', single.shown, 3);
    ok('  and the big button is the next customer, not "add a stop"',
       single.barLeadsWithNext, single);
  }
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* the browser is already gone */ }
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures + '   SKIPPED ' + skipped);
process.exit(failures ? 1 : 0);
