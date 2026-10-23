/* P2R — WHAT LYLE SEES WHEN THE DAY CHANGES UNDER HIM (2026-09-21).
 *
 * Three new things reach the Operator from the field, and each has to arrive as
 * a card he can act on in one tap, in P1's card shape:
 *
 *   1. a driver says the order at the door is different → APPROVE / REJECT;
 *      nothing about the order or the money moves until he taps one;
 *   2. the day changed after it was sent and the repair crosses the line HSF may
 *      not cross on its own (a driver withdrew) → the new plan is ready and waits;
 *   3. two real loads agree a truck holds less than HSF plans → TRUCK CAPACITY
 *      MAY BE OFF, and the truck itself says why, in the rule's own words.
 *
 *   node tests/browser/operator-execution-truth.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => {
  try {
    return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
      '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* A day nobody else has booked (P2R-FINAL): a hand-rolled far-future date collided with
   another suite's fixture in a gate round and the plan came back empty. */
const [date] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9103, count: 1 });
let ph = 0; const phone = () => '(555) 7' + String(10 + (++ph)).slice(-2) + '-' + tail;
const mk = async (name) => { const m = await call('/api/operator/drivers', { body: {
  display_name: name + ' ' + tail, phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
  return { id: m.data.driver_id, token: m.data.device_token }; };

/* ------------------------------------------------ 1. a repair that waits */
const stay = await mk('Zzstay Execdriver'); const leave = await mk('Zzleave Execdriver');
for (const d of [stay, leave]) {
  await giveTruck(call, d.id, { capacity_juniors: 4, evidence_note: 'Test fixture. Not a real measurement.' });
  await call('/api/operator/availability', { body: { date, driver_id: d.id, response: 'YES' } });
}
const repairOrders = [];
for (const label of ['R1', 'R2']) {
  const r = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'ext-' + stamp + label,
    customer_name: 'Zzrep' + label + ' Exec' + tail, phone: phone(), address: label + ' Exec Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  repairOrders.push(r.data.order_id);
}
await call('/api/operator/route-pins', { body: { date, action: 'ASSIGN', order_id: repairOrders[0], driver_id: stay.id, write_key: 'xp1-' + stamp } });
await call('/api/operator/route-pins', { body: { date, action: 'ASSIGN', order_id: repairOrders[1], driver_id: leave.id, write_key: 'xp2-' + stamp } });
const offered = await call('/api/operator/plan?date=' + date);
const sent = await call('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'ext-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
ok('a two-driver day is sent', sent.status === 200, sent.data);
await call('/api/operator/availability', { body: { date, driver_id: leave.id, response: 'NO' } });
let repairCard = null;
for (let i = 0; i < 40 && !repairCard; i++) {
  await wait(500);
  const t = await call('/api/operator/today?date=' + date);
  repairCard = (t.data.needs_you || []).find((n) => n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === date) || null;
}
ok('a driver withdrawing raises a repair that waits for Lyle', !!repairCard, repairCard);

/* ------------------------------------------------ 2. two proposed corrections */
const corrDriver = await mk('Zzcorr Execdriver');
await giveTruck(call, corrDriver.id, { capacity_juniors: 8, evidence_note: 'Test fixture. Not a real measurement.' });
await call('/api/operator/availability', { body: { date, driver_id: corrDriver.id, response: 'YES' } });
const corr = [];
for (const label of ['A', 'B']) {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'exc-' + stamp + label,
    customer_name: 'Zzcorr' + label + ' Exec' + tail, phone: phone(), address: label + ' Corr Exec Rd', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  await call('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: corrDriver.id, date } });
  corr.push({ label, orderId: o.data.order_id });
}
const corrRoute = ((await call('/api/operator/routes?date=' + date)).data.routes || []).find((r) => r.driver_id === corrDriver.id);
const corrStops = (await call('/api/operator/routes/' + corrRoute.id)).data.stops || [];
for (const c of corr) {
  c.stopId = (corrStops.find((s) => s.order_id === c.orderId) || {}).id;
  const p = await call('/api/driver/order-correction', { token: corrDriver.token, body: {
    route_stop_id: c.stopId, items: [{ package: 'JUNIOR', quantity: 2 }],
    reason: 'Customer asked for two Juniors instead of the Sophomore', write_key: 'exc-' + stamp + c.label } });
  c.proposalId = p.data && p.data.proposal_id;
}
ok('the driver’s two corrections are proposals, not edits', corr.every((c) => !!c.proposalId), corr);
const itemsOf = async (id) => ((await call('/api/operator/orders/' + id)).data.items || [])
  .map((i) => i.package + 'x' + i.quantity).join(',');
eq('  and the orders are untouched', [await itemsOf(corr[0].orderId), await itemsOf(corr[1].orderId)],
   ['SOPHOMOREx1', 'SOPHOMOREx1']);

/* ------------------------------------------------ 3. a truck two loads disagree with */
const trucks = (await call('/api/operator/trucks')).data.drivers || [];
const concernTruck = (trucks.find((r) => r.driver_id === corrDriver.id) || {}).profile || {};
ok('the correction driver has a truck on file', !!concernTruck.truck_id, concernTruck);
/* Two strong misses, written the way load.js writes them. Driving two whole
   Saturdays to produce them is `backend/capacity-policy`'s job; this suite is
   about what Lyle reads. */
for (const [i, fit] of [[1, 6.1], [2, 6.2]]) {
  sql(`INSERT INTO capacity_observations (id, truck_id, driver_id, kind, je, fit_je, quality, cause,
        delivery_date, data_mode, eligible, observed_at, recorded_at, recorded_by, note)
       VALUES (${lit('cob_ext_' + stamp + '_' + i)}, ${lit(concernTruck.truck_id)}, ${lit(corrDriver.id)},
               'LOAD_DID_NOT_FIT', 7.5, ${fit}, 'HIGH', 'SPACE_LIMITED', ${lit(date)}, 'PRODUCTION', 1,
               ${lit(new Date(stamp - i * 60000).toISOString())}, ${lit(new Date().toISOString())},
               'browser/operator-execution-truth', 'Fixture: two consistent misses');`);
}
sql(`UPDATE trucks SET capacity_concern = 'TRUCK_CAPACITY_MAY_BE_OFF', capacity_concern_at = ${lit(new Date().toISOString())}
      WHERE id = ${lit(concernTruck.truck_id)};`);
{
  const t = (await call('/api/operator/trucks')).data.drivers.find((r) => r.driver_id === corrDriver.id);
  ok('the truck explains itself', t && t.learning && t.learning.headline === 'TRUCK CAPACITY MAY BE OFF', t && t.learning);
  ok('  in the rule’s words: two loads, nothing changed yet', t && t.learning && /2 consistent real loads/.test(t.learning.why) &&
     /nothing moves/.test(t.learning.why), t && t.learning);
  eq('  and planning is unchanged on two', t && t.profile.capacity_display, '8 Juniors');
  const today = (await call('/api/operator/today?date=' + date)).data;
  const arr = (x) => (Array.isArray(x) ? x : []);
  const flag = [...arr(today.needs_you), ...arr(today.needs_more), ...arr(today.obligations)]
    .find((n) => (n.obligation_type || n.type) === 'TRUCK_CAPACITY_CONCERN' && n.entity_id === concernTruck.truck_id);
  ok('  and HSF raises the flag', !!flag, { viewer: today.viewer_identity,
    types: (today.obligations || []).map((o) => o.type).slice(0, 40) });
}

/* ------------------------------------------------ the Operator app */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

await chrome.setViewport(390, 844);
const enroll = async (who) => {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(who)};
      document.getElementById('deviceLabel').value='EXT '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
};
await enroll('OPERATOR');
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* Open every collapsed group so each card is on the screen being judged. */
const openAll = () => js(`(function(){document.querySelectorAll('details').forEach(function(d){d.open=true;});return 1;})()`);
const cardText = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)}); if(!b) return '';
  var n=b; for(var i=0;i<6&&n;i++){ if(n.classList&&n.classList.contains('exc')) return n.innerText; n=n.parentElement; }
  return (b.parentElement&&b.parentElement.parentElement||{}).innerText||'';})()`);

const selA = `[data-act="correction-decide"][data-id="${corr[0].proposalId}"][data-decision="APPROVE"]`;
const selRejB = `[data-act="correction-decide"][data-id="${corr[1].proposalId}"][data-decision="REJECT"]`;
const selRepair = `[data-act="go-routes"][data-date="${date}"]`;
ok('TODAY carries both correction cards', await waitFor(`document.querySelector('${selA}') && document.querySelector('${selRejB}')`, 40000));
await openAll(); await wait(400);
{
  const w = await cardText(selA);
  ok('  saying who, what it was and what it would be', /Zzcorr Execdriver/.test(w) && /ZzcorrA/.test(w) &&
     /Junior/i.test(w) && /Sophomore/i.test(w), w.slice(0, 400));
  ok('  with the evidence, why it matters, whether it blocks and the action',
     /Evidence/.test(w) && /Why it matters/.test(w) && /Blocking/.test(w) && /Action/.test(w), w.slice(0, 600));
  ok('  and the money that would move', /\$\d+\.\d\d to \$\d+\.\d\d/.test(w), w.slice(0, 600));
  ok('  never a machine word', !/ORDER_CORRECTION|PROPOSED|undefined|null/.test(w), w.slice(0, 600));
}
ok('TODAY carries the repair that waits', await waitFor(`document.querySelector('${selRepair}')`, 20000));
{
  const w = await cardText(selRepair);
  ok('  in the card shape: what happened, why it needs him, blocking, action',
     /What happened/.test(w) && /Why it needs you/.test(w) && /Blocking: yes/.test(w) && /Action/.test(w), w.slice(0, 600));
  ok('  naming who moves, from whom, to whom', /ZzrepR2 Exec\d+ moves from Zzleave Execdriver \d+ to Zzstay Execdriver \d+/.test(w), w.slice(0, 600));
  ok('  and who leaves the day', /Zzleave Execdriver \d+ leaves the day/.test(w), w.slice(0, 600));
  ok('  and never a number it could not work out', !/NaN|undefined|null/.test(w), w.slice(0, 700));
  ok('  with one way in', /OPEN THE NEW PLAN/.test(w), w.slice(0, 600));
}
await chrome.screenshot('p2r-op-today-390');
/* The truck question is Bray's area (FINANCIAL_BACK_OFFICE), so Lyle's own
   TODAY must not carry it as his to do. */
ok('Lyle\u2019s TODAY does not hand him the truck question',
   !(await js(`/Truck capacity may be off/i.test(document.getElementById('main').innerText)`)));

/* ---- the sizes a phone actually is ---- */
for (const w of [320, 375, 430]) {
  await chrome.setViewport(w, 844); await wait(500);
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(w + 'px: no horizontal scroll', L.sw <= L.vw + 1, L);
  await js(`(function(){var b=document.querySelector('${selA}'); if(b) b.scrollIntoView({block:'center'}); return 1;})()`);
  await chrome.screenshot('p2r-op-correction-' + w);
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='32px'`); await wait(700);
{
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('200% text: still fits', L.sw <= L.vw + 1, L);
  await js(`(function(){var b=document.querySelector('${selA}'); if(b) b.scrollIntoView({block:'center'}); return 1;})()`);
  await chrome.screenshot('p2r-op-correction-390-200');
  await js(`(function(){var b=document.querySelector('${selRepair}'); if(b) b.scrollIntoView({block:'center'}); return 1;})()`);
  await chrome.screenshot('p2r-op-repair-390-200');
}
await js(`document.documentElement.style.fontSize=''`); await wait(400);
await js(`(function(){var b=document.querySelector('${selRepair}'); if(b) b.scrollIntoView({block:'center'}); return 1;})()`);
await chrome.screenshot('p2r-op-repair-390');

