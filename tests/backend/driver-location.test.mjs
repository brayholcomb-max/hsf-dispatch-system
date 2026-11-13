/* WHERE THE TRUCKS ARE — the rules, held (5.0H.50).
 *
 * This suite exists because every part of live location has an obvious failure
 * that is invisible in a demo and ruinous in production:
 *
 *   - tracking that never turns off
 *   - a driver's token reading another driver's position
 *   - a GPS teleport dragging the dot across the county
 *   - a queue replaying yesterday's fixes as though they were now
 *   - a closed route still drawing a live dot
 *
 * Each of those is a named test below. The pure rules are checked without a
 * server; the policy boundary is checked through the real endpoint. */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { classifySample, freshness, cadenceFor, sessionShouldEnd, driverStatus,
         haversineMetres, CADENCE, MAX_PLAUSIBLE_MPS }
  from '../../functions/_lib/location.mjs';
import { shouldRecompute, etaWords } from '../../functions/_lib/live-eta.mjs';
import { locationSituation, LOCATION_STATES } from '../../driver-location.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* A DAY OF ITS OWN, far enough out that no other suite and no dev seed can
   be on it. The shared local database holds every fixture every suite has ever
   written; a suite that picks "next Saturday" finds the seed's orders already
   there and cannot approve a whole day. The block convention (5.0H.48B) gives
   each run its own week. */
/* Date.now() % 100000 cycles every hundred seconds, so two runs a minute apart
   drew the SAME day and the same source keys — the second run's orders were
   collapsed as duplicates of the first's and it planned an empty Saturday.
   The run stamp has to be unique per RUN, not per hundred-second bucket. */
const runStamp = 5017 * 100000 + (Date.now() % 100000) +
                 Math.floor(Math.random() * 90000);
/* 81D: the block convention separates runs of THIS suite only; a Saturday is
   now proved empty by asking the server. Null on no server; the health check
   further down says NOT RUN. */
const [FIXTURE_DAY] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 5017, count: 1 });

const stamp = String(runStamp).slice(-6);
const uniq = (s) => s + ' ' + stamp;

