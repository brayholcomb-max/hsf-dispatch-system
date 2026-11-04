/* DRIVERS — STATISTICS AND PROFIT BY DAY ON THE PHONE (driver-stats-1, owner 2026-10-20).
 *
 * "Record statistics automatically, so I can rank which drivers are better and make sound profit calls." The backend suite
 * (driver-stats.test) holds every number; this holds the page:
 *
 *   Two real delivery days are made through the real endpoints (orders, approval, the driver's own taps) and moved into the past.
 *   Ana finished hers in the app (a departure, FINISH DAY and the group text's barn time: her hours are known); Ben did not
 *   (his hours are UNKNOWN). Then, on Bray's phone:
 *     Help -> Driver stats opens "Drivers"; MONEY has the same page one tap away, and MONEY stays lit;
 *     each driver row shows four headline numbers (profit per hour, on time, reviews, deliveries); Ben's profit per hour says
 *     Unknown, never $0; a tap opens the details with the reason, and changes nothing;
 *     "This season" / "Last 30 days" switch; "Profit by day" lists both days, Ben's day with profit unknown;
 *     "How the ranking works" carries the formula;
 *     390 and 320 wide and 200% text: nothing scrolls sideways and every button is at least 44 px tall.
 *
 *   node tests/browser/driver-stats.browser.mjs        (API=http://127.0.0.1:8807 for another port)
 */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}
