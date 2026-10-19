/* NOW — "WHAT'S GOING ON NOW", ON LYLE'S PHONE (ops-lane-1; driver-location-1's WHERE ARE THE TRUCKS
 * as a whole top-level Operator tab, owner 2026-10-05).
 *
 * Four drivers on one fixture day, each in a state Lyle has to be able to tell apart at a glance:
 *
 *   MOVING     reporting, at speed                    "Moving 34 mph"
 *   STOPPED    reporting, parked for a quarter hour   "Stopped 15 min"
 *   APP CLOSED went quiet after saying so             "App closed since 10:42", last position only
 *   FINISHED   closed the day                         "Day finished 11:05"
 *
 * Plus: NOW is a tab; it opens from TODAY's ON THE ROAD line (through the app's own renderer) and
 * from the day view on the day itself; the quiet phone is listed first; a position that is not
 * current is never offered as "where he is"; tapping a driver shows his trail and day so far; a
 * day with nobody out is one calm line and the next delivery day; it refreshes itself while open;
 * 390 and 320 wide, and 200% text, never scroll sideways; every control is 44px. All fixtures go
 * in through the real driver endpoints. */

import { mkdirSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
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
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

const stamp = String(Date.now()).slice(-6);
const tail = stamp.slice(-4);
let now = Date.now();
const ago = (m) => new Date(now - m * 60000).toISOString();
const [DAY, EMPTY] = await emptyDays(async (p) => (await api(p)).data, { seed: 7412, count: 2 });
const at = (i, k) => ({ lat: 34.20 + k * 0.05 + i * 0.006, lng: -84.14 + i * 0.006 });

console.log('\n== four drivers, four states, ' + DAY + ' ==');
const D = {};
const KINDS = ['MOVING', 'STOPPED', 'CLOSED', 'FINISHED'];
for (const [k, kind] of KINDS.entries()) {
  const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ Truck' + kind.toLowerCase() + ' ' + tail,
    phone: '(555) 015-' + String(Number(tail) + k).padStart(4, '0').slice(-4), training_status: 'READY',
    driver_tier: 1, issue_device: true } });
  await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED',
    capacity_juniors: 4, evidence_note: 'where-trucks browser fixture. Not a real measurement.' } });
  const id = d.data.driver_id, token = d.data.device_token;
  await api('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'wtb-' + stamp + '-' + k,
    customer_name: 'ZZ Truck Wtb' + kind.toLowerCase() + ' ' + tail, phone: '(555) 014-' + String(Number(tail) + k).padStart(4, '0').slice(-4),
    address: (300 + k) + ' Invented Truck Ln, Cumming, GA 30040', service: 'STACKED', requested_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: id, date: DAY } });
  D[kind] = { id, token, k };
}
const offered = await api('/api/operator/plan?date=' + DAY + '&source=MANUAL');
const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'wtb-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is sent', sent.status, 200);
for (const kind of KINDS) {
  const r = await api('/api/driver/route/current?date=' + DAY, { token: D[kind].token });
  D[kind].route = r.data && r.data.route && r.data.route.route_id;
  D[kind].stop = (((r.data && r.data.stops) || [])[0] || {}).stop_id;
}
ok('every driver has a route with a stop', KINDS.every((k) => D[k].route && D[k].stop), KINDS.map((k) => [k, D[k].route, D[k].stop]));