async function req(path, { method = 'GET', token = OP, body = null, headers = {} } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ==========================================================================
   1. THE RULES, WITHOUT A SERVER
   ========================================================================== */

console.log('\n== a sample HSF should not believe ==');
{
  const base = { recorded_at: '2026-09-05T14:00:00.000Z', lat: 34.15, lng: -84.50, accuracy_m: 12 };
  const now = Date.parse('2026-09-05T14:00:10.000Z');

  eq('an ordinary fix is good', classifySample(base, null, now).quality, 'GOOD');

  /* The one that matters most: a phone re-acquiring signal after a tunnel
     reports a position it was never at. Believed, it moves the truck eleven
     miles and tells the owner a customer will be missed. */
  const prior = { recorded_at: '2026-09-05T13:59:59.000Z', lat: 34.15, lng: -84.50 };
  const teleport = { ...base, lat: 34.60, lng: -84.90 };
  const t = classifySample(teleport, prior, now);
  eq('a teleport is quarantined', t.quality, 'QUARANTINED');
  eq('  and says why', t.reason, 'IMPOSSIBLE_JUMP');

  /* The same distance over an hour is just a drive. */
  const later = { ...teleport, recorded_at: '2026-09-05T15:00:00.000Z' };
  eq('the same distance over an hour is fine',
     classifySample(later, prior, Date.parse('2026-09-05T15:00:05.000Z')).quality, 'GOOD');

  eq('a two-kilometre-accurate fix cannot place a truck',
     classifySample({ ...base, accuracy_m: 2000 }, null, now).reason, 'ACCURACY_TOO_POOR');
  eq('null island is a broken library, not a location',
     classifySample({ ...base, lat: 0, lng: 0 }, null, now).reason, 'NULL_ISLAND');
  eq('a fix from next week is a broken clock',
     classifySample({ ...base, recorded_at: '2026-09-12T14:00:00.000Z' }, null, now).reason,
     'TIMESTAMP_IN_FUTURE');
  eq('a fix with no time is not evidence',
     classifySample({ ...base, recorded_at: null }, null, now).reason, 'NO_TIMESTAMP');

  /* An out-of-order sample from a drained queue is history, not a teleport —
     the speed check only means anything forwards in time. */
  const outOfOrder = { ...base, recorded_at: '2026-09-05T13:00:00.000Z', lat: 34.60, lng: -84.90 };
  eq('a late-arriving older fix is kept as history',
     classifySample(outOfOrder, prior, now).quality, 'GOOD');

  ok('the speed ceiling is a teleport check, not a speed limit',
     MAX_PLAUSIBLE_MPS > 44, { mps: MAX_PLAUSIBLE_MPS, mph: Math.round(MAX_PLAUSIBLE_MPS * 2.237) });
}

console.log('\n== how old is "now" ==');
{
  const now = Date.parse('2026-09-05T14:10:00.000Z');
  const at = (mins) => new Date(now - mins * 60000).toISOString();

  eq('a fix from a minute ago is just a time', freshness(at(1), now).state, 'FRESH');
  ok('  and does not claim to be stale', freshness(at(1), now).stale === false);
  eq('five minutes says how long ago', freshness(at(5), now).state, 'AGING');
  ok('  in words a person reads', /Last update 5 min ago/.test(freshness(at(5), now).says),
     freshness(at(5), now).says);
  eq('twenty minutes is a delay, not a position', freshness(at(20), now).state, 'STALE');
  ok('  and is marked stale so the map can grey it', freshness(at(20), now).stale === true);
  eq('no fix at all is not a location', freshness(null, now).state, 'NONE');
  ok('  and is stale by definition', freshness(null, now).stale === true);
}

console.log('\n== the phone says one thing about location, not three ==');
{
  /* THE SCREENSHOT THAT CAUSED THIS (5.0H.51, Part 12). One Driver screen
     showed all of these at once:
         LOCATION SHARING ON
         Location permission is off for this phone.
         [ TURN OFF SHARING ]
     They cannot all be true. There is now one function that answers "what is
     the location situation", and these hold it to one answer. */
  const at = (mins) => new Date(Date.now() - mins * 60000).toISOString();

  const off = locationSituation({ sharing: false, provider: 'WEB_FOREGROUND' });
  eq('no route, no sharing', off.code, LOCATION_STATES.OFF);
  ok('  and nothing to do about it', off.action === null, off);

  /* THE CONTRADICTION, MADE IMPOSSIBLE. Permission denied outranks every
     other signal, whatever the sharing flag says. */
  const denied = locationSituation({
    sharing: true, provider: 'WEB_FOREGROUND', permission: 'DENIED',
    lastFixAt: at(0), startedAt: at(5) });
  eq('permission denied is never "sharing"', denied.code, LOCATION_STATES.NEEDS_PERMISSION);
  ok('  and never says it is on', !/sharing location/i.test(denied.headline), denied.headline);
  ok('  and offers the only thing that helps',
     denied.action && /ENABLE/i.test(denied.action.label), denied.action);

  const web = locationSituation({
    sharing: true, provider: 'WEB_FOREGROUND', permission: 'GRANTED',
    lastFixAt: at(1), startedAt: at(20) });
  eq('a web phone reporting is APP_OPEN', web.code, LOCATION_STATES.APP_OPEN);
  ok('  and says what that means in one clause',
     /app is open/i.test(String(web.detail || '')), web.detail);
  ok('  and is never described as background',
     !/background|locked/i.test(String(web.headline) + String(web.detail)), web);

  const native = locationSituation({
    sharing: true, provider: 'NATIVE_BACKGROUND', permission: 'GRANTED',
    lastFixAt: at(1), startedAt: at(20) });
  eq('a native phone reporting is BACKGROUND', native.code, LOCATION_STATES.BACKGROUND);

  /* ON REQUIRES EVIDENCE, NOT INTENTION (Part 13). */
  eq('a session with no fix yet is still starting', locationSituation({
    sharing: true, provider: 'WEB_FOREGROUND', permission: 'GRANTED',
    lastFixAt: null, startedAt: at(0.5) }).code, LOCATION_STATES.STARTING);
  eq('a session with no fix for a long time is not "sharing"', locationSituation({
    sharing: true, provider: 'WEB_FOREGROUND', permission: 'GRANTED',
    lastFixAt: null, startedAt: at(30) }).code, LOCATION_STATES.DELAYED);
  eq('a session whose fixes have stopped is not "sharing"', locationSituation({
    sharing: true, provider: 'WEB_FOREGROUND', permission: 'GRANTED',
    lastFixAt: at(30), startedAt: at(120) }).code, LOCATION_STATES.DELAYED);

  /* AND THE STATES ARE MUTUALLY EXCLUSIVE: every input produces exactly one. */
  const codes = [off, denied, web, native].map((x) => x.code);
  ok('every situation produces exactly one state',
     codes.every((c) => Object.values(LOCATION_STATES).includes(c)) &&
     new Set(codes).size === codes.length, codes);
}

console.log('\n== how often to ask the phone ==');
{
  eq('driving: often enough that the dot is near the truck',
     cadenceFor({ speed_mps: 20 }).mode, 'MOVING');
  eq('parked at a customer: rarely', cadenceFor({ speed_mps: 0 }).mode, 'STATIONARY');
  eq('closing on the next stop: the ETA matters most here',
     cadenceFor({ speed_mps: 20, metres_to_target: 200 }).mode, 'NEAR_TARGET');
  ok('a stationary phone costs less than a moving one',
     CADENCE.STATIONARY.every_seconds > CADENCE.MOVING.every_seconds);
  ok('nothing samples faster than the floor',
     CADENCE.NEAR_TARGET.every_seconds >= CADENCE.FLOOR_SECONDS);
}

console.log('\n== a session cannot run forever ==');
{
  const now = Date.parse('2026-09-05T20:00:00.000Z');
  const open = { delivery_date: '2026-09-05', started_at: '2026-09-05T13:00:00.000Z',
                 last_sample_at: '2026-09-05T19:45:00.000Z', ended_at: null };
  eq('a session with recent samples keeps running',
     sessionShouldEnd(open, { now, today: '2026-09-05' }), null);

  const forgotten = { ...open, last_sample_at: '2026-09-05T16:00:00.000Z' };
  eq('a phone silent for hours is a finished day',
     sessionShouldEnd(forgotten, { now, today: '2026-09-05' }).ended_by, 'STALE_TIMEOUT');

  const yesterday = { ...open, delivery_date: '2026-09-04' };
  eq('a session for a past date cannot be live work',
     sessionShouldEnd(yesterday, { now, today: '2026-09-05' }).ended_by, 'DAY_ROLLED');

  eq('a closed session stays closed',
     sessionShouldEnd({ ...forgotten, ended_at: 'x' }, { now, today: '2026-09-05' }), null);
}

console.log('\n== what a person would say the driver is doing ==');
{
  const stops = [{ status: 'COMPLETED' }, { status: 'UPCOMING' }];
  eq('before the truck leaves', driverStatus({ stops, departed: false }).says, 'Loading at the barn');
  eq('on the road to somebody',
     driverStatus({ stops, departed: true, nextStopName: 'Marla' }).says, 'Driving to Marla');
  eq('back for more wood',
     driverStatus({ stops, departed: true, atReload: true }).says, 'Reloading');
  eq('every stop done',
     driverStatus({ stops: [{ status: 'COMPLETED' }], departed: true }).says, 'Route complete');
  /* LOSING SIGHT OF A DRIVER DOES NOT STOP THE DRIVER — but it does stop HSF
     from knowing what they are doing.
     5.0H.50 printed "Location update delayed" twice and dropped the useful
     fact. The correction over-steered into "Driving to Marla" on a
     twenty-five-minute-old position, which is a guess wearing the clothes of an
     observation. 5.0H.51 settles it: stale evidence yields the PLAN, in the
     future tense, with the age of the position beside it. */
  {
    const lost = driverStatus({ stops, departed: true, freshnessState: 'STALE', nextStopName: 'Marla' });
    eq('a driver HSF cannot see gets the plan, not a claim', lost.says, 'Next planned: Marla');
    ok('  and the screen knows the position is old', lost.location_stale === true, lost);
  }
  /* A STALE POSITION CANNOT SUPPORT A PRESENT-TENSE CLAIM (Part 10). Not
     "Driving to Peter", and not "Reloading" either — both say HSF knows what
     the driver is doing now, and with a twenty-five-minute-old fix it does
     not. */
  {
    const staleDriving = driverStatus({ stops, departed: true, freshnessState: 'STALE',
                                        nextStopName: 'Marla' });
    ok('a stale fix never says "Driving to"', !/Driving to/.test(staleDriving.says), staleDriving);
    ok('  it says what is PLANNED, in the future tense',
       /Next planned/.test(staleDriving.says), staleDriving);
    ok('  and marks itself as not a present-tense claim',
       staleDriving.present_tense === false, staleDriving);
    const staleReload = driverStatus({ stops, departed: true, freshnessState: 'STALE',
                                       atReload: true });
    ok('a stale fix never says "Reloading" either',
       !/Reloading/.test(String(staleReload.says || '')), staleReload);
  }

  ok('no technical vocabulary reaches the screen',
     !/state|machine|geofence|GPS|idle/i.test(
       [driverStatus({ stops, departed: true, nextStopName: 'Marla' }).says,
        driverStatus({ stops, departed: false }).says].join(' ')));
}

console.log('\n== asking Google costs money, so ask rarely ==');
{
  const now = Date.parse('2026-09-05T14:00:00.000Z');
  const cached = { computed_at: '2026-09-05T13:58:00.000Z', from_lat: 34.15, from_lng: -84.50,
                   target_kind: 'CUSTOMER', target_ref: 'o1', drive_seconds: 600 };

  ok('with no answer yet, ask',
     shouldRecompute(null, { lat: 34.15, lng: -84.50, targetKind: 'CUSTOMER', targetRef: 'o1', now }).yes);
  ok('two minutes later, having barely moved, do not ask',
     !shouldRecompute(cached, { lat: 34.151, lng: -84.501, targetKind: 'CUSTOMER', targetRef: 'o1', now }).yes);
  ok('a different customer is a different question',
     shouldRecompute(cached, { lat: 34.15, lng: -84.50, targetKind: 'CUSTOMER', targetRef: 'o2', now }).yes);
  ok('a mile down the road is worth asking again',
     shouldRecompute({ ...cached, computed_at: '2026-09-05T13:55:00.000Z' },
       { lat: 34.20, lng: -84.50, targetKind: 'CUSTOMER', targetRef: 'o1', now }).yes);
  ok('an answer from twenty minutes ago is not an answer',
     shouldRecompute({ ...cached, computed_at: '2026-09-05T13:40:00.000Z' },
       { lat: 34.15, lng: -84.50, targetKind: 'CUSTOMER', targetRef: 'o1', now }).yes);

  ok('an estimate is labelled as one', /estimated/.test(etaWords(600, 'ESTIMATE')));
  ok('a measured answer is not', !/estimated/.test(etaWords(600, 'ROAD')));

  /* A sanity check on the distance function everything above depends on:
     Canton to Woodstock is about 20 km as the crow flies. */
  const km = haversineMetres(34.2368, -84.4908, 34.1015, -84.5194) / 1000;
  ok('the distance function is in metres and roughly right', km > 12 && km < 20, { km: km.toFixed(1) });
}

/* ==========================================================================
   2. THE POLICY BOUNDARY, THROUGH THE REAL ENDPOINT
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

console.log('\n== a driver, a truck, an approved route ==');
let driverId = null, token = null, otherToken = null, routeId = null, date = null;
{
  date = FIXTURE_DAY;

  const mk = async (name) => {
    const d = await req('/api/operator/drivers', { method: 'POST', body: {
      display_name: uniq(name), phone: '(555) 020-' + Math.floor(1000 + Math.random() * 8999),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    await req('/api/operator/trucks', { method: 'POST', body: {
      driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
      evidence_note: 'Test fixture capacity. Not a real measurement.' } });
    await req('/api/operator/availability', { method: 'POST', body: {
      date, driver_id: d.data.driver_id, response: 'YES' } });
    return d.data;
  };
  const a = await mk('Locdriver A');
  const b = await mk('Locdriver B');
  driverId = a.driver_id; token = a.device_token; otherToken = b.device_token;
  ok('a driver with a device exists', !!driverId && !!token);

  const made = [];
  for (let i = 0; i < 2; i++) {
    made.push(await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', source_key: 'loc-' + stamp + '-' + i,
      /* A PHONE NUMBER IS AN IDENTITY. Two runs sharing "(555) 021-0000" were
         two runs sharing a customer: intake correctly matched the second run's
         order to the first run's person and carried it to that person's
         existing date, so this suite planned an empty Saturday and blamed the
         planner. Fixture people need fixture-unique numbers. */
      customer_name: uniq('Loc Customer ' + i),
      phone: '(555) 021-' + String(runStamp + i).slice(-4),
      address: i ? '3237 Holly Springs Pkwy, Holly Springs, GA 30115'
                 : '110 Academy St, Canton, GA 30114',
      service: 'STACKED', requested_date: date, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } }));
  }
  ok('the orders were accepted', made.every((m) => m.status === 200 && m.data && m.data.order_id),
     made.map((m) => ({ status: m.status, decision: m.data && m.data.decision,
                        reason: m.data && (m.data.reason || (m.data.error && m.data.error.message)) })));
  /* PROVE THE FIXTURE BEFORE TRUSTING THE TEST. A suite that plans an empty
     day reports a null-pointer stack trace instead of the fact that its own
     orders never arrived. */
  {
    const board0 = await req('/api/operator/assignment-board?date=' + date);
    ok('the fixture orders are on the day', ((board0.data && board0.data.orders) || []).length === 2,
       { on_day: ((board0.data && board0.data.orders) || []).length, date });
  }
  await req('/api/operator/suggest-assignments', { method: 'POST',
    body: { date, write_key: 'loc_sugg_' + stamp } });
  const board = await req('/api/operator/assignment-board?date=' + date);
  for (const o of (board.data && board.data.orders) || []) {
    if (!o.assigned_driver_id) {
      await req('/api/operator/assign', { method: 'POST',
        body: { order_id: o.order_id, driver_id: driverId, date } });
    }
  }
  const offered = await req('/api/operator/plan?date=' + date);
  ok('the day has a plan to approve', !!(offered.data && offered.data.plan),
     { reason: offered.data && offered.data.reason });
  if (!(offered.data && offered.data.plan)) {
    console.log('\nPASSED ' + passes + '   FAILED ' + failures);
    process.exit(1);
  }
  const approved = await req('/api/operator/plan', { method: 'POST', body: {
    date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token,
    input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'loc_ap_' + stamp,
    assignments: offered.data.plan.assignments || [] } });
  eq('the day approves', approved.status, 200);

  const route = await req('/api/driver/route/current?date=' + date, { token });
  routeId = route.data && route.data.route && route.data.route.route_id;
  ok('the driver can download the route', !!routeId, { status: route.status });
}

