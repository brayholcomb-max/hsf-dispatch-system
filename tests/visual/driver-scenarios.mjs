/* THE DRIVER DAY, PHOTOGRAPHED (tests/visual/capture.mjs → runDriverScenarios).
 *
 * One realistic Saturday for one driver, walked through the REAL Driver app in
 * the order it happens: a route arrives on the phone, the truck is loaded, the
 * barn is left, a customer is served and paid, the truck reloads somewhere the
 * owner chose, the signal drops, comes back, the Operator changes the route,
 * and the day closes. Every capture carries an `expect` that reads the SCREEN
 * and compares it with what the SERVER says — a PNG existing is not a pass.
 *
 * The fixture is built through the same endpoints the Operator app uses
 * (suggest-assignments, reload-point, plan APPROVE_ALL), so the route on the
 * phone is a route the Operator could actually have approved. The phone is
 * enabled the way the browser suites do it: the device token goes into the
 * localStorage key driver-shared.mjs reads, first-run setup is marked done,
 * and the app's own sync downloads the day. Nothing in app.js is altered.
 *
 * SHORTCUTS, STATED. Two things are set directly on the shift rather than
 * tapped through, because they are not what any capture here is about: the
 * nineteen-item start-shift checklist (ticked from the app's own list), and
 * the load-manifest "started" stamp for a load photographed by hash. Every
 * delivery in this file is completed through the real controls.
 */