const loc = (kind, body) => api('/api/driver/location', { method: 'POST', token: D[kind].token, body });
/* The clock the fixtures are drawn against starts here, after the slow part (planning). */
now = Date.now();
for (const kind of KINDS) {
  await api('/api/driver/load', { token: D[kind].token, body: { route_id: D[kind].route, load_index: 1, event: 'LEFT_BARN',
    client_created_at: ago(30), write_key: 'wtb_left_' + stamp + kind } });
  await loc(kind, { action: 'START', route_id: D[kind].route, date: DAY, provider: 'WEB_FOREGROUND', started_by: 'DEPARTED' });
}
{
  const k = D.MOVING.k;
  const s = [];
  for (let i = 0; i < 6; i++) s.push({ write_key: 'wtb_m_' + stamp + i, recorded_at: ago(5.5 - i), ...at(i, k), accuracy_m: 9, speed_mps: 15.2 });
  ok('MOVING reports', (await loc('MOVING', { samples: s })).data.accepted === 6);
}
{
  const k = D.STOPPED.k;
  await api('/api/driver/events', { token: D.STOPPED.token, body: { event_id: 'wtb_arr_' + stamp, route_stop_id: D.STOPPED.stop,
    event_type: 'ARRIVED', client_created_at: ago(16) } });
  const s = [{ write_key: 'wtb_s_' + stamp + 'x', recorded_at: ago(18), ...at(0, k), accuracy_m: 9, speed_mps: 14 }];
  for (let m = 15, j = 0; m >= 0.5; m -= 2.5, j++) s.push({ write_key: 'wtb_s_' + stamp + j, recorded_at: ago(m), ...at(3, k), accuracy_m: 9, speed_mps: 0 });
  ok('STOPPED reports', (await loc('STOPPED', { samples: s })).data.accepted === s.length);
}
{
  const k = D.CLOSED.k;
  const s = [];
  for (let i = 0; i < 5; i++) s.push({ write_key: 'wtb_c_' + stamp + i, recorded_at: ago(20 - i * 2), ...at(i, k), accuracy_m: 9, speed_mps: 13 });
  await loc('CLOSED', { samples: s });
  ok('CLOSED says the app left the screen', (await loc('CLOSED', { action: 'APP_STATE', state: 'HIDDEN', at: ago(11.5) })).data.recorded === true);
}
{
  const k = D.FINISHED.k;
  const s = [];
  for (let i = 0; i < 4; i++) s.push({ write_key: 'wtb_f_' + stamp + i, recorded_at: ago(28 - i * 2), ...at(i, k), accuracy_m: 9, speed_mps: 12 });
  await loc('FINISHED', { samples: s });
  await api('/api/driver/events', { token: D.FINISHED.token, body: { event_id: 'wtb_fa_' + stamp, route_stop_id: D.FINISHED.stop, event_type: 'ARRIVED', client_created_at: ago(15) } });
  await api('/api/driver/events', { token: D.FINISHED.token, body: { event_id: 'wtb_fc_' + stamp, route_stop_id: D.FINISHED.stop, event_type: 'COMPLETE', client_created_at: ago(10), payload: { method: 'CASH' } } });
  const close = await api('/api/driver/day-close', { token: D.FINISHED.token, body: { route_id: D.FINISHED.route, closed_at: ago(3),
    return_kind: 'BARN', return_at: ago(4), money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 1, stops_settled: 1,
    write_key: 'wtb_close_' + stamp } });
  ok('FINISHED closes the day', close.status === 200, close.data);
}

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (s) => chrome.eval(s);
async function waitFor(cond, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const cards = () => js(`JSON.stringify([].map.call(document.querySelectorAll('#nowList .trk'), function (c) {
  return { id: c.getAttribute('data-driver'), seen: c.getAttribute('data-seen'), motion: c.getAttribute('data-motion'),
    activity: c.getAttribute('data-activity'), stale: c.classList.contains('trk--stale'), text: c.innerText,
    pill: (c.querySelector('.trk-seen') || {}).textContent || null,
    link: (c.querySelector('.trk-pos a') || {}).textContent || null }; }))`).then((s) => JSON.parse(s));
const LAYOUT = `(function(){
  var vw = innerWidth, tabs = document.getElementById('tabs');
  var tabTop = tabs && !tabs.hidden ? tabs.getBoundingClientRect().top : innerHeight;
  var wide = [].filter.call(document.querySelectorAll('#main *'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1; })
    .map(function (e) { return e.tagName + '.' + e.className; }).slice(0, 5);
  return JSON.stringify({ vw: vw, docW: document.documentElement.scrollWidth, sideways: document.documentElement.scrollWidth > vw + 1, wide: wide });
})()`;

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      document.getElementById('deviceLabel').value='Trucks ' + Date.now();
      document.getElementById('newPin').value='5151';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='5151'; document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 20000));

  console.log('\n== NOW is a tab ==');
  {
    const tabs = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#tabs .tab'), function (t) {
      var r = t.getBoundingClientRect(); return { s: t.getAttribute('data-screen'), text: t.innerText.trim(), h: r.height }; }))`));
    eq('the tab bar: Today, Now, Schedule, Orders, Money', tabs.map((t) => t.s), ['today', 'now', 'schedule', 'orders', 'money']);
    ok('  every tab is thumb-sized', tabs.every((t) => t.h >= 44), tabs);
    await js(`document.querySelector('#tabs [data-screen="now"]').click(); 1`);
    ok('the NOW tab opens "On the road"', await waitFor(`document.getElementById('nowTitle') && document.body.getAttribute('data-hsf-now')`, 20000));
    /* operator-redesign-1 (Claude Design O8): NOW is trucks and road problems only. */
    eq('  titled for Lyle', await js(`document.getElementById('nowTitle').textContent`), 'On the road');
    eq('  NOW is lit', await js(`document.querySelector('.tab--on').getAttribute('data-screen')`), 'now');
    ok('  it is about today', /^Today/.test(await js(`document.getElementById('nowWhen').textContent`)));
    const t = await js(`document.getElementById('nowList').innerText`);
    ok('  today: either the drivers out, or one calm line and the next delivery day',
       /No trucks out right now\./i.test(t) ? /Next delivery day: |No delivery day is booked yet\./.test(t) : true, t.slice(0, 300));
  }

  console.log('\n== nobody out: one calm line and the next delivery day ==');
  {
    await js(`(function(){ location.hash = '#now:' + ${J(EMPTY)}; return 1; })()`);
    ok('an empty day says so', await waitFor(`document.getElementById('nowCalm')`, 15000));
    const t = await js(`document.getElementById('nowCalm').innerText`);
    ok('  "No trucks out on <day>." and when the trucks go out next',
       /^No trucks out on /i.test(t) && /(Next delivery day: [A-Z]+DAY, [A-Z]+ \d+\.|No delivery day is booked yet\.)/.test(t), t);
    eq('  nothing else on the screen', await js(`document.querySelectorAll('#nowList .trk').length`), 0);
    await chrome.screenshot('now-calm-390');
  }

  console.log('\n== TODAY\'s ON THE ROAD line opens NOW ==');
  {
    const road = await js(`window.__hsfCycleCard({ date: ${J(DAY)}, stage: 'ROUTES_COMPLETE', short: 'SAT', stage_words: 'ON THE ROAD',
      progress: 7, concern: { code: 'ON_THE_ROAD', head: 'ON THE ROAD · 1 OF 4 DONE', says: 'Nothing needs you.' }, action: null })`);
    ok('the ON THE ROAD card links to NOW', /data-act="go-now"/.test(road) && /See what\u2019s going on now|See what’s going on now/.test(road), road);
    ok('  as a quiet link: the card keeps one primary (none here)', !/btn--primary/.test(road), road);
    const other = await js(`window.__hsfCycleCard({ date: ${J(DAY)}, stage: 'ROUTES', short: 'SAT', stage_words: 'ROUTES',
      progress: 5, concern: { code: 'NOT_STARTED', head: 'ROUTES GO OUT TODAY', says: '' }, action: null })`);
    ok('any other day card has no NOW link', !/go-now/.test(other), other);
    await js(`(function(){ var d = document.createElement('div'); d.innerHTML = ${J(road)}; document.getElementById('main').appendChild(d);
      d.querySelector('[data-act="go-now"]').click(); return 1; })()`);
    ok('tapping it opens NOW for that day', await waitFor(`document.getElementById('nowTitle') && document.querySelectorAll('#nowList .trk').length === 4`, 20000));
  }

  console.log('\n== the four drivers, as Lyle reads them: one row each, his day one tap in (O8) ==');
  const c = await cards();
  const of = (kind) => c.find((x) => x.id === D[kind].id) || {};
  eq('four drivers on the screen', c.length, 4);
  /* THE ROW: who, and where he is in his day ("Stop 1 of 1 · Wtbmoving, Cumming"); a status only when wrong. */
  eq('MOVING: seen live', of('MOVING').seen, 'LIVE');
  ok('  his row says where he is in his day, with the customer\'s last name and town', /Stop 1 of 1 · Wtbmoving/.test(of('MOVING').text), of('MOVING').text);
  ok('  and no status pill: a phone reporting normally says nothing on the row', !of('MOVING').pill, of('MOVING'));
  eq('STOPPED: seen live', of('STOPPED').seen, 'LIVE');
  ok('  his row: stop 1, Wtbstopped', /Stop 1 of 1 · Wtbstopped/.test(of('STOPPED').text), of('STOPPED').text);
  eq('CLOSED: app closed', of('CLOSED').seen, 'APP_CLOSED');
  ok('  "App closed since" a clock time, said out loud on the row', /App closed since \d{1,2}:\d\d [AP]M/.test(of('CLOSED').pill || ''), of('CLOSED'));
  ok('  greyed as not current', of('CLOSED').stale === true);
  eq('FINISHED: day finished', of('FINISHED').seen, 'FINISHED');
  /* HIS DAY, ONE TAP IN: what he is doing, moving or stopped, next stop, progress, where (Maps). */
  const detail = async (kind) => {
    await js(`document.querySelector('.trk[data-driver=${J(D[kind].id)}] [data-act="now-driver"]').click(); 1`);
    await waitFor(`/view=DRIVER/.test(document.body.getAttribute('data-hsf-now') || '') && document.querySelectorAll('#nowList .trk').length === 1`, 15000);
    const d = JSON.parse(await js(`(function(){ var c = document.querySelector('#nowList .trk'); return JSON.stringify({ text: c.innerText,
      pill: (c.querySelector('.trk-seen') || {}).textContent || null, link: (c.querySelector('.trk-pos a') || {}).textContent || null }); })()`));
    await js(`document.querySelector('[data-act="now-back"]').click(); 1`);
    await waitFor(`document.querySelectorAll('#nowList .trk').length === 4`, 15000);
    return d;
  };
  const mv = await detail('MOVING');
  ok('MOVING, one tap in: "Moving 34 mph"', /Moving 34 mph/.test(mv.text), mv.text);
  ok('  "Seen just now" or a minute or two ago, said quietly', /Seen (just now|[12] min ago)/.test(mv.text) && !mv.pill, mv);
  ok('  on the way to stop 1, with the customer\'s last name', /On the way to stop 1 · Wtbmoving/.test(mv.text), mv.text);
  ok('  next stop and progress', /Next: stop 1 · Wtbmoving/.test(mv.text) && /0 delivered · 1 left/.test(mv.text), mv.text);
  eq('  its map link is where he is now', mv.link, 'Open where he is in Maps');
  const st = await detail('STOPPED');
  ok('STOPPED, one tap in: "Stopped 15 min" (or a minute or two more)', /Stopped 1[5-7] min/.test(st.text), st.text);
  ok('  at stop 1 since a clock time', /At stop 1 · Wtbstopped/.test(st.text) && /since \d{1,2}:\d\d [AP]M/.test(st.text), st.text);
  const cl = await detail('CLOSED');
  ok('CLOSED, one tap in: the speed is said in the past', /Was moving 29 mph at/.test(cl.text), cl.text);
  ok('  its map link is the LAST position, with its time', /^Last position, \d{1,2}:\d\d [AP]M, in Maps$/.test(cl.link || ''), cl.link);
  const fi = await detail('FINISHED');
  ok('FINISHED, one tap in: "Day finished" with the time', /Day finished \d{1,2}:\d\d [AP]M/.test(fi.text), fi.text);
  ok('  no speed claimed', !/Moving|Stopped/.test(fi.text), fi.text);
  c.splice(0, c.length, ...(await cards()));
  eq('the quiet phone is listed first', c[0].id, D.CLOSED.id);
  ok('no technical words on the screen', !/GPS|session|WEB_FOREGROUND|NULL|undefined|NaN/.test(c.map((x) => x.text).join(' ')),
     c.map((x) => x.text).join(' | ').slice(0, 600));
  ok('a phone went quiet, so the screen says what a web phone can do',
     /only while the HSF app is open/.test(await js(`(function(){var f=document.getElementById('nowFoot');return f&&!f.hidden?f.textContent:'';})()`)));
  {
    const small = JSON.parse(await js(`JSON.stringify([].filter.call(document.querySelectorAll('#main button, #main a, #main summary'), function (b) {
      var r = b.getBoundingClientRect(); return r.width > 0 && r.height < 44; }).map(function (b) { return b.tagName + ':' + (b.textContent || '').trim().slice(0, 30) + ':' + Math.round(b.getBoundingClientRect().height); }))`));
    eq('every control on NOW is at least 44px tall', small, []);
  }
  await chrome.screenshot('now-list-390');

  console.log('\n== tap a driver: his trail and his day so far ==');
  {
    await js(`document.querySelector('.trk[data-driver=${J(D.STOPPED.id)}] [data-act="now-driver"]').click(); 1`);
    ok('his own screen opens', await waitFor(`document.getElementById('nowDay') && /view=DRIVER/.test(document.body.getAttribute('data-hsf-now') || '')`, 15000));
    eq('  one driver on it', await js(`document.querySelectorAll('#nowList .trk').length`), 1);
    const day = await js(`document.getElementById('nowDay').innerText`);
    ok('  today so far: moving and stopped time, miles', /today so far/i.test(day) && /Moving .* stopped .* mi/.test(day), day);
    const trail = await js(`(function(){ var d = document.getElementById('nowTrail'); if (!d) return null; var closed = !d.open; d.open = true;
      return JSON.stringify({ closed: closed, rows: d.querySelectorAll('li').length, text: d.innerText }); })()`);
    const tr = trail ? JSON.parse(trail) : {};
    ok('  his trail is one tap away (history behind a click)', tr.closed === true && tr.rows > 0 && /Maps/.test(tr.text || ''), tr);
    await chrome.screenshot('now-driver-390');
    await js(`document.querySelector('[data-act="now-back"]').click(); 1`);
    ok('  ← Now goes back to everyone', await waitFor(`document.querySelectorAll('#nowList .trk').length === 4`, 15000));
  }

  console.log('\n== the map, or the list without one ==');
  {
    const mark = await js(`document.body.getAttribute('data-hsf-now')`);
    ok('the screen reports what it drew', /drivers=4;live=2;silent=1;map=(GOOGLE|NONE)/.test(mark || ''), mark);
    if (/map=NONE/.test(mark)) {
      /* operator-map-1: without a street map the day is drawn plainly above the rows (or one quiet line); never a blank box. */
      ok('no street map: a plain drawing of where they are, or one quiet line, above the list', await js(`(function(){ var c = document.getElementById('nowMapCard');
        return !!c && !c.hidden && (!!c.querySelector('.rmap svg') || !(document.getElementById('nowMapLine')||{}).hidden); })()`));
    } else {
      ok('a street map is configured: the map card is on the screen (or hidden if Google failed to load)',
         await js(`!!document.getElementById('nowMapCard')`));
    }
  }

  console.log('\n== it keeps itself current while open; refresh; the day view link ==');
  {
    await js(`document.body.removeAttribute('data-hsf-now'); 1`);
    ok('it asks again by itself within 30 seconds, nobody tapping', await waitFor(`document.body.getAttribute('data-hsf-now')`, 40000));
    /* A LOST ANSWER MUST NOT STOP IT (a phone at the edge of signal). The next ask fails; the one
       after it must still come by itself. */
    await js(`(function(){ var real = window.fetch, failed = 0; window.__nowFailed = 0;
      window.fetch = function (u, o) { if (!failed && /where-trucks/.test(String(u))) { failed = 1; window.__nowFailed = 1;
        return Promise.reject(new TypeError('Failed to fetch')); } return real.apply(this, arguments); };
      document.body.removeAttribute('data-hsf-now'); return 1; })()`);
    ok('  after a failed ask, it keeps asking and the screen comes back by itself',
       await waitFor(`window.__nowFailed === 1 && document.body.getAttribute('data-hsf-now') && document.querySelectorAll('#nowList .trk').length === 4`, 75000),
       await js(`({ failed: window.__nowFailed, mark: document.body.getAttribute('data-hsf-now') })`));
    await js(`document.body.removeAttribute('data-hsf-now'); document.querySelector('[data-act="now-refresh"]').click(); 1`);
    ok('Refresh asks again', await waitFor(`document.body.getAttribute('data-hsf-now')`, 15000));
    await js(`(function(){ location.hash = '#day:' + HSFBusinessDate.today(); return 1; })()`);
    ok('the day view on today offers NOW', await waitFor(`document.querySelector('.dayhead [data-act="go-now"]')`, 15000));
    await js(`(function(){ location.hash = '#day:' + ${J(DAY)}; return 1; })()`);
    await waitFor(`document.getElementById('dayTitle')`, 15000);
    await wait(800);
    ok('  but not on a day the trucks are not out', !(await js(`!!document.querySelector('.dayhead [data-act="go-now"]')`)));
    await js(`(function(){ location.hash = '#now:' + ${J(DAY)}; return 1; })()`);
    ok('#now:DAY opens the screen directly', await waitFor(`document.querySelectorAll('#nowList .trk').length === 4`, 15000));
    eq('  and NOW is lit', await js(`document.querySelector('.tab--on').getAttribute('data-screen')`), 'now');
  }

  console.log('\n== 390 and 320 wide, and large text: no sideways scroll ==');
  for (const view of ['list', 'driver']) {
    if (view === 'driver') {
      await js(`document.querySelector('.trk[data-driver=${J(D.STOPPED.id)}] [data-act="now-driver"]').click(); 1`);
      await waitFor(`document.getElementById('nowDay')`, 15000);
      await js(`(function(){ var d = document.getElementById('nowTrail'); if (d) d.open = true; return 1; })()`);
    }
    for (const [w, h, font] of [[390, 844, ''], [320, 568, ''], [320, 568, '200%']]) {
      await chrome.setViewport(w, h);
      await js(`(function(){ document.documentElement.style.fontSize = ${J(font)}; return 1; })()`);
      await wait(500);
      const L = JSON.parse(await js(LAYOUT));
      ok(view + ' ' + w + 'px' + (font ? ' at ' + font + ' text' : '') + ': no sideways scroll', !L.sideways && !L.wide.length, L);
      await js(`window.scrollTo(0, 0); 1`);
      await chrome.screenshot('now-' + view + '-' + w + (font ? '-200' : ''));
    }
    await js(`document.documentElement.style.fontSize = ''; 1`);
    await chrome.setViewport(390, 844);
  }
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