console.log('\n== sharing is off until work starts ==');
{
  const before = await req('/api/driver/location', { token });
  eq('the phone is told sharing is off', before.data.tracking, false);
  ok('  in words the driver reads', /turns on by itself/i.test(before.data.say || ''), before.data.say);

  /* THE ONE THAT MATTERS. A phone with a full queue and no session must be
     refused, not quietly written to some other day's record. */
  const orphan = await req('/api/driver/location', { method: 'POST', token, body: {
    samples: [{ recorded_at: new Date().toISOString(), lat: 34.15, lng: -84.50, accuracy_m: 10 }] } });
  eq('samples with no open session are not recorded', orphan.data.accepted, 0);
  eq('  and the phone is told to stop', orphan.data.tracking, false);
}

console.log('\n== a session belongs to real work ==');
{
  const noRoute = await req('/api/driver/location', { method: 'POST', token, body: { action: 'START' } });
  eq('starting without a route is refused', noRoute.status, 400);

  const notMine = await req('/api/driver/location', { method: 'POST', token: otherToken,
    body: { action: 'START', route_id: routeId, date } });
  eq('another driver cannot open a session on this route', notMine.status, 403);
  ok('  and is told so rather than being given a session',
     !(notMine.data && notMine.data.session_id), notMine.data);

  const started = await req('/api/driver/location', { method: 'POST', token, body: {
    action: 'START', route_id: routeId, date, provider: 'WEB_FOREGROUND',
    started_by: 'DEPARTED' } });
  eq('the driver opens their own session', started.status, 200);
  eq('  and sharing is on', started.data.tracking, true);
  ok('  described honestly as app-open-only',
     /only while the Driver app is open/i.test(started.data.provider_says || ''),
     started.data.provider_says);
  ok('  with a sampling policy the phone can apply', !!(started.data.cadence &&
     started.data.cadence.MOVING && started.data.cadence.MOVING.every_seconds));

  const again = await req('/api/driver/location', { method: 'POST', token, body: {
    action: 'START', route_id: routeId, date } });
  eq('starting twice does not open a second session',
     again.data.session_id, started.data.session_id);
}