export async function runDriverScenarios(ctx) {
  const { chrome, api, capture, until, domValues, D, makeDriver, makeOrder, nextSaturday,
          CUSTOMERS, HSF_AREA, API, stamp, ok, wait } = ctx;
  const J = (v) => JSON.stringify(v);
  const evJ = async (body) => JSON.parse(await chrome.eval('(function(){' + body + '})()'));
  const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  /* The app shouts its labels (CSS and copy both uppercase them); a check that
     cares about the words must not care about the case. */
  const same = (a, b) => norm(a).toLowerCase() === norm(b).toLowerCase();
  const money = (n) => (Math.round(Number(n) * 100) / 100).toFixed(2);

  /* ---- browser helpers ------------------------------------------------- */
  const exists = (sel) => chrome.eval(`!!document.querySelector(${J(sel)})`);
  const enabled = (sel) => chrome.eval(
    `(function(){var b=document.querySelector(${J(sel)});return !!b && !b.disabled;})()`);
  const text = (sel) => chrome.eval(
    `(function(){var e=document.querySelector(${J(sel)});return e?e.innerText.replace(/\\s+/g,' ').trim():'';})()`);
  const mainText = () => text('#main');
  const hash = () => chrome.eval('window.location.hash');

  /* A hash navigation is what a tap on a [data-act="goto-*"] control does; the
     app re-renders on hashchange and render() is called as the suites do. */
  async function go(h) {
    await chrome.eval(`(function(){ window.location.hash=${J(h)}; if (window.HSFApp) window.HSFApp.render(); return 1; })()`);
    await wait(300);
  }

  /* A real tap on a real control. The app drops an identical tap inside 350 ms
     and disables the tapped button for 600 ms, so taps are spaced. */
  async function click(sel) {
    const r = await chrome.eval(`(function(){ var b=document.querySelector(${J(sel)}); if(!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
    if (r !== 'OK') throw new Error('could not tap ' + sel + ' (' + r + ')');
    await wait(500);
  }

  const stepOf = (id) => chrome.eval(
    `(function(){var s=window.HSFApp.stopById(${J(id)}); return s && s.flow ? s.flow.step : null;})()`);
  const untilStep = (id, step) => until('stop ' + id + ' to reach step ' + step, async () => {
    const s = await stepOf(id);
    return s === step ? { ok: true } : { ok: false, saw: s };
  }, { budgetMs: 8000, every: 250 });

  async function setBind(bind, value) {
    const r = await chrome.eval(`(function(){
      var i=document.querySelector('[data-bind=' + ${J(J(bind))} + ']'); if(!i) return 'MISSING';
      i.value=${J(String(value))};
      i.dispatchEvent(new Event('input',{bubbles:true}));
      i.dispatchEvent(new Event('change',{bubbles:true}));
      return 'OK'; })()`);
    if (r !== 'OK') throw new Error('no field bound to ' + bind);
    await wait(400);
  }

  const shiftInfo = () => evJ(`
    var a = window.HSFApp; var sh = a && a.getShift ? a.getShift() : null;
    var r = (sh && sh.sharedRoute) || null;
    return JSON.stringify({
      stops: sh ? sh.stops.length : 0,
      route: r ? (r.route_id || r.routeId || null) : null,
      version: r ? (r.version != null ? r.version : (r.routeVersion != null ? r.routeVersion : null)) : null,
      loadCount: r ? r.loadCount : null,
      loadPoints: r ? (r.loadPoints || []) : [],
      capacityJe: r ? r.capacityJe : null,
      startedAt: sh ? sh.startedAt : null,
      list: sh ? sh.stops.map(function (s) { return {
        id: s.id, name: s.name, address: s.address, status: s.status,
        loadIndex: s.loadIndex, orderId: s.sharedOrderId, stopId: s.sharedStopId,
        timeCommit: s.timeCommit, windowPart: s.windowPart, pkg: s.pkg, amountDue: s.amountDue,
        step: s.flow ? s.flow.step : null, parked: s.flow ? !!s.flow.parked : false,
        payMethod: s.result ? s.result.payMethod : null,
        amountCollected: s.result ? s.result.amountCollected : null }; }) : []
    });`);

  const sharedStatus = () => evJ(`
    var st = (window.HSF && HSF.shared && HSF.shared.status) ? HSF.shared.status() : {};
    return JSON.stringify({ paired: !!st.paired, online: st.online, queued: st.queued,
      pendingUpdate: !!st.pendingUpdate, lastSyncAt: st.lastSyncAt || null,
      driver: st.driver ? st.driver.name : null, revoked: !!st.revoked });`);

  const outboxPending = () => evJ(`
    var list = []; try { list = JSON.parse(localStorage.getItem('hsf_driver_outbox_v1') || '[]'); } catch (e) { list = []; }
    if (!Array.isArray(list)) list = [];
    var pending = list.filter(function (e) { return e && e.status === 'PENDING'; });
    var badge = document.getElementById('outboxBadge');
    var btn = document.getElementById('outboxBtn');
    return JSON.stringify({ pending: pending.length, types: pending.map(function (e) { return e.type; }),
      badge: badge && !badge.hidden ? badge.textContent : null, buttonShown: !!(btn && !btn.hidden) });`);

  /* ---- the phone ------------------------------------------------------- */
  /* A FRESH INSTALL, INCLUDING THE OFFLINE CACHE. Clearing localStorage alone
     leaves a previous generation's app.js in the hsf-driver-v* cache. */
  async function freshInstall() {
    await chrome.goto(API + '/');
    await chrome.eval(`(async function(){
      try { localStorage.clear(); } catch(e){}
      try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){}
      try { var k = await caches.keys(); for (var j=0;j<k.length;j++) await caches.delete(k[j]); } catch(e){}
      return 1; })()`);
    await chrome.goto(API + '/');
    await until('the Driver app to boot', async () =>
      (await chrome.eval(`!!(window.HSFApp && window.HSF && HSF.shared)`)) === true, { budgetMs: 15000 });
  }

  /* Hand the phone its token, mark first-run setup done (render() sends every
     hash to #/setup until it is), and reboot so driver-shared.mjs enables
     itself from storage — exactly what the browser suites do. */
  async function pairPhone(drv, displayName) {
    await chrome.eval(`(function(){
      localStorage.setItem('hsfDriverDeviceToken_v1', ${J(drv.device_token)});
      var st = {}; try { st = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); } catch (e) { st = {}; }
      st.configured = true; st.driverName = ${J(displayName)};
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
      localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ driver_id: ${J(drv.id)}, name: ${J(displayName)} }));
      return 1; })()`);
    await chrome.goto(API + '/');
    await until('the paired phone to boot', async () => {
      const st = await sharedStatus().catch(() => null);
      return st && st.paired ? st : { ok: false, saw: st };
    }, { budgetMs: 15000 });
  }

  /* Ask the app's own sync for the route and wait for the FACT: the stops on
     the shift. A manual sync is skipped while the boot sync is in flight, so it
     is re-asked rather than waited for. */
  async function downloadRoute(expectedStops) {
    return until('the route to reach the phone (' + expectedStops + ' stops)', async () => {
      const r = await shiftInfo();
      if (r.stops === expectedStops && r.route) return r;
      await chrome.eval(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) HSF.shared.sync({ manual: false }); return 1; })()`);
      return { ok: false, saw: { stops: r.stops, route: r.route } };
    }, { budgetMs: 25000, every: 700 });
  }

  /* The start-shift checklist is the SOP's, not this file's business: ticked
     from the app's own list so the home screen moves past it. */
  async function startShift() {
    await chrome.eval(`(function(){
      var app = window.HSFApp; var shift = app.getShift();
      if (!shift.startedAt) shift.startedAt = Date.now();
      ((window.HSF && window.HSF.START_CHECKLIST) || []).forEach(function (it) { shift.startChecklist[it.id] = true; });
      shift.startRouteSent = true; shift.truckConfirmed = true;
      app.saveShift(); window.location.hash = '#/home'; app.render(); return 1; })()`);
    await wait(400);
  }

  /* ---- a delivery, through the real controls --------------------------- */
  async function walkStop(id, due, hooks = {}) {
    if ((await stepOf(id)) !== 'navigate') throw new Error('stop ' + id + ' is not at the navigate step');
    /* Read the arrival off navigation, confirm the ETA text went, drive. */
    await setBind('stop.' + id + '.flow.mapsArrival', '09:40');
    await until('the ETA text confirm to appear', () => exists('[data-act="flow-absent-check"][data-key="etaTextSent"]'), { budgetMs: 5000 });
    await click('[data-act="flow-absent-check"][data-key="etaTextSent"]');
    await until('START DRIVING to be enabled', () => enabled('[data-act="start-driving"]'), { budgetMs: 5000 });
    await click('[data-act="start-driving"]');
    await untilStep(id, 'parked');
    await click('[data-act="flow-park"]');
    await untilStep(id, 'card');
    if (hooks.atCard) await hooks.atCard();
    await click('[data-act="flow-check"][data-key="cardReviewed"]');
    await click('[data-act="flow-check"][data-key="enoughWood"]');
    await untilStep(id, 'presentQ');
    await click('[data-act="flow-present"][data-v="yes"]');
    await untilStep(id, 'placement');
    await click('[data-act="flow-work-check"][data-key="placement"]');
    await click('[data-act="flow-work-check"][data-key="agenda"]');
    await click('[data-act="step-next"]');
    await untilStep(id, 'moisture');
    await click('[data-act="flow-work-check"][data-key="moisture"]');
    await untilStep(id, 'count');
    /* The count, one wheelbarrow, at the package target the screen itself
       states — so the photo match cannot demand a recheck. */
    const target = await chrome.eval(`(function(){ var m=(document.querySelector('.counter-target')||{}).innerText||''; var x=/target (\\d+)/.exec(m); return x?Number(x[1]):0; })()`);
    if (!target) throw new Error('the count step shows no target');
    await chrome.eval(`(function(){ var b=document.querySelector('[data-act="load-add"]'); var i=document.getElementById(b.getAttribute('data-input')); i.value=${J(String(target))}; b.click(); return 1; })()`);
    await wait(500);
    if (hooks.atCount) await hooks.atCount(target);
    await click('[data-act="flow-work-check"][data-key="delivered"]');
    await click('[data-act="flow-work-check"][data-key="neat"]');
    await click('[data-act="step-next"]');
    await untilStep(id, 'photomatch');
    await click('[data-act="visual-set"][data-v="MATCHES"]');
    if (await exists('[data-act="visual-confirm"]')) {
      await click('[data-act="visual-confirm"]');
      await click('[data-act="visual-set"][data-v="MATCHES"]');
    }
    await click('[data-act="step-next"]');
    await untilStep(id, 'cleanup');
    await click('[data-act="flow-work-check"][data-key="cleanup"]');
    await untilStep(id, 'photo');
    await click('[data-act="flow-work-check"][data-key="photo"]');
    await until('the photo-sent confirm to appear', () => exists('[data-act="flow-absent-check"][data-key="photoSent"]'), { budgetMs: 5000 });
    await click('[data-act="flow-absent-check"][data-key="photoSent"]');
    await click('[data-act="step-next"]');
    await untilStep(id, 'final');
    await click('[data-act="flow-work-check"][data-key="shown"]');
    await click('[data-act="step-next"]');
    await untilStep(id, 'payment');
    await click('[data-act="pay-method"][data-v="CASH"]');
    await until('the amount field to appear', () => exists('[data-bind="stop.' + id + '.result.amountCollected"]'), { budgetMs: 5000 });
    await setBind('stop.' + id + '.result.amountCollected', due);
    if (hooks.atPayment) await hooks.atPayment();
    await click('[data-act="step-next"]');
    await untilStep(id, 'review');
    await click('[data-act="review-outcome"][data-v="ASKED"]');
    await until('the after-asking choices to appear', () => exists('[data-act="review-agreed"][data-v="scanned"]'), { budgetMs: 5000 });
    await click('[data-act="review-agreed"][data-v="scanned"]');
    if (hooks.atReview) await hooks.atReview();
    await click('[data-act="step-next"]');
    await untilStep(id, 'pullaway');
    await click('[data-act="flow-pulledaway"]');
    await untilStep(id, 'complete');
    if (hooks.atComplete) await hooks.atComplete();
    await click('[data-act="finish-stop"]');
    await until('the stop to be COMPLETE on the phone', async () => {
      const r = await shiftInfo();
      const s = r.list.find((x) => x.id === id);
      return s && s.status === 'COMPLETE' ? { ok: true } : { ok: false, saw: s && s.status };
    }, { budgetMs: 8000, every: 250 });
  }

  /* ---- the readiness checklist, through the real buttons --------------- */
  async function confirmEverything() {
    for (let round = 0; round < 16; round++) {
      const before = Number(await chrome.eval(`document.querySelectorAll('[data-act="rdy-confirm"]').length`));
      if (!before) return;
      /* Tap, and if the row is still there after a moment, tap again — the
         list re-renders when the Operator's answer lands, and a tap that met
         the old node does nothing. Three tries; the last failure says what the
         app believed, not just how many buttons it drew. */
      let target = null;
      for (let attempt = 0; attempt < 3; attempt++) {
        target = await chrome.eval(`(function(){ var b=document.querySelector('[data-act="rdy-confirm"]');
          if (!b) return null; var d = {}; for (var k in b.dataset) d[k] = b.dataset[k];
          d.shared = !!(window.HSF && HSF.shared); d.hash = location.hash; b.click(); return d; })()`);
        const dropped = await until('the item to be confirmed on the screen', async () => {
          const n = Number(await chrome.eval(`document.querySelectorAll('[data-act="rdy-confirm"]').length`));
          return n < before ? { ok: true } : { ok: false, saw: n };
        }, { budgetMs: attempt < 2 ? 2500 : 6000, every: 300 }).then(() => true, () => false);
        if (dropped) break;
        if (attempt === 2) {
          const believed = await chrome.eval(`(function(){ var st = (window.HSF && HSF.shared && HSF.shared.readinessState && HSF.shared.readinessState()) || {};
            return JSON.stringify({ date: st.delivery_date, items: (st.items||[]).length,
              confirmed: (st.items||[]).filter(function(i){ return i.state==='CONFIRMED'; }).map(function(i){ return i.key; }),
              sync: HSF.shared.readinessSyncState && HSF.shared.readinessSyncState(), hash: location.hash }); })()`);
          throw new Error('the readiness item was not confirmed after three taps: clicked ' +
                          JSON.stringify(target) + ' — the app believed ' + believed);
        }
      }
    }
  }

  /* One label per scenario in the log; a throw is one FAIL, never the end of
     the run. Later steps of the day depend on earlier ones, so a failure is
     reported where it happens and the rest is attempted anyway. */
  async function step(label, fn) {
    try { await fn(); }
    catch (e) { ok('driver — ' + label, false, String((e && e.message) || e).slice(0, 300)); }
  }

  const driverRoute = (drv) => api('/api/driver/route/current', { token: drv.device_token });
  const driverLoads = (drv, date) => api('/api/driver/load?date=' + date, { token: drv.device_token });
  const driverReadiness = (drv, date) => api('/api/driver/readiness?date=' + date, { token: drv.device_token });

  /* ======================================================================
     01 — NO ROUTE. A paired phone, a driver who has said yes to the day, and
     no approved route for them. The honest screen is the route list.
     ====================================================================== */
  await step('01-no-route', async () => {
    const date = nextSaturday();
    const drv = await makeDriver('Dana Whitlock', { capacity: 2, date });
    await freshInstall();
    await pairPhone(drv, 'Dana Whitlock');
    const synced = await until('the phone to be told there is no route', async () => {
      const r = await chrome.eval(`(function(){ return HSF.shared.sync({ manual: true }).then(function (x) { return JSON.stringify(x); }); })()`);
      const v = JSON.parse(r || 'null');
      /* until() treats ok:false as "not yet", and this response is ok:false BY
         DESIGN — no route is the state being waited for. Wrap it. */
      return v && v.error === 'NO_ROUTE_ASSIGNED' ? { ok: true, saw: v } : { ok: false, saw: v };
    }, { budgetMs: 15000, every: 800 });
    await go('#/stops');
    const truth = await driverRoute(drv);
    const info = await shiftInfo();
    const dom = await domValues({ panel: '#sharedPanel', main: '#main', title: '#appbarTitle' });
    await capture(D('01-no-route'), { date,
      fixture: 'Dana Whitlock, paired and available on ' + date + ', with no approved route.',
      api_truth: { route_status: truth.status, sync: synced.error, stops_on_phone: info.stops },
      dom,
      expected: 'The route list says there are no stops and the panel says the phone is ' +
                'paired and online — nothing pretends to be a day.',
      expect: () => {
        if (truth.status !== 404) return 'the server offered a route: ' + truth.status;
        if (info.stops !== 0) return 'the phone holds ' + info.stops + ' stops';
        if (!/No stops yet/.test(String(dom.main))) return 'the list does not say "No stops yet"';
        if (!/Assigned route/.test(String(dom.panel))) return 'no Assigned route card';
        if (!/ONLINE/.test(String(dom.panel))) return 'the panel does not say ONLINE';
        if (!/Paired as Dana Whitlock/.test(String(dom.panel))) return 'the panel does not name the driver';
        return true;
      } });
  });

  /* ======================================================================
     THE DAY. Cole Ramsey, a truck that holds 1.6 Juniors, four customers at
     public addresses in Canton, one promised 8–10, load 2 picked up at
     Cherokee Veterans Park because the owner is bringing it out.
     ====================================================================== */
  const date = nextSaturday();
  const DRIVER = 'Cole Ramsey';
  let drv = null, route = null, loads = null, N = 0, LC = 1;
  let orderIds = [];
  const fixtureOrders = [
    { name: CUSTOMERS[0], pkg: 'JUNIOR', address: HSF_AREA[1], extra: { time_commitment: '8-10', time_window: 'MORNING' } },
    { name: CUSTOMERS[1], pkg: 'SOPHOMORE', address: HSF_AREA[4], extra: {} },
    { name: CUSTOMERS[2], pkg: 'JUNIOR', address: HSF_AREA[7], extra: {} },
    { name: CUSTOMERS[3], pkg: 'JUNIOR', address: HSF_AREA[9], extra: {} }
  ];
  let moved = null, suggested = null, approved = null;
  const snap = (s) => (s && s.snapshot) || {};
  const stopNamed = (s) => snap(s).name || '';
  const stopAddr = (s) => snap(s).address || '';
  const fetchRoute = async () => { route = await driverRoute(drv); return route; };

  await step('fixture — plan, move load 2 to Veterans Park, approve', async () => {
    drv = await makeDriver(DRIVER, { capacity: 1.6, date });
    for (const o of fixtureOrders) {
      const id = await makeOrder(date, o.name, [{ package: o.pkg, quantity: 1 }],
        { address: o.address, expected_home: 'YES', ...o.extra });
      if (id) orderIds.push(id);
    }
    if (orderIds.length !== 4) throw new Error('only ' + orderIds.length + ' orders were created');
    suggested = await api('/api/operator/suggest-assignments', { body: { date, write_key: 'vis_drv_' + stamp } });
    /* The planner refuses a day it cannot fit; anything it left behind is
       assigned by hand, the way the Operator would, so the day is whole. */
    const board = await api('/api/operator/assignment-board?date=' + date);
    for (const o of (board.data && board.data.orders) || []) {
      if (!o.assigned_driver_id) await api('/api/operator/assign', { body: { order_id: o.order_id, driver_id: drv.id, date } });
    }
    moved = await api('/api/operator/reload-point', { headers: { 'X-HSF-Test-Geocode': '1' },
      body: { date, driver_id: drv.id, load_index: 2, location: 'ELSEWHERE',
              address: HSF_AREA[8], label: 'Veterans Park', confirm: true } });
    if (!(moved.data && moved.data.changed === true)) {
      throw new Error('the reload point was not moved: ' + JSON.stringify(moved.data).slice(0, 200));
    }
    const offered = await api('/api/operator/plan?date=' + date);
    if (!(offered.data && offered.data.plan)) throw new Error('no plan offered: ' + JSON.stringify(offered.data).slice(0, 200));
    approved = await api('/api/operator/plan', { body: {
      date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token,
      input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'vis_drv_ap_' + stamp,
      /* Verbatim, as the browser suites send it: the server validates the full
         assignment shape, and a trimmed copy was refused as "required". */
      assignments: offered.data.plan.assignments || [] } });
    if (approved.status !== 200) throw new Error('the day did not approve: ' + approved.status + ' ' + JSON.stringify(approved.data).slice(0, 200));
    await fetchRoute();
    if (route.status !== 200) throw new Error('the phone cannot download the route: ' + route.status);
    N = route.data.stops.length;
    LC = Number(route.data.route.load_count) || 1;
    loads = await driverLoads(drv, date);
    ok('driver fixture — 4 customers on the approved route', N === 4, { N, load_count: LC });
    ok('driver fixture — the day needs more than one truckload', LC > 1, { load_count: LC });
    ok('driver fixture — load 2 is picked up at Veterans Park',
      (route.data.route.load_points || []).some((p) => Number(p.load_index) === 2 && p.name === 'Veterans Park' && p.at_home_base === false),
      route.data.route.load_points);
  });
  if (!route || route.status !== 200) {
    ok('driver day — the fixture could not be built, the day was not photographed', false);
    return;
  }

  const stopsOf = () => route.data.stops;
  const byOrder = (orderId) => stopsOf().find((s) => s.order_id === orderId);
  const A = stopsOf()[0];                                            // the first customer
  const P = stopsOf().find((s) => snap(s).time_commitment) || null;  // the promised one
  const loadOf = (s) => (s.load_index == null ? 1 : Number(s.load_index));
  const inLoad = (n) => stopsOf().filter((s) => loadOf(s) === n);
  const phoneStop = (info, s) => info.list.find((x) => x.orderId === s.order_id);

  /* ---- 02 / 03 — the route arrives -------------------------------------- */
  await step('02-route-available', async () => {
    await freshInstall();
    await pairPhone(drv, DRIVER);
    const info = await downloadRoute(N);
    await go('#/home');
    const dom = await domValues({ main: '#main', title: '#appbarTitle', who: '#appbarName' });
    await capture(D('02-route-available'), { date,
      fixture: '4 customers, one truck holding 1.6 Juniors — the route is ' + LC + ' truckloads.',
      api_truth: { stops: N, load_count: LC, version: route.data.route.version,
                   first: stopNamed(A), on_phone: info.stops, phone_load_count: info.loadCount },
      dom,
      expected: 'The day at a glance: ' + N + ' stops, none done, and the start-shift ' +
                'checklist as the one next action.',
      expect: () => {
        if (info.stops !== N) return 'the phone holds ' + info.stops + ' stops, the server ' + N;
        if (Number(info.loadCount) !== LC) return 'the phone thinks ' + info.loadCount + ' loads, the server ' + LC;
        if (!new RegExp('0 of ' + N + ' done').test(String(dom.main))) return 'the hub does not say 0 of ' + N + ' done';
        if (!/Start shift checklist/.test(String(dom.main))) return 'the primary action is not the start-shift checklist';
        return true;
      } });
  });

  await step('03-route-downloaded', async () => {
    await go('#/stops');
    const info = await shiftInfo();
    const rows = await evJ(`return JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-act="goto-stop"]'), function (b) {
      return { title: (b.querySelector('.rowlink-title')||{}).innerText || '', sub: (b.querySelector('.rowlink-sub')||{}).innerText || '',
               pill: (b.querySelector('.pill')||{}).innerText || '', active: b.classList.contains('rowlink--active') }; }));`);
    const dom = await domValues({ panel: '#sharedPanel', main: '#main', title: '#appbarTitle' });
    await capture(D('03-route-downloaded'), { date,
      api_truth: { stops: stopsOf().map((s) => ({ seq: s.load_index, name: stopNamed(s), address: stopAddr(s), load: loadOf(s) })),
                   load_count: LC },
      dom: { ...dom, rows: JSON.stringify(rows) },
      expected: 'One row per stop, the first named and marked Next, later stops by ' +
                'address only, and "Last checked" on the panel.',
      expect: () => {
        if (rows.length !== N) return rows.length + ' rows for ' + N + ' stops';
        if (!same(rows[0].title, norm(stopNamed(A)))) return 'the first row is "' + rows[0].title + '", not ' + stopNamed(A);
        if (!/Next/i.test(rows[0].pill) || !rows[0].active) return 'the first row is not marked Next';
        for (let i = 1; i < N; i++) {
          if (!same(rows[i].title, norm(stopAddr(stopsOf()[i])))) return 'row ' + (i + 1) + ' shows "' + rows[i].title + '" rather than the address';
          if (!/Details unlock/.test(rows[i].sub)) return 'row ' + (i + 1) + ' leaks details before it is current';
        }
        if (LC > 1 && !new RegExp('This day is ' + LC + ' truckloads').test(String(dom.main))) return 'the list does not say the day is ' + LC + ' truckloads';
        if (!/Last checked/.test(String(dom.panel))) return 'the panel does not say when it last checked';
        if (Number(info.loadCount) !== LC) return 'phone load count ' + info.loadCount;
        return true;
      } });
  });

  /* ---- 04 — load 1 at the barn ------------------------------------------ */
  await step('04-load-one', async () => {
    await startShift();
    await until('LOAD THE TRUCK to be the next action', async () => {
      const t = await mainText();
      return /LOAD THE TRUCK/.test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 120) };
    }, { budgetMs: 5000 });
    await click('[data-act="goto-load"][data-id="1"]');
    await until('the manifest to open', async () => /#\/load\/1/.test(String(await hash())) ? { ok: true } : { ok: false }, { budgetMs: 5000 });
    await wait(900);
    const info = await shiftInfo();
    const t = await mainText();
    const title = await text('#appbarTitle');
    const mine = inLoad(1), theirs = stopsOf().filter((s) => loadOf(s) !== 1);
    const dom = await domValues({ main: '#main', title: '#appbarTitle', bar: '#actionbar' });
    const nextPlace = (route.data.route.load_points || []).find((p) => Number(p.load_index) === 2);
    await capture(D('04-load-one'), { date, focus: '#main',
      fixture: 'Load 1 of ' + LC + ': ' + mine.map((s) => stopAddr(s)).join('; '),
      api_truth: { load_1: mine.map((s) => ({ address: stopAddr(s), items: snap(s).items })),
                   capacity_je: route.data.route.capacity_je, load_count: LC,
                   next_load_at: nextPlace ? nextPlace.name : 'the barn' },
      dom,
      expected: 'Only load 1’s customers, by address, with pieces; the fit against the ' +
                'recorded capacity; and where load 2 is picked up.',
      expect: () => {
        if (!same(title, ('Load 1 of ' + LC))) return 'titled "' + title + '"';
        for (const s of mine) if (!t.includes(stopAddr(s)) && !t.includes(stopNamed(s))) return 'load 1 customer at ' + stopAddr(s) + ' is missing';
        for (const s of theirs) if (t.includes(stopAddr(s)) || t.includes(stopNamed(s))) return 'a later load’s customer (' + stopAddr(s) + ') is on load 1';
        if (!/Fits your truck/.test(t)) return 'the fit is not stated';
        if (!new RegExp('of ' + String(route.data.route.capacity_je) + ' Junior-equivalents').test(t)) return 'the capacity denominator is not the driver’s recorded ' + route.data.route.capacity_je;
        if (!/Pieces to load/.test(t)) return 'no piece count';
        if (nextPlace && !t.includes('After this load you go to ' + nextPlace.name)) return 'the manifest does not say load 2 is at ' + nextPlace.name;
        if (nextPlace && !t.includes(nextPlace.address)) return 'the reload address is missing';
        if (!/CONFIRM THIS LOAD IS ON THE TRUCK|LOAD READY/.test(String(dom.bar))) return 'no CONFIRM THIS LOAD control';
        if (info.stops !== N) return 'phone stop count ' + info.stops;
        return true;
      } });
    await click('[data-act="load-confirm"][data-id="1"]');
    await until('the server to record load 1 confirmed', async () => {
      const l = await driverLoads(drv, date);
      const l1 = ((l.data && l.data.loads) || []).find((x) => x.load_index === 1);
      return l1 && l1.confirmed_at ? { ok: true } : { ok: false, saw: l1 };
    }, { budgetMs: 10000, every: 500 });
  });

  /* ---- 05 — leaving the barn ------------------------------------------- */
  await step('05-leave-barn', async () => {
    await go('#/start');
    await until('the departure checklist to be offered', () => exists('[data-act="goto-readiness"]'), { budgetMs: 5000 });
    await click('[data-act="goto-readiness"]');
    await until('the readiness items to arrive from the Operator', async () => {
      const n = Number(await chrome.eval(`document.querySelectorAll('[data-act="rdy-confirm"]').length`));
      return n >= 10 ? { ok: true } : { ok: false, saw: n };
    }, { budgetMs: 15000, every: 400 });
    const notReady = await text('#main');
    await confirmEverything();
    await until('LEAVE THE BARN to become tappable', async () => {
      const t = await text('#actionbar');
      return /LEAVE THE BARN/.test(t) && (await enabled('[data-act="rdy-leave"]')) ? { ok: true } : { ok: false, saw: t };
    }, { budgetMs: 10000 });
    const server = await driverReadiness(drv, date);
    const dom = await domValues({ main: '#main', title: '#appbarTitle', bar: '#actionbar' });
    await capture(D('05-leave-barn'), { date, focus: '#main',
      api_truth: { ready: server.data && server.data.ready, missing: server.data && server.data.missing,
                   departed: server.data && server.data.departed,
                   was_not_ready_first: /Not ready yet/.test(notReady) },
      dom,
      expected: 'Every required item confirmed through I HAVE IT, the server agrees the ' +
                'driver is ready, and LEAVE THE BARN is enabled.',
      expect: () => {
        if (!(server.data && server.data.ready === true)) return 'the server does not say ready: ' + JSON.stringify(server.data && server.data.missing);
        if (!/Ready to go/.test(String(dom.main))) return 'the screen does not say Ready to go';
        if (!/LEAVE THE BARN/.test(String(dom.bar))) return 'the action bar is not LEAVE THE BARN';
        if (!same(dom.title, 'Before you leave')) return 'titled "' + dom.title + '"';
        if (!/Not ready yet/.test(notReady)) return 'the checklist never showed the not-ready state first';
        return true;
      } });
    await click('[data-act="rdy-leave"]');
    await until('the departure to reach the server', async () => {
      const r = await driverReadiness(drv, date);
      return r.data && r.data.departed === true ? { ok: true } : { ok: false, saw: r.data && r.data.departed };
    }, { budgetMs: 10000, every: 500 });
  });

  /* ---- 06 — the next customer ------------------------------------------ */
  let aLocal = null;
  await step('06-next-customer', async () => {
    await go('#/home');
    await until('Go to <customer> to be the next action', async () => {
      const t = await mainText();
      return new RegExp('Go to ' + stopNamed(A)).test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 160) };
    }, { budgetMs: 6000 });
    const info = await shiftInfo();
    aLocal = phoneStop(info, A);
    const primary = await text('[data-act="goto-stop"].btn--big');
    const dom = await domValues({ main: '#main', title: '#appbarTitle' });
    await capture(D('06-next-customer'), { date,
      api_truth: { first_stop: stopNamed(A), address: stopAddr(A), amount_due: A.amount_due_display,
                   load_1_confirmed: true },
      dom: { ...dom, primary },
      expected: 'One action: Go to ' + stopNamed(A) + '.',
      expect: () => {
        if (!aLocal) return 'the first stop is not on the phone';
        if (!same(primary, norm('Go to ' + stopNamed(A)))) return 'the primary action reads "' + primary + '"';
        if (/BACK TO THE BARN|LOAD THE TRUCK|GO TO RELOAD/.test(String(dom.main))) return 'a load action is still competing with the customer';
        return true;
      } });
    await click('[data-act="goto-stop"].btn--big');
    await until('the stop screen to open', async () => {
      const h = String(await hash());
      return h === '#/stop/' + aLocal.id ? { ok: true } : { ok: false, saw: h };
    }, { budgetMs: 5000 });
  });

  /* ---- 07 — a customer with a promised time ---------------------------- */
  await step('07-hard-window', async () => {
    if (!P) throw new Error('no stop on the route carries a time commitment');
    const n = loadOf(P);
    await go('#/load/' + n);           // by hash: photographing a manifest must not stamp it started
    await wait(600);
    const k = Number(await chrome.eval(`(function(){ var li=Array.prototype.slice.call(document.querySelectorAll('#main ul.list > li.card')); for (var i=0;i<li.length;i++) if (/Promised:/.test(li[i].innerText)) return i+1; return 0; })()`));
    const focus = k ? '#main ul.list > li.card:nth-child(' + k + ')' : '#main';
    const card = k ? await text(focus) : '';
    const dom = await domValues({ main: '#main', title: '#appbarTitle' });
    await capture(D('07-hard-window'), { date, focus,
      api_truth: { customer: stopNamed(P), promised: snap(P).time_commitment, window: snap(P).time_window, load: n },
      dom: { ...dom, card },
      expected: 'The promise in the customer’s words — "Promised: ' + snap(P).time_commitment +
                '" — on the load that carries their wood.',
      expect: () => {
        if (!k) return 'no customer on load ' + n + ' shows a promise';
        if (!card.includes('Promised: ' + snap(P).time_commitment)) return 'the card says "' + card.slice(0, 120) + '"';
        if (!card.includes(stopNamed(P)) && !card.includes(stopAddr(P))) return 'the promise is on the wrong customer';
        if ((card.match(/Promised:/g) || []).length !== 1) return 'more than one promise on one card';
        return true;
      } });
    await go('#/stop/' + aLocal.id);
  });

  /* ---- 08 / 09 / 20 / 21 / 10 — the first delivery, for real ----------- */
  /* 18 / 19 sit inside it: the Operator cancels a later customer while this
     one is parked, which is exactly when a driver must not have a stop pulled
     out from under them. */
  let X = null;   // the stop the Operator cancels
  const stdRes = await api('/api/operator/standards');
  const stdCounts = (stdRes.data && stdRes.data.standards && stdRes.data.standards.inputs) || null;

  await step('08 → 10 — serve ' + stopNamed(A), async () => {
    const due = A.amount_due_display || '';
    await walkStop(aLocal.id, due, {
      atCard: async () => {
        const info = await shiftInfo();
        const me = phoneStop(info, A);
        const dom = await domValues({ main: '#main', title: '#appbarTitle', card: '#main .card', tools: '.qtools', bar: '#actionbar' });
        const kv = await evJ(`var o={}; Array.prototype.forEach.call(document.querySelectorAll('#main .kvlist .kv'), function (r) { var dt=r.querySelector('dt'), dd=r.querySelector('dd'); if (dt&&dd) o[dt.innerText.trim()]=dd.innerText.trim(); }); return JSON.stringify(o);`);
        await capture(D('08-parked'), { date, focus: '#main .card',
          api_truth: { customer: stopNamed(A), address: stopAddr(A), amount_due: due,
                       promised: snap(A).time_commitment || null, window: snap(A).time_window || null,
                       items: snap(A).items, parked_on_phone: me && me.parked, step: me && me.step },
          dom: { ...dom, kv: JSON.stringify(kv) },
          expected: 'Parked: the customer card — name, address, package, amount due, ' +
                    'the promise — with the quick tools and one required confirmation.',
          expect: () => {
            if (!(me && me.parked && me.step === 'card')) return 'the stop is at step ' + (me && me.step);
            if (!String(dom.card).includes(stopNamed(A))) return 'the card does not name ' + stopNamed(A);
            if (!String(dom.card).includes(stopAddr(A))) return 'the card does not show the address';
            if (kv['Amount due'] !== '$' + due) return 'amount due reads "' + kv['Amount due'] + '", server says $' + due;
            if (snap(A).time_commitment && kv['Time commitment'] !== snap(A).time_commitment) return 'time commitment reads "' + kv['Time commitment'] + '"';
            if (!/CALL OPERATOR/.test(String(dom.tools))) return 'the quick tools are missing';
            if (!/Confirm the card and enough wood/.test(String(dom.bar))) return 'the next action is not the card confirmation';
            return true;
          } });

        /* ---- 18 / 19: the Operator changes the route while this stop is parked ---- */
        await step('18-route-update', async () => {
          const twoStopLoads = [1, 2, 3, 4].map(inLoad).filter((l) => l.length >= 2);
          const pool = twoStopLoads.length ? twoStopLoads[0] : stopsOf().slice(1);
          X = pool.filter((s) => s.order_id !== A.order_id && (!P || s.order_id !== P.order_id))[0]
            || pool.filter((s) => s.order_id !== A.order_id)[0] || stopsOf()[N - 1];
          const cancel = await api('/api/operator/orders/' + X.order_id, { method: 'PATCH',
            body: { order_status: 'CANCELED', correction_reason: 'Customer called to cancel (visual fixture).' } });
          if (cancel.status !== 200) throw new Error('the cancel was refused: ' + cancel.status + ' ' + JSON.stringify(cancel.data).slice(0, 160));
          await fetchRoute();
          const pending = await until('the phone to be offered the update', async () => {
            const st = await sharedStatus();
            if (st.pendingUpdate) return st;
            await chrome.eval(`(function(){ HSF.shared.sync({ manual: true }); return 1; })()`);
            return { ok: false, saw: st };
          }, { budgetMs: 20000, every: 900 });
          await go('#/stops');
          await wait(500);
          const dom = await domValues({ alarm: '#sharedPanel .alarm', panel: '#sharedPanel', main: '#main' });
          await capture(D('18-route-update'), { date, focus: '#sharedPanel .alarm',
            fixture: 'The Operator cancelled ' + stopNamed(X) + ' while ' + stopNamed(A) + ' was being served.',
            api_truth: { cancelled: stopNamed(X), server_stops_now: route.data.stops.length,
                         cancelled_still_on_server: !!byOrder(X.order_id), pending_update: pending.pendingUpdate },
            dom,
            expected: 'UPDATED ROUTE AVAILABLE: one stop removed, one started stop kept, and ' +
                      'nothing applied until the driver accepts.',
            expect: () => {
              if (byOrder(X.order_id)) return 'the server still lists the cancelled stop';
              if (route.data.stops.length !== N - 1) return 'the server has ' + route.data.stops.length + ' stops';
              if (!/UPDATED ROUTE AVAILABLE/.test(String(dom.alarm))) return 'no update alarm on the panel';
              if (!/1 stop\(s\) removed/.test(String(dom.alarm))) return 'the alarm does not say one stop is removed';
              if (!/1 started stop\(s\) will be kept/.test(String(dom.alarm))) return 'the alarm does not promise to keep the started stop';
              if (!/ACCEPT THE UPDATE/.test(String(dom.alarm)) || !/NOT NOW/.test(String(dom.alarm))) return 'accept / not now are missing';
              if (!String(dom.main).includes(stopAddr(X))) return 'the list already dropped the stop before the driver accepted';
              return true;
            } });
        });

        await step('19-accepted-update', async () => {
          await click('[data-act="shared-accept"]');
          const st = await until('the update to be applied', async () => {
            const s = await sharedStatus();
            const info = await shiftInfo();
            return !s.pendingUpdate && info.stops === route.data.stops.length ? { ...s, stops: info.stops } : { ok: false, saw: { pending: s.pendingUpdate, stops: info.stops } };
          }, { budgetMs: 10000, every: 400 });
          await go('#/stops');
          await wait(400);
          const info = await shiftInfo();
          const rows = Number(await chrome.eval(`document.querySelectorAll('[data-act="goto-stop"]').length`));
          const dom = await domValues({ panel: '#sharedPanel', main: '#main' });
          const me = phoneStop(info, A);
          await capture(D('19-accepted-update'), { date,
            api_truth: { server_stops: route.data.stops.map((s) => stopAddr(s)), version: route.data.route.version,
                         on_phone: info.list.map((s) => ({ address: s.address, status: s.status, step: s.step })) },
            dom,
            expected: 'The cancelled stop is gone, the parked stop is untouched, and the list ' +
                      'matches the server exactly.',
            expect: () => {
              if (st.pendingUpdate) return 'the update is still pending';
              if (rows !== route.data.stops.length) return rows + ' rows against ' + route.data.stops.length + ' server stops';
              if (info.list.some((s) => s.orderId === X.order_id)) return 'the cancelled stop is still on the phone';
              if (String(dom.main).includes(stopAddr(X))) return 'the cancelled address is still listed';
              if (!(me && me.parked && me.step === 'card')) return 'the started stop lost its progress: ' + JSON.stringify(me);
              if (Number(info.version) !== Number(route.data.route.version)) return 'phone version ' + info.version + ' vs server ' + route.data.route.version;
              if (/UPDATED ROUTE AVAILABLE/.test(String(dom.panel))) return 'the alarm is still showing';
              return true;
            } });
          await go('#/stop/' + aLocal.id);
          await untilStep(aLocal.id, 'card');
        });
      },

      atCount: async (target) => {
        const pkg = ((snap(A).items || [])[0] || {}).package || 'JUNIOR';
        const stdCount = stdCounts && stdCounts[pkg] ? Number(stdCounts[pkg].count) : null;
        const shown = Number(await text('.counter-value'));
        const dom = await domValues({ main: '#main', bar: '#actionbar', counter: '.counter' });
        await capture(D('09-service'), { date, focus: '#main',
          api_truth: { package: pkg, standard_count: stdCount, target_on_screen: target, counted: shown },
          dom,
          expected: 'The count step: the running total against the package target, and the ' +
                    'two confirmations that gate CONTINUE.',
          expect: () => {
            if (stdCount && target !== stdCount) return 'the target ' + target + ' is not the standard ' + stdCount;
            if (shown !== target) return 'the counter shows ' + shown + ', not ' + target;
            if (!/delivered and counted carefully/.test(String(dom.main))) return 'the delivered confirmation is missing';
            return true;
          } });
      },

      atPayment: async () => {
        const dom = await domValues({ main: '#main', total: '.total', bar: '#actionbar' });
        const pressed = await chrome.eval(`(function(){var b=document.querySelector('[data-act="pay-method"][data-v="CASH"]');return b?b.getAttribute('aria-pressed'):null;})()`);
        const typed = await chrome.eval(`(function(){var i=document.querySelector('[data-bind="stop.${aLocal.id}.result.amountCollected"]');return i?i.value:null;})()`);
        await capture(D('20-payment'), { date, focus: '#main',
          api_truth: { amount_due: due, method: 'CASH', collected: typed },
          dom: { ...dom, cash_pressed: pressed },
          expected: 'Amount due $' + due + ' from the approved order, CASH chosen, and CONTINUE TO REVIEW open.',
          expect: () => {
            if (!same(dom.total, norm('Amount due $' + due))) return 'the total reads "' + dom.total + '"';
            if (pressed !== 'true') return 'CASH is not the chosen method';
            if (typed !== due) return 'the amount received reads ' + typed;
            if (!/CONTINUE TO REVIEW/.test(String(dom.bar))) return 'the next action is not CONTINUE TO REVIEW';
            return true;
          } });
      },

      atReview: async () => {
        const dom = await domValues({ main: '#main', bar: '#actionbar' });
        const st = await evJ(`var a=document.querySelector('[data-act="review-outcome"][data-v="ASKED"]'), b=document.querySelector('[data-act="review-agreed"][data-v="scanned"]'), q=document.querySelector('figure.qr img');
          return JSON.stringify({ asked: a?a.getAttribute('aria-pressed'):null, scanned: b?b.getAttribute('aria-pressed'):null, qr: q?q.getAttribute('alt'):null });`);
        await capture(D('21-review'), { date, focus: '#main',
          api_truth: { outcome: 'ASKED', detail: 'SCANNED' },
          dom: { ...dom, ...st },
          expected: 'QR first, the sentence to say, I ASKED chosen, and what happened after.',
          expect: () => {
            if (st.qr !== 'Google review QR code') return 'the review QR is not on screen';
            if (!/QR READY/.test(String(dom.main))) return 'the QR-first note is missing';
            if (st.asked !== 'true') return 'I ASKED is not pressed';
            if (st.scanned !== 'true') return 'the scanned follow-up is not pressed';
            if (!/CONTINUE/.test(String(dom.bar))) return 'CONTINUE is not offered';
            return true;
          } });
      }
    });

    /* The COMPLETE event goes up on its own; the server is the judge. */
    await until('the server to record ' + stopNamed(A) + ' as COMPLETE', async () => {
      await fetchRoute();
      const s = byOrder(A.order_id);
      return s && s.status === 'COMPLETE' ? { ok: true } : { ok: false, saw: s && s.status };
    }, { budgetMs: 15000, every: 700 });
    await go('#/stop/' + aLocal.id);
    await wait(500);
    const st = await sharedStatus();
    const info = await shiftInfo();
    const ob = await outboxPending();
    const dom = await domValues({ strip: '#main .statusstrip', msg: '#main .msg', main: '#main', title: '#appbarTitle' });
    await capture(D('10-complete-stop'), { date, focus: '#main',
      api_truth: { server_status: byOrder(A.order_id).status, queued_events: st.queued,
                   stops_complete_on_phone: info.list.filter((s) => s.status === 'COMPLETE').length,
                   outbox_pending: ob.pending },
      dom,
      expected: 'COMPLETED with the time, the COMPLETE message naming the customer and ' +
                'CASH $' + due + ', and the server already knows.',
      expect: () => {
        if (!/COMPLETED/.test(String(dom.strip))) return 'no COMPLETED strip';
        if (!String(dom.msg).includes(stopNamed(A))) return 'the message does not name the customer';
        if (!String(dom.msg).includes('CASH $' + due)) return 'the message does not record CASH $' + due;
        if (st.queued !== 0) return st.queued + ' events still queued';
        if (ob.pending < 1 || !/PENDING SEND|not been marked sent/.test(String(dom.main))) return 'the human COMPLETE message is not shown as pending';
        return true;
      } });
  });

  /* ---- 13 — the reload is somewhere else ------------------------------- */
  const remaining = () => stopsOf().filter((s) => s.status !== 'COMPLETE' && s.status !== 'CANCELED');
  const nextLoadIndex = () => { const r = remaining(); return r.length ? loadOf(r[0]) : LC; };
  let bLocal = null, B = null;

  await step('13-custom-reload', async () => {
    await fetchRoute();
    /* Anything else on load 1 is delivered the same way; the reload state is
       what this capture is about. */
    for (const s of inLoad(1).filter((x) => x.status === 'PENDING')) {
      const info = await shiftInfo();
      const local = phoneStop(info, s);
      await go('#/stop/' + local.id);
      await untilStep(local.id, 'navigate');
      await walkStop(local.id, s.amount_due_display || '');
    }
    await fetchRoute();
    B = remaining()[0];
    if (!B || loadOf(B) !== 2) throw new Error('the next customer is not on load 2: ' + JSON.stringify(B && { load: loadOf(B) }));
    await go('#/home');
    await until('GO TO RELOAD to be the next action', async () => {
      const t = await mainText();
      return /GO TO RELOAD/.test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 160) };
    }, { budgetMs: 6000 });
    const primary = await text('[data-act="goto-load"].btn--big');
    const info = await shiftInfo();
    const lp = (route.data.route.load_points || []).find((p) => Number(p.load_index) === 2);
    const dom = await domValues({ main: '#main', title: '#appbarTitle' });
    await capture(D('13-custom-reload'), { date,
      fixture: 'Load 2 moved from the barn to ' + HSF_AREA[8] + ' before approval.',
      api_truth: { load_points: route.data.route.load_points, on_phone: info.loadPoints,
                   next_customer_load: loadOf(B) },
      dom: { ...dom, primary },
      expected: 'GO TO RELOAD — VETERANS PARK as the one next action; not the barn, not a customer.',
      expect: () => {
        if (!lp || lp.at_home_base !== false) return 'the server does not hold a custom reload for load 2';
        if (!/^GO TO RELOAD — VETERANS PARK/.test(norm(primary))) return 'the primary action reads "' + primary + '"';
        if (/BACK TO THE BARN|Go to /.test(String(dom.main).replace(/Go to the route/, ''))) return 'the barn or a customer is still offered';
        const mine = (info.loadPoints || []).find((p) => Number(p.load_index) === 2);
        if (!mine || mine.name !== lp.name || mine.address !== lp.address) return 'the phone’s reload point does not match the server: ' + JSON.stringify(mine);
        if (!/reload due/.test(String(dom.main))) return 'the shift card does not say a reload is due';
        return true;
      } });
  });

  /* ---- 14 — load 2 ------------------------------------------------------ */
  await step('14-load-two', async () => {
    await click('[data-act="goto-load"].btn--big');
    await until('load 2 to open', async () => /#\/load\/2/.test(String(await hash())) ? { ok: true } : { ok: false }, { budgetMs: 5000 });
    await wait(800);
    const t = await mainText();
    const title = await text('#appbarTitle');
    const mine = inLoad(2), later = stopsOf().filter((s) => loadOf(s) > 2);
    const lp = (route.data.route.load_points || []).find((p) => Number(p.load_index) === 2);
    const dom = await domValues({ main: '#main', title: '#appbarTitle', bar: '#actionbar' });
    await capture(D('14-load-two'), { date, focus: '#main',
      api_truth: { load_2: mine.map((s) => ({ name: stopNamed(s), address: stopAddr(s) })), reload_at: lp && lp.name },
      dom,
      expected: 'Load 2 of ' + LC + ': reload first, only this load’s customer, and CONFIRM THIS LOAD.',
      expect: () => {
        if (!same(title, ('Load 2 of ' + LC))) return 'titled "' + title + '"';
        if (!/Reload first/.test(t)) return 'the manifest does not say to reload first';
        for (const s of mine) if (!t.includes(stopNamed(s)) && !t.includes(stopAddr(s))) return 'load 2 customer ' + stopAddr(s) + ' is missing';
        for (const s of later) if (t.includes(stopAddr(s)) || t.includes(stopNamed(s))) return 'a later customer is on load 2';
        for (const s of inLoad(1)) if (t.includes(stopAddr(s)) || t.includes(stopNamed(s))) return 'a load 1 customer is on load 2';
        if (!/CONFIRM THIS LOAD IS ON THE TRUCK|LOAD READY/.test(String(dom.bar))) return 'no CONFIRM control';
        return true;
      } });
    await click('[data-act="load-confirm"][data-id="2"]');
    await until('LEFT THE BARN to be offered', () => exists('[data-act="load-left-barn"][data-id="2"]'), { budgetMs: 5000 });
    await click('[data-act="load-left-barn"][data-id="2"]');
    await until('the server to record load 2 started and confirmed', async () => {
      const l = await driverLoads(drv, date);
      const l2 = ((l.data && l.data.loads) || []).find((x) => x.load_index === 2);
      return l2 && l2.confirmed_at && l2.started_at ? { ok: true } : { ok: false, saw: l2 };
    }, { budgetMs: 10000, every: 500 });
  });

  /* ---- 15 / 16 / 17 — no signal, then signal ---------------------------- */
  let offline = false;
  const goOffline = async () => {
    await chrome.send('Network.enable', {});
    await chrome.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await chrome.eval(`(function(){ window.dispatchEvent(new Event('offline')); return 1; })()`);
    offline = true;
  };
  const goOnline = async () => {
    await chrome.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await chrome.eval(`(function(){ window.dispatchEvent(new Event('online')); return 1; })()`);
    offline = false;
  };

  try {
    await step('15-offline', async () => {
      await go('#/stops');
      await goOffline();
      await until('the panel to say OFFLINE', async () => {
        const p = await text('#sharedPanel');
        return /OFFLINE/.test(p) ? { ok: true } : { ok: false, saw: p.slice(0, 120) };
      }, { budgetMs: 6000 });
      const st = await sharedStatus();
      const rows = Number(await chrome.eval(`document.querySelectorAll('[data-act="goto-stop"]').length`));
      const pill = await text('#sharedPanel .pill');
      const dom = await domValues({ panel: '#sharedPanel', main: '#main', strip: '#main .statusstrip' });
      await capture(D('15-offline'), { date,
        fixture: 'Network emulation OFFLINE on the phone; the server is untouched.',
        api_truth: { server_stops: route.data.stops.length, phone_online: st.online, queued: st.queued },
        dom: { ...dom, pill },
        expected: 'OFFLINE on the panel, "using last downloaded route", and every stop still listed.',
        expect: () => {
          if (st.online !== false) return 'the shared layer still thinks it is online';
          if (!same(pill, 'OFFLINE')) return 'the pill reads "' + pill + '"';
          if (!/USING LAST DOWNLOADED ROUTE/.test(String(dom.panel))) return 'the panel does not say it is using the last download';
          if (rows !== route.data.stops.length) return rows + ' rows against ' + route.data.stops.length + ' stops';
          return true;
        } });
    });

    await step('16-outbox', async () => {
      const info = await shiftInfo();
      bLocal = phoneStop(info, B);
      await go('#/stop/' + bLocal.id);
      await untilStep(bLocal.id, 'navigate');
      await walkStop(bLocal.id, B.amount_due_display || '');
      await go('#/stops');
      await wait(400);
      const panel = await text('#sharedPanel');
      const st = await sharedStatus();
      await go('#/outbox');
      await wait(400);
      const ob = await outboxPending();
      const rows = await evJ(`return JSON.stringify(Array.prototype.map.call(document.querySelectorAll('.obrow'), function (r) {
        return { pills: Array.prototype.map.call(r.querySelectorAll('.pill'), function (p) { return p.innerText.trim(); }), mark: !!r.querySelector('[data-act="ob-mark"]') }; }));`);
      const dom = await domValues({ main: '#main', title: '#appbarTitle', note: '#main .note' });
      await capture(D('16-outbox'), { date,
        fixture: stopNamed(B) + ' completed with no signal.',
        api_truth: { queued_events: st.queued, panel_line: panel.slice(0, 200), outbox_pending: ob.pending,
                     outbox_types: ob.types, badge: ob.badge },
        dom: { ...dom, rows: JSON.stringify(rows) },
        expected: 'The panel counts the machine updates waiting; the Outbox counts the human ' +
                  'messages still PENDING SEND; the badge matches.',
        expect: () => {
          if (!(st.queued > 0)) return 'no events are queued';
          if (!panel.includes(st.queued + ' update(s) waiting to send.')) return 'the panel does not count ' + st.queued + ' updates: ' + panel.slice(0, 160);
          if (!/OFFLINE/.test(panel)) return 'the panel is not OFFLINE';
          if (ob.pending < 1) return 'nothing pending in the Outbox store';
          if (!String(dom.note).includes(ob.pending + ' message' + (ob.pending === 1 ? '' : 's') + ' waiting to send')) return 'the Outbox note does not count ' + ob.pending + ': ' + dom.note;
          const pendingRows = rows.filter((r) => r.pills.includes('PENDING SEND'));
          if (pendingRows.length !== ob.pending) return pendingRows.length + ' PENDING SEND rows for ' + ob.pending + ' pending messages';
          if (!rows.every((r) => r.pills.includes('COMPLETE'))) return 'a row is not a COMPLETE message';
          if (String(ob.badge) !== String(ob.pending)) return 'the badge reads ' + ob.badge;
          return true;
        } });
    });

    await step('17-reconnected', async () => {
      await goOnline();
      const st = await until('everything queued to go up', async () => {
        const s = await sharedStatus();
        return s.queued === 0 && s.online ? s : { ok: false, saw: s };
      }, { budgetMs: 20000, every: 700 });
      await until('the server to record ' + stopNamed(B) + ' as COMPLETE', async () => {
        await fetchRoute();
        const s = byOrder(B.order_id);
        return s && s.status === 'COMPLETE' ? { ok: true } : { ok: false, saw: s && s.status };
      }, { budgetMs: 15000, every: 700 });
      await go('#/stops');
      await wait(500);
      const pill = await text('#sharedPanel .pill');
      const ob = await outboxPending();
      const dom = await domValues({ panel: '#sharedPanel', main: '#main' });
      await capture(D('17-reconnected'), { date,
        api_truth: { queued: st.queued, server_status: byOrder(B.order_id).status, outbox_pending_by_design: ob.pending },
        dom: { ...dom, pill },
        expected: 'ONLINE, "Everything sent", the server shows the stop complete — and the ' +
                  'human message stays PENDING until a person marks it sent.',
        expect: () => {
          if (!same(pill, 'ONLINE')) return 'the pill reads "' + pill + '"';
          if (!/Everything sent/.test(String(dom.panel))) return 'the panel does not say Everything sent';
          if (/USING LAST DOWNLOADED ROUTE/.test(String(dom.panel))) return 'the offline note is still showing';
          if (byOrder(B.order_id).status !== 'COMPLETE') return 'the server has not recorded the offline completion';
          return true;
        } });
    });
  } finally {
    if (offline) { try { await goOnline(); } catch { /* the next scenario checks */ } }
  }

  /* ---- 11 / 12 — back to the barn for the last load --------------------- */
  let C = null, cLocal = null;
  await step('11-return-to-barn', async () => {
    await fetchRoute();
    for (const s of inLoad(2).filter((x) => x.status === 'PENDING')) {
      const info = await shiftInfo();
      const local = phoneStop(info, s);
      await go('#/stop/' + local.id);
      await untilStep(local.id, 'navigate');
      await walkStop(local.id, s.amount_due_display || '');
    }
    await fetchRoute();
    C = remaining()[0];
    if (!C || loadOf(C) < 3) throw new Error('no customer is left on a later load: ' + JSON.stringify(C && { load: loadOf(C) }));
    await go('#/home');
    await until('BACK TO THE BARN to be the next action', async () => {
      const t = await mainText();
      return /BACK TO THE BARN/.test(t) ? { ok: true } : { ok: false, saw: t.slice(0, 160) };
    }, { budgetMs: 6000 });
    const primary = await text('[data-act="goto-load"].btn--big');
    const lv = await driverLoads(drv, date);
    const dom = await domValues({ main: '#main', title: '#appbarTitle' });
    const want = 'BACK TO THE BARN — LOAD ' + loadOf(C) + ' OF ' + LC;
    await capture(D('11-return-to-barn'), { date,
      api_truth: { next_customer: stopNamed(C), its_load: loadOf(C), load_count: LC,
                   load_2_returned_yet: (((lv.data && lv.data.loads) || []).find((l) => l.load_index === 2) || {}).returned_at || null },
      dom: { ...dom, primary },
      expected: want + ' — the barn, not a driveway, with an empty truck.',
      expect: () => {
        if (!same(primary, norm(want))) return 'the primary action reads "' + primary + '"';
        if (new RegExp('Go to ' + stopNamed(C)).test(String(dom.main))) return 'the driver is sent to a customer with an empty truck';
        if (!/reload due/.test(String(dom.main))) return 'the shift card does not say a reload is due';
        return true;
      } });
  });

  await step('12-barn-reload', async () => {
    await go('#/stops');
    await wait(500);
    /* THE reload this step is about — the one that closes the load before C —
       not the first reload on the list. A finished reload keeps its row. */
    const sel = '[data-act="load-returned"][data-id="' + (loadOf(C) - 1) + '"]';
    const focus = '#main li.card--brand:has(' + sel + ')';
    await until('the reload step to be on the list', () => exists(focus), { budgetMs: 5000 });
    const card = await text(focus);
    const order = await evJ(`var t=document.getElementById('main').innerText; var i1=t.indexOf('LOAD ' + ${loadOf(C) - 1} + ' OF'), ib=t.lastIndexOf('BACK TO THE BARN'), i2=t.indexOf('LOAD ' + ${loadOf(C)} + ' OF'); return JSON.stringify({ i1: i1, ib: ib, i2: i2 });`);
    const btn = await evJ(`var b=document.querySelector(${JSON.stringify(sel)}); return JSON.stringify(b ? { id: b.getAttribute('data-id'), label: b.innerText.trim() } : null);`);
    const dom = await domValues({ main: '#main', card: focus });
    await capture(D('12-barn-reload'), { date, focus,
      api_truth: { previous_load: loadOf(C) - 1, next_load: loadOf(C), load_count: LC },
      dom: { ...dom, button: JSON.stringify(btn), order: JSON.stringify(order) },
      expected: 'BACK TO THE BARN drawn between load ' + (loadOf(C) - 1) + ' and load ' + loadOf(C) +
                ', with RELOAD as the step itself.',
      expect: () => {
        if (!btn) return 'no RELOAD control';
        if (String(btn.id) !== String(loadOf(C) - 1)) return 'RELOAD closes load ' + btn.id + ', not ' + (loadOf(C) - 1);
        if (!same(btn.label, 'RELOAD — LOAD ' + loadOf(C))) return 'the button reads "' + btn.label + '"';
        if (!/Load \d is finished and the truck is empty/.test(card)) return 'the step does not say the truck is empty';
        if (!(order.i1 > -1 && order.ib > order.i1 && order.i2 > order.ib)) return 'the reload is not between the two loads: ' + JSON.stringify(order);
        return true;
      } });
    await click(sel);
    await until('the next manifest to open', async () => new RegExp('#/load/' + loadOf(C)).test(String(await hash())) ? { ok: true } : { ok: false }, { budgetMs: 5000 });
    await until('the server to record the return to the barn', async () => {
      const l = await driverLoads(drv, date);
      const prev = ((l.data && l.data.loads) || []).find((x) => x.load_index === loadOf(C) - 1);
      const nxt = ((l.data && l.data.loads) || []).find((x) => x.load_index === loadOf(C));
      return prev && prev.returned_at && nxt && nxt.started_at ? { ok: true } : { ok: false, saw: { prev, nxt } };
    }, { budgetMs: 10000, every: 500 });
    await click('[data-act="load-confirm"][data-id="' + loadOf(C) + '"]');
    await until('LEFT THE BARN to be offered', () => exists('[data-act="load-left-barn"][data-id="' + loadOf(C) + '"]'), { budgetMs: 5000 });
    await click('[data-act="load-left-barn"][data-id="' + loadOf(C) + '"]');
  });

  /* ---- 22 — the end of the route ---------------------------------------- */
  await step('22-end-route', async () => {
    await fetchRoute();
    for (const s of remaining()) {
      const info = await shiftInfo();
      const local = phoneStop(info, s);
      await go('#/stop/' + local.id);
      await untilStep(local.id, 'navigate');
      await walkStop(local.id, s.amount_due_display || '');
    }
    await until('the server to record every stop complete', async () => {
      await fetchRoute();
      const left = remaining().length;
      return left === 0 ? { ok: true } : { ok: false, saw: left };
    }, { budgetMs: 15000, every: 700 });
    await go('#/home');
    await until('End route to be the next action', async () => {
      const t = await text('[data-act="goto-endroute"]');
      return norm(t) === 'End route' ? { ok: true } : { ok: false, saw: t };
    }, { budgetMs: 6000 });
    await click('[data-act="goto-endroute"]');
    await until('the end-route screen', async () => same(await text('#appbarTitle'), 'End route') ? { ok: true } : { ok: false, saw: await text('#appbarTitle') }, { budgetMs: 5000 });
    await wait(400);
    const info = await shiftInfo();
    const cashTotal = info.list.filter((s) => s.status === 'COMPLETE' && s.payMethod === 'CASH')
      .reduce((n, s) => n + Number(String(s.amountCollected || '0').replace(/[^0-9.]/g, '')), 0);
    const serverTotal = stopsOf().filter((s) => s.status === 'COMPLETE')
      .reduce((n, s) => n + Number(String(s.amount_due_display || '0').replace(/[^0-9.]/g, '')), 0);
    const kv = await evJ(`var o={}; Array.prototype.forEach.call(document.querySelectorAll('#main .kvlist.card .kv'), function (r) { var dt=r.querySelector('dt'), dd=r.querySelector('dd'); if (dt&&dd) o[dt.innerText.trim()]=dd.innerText.trim(); }); return JSON.stringify(o);`);
    const dom = await domValues({ main: '#main', title: '#appbarTitle' });
    await capture(D('22-end-route'), { date, focus: '#main',
      api_truth: { completed_on_server: stopsOf().filter((s) => s.status === 'COMPLETE').length,
                   cash_due_on_server: money(serverTotal), cash_collected_on_phone: money(cashTotal) },
      dom: { ...dom, money: JSON.stringify(kv) },
      expected: 'Every stop complete, the money by method — Cash $' + money(serverTotal) +
                ' — and the return checklist offered first.',
      expect: () => {
        if (/still pending on the route/.test(String(dom.main))) return 'the screen says stops are still pending';
        if (kv.Cash !== '$' + money(serverTotal)) return 'Cash reads ' + kv.Cash + ', the approved orders total $' + money(serverTotal);
        if (money(cashTotal) !== money(serverTotal)) return 'the phone collected $' + money(cashTotal);
        if (kv.Unpaid !== '$0.00') return 'Unpaid reads ' + kv.Unpaid;
        if (!/OPEN THE RETURN CHECKLIST/.test(String(dom.main))) return 'the return checklist is not offered';
        return true;
      } });
  });

  /* ---- 23 — call the operator ------------------------------------------- */
  await step('23-problem', async () => {
    await go('#/home');
    await click('[data-act="goto-operator"]');
    await until('the operator screen', async () => same(await text('#appbarTitle'), 'Call operator') ? { ok: true } : { ok: false, saw: await text('#appbarTitle') }, { budgetMs: 5000 });
    const facts = await evJ(`var a=document.querySelector('#main a[href^="tel:"]'); var st={}; try{st=JSON.parse(localStorage.getItem('hsf_driver_settings_v1')||'{}');}catch(e){}
      return JSON.stringify({ label: a?a.innerText.trim():null, href: a?a.getAttribute('href'):null, phone: st.operatorPhone||null,
        reasons: document.querySelectorAll('#main ul.help-body li').length, expected: (window.HSF&&HSF.CALL_OPERATOR_REASONS||[]).length });`);
    const dom = await domValues({ main: '#main', title: '#appbarTitle' });
    await capture(D('23-problem'), { date, focus: '#main',
      api_truth: { operator_phone: facts.phone, reasons_in_sop: facts.expected },
      dom: { ...dom, ...facts },
      expected: 'CALL OPERATOR is one tap to the configured number; every SOP reason is ' +
                'listed; the driver never offers a discount alone.',
      expect: () => {
        if (facts.label !== 'CALL OPERATOR') return 'no CALL OPERATOR link';
        const digits = String(facts.phone || '').replace(/[^0-9+]/g, '');
        if (!digits || !String(facts.href).includes(digits)) return 'the link dials ' + facts.href + ', settings say ' + facts.phone;
        if (!String(dom.main).includes(facts.phone)) return 'the number is not printed';
        if (!facts.expected || facts.reasons !== facts.expected) return facts.reasons + ' reasons listed of ' + facts.expected;
        if (!/Do not independently offer a discount/.test(String(dom.main))) return 'the discount rule is missing';
        return true;
      } });
  });

  /* ---- 24 — build and cache version ------------------------------------ */
  await step('24-about', async () => {
    await go('#/home');
    await click('[data-act="goto-setup"]');
    await until('the settings screen', async () => /#\/setup/.test(String(await hash())) && (await exists('#main .note--ok')) ? { ok: true } : { ok: false }, { budgetMs: 5000 });
    const served = await fetch(API + '/precache-manifest.js').then((r) => r.text()).catch(() => '');
    const servedCache = (/HSF_CACHE\s*=\s*['"]([^'"]+)['"]/.exec(served) || [])[1] || null;
    const pageCache = await chrome.eval('String(self.HSF_CACHE)');
    const focus = '#main .card:has(.note--ok)';
    const about = await text(focus);
    const dom = await domValues({ about: focus, title: '#appbarTitle' });
    await capture(D('24-about'), { date, focus,
      api_truth: { cache_served: servedCache, cache_in_page: pageCache },
      dom,
      expected: 'CURRENT VERSION with the build, and the cache name that the served ' +
                'precache manifest actually declares.',
      expect: () => {
        if (!servedCache) return 'the server did not serve a precache manifest';
        if (pageCache !== servedCache) return 'the page runs cache ' + pageCache + ', the server serves ' + servedCache;
        if (!about.includes('Cache: ' + servedCache)) return 'the About card does not name cache ' + servedCache;
        if (!/CURRENT VERSION/.test(about)) return 'no CURRENT VERSION card';
        if (!/Driver build \d+\.\d+/.test(about)) return 'no build number';
        if (!/BOOT DIAGNOSTICS/.test(about)) return 'boot diagnostics are not reachable';
        return true;
      } });
  });
}
