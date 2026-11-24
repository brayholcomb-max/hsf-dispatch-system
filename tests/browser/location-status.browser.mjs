/* LOCATION SHARING ON DRIVERS & TRUCKS, ON THE PHONE (location-status-1, Operator 5.0H.175.0; owner 2026-11-10).
 *
 * The backend suite (location-status.test) holds every verdict; this holds the card. Four drivers with believable names
 * are written straight into the local database (the owner reads these screenshots), none with a route, so no TODAY card
 * and no push can come of them: Carter Hughes (the iPhone app, Always, Precise: GOOD), Owen Brooks (the iPhone app on
 * While Using: NEEDS ALWAYS), Tyler Grant (the web app only: NO IPHONE APP) and Noah Bennett (nothing: NOTHING YET).
 * Then, on Bray's phone:
 *   MORE -> Drivers & trucks has a "Location sharing" card above the roster, and the roster is still there;
 *   one line per driver who is not there yet, each saying what the API says, worst first; Carter only in "Good:";
 *   the summary line gives the Settings words; no position anywhere on the page or in the answer;
 *   390 and 320 wide and 200% text: nothing scrolls sideways (header included).
 *
 *   node tests/browser/location-status.browser.mjs        (API=http://127.0.0.1:8814 for another port)
 */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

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
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");
const stmts = [];
const ins = (table, row) => stmts.push(`INSERT OR IGNORE INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.values(row).map(lit).join(', ')});`);