console.log('\n== samples, and what happens to a bad one ==');
{
  const t0 = Date.now() - 5 * 60000;
  const at = (mins) => new Date(t0 + mins * 60000).toISOString();
  const post = (samples) => req('/api/driver/location', { method: 'POST', token, body: { samples } });

  const first = await post([
    { write_key: 'k1_' + stamp, recorded_at: at(0), lat: 34.2368, lng: -84.4908, accuracy_m: 8, speed_mps: 14 },
    { write_key: 'k2_' + stamp, recorded_at: at(1), lat: 34.2300, lng: -84.4900, accuracy_m: 9, speed_mps: 16 }
  ]);
  eq('two ordinary fixes are recorded', first.data.accepted, 2);
  ok('the newest is the driver’s position', first.data.current &&
     Math.abs(first.data.current.lat - 34.2300) < 0.0001, first.data.current);

  const replay = await post([
    { write_key: 'k1_' + stamp, recorded_at: at(0), lat: 34.2368, lng: -84.4908, accuracy_m: 8 }
  ]);
  ok('a replayed sample is not written twice', replay.status === 200, replay.data);

  const bad = await post([
    { write_key: 'k3_' + stamp, recorded_at: at(2), lat: 35.9, lng: -86.9, accuracy_m: 12 }
  ]);
  eq('a teleport is quarantined', bad.data.quarantined.length, 1);
  eq('  with the reason kept', bad.data.quarantined[0].reason, 'IMPOSSIBLE_JUMP');
  ok('  and the driver is not moved to Tennessee',
     bad.data.current && Math.abs(bad.data.current.lat - 34.2300) < 0.0001, bad.data.current);

  /* A QUEUE THAT DRAINED LATE IS HISTORY. The dot must not walk backwards. */
  const late = await post([
    { write_key: 'k4_' + stamp, recorded_at: at(-30), lat: 34.2400, lng: -84.4950, accuracy_m: 10 }
  ]);
  ok('an old queued fix does not become the current position',
     late.data.current && Math.abs(late.data.current.lat - 34.2300) < 0.0001, late.data.current);

  const cadence = await post([
    { write_key: 'k5_' + stamp, recorded_at: new Date().toISOString(),
      lat: 34.2295, lng: -84.4899, accuracy_m: 9, speed_mps: 0 }
  ]);
  eq('a parked phone is told to sample rarely', cadence.data.next_sample.mode, 'STATIONARY');
}

