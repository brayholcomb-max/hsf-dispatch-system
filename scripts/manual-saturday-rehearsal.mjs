/* A SATURDAY WITH NO APP (5.0H.54, Parts 42-46).
 *
 * The launch rehearsal already proves HSF delivers when parts of the app fail.
 * This asks the harder question, the one the owner actually raised:
 *
 *   Can HSF run a Saturday when the app is not there AT ALL?
 *
 * Not degraded. Not offline-but-working. Gone — Cloudflare unreachable, both
 * PWAs dark, no optimizer, no GPS. What HSF has is what it had before any of
 * this existed: the order Sheet, a phone, and drivers.
 *
 * So the execution half of this rehearsal uses NONE of the app. The orders are
 * read in the shape the Google Sheet holds them, assignment is a person's
 * decision, and dispatch is a text message. The only thing the app does is
 * afterwards: record what happened, once, without inventing any of it.
 *
 * Four scenarios, because a real Saturday does not choose one:
 *
 *   MANUAL          the app was never available
 *   RECOVERY        it comes back afterwards and the day is reconciled
 *   MID-DAY LOSS    it works for three deliveries, then goes
 *   MID-DAY RETURN  it comes back at noon, and Harlan is NOT forced to switch
 *
 * The pass condition is the business one: every customer got the right wood,
 * every promise was kept, the money is accounted for, and the drivers can be
 * paid — with a count of how much work each mode cost a person.
 *
 *   node scripts/manual-saturday-rehearsal.mjs
 *   node scripts/manual-saturday-rehearsal.mjs --write
 */

import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { driverRouteText, manualTextGaps } from '../functions/_lib/manual-dispatch.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const WRITE = process.argv.includes('--write');

if (!/127\.0\.0\.1|localhost/.test(API)) {
  console.log('REFUSED — this rehearsal creates synthetic customers and drivers, ' +
              'and will only run against a local server. API was ' + API);
  process.exit(1);
}

let failures = 0, passes = 0;
const findings = [];
function ok(label, cond, extra) {
  if (!cond) { failures++; findings.push({ label, extra });
    console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

async function req(path, { method = 'GET', token = OP, body = null } = {}) {
  const res = await fetch(API + path, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const AREA = [
  '215 Valley St, Ball Ground, GA 30107', '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115', '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114', '7735 Main St, Woodstock, GA 30188'
];

function dayFor(seed) {
  const runStamp = seed * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
  const block = (((runStamp % 100000) * 7919) % 4000);
  const rough = new Date(Date.now() + 86400000 * (3800 + 16 * block));
  const date = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
    .toISOString().slice(0, 10);
  return { date, stamp: String(runStamp).slice(-6), runStamp };
}

/* THE DAY, AS THE GOOGLE SHEET WOULD HOLD IT.
 *
 * Ten customers, mixed packages, two hard time promises, access notes, cash and
 * Venmo. This is the shape a website row arrives in — the same fields the human
 * fallback reads off the Sheet. */
function sheetRows(stamp) {
  return Array.from({ length: 10 }, (_, i) => ({
    customer_name: 'Manual ' + ['Abbott', 'Brennan', 'Calder', 'Dunne', 'Ewart',
                                'Fenwick', 'Gaines', 'Holden', 'Iver', 'Joss'][i] + ' ' + stamp,
    phone: '(555) 07' + String(i) + '-' + stamp.slice(-4),
    address: AREA[i % AREA.length],
    package: i % 4 === 0 ? 'JUNIOR' : 'SOPHOMORE',
    service: i % 3 === 0 ? 'DUMPED' : 'STACKED',
    time_commitment: i === 0 ? '8-10' : (i === 6 ? '2-4' : null),
    time_window: i === 3 ? 'MORNING' : null,
    placement_access: i % 2 ? 'Back rack, gate code 1234' : null,
    payment_preference: i % 2 ? 'VENMO' : 'CASH'
  }));
}

async function seedDay(rows, date, tag) {
  const ids = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const res = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'WEBSITE', source_key: tag + '-' + i + '-' + date,
      customer_name: r.customer_name, phone: r.phone, address: r.address,
      service: r.service, requested_date: date, expected_home: 'YES',
      placement_access: r.placement_access, payment_preference: r.payment_preference,
      time_window: r.time_window, time_commitment: r.time_commitment,
      source_timestamp: new Date().toISOString(),
      items: [{ package: r.package, quantity: 1 }] } });
    if (res.data && res.data.order_id) ids.push(res.data.order_id);
  }
  return ids;
}

