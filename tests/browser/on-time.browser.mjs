/* ON TIME AT THE BARN, ON THE SCREENS (on-time-1, Operator 5.0H.166.0 / Driver 4.34.0 / hsf-driver-v111; owner 2026-11-06).
 *
 * "We need to make it so the drivers have to be more on time so we force them to do better." The backend suite (on-time.test)
 * holds the rules; this walks the screens at 390 x 844:
 *
 *   DRIVER, on a real sent route walked as its own day: Home says "Be at the barn by", a countdown, and a quiet
 *   I'm running late; it opens one question with big buttons; 30 min tells HSF (a row on the server) and Home then says
 *   "You told HSF: there about ..." with "Later than that?". Parking at the next stop 20+ min later than finishing the last
 *   one plus the planned drive asks "Why?" once (six buttons); Traffic is recorded and the question goes.
 *   OPERATOR (Lyle), on the business today: a driver told 25 minutes ago with no barn check-in who said he is running late
 *   gets ONE card on TODAY: who, how late, his customers (two past their texted window, one close to its end), TEXT 2
 *   CUSTOMERS opens the two update texts with COPY THE TEXT. 390 wide and 200% text: nothing scrolls sideways.
 *   The scorecard has "Barn on time (30 d)" on every card.
 *
 * Screenshots: on-time-* (tests/browser/artifacts). The today rows it writes are cancelled at the end.
 *
 *   node tests/browser/on-time.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = [['operator/operator.js', 'deploy/operator/operator.js'], ['app.js', 'deploy/app.js'], ['driver-shared.mjs', 'deploy/driver-shared.mjs']]
    .filter(([a, b]) => { try { return readFileSync(a, 'utf8') !== readFileSync(b, 'utf8'); } catch { return true; } });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/ is behind the source for ' + stale.map((x) => x[0]).join(', ')); process.exit(1); }
}
const DB_FILE = (() => {
  try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
const insert = (table, row) => `INSERT OR IGNORE INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(lit).join(', ')});`;

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(250);
  }
  return false;
}
const LAYOUT = `(function(){
  var vw = document.documentElement.clientWidth;
  var wide = [].filter.call(document.querySelectorAll('body *'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1 && !e.closest('[hidden]'); })
    .map(function (e) { return e.tagName + '.' + e.className; }).slice(0, 5);
  return JSON.stringify({ sideways: document.documentElement.scrollWidth > vw + 1, wide: wide });
})()`;
const home = async () => JSON.parse(await js(`JSON.stringify((function(){
  var q = function (s) { return document.querySelector(s); };
  var late = q('[data-act="goto-late"]');
  return { h1: ((q('#main h1') || {}).textContent || '').trim(), countdown: q('[data-barn-countdown]') ? q('[data-barn-countdown]').textContent : null,
    late: late ? late.textContent.trim() : null, said: q('[data-late-said]') ? q('[data-late-said]').textContent.trim() : null };
})())`));
const pair = async (driverId, token, name) => {
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(name)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
};

const TODAY_RTE = 'rte_ontime_' + tail;
try {
  await chrome.setViewport(390, 844);

  console.log('\n== the driver: the barn time, a countdown, and I’m running late ==');
  const [D] = await emptyDays(async (p) => (await api(p)).data, { seed: 6311, count: 1 });
  const drv = (await api('/api/operator/drivers', { body: { display_name: 'Mason Bell ' + tail, phone: '(555) 038-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
  await api('/api/operator/trucks', { body: { driver_id: drv.driver_id, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'On-time fixture. Not a real measurement.', name: 'Truck', year: '2017',
    make: 'Ford', model: 'F-150' } });
  await api('/api/operator/availability', { body: { date: D, driver_id: drv.driver_id, response: 'YES', requested_start: '13:00' } });
  const ids = [];
  for (const i of [0, 1]) {
    const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'ontime-' + i + stamp,
      customer_name: ['Grace Whitaker', 'Daniel Ruiz'][i] + ' ' + tail, phone: '(555) 039' + i + '-' + tail,
      address: (30 + i) + ' Invented Timing Rd, Cumming, GA 30040', service: 'STACKED', requested_date: D, expected_home: 'YES',
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    ids.push(o.data && o.data.order_id);
    await api('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: drv.driver_id, date: D } });
  }
  const offered = await api('/api/operator/plan?date=' + D);
  const sent = await api('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'ontime-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })),
    objective: offered.data.plan.objective, engine: offered.data.plan.engine } });
  eq('the day is sent', sent.status, 200);

  await pair(drv.driver_id, drv.device_token, 'Mason Bell ' + tail);
  await setToday(D);
  await syncNow();
  eq('the phone holds the route', await js(`HSFApp.getShift().sharedRoute && HSFApp.getShift().sharedRoute.routeDate`), D);
  ok('  its stops carry the frozen planned times', await js(`HSFApp.getShift().stops.every(function (s) { return s.plannedArriveMin > 0 && s.plannedLeaveMin > s.plannedArriveMin; })`),
    await js(`JSON.stringify(HSFApp.getShift().stops.map(function (s) { return [s.plannedArriveMin, s.plannedLeaveMin]; }))`));
  await render('#/home'); await wait(800);
  let h = await home();
  ok('Home: "Be at the barn by ..."', /^Be at the barn by \d{1,2}:\d{2} [AP]M$/.test(h.h1), h);
  ok('  a countdown under it', /^(In \d|Now$|\d.* past your barn time$)/.test(h.countdown || ''), h);
  eq('  and the quiet button', h.late, 'I’m running late');
  eq('  nothing scrolls sideways', JSON.parse(await js(LAYOUT)).sideways, false);
  await chrome.screenshot('on-time-1-home-countdown');

  eq('it opens one question', await click('[data-act="goto-late"]'), 'OK'); await wait(600);
  const q = JSON.parse(await js(`JSON.stringify({ h1: (document.querySelector('#main h1') || {}).textContent,
    opts: [].map.call(document.querySelectorAll('[data-act="late-eta"]'), function (b) { return [b.textContent.trim(), Math.round(b.getBoundingClientRect().height)]; }) })`));
  eq('  "How many more minutes until you’re at the barn?"', q.h1, 'How many more minutes until you’re at the barn?');
  eq('  seven big answers', q.opts.map((o) => o[0]), ['10 min', '15 min', '20 min', '30 min', '45 min', '1 hour', '1 h 30 min']);
  ok('  each at least 56 px tall', q.opts.every((o) => o[1] >= 56), q.opts);
  await chrome.screenshot('on-time-2-how-late');

  eq('30 min', await click('[data-act="late-eta"][data-min="30"]'), 'OK');
  ok('  Home says what he told HSF', await waitFor(`document.querySelector('[data-late-said="30"]')`, 10000));
  h = await home();
  ok('  "You told HSF: there about <time>."', /^You told HSF: there about \d{1,2}:\d{2} [AP]M\.$/.test(h.said || ''), h);
  eq('  and the button is now "Later than that?"', h.late, 'Later than that?');
  await wait(1200);
  const store = JSON.parse(await js(`localStorage.getItem('hsfOnTime_v1') || '{}'`));
  eq('  nothing waiting on the phone: it reached HSF', (store.outbox || []).length, 0);
  if (DB_FILE) eq('  one RUNNING_LATE row on the server, 30 minutes, on his route', sql(`SELECT kind || ':' || eta_minutes || ':' || route_date FROM driver_time_reports WHERE driver_id = ${lit(drv.driver_id)};`),
    'RUNNING_LATE:30:' + D);
  await chrome.screenshot('on-time-3-home-told');

  console.log('\n== the next stop asks "why?" after a long drive ==');
  const stopIds = JSON.parse(await js(`JSON.stringify(HSFApp.getShift().stops.map(function (s) { return s.id; }))`));
  /* The first customer finished on this phone 40 min longer ago than the planned drive to the second. */
  await js(`(function(){ var sh = HSFApp.getShift(), a = sh.stops[0], b = sh.stops[1];
    var planned = b.plannedArriveMin - a.plannedLeaveMin;
    a.status = 'COMPLETE'; a.result.completedAt = Date.now() - (planned + 40) * 60000;
    sh.startedAt = sh.startedAt || Date.now() - 3 * 3600000;
    b.flow.etaTextSent = true; b.flow.enoughWood = true; b.flow.startedDriving = true; b.flow.step = 'navigate';
    HSFApp.saveShift(); return 1; })()`);
  await render('#/stop/' + stopIds[1]); await wait(500);
  await js(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'rd-parked');
    b.setAttribute('data-id', ${J(stopIds[1])}); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('  "That drive took 40 min longer than planned. Why?"', await waitFor(`document.querySelector('[data-gap-ask]')`, 8000));
  const g = JSON.parse(await js(`JSON.stringify({ q: (document.querySelector('[data-gap-ask] .rd-strong') || {}).textContent,
    opts: [].map.call(document.querySelectorAll('[data-act="gap-why"]'), function (b) { return b.textContent.trim(); }) })`));
  ok('  the words', /^That drive took (39|40|41) min longer than planned\. Why\?$/.test(g.q || ''), g);
  eq('  six answers', g.opts, ['Traffic', 'Gas', 'Food', 'Wrong turn', 'Customer issue', 'Other']);
  eq('  nothing sideways', JSON.parse(await js(LAYOUT)).sideways, false);
  await chrome.screenshot('on-time-4-why');
  eq('Traffic', await click('[data-act="gap-why"][data-v="TRAFFIC"]'), 'OK');
  ok('  the question goes', await waitFor(`!document.querySelector('[data-gap-ask]')`, 6000));
  await wait(1500);
  if (DB_FILE) {
    const row = sql(`SELECT reason || ':' || (gap_minutes - planned_drive_minutes) FROM driver_time_reports
      WHERE driver_id = ${lit(drv.driver_id)} AND kind = 'GAP_REASON';`);
    ok('  TRAFFIC is on the server for that stop, the drive and the plan 40 min apart', /^TRAFFIC:(39|40|41)$/.test(row), row);
  }
  await setToday(null);

  console.log('\n== Lyle’s TODAY: one card for a driver late to the barn ==');
  const nowEt = await js(`(function(){ var p = HSFBusinessDate.clock().split(':'); return (Number(p[0]) % 24) * 60 + Number(p[1]); })()`);
  const TODAY = await js(`HSFBusinessDate.today()`);
  if (!DB_FILE || nowEt < 90 || nowEt > 21 * 60) {
    console.log('   (TODAY part needs the local database and an Eastern clock between 1:30 AM and 9 PM: NOT RUN)'); notRun++;
  } else {
    const told = Math.floor((nowEt - 25) / 5) * 5;
    const clock = (m) => { const h = Math.floor(m / 60) % 24, mm = m % 60; return (h % 12 === 0 ? 12 : h % 12) + ':' + String(mm).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM'); };
    const TS = new Date().toISOString();
    const at = (min) => new Date(Date.now() + (min - nowEt) * 60000).toISOString();
    const rows = [
      insert('drivers', { id: 'drv_ontime_' + tail, display_name: 'Caleb Strickland', phone: '(555) 040-' + tail, active: 1, role: 'DRIVER',
        training_status: 'READY', driver_tier: 1, created_at: TS, updated_at: TS }),
      insert('routes', { id: TODAY_RTE, route_date: TODAY, driver_id: 'drv_ontime_' + tail, status: 'APPROVED', version: 1, data_mode: 'PRODUCTION',
        load_count: 1, approved_at: TS, created_at: TS, updated_at: TS,
        planned_schedule_json: J({ starts_at_barn: clock(told + 15), told_barn_at: clock(told) }) }),
      insert('driver_time_reports', { id: 'dtr_ontime_' + tail, route_id: TODAY_RTE, driver_id: 'drv_ontime_' + tail, route_date: TODAY, kind: 'RUNNING_LATE',
        eta_minutes: 40, expected_at: at(told + 60), client_key: 'k' + tail, client_at: at(told + 20), time_basis: 'PHONE', recorded_at: at(told + 20),
        data_mode: 'PRODUCTION', created_at: at(told + 20) })];
    [['Ellen Brooks', 45, [-90, 15]], ['Michael Shaw', 150, [-60, 30]], ['Nora Pike', 260, [-60, 60]]].forEach(([name, off, w], i) => {
      const o = 'ord_ontime_' + tail + i, s = 'stp_ontime_' + tail + i, pa = told + off;
      rows.push(insert('orders', { id: o, canonical_key: o, customer_name: name, phone: '(555) 041' + i + '-' + tail,
        address: (60 + i) + ' Invented Late Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
        requested_date: TODAY, planned_date: TODAY, order_status: 'ASSIGNED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS }));
      rows.push(insert('route_stops', { id: s, route_id: TODAY_RTE, order_id: o, stop_sequence: i + 1, status: 'PENDING', load_index: 1,
        planned_arrival_min: pa, planned_departure_min: pa + 55, version: 1, created_at: TS, updated_at: TS }));
      rows.push(insert('customer_message_snapshots', { communication_id: 'com_ontime_' + tail + i, order_id: o, route_stop_id: s, route_id: TODAY_RTE,
        route_version: 1, driver_id: 'drv_ontime_' + tail, driver_first_name: 'Caleb', delivery_date: TODAY, range_start_min: pa + w[0],
        range_end_min: pa + w[1], planned_arrival_min: pa, sent_at: TS, created_at: TS }));
    });
    sql(rows.join('\n'));

    const t = await api('/api/operator/today?date=' + TODAY);
    const need = ((t.data && (t.data.needs_you || (t.data.data && t.data.data.needs_you))) || []).find((x) => x.type === 'DRIVER_LATE_TO_BARN' && x.route_id === TODAY_RTE);
    ok('the API has ONE late-to-the-barn card for him', !!need, ((t.data && t.data.needs_you) || []).map((x) => x.type).slice(0, 20));
    eq('  running late, 60 min, two customers past their window and one close', need && [need.late_barn.state, need.late_barn.minutes_late,
      need.late_barn.customers.map((c) => c.name + ':' + c.level)], ['SAID_LATE', 60, ['Ellen Brooks:LATE', 'Michael Shaw:LATE', 'Nora Pike:TIGHT']]);

    await chrome.goto(API + '/operator/'); await wait(1500);
    await js(`(function(){
      var e = document.getElementById('enrollCard');
      if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
        var s=document.getElementById('identitySel'); if(s) s.value='OPERATOR';
        document.getElementById('deviceLabel').value='On time ' + Date.now();
        document.getElementById('secretInput').value=${J(ADMIN)};
        document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
      return 'OPEN'; })()`);
    ok('the Operator opens as Lyle', await waitFor(`!document.getElementById('tabs').hidden`, 40000));
    ok('  TODAY draws the card, with the not-left key', await waitFor(`document.querySelector('[data-card~="late:${TODAY_RTE}"]')`, 40000));
    /* The card on its own, the way TODAY draws it, so the screenshot and the measurements are of it. */
    await js(`(function(){ var c = document.querySelector('[data-card~="late:${TODAY_RTE}"]'); var box = document.getElementById('needsBody');
      box.innerHTML = '<section class="card card--needs">' + c.outerHTML + '</section>'; box.hidden = false;
      var p = box; while (p) { if (p.hidden) p.hidden = false; p = p.parentElement; } window.scrollTo(0, box.getBoundingClientRect().top + window.scrollY - 60); return 1; })()`);
    const card = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('#needsBody [data-card~="late:${TODAY_RTE}"]');
      return { who: (c.querySelector('.exc-who') || {}).textContent, what: (c.querySelector('.exc-what') || {}).textContent,
        lines: [].map.call(c.querySelectorAll('[data-lbarn-stop]'), function (li) { return li.innerText.replace(/\\s+/g, ' ').trim(); }),
        buttons: [].map.call(c.querySelectorAll('button'), function (b) { return b.textContent.trim(); }) }; })())`));
    eq('  "Caleb Strickland is running late to the barn"', card.who, 'Caleb Strickland is running late to the barn');
    ok('  told, what he said, and how late', new RegExp('^Told ' + clock(told) + '\\. At .* he said 40 min, so about ' + clock(told + 60) + ' \\(60 min late\\)\\.').test(card.what || ''), card.what);
    eq('  one line per customer', card.lines.length, 3);
    ok('  the late ones say when they are now and when their window ended', /^Ellen Brooks now about \d{1,2}:\d{2} [AP]M, window ended/.test(card.lines[0] || ''), card.lines);
    eq('  the buttons: TEXT 2 CUSTOMERS, then the call and the day', card.buttons.slice(0, 3), ['TEXT 2 CUSTOMERS', 'CALL CALEB', 'OPEN THE DAY']);
    eq('  nothing scrolls sideways', JSON.parse(await js(LAYOUT)).sideways, false);
    await chrome.screenshot('on-time-5-today-card');

    eq('TEXT 2 CUSTOMERS', await click('#needsBody [data-act="lbarn-texts"]'), 'OK');
    ok('  opens the two texts', await waitFor(`document.querySelectorAll('#opSheet [data-act="lbarn-copy"]').length === 2`, 6000));
    const texts = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#opSheet .riskmsg'), function (p) { return p.textContent; }))`));
    ok('  each to the customer by title and surname, no em dash', texts.length === 2 && /^Hi Ms\. Brooks, /.test(texts[0]) && /^Hi Mr\. Shaw, /.test(texts[1]) &&
      texts.every((x) => !/—/.test(x) && /running a little behind the window we gave you/.test(x)), texts);
    await chrome.screenshot('on-time-6-texts');
    console.log('\n== at 200% text ==');
    await js(`(function(){ document.documentElement.style.fontSize = '200%'; return 1; })()`); await wait(300);
    eq('  the sheet: nothing sideways', JSON.parse(await js(LAYOUT)).sideways, false);
    await chrome.screenshot('on-time-7-texts-large');
    await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
    eq('  the card: nothing sideways', JSON.parse(await js(LAYOUT)).sideways, false);
    await chrome.screenshot('on-time-8-card-large');
    await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
  }

  console.log('\n== the scorecard ==');
  const sc = (await api('/api/operator/driver-scorecard?window=30d')).data;
  const cards = (sc && (sc.drivers || (sc.data && sc.data.drivers))) || [];
  ok('every card carries "Barn on time (30 d)"', cards.length > 0 && cards.every((c) => (c.key_numbers || []).some((k) => k.key === 'barn_30d' && k.label === 'Barn on time (30 d)')),
    cards.slice(0, 2).map((c) => c.key_numbers));
  ok('  and "On time at the barn" is a reliability measure', cards.every((c) => c.metrics && c.metrics.barn_on_time && c.metrics.barn_on_time.category === 'reliability'));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  /* The today rows leave TODAY for whatever runs next: the route cancelled, the orders archived (nothing deleted). */
  if (DB_FILE) {
    try {
      sql(`UPDATE routes SET status = 'CANCELED' WHERE id = ${lit(TODAY_RTE)};
           UPDATE route_stops SET status = 'CANCELED' WHERE route_id = ${lit(TODAY_RTE)};
           UPDATE orders SET archived_at = ${lit(new Date().toISOString())} WHERE id LIKE ${lit('ord_ontime_' + tail + '%')};`);
    } catch (e) { console.log('   (cleanup: ' + String(e.message || e).slice(0, 200) + ')'); }
  }
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + (notRun ? '   NOT RUN ' + notRun : ''));
process.exit(failures ? 1 : 0);