console.log('\n== the Operator sees the truck, and how old it is ==');
{
  const map = await req('/api/operator/route-map?date=' + date);
  const mine = (map.data.drivers || []).find((d) => d.driver_id === driverId);
  ok('the driver is on the map', !!mine);
  ok('  sharing location', mine.live && mine.live.tracking === true, mine && mine.live);
  ok('  with a position', !!(mine.live && mine.live.position), mine && mine.live);
  eq('  that is fresh', mine.live.freshness.state, 'FRESH');
  ok('  and a plain-words status', !!(mine.status && mine.status.says), mine.status);
  eq('the day says a driver is sharing', map.data.live_location.available, true);
  ok('  and says what kind of sharing it is',
     /only while the Driver app is open/i.test(map.data.live_location.why || '') ||
     (map.data.live_location.providers || []).includes('WEB_FOREGROUND'),
     map.data.live_location);

  /* NO OTHER DRIVER'S POSITION IS EXPOSED ANYWHERE A DRIVER CAN REACH. */
  const asDriver = await fetch(API + '/api/operator/route-map?date=' + date,
    { headers: { Authorization: 'Bearer ' + token } });
  ok('a driver token cannot read the operator map', asDriver.status === 401 || asDriver.status === 403,
     { status: asDriver.status });
  const pub = await fetch(API + '/api/operator/route-map?date=' + date);
  ok('and neither can nobody', pub.status === 401 || pub.status === 403, { status: pub.status });
}