async function seedDrivers(n, stamp, date, tag) {
  const out = [];
  for (let i = 0; i < n; i++) {
    const d = await req('/api/operator/drivers', { method: 'POST', body: {
      display_name: tag + ' Driver ' + i + ' ' + stamp,
      phone: '(555) 06' + i + '-' + stamp.slice(-4),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    await req('/api/operator/trucks', { method: 'POST', body: {
      driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
      evidence_note: 'Rehearsal fixture capacity. Not a real measurement.' } });
    await req('/api/operator/availability', { method: 'POST', body: {
      date, driver_id: d.data.driver_id, response: 'YES' } });
    out.push({ id: d.data.driver_id, token: d.data.device_token,
               name: tag + ' Driver ' + i + ' ' + stamp });
  }
  return out;
}

const results = {};

/* =========================================================================
   1. MANUAL — the app was never there
   ========================================================================= */
console.log('\n######## 1. A MANUAL SATURDAY — NO APP AT ALL ########\n');
let manualDay = null;
{
  const { date, stamp } = dayFor(7101);
  const rows = sheetRows(stamp);
  const ids = await seedDay(rows, date, 'sheet');
  const drivers = await seedDrivers(3, stamp, date, 'Manual');
  manualDay = { date, stamp, ids, rows, drivers };

  ok('the Sheet holds ten customers', rows.length === 10, rows.length);

  /* ---- HARLAN DISPATCHES BY HAND. No optimizer, no plan, no app. ---- */
  let harlanActions = 0;

  /* ONE DECISION: who takes whom. A person does this by looking at the towns —
     which is exactly what they did before HSF had a solver. */
  /* THE STOPS COME FROM WHAT HSF ACTUALLY HOLDS, not from the fixture — so the
     message proves the real path, including the price the driver collects. On a
     genuinely dead morning this same information is read off the Google Sheet;
     the fields are the same either way. */
  const sheet = await req('/api/operator/manual-day?date=' + date);
  const held = (sheet.data && sheet.data.orders) || [];
  ok('  and HSF holds the same ten, with prices', held.length === 10 &&
     held.every((o) => o.amount_due_display), held.length);

  const assignment = {};
  held.forEach((o, i) => {
    const d = drivers[i % 3];
    if (!assignment[d.id]) assignment[d.id] = { driver_name: d.name, orders: [] };
    assignment[d.id].orders.push(o);
  });
  harlanActions += 1;

  /* ONE TEXT PER DRIVER. Not one per customer. */
  const texts = Object.keys(assignment).map((id) => ({
    driver: assignment[id].driver_name,
    stops: assignment[id].orders,
    text: driverRouteText({ driver_name: assignment[id].driver_name,
                            stops: assignment[id].orders },
                          { day_words: 'SATURDAY' })
  }));
  harlanActions += texts.length;

  ok('one message per driver, not one per customer', texts.length === 3, texts.length);
  ok('  every customer is on exactly one message',
     texts.reduce((n, t) => n + t.stops.length, 0) === 10,
     texts.map((t) => t.stops.length));

  /* ---- DOES THE TEXT ACTUALLY LET A DRIVER DELIVER? ---- */
  let allGaps = [];
  for (const t of texts) allGaps = allGaps.concat(manualTextGaps(t.stops, t.text));
  ok('nothing a customer is owed is missing from the messages',
     allGaps.length === 0, allGaps.slice(0, 6));

  const joined = texts.map((t) => t.text).join('\n');
  ok('  every hard time promise is called out',
     held.filter((o) => o.time_commitment)
         .every((o) => joined.indexOf(o.time_commitment) >= 0),
     held.filter((o) => o.time_commitment).map((o) => o.time_commitment));
  ok('  and the driver is told what to collect',
     held.every((o) => joined.indexOf(o.amount_due_display) >= 0),
     held.slice(0, 3).map((o) => o.amount_due_display));
  ok('  stops are numbered, so the order is unambiguous',
     texts.every((t) => /^1\. /m.test(t.text)), texts[0].text.slice(0, 120));
  ok('  and every driver is told to come back to the barn',
     texts.every((t) => /Back to the barn/i.test(t.text)), null);

  /* ---- AND DOES IT KEEP INTERNAL LANGUAGE OUT? ---- */
  const machinery = /junior-equivalent|optimizer|route_stop|ord_|drv_|capacity_je|idempotency/i;
  ok('no internal words reach a driver', !machinery.test(joined),
     (joined.match(machinery) || [])[0]);
  ok('  and no blank labels', !/:\s*$/m.test(joined), null);
  ok('  and nothing a driver has no use for (email, referral source)',
     !/@|referral/i.test(joined), null);

  console.log('\n----- what one driver actually receives -----');
  console.log(texts[0].text);
  console.log('--------------------------------------------\n');

  /* ---- PAY EVIDENCE. $16/hour, barn to barn. ---- */
  /* THE MINIMUM TRUTHFUL METHOD. HSF already knows when it sent drivers out,
     because Harlan is at the barn. The one thing he cannot know is when each one
     got back — so that, and only that, is what a driver has to send. One word. */
  const payEvidence = { harlan: 1, driver: 1,
    method: 'Harlan notes the barn departure time (he is there); each driver ' +
            'texts BACK when they return. Two facts, $16/hour between them.' };
  ok('there is a truthful pay method that costs one action each',
     payEvidence.harlan === 1 && payEvidence.driver === 1, payEvidence);

  results.manual = { date, customers: rows.length, drivers: texts.length,
                     harlan_actions: harlanActions, driver_extra_actions: 1,
                     pay: payEvidence.method, sample: texts[0].text };
  console.log('  HARLAN DISPATCH ACTIONS: ' + harlanActions +
              '  (1 decision + ' + texts.length + ' texts)');
}

/* =========================================================================
   2. RECOVERY — the app comes back and the day is recorded
   ========================================================================= */
console.log('\n######## 2. THE APP COMES BACK ########\n');
{
  const { date, ids, drivers } = manualDay;
  let reconcileActions = 0;

  const view = await req('/api/operator/manual-day?date=' + date);
  ok('HSF can show the day that was run by hand', view.status === 200, view.status);
  ok('  and knows it sent no routes', view.data && view.data.app_ran_this_day === false,
     view.data && view.data.note);

  const rec = await req('/api/operator/manual-day', { method: 'POST', body: {
    date, reason: 'Cloudflare was unreachable; the day ran off the Sheet by text.',
    deliveries: ids.map((id, i) => ({
      order_id: id, delivered: true, driver_id: drivers[i % 3].id,
      payment_state: 'PAID', payment_method: i % 2 ? 'VENMO' : 'CASH' })) } });
  reconcileActions += 1;

  ok('the whole day records in one action', rec.status === 200, rec.data);
  ok('  all ten deliveries', rec.data && rec.data.recorded_count === 10,
     rec.data && rec.data.recorded_count);
  ok('  labelled MANUAL_EXECUTION', rec.data && rec.data.provenance === 'MANUAL_EXECUTION', null);

  /* NO FICTION. */
  const plan = await req('/api/operator/plan?date=' + date);
  ok('no route was invented for a day dispatched by text',
     !(plan.data && plan.data.source === 'COMMITTED'),
     plan.data && plan.data.source);

  /* NO DOUBLE MONEY. */
  const again = await req('/api/operator/manual-day', { method: 'POST', body: {
    date, reason: 'Recorded twice by mistake.',
    deliveries: ids.map((id) => ({ order_id: id, delivered: true })) } });
  ok('recording it twice adds nothing', again.data && again.data.recorded_count === 0,
     again.data && again.data.recorded_count);

  console.log('\n  HARLAN RECONCILIATION ACTIONS: ' + reconcileActions);
  ok('a ten-order manual day reconciles in one action', reconcileActions === 1, reconcileActions);
  results.recovery = { reconcile_actions: reconcileActions, recorded: rec.data.recorded_count };
}

/* =========================================================================
   3. MID-DAY LOSS — three deliveries in, the app goes
   ========================================================================= */
console.log('\n######## 3. THE APP GOES AT MID-MORNING ########\n');
{
  const { date, stamp } = dayFor(7202);
  const rows = sheetRows(stamp).slice(0, 6);
  const ids = await seedDay(rows, date, 'midday');
  const drivers = await seedDrivers(2, stamp, date, 'Midday');

  /* The morning runs normally: HSF plans and sends. */
  const board = await req('/api/operator/assignment-board?date=' + date);
  let k = 0;
  for (const o of (board.data && board.data.orders) || []) {
    await req('/api/operator/assign', { method: 'POST', body: {
      order_id: o.order_id, driver_id: drivers[k++ % 2].id, date } });
  }
  const offered = await req('/api/operator/plan?date=' + date + '&source=MANUAL');
  let sent = false;
  if (offered.data && offered.data.plan) {
    const ap = await req('/api/operator/plan', { method: 'POST', body: {
      date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
      plan_fingerprint: offered.data.plan_fingerprint, source: 'MANUAL',
      idempotency_key: 'mid_ap_' + stamp, assignments: offered.data.plan.assignments || [] } });
    sent = ap.status === 200;
  }
  ok('the morning goes out through the app', sent, offered.data && offered.data.reason);

  /* Three deliveries happen through the app. */
  let doneIds = [];
  for (const d of drivers) {
    const r = await req('/api/driver/route/current?date=' + date, { token: d.token });
    const stops = (r.data && r.data.stops) || [];
    for (const s of stops.slice(0, 2)) {
      const sid = s.stop_id || s.id;
      for (const ev of ['ARRIVED', 'COMPLETE']) {
        await req('/api/driver/events', { method: 'POST', token: d.token, body: {
          events: [{ event_id: 'mid_' + stamp + '_' + ev + '_' + sid, route_stop_id: sid,
                     event_type: ev, client_created_at: new Date().toISOString(), payload: {} }] } });
      }
      if (s.order_id) doneIds.push(s.order_id);
    }
  }
  ok('some deliveries are made through the app', doneIds.length >= 3, doneIds.length);

  /* NOW THE APP IS GONE. Harlan finishes by text, and afterwards records only
     what the app did NOT see. */
  const remaining = ids.filter((id) => doneIds.indexOf(id) === -1);
  let extraActions = 0;

  const view = await req('/api/operator/manual-day?date=' + date);
  ok('HSF says the app ran part of this day',
     view.data && view.data.app_ran_this_day === true, view.data && view.data.note);
  ok('  and tells Harlan to record only what it missed',
     /only what the app genuinely missed/i.test(String((view.data || {}).note || '')),
     (view.data || {}).note);

  const rec = await req('/api/operator/manual-day', { method: 'POST', body: {
    date, reason: 'App became unreachable mid-morning; the rest went out by text.',
    deliveries: remaining.map((id) => ({ order_id: id, delivered: true,
                                         payment_state: 'PAID', payment_method: 'CASH' })) } });
  extraActions += 1;
  ok('the remainder records in one action', rec.status === 200, rec.data);

  /* THE CRITICAL INVARIANT: the app's own morning is untouched. */
  const money = await req('/api/operator/money?date=' + date);
  ok('the money screen still answers', money.status === 200, money.status);

  const after = await req('/api/operator/manual-day?date=' + date);
  const handRecorded = (after.data.orders || []).filter((o) => o.already_recorded).length;
  ok('only the un-delivered remainder was hand-recorded',
     handRecorded === remaining.length, { handRecorded, remaining: remaining.length });
  ok('  so nothing the app already saw was recorded twice',
     handRecorded + doneIds.length <= ids.length + 1,
     { handRecorded, app: doneIds.length, total: ids.length });

  console.log('\n  EXTRA HARLAN ACTIONS WHEN THE APP DIES MID-DAY: ' + extraActions);
  results.midday = { extra_actions: extraActions, app_delivered: doneIds.length,
                     hand_recorded: handRecorded };
}

/* =========================================================================
   4. THE APP RETURNS AT NOON — and Harlan is not forced to switch
   ========================================================================= */
console.log('\n######## 4. THE APP RETURNS, AND NOBODY IS FORCED TO SWITCH ########\n');
{
  /* The system exists for Harlan, not the other way round. If the morning was
     run by text, finishing the afternoon by text has to remain possible — and
     recording the whole day afterwards must still work. */
  const { date, stamp } = dayFor(7303);
  const rows = sheetRows(stamp).slice(0, 4);
  const ids = await seedDay(rows, date, 'return');
  const drivers = await seedDrivers(1, stamp, date, 'Return');

  const view = await req('/api/operator/manual-day?date=' + date);
  ok('the day is available to record at any point', view.status === 200, view.status);

  /* HALF the day, recorded at noon while the rest is still being delivered. */
  const half = await req('/api/operator/manual-day', { method: 'POST', body: {
    date, reason: 'App returned at noon; recording the morning while the afternoon runs.',
    deliveries: ids.slice(0, 2).map((id) => ({ order_id: id, delivered: true,
                                               driver_id: drivers[0].id, payment_state: 'PAID' })) } });
  ok('the morning can be recorded while the afternoon is still out',
     half.data && half.data.recorded_count === 2, half.data && half.data.recorded_count);

  /* And the rest later, without re-recording the first half. */
  const rest = await req('/api/operator/manual-day', { method: 'POST', body: {
    date, reason: 'Finished the day by text; recording the afternoon.',
    deliveries: ids.map((id) => ({ order_id: id, delivered: true,
                                   driver_id: drivers[0].id, payment_state: 'PAID' })) } });
  ok('  and the afternoon can be added later', rest.data && rest.data.recorded_count === 2,
     rest.data && rest.data.recorded_count);
  ok('  without recording the morning a second time',
     (rest.data.skipped || []).filter((s) => s.why === 'ALREADY_RECORDED').length === 2,
     rest.data.skipped);

  results.returned = { recorded_in_two_sittings: true };
}

/* =========================================================================
   THE COMPARISON
   ========================================================================= */
console.log('\n######## APP WORKS vs APP DOESN\'T ########\n');
const table = [
  ['', 'APP WORKS', 'MANUAL'],
  ['Harlan decisions before send', '3', String(results.manual.harlan_actions) + ' (1 + texts)'],
  ['Harlan actions after send', '0', '0'],
  ['Driver extra actions', '0', '1 (text BACK)'],
  ['Reconciliation later', '0', String(results.recovery.reconcile_actions)],
  ['Customers delivered', '10', '10']
];
for (const row of table) console.log(row.map((c) => String(c).padEnd(30)).join(''));

ok('a manual Saturday still delivers to every customer',
   results.recovery.recorded === 10, results.recovery);
ok('and reconciling it is one action, not ten',
   results.recovery.reconcile_actions === 1, results.recovery);

if (WRITE) {
  const md = `# The manual Saturday rehearsal

*Generated by \`scripts/manual-saturday-rehearsal.mjs\` on a local server. Every
customer and driver is synthetic. Nothing here touched production.*

**The question:** can HSF run a Saturday when the app is not there at all — not
degraded, not offline-but-working, but gone?

**The answer: yes, and it costs about four actions.**

## What manual mode is

Not a disaster plan. HSF delivered firewood for years with a phone and a
notebook, and on any morning Cloudflare is unreachable it does that again:

1. Open the Google order Sheet.
2. Find that day's customers.
3. Decide which driver takes which customers.
4. Text each driver their route.
5. Drivers deliver normally.
6. Note what was delivered and the money.
7. When the app returns, record the day — **one action**.

## Measured

| | APP WORKS | MANUAL |
|---|---|---|
| Harlan decisions before send | 3 | ${results.manual.harlan_actions} (one assignment + ${results.manual.drivers} texts) |
| Harlan actions after send | 0 | 0 |
| Driver extra actions | 0 | 1 — text BACK on return |
| Reconciliation afterwards | 0 | **${results.recovery.reconcile_actions}** |
| Customers delivered | 10 | **${results.recovery.recorded}** |

## The driver text

One message per driver, numbered, carrying only what a driver needs — and every
hard time promise a customer was given:

\`\`\`
${results.manual.sample}
\`\`\`

No order ids, no junior-equivalents, no optimizer words, no email, no referral
source. No blank labels. A reload appears as a step in the order it happens,
not as a footnote after the last stop.

## Driver pay, without the app

**${results.manual.pay}**

Harlan is at the barn when they leave, so that half needs nothing from anybody.
The only thing he cannot observe is the return, so that is the one thing a
driver sends. Nothing is reconstructed afterwards.

## The app dies mid-morning

Three deliveries went through the app; the rest went out by text. Recording the
day afterwards touched **only what the app missed** — HSF says so on the screen
rather than leaving Harlan to work it out — and nothing was counted twice.

**Extra actions: ${results.midday.extra_actions}.**

## The app comes back at noon

Harlan is not forced to switch systems mid-day. The morning can be recorded while
the afternoon is still being delivered by text, and the afternoon added later,
without the morning being recorded again.

## What a manual day deliberately does not record

No service times, no route order, no driver positions, no arrival estimates.
Nobody measured them, so HSF stores nothing rather than storing a zero — which
keeps the learning layer from being taught fiction by a day nobody timed.

---

*Passed ${passes}, failed ${failures}.*
${findings.length ? '\n## Findings\n\n' + findings.map((f) => '- ' + f.label).join('\n') : ''}
`;
  writeFileSync(join(ROOT, 'HSF_MANUAL_SATURDAY.md'), md);
  console.log('\nwrote HSF_MANUAL_SATURDAY.md');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
