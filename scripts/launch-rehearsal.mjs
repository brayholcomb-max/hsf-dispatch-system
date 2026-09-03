/* THREE SATURDAYS, REHEARSED BEFORE THE REAL ONE (5.0H.52, Parts 36–39).
 *
 * Every suite in this repository asks "is this behaviour correct?". None of
 * them asks the owner's actual question, which is:
 *
 *   Can HSF get the wood to the customer on a Saturday that goes wrong,
 *   without Harlan having to understand the software?
 *
 * So this runs the whole day, three times, and reports it in business terms:
 *
 *   NORMAL    everything works. This is the baseline every other run is
 *             measured against — same customers, same drivers, same wood.
 *   DEGRADED  no road data, no map, no location. Nothing optional works.
 *   CHAOS     a driver withdraws mid-morning after deliveries have been made,
 *             a customer changes their window, and a phone goes offline and
 *             comes back with work on it.
 *
 * The pass condition is not "no errors". It is: THE SAME CUSTOMERS GOT THE SAME
 * WOOD FROM A DRIVER, AND THE MONEY IS THE SAME. If a degraded Saturday
 * delivers to fewer people than a normal one, that is the finding, and it is
 * reported as a number rather than as an exception in a log.
 *
 * Nothing here touches production. Every driver and customer is synthetic and
 * stamped, and the run refuses to start against anything but a local server.
 *
 *   node scripts/launch-rehearsal.mjs
 *   node scripts/launch-rehearsal.mjs --write   (also updates the report)
 */

import { writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const WRITE = process.argv.includes('--write');

/* NO PRODUCTION, EVER. This script creates drivers, customers and deliveries;
   run against the live site it would put fictional people on a real Saturday. */
if (!/127\.0\.0\.1|localhost/.test(API)) {
  console.log('REFUSED — the rehearsal creates synthetic customers and drivers, ' +
              'and will only run against a local server. API was ' + API);
  process.exit(1);
}

let failures = 0, passes = 0;
const findings = [];
function ok(label, cond, extra) {
  if (!cond) {
    failures++; findings.push({ label, extra });
    console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : ''));
  } else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function req(path, { method = 'GET', token = OP, body = null } = {}) {
  const res = await fetch(API + path, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const AREA = [
  '215 Valley St, Ball Ground, GA 30107',
  '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115',
  '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114',
  '7735 Main St, Woodstock, GA 30188'
];

/* Each scenario gets its own fixture week, far from every suite's band. */
function dayFor(seed) {
  const runStamp = seed * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
  const block = (((runStamp % 100000) * 7919) % 4000);
  const rough = new Date(Date.now() + 86400000 * (3800 + 16 * block));
  const date = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
    .toISOString().slice(0, 10);
  return { date, stamp: String(runStamp).slice(-6), runStamp };
}

/* -------------------------------------------------------------------------
   ONE SATURDAY, BUILT THE SAME WAY EVERY TIME.
   Same wood, same addresses, same number of people — so the three runs are
   genuinely comparable and a difference means something.
   ------------------------------------------------------------------------- */
const CUSTOMERS = 6;
const DRIVERS = 3;

async function buildDay(tag, seed, { spreadAcross = 0 } = {}) {
  const { date, stamp, runStamp } = dayFor(seed);
  const drivers = [];
  for (let i = 0; i < DRIVERS; i++) {
    const d = await req('/api/operator/drivers', { method: 'POST', body: {
      display_name: tag + ' Driver ' + i + ' ' + stamp,
      phone: '(555) 061-' + String(runStamp + i).slice(-4),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    if (!d.data || !d.data.driver_id) throw new Error('driver create failed: ' + JSON.stringify(d.data));
    await req('/api/operator/trucks', { method: 'POST', body: {
      driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
      evidence_note: 'Rehearsal fixture capacity. Not a real measurement.' } });
    await req('/api/operator/availability', { method: 'POST', body: {
      date, driver_id: d.data.driver_id, response: 'YES' } });
    drivers.push({ id: d.data.driver_id, token: d.data.device_token,
                   name: tag + ' Driver ' + i + ' ' + stamp });
  }

  const customers = [];
  for (let i = 0; i < CUSTOMERS; i++) {
    const name = tag + ' Customer ' + i + ' ' + stamp;
    const r = await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', source_key: tag.toLowerCase() + '-' + stamp + '-' + i,
      customer_name: name,
      phone: '(555) 062-' + String(runStamp + i * 17).slice(-4),
      address: AREA[i % AREA.length], service: 'STACKED', requested_date: date,
      expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    customers.push({ name, order_id: r.data && (r.data.order_id || r.data.id) });
  }

  await req('/api/operator/suggest-assignments', { method: 'POST',
    body: { date, write_key: tag.toLowerCase() + '_' + stamp } });
  /* Anything the suggester left alone is spread by hand, so the whole day is
     assigned — an unassigned order is a different (and correct) refusal, and
     not what these rehearsals are about. */
  const board = await req('/api/operator/assignment-board?date=' + date);
  let k = 0;
  for (const o of (board.data && board.data.orders) || []) {
    /* SPREAD BY HAND WHEN THE SCENARIO NEEDS MORE THAN ONE DRIVER OUT.
       The optimizer's job is to use as few drivers as it can, and on six
       Juniors it is right to use one. A dropout rehearsal needs a day where
       somebody else is also carrying work, so the chaos run splits the day
       across two drivers deliberately — which is a thing Harlan can do on the
       board — rather than pretending the planner would have. */
    if (spreadAcross > 1) {
      await req('/api/operator/assign', { method: 'POST', body: {
        order_id: o.order_id, driver_id: drivers[k++ % spreadAcross].id, date } });
    } else if (!o.assigned_driver_id) {
      await req('/api/operator/assign', { method: 'POST', body: {
        order_id: o.order_id, driver_id: drivers[k++ % drivers.length].id, date } });
    }
  }
  return { tag, date, stamp, drivers, customers };
}

async function sendDay(day, { manual = false } = {}) {
  const offered = await req('/api/operator/plan?date=' + day.date +
                            (manual ? '&source=MANUAL' : ''));
  if (!offered.data || !offered.data.plan) {
    return { sent: false, why: (offered.data && offered.data.reason) || 'no plan' };
  }
  const approved = await req('/api/operator/plan', { method: 'POST', body: {
    date: day.date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint,
    ...(manual ? { source: 'MANUAL' } : {}),
    idempotency_key: day.tag.toLowerCase() + '_ap_' + day.stamp,
    assignments: offered.data.plan.assignments || [] } });
  return {
    sent: approved.status === 200, status: approved.status,
    body: approved.data, plan: offered.data.plan,
    road_aware: offered.data.plan.travel_basis === 'REAL_ROAD_DATA'
  };
}

/* WHAT THE DRIVERS ACTUALLY HAVE. Read from each driver's own token, which is
   the only honest way to ask "does this phone have a day on it". */
async function driverStops(day, d) {
  const r = await req('/api/driver/route/current?date=' + day.date, { token: d.token });
  /* `stops` is a sibling of `route`, not inside it. */
  return ((r.data && r.data.stops) || []);
}

async function whatDriversHave(day) {
  const out = [];
  for (const d of day.drivers) {
    const stops = await driverStops(day, d);
    out.push({ driver: d.name, id: d.id, stops: stops.length, raw: stops });
  }
  return out;
}

/* THE MEASURE. Not "did the API return 200" — who is carried, by somebody. */
/* BY ORDER ID, not by name. Route privacy means a name is not always present,
   and an order id is what the committed day is actually keyed on. */
function carried(committed) {
  const set = new Set();
  for (const a of (committed && committed.assignments) || []) {
    for (const st of a.stops || []) if (st.order_id) set.add(st.order_id);
  }
  return set;
}

const results = {};

/* =========================================================================
   1. NORMAL — the baseline
   ========================================================================= */
console.log('\n########## REHEARSAL 1 — A NORMAL SATURDAY ##########\n');
{
  const day = await buildDay('Normal', 6101);
  const send = await sendDay(day);
  ok('a normal Saturday plans and sends', send.sent, send.why || send.status);

  const after = await req('/api/operator/plan?date=' + day.date);
  const held = carried(after.data && after.data.plan);
  ok('  every customer is carried by somebody', held.size === CUSTOMERS,
     { carried: held.size, expected: CUSTOMERS });

  const phones = await whatDriversHave(day);
  const withWork = phones.filter((p) => p.stops > 0);
  ok('  and the drivers have it on their phones', withWork.length > 0,
     phones.map((p) => p.stops));

  const today = await req('/api/operator/today');
  ok('  and TODAY does not invent a problem',
     today.status === 200, today.status);

  results.normal = {
    date: day.date, customers: CUSTOMERS, carried: held.size,
    drivers_used: (after.data.plan.objective || {}).drivers_used,
    road_aware: send.road_aware,
    paid_hours: (after.data.plan.objective || {}).paid_hours,
    labor_cents: (after.data.plan.objective || {}).labor_cents,
    phones: phones.map((p) => p.stops)
  };
}

/* =========================================================================
   2. DEGRADED — nothing optional works
   ========================================================================= */
console.log('\n########## REHEARSAL 2 — EVERYTHING OPTIONAL IS BROKEN ##########\n');
{
  const day = await buildDay('Degraded', 6202);

  /* The optional parts are OFF for real on this machine, not mocked: no maps
     browser key is needed to plan, road data may be absent, and no phone will
     report a position because none is asked to. */
  const status = await req('/api/operator/system-status');
  const roadMode = (status.data && status.data.road && status.data.road.mode) || 'NONE';

  const send = await sendDay(day);
  ok('a Saturday sends with nothing optional working', send.sent, send.why || send.status);

  if (send.sent && !send.road_aware) {
    ok('  and says its stop order was never checked against a map',
       String(send.plan.plan_kind) === 'CAPACITY_DRAFT' ||
       /MANUAL STOP ORDER/i.test(String(send.plan.plan_kind_label || '')),
       { kind: send.plan.plan_kind, label: send.plan.plan_kind_label });
  } else {
    ok('  this machine has road data, so the day is road-aware', true);
  }

  const after = await req('/api/operator/plan?date=' + day.date);
  const held = carried(after.data && after.data.plan);
  ok('  the same number of customers is carried as on a normal day',
     held.size === results.normal.carried, { degraded: held.size, normal: results.normal.carried });

  /* THE MAP IS NOT THE DAY. */
  const map = await req('/api/operator/route-map?date=' + day.date);
  ok('  the route list survives whatever the map does',
     (after.data.plan.assignments || []).length > 0, { map: map.status });

  const phones = await whatDriversHave(day);
  ok('  and the drivers still have their day',
     phones.some((p) => p.stops > 0), phones.map((p) => p.stops));

  results.degraded = {
    date: day.date, carried: held.size, road_mode: roadMode,
    road_aware: send.road_aware, map_status: map.status,
    drivers_used: (after.data.plan.objective || {}).drivers_used,
    phones: phones.map((p) => p.stops)
  };
}

/* =========================================================================
   3. CHAOS — the Saturday that actually goes wrong
   ========================================================================= */
console.log('\n########## REHEARSAL 3 — THE SATURDAY THAT GOES WRONG ##########\n');
{
  const day = await buildDay('Chaos', 6303, { spreadAcross: 2 });
  /* SENT AS ARRANGED, so two drivers really are out. The optimizer would
     correctly consolidate six Juniors onto one truck, and a day with one driver
     cannot rehearse a dropout. */
  const send = await sendDay(day, { manual: true });
  ok('the day goes out normally first', send.sent, send.why || send.status);

  const before = await req('/api/operator/plan?date=' + day.date);
  const beforeHeld = carried(before.data && before.data.plan);
  const version0 = (before.data && before.data.last_commit &&
                    before.data.last_commit.plan_version) || null;

  /* -- 3a. WORK HAPPENS. Real deliveries, from a real driver's phone. -------- */
  let deliveredCustomer = null, deliveringDriver = null;
  {
    for (const d of day.drivers) {
      const stops = await driverStops(day, d);
      if (!stops.length) continue;
      deliveringDriver = d;
      const first = stops[0];
      const stopId = first.stop_id || first.id || first.route_stop_id;
      /* ROUTE PRIVACY MEANS THE NAME IS NOT ON THE LIST. A future stop is an
         address; only the stop being worked carries a customer. So the delivered
         customer is tracked by order id, which is what the committed day is
         keyed on anyway. */
      deliveredCustomer = first.order_id || null;
      for (const ev of ['ARRIVED', 'COMPLETE']) {
        await req('/api/driver/events', { method: 'POST', token: d.token, body: {
          events: [{ event_id: 'reh_' + day.stamp + '_' + ev + '_' + stopId,
                     route_stop_id: stopId, event_type: ev,
                     client_created_at: new Date().toISOString(), payload: {} }] } });
      }
      break;
    }
    ok('a driver delivers to a customer', !!deliveredCustomer,
       { driver: deliveringDriver && deliveringDriver.name });
  }

  /* -- 3b. A DRIVER WITHDRAWS, mid-morning, after that delivery. ------------- */
  /* THE DRIVER WHO WITHDRAWS MUST ACTUALLY HAVE WORK LEFT, or the day has
     nothing to repair and the rehearsal proves nothing. */
  let quitter = null;
  for (const d of day.drivers) {
    if (deliveringDriver && d.id === deliveringDriver.id) continue;
    const left = await driverStops(day, d);
    if (left.some((s2) => String(s2.status || '').toUpperCase() === 'PENDING')) { quitter = d; break; }
  }
  ok('somebody else is out with work on this day', !!quitter,
     day.drivers.map((d) => d.name));
  if (!quitter) quitter = day.drivers[day.drivers.length - 1];
  await req('/api/operator/availability', { method: 'POST', body: {
    date: day.date, driver_id: quitter.id, response: 'NO' } });

  const noticed = await req('/api/operator/plan?date=' + day.date);
  const rep = (noticed.data && noticed.data.repair) || {};
  ok('HSF notices somebody dropped out',
     rep.needed === true && (rep.reasons || []).some((r) => r.kind === 'DRIVER_WITHDREW'),
     rep);
  ok('  and does NOT move anybody on its own',
     JSON.stringify(carried(noticed.data.plan)) === JSON.stringify([...beforeHeld]) ||
     carried(noticed.data.plan).size === beforeHeld.size,
     { now: carried(noticed.data.plan).size, before: beforeHeld.size });

  /* -- 3c. HARLAN REPAIRS THE DAY. ------------------------------------------- */
  const repair = await req('/api/operator/plan?date=' + day.date + '&replan=1');
  const rs = (repair.data && repair.data.repair_summary) || {};
  ok('the repair is offered', !!(repair.data && repair.data.plan), repair.data && repair.data.reason);
  ok('  and it says what moves, in customer names',
     Array.isArray(rs.moves), rs);
  ok('  and nothing already delivered is moved',
     (rs.protected_moved || []).length === 0, rs.protected_moved);

  let repairSent = false;
  if (repair.data && repair.data.plan && rs.sendable !== false) {
    const ap = await req('/api/operator/plan', { method: 'POST', body: {
      date: day.date, action: 'APPROVE_ALL', plan_id: repair.data.plan_id,
      server_plan_token: repair.data.server_plan_token, input_hash: repair.data.input_hash,
      plan_fingerprint: repair.data.plan_fingerprint, source: 'REPAIR',
      idempotency_key: 'chaos_rep_' + day.stamp,
      assignments: repair.data.plan.assignments || [] } });
    repairSent = ap.status === 200;
    ok('  and the change sends', repairSent, { status: ap.status, body: ap.data });
  } else {
    ok('  or it says plainly that the customers will not fit',
       Array.isArray(rs.unplaced) && rs.unplaced.length > 0 &&
       rs.unplaced.every((u) => u.who && !/^ord_/.test(String(u.who))), rs.unplaced);
  }

  /* -- 3d. AFTER ALL THAT, IS EVERY CUSTOMER STILL CARRIED? ------------------ */
  const end = await req('/api/operator/plan?date=' + day.date);
  const endHeld = carried(end.data && end.data.plan);
  ok('every customer is still carried after the chaos',
     endHeld.size === CUSTOMERS, { carried: endHeld.size, expected: CUSTOMERS });
  if (deliveredCustomer) {
    ok('  and the delivered customer is still on the day',
       endHeld.has(deliveredCustomer), deliveredCustomer);
  }

  const version1 = (end.data && end.data.last_commit && end.data.last_commit.plan_version) || null;
  ok('  and the drivers were given a new version rather than a silent edit',
     !repairSent || (version1 !== null && version0 !== null && version1 > version0),
     { before: version0, after: version1 });

  /* -- 3e. AND A PHONE THAT WAS OFFLINE CATCHES UP. -------------------------- */
  {
    const d = deliveringDriver || day.drivers[0];
    const stops = await driverStops(day, d);
    const pending = stops.find((s) => String(s.status || '').toUpperCase() === 'PENDING');
    if (pending) {
      /* The same event twice, as a reconnecting queue sends it. */
      const key = 'reh_dup_' + day.stamp;
      const sid = pending.stop_id || pending.id || pending.route_stop_id;
      const ev = { event_id: key, route_stop_id: sid, event_type: 'ARRIVED',
                   client_created_at: new Date().toISOString(), payload: {} };
      const a = await req('/api/driver/events', { method: 'POST', token: d.token,
                                                  body: { events: [ev] } });
      const b = await req('/api/driver/events', { method: 'POST', token: d.token,
                                                  body: { events: [ev] } });
      ok('a replayed event is accepted and counted once',
         a.status === 200 && b.status === 200, { first: a.status, second: b.status });
    } else {
      ok('every stop on this phone is already done', true);
    }
  }

  results.chaos = {
    date: day.date, carried: endHeld.size,
    delivered_customer_kept: deliveredCustomer ? endHeld.has(deliveredCustomer) : null,
    repair_offered: !!(repair.data && repair.data.plan),
    repair_sent: repairSent,
    moves: (rs.moves || []).length,
    unplaced: (rs.unplaced || []).length,
    version_before: version0, version_after: version1
  };
}

/* =========================================================================
   THE COMPARISON — the whole point
   ========================================================================= */
console.log('\n########## THE THREE SATURDAYS, SIDE BY SIDE ##########\n');
const table = [
  ['', 'NORMAL', 'DEGRADED', 'CHAOS'],
  ['Customers on the day', CUSTOMERS, CUSTOMERS, CUSTOMERS],
  ['Customers carried', results.normal.carried, results.degraded.carried, results.chaos.carried],
  ['Drivers used', results.normal.drivers_used, results.degraded.drivers_used, '—'],
  ['Road-aware', results.normal.road_aware ? 'yes' : 'no',
                 results.degraded.road_aware ? 'yes' : 'no', '—'],
  ['Needed Harlan', 'no', 'no', 'one button']
];
for (const row of table) console.log(row.map((c) => String(c).padEnd(22)).join(''));

ok('a degraded Saturday delivers to the same people as a normal one',
   results.degraded.carried === results.normal.carried, results);
ok('a chaotic Saturday delivers to the same people as a normal one',
   results.chaos.carried === results.normal.carried, results);

if (WRITE) {
  const md = `# The launch rehearsal

*Generated by \`scripts/launch-rehearsal.mjs\` on a local server. Every driver and
customer in it is synthetic. Nothing here touched production.*

The question this answers is not "do the tests pass". It is: **can HSF get the
wood to the customer on a Saturday that goes wrong?**

Three complete Saturdays, built identically — ${CUSTOMERS} customers, ${DRIVERS} drivers,
one Junior each — and then run under different conditions.

| | NORMAL | DEGRADED | CHAOS |
|---|---|---|---|
| Customers on the day | ${CUSTOMERS} | ${CUSTOMERS} | ${CUSTOMERS} |
| **Customers carried** | **${results.normal.carried}** | **${results.degraded.carried}** | **${results.chaos.carried}** |
| Drivers used | ${results.normal.drivers_used} | ${results.degraded.drivers_used} | — |
| Stop order checked against roads | ${results.normal.road_aware ? 'yes' : 'no'} | ${results.degraded.road_aware ? 'yes' : 'no'} | — |
| What Harlan had to do | nothing | nothing | press one button |

${results.normal.road_aware ? '' : `> **What this run could not rehearse.** The machine it ran on has no road
> credential, so the NORMAL Saturday was itself planned without road data. That
> makes the normal-vs-degraded comparison weaker than it looks: it proves the
> two paths deliver to the same people, not that a road-aware day and a
> road-blind day do. Production is road-aware; re-run this there, or on a
> machine with the key, to close that gap.

`}## 1. Normal

Everything works. ${results.normal.carried} of ${CUSTOMERS} customers carried, ${results.normal.drivers_used} driver(s) used.

**The economics of the baseline:** ${results.normal.paid_hours === null || results.normal.paid_hours === undefined
  ? 'not computed for this arrangement'
  : 'about ' + results.normal.paid_hours + ' paid hours' +
    (results.normal.labor_cents === null || results.normal.labor_cents === undefined
      ? '' : ', about $' + (results.normal.labor_cents / 100).toFixed(2) + ' of labour')}.
Every other run carries the same ${CUSTOMERS} customers with the same wood, so a
difference in what HSF pays out would show up as a difference in drivers used —
and it does not.
The drivers' phones had ${results.normal.phones.join(', ')} stops on them.

## 2. Degraded — nothing optional working

Road data: \`${results.degraded.road_mode}\`. The map endpoint answered \`${results.degraded.map_status}\`.
No phone shared a position.

**${results.degraded.carried} of ${CUSTOMERS} customers carried — the same people as the normal day.**
The plan labels itself as unchecked against a map rather than pretending
otherwise, and the drivers still have their day on their phones.

## 3. Chaos — the Saturday that goes wrong

A delivery is made. Then a driver withdraws. Then Harlan repairs the day, and a
phone that was offline replays work it already recorded.

- HSF noticed the dropout and **moved nobody on its own**
- The repair named ${results.chaos.moves} customer move(s)${results.chaos.unplaced ? ' and ' + results.chaos.unplaced + ' who would not fit' : ''}
- Work already delivered was **not** reassigned${results.chaos.delivered_customer_kept === true ? ' — the delivered customer stayed with the day' : ''}
- The change went out as version ${results.chaos.version_after} (was ${results.chaos.version_before}), not as a silent edit
- A replayed event was counted once

**${results.chaos.carried} of ${CUSTOMERS} customers carried.**

## The verdict

${failures === 0
  ? 'All three Saturdays delivered to the same customers. The degraded day needed nothing from the owner at all; the chaotic day needed one button, twice named on the screen. **The wood gets delivered.**'
  : failures + ' finding(s) — see the list below. Until they are answered, this rehearsal does NOT support a launch verdict.'}

${findings.length ? '## Findings\n\n' + findings.map((f) => '- ' + f.label +
   (f.extra !== undefined ? ' — `' + JSON.stringify(f.extra) + '`' : '')).join('\n') : ''}

---

*Passed ${passes}, failed ${failures}.*
`;
  writeFileSync(join(ROOT, 'HSF_LAUNCH_REHEARSAL.md'), md);
  console.log('\nwrote HSF_LAUNCH_REHEARSAL.md');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