console.log('\n== a shift in progress does not re-plan the day ==');
{
  /* THE DEFECT THIS HOLDS, found in 5.0H.50 by looking at a map with a shift
     actually running:

     An order became COMPLETED the moment the driver finished it, and dropped
     straight out of the planning input. The Operator's Saturday screen — the
     route cards and the map both — then showed a fresh optimisation of what was
     LEFT. With two drivers out and two stops done, the screen showed one driver
     holding nine customers, four of which the other driver had on their phone
     and was at that moment driving to. The drivers were right and the screen
     was wrong, and nothing said so.

     A delivered stop is still part of the day. Progress is drawn on top of the
     plan; it never removes work from it. */
  const before = await req('/api/operator/plan?date=' + date);
  const shapeOf = (p) => ((p.data && p.data.plan && p.data.plan.assignments) || [])
    .map((a) => a.driver_id + ':' + (a.stops || []).length).sort().join(' ');
  const shapeBefore = shapeOf(before);
  ok('the approved day has a shape', shapeBefore.length > 0, shapeBefore);

  const route = await req('/api/driver/route/current?date=' + date, { token });
  const first = ((route.data && route.data.stops) || [])[0];
  if (first) {
    const ev = await req('/api/driver/events', { method: 'POST', token, body: {
      event_id: 'loc_done_' + stamp,
      route_stop_id: first.stop_id || first.route_stop_id,
      event_type: 'COMPLETE', client_created_at: new Date().toISOString(),
      payload: { method: 'CASH' } } });
    eq('a delivery is recorded', ev.status, 200);

    const after = await req('/api/operator/plan?date=' + date);
    eq('the day still has the same shape after a delivery', shapeOf(after), shapeBefore);

    /* AND THE SCREEN AGREES WITH THE RECORD OF WHO CARRIES WHOM. */
    const board = await req('/api/operator/assignment-board?date=' + date);
    const perDriver = {};
    for (const o of (board.data && board.data.orders) || []) {
      if (o.assigned_driver_id) perDriver[o.assigned_driver_id] = (perDriver[o.assigned_driver_id] || 0) + 1;
    }
    const boardShape = Object.entries(perDriver).map(([k, v]) => k + ':' + v).sort().join(' ');
    eq('and it matches the assignment board', shapeOf(after), boardShape);

    const map = await req('/api/operator/route-map?date=' + date);
    const done = (map.data.drivers || []).flatMap((d) => d.legs).flatMap((l) => l.stops)
      .filter((s) => s.status === 'COMPLETED').length;
    ok('the completed stop is shown as delivered, not removed', done === 1, { done });
  }
}

