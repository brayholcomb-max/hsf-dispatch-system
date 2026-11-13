/* TODAY ANSWERS FOUR QUESTIONS AND NOTHING ELSE (5.0H.58, Phase 4).
 *
 * THE SCREENSHOT THAT CAUSED THIS PASS. TODAY opened with a large status card,
 * three metric boxes, two paragraphs of estimate, a warning, and a navigation
 * badge reading 366 — and the route was below all of it. Every one of those
 * was added for a reason, and not one of them was the reason Harlan opened the
 * app on a Saturday morning.
 *
 * The four questions, and where each is now answered:
 *
 *   what needs Harlan now        one dominant obligation, the rest behind a tap
 *   is the day on track         one lead line, per lifecycle
 *   what is each driver doing   one compact row each
 *   is any money unresolved     the CLOSEOUT lead and the MONEY tab
 *
 * AND THE BADGE. 366 was 366 routine acknowledgements for orders that had been
 * in the book for months. A number that large stops being read, which is worse
 * than no number: it teaches a person to ignore the one place the app can
 * shout from. A badge may only count work that is actually current.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE SCREEN'S OWN SHAPE
   ========================================================================== */

console.log('\n== urgent, then the paths; the day and what changed on the plan page; the rest one per page (operator-redesign-1) ==');
{
  /* 5.0H.58 put the day above the list because the list was a wall of forty red buttons; OCP1 made it urgent → needs me
     → is the day ready → what changed. operator-redesign-1 (owner 2026-10-18, Claude Design O1-O7) makes TODAY the
     urgent banner and a few paths: the day (its stage card and what changed) is the plan page, and every other card is
     Other things, one per page. Every renderer is the same; only the page each box sits on moved. */
  const js = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const urgent = js.indexOf("'<div id=\"urgentBody\"></div>' +");
  const blocks = js.indexOf("'<div id=\"todayBlocks\" class=\"paths\">");
  const plan = js.indexOf("'<div class=\"today-pg\" data-pg=\"plan\" id=\"todayPlanPg\" hidden>' +");
  const order = js.indexOf("'<div id=\"stageBody\"></div>' +");
  const changed = js.indexOf("'<div id=\"activityBody\"></div>' +");
  const more = js.indexOf("'<div class=\"today-pg\" data-pg=\"more\" id=\"todayMorePg\" hidden>' +");
  const needs = js.indexOf("'<div id=\"needsBody\">");
  ok('urgent, then the paths; the plan page holds the stage card and what changed; Other things holds the needs list',
     urgent > 0 && urgent < blocks && blocks < plan && plan < order && order < changed && changed < more && more < needs,
     { urgentAt: urgent, blocksAt: blocks, planAt: plan, stageAt: order, changedAt: changed, moreAt: more, needsAt: needs });

  ok('every obligation is drawn, with no in-place fold in the list',
     /var first = cardList\.join\(''\);/.test(js) && !/details class="morework"/.test(js) && !/details class="cycle-more"/.test(js), null);
  ok('TODAY is paths, each one whole block that opens its own page; Other things keeps the old today-more action',
     /function applyTodayPage\(\)/.test(js) && /function pathBlockHtml\(/.test(js) && /p\.id === 'more' \? 'today-more' : 'path-open'/.test(js) &&
     /act === 'today-more'/.test(js) && /function setTodayPage\(/.test(js), null);
  ok('  Other things is one card per page', /function applyMorePager\(\)/.test(js) && /data-act="more-next"/.test(js), null);
  ok('  with a back button in the header where the screen is not TODAY',
     /function backTarget\(\)/.test(js) && /id="backBtn"/.test(readFileSync(join(ROOT, 'operator/index.html'), 'utf8')), null);

  ok('a healthy running day says so in the owner\'s words',
     /On track\. Nothing needs you\./.test(js), null);

  ok('there is a SEE FULL DAY disclosure', /SEE FULL DAY/.test(js), null);
  ok('  and the metric boxes are inside it',
     /<details class="daydetail">[\s\S]{0,900}satfigs/.test(js), null);

  ok('driver rows are rendered on TODAY', /function driverRowsHtml/.test(js) &&
     /saturdayStageHtml\(sat\) \+ driverRowsHtml\(sat\)/.test(js), null);

  /* THE BADGE HAS NO FALLBACK. It used to fall back to the number of cards on
     screen whenever the server sent no count, which is exactly how a badge
     ends up reporting a backlog. */
  ok('the badge never falls back to the card count',
     /\? 0 : d\.action_count;/.test(js), null);
}

console.log('\n== the three primary tabs are untouched, plus NOW second ==');
{
  const html = readFileSync(join(ROOT, 'operator/index.html'), 'utf8');
  const tabs = (html.match(/data-screen="(\w+)"/g) || []).map((m) => m.split('"')[1]);
  /* ops-lane-1: the owner asked for NOW as a whole tab on 2026-10-05 ("it should be able to be a
     whole tab in HSF, like 'See what's going on now'"). The three jobs keep their order around it. */
  /* schedule-tab-1 (owner 2026-10-18): plus SCHEDULE, third. */
  eq('TODAY, NOW, SCHEDULE, ORDERS, MONEY, in that order', JSON.stringify(tabs),
     JSON.stringify(['today', 'now', 'schedule', 'orders', 'money']));
  eq('and exactly one badge, on TODAY', (html.match(/class="badge"/g) || []).length, 1);
}

/* ==========================================================================
   2. AGAINST THE SERVER
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

console.log('\n== the six lifecycles, and the one distinction that was missing ==');
{
  const t = await req('/api/operator/today');
  eq('TODAY answers', t.status, 200);
  const sat = t.data.saturday;
  ok('every day has a lifecycle', typeof sat.lifecycle === 'string', sat.lifecycle);
  ok('  and it is one of the six the owner named',
     ['EMPTY', 'PREP', 'READY_TO_SEND', 'SENT', 'RUNNING', 'CLOSEOUT', 'COMPLETE']
       .indexOf(sat.lifecycle) !== -1, sat.lifecycle);
  ok('  the driver rows are on the day', Array.isArray(sat.drivers), typeof sat.drivers);
  ok('  and it says whether the day is on track', typeof sat.on_track === 'boolean',
     sat.on_track);
}

console.log('\n== a badge counts current work, never a backlog of records ==');
{
  const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5817, count: 1 });
  const stamp = String(Date.now()).slice(-6);

  const before = await req('/api/operator/today');
  const beforeCount = before.data.action_count;

  /* An order for a delivery a long time ago. It is a real record, it is
     genuinely unacknowledged, and it is not work this morning. */
  const old = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'badge-old-' + stamp,
    customer_name: 'ZZ Badge Old ' + stamp, phone: '(555) 013-' + stamp.slice(-4),
    address: '1 Badge Way, Cumming', service: 'STACKED',
    requested_date: '2024-02-10',
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  eq('a months-old order is accepted into the book', old.status, 200);

  const after = await req('/api/operator/today');
  eq('and the badge does NOT go up for it', after.data.action_count, beforeCount);
  ok('  it is still counted honestly as a record',
     after.data.needs_totals.approvals >= before.data.needs_totals.approvals, {
       before: before.data.needs_totals.approvals, after: after.data.needs_totals.approvals });
  ok('  and the screen says how much it is not counting',
     typeof after.data.action_backlog_not_counted === 'number',
     after.data.action_backlog_not_counted);
  ok('  the basis explains the rule',
     /not coming up/.test(String(after.data.action_basis || '')), after.data.action_basis);

  /* An order for a delivery that IS coming up is work, and does count. */
  const soon = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'badge-soon-' + stamp,
    customer_name: 'ZZ Badge Soon ' + stamp, phone: '(555) 014-' + stamp.slice(-4),
    address: '2 Badge Way, Cumming', service: 'STACKED',
    requested_date: new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  eq('an order for this week is accepted', soon.status, 200);
  const now = await req('/api/operator/today');
  ok('and THAT one does count', now.data.action_count > beforeCount,
     { before: beforeCount, after: now.data.action_count });
}

console.log('\n== a real running day reads as one line and a row per driver ==');
{
  const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5819, count: 1 });
  const stamp = String(Date.now()).slice(-6);

  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Today Drv ' + stamp, phone: '(555) 015-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = drv.data.driver_id, token = drv.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'TODAY fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: driverId, response: 'YES' } });

  for (let i = 0; i < 2; i++) {
    const o = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', submission_id: 'today-' + stamp + '-' + i,
      customer_name: 'ZZ Today Cust ' + i + ' ' + stamp,
      phone: '(555) 016-' + i + stamp.slice(-3),
      address: (i + 3) + ' Today Way, Cumming', service: 'STACKED', requested_date: DAY,
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  }

  const plan = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'today-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const sent = await req('/api/operator/today?date=' + DAY);
  const satSent = sent.data.saturday;
  eq('an approved day nobody has left on is SENT, not RUNNING', satSent.lifecycle, 'SENT');
  const rowSent = (satSent.drivers || []).find((r) => r.driver_id === driverId);
  ok('  the driver has a row', !!rowSent, satSent.drivers);
  eq('  saying they have not started', rowSent.says, 'Not started');
  eq('  and they are not working', rowSent.working, false);
  eq('  with the stop count on it', rowSent.stops, 2);

  /* Now the driver actually leaves the barn. */
  const routes = await req('/api/operator/routes?date=' + DAY);
  const mine = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId);
  const rd = await req('/api/driver/readiness?date=' + DAY, { token });
  for (const it of ((rd.data && rd.data.items) || [])) {
    await req('/api/driver/readiness', { method: 'POST', token,
      body: { date: DAY, route_id: mine.id, item_key: it.key, state: 'CONFIRMED',
              write_key: 'today-' + stamp + '-' + it.key } });
  }
  const go = await req('/api/driver/readiness', { method: 'POST', token,
    body: { date: DAY, route_id: mine.id, action: 'DEPART' } });
  eq('the driver leaves the barn', go.status, 200);

  const running = await req('/api/operator/today?date=' + DAY);
  const satRun = running.data.saturday;
  eq('NOW the day is RUNNING', satRun.lifecycle, 'RUNNING');
  const row = (satRun.drivers || []).find((r) => r.driver_id === driverId);
  eq('  and the row says so', row.says, 'On the road');
  eq('  and it is true', row.working, true);
  ok('  nothing is late, so the day is on track', satRun.on_track === true, satRun.on_track);
  ok('  and nobody needs a phone call', !row.version_receipt, row.version_receipt);

  /* THE ROW HOLDS ONLY WHAT CHANGES A DECISION. */
  const keys = Object.keys(row).sort();
  ok('the row carries no customer address or phone',
     !keys.some((k) => /address|phone|email/.test(k)), keys);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
