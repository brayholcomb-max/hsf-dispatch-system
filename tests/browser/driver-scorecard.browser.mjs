/* DRIVERS: WHO'S BEST, ON THE PHONE (driver-scorecard-1, Operator 5.0H.158.0; owner 2026-11-01).
 *
 * The backend suite (driver-scorecard.test) holds every number; this holds the page. Four drivers with believable names are
 * written straight into the local database (the owner reads these screenshots: no fixture strings), on days in the last
 * three weeks: Warrick Carter (fast, reviewed, on time: USE FIRST), Mason Reed (slow, late, unreviewed: WATCH), Luke Patterson
 * (two stops: DEVELOP, low evidence) and Eli Brooks (NO on every weekend with an injury note: OUT, greyed). Then, on Bray's
 * phone:
 *   MORE -> Drivers & trucks has "Drivers: who's best", and the roster has the same page one tap away;
 *   a ranked list of cards: full name, tier, composite and three numbers; Warrick first, Mason WATCH, Eli under "Not ranked";
 *   a tap opens the why, what would settle it (WATCH), every category and measure, LOW EVIDENCE marked; nothing changes;
 *   the window switches (This season / 90 days / 30 days); the weights save through Settings and move the scores, and
 *   DEFAULTS puts them back;
 *   390 and 320 wide and 200% text: nothing scrolls sideways (header included) and every button is at least 44 px tall.
 *
 *   node tests/browser/driver-scorecard.browser.mjs        (API=http://127.0.0.1:8814 for another port)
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

/* ------------------------------------------------------------------ the crew, in the last three weeks */
const first = await call('/api/operator/driver-scorecard');
ok('the endpoint answers', first.status === 200 && first.data && first.data.today, first.status);
const TODAY = first.data.today;
const back = (n) => { const d = new Date(TODAY + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const ahead = (n) => back(-n);
const TS = new Date().toISOString();
const REV = Number(sql(`SELECT rev FROM standards_revisions WHERE active = 1 ORDER BY rev DESC LIMIT 1;`)) || 1;
const already = sql(`SELECT COUNT(*) FROM drivers WHERE id = 'drv_sc_warrick';`) === '1';
if (!already) {
  const at = (date, hhmm, plusMin = 0) => new Date(Date.parse(date + 'T' + hhmm + ':00.000Z') + plusMin * 60000).toISOString();
  const snap = JSON.stringify({ items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED', items_summary: '1x Junior' });
  let n = 0;
  for (const [id, name, ph] of [['drv_sc_warrick', 'Warrick Carter', '0141'], ['drv_sc_mason', 'Mason Reed', '0142'], ['drv_sc_luke', 'Luke Patterson', '0143'],
    ['drv_sc_eli', 'Eli Brooks', '0144']]) {
    ins('drivers', { id, display_name: name, phone: '(555) 01' + ph.slice(0, 1) + '-' + ph, active: 1, role: 'DRIVER', training_status: 'READY',
      driver_tier: 2, created_at: TS, updated_at: TS });
  }
  const day = (driver, date, { onsite, loadMin, paidMin, window, times, tag, unfinished = 0, download = true }) => {
    const rte = 'rte_sc_' + tag;
    ins('routes', { id: rte, route_date: date, driver_id: driver, status: 'APPROVED', data_mode: 'PRODUCTION', version: 2, approved_at: TS,
      created_at: TS, updated_at: TS });
    times.forEach((t, i) => {
      const o = 'ord_sc_' + tag + i, s = 'stp_sc_' + tag + i;
      ins('orders', { id: o, canonical_key: o, customer_name: 'Scorecard Customer ' + tag + i, phone: '(555) 012-' + String(1000 + (++n)),
        address: (200 + n) + ' Invented Ridge Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
        requested_date: date, time_commitment: window, order_status: 'COMPLETED', created_at: TS, updated_at: TS });
      ins('route_stops', { id: s, route_id: rte, order_id: o, stop_sequence: i + 1, status: 'COMPLETE', standards_rev: REV, load_index: 1, load_je: 1,
        version: 1, operational_snapshot_json: snap, finalized_amount_cents: 29500, created_at: TS, updated_at: TS });
      ins('completion_events', { event_id: 'ev_sc_' + tag + i + 'p', route_stop_id: s, event_type: 'PARKED', client_created_at: at(date, t), server_received_at: at(date, t) });
      ins('completion_events', { event_id: 'ev_sc_' + tag + i + 'c', route_stop_id: s, event_type: 'COMPLETE', client_created_at: at(date, t, onsite), server_received_at: at(date, t, onsite) });
      ins('payment_status', { route_stop_id: s, method: 'CASH', verified_amount_cents: 29500, updated_at: TS });
    });
    for (let u = 0; u < unfinished; u++) {
      const o = 'ord_sc_' + tag + 'u' + u, s = 'stp_sc_' + tag + 'u' + u;
      ins('orders', { id: o, canonical_key: o, customer_name: 'Scorecard Customer ' + tag + 'u' + u, phone: '(555) 012-' + String(1000 + (++n)),
        address: (200 + n) + ' Invented Ridge Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
        requested_date: date, order_status: 'ASSIGNED', created_at: TS, updated_at: TS });
      ins('route_stops', { id: s, route_id: rte, order_id: o, stop_sequence: 9 + u, status: 'PENDING', standards_rev: REV, load_index: 1, load_je: 1,
        version: 1, operational_snapshot_json: snap, created_at: TS, updated_at: TS });
      ins('completion_events', { event_id: 'ev_sc_' + tag + 'u' + u, route_stop_id: s, event_type: 'ARRIVED', client_created_at: at(date, '21:00'), server_received_at: at(date, '21:00') });
    }
    ins('route_load_events', { id: 'le_sc_' + tag + 's', route_id: rte, driver_id: driver, delivery_date: date, load_index: 1, event: 'LOAD_STARTED',
      created_at: at(date, '12:00'), client_created_at: at(date, '12:00'), planned_je: times.length });
    ins('route_load_events', { id: 'le_sc_' + tag + 'c', route_id: rte, driver_id: driver, delivery_date: date, load_index: 1, event: 'LOAD_CONFIRMED',
      created_at: at(date, '12:00', loadMin), client_created_at: at(date, '12:00', loadMin), planned_je: times.length });
    ins('employee_work', { id: 'wrk_sc_' + tag, driver_id: driver, work_date: date, minutes: paidMin, source: 'APP_DERIVED', route_id: rte, evidence: 'OBSERVED',
      entered_by: 'FINISH_DAY', created_at: TS, updated_at: TS });
    ins('employee_compensation', { id: 'cmp_sc_' + tag, driver_id: driver, work_id: 'wrk_sc_' + tag, work_date: date, minutes: paidMin, hourly_cents: 1600,
      base_cents: Math.round(paidMin / 60 * 1600), adjustment_cents: 0, owed_cents: Math.round(paidMin / 60 * 1600), source: 'SYSTEM_DERIVED',
      entered_by: 'SYSTEM', created_at: TS, updated_at: TS });
    if (download) ins('route_downloads', { id: 'dl_sc_' + tag, route_id: rte, route_version: 2, driver_id: driver, downloaded_at: at(back(1), '23:00') });
    ins('driver_availability', { id: 'av_sc_' + tag, driver_id: driver, delivery_date: date, response: 'YES', created_at: TS, updated_at: TS });
  };
  const W1 = back(14), W2 = back(7), W3 = back(6);
  day('drv_sc_warrick', W1, { onsite: 40, loadMin: 39, paidMin: 240, window: '8:00am-6:00pm', times: ['13:00', '14:30', '16:00'], tag: 'w1' });
  day('drv_sc_warrick', W2, { onsite: 42, loadMin: 40, paidMin: 240, window: '8:00am-6:00pm', times: ['13:00', '14:30', '16:00'], tag: 'w2' });
  day('drv_sc_warrick', W3, { onsite: 38, loadMin: 38, paidMin: 200, window: '8:00am-6:00pm', times: ['13:00', '14:30'], tag: 'w3' });
  for (const [i, t] of [[0, 'w1'], [1, 'w1'], [0, 'w2'], [2, 'w2'], [1, 'w3']]) {
    const id = 'rv_sc_' + t + i;
    ins('review_events', { id, reviewer_name: 'Reviewer ' + id, normalized_name: 'reviewer ' + id, rating: 5, review_date: back(2), review_date_basis: 'REAL', imported_at: TS });
    ins('review_matches', { id: 'rm_' + id, review_event_id: id, order_id: 'ord_sc_' + t + i, route_stop_id: 'stp_sc_' + t + i, driver_id: 'drv_sc_warrick',
      status: 'MATCHED', confidence: 'OPERATOR_CONFIRMED', created_at: TS });
  }
  for (const d of [back(13), back(8)]) ins('driver_availability', { id: 'av_sc_wx' + d, driver_id: 'drv_sc_warrick', delivery_date: d, response: 'YES', created_at: TS, updated_at: TS });
  ins('trucks', { id: 'trk_sc_warrick', driver_id: 'drv_sc_warrick', name: 'Truck', make: 'Ford', model: 'F-150', year: '2016', capacity_juniors: 3,
    capacity_evidence: 'ESTIMATED', evidence_note: 'owner estimate', entered_by: 'OPERATOR', entered_at: TS, active: 1, created_at: TS, updated_at: TS });
  ins('driver_push_subscriptions', { id: 'ps_sc_warrick', driver_id: 'drv_sc_warrick', endpoint: 'https://push.invalid/sc-will', p256dh: 'k', auth: 'a', active: 1,
    created_at: TS, updated_at: TS });

  day('drv_sc_mason', back(14), { onsite: 80, loadMin: 78, paidMin: 480, window: '8:00am-9:00am', times: ['15:00', '16:30', '18:00'], tag: 'm1', unfinished: 1, download: false });
  day('drv_sc_mason', back(7), { onsite: 85, loadMin: 80, paidMin: 480, window: '8:00am-9:00am', times: ['15:00', '16:30', '18:00'], tag: 'm2', unfinished: 1, download: false });
  day('drv_sc_mason', back(5), { onsite: 82, loadMin: 80, paidMin: 480, window: '8:00am-9:00am', times: ['15:00', '16:30', '18:00'], tag: 'm3', unfinished: 1, download: false });
  for (const d of [back(13), back(8), back(4), back(3)]) ins('driver_availability', { id: 'av_sc_mx' + d, driver_id: 'drv_sc_mason', delivery_date: d,
    response: 'PENDING', asked_at: TS, created_at: TS, updated_at: TS });

  day('drv_sc_luke', back(6), { onsite: 50, loadMin: 30, paidMin: 180, window: '8:00am-6:00pm', times: ['13:00', '15:00'], tag: 'l1' });

  day('drv_sc_eli', back(20), { onsite: 45, loadMin: 40, paidMin: 300, window: '8:00am-6:00pm', times: ['13:00', '14:00', '15:00', '16:00', '17:00'], tag: 'e1' });
  for (let k = 1; k <= 22; k++) {
    const d = ahead(k), dow = new Date(d + 'T12:00:00Z').getUTCDay();
    if (dow === 0 || dow === 6) ins('driver_availability', { id: 'av_sc_eo' + d, driver_id: 'drv_sc_eli', delivery_date: d, response: 'NO',
      note: 'Broken ankle, out until January. Do not text or plan.', created_at: TS, updated_at: TS });
  }
  /* Next weekend: who said yes (the suggested crew). The app suggests the EARLIEST day with a YES, and dev-seed books its demo
     crew on today when today is a Saturday (scripts/seed-day.mjs), so on a Saturday this fixture's crew must be today's too,
     or the screen rightly shows the demo crew and this failed every Saturday, on production's own head (maps-cost-1, 11/7). */
  const sat = (() => { for (let k = 0; k <= 7; k++) { const d = ahead(k); if (new Date(d + 'T12:00:00Z').getUTCDay() === 6) return d; } return ahead(1); })();
  ins('driver_availability', { id: 'av_sc_ws', driver_id: 'drv_sc_warrick', delivery_date: sat, response: 'YES', created_at: TS, updated_at: TS });
  ins('driver_availability', { id: 'av_sc_ms', driver_id: 'drv_sc_mason', delivery_date: sat, response: 'YES', requested_start: '09:00', estimated_end: '15:00',
    end_is_hard: 1, end_basis: 'STATED', created_at: TS, updated_at: TS });
  sql(stmts.join('\n'));
}
await call('/api/operator/settings', { body: { key: 'scorecard', value: { speed: 25, reviews: 25, reliability: 30, economics: 20 } } });
const api = (await call('/api/operator/driver-scorecard?window=30d')).data;
const card = (id) => api.drivers.find((d) => d.driver_id === id);
ok('API: Warrick Carter is USE FIRST', card('drv_sc_warrick') && card('drv_sc_warrick').tier === 'USE FIRST', card('drv_sc_warrick') && [card('drv_sc_warrick').tier, card('drv_sc_warrick').composite, card('drv_sc_warrick').why]);
ok('API: Mason Reed is WATCH', card('drv_sc_mason') && card('drv_sc_mason').tier === 'WATCH', card('drv_sc_mason') && [card('drv_sc_mason').composite, card('drv_sc_mason').why]);
ok('API: Luke Patterson is DEVELOP', card('drv_sc_luke') && card('drv_sc_luke').tier === 'DEVELOP', card('drv_sc_luke') && card('drv_sc_luke').why);
ok('API: Eli Brooks is OUT', card('drv_sc_eli') && card('drv_sc_eli').status === 'OUT', card('drv_sc_eli') && card('drv_sc_eli').status);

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
/* Header included (hsf-operator-css-is-rem): the whole document, not just #main. */
const LAYOUT = `(function(){
  var vw = document.documentElement.clientWidth;
  var wide = [].filter.call(document.querySelectorAll('body *'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1 && !e.closest('[hidden]'); })
    .map(function (e) { return e.tagName + '.' + e.className + '#' + e.id; }).slice(0, 5);
  var small = [].filter.call(document.querySelectorAll('#main button'), function (b) { var r = b.getBoundingClientRect(); return r.width > 0 && r.height < 43.5; })
    .map(function (b) { return (b.getAttribute('data-act') || b.id) + ':' + Math.round(b.getBoundingClientRect().height); }).slice(0, 5);
  return JSON.stringify({ vw: vw, sideways: document.documentElement.scrollWidth > vw + 1, wide: wide, small: small });
})()`;
const cardText = (id) => js(`(function(){ var c = document.querySelector('.scard[data-driver="${id}"]'); return c ? c.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      var s=document.getElementById('identitySel'); if(s) s.value='BRAY';
      document.getElementById('deviceLabel').value='Scorecard ' + Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='5353'; document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));
  ok('  and is Operator 5.0H.186.0', /OPERATOR_BUILD = 'Operator 5\.0H\.186\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));

  console.log('\n== MORE -> Drivers & trucks -> Drivers: who’s best ==');
  await click('#moreBtn');
  ok('MORE lists "Drivers: who’s best" under Drivers & trucks', await waitFor(`[].some.call(document.querySelectorAll('#main section'), function (s) {
    var h = s.querySelector('h2'); return h && h.textContent === 'Drivers & trucks' && s.querySelector('[data-act="more-open"][data-id="scorecard"]'); })`, 10000));
  ok('  and it comes first in that group', (await js(`(function(){ var s = [].filter.call(document.querySelectorAll('#main section'), function (s) {
    var h = s.querySelector('h2'); return h && h.textContent === 'Drivers & trucks'; })[0]; return s.querySelector('.menu-item').getAttribute('data-id'); })()`)) === 'scorecard');
  await click('[data-act="more-open"][data-id="scorecard"]');
  ok('it opens and loads', await waitFor(`document.getElementById('scBody') && document.body.getAttribute('data-hsf-scorecard') && document.querySelector('.scard')`, 40000));
  ok('  titled "Drivers: who’s best"', /Drivers: who’s best/.test(await js(`document.querySelector('#main h2').textContent`)));
  await click('.dst-segbtn[data-id="30d"]');
  ok('  30 days', await waitFor(`document.querySelector('.dst-segbtn[data-id="30d"]').getAttribute('aria-pressed') === 'true' && document.querySelector('.scard[data-driver="drv_sc_warrick"]')`, 20000));
  const order = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#scRanked .scard'), function (c) { return c.getAttribute('data-driver'); }))`));
  ok('Warrick Carter is first in "Best first"', order[0] === 'drv_sc_warrick', order.slice(0, 5));
  ok('  Mason Reed is ranked below him', order.indexOf('drv_sc_mason') > 0, order);
  const wt = await cardText('drv_sc_warrick');
  ok('  Warrick’s card: full name, USE FIRST, a composite out of 100, and three numbers',
    /Warrick Carter/.test(wt) && /USE FIRST/.test(wt) && /\d+ ?\/100/.test(wt) && /On site \/ Junior/.test(wt) && /On time/.test(wt) && /Profit \/ paid hr/.test(wt), wt);
  ok('  Mason’s card says WATCH', /WATCH/.test(await cardText('drv_sc_mason')));
  ok('  Luke’s card says DEVELOP with no score yet', /DEVELOP/.test(await cardText('drv_sc_luke')) && /No score yet|low evidence/i.test(await cardText('drv_sc_luke')));
  ok('Eli Brooks is under "Not ranked", greyed, marked OUT', await waitFor(`document.querySelector('#scGrey .scard--grey[data-driver="drv_sc_eli"]') &&
    /OUT/.test(document.querySelector('#scGrey .scard[data-driver="drv_sc_eli"]').innerText)`, 3000));
  ok('the suggested crew names next Saturday’s YES drivers, Warrick before Mason', await waitFor(`document.getElementById('scCrew') &&
    /Warrick Carter[\\s\\S]*Mason Reed/.test(document.getElementById('scCrew').innerText) && /Suggestion only/.test(document.getElementById('scCrew').innerText)`, 3000));
  ok('the page never says cut', !/\bcut\b/i.test(await js(`document.getElementById('main').innerText`)));
  ok('the ranked list comes before the suggested crew', await js(`!!(document.getElementById('scRanked').compareDocumentPosition(document.getElementById('scCrew')) & Node.DOCUMENT_POSITION_FOLLOWING)`));
  await waitFor(`!document.querySelector('.toast:not([hidden]), #toast:not([hidden]).show')`, 6000); await wait(3500);
  await js(`window.scrollTo(0, 0)`); await wait(200);
  await chrome.screenshot('driver-scorecard-390');

  console.log('\n== a tap opens the evidence, and changes nothing ==');
  const before = JSON.stringify((await call('/api/operator/driver-scorecard?window=30d')).data.drivers.map((d) => [d.driver_id, d.composite, d.tier]));
  await click('.scard[data-driver="drv_sc_warrick"] .scard-toggle');
  ok('Warrick opens', await waitFor(`!document.querySelector('.scard[data-driver="drv_sc_warrick"] .scard-detail').hidden`, 3000));
  const wd = await js(`document.querySelector('.scard[data-driver="drv_sc_warrick"] .scard-detail').innerText`);
  ok('  the one-line why with the evidence', /USE FIRST: 3 days, 8 stops, [\d.]+\/100/.test(wd), wd.slice(0, 300));
  ok('  four categories with their weights, and the facts that are not scored', /Speed/.test(wd) && /Reviews/.test(wd) && /Reliability/.test(wd) &&
    /Economics/.test(wd) && /weight 30/.test(wd) && /Also worth knowing/.test(wd) && /Truck capacity/.test(wd) && /3 JE/.test(wd), wd.slice(0, 900));
  ok('  a thin measure says Low evidence', /Low evidence/.test(wd), wd.slice(0, 900));
  ok('  his reviewed customers are counted (5 of 8) and an unscored measure says so', /\(5 of 8\)/.test(wd) && /Not scored/.test(wd), wd.slice(0, 1400));
  await js(`(function(){ var c = document.querySelector('.scard[data-driver="drv_sc_warrick"] .scard-detail'); c.scrollIntoView(); window.scrollBy(0, -120); })()`); await wait(300);
  await chrome.screenshot('driver-scorecard-390-open');
  await click('.scard[data-driver="drv_sc_warrick"] .scard-toggle');
  await click('.scard[data-driver="drv_sc_mason"] .scard-toggle');
  ok('Mason opens to what would settle it', await waitFor(`/What would settle it/.test(document.querySelector('.scard[data-driver="drv_sc_mason"] .scard-detail').innerText)`, 3000));
  const after = JSON.stringify((await call('/api/operator/driver-scorecard?window=30d')).data.drivers.map((d) => [d.driver_id, d.composite, d.tier]));
  ok('  and nothing changed', after === before);
  await click('.scard[data-driver="drv_sc_mason"] .scard-toggle');

  console.log('\n== the weights ==');
  await js(`document.getElementById('scWeights').open = true`);
  await js(`(function(){ var set = function (k, v) { document.getElementById('scW_' + k).value = String(v); };
    set('speed', 0); set('reviews', 0); set('reliability', 100); set('economics', 0); })()`);
  await click('#scWeightsSave');
  ok('SAVE WEIGHTS saves and says so', await waitFor(`/Saved/.test(document.getElementById('scWeightsMsg').textContent)`, 20000));
  const saved = (await call('/api/operator/settings')).data;
  ok('  in Settings, key scorecard', saved && saved.settings && saved.settings.scorecard && saved.settings.scorecard.reliability === 100 && saved.settings.scorecard.speed === 0,
    saved && saved.settings && saved.settings.scorecard);
  const relOnly = (await call('/api/operator/driver-scorecard?window=30d')).data;
  const wRel = relOnly.drivers.find((d) => d.driver_id === 'drv_sc_warrick');
  ok('  and the composite is now reliability alone', wRel.composite === wRel.categories.reliability.score, [wRel.composite, wRel.categories.reliability.score]);
  await wait(1000);
  await js(`document.getElementById('scW_speed').value = '150'`);
  await click('#scWeightsSave');
  ok('a weight over 100 is refused on the phone', await waitFor(`/whole number from 0 to 100/.test(document.getElementById('scWeightsMsg').textContent)`, 3000),
    await js(`document.getElementById('scWeightsMsg').textContent + ' | ' + document.getElementById('scW_speed').value + ' | disabled=' + document.getElementById('scWeightsSave').disabled + ' | open=' + document.getElementById('scWeights').open`));
  await click('[data-act="scard-weights-reset"]');
  ok('DEFAULTS puts 25 / 25 / 30 / 20 back', await waitFor(`/Saved/.test(document.getElementById('scWeightsMsg').textContent) && document.getElementById('scW_reliability').value === '30'`, 20000));

  console.log('\n== the roster reaches the same page ==');
  await click('#moreBtn'); await wait(300);
  if (!(await js(`!!document.querySelector('[data-act="more-open"][data-id="drivers"]')`))) { await click('#moreBtn'); await wait(300); }
  await click('[data-act="more-open"][data-id="drivers"]');
  ok('Drivers & trucks has "Drivers: who’s best" at the top', await waitFor(`document.getElementById('rosterScorecard')`, 15000));
  await click('#rosterScorecard');
  ok('  one tap opens it', await waitFor(`document.getElementById('scBody') && document.querySelector('.scard[data-driver="drv_sc_warrick"]')`, 30000));

  console.log('\n== it fits ==');
  await click('.dst-segbtn[data-id="30d"]');
  await waitFor(`document.querySelector('.dst-segbtn[data-id="30d"]').getAttribute('aria-pressed') === 'true' && document.querySelector('.scard[data-driver="drv_sc_warrick"]')`, 20000);
  await click('.scard[data-driver="drv_sc_warrick"] .scard-toggle');
  await js(`document.getElementById('scWeights').open = true`);
  for (const w of [390, 320]) {
    await chrome.setViewport(w, 800); await wait(400);
    const m = JSON.parse(await js(LAYOUT));
    ok(w + ' wide: nothing scrolls sideways, header included', !m.sideways && !m.wide.length, m);
    ok(w + ' wide: every button at least 44 px tall', !m.small.length, m.small);
  }
  await js(`window.scrollTo(0, 0)`); await wait(200);
  await chrome.screenshot('driver-scorecard-320');
  await js(`document.documentElement.style.fontSize='32px'`); await wait(600);
  for (const w of [320, 390]) {
    await chrome.setViewport(w, 800); await wait(400);
    const m = JSON.parse(await js(LAYOUT));
    ok(w + ' wide at 200% text: nothing scrolls sideways, header included', !m.sideways && !m.wide.length, m);
    ok(w + ' wide at 200% text: every button at least 44 px tall', !m.small.length, m.small);
  }
  await chrome.setViewport(320, 800); await wait(300);
  await js(`window.scrollTo(0, 0)`); await wait(200);
  await chrome.screenshot('driver-scorecard-320-200pct');
  await js(`(function(){ var c = document.getElementById('scRanked'); c.scrollIntoView(); window.scrollBy(0, -40); })()`); await wait(300);
  await chrome.screenshot('driver-scorecard-320-200pct-cards');
  await js(`document.documentElement.style.fontSize=''`);
} finally {
  try { chrome.close(); } catch { /* gone */ }
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