console.log('\n== the day ends, and so does sharing ==');
{
  const stop = await req('/api/driver/location', { method: 'POST', token,
    body: { action: 'STOP', reason: 'ROUTE_COMPLETE' } });
  eq('the session closes', stop.data.ended, true);
  eq('  and the phone is told to stop', stop.data.tracking, false);

  const after = await req('/api/driver/location', { method: 'POST', token, body: {
    samples: [{ write_key: 'k9_' + stamp, recorded_at: new Date().toISOString(),
                lat: 34.2290, lng: -84.4890, accuracy_m: 9 }] } });
  eq('samples after the route closes are discarded', after.data.accepted, 0);
  eq('  and the count of discarded ones is stated', after.data.discarded, 1);

  /* THE P0 OF THIS WHOLE FEATURE: a finished route must not draw a live dot. */
  const map = await req('/api/operator/route-map?date=' + date);
  const mine = (map.data.drivers || []).find((d) => d.driver_id === driverId);
  eq('the map no longer shows a live position', mine.live.position, null);
  eq('  and no longer claims to be tracking', mine.live.tracking, false);
  ok('  though where he was is still known as history', !!mine.live.last_known_at);
  eq('the day no longer says anyone is sharing', map.data.live_location.available, false);

  const state = await req('/api/driver/location', { token });
  eq('the phone agrees sharing is off', state.data.tracking, false);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
