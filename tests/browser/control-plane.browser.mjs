/* OCP1 — WHAT CANNOT WAIT, WHAT NEEDS ME, WHAT CHANGED (2026-09-22).
 *
 * A real delivery day, built for this run: three drivers on today's approved routes, each with one
 * customer whose promise is placed against the real clock so the live forecast lands at ATTENTION
 * (25 min to spare), URGENT (3 min) and PROJECTED MISS (12 min over). Plus a day that is genuinely
 * a driver short and a repair that genuinely waits on approval. Then the screen is read — and
 * looked at — at 320 / 375 / 390 / 430 and at 200% text.
 *
 *   node tests/browser/control-plane.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined) ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'";

/* The business clock, the one the live forecast uses. */
const TODAY = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
const nowMin = (() => { const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' })
  .formatToParts(new Date()); return Number(p.find((x) => x.type === 'hour').value) * 60 + Number(p.find((x) => x.type === 'minute').value); })();
const clock = (m) => { m = ((m % 1440) + 1440) % 1440; const h = Math.floor(m / 60), mm = m % 60;
  return ((h % 12) || 12) + ':' + String(mm).padStart(2, '0') + (h < 12 ? 'am' : 'pm'); };
/* EVERY DRIVER HAS ARRIVED (a real ARRIVED event), so each forecast rests on a recorded arrival and
   not on the wall clock: the levels below hold however long the run takes, and at any hour. The
   arrival is a minute ago, or 11pm if the promise would otherwise run past midnight. */
const SERVICE = 10;
let START = Math.min(nowMin - 1, 23 * 60);
if (START < 0) { await new Promise((r) => setTimeout(r, 120000)); START = 1; }