/* ------------------------------------------------------------------ the crew */
const TS = new Date().toISOString();
const ago = (ms) => new Date(Date.now() - ms).toISOString();
const LAT = 34.281137, LNG = -84.152294;
if (sql(`SELECT COUNT(*) FROM drivers WHERE id = 'drv_ls_carter';`) !== '1') {
  for (const [id, name, ph] of [['carter', 'Carter Hughes', '0151'], ['owen', 'Owen Brooks', '0152'], ['tyler', 'Tyler Grant', '0153'],
    ['noah', 'Noah Bennett', '0154']]) {
    ins('drivers', { id: 'drv_ls_' + id, display_name: name, phone: '(555) 015-' + ph, active: 1, role: 'DRIVER', training_status: 'READY',
      driver_tier: 2, created_at: TS, updated_at: TS });
    if (id !== 'noah') {
      ins('driver_devices', { id: 'dev_ls_' + id, driver_id: 'drv_ls_' + id, device_token_hash: 'ls-not-a-token-' + id, label: name.split(' ')[0] + '’s iPhone',
        active: 1, created_at: TS });
    }
  }
  const report = (id, state, at) => ins('audit_log', { id: 'aud_ls_' + id, actor_type: 'DRIVER', actor_id: 'drv_ls_' + id, action: 'LOCATION_PERMISSION',
    entity_type: 'device_location_permission', entity_id: 'dev_ls_' + id, before_json: null, after_json: JSON.stringify(state), created_at: at });
  report('carter', { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', precision: 'PRECISE', services: 'ON', low_power: 'OFF', error: null }, ago(2 * 86400000));
  report('owen', { provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE', precision: 'PRECISE', services: 'ON', low_power: 'UNKNOWN', error: null }, ago(86400000));
  report('tyler', { provider: 'WEB_FOREGROUND', permission: 'GRANTED', precision: 'UNKNOWN', services: 'UNKNOWN', low_power: 'UNKNOWN', error: null }, ago(3 * 86400000));
  /* Carter's last route: a finished native session with two points, three days ago. */
  const day = ago(3 * 86400000).slice(0, 10);
  ins('driver_tracking_sessions', { id: 'trs_ls_carter', driver_id: 'drv_ls_carter', delivery_date: day, started_at: ago(3 * 86400000 + 7200000),
    started_by: 'DEPARTED', ended_at: ago(3 * 86400000), ended_by: 'ROUTE_COMPLETE', provider: 'NATIVE_BACKGROUND', is_practice: 0, sample_count: 2,
    last_sample_at: ago(3 * 86400000), last_lat: LAT, last_lng: LNG, last_accuracy_m: 8, created_at: TS, updated_at: TS });
  for (const [k, ms] of [['a', 3 * 86400000 + 600000], ['b', 3 * 86400000]]) {
    ins('driver_locations', { id: 'loc_ls_' + k, session_id: 'trs_ls_carter', driver_id: 'drv_ls_carter', delivery_date: day, recorded_at: ago(ms),
      received_at: ago(ms), lat: LAT, lng: LNG, accuracy_m: 8, source: 'NATIVE', quality: 'GOOD', created_at: TS });
  }
  sql(stmts.join('\n'));
}
const res = await call('/api/operator/location-status');
ok('the endpoint answers', res.status === 200 && res.data && Array.isArray(res.data.drivers), res.status);
const rows = (res.data && res.data.drivers) || [];
const row = (id) => rows.find((r) => r.driver_id === 'drv_ls_' + id) || {};
ok('API: Carter Hughes is GOOD', row('carter').verdict === 'GOOD', row('carter'));
ok('  with his 2 points this week', row('carter').points_7d === 2, row('carter').points_7d);
ok('API: Owen Brooks is NEEDS_ALWAYS', row('owen').verdict === 'NEEDS_ALWAYS', row('owen'));
ok('API: Tyler Grant is WEB_ONLY', row('tyler').verdict === 'WEB_ONLY', row('tyler'));
ok('API: Noah Bennett is NO_DATA', row('noah').verdict === 'NO_DATA', row('noah'));
ok('API: no position in the answer', !/"(lat|lng|last_lat|last_lng|latitude|longitude)"\s*:/.test(JSON.stringify(res.data)) &&
  JSON.stringify(res.data).indexOf(String(LAT)) === -1 && JSON.stringify(res.data).indexOf(String(LNG)) === -1);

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
  var wide = [].filter.call(document.querySelectorAll('body *'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1 && !e.closest('[hidden]'); })
    .map(function (e) { return e.tagName + '.' + e.className + '#' + e.id; }).slice(0, 5);
  return JSON.stringify({ vw: vw, sideways: document.documentElement.scrollWidth > vw + 1, wide: wide });
})()`;
const lineText = (id) => js(`(function(){ var l = document.querySelector('.loc-line[data-loc-driver="drv_ls_${id}"]'); return l ? l.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      var s=document.getElementById('identitySel'); if(s) s.value='BRAY';
      document.getElementById('deviceLabel').value='Location ' + Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='5353'; document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));
  ok('  and is Operator 5.0H.186.0', /OPERATOR_BUILD = 'Operator 5\.0H\.186\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));

  console.log('\n== MORE -> Drivers & trucks ==');
  await click('#moreBtn'); await wait(300);
  if (!(await js(`!!document.querySelector('[data-act="more-open"][data-id="drivers"]')`))) { await click('#moreBtn'); await wait(300); }
  await click('[data-act="more-open"][data-id="drivers"]');
  ok('a "Location sharing" card loads', await waitFor(`document.querySelector('#locStatusCard h3') &&
    document.querySelector('#locStatusCard h3').textContent === 'Location sharing' && document.querySelector('.loc-line[data-loc-driver="drv_ls_owen"]')`, 30000));
  ok('  above the roster, and the roster still loads (nothing removed)', await waitFor(`document.querySelector('[data-roster-driver="drv_ls_owen"]') &&
    !!(document.getElementById('locStatusCard').compareDocumentPosition(document.getElementById('rosterBody')) & Node.DOCUMENT_POSITION_FOLLOWING) &&
    document.getElementById('rosterScorecard')`, 30000));
  const owen = await lineText('owen');
  ok('Owen Brooks: one line, NEEDS ALWAYS, the API’s words', /^Owen Brooks NEEDS ALWAYS /.test(owen) && owen.indexOf(row('owen').says) !== -1, owen);
  const tyler = await lineText('tyler');
  ok('Tyler Grant: NO IPHONE APP, the API’s words', /^Tyler Grant NO IPHONE APP /.test(tyler) && tyler.indexOf(row('tyler').says) !== -1, tyler);
  const noah = await lineText('noah');
  ok('Noah Bennett: NOTHING YET', /^Noah Bennett NOTHING YET Nothing from his phone yet$/.test(noah), noah);
  ok('Carter Hughes has no line of his own (status only when wrong)', (await lineText('carter')) === '');
  ok('  and is named under "Good:"', await js(`/Carter Hughes/.test((document.querySelector('[data-loc-good]') || {}).textContent || '')`));
  const order = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('.loc-line'), function (l) { return l.getAttribute('data-loc-verdict'); }))`));
  const rank = ['DENIED', 'NEEDS_ALWAYS', 'NEEDS_PRECISE', 'WEB_ONLY', 'UNCONFIRMED', 'NO_DATA'];
  ok('worst first, as the API sorts', order.every((v, i) => i === 0 || rank.indexOf(order[i - 1]) <= rank.indexOf(v)) && order.indexOf('GOOD') === -1, order);
  ok('every not-good driver from the API has exactly one line', rows.filter((r) => r.verdict !== 'GOOD').length === order.length, [order.length, rows.length]);
  const summary = await js(`document.querySelector('#locStatusBody .sub').textContent`);
  ok('the summary counts the good ones and gives the Settings words', /^\d+ of \d+ on the iPhone app with Always and Precise\. The fix: Settings > HSF Driver > Location > Always, and Precise Location on\.$/.test(summary), summary);
  const page = await js(`document.getElementById('main').innerText`);
  ok('no position on the page', page.indexOf(String(LAT)) === -1 && page.indexOf(String(LNG)) === -1);
  await waitFor(`!document.querySelector('.toast:not([hidden]), #toast:not([hidden]).show')`, 6000); await wait(3500);
  await js(`window.scrollTo(0, 0)`); await wait(300);
  await chrome.screenshot('location-status-390');

  console.log('\n== it fits ==');
  for (const w of [390, 320]) {
    await chrome.setViewport(w, 800); await wait(400);
    const m = JSON.parse(await js(LAYOUT));
    ok(w + ' wide: nothing scrolls sideways, header included', !m.sideways && !m.wide.length, m);
  }
  await js(`document.documentElement.style.fontSize='32px'`); await wait(600);
  for (const w of [320, 390]) {
    await chrome.setViewport(w, 800); await wait(400);
    const m = JSON.parse(await js(LAYOUT));
    ok(w + ' wide at 200% text: nothing scrolls sideways, header included', !m.sideways && !m.wide.length, m);
  }
  await chrome.setViewport(320, 800); await wait(300);
  await js(`document.getElementById('locStatusCard').scrollIntoView()`); await wait(300);
  await chrome.screenshot('location-status-320-200pct');
  await js(`document.documentElement.style.fontSize=''`);
} finally {
  try { chrome.close(); } catch { /* gone */ }
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