/* ---- REJECT one: the order stays exactly as it was ---- */
await js(`document.querySelector('${selRejB}').click()`);
ok('rejecting takes the card away', await waitFor(`!document.querySelector('[data-act="correction-decide"][data-id="${corr[1].proposalId}"]')`, 20000));
eq('  and the order is still what the customer ordered', await itemsOf(corr[1].orderId), 'SOPHOMOREx1');

/* ---- APPROVE the other: now, and only now, the order changes ---- */
await js(`document.querySelector('${selA}').click()`);
ok('approving takes the card away', await waitFor(`!document.querySelector('[data-act="correction-decide"][data-id="${corr[0].proposalId}"]')`, 20000));
eq('  and the order is what the driver saw', await itemsOf(corr[0].orderId), 'JUNIORx2');
{
  const open = (await call('/api/operator/correction-proposals')).data;
  const mine = ((open && open.proposals) || []).filter((p) => corr.some((c) => c.proposalId === p.id));
  eq('  nothing of this suite is left open', mine.length, 0);
}

/* ---- BRAY'S TODAY: the flag, and the truck detail it opens ---- */
await js(`(function(){try{localStorage.clear();sessionStorage.clear();}catch(e){} return 1;})()`);
await chrome.goto('about:blank'); await wait(500);
await enroll('BRAY');
ok('Bray\u2019s app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
await openAll();
/* RAISED, THEN SHOWN. The obligation is Bray's and NORMAL urgency. TODAY shows its top slice
   and counts the rest; in a gate-round database with over a thousand open fixture obligations
   this card is legitimately in the counted remainder. So: prove it was raised, show it on
   screen whenever Bray's TODAY is not over its limit, and reach the truck either way. */
const flagOpen = sql(`SELECT COUNT(*) FROM operator_obligations WHERE type = 'TRUCK_CAPACITY_CONCERN'
  AND entity_id = ${lit(concernTruck.truck_id)} AND completed_at IS NULL`);
ok('the flag is raised for Bray', flagOpen === '1', flagOpen);
const onScreen = await waitFor(
  /* A TODAY CARD, not any text on the screen: since OCP1 the WHAT CHANGED card at the foot of
     TODAY can carry the same words, and reading it as the card skipped the fallback below. */
  `(function(){document.querySelectorAll('details').forEach(function(d){d.open=true;});
    return Array.prototype.some.call(document.querySelectorAll('#needsBody .exc, #urgentBody .exc'),
      function(c){ return /Truck capacity may be off/i.test(c.textContent); });})()`, 20000);
const openCount = Number(sql(`SELECT COUNT(*) FROM operator_obligations WHERE completed_at IS NULL`));
if (openCount < 40) {
  ok('Bray\u2019s TODAY carries TRUCK CAPACITY MAY BE OFF', onScreen);
} else if (!onScreen) {
  console.log('  (' + openCount + ' open obligations in this database: the NORMAL flag is in TODAY\u2019s counted remainder)');
}
if (onScreen) {
  await js(`(function(){var bs=document.querySelectorAll('.exc'); for (var i=0;i<bs.length;i++){
    if (/Truck capacity may be off/i.test(bs[i].innerText)) { bs[i].scrollIntoView({block:'center'}); return 1; } } return 0;})()`);
  await wait(300);
  await chrome.screenshot('p2r-op-truck-concern-390');
  /* SINCE owner-review-train-2 (c82a7494) the card for a truck somebody drives opens THAT DRIVER'S TRUCK SHEET ("SAY WHAT IT CAN
     CARRY"), not the list: one tap to the thing to do. A truck nobody drives still opens Drivers & Trucks. The list, where the truck
     explains itself, is one more tap away from the menu. */
  const opened = await js(`(function(){var bs=document.querySelectorAll('.exc [data-act="fix-truck"], .exc [data-act="more-open"][data-id="drivers"]');
    for (var i=0;i<bs.length;i++){ var t=bs[i].closest('.exc'); if (t && /Truck capacity may be off/i.test(t.innerText)) { bs[i].click(); return bs[i].getAttribute('data-act'); } }
    return '';})()`);
  ok('the card has ONE way in, and it opens the driver\u2019s truck sheet', opened === 'fix-truck' &&
    await waitFor(`document.getElementById('opSheet') && !document.getElementById('opSheet').hidden && /truck/i.test(document.getElementById('opSheet').innerText)`, 20000), opened);
  await js(`(function(){var c=document.querySelector('[data-sheet-cancel]'); if(c)c.click(); return 1;})()`);
  await wait(600);
}
{
  await js(`(function(){var m=document.getElementById('moreBtn'); if(m)m.click(); return 1;})()`);
  await wait(900);
  await js(`(function(){var e=document.querySelector('[data-act="more-open"][data-id="drivers"]'); if(e)e.click(); return 1;})()`);
}
ok('Drivers & Trucks opens from the menu', await waitFor(`document.querySelectorAll('[data-truck-learning]').length > 0`, 30000));
{
  const w = await js(`(function(){var n=document.querySelectorAll('[data-truck-learning]');
    for (var i=0;i<n.length;i++){ var c=n[i].closest('.roster-card'); if (c && /Zzcorr Execdriver/.test(c.innerText)) return c.innerText; }
    return '';})()`);
  ok('  that truck says TRUCK CAPACITY MAY BE OFF and why', /TRUCK CAPACITY MAY BE OFF/.test(w) && /2 consistent real loads/.test(w), w.slice(0, 500));
  /* operator-walkthrough-fixes-1 (walkthrough finding 4): Drivers & Trucks is one card per driver (.roster-card), every truck
     on its own line with what HSF plans it at ("carries 8 Juniors"); the old "Planning capacity:" row went with the table. */
  ok('  and that planning still uses 8', /carries 8 Juniors/.test(w), w.slice(0, 500));
  ok('  and never calls a working estimate MEASURED', !/MEASURED/.test(w.replace(/Measured on a real run/, '')), w.slice(0, 500));
  await js(`(function(){var n=document.querySelectorAll('[data-truck-learning]');
    for (var i=0;i<n.length;i++){ var c=n[i].closest('.roster-card'); if (c && /Zzcorr Execdriver/.test(c.innerText)) { c.scrollIntoView({block:'center'}); return 1; } }
    return 0;})()`);
  await wait(300);
  for (const vw of [320, 375, 390, 430]) {
    await chrome.setViewport(vw, 844); await wait(400);
    const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok(vw + 'px trucks: no horizontal scroll', L.sw <= L.vw + 1, L);
    await chrome.screenshot('p2r-op-truck-learning-' + vw);
  }
  await chrome.setViewport(390, 844);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(600);
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('200% trucks: still fits', L.sw <= L.vw + 1, L);
  await chrome.screenshot('p2r-op-truck-learning-390-200');
  await js(`document.documentElement.style.fontSize=''`);
}

/* ---- LEAVE THE DATABASE AS IT WAS FOUND ----
   The repair is approved the way Lyle would (it is a real decision the rest of
   the gate would otherwise trip over as a HIGH card), and the fixture truck's
   evidence is marked ineligible — evidence is never deleted. */
{
  const repair = await call('/api/operator/plan?date=' + date + '&replan=1');
  const done = await call('/api/operator/plan', { method: 'POST', body: { date, action: 'APPROVE_ALL',
    plan_id: repair.data.plan_id, server_plan_token: repair.data.server_plan_token,
    input_hash: repair.data.input_hash, plan_fingerprint: repair.data.plan_fingerprint,
    idempotency_key: 'ext-fix-' + stamp, assignments: repair.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('the waiting repair is approved and sent', done.status === 200, done.data);
  sql(`UPDATE capacity_observations SET eligible = 0, ineligible_why = 'browser fixture'
        WHERE id LIKE ${lit('cob_ext_' + stamp + '_%')};`);
  sql(`UPDATE trucks SET capacity_concern = NULL, capacity_concern_at = NULL WHERE id = ${lit(concernTruck.truck_id)};`);
  const t = await call('/api/operator/today?date=' + date);
  const left = (t.data.needs_you || []).filter((n) =>
    (n.obligation_type === 'ROUTE_REPAIR_NEEDS_APPROVAL' && n.entity_id === date) ||
    (n.obligation_type === 'TRUCK_CAPACITY_CONCERN' && n.entity_id === concernTruck.truck_id) ||
    (n.obligation_type === 'ORDER_CORRECTION_PROPOSED' && corr.some((c) => c.proposalId === n.entity_id)));
  eq('and none of this suite’s cards follow it around', left.map((n) => n.obligation_type), []);
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