const stamp = String(Date.now()).slice(-6);
const ts = new Date().toISOString();
const cases = [
  { tag: 'Attn', first: 'Avery', slack: 25 },
  { tag: 'Urgt', first: 'Blake', slack: 3 },
  { tag: 'Miss', first: 'Casey', slack: -12 }
];
for (const [i, c] of cases.entries()) {
  const d = await call('/api/operator/drivers', { body: { display_name: 'Zz' + c.tag + 'driver Cp' + stamp,
    phone: '(555) 07' + i + '-' + String(1000 + Number(stamp.slice(-3))), training_status: 'READY', driver_tier: 1, issue_device: true } });
  c.driver = d.data.driver_id;
  const end = START + SERVICE + c.slack;
  c.window = clock(Math.max(0, START - 30)) + '-' + clock(end);
  c.order = 'ord_cp' + stamp + c.tag; c.route = 'rte_cp' + stamp + c.tag; c.stop = 'stp_cp' + stamp + c.tag;
  sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status,
         requested_date, planned_date, time_commitment, amount_due_cents, data_mode, revision, pre_cutover, created_at, updated_at)
       VALUES (${lit(c.order)}, ${lit('cp' + stamp + c.tag)}, ${lit(c.first + ' Zzcp' + stamp)}, '(555) 080-100${i}',
         ${lit(i + ' Promise Rd, Cumming')}, 'JUNIOR', 'STACKED', 'ASSIGNED', ${lit(TODAY)}, ${lit(TODAY)}, ${lit(c.window)},
         29500, 'PRODUCTION', 1, 0, ${lit(ts)}, ${lit(ts)})`);
  sql(`INSERT INTO routes (id, route_date, driver_id, status, version, approved_at, data_mode, load_count, created_at, updated_at)
       VALUES (${lit(c.route)}, ${lit(TODAY)}, ${lit(c.driver)}, 'APPROVED', 1, ${lit(ts)}, 'PRODUCTION', 1, ${lit(ts)}, ${lit(ts)})`);
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, version, planned_arrival_min, planned_departure_min,
         supervised_training, data_mode, load_index, created_at, updated_at)
       VALUES (${lit(c.stop)}, ${lit(c.route)}, ${lit(c.order)}, 1, 'PENDING', 1, ${START}, ${START + SERVICE}, 0, 'PRODUCTION', 1, ${lit(ts)}, ${lit(ts)})`);
  const arrivedAt = new Date(Date.now() - (nowMin - START) * 60000).toISOString();
  sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, client_created_at, server_received_at, data_mode)
       VALUES (${lit('ce_cp' + stamp + c.tag)}, ${lit(c.stop)}, 'ARRIVED', ${lit(arrivedAt)}, ${lit(arrivedAt)}, 'PRODUCTION')`);
}

/* A day that is genuinely a driver short: orders, nobody available. */
const [SHORT, REPAIRDAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7731, count: 2 });
for (let i = 0; i < 3; i++) {
  await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'cp-' + stamp + '-' + i,
    customer_name: 'Shortday' + i + ' Zzcp' + stamp, phone: '(555) 081-10' + i + '0', address: (10 + i) + ' Short Rd, Cumming',
    service: 'STACKED', requested_date: SHORT, items: [{ package: 'JUNIOR', quantity: 2 }] } });
}
/* A repair HSF worked out and may not apply on its own. */
sql(`INSERT INTO repair_attempts (id, delivery_date, trigger_kind, verdict, reasons_json, started_at, finished_at)
     VALUES ('rpa_cp${stamp}', ${lit(REPAIRDAY)}, 'DRIVER_WITHDREW', 'NEEDS_APPROVAL',
       ${lit(JSON.stringify([{ kind: 'CHANGES_DRIVER', order_id: cases[0].order, from_driver_id: cases[0].driver, to_driver_id: cases[1].driver }]))},
       ${lit(ts)}, ${lit(ts)})`);

/* ---------------------------------------------------------------- the server's answer */
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let today = (await call('/api/operator/today?date=' + TODAY)).data;
const risks = () => (today.needs_you || []).filter((n) => n.type === 'PROMISE_AT_RISK');
const levelOf = (c) => (risks().find((n) => n.route_stop_id === c.stop) || {}).promise_level;
/* DP1: a promise still kept with nothing to send is not a TODAY card; the feed below still records
   PROMISE_GETTING_TIGHT for it. */
ok('25 min to spare, nothing to send → no TODAY card (the feed keeps it)', levelOf(cases[0]) === undefined, risks().map((r) => [r.title, r.promise_level]));
ok('3 min to spare → URGENT', levelOf(cases[1]) === 'URGENT');
ok('12 min over → PROJECTED MISS', levelOf(cases[2]) === 'MISS');
{
  const miss = risks().find((n) => n.route_stop_id === cases[2].stop) || {};
  ok('  the miss carries a customer update, written for the Operator to send',
     miss.customer_update && /this is/.test(miss.customer_update.text || '') && miss.customer_update.sends_itself === false, miss.customer_update);
  ok('  only URGENT and MISS are urgent', risks().filter((n) => n.urgent).length === 2 &&
    risks().every((n) => n.urgent === (n.promise_level === 'URGENT' || n.promise_level === 'MISS')), risks().map((n) => [n.promise_level, n.urgent]));
  ok('  and TODAY counts them once', today.urgent_count >= 2, today.urgent_count);
}
/* The fixture day is outside the background refresh's three-week horizon, so the day is asked
   through the P3 endpoint — the same decision and the same card sync the refresh runs. */
await call('/api/operator/staffing-decision?date=' + SHORT, { headers: { 'X-HSF-Test-Road': '1' } });
today = (await call('/api/operator/today?date=' + TODAY)).data;
const staffed = (today.needs_you || []).some((n) => n.obligation_type === 'DAY_STAFFING' && n.entity_id === SHORT);
ok('the short day raised its staffing card on its own', staffed, (today.needs_you || []).map((n) => n.type + ':' + (n.entity_id || '')));
ok('the repair waiting on approval is on TODAY',
   (today.needs_you || []).some((n) => n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === REPAIRDAY));

/* The feed catches up AFTER responses — behind the staffing refresh, coalesced to one sync per
   15 s — so it is read until it has caught up (it is never on Lyle's critical path). */
let feed = { events: [] };
for (let i = 0; i < 20; i++) {
  feed = (await call('/api/operator/events?limit=200')).data;
  const have = new Set((feed.events || []).map((e) => e.event_type));
  /* THIS run's short day, not any driver-required event: earlier suites in the same database
     leave their own, and stopping on theirs read the feed before this one was recorded. */
  const mine = (feed.events || []).some((e) => e.subject_id === SHORT && e.event_type === 'DRIVER_REQUIRED');
  if (mine && ['NEW_ORDER', 'ROUTE_REPAIR_NEEDS_APPROVAL'].every((t) => have.has(t))) break;
  await wait(4000);
}
const types = new Set((feed.events || []).map((e) => e.event_type));
ok('the feed recorded the day’s state changes',
   ['PROMISE_GETTING_TIGHT', 'PROJECTED_PROMISE_MISS', 'ROUTE_REPAIR_NEEDS_APPROVAL', 'NEW_ORDER'].every((t) => types.has(t)), [...types]);
ok('  and says them in words', (feed.events || []).every((e) => e.words && !/_/.test(e.words)), (feed.events || []).map((e) => e.words));
{
  const shortEv = (feed.events || []).find((e) => e.subject_id === SHORT && e.event_type === 'DRIVER_REQUIRED');
  ok('  a driver short is an actionable event that opens that day', shortEv && shortEv.active && shortEv.open_screen === 'day:' + SHORT, shortEv);
}

/* ---------------------------------------------------------------- the screen */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const fits = () => js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
const text = () => js(`document.getElementById('main').innerText`);

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='CP '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
ok('TODAY paints the urgent strip', await waitFor(`document.querySelectorAll('#urgentBody .exc--risk').length >= 2`, 40000));

console.log('\n== what Lyle sees, in order ==');
{
  /* ONLY THE SECTIONS THAT ARE ON THE SCREEN. Since today-focus-1 / owner-review-train-3, TODAY shows only what needs a person,
     so the day and what-changed sections sit inside the closed "Recent changes" fold and are not rendered at all. A section that is
     not rendered has no position (it read as 0 and failed an order it is not part of). The order of the ones that are rendered is
     the contract. */
  const order = await js(`(function(){var ids=['urgentBody','needsBody','stageBody','activityBody'];
    return ids.map(function(i){var n=document.getElementById(i);
      return n && n.getClientRects().length ? n.getBoundingClientRect().top + window.scrollY : -1;});})()`);
  const shown = order.filter((v) => v >= 0);
  /* operator-redesign-1 (O1): TODAY itself is the urgent strip, then the paths; what needs Lyle is a path of its own
     (Other things), the day and what changed are on the plan path's page. So on TODAY the urgent strip is shown, and it
     comes before the paths. */
  const paths = await js(`(function(){ var b = document.getElementById('todayBlocks'); return b && b.getClientRects().length ? b.getBoundingClientRect().top + window.scrollY : -1; })()`);
  ok('urgent first, then the paths (the sections that are shown on TODAY)', shown.length >= 1 && order[0] >= 0 && paths >= 0 && order[0] < paths &&
    shown.every((v, i) => i === 0 || v >= shown[i - 1]), { order, paths });
  ok('exactly one red card on the screen, and it holds only urgent things', await js(`(function(){
    var red=document.querySelectorAll('.card--urgent'); if(red.length!==1) return false;
    return Array.prototype.every.call(red[0].querySelectorAll('.exc'), function(x){return /exc--(urgent|miss)|exc(?!--risk)/.test(x.className);});})()`));
  const words = await text();
  ok('no database word leaks onto the screen', !/PROMISE_AT_RISK|OBLIGATION_|DRIVER_REQUIRED|_[A-Z]{3,}|undefined|NaN/.test(words), words.slice(0, 600));
  ok('the miss shows the text to send, and a copy button — not a send button', await js(`(function(){
    var t=document.querySelectorAll('#urgentBody .riskmsg'); var b=document.querySelectorAll('#urgentBody [data-act="risk-copy"]');
    return t.length===1 && b.length===1 && !/send/i.test(b[0].textContent) && /this is Lyle/.test(t[0].textContent);})()`));
  ok('  the urgent card needing no text offers no copy', await js(`document.querySelectorAll('#urgentBody .exc--urgent .riskmsg').length===0`));
  /* DP1: a promise still kept, with nothing to send, is not a card at all (WHAT CHANGED keeps it). */
  ok('the ATTENTION promise with nothing to send is neither in the red strip nor in the list', await js(`(function(){
    return document.querySelectorAll('.exc--attention').length===0;})()`));
  ok('the one obvious action on the urgent card is copying the text', await js(`(function(){
    return document.querySelectorAll('#urgentBody .btn--primary').length===1;})()`));
  await waitFor(`/What changed/.test(document.getElementById('activityBody').innerText)`, 20000);
  ok('a WHAT CHANGED card closes the screen', await js(`!!document.querySelector('#activityBody [data-act="go-activity"]')`));
}

async function sweep(name, check) {
  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, 844); await wait(600);
    const L = await fits();
    ok(name + ' ' + w + 'px: no sideways scroll', L.sw <= L.vw + 1, L);
    if (check) ok(name + ' ' + w + 'px: ' + check.label, await js(check.expr));
    await chrome.screenshot('ocp1-' + name + '-' + w);
  }
  await chrome.setViewport(390, 844);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(800);
  const L = await fits();
  ok(name + ' 200% text: still fits', L.sw <= L.vw + 1, L);
  if (check) ok(name + ' 200% text: ' + check.label, await js(check.expr));
  await chrome.screenshot('ocp1-' + name + '-390-200');
  await js(`document.documentElement.style.fontSize=''`); await wait(400);
}
const draftWhole = { label: 'the customer text is shown whole', expr: `(function(){var t=document.querySelector('.riskmsg');
  return !!t && t.scrollHeight <= t.clientHeight + 2 && t.scrollWidth <= t.clientWidth + 2 && /appreciate your patience\.$/.test(t.textContent);})()` };
await sweep('today', draftWhole);

/* Each promise state on its own, for the eye. */
for (const [c, name] of [[cases[0], 'attention'], [cases[1], 'urgent'], [cases[2], 'miss']]) {
  await js(`(function(){var b=document.querySelector('[data-act="order-edit"][data-id="${c.order}"]');
    var card=b?b.closest('.exc'):null; if(card){var d=card.closest('details'); if(d)d.open=true; card.scrollIntoView({block:'start'});} window.scrollBy(0,-12); return 1;})()`);
  await wait(400);
  await chrome.screenshot('ocp1-promise-' + name + '-390');
}
await js(`window.scrollTo(0,0)`);

console.log('\n== the feed ==');
await js(`(function(){var b=document.querySelector('[data-act="go-activity"]'); if(b)b.click(); return 1;})()`);
ok('WHAT CHANGED opens', await waitFor(`document.querySelectorAll('.evrow').length > 3`, 30000));
{
  const t = await text();
  ok('  open items first, then history', /Still open[\s\S]*History/i.test(t), t.slice(0, 300));
  ok('  in words, never a table name', !/_[A-Z]{3,}|operator_events|undefined/.test(t), t.slice(0, 400));
  ok('  resolved items are quieter than open ones', await js(`(function(){
    var a=document.querySelector('.evrow--active strong'), d=document.querySelector('.evrow--done strong');
    if(!a||!d) return true; return getComputedStyle(a).color !== getComputedStyle(d).color;})()`));
}
await sweep('activity', { label: 'every line wraps rather than clips', expr: `(function(){
  var r=document.querySelectorAll('.evrow-what'); for (var i=0;i<r.length;i++){ if (r[i].scrollWidth > r[i].clientWidth + 2) return false; } return r.length>0;})()` });

console.log('\n== a tapped staffing alert opens its day ==');
await chrome.goto(API + '/operator/#day:' + SHORT);
ok('the push link opens the short day', await waitFor(`(document.getElementById('main').innerText||'').length > 50 && !/#day/.test(location.hash)`, 30000));
await wait(2500);
{
  const t = await text();
  const long = new Date(SHORT + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' });
  ok('  the day on screen is the one the alert was about', t.toUpperCase().indexOf(long.toUpperCase()) !== -1, [long, t.slice(0, 200)]);
}
await sweep('staffing-link');

console.log('\n== route approval, from TODAY ==');
await chrome.goto(API + '/operator/#today');
await waitFor(`document.querySelectorAll('[data-act="go-routes"][data-date="${REPAIRDAY}"]').length > 0`, 30000);
await js(`(function(){var b=document.querySelector('[data-act="go-routes"][data-date="${REPAIRDAY}"]'); if(!b) return 0;
  var d=b.closest('details'); if(d)d.open=true; b.closest('.exc').scrollIntoView({block:'start'}); window.scrollBy(0,-12); return 1;})()`);
await wait(500);
ok('the repair card offers one way in: OPEN THE NEW PLAN', await js(`/OPEN THE NEW PLAN/.test(document.querySelector('[data-act="go-routes"][data-date="${REPAIRDAY}"]').textContent)`));
await chrome.screenshot('ocp1-repair-approval-390');

await chrome.close();
/* Leave nothing that would make a later suite's day look busy. */
for (const c of cases) {
  sql(`UPDATE route_stops SET status = 'CANCELED' WHERE id = ${lit(c.stop)}`);
  sql(`UPDATE routes SET status = 'CANCELED' WHERE id = ${lit(c.route)}`);
  sql(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ${lit(c.order)}`);
}
sql(`UPDATE repair_attempts SET verdict = 'COALESCED' WHERE id = 'rpa_cp${stamp}'`);
/* And the cards this run raised: a later suite reads TODAY in the same database, and forty extra
   HIGH cards is how its own card falls off the list (state-dependent suites, 5.0H.8x). */
sql(`UPDATE orders SET order_status = 'CANCELED' WHERE customer_name LIKE '%Zzcp${stamp}'`);
sql(`UPDATE operator_obligations SET completed_at = ${lit(new Date().toISOString())}, completed_by = 'TEST_CLEANUP'
      WHERE completed_at IS NULL AND ((type = 'DAY_STAFFING' AND entity_id IN (${lit(SHORT)}, ${lit(TODAY)}))
         OR (type = 'ROUTE_REPAIR_NEEDS_APPROVAL' AND entity_id = ${lit(REPAIRDAY)}))`);

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