const DB_FILE = (() => {
  try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
if (!DB_FILE) { console.log('\nNOT RUN — no local database file'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/* ------------------------------------------------------------------ two delivery days, moved into the past */
const stamp = String(Date.now()).slice(-6);
const [DAY_A, DAY_B] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7127, count: 2 });
const TODAY = (await call('/api/operator/driver-stats')).data.today;
const back = (n) => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const PAST_A = back(3), PAST_B = back(4);
async function deliveryDay(day, first, n) {
  const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZ ' + first + ' Stats', phone: '(555) 038-' + String(Math.floor(Math.random() * 9000) + 1000),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  ok(first + ' is a driver', drv.status === 200 || drv.status === 201, drv.data);
  await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
  await call('/api/operator/availability', { body: { date: day, driver_id: drv.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  for (let i = 0; i < n; i++) {
    await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'dst-' + first + i + '-' + stamp, customer_name: 'ZZ Dst ' + first + ' ' + i,
      phone: '(555) 039-' + String(Math.floor(Math.random() * 9000) + 1000), address: (80 + i) + ' Stats Rd ' + stamp + ', Cumming', service: 'STACKED',
      requested_date: day, time_window: '8:00am-6:00pm', items: [{ package: 'JUNIOR', quantity: 1 }] } });
  }
  const approved = await approveDay(call, day);
  ok('  ' + first + '’s day was sent', approved.ok, approved.status);
  const cur = await call('/api/driver/route/current?date=' + day, { token: drv.data.device_token });
  const stops = (cur.data && cur.data.stops) || [];
  ok('  with ' + n + ' stop(s)', stops.length === n, stops.length);
  for (const s of stops) {
    for (const [type, payload] of [['PARKED', {}], ['PAYMENT', { method: 'CASH', verified_amount_cents: 29500, tip_cents: 0 }], ['COMPLETE', { pkg: 'JUNIOR', service: 'STACKED' }]]) {
      await call('/api/driver/events', { token: drv.data.device_token,
        body: { event_id: randomUUID(), route_stop_id: s.stop_id, event_type: type, payload, client_created_at: new Date().toISOString() } });
    }
  }
  return drv.data.driver_id;
}
const ANA = await deliveryDay(DAY_A, 'Ana' + stamp, 3);
const BEN = await deliveryDay(DAY_B, 'Ben' + stamp, 1);
sql(`UPDATE routes SET route_date = ${lit(PAST_A)} WHERE route_date = ${lit(DAY_A)} AND driver_id = ${lit(ANA)};`);
sql(`UPDATE routes SET route_date = ${lit(PAST_B)} WHERE route_date = ${lit(DAY_B)} AND driver_id = ${lit(BEN)};`);
const ROUTE_A = sql(`SELECT id FROM routes WHERE route_date = ${lit(PAST_A)} AND driver_id = ${lit(ANA)} LIMIT 1;`);
/* Eastern wall-clock time on PAST_A, as UTC. A fixed -4 h read 2:00 PM as 1:00 PM once PAST_A fell after the clocks changed
   (the babe814b gate on 2026-11-04: PAST_A was 11/1, the first EST day, and Ana came out at 6 paid hours). */
const etOffsetH = (() => {
  const noon = new Date(PAST_A + 'T12:00:00Z');
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', hourCycle: 'h23' }).format(noon)) - 12;
})();
const at = (etHhmm) => { const [h, m] = etHhmm.split(':').map(Number); return new Date(Date.UTC(...PAST_A.split('-').map((v, i) => i === 1 ? v - 1 : +v), h - etOffsetH, m)).toISOString(); };
/* Ana finished in the app: left the barn 8:00 AM, FINISH DAY 2:00 PM, and the group text told her 7:00 AM. Ben did not finish. */
sql(`INSERT OR IGNORE INTO route_departures (id, route_id, driver_id, delivery_date, departed_at, created_at, updated_at) VALUES ('dep_dst_${stamp}', ${lit(ROUTE_A)}, ${lit(ANA)}, ${lit(PAST_A)}, ${lit(at('08:00'))}, ${lit(at('08:00'))}, ${lit(at('08:00'))});`);
sql(`INSERT OR IGNORE INTO route_day_close (route_id, driver_id, delivery_date, return_kind, return_at, closed_at, received_at, closed_by, recorded_late, stops_total, stops_settled, money_handoff, created_at)
     VALUES (${lit(ROUTE_A)}, ${lit(ANA)}, ${lit(PAST_A)}, 'BARN', ${lit(at('14:00'))}, ${lit(at('14:00'))}, ${lit(at('14:00'))}, ${lit(ANA)}, 0, 3, 3, 'DONE', ${lit(at('14:00'))});`);
sql(`INSERT INTO day_packets (id, delivery_date, kind, plan_version, fingerprint, text, generated_at, status, sent_at, sent_by, sent_text, data_mode)
     VALUES ('pk_dst_${stamp}', ${lit(PAST_A)}, 'DRIVER_GROUP', 1, 'fp${stamp}', 'x', ${lit(PAST_A + 'T01:00:00.000Z')}, 'SENT', ${lit(PAST_A + 'T01:00:00.000Z')}, 'bray',
     ${lit('Drivers.\nAna' + stamp + ': at the barn 7:00 AM, out 8:00 AM.')}, 'PRODUCTION');`);
const api = await call('/api/operator/driver-stats');
const season = api.data.windows[0];
const a = season.drivers.find((d) => d.driver_id === ANA), b = season.drivers.find((d) => d.driver_id === BEN);
ok('the API has both drivers', a && b, season.drivers.map((d) => d.driver_name));
ok('  Ana: 3 deliveries, 7 paid hours (7:00 AM to 2:00 PM)', a && a.figures.deliveries.value === 3 && a.figures.paid_hours.value === 7, a && [a.figures.deliveries, a.figures.paid_hours]);
ok('  Ben: profit per hour UNKNOWN, with a reason', b && b.figures.profit_per_hour.unknown && !!b.figures.profit_per_hour.why, b && b.figures.profit_per_hour);

/* ------------------------------------------------------------------ the phone */
const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (s) => chrome.eval(s);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(250);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(b){b.click();return true;}return false;})()`);
const LAYOUT = `(function(){
  var vw = document.documentElement.clientWidth;
  var wide = [].filter.call(document.querySelectorAll('#main *'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1; })
    .map(function (e) { return e.tagName + '.' + e.className; }).slice(0, 5);
  var small = [].filter.call(document.querySelectorAll('#main button'), function (b) { var r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; })
    .map(function (b) { return (b.getAttribute('data-act') || b.id) + ':' + Math.round(b.getBoundingClientRect().height); }).slice(0, 5);
  return JSON.stringify({ vw: vw, sideways: document.documentElement.scrollWidth > vw + 1, wide: wide, small: small });
})()`;

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      var s=document.getElementById('identitySel'); if(s) s.value='BRAY';
      document.getElementById('deviceLabel').value='Stats ' + Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='5353'; document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));

  console.log('\n== Help -> Driver stats ==');
  await click('#tabs [data-screen="money"]');
  await wait(800);
  await click('#menuBtn');
  ok('Help has a "Driver stats" row', await waitFor(`document.getElementById('helpDriverStats') && /Driver stats/.test(document.getElementById('helpDriverStats').textContent)`, 8000));
  await click('#helpDriverStats');
  ok('it opens "Drivers" and loads', await waitFor(`document.getElementById('dstTitle') && document.body.getAttribute('data-hsf-driverstats')`, 30000));
  ok('  titled Drivers', (await js(`document.getElementById('dstTitle').textContent`)) === 'Drivers');
  ok('  MONEY is lit while it is open', (await js(`(document.querySelector('.tab--on')||{getAttribute:function(){return ''}}).getAttribute('data-screen')`)) === 'money');
  const rows = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#dstDrivers .dst-row'), function (r) {
    return { id: r.getAttribute('data-driver'), heads: [].map.call(r.querySelectorAll('.dst-head'), function (h) { return h.innerText.replace(/\\s+/g, ' ').trim(); }) }; }))`));
  const ra = rows.find((r) => r.id === ANA), rb = rows.find((r) => r.id === BEN);
  ok('both drivers are listed', ra && rb, rows.map((r) => r.id));
  ok('  four headline numbers each: profit per hour, on time, reviews, deliveries', ra && ra.heads.length === 4 &&
    /^Profit\/h/.test(ra.heads[0]) && /^On time/.test(ra.heads[1]) && /^Reviews/.test(ra.heads[2]) && /^Deliveries 3$/.test(ra.heads[3]), ra);
  ok('  Ana’s profit per hour is a dollar figure', ra && /\$\d/.test(ra.heads[0]), ra && ra.heads[0]);
  ok('  Ben’s profit per hour says Unknown, never $0', rb && /Unknown/.test(rb.heads[0]) && !/\$0/.test(rb.heads[0]), rb && rb.heads[0]);
  const before = JSON.stringify(api.data.windows[0].drivers.map((d) => d.raw));
  await click(`.dst-row[data-driver="${BEN}"] .dst-toggle`);
  ok('a tap opens Ben’s details', await waitFor(`!document.querySelector('.dst-row[data-driver="${BEN}"] .dst-detail').hidden`, 3000));
  const detail = await js(`document.querySelector('.dst-row[data-driver="${BEN}"] .dst-detail').innerText`);
  ok('  every figure is there, and an unknown one says why', /Paid hours/.test(detail) && /Minutes per stop/.test(detail) && /Kept his word/.test(detail) &&
    /Unknown/.test(detail) && /never finished|No pay record/.test(detail), detail.slice(0, 600));
  ok('  and nothing changed', JSON.stringify((await call('/api/operator/driver-stats')).data.windows[0].drivers.map((d) => d.raw)) === before);
  await chrome.screenshot('driver-stats-390');

  console.log('\n== windows, profit by day, the formula ==');
  ok('two windows: This season and Last 30 days', (await js(`[].map.call(document.querySelectorAll('.dst-segbtn'), function(b){return b.textContent;}).join('|')`)) === 'This season|Last 30 days');
  await click('.dst-segbtn[data-id="LAST_30_DAYS"]');
  ok('  Last 30 days switches and keeps both drivers', await waitFor(`document.querySelector('.dst-segbtn[data-id="LAST_30_DAYS"]').getAttribute('aria-pressed') === 'true' &&
    document.querySelector('.dst-row[data-driver="${ANA}"]') && document.querySelector('.dst-row[data-driver="${BEN}"]')`, 3000));
  const days = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#dstDays .dst-day'), function (d) { return { date: d.getAttribute('data-date'), text: d.innerText.replace(/\\s+/g, ' ') }; }))`));
  const dA = days.find((d) => d.date === PAST_A), dB = days.find((d) => d.date === PAST_B);
  ok('Profit by day lists both days', dA && dB, days.map((d) => d.date));
  /* An earlier run on the same database may share the day, so the amount is held by the backend suite, not here. */
  ok('  Ana’s day names her, with revenue and a profit figure', dA && dA.text.includes('Ana' + stamp) &&
    /\$[\d,]+\.\d\d revenue/.test(dA.text) && /Profit \$/.test(dA.text), dA);
  ok('  Ben’s day: profit unknown', dB && /Profit unknown/i.test(dB.text), dB);
  await click(`.dst-day[data-date="${PAST_B}"] .dst-toggle`);
  ok('  a day opens to its parts, labor unknown with the reason', await waitFor(`!document.querySelector('.dst-day[data-date="${PAST_B}"] .dst-detail').hidden &&
    /Labor/.test(document.querySelector('.dst-day[data-date="${PAST_B}"] .dst-detail').innerText) &&
    /Ben${stamp}/.test(document.querySelector('.dst-day[data-date="${PAST_B}"] .dst-detail').innerText)`, 3000));
  ok('"How the ranking works" carries the formula and the wood estimate', /average of those places/.test(await js(`document.querySelector('.dst-how').textContent`)) &&
    /\$88 per Junior/.test(await js(`document.querySelector('.dst-how').textContent`)));

  console.log('\n== MONEY reaches the same page ==');
  await click('#tabs [data-screen="money"]');
  ok('MONEY has "Drivers and profit by day"', await waitFor(`document.getElementById('moneyDriverStats')`, 15000));
  await click('#moneyDriverStats');
  ok('  one tap opens Drivers', await waitFor(`document.getElementById('dstTitle') && document.querySelector('.dst-row[data-driver="${ANA}"]')`, 20000));

  console.log('\n== it fits ==');
  await click(`.dst-row[data-driver="${ANA}"] .dst-toggle`);
  for (const w of [390, 320]) {
    await chrome.setViewport(w, 800); await wait(400);
    const m = JSON.parse(await js(LAYOUT));
    ok(w + ' wide: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
    ok(w + ' wide: every button at least 44 px tall', !m.small.length, m.small);
  }
  await chrome.screenshot('driver-stats-320');
  await js(`document.documentElement.style.fontSize='32px'`); await wait(500);
  {
    const m = JSON.parse(await js(LAYOUT));
    ok('320 wide at 200% text: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
    ok('320 wide at 200% text: every button at least 44 px tall', !m.small.length, m.small);
  }
  await chrome.screenshot('driver-stats-320-200pct');
  await js(`document.documentElement.style.fontSize=''`);
} finally {
  try { chrome.close(); } catch { /* gone */ }
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
