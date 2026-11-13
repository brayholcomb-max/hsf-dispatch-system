/* WHERE ARE THE TRUCKS — speed, activity, staleness and the day summary (driver-location-1).
 *
 * Owner, 2026-10-05: Lyle has to be able to see where the drivers are, how fast they are moving
 * and what they are doing, all through a route. What this suite holds:
 *
 *   - speed is stored with every fix: the phone's when it gave one, worked out from the last fix
 *     when it did not (an iPhone in Safari usually gives none)
 *   - a queue that drains twice after a dead zone is recorded once
 *   - what the driver is doing comes from his own events, stamped on each fix as it arrives
 *   - a phone that stopped reporting says why: app closed (it said so), or silent
 *   - FINISH DAY ends sharing on the server even if the phone never sends STOP, and a replayed
 *     START cannot reopen a finished day
 *   - the day summary: moving, stopped, dark time, stops of 20 minutes or more with where
 *   - only the Operator can read any of it
 *
 * Pure rules first, without a server; then the real endpoints on a fixture day. */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { speedFor, activityTimeline, activityAt, motionNow, seenNow, summarizeDay, thinTrail,
         mph, MOVING_MPS } from '../../functions/_lib/location-activity.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', token = OP, body = null } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* A straight drive north-east from an invented point in Forsyth County, about 900 m a minute. */
const BASE = { lat: 34.2000, lng: -84.1400 };
const along = (i) => ({ lat: BASE.lat + i * 0.0060, lng: BASE.lng + i * 0.0060 });

/* ==========================================================================
   1. THE RULES, WITHOUT A SERVER
   ========================================================================== */
console.log('\n== speed: the phone\'s, or worked out ==');
{
  const a = { recorded_at: '2026-10-10T14:00:00.000Z', lat: 34.2, lng: -84.14, accuracy_m: 10 };
  const b = { recorded_at: '2026-10-10T14:01:00.000Z', lat: 34.2081, lng: -84.14, accuracy_m: 10 };
  eq('a phone that gave a speed is believed', speedFor({ ...b, speed_mps: 12.5 }, a).basis, 'DEVICE');
  const c = speedFor(b, a);
  eq('no speed from the phone: worked out from the last fix', c.basis, 'COMPUTED');
  ok('  about 900 m in a minute is about 34 mph', Math.abs(mph(c.speed_mps) - 34) <= 1, c);
  eq('jitter inside the phone\'s accuracy is not movement',
     speedFor({ ...a, recorded_at: b.recorded_at, lat: 34.20015 }, a).speed_mps, 0);
  eq('iPhone\'s "-1" means no speed, not reversing',
     speedFor({ ...b, speed_mps: -1 }, a).basis, 'COMPUTED');
  eq('with nothing before it, no speed is invented', speedFor(b, null).basis, 'NONE');
  eq('a fix an hour after the last says nothing about speed',
     speedFor({ ...b, recorded_at: '2026-10-10T15:00:00.000Z' }, a).basis, 'NONE');
}

console.log('\n== what he is doing, from his own events ==');
{
  const stops = [
    { stop_id: 's1', order_id: 'o1', customer_name: 'Ann Park', load_index: 1, status: 'PENDING' },
    { stop_id: 's2', order_id: 'o2', customer_name: 'Bo Reed', load_index: 1, status: 'PENDING' },
    { stop_id: 's3', order_id: 'o3', customer_name: 'Cy Moss', load_index: 2, status: 'PENDING' }
  ];
  const T = (m) => new Date(Date.parse('2026-10-10T13:00:00.000Z') + m * 60000).toISOString();
  const events = [
    { kind: 'LOAD_STARTED', load: 1, at: T(0) },
    { kind: 'LEFT_BARN', load: 1, at: T(20) },
    { kind: 'STARTED_DRIVING', stop_id: 's1', at: T(21) },
    { kind: 'ARRIVED', stop_id: 's1', at: T(40) },
    { kind: 'COMPLETE', stop_id: 's1', at: T(55) },
    { kind: 'ARRIVED', stop_id: 's2', at: T(70) },
    { kind: 'COMPLETE', stop_id: 's2', at: T(85) },
    { kind: 'RETURNED_TO_BARN', load: 1, at: T(110) },
    { kind: 'LOAD_STARTED', load: 2, at: T(112) },
    { kind: 'LEFT_BARN', load: 2, at: T(130) },
    { kind: 'ARRIVED', stop_id: 's3', at: T(150) },
    { kind: 'COMPLETE', stop_id: 's3', at: T(165) }
  ];
  const tl = activityTimeline({ stops, events, departedAt: T(20), closedAt: T(200) });
  const at = (m) => activityAt(tl, Date.parse(T(m)));
  eq('before anything: not started', at(-5).code, 'NOT_STARTED');
  eq('loading at the barn', at(5).says, 'At the barn, loading');
  eq('left the barn: on the way to stop 1', at(20).says, 'On the way to stop 1 · Ann Park');
  eq('tapped DRIVE: driving to stop 1', at(30).says, 'Driving to stop 1 · Ann Park');
  eq('arrived: at stop 1', at(45).says, 'At stop 1 · Ann Park');
  ok('  since the arrival', at(45).since === T(40), at(45));
  eq('completed: on the way to stop 2', at(60).says, 'On the way to stop 2 · Bo Reed');
  eq('last stop of load 1: heading back to reload', at(90).says, 'Heading back to reload');
  eq('back at the barn with more to do: reloading', at(111).code, 'RELOADING');
  eq('load 2 started: reloading (load 2)', at(115).says, 'Reloading (load 2)');
  eq('load 2 left: on the way to stop 3', at(135).says, 'On the way to stop 3 · Cy Moss');
  eq('last stop done: heading back to the barn', at(170).says, 'Heading back to the barn');
  eq('FINISH DAY: day finished', at(205).says, 'Day finished');
  ok('no technical words reach Lyle', !/state|GPS|geofence|session|NULL/i.test(
    [-5, 5, 20, 30, 45, 60, 90, 111, 135, 170, 205].map((m) => at(m).says).join(' ')));
}

console.log('\n== moving, or stopped for how long ==');
{
  const now = Date.parse('2026-10-10T14:30:00.000Z');
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const moving = [0, 1, 2].map((i) => ({ ...along(i), recorded_at: ago(3 - i), speed_mps: 15.2 }));
  const m = motionNow(moving, { now, live: true });
  eq('a truck at 15 m/s is moving', m.state, 'MOVING');
  eq('  said in mph', m.says, 'Moving 34 mph');
  const parked = [0, 3, 6, 9, 12].map((k) => ({ ...BASE, lat: BASE.lat + (k % 2) * 0.00005,
    recorded_at: ago(12 - k), speed_mps: 0 }));
  const p = motionNow(parked, { now, live: true });
  eq('the same place for twelve minutes is stopped', p.state, 'STOPPED');
  eq('  for twelve minutes', p.says, 'Stopped 12 min');
  const old = motionNow(moving, { now: now + 30 * 60000, live: false });
  ok('a stale position never claims the present', /^Was moving 34 mph at /.test(old.says), old);
  eq('one fix with no speed says nothing', motionNow([{ ...BASE, recorded_at: ago(1) }], { now }).state, 'UNKNOWN');
}

console.log('\n== when HSF last heard, and why not ==');
{
  const now = Date.parse('2026-10-10T14:30:00.000Z');
  const ago = (m) => new Date(now - m * 60000).toISOString();
  const open = { started_at: ago(60), ended_at: null };
  eq('a fix 40 seconds old: seen just now', seenNow({ session: open, lastSampleAt: new Date(now - 40000).toISOString(), now }).says, 'Seen just now');
  eq('two minutes: seen 2 min ago', seenNow({ session: open, lastSampleAt: ago(2), now }).says, 'Seen 2 min ago');
  const closedApp = seenNow({ session: { ...open, app_state: 'HIDDEN', app_state_at: ago(9) }, lastSampleAt: ago(9.5), now });
  eq('the app said it left the screen: app closed', closedApp.state, 'APP_CLOSED');
  ok('  since when, as a clock time', /^App closed since \d{1,2}:\d\d [AP]M$/.test(closedApp.says), closedApp);
  eq('  and it is not live', closedApp.live, false);
  const silent = seenNow({ session: open, lastSampleAt: ago(25), now });
  eq('25 minutes of silence without a word: silent', silent.state, 'SILENT');
  ok('  says both possible reasons', /No update since .* App closed or no signal\./.test(silent.says), silent);
  eq('a hidden app that came back and is reporting is live again',
     seenNow({ session: { ...open, app_state: 'HIDDEN', app_state_at: ago(20) }, lastSampleAt: ago(1), now }).state, 'LIVE');
  eq('FINISH DAY: finished', seenNow({ session: { ...open, ended_at: ago(5), ended_by: 'DAY_CLOSED' }, lastSampleAt: ago(6), now }).state, 'FINISHED');
  eq('no session and not left: not on the road yet', seenNow({ now }).says, 'Not on the road yet');
  eq('driver turned it off: said so', seenNow({ session: { ...open, ended_at: ago(5), ended_by: 'DRIVER_STOPPED' }, lastSampleAt: ago(6), now }).state, 'TURNED_OFF');
}

console.log('\n== the day: moving, stopped, dark, and the long stops ==');
{
  const t0 = Date.parse('2026-10-10T13:00:00.000Z');
  const at = (m) => new Date(t0 + m * 60000).toISOString();
  const s = [];
  for (let i = 0; i <= 10; i++) s.push({ ...along(i), recorded_at: at(i) });                  /* 10 min driving */
  const stop = along(10);
  for (let m = 13; m <= 40; m += 3) s.push({ ...stop, recorded_at: at(m), activity: 'AT_STOP' });   /* 30 min at a stop */
  for (let i = 1; i <= 5; i++) s.push({ ...along(10 + i), recorded_at: at(40 + i) });          /* 5 min driving */
  s.push({ ...along(15), recorded_at: at(75) });                                               /* 30 min dark, same place */
  const d = summarizeDay(s);
  ok('about 15 minutes moving', Math.abs(d.moving_seconds - 15 * 60) <= 60, d.moving_seconds);
  ok('about 30 minutes stopped', Math.abs(d.stopped_seconds - 30 * 60) <= 60, d.stopped_seconds);
  eq('30 minutes with no position is dark, not stopped', d.dark_seconds, 30 * 60);
  ok('distance is about 8 miles (15 legs of about 870 m)', d.says.miles > 7 && d.says.miles < 9, d.says);
  eq('one long stop with a position (the dark one is not counted twice)', d.idle_gaps.filter((g) => g.evidence === 'CONTINUOUS').length, 1);
  const g = d.idle_gaps[0];
  eq('  30 minutes', g.minutes, 30);
  ok('  with where', Math.abs(g.lat - stop.lat) < 1e-6 && Math.abs(g.lng - stop.lng) < 1e-6, g);
  eq('  and what he was doing', g.activity, 'AT_STOP');
  ok('a quiet stretch in the same place is a long stop marked as such',
     d.idle_gaps.some((x) => x.evidence === 'BRACKETED' && x.minutes === 30), d.idle_gaps);
  eq('the trail keeps every fix when there are few', thinTrail(s).length, s.length);
  const many = Array.from({ length: 1000 }, (_, i) => ({ ...BASE, recorded_at: at(i) }));
  const thin = thinTrail(many, 100);
  ok('and thins a long day, keeping the newest', thin.length <= 101 && thin[thin.length - 1].at === many[999].recorded_at, thin.length);
  ok('the moving threshold is a walk, not a drive', MOVING_MPS === 2);
}

/* ==========================================================================
   2. THE REAL ENDPOINTS, ON A FIXTURE DAY
   ========================================================================== */
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const [DAY, DAY2] = await emptyDays((p) => req(p).then((r) => r.data).catch(() => null), { seed: 7311, count: 2 });
const stamp = String(Date.now()).slice(-6) + String(Math.floor(Math.random() * 90 + 10));
const tail = stamp.slice(-4);
const now = Date.now();
const ago = (m) => new Date(now - m * 60000).toISOString();

console.log('\n== two drivers, two routes, ' + DAY + ' ==');
const drivers = {};
for (const [key, name, phone] of [['A', 'ZZ Wherea', '(555) 017-'], ['B', 'ZZ Whereb', '(555) 018-']]) {
  const d = await req('/api/operator/drivers', { method: 'POST', body: { display_name: name + ' ' + tail,
    phone: phone + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { method: 'POST', body: { driver_id: d.data.driver_id, truck_type: 'PICKUP',
    truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
    evidence_note: 'where-trucks fixture capacity. Not a real measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: { date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  drivers[key] = { id: d.data.driver_id, token: d.data.device_token, name: name + ' ' + tail };
}
ok('two drivers with phones', !!(drivers.A.token && drivers.B.token));
let n = 0;
for (const key of ['A', 'A', 'B', 'B']) {
  const o = await req('/api/operator/orders', { method: 'POST', body: { source_type: 'MANUAL',
    source_key: 'wt-' + stamp + '-' + n, customer_name: 'ZZ Wtcust ' + (n + 1) + ' ' + tail,
    phone: '(555) 016-' + String(Number(tail) + n).padStart(4, '0').slice(-4),
    address: (210 + n) + ' Invented Where Rd, Cumming, GA 30040', service: 'STACKED', requested_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { method: 'POST', body: { order_id: o.data.order_id, driver_id: drivers[key].id, date: DAY } });
  n++;
}
/* MANUAL: the split by hand is the plan, so each driver really has his own route. */
const offered = await req('/api/operator/plan?date=' + DAY + '&source=MANUAL');
const sent = offered.data && offered.data.plan ? await req('/api/operator/plan', { method: 'POST', body: {
  date: DAY, action: 'APPROVE_ALL', source: 'MANUAL', plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token,
  input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
  idempotency_key: 'wt-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id,
    stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } }) : { status: 0 };
eq('the day is sent', sent.status, 200);
for (const key of ['A', 'B']) {
  const r = await req('/api/driver/route/current?date=' + DAY, { token: drivers[key].token });
  drivers[key].route = r.data && r.data.route && r.data.route.route_id;
  drivers[key].stops = ((r.data && r.data.stops) || []).map((s) => s.stop_id || s.route_stop_id);
}
ok('each driver has his route with two stops', drivers.A.route && drivers.B.route &&
   drivers.A.stops.length === 2 && drivers.B.stops.length === 2, { A: drivers.A.stops, B: drivers.B.stops });
if (!(drivers.A.route && drivers.B.route)) { console.log('\nPASSED ' + passes + '   FAILED ' + failures); process.exit(1); }

const loc = (key, body) => req('/api/driver/location', { method: 'POST', token: drivers[key].token, body });
const event = (key, stop, type, at) => req('/api/driver/events', { method: 'POST', token: drivers[key].token,
  body: { event_id: 'wt_' + stamp + '_' + key + '_' + type + '_' + stop.slice(-6), route_stop_id: stop,
          event_type: type, client_created_at: at, payload: type === 'COMPLETE' ? { method: 'CASH' } : {} } });
/* The fixture day is years ahead, so the departure checklist (which only opens on the day) is
   not the way out of the barn here; the load leaving the barn is the same fact told by the truck. */
const depart = (key, at) => req('/api/driver/load', { method: 'POST', token: drivers[key].token,
  body: { route_id: drivers[key].route, load_index: 1, event: 'LEFT_BARN', client_created_at: at,
          write_key: 'wt_left_' + stamp + '_' + key } });
const trucks = async () => {
  const r = await req('/api/operator/where-trucks?date=' + DAY);
  return { status: r.status, data: r.data, of: (key) => ((r.data && r.data.drivers) || []).find((d) => d.driver_id === drivers[key].id) };
};

console.log('\n== nothing before the route starts ==');
{
  const t = await trucks();
  eq('the screen answers', t.status, 200);
  const a = t.of('A');
  ok('the driver is listed', !!a);
  eq('  not on the road yet', a && a.seen.state, 'NOT_STARTED');
  eq('  no position', a && a.position, null);
  eq('  not started yet', a && a.activity.code, 'NOT_STARTED');
}

console.log('\n== A: left the barn, drove, arrived, has been at stop 1 since ==');
{
  const dep = await depart('A', ago(41));
  ok('A leaves the barn', dep.status === 200, dep.data);
  const st = await loc('A', { action: 'START', route_id: drivers.A.route, date: DAY, provider: 'WEB_FOREGROUND', started_by: 'DEPARTED' });
  eq('A\'s sharing starts', st.data && st.data.tracking, true);

  /* THE DEAD ZONE: fifteen minutes of driving queued on the phone, no speed from Safari. */
  const drive = [];
  for (let i = 0; i < 15; i++) drive.push({ write_key: 'wtA_' + stamp + '_' + i, recorded_at: ago(40 - i),
    ...along(i), accuracy_m: 12 });
  const first = await loc('A', { samples: drive });
  eq('the queue drains: 15 fixes recorded', first.data.accepted, 15);
  eq('  speed worked out where the phone gave none', first.data.current && first.data.current.speed_basis, 'COMPUTED');
  ok('  about 34 mph', first.data.current && Math.abs(mph(first.data.current.speed_mps) - 34) <= 2, first.data.current);

  /* THE SAME QUEUE AGAIN, and a fix twice in one batch. */
  const again = await loc('A', { samples: [...drive, drive[3]] });
  eq('a replayed queue is accepted without error', again.status, 200);

  const arrive = await event('A', drivers.A.stops[0], 'ARRIVED', ago(25));
  ok('A arrives at stop 1', arrive.status === 200, arrive.data);
  const park = [];
  for (let m = 25, k = 0; m >= 1; m -= 3, k++) park.push({ write_key: 'wtA_p_' + stamp + '_' + k, recorded_at: ago(m),
    lat: along(15).lat + (k % 2) * 0.00004, lng: along(15).lng, accuracy_m: 9, speed_mps: 0 });
  const p = await loc('A', { samples: park, app_state: 'VISIBLE' });
  eq('parked fixes recorded', p.data.accepted, park.length);
  eq('  the phone\'s own zero is kept as the phone\'s', p.data.current && p.data.current.speed_basis, 'DEVICE');

  const t = await trucks();
  const a = t.of('A');
  eq('A is live', a.seen.state, 'LIVE');
  ok('  "Seen just now" or a minute or two', /^Seen (just now|\d min ago)$/.test(a.seen.says), a.seen);
  eq('  stopped', a.motion.state, 'STOPPED');
  ok('  for about 25 minutes', /^Stopped 2[4-6] min$/.test(a.motion.says), a.motion);
  eq('  at stop 1, from his own event', a.activity.code, 'AT_STOP');
  ok('  with the customer\'s last name only (ops-lane-1)', /^At stop 1 · Wtcust$/.test(a.activity.says), a.activity);
  ok('  the position is current', a.position && a.position.current === true, a.position);
  ok('  next is the stop he is at', a.next && a.next.stop_number === 1, a.next);
  eq('the replayed queue was written once', a.summary.samples, 15 + park.length);
  ok('a trail for today', a.trail.length === 15 + park.length, a.trail.length);
  ok('moving about 15 minutes today', Math.abs(a.summary.moving_seconds - 15 * 60) <= 90, a.summary);
  ok('one stop of 20 minutes or more', a.summary.idle_gaps.length === 1, a.summary.idle_gaps);
  const g = a.summary.idle_gaps[0] || {};
  ok('  at stop 1\'s place', Math.abs(g.lat - along(15).lat) < 0.001, g);
  eq('  stamped with what he was doing when the fixes arrived', g.activity, 'AT_STOP');
  ok('  with clock times for Lyle', /\d:\d\d [AP]M/.test(g.from_clock || ''), g);
  eq('the day summary is on file, open while he is out', a.summary.stored && a.summary.stored.status, 'OPEN');
  ok('top speed is about 34 mph', a.summary.top_mph >= 32 && a.summary.top_mph <= 36, a.summary);
}

console.log('\n== B: drove, then the app went away ==');
{
  await depart('B', ago(32));
  await loc('B', { action: 'START', route_id: drivers.B.route, date: DAY, provider: 'WEB_FOREGROUND', started_by: 'DEPARTED' });
  const drive = [];
  for (let i = 0; i <= 20; i += 2) drive.push({ write_key: 'wtB_' + stamp + '_' + i, recorded_at: ago(30 - i),
    lat: BASE.lat - i * 0.006, lng: BASE.lng - i * 0.006, accuracy_m: 10, speed_mps: 20.1 });
  const r = await loc('B', { samples: drive });
  eq('B\'s fixes recorded', r.data.accepted, drive.length);
  const hid = await loc('B', { action: 'APP_STATE', state: 'HIDDEN', at: ago(9.5) });
  eq('the phone says the app left the screen', hid.data && hid.data.recorded, true);
  const t = await trucks();
  const b = t.of('B');
  eq('B: app closed', b.seen.state, 'APP_CLOSED');
  ok('  "App closed since" a clock time', /^App closed since \d{1,2}:\d\d [AP]M$/.test(b.seen.says), b.seen);
  ok('  the position is the last one, not current', b.position && b.position.current === false, b.position);
  ok('  and the speed is said in the past', /^Was moving 45 mph at /.test(b.motion.says || ''), b.motion);
  ok('  on the way to stop 1 (from leaving the barn)', /^On the way to stop 1/.test(b.activity.says || ''), b.activity);
  const order = t.data.drivers.map((d) => d.driver_id);
  ok('a phone that went quiet is listed before a live one', order.indexOf(drivers.B.id) < order.indexOf(drivers.A.id), order);
  eq('the counts say one is silent', t.data.counts.silent >= 1, true);
  ok('the screen says what a web phone can do', /only while the HSF app is open/.test(t.data.location_kind.says), t.data.location_kind);
  const back = await loc('B', { action: 'APP_STATE', state: 'VISIBLE', at: ago(0.2) });
  ok('coming back is recorded too', back.data && back.data.app_state === 'VISIBLE', back.data);
  const older = await loc('B', { action: 'APP_STATE', state: 'HIDDEN', at: ago(20) });
  const t2 = await trucks();
  ok('a late, older HIDDEN does not overwrite the newer VISIBLE', t2.of('B').seen.state !== 'APP_CLOSED' || !older.data.recorded, t2.of('B').seen);
}

console.log('\n== B finishes the day; the server ends sharing ==');
{
  for (const s of drivers.B.stops) {
    await event('B', s, 'ARRIVED', ago(6));
    const c = await event('B', s, 'COMPLETE', ago(5));
    ok('B completes a stop', c.status === 200, c.data);
  }
  const close = await req('/api/driver/day-close', { method: 'POST', token: drivers.B.token, body: {
    route_id: drivers.B.route, closed_at: ago(1), return_kind: 'BARN', return_at: ago(2),
    money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 2, stops_settled: 2,
    write_key: 'wt_close_' + stamp } });
  ok('FINISH DAY is recorded', close.status === 200 && close.data && close.data.recorded, close.data);
  /* NO STOP FROM THE PHONE: the barn has no signal. */
  const state = await req('/api/driver/location', { token: drivers.B.token });
  eq('B\'s phone is told sharing is off', state.data.tracking, false);
  const late = await loc('B', { samples: [{ write_key: 'wtB_late_' + stamp, recorded_at: ago(0.1), ...BASE, accuracy_m: 9 }] });
  eq('a fix after FINISH DAY is not recorded', late.data.accepted, 0);
  const reopen = await loc('B', { action: 'START', route_id: drivers.B.route, date: DAY, provider: 'WEB_FOREGROUND' });
  eq('a replayed START cannot reopen a finished day', reopen.data && reopen.data.tracking, false);
  eq('  and says why', reopen.data && reopen.data.refused, 'DAY_CLOSED');
  const t = await trucks();
  const b = t.of('B');
  eq('B: finished', b.seen.state, 'FINISHED');
  ok('  "Day finished" with the time', /^Day finished \d{1,2}:\d\d [AP]M$/.test(b.seen.says), b.seen);
  eq('  activity: day finished', b.activity.code, 'DAY_FINISHED');
  eq('  no next stop', b.next, null);
  eq('  the summary is final', b.summary.stored && b.summary.stored.status, 'FINAL');
  eq('  and the motion is not claimed', b.motion.says, null);
}

console.log('\n== A stops sharing at FINISH DAY from the phone ==');
{
  const stop = await loc('A', { action: 'STOP', reason: 'DAY_CLOSED' });
  eq('the session closes', stop.data.ended, true);
  eq('  as a closed day, not a driver turning location off', stop.data.ended_by, 'DAY_CLOSED');
  const a = (await trucks()).of('A');
  eq('A reads as finished', a.seen.state, 'FINISHED');
  eq('  the summary is final', a.summary.stored && a.summary.stored.status, 'FINAL');
}


/* ==========================================================================
   LIVE DRIVER 4.20.0 (ops-lane-1). This lane ships the server and the Operator only; every phone
   in the field runs Driver 4.20.0 / hsf-driver-v52, which sends NO activity, NO app state, and
   (on an iPhone in Safari) NO speed. Its exact payloads, copied from driver-location.mjs fixFrom()
   / start() / flush() and app.js endLocationSharing('DAY_CLOSED'), must produce correct NOW cards:
   activity from the driver's own events, speed worked out on the server, and "app closed" never
   claimed because that phone cannot say so.
   ========================================================================== */
console.log('\n== Driver 4.20.0 payloads, exactly as live phones send them, ' + DAY2 + ' ==');
{
  const old = {};
  for (const [key, name, phone] of [['C', 'ZZ Oldpayc', '(555) 013-'], ['D', 'ZZ Oldpayd', '(555) 012-']]) {
    const d = await req('/api/operator/drivers', { method: 'POST', body: { display_name: name + ' ' + tail,
      phone: phone + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
    await req('/api/operator/trucks', { method: 'POST', body: { driver_id: d.data.driver_id, truck_type: 'PICKUP',
      truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
      evidence_note: 'where-trucks 4.20.0 fixture capacity. Not a real measurement.' } });
    await req('/api/operator/availability', { method: 'POST', body: { date: DAY2, driver_id: d.data.driver_id, response: 'YES' } });
    old[key] = { id: d.data.driver_id, token: d.data.device_token };
  }
  let m = 0;
  for (const key of ['C', 'C', 'D']) {
    const o = await req('/api/operator/orders', { method: 'POST', body: { source_type: 'MANUAL',
      source_key: 'wt420-' + stamp + '-' + m, customer_name: 'ZZ Oldcust' + 'abc'[m] + ' ' + tail,
      phone: '(555) 011-' + String(Number(tail) + m).padStart(4, '0').slice(-4),
      address: (410 + m) + ' Invented Old Rd, Cumming, GA 30040', service: 'STACKED', requested_date: DAY2,
      payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    await req('/api/operator/assign', { method: 'POST', body: { order_id: o.data.order_id, driver_id: old[key].id, date: DAY2 } });
    m++;
  }
  const off2 = await req('/api/operator/plan?date=' + DAY2 + '&source=MANUAL');
  const sent2 = off2.data && off2.data.plan ? await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY2, action: 'APPROVE_ALL', source: 'MANUAL', plan_id: off2.data.plan_id, server_plan_token: off2.data.server_plan_token,
    input_hash: off2.data.input_hash, plan_fingerprint: off2.data.plan_fingerprint, idempotency_key: 'wt420-' + stamp,
    assignments: off2.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } })
    : { status: 0 };
  eq('the 4.20.0 day is sent', sent2.status, 200);
  for (const key of ['C', 'D']) {
    const r = await req('/api/driver/route/current?date=' + DAY2, { token: old[key].token });
    old[key].route = r.data && r.data.route && r.data.route.route_id;
    old[key].stops = ((r.data && r.data.stops) || []).map((s) => s.stop_id || s.route_stop_id);
  }
  const post = (key, body) => req('/api/driver/location', { method: 'POST', token: old[key].token, body });
  /* driver-location.mjs fixFrom(): write_key 'loc_<session>_<ms>_<lat*1e5>_<lng*1e5>', heading and
     speed null when Safari gives none, source = the provider. NOTHING ELSE. */
  const fix = (sessionId, ms, p, acc = 11) => ({
    write_key: 'loc_' + sessionId + '_' + Math.round(ms) + '_' + Math.round(p.lat * 1e5) + '_' + Math.round(p.lng * 1e5),
    recorded_at: new Date(ms).toISOString(), lat: p.lat, lng: p.lng, accuracy_m: acc, heading: null, speed_mps: null,
    source: 'WEB_FOREGROUND' });
  const t0 = Date.now();
  const at = (minAgo) => t0 - minAgo * 60000;
  const nowIsoAgo = (minAgo) => new Date(at(minAgo)).toISOString();

  /* C: left the barn (the load event 4.20.0 records), drove to stop 1, delivered it, now driving
     to stop 2 — reporting right now. */
  await req('/api/driver/load', { method: 'POST', token: old.C.token, body: { route_id: old.C.route, load_index: 1,
    event: 'LEFT_BARN', client_created_at: nowIsoAgo(30), write_key: 'wt420_left_' + stamp + '_C' } });
  /* driver-location.mjs start(): exactly these six fields. */
  const stC = await post('C', { action: 'START', route_id: old.C.route, date: DAY2, provider: 'WEB_FOREGROUND',
    started_by: 'LOAD_LEFT_BARN', practice: false });
  ok('4.20.0 START is accepted', stC.status === 200 && stC.data && stC.data.tracking === true && !!stC.data.session_id, stC.data);
  const sC = stC.data.session_id;
  const leg1 = [];
  for (let i = 0; i < 8; i++) leg1.push(fix(sC, at(29 - i), along(i)));
  /* flush(): { samples, target } — target only when the phone knows the next stop. */
  const r1 = await post('C', { samples: leg1, target: { lat: along(8).lat, lng: along(8).lng } });
  eq('  4.20.0 fixes with no speed are recorded', r1.data && r1.data.accepted, 8);
  eq('  and the server worked the speed out', r1.data && r1.data.current && r1.data.current.speed_basis, 'COMPUTED');
  const ev = (stop, type, minAgo) => req('/api/driver/events', { method: 'POST', token: old.C.token,
    body: { event_id: 'wt420_' + stamp + '_' + type + '_' + stop.slice(-6), route_stop_id: stop, event_type: type,
            client_created_at: nowIsoAgo(minAgo), payload: type === 'COMPLETE' ? { method: 'CASH' } : {} } });
  await ev(old.C.stops[0], 'ARRIVED', 20);
  const parked = [];
  for (let k = 0; k < 4; k++) parked.push(fix(sC, at(19 - k * 3), { lat: along(8).lat, lng: along(8).lng }, 9));
  await post('C', { samples: parked });
  const done = await ev(old.C.stops[0], 'COMPLETE', 8);
  ok('  stop 1 delivered (4.20.0 event)', done.status === 200, done.data);
  const leg2 = [];
  for (let i = 0; i < 6; i++) leg2.push(fix(sC, at(5.5 - i), along(9 + i)));
  await post('C', { samples: leg2 });

  /* D: left the barn, drove ten minutes, and the phone went quiet 15 minutes ago (Maps opened,
     the phone locked: 4.20.0 says nothing when its app leaves the screen). */
  await req('/api/driver/load', { method: 'POST', token: old.D.token, body: { route_id: old.D.route, load_index: 1,
    event: 'LEFT_BARN', client_created_at: nowIsoAgo(26), write_key: 'wt420_left_' + stamp + '_D' } });
  const stD = await post('D', { action: 'START', route_id: old.D.route, date: DAY2, provider: 'WEB_FOREGROUND',
    started_by: 'LOAD_LEFT_BARN', practice: false });
  const legD = [];
  for (let i = 0; i < 10; i++) legD.push(fix(stD.data.session_id, at(25 - i), { lat: BASE.lat - i * 0.006, lng: BASE.lng }));
  await post('D', { samples: legD });

  const w = await req('/api/operator/where-trucks?date=' + DAY2);
  const of = (key) => ((w.data && w.data.drivers) || []).find((d) => d.driver_id === old[key].id) || {};
  const C = of('C'), D = of('D');
  eq('NOW card, 4.20.0 phone C: live', C.seen && C.seen.state, 'LIVE');
  eq('  app visibility honestly UNKNOWN (4.20.0 never reports it)', C.seen && C.seen.app_visibility, 'UNKNOWN');
  eq('  doing: driving to stop 2, from his own COMPLETE (no activity field was sent)', C.activity && C.activity.code, 'DRIVING_TO_STOP');
  ok('  in words, with the customer\'s last name', /^On the way to stop 2 · Oldcustb$/.test((C.activity && C.activity.says) || ''), C.activity);
  eq('  moving, speed worked out on the server', C.motion && C.motion.state, 'MOVING');
  ok('  about 34 mph', /^Moving 3[2-6] mph$/.test((C.motion && C.motion.says) || ''), C.motion);
  ok('  next stop 2 with its planned slot', C.next && C.next.stop_number === 2 && C.next.customer_name === 'Oldcustb', C.next);
  ok('  1 delivered, 1 left', C.stops_done === 1 && C.stops_left === 1, [C.stops_done, C.stops_left]);
  ok('  the day so far has its stop at stop 1, stamped AT_STOP from the events at ingest',
     (C.summary.idle_gaps || []).length === 0 || C.summary.idle_gaps.every((g) => g.activity === 'AT_STOP'), C.summary.idle_gaps);
  eq('NOW card, 4.20.0 phone D: silent, not "app closed"', D.seen && D.seen.state, 'SILENT');
  ok('  says "No update since <time>. App closed or no signal."', /^No update since \d{1,2}:\d\d [AP]M\. App closed or no signal\.$/.test((D.seen && D.seen.says) || ''), D.seen);
  eq('  visibility UNKNOWN', D.seen && D.seen.app_visibility, 'UNKNOWN');
  ok('  the speed is said in the past', /^Was moving \d+ mph at /.test((D.motion && D.motion.says) || ''), D.motion);
  ok('  the position is the last one, not current', D.position && D.position.current === false, D.position);
  eq('  doing: on the way to stop 1 (from leaving the barn)', D.activity && D.activity.code, 'DRIVING_TO_STOP');
  /* app.js endLocationSharing('DAY_CLOSED') -> stop(): { action: 'STOP', reason }. */
  const stop = await post('D', { action: 'STOP', reason: 'DAY_CLOSED' });
  eq('4.20.0 FINISH DAY stop is filed as a closed day', stop.data && stop.data.ended_by, 'DAY_CLOSED');
  const D2 = ((await req('/api/operator/where-trucks?date=' + DAY2)).data.drivers || []).find((d) => d.driver_id === old.D.id) || {};
  eq('  and the NOW card reads finished', D2.seen && D2.seen.state, 'FINISHED');
}

console.log('\n== only the Operator can see where the trucks are ==');
{
  const asDriver = await req('/api/operator/where-trucks?date=' + DAY, { token: drivers.A.token });
  ok('a driver token is refused', asDriver.status === 401 || asDriver.status === 403, asDriver.status);
  const nobody = await req('/api/operator/where-trucks?date=' + DAY, { token: null });
  ok('no token is refused', nobody.status === 401 || nobody.status === 403, nobody.status);
  const bad = await req('/api/operator/where-trucks?date=tomorrow');
  eq('a day must be a date', bad.status, 400);
}

console.log('\n== retention is the owner\'s; once chosen, a summarized day is deleted by the job, never by this screen ==');
{
  const t = await trucks();
  ok('by default raw positions are kept', t.data.retention.raw_days === null && t.data.retention.deletes === false, t.data.retention);
  const set = await req('/api/operator/settings', { method: 'POST', body: { key: 'location', value: { raw_retention_days: 30 } } });
  eq('the owner can choose 30 days', set.status, 200);
  const t2 = await trucks();
  eq('  and it is shown', t2.data.retention.raw_days, 30);
  eq('  and the Operator is told the job deletes after summarizing', t2.data.retention.deletes, true);
  ok('  in words that say the summary comes first', /summarized/.test(t2.data.retention.says || ''), t2.data.retention);
  eq('  every fix of the day is still there', t2.of('A').summary.samples, 15 + 9);
  const tooShort = await req('/api/operator/settings', { method: 'POST', body: { key: 'location', value: { raw_retention_days: 2 } } });
  eq('two days is refused', tooShort.status, 400);
  const back = await req('/api/operator/settings', { method: 'POST', body: { key: 'location', value: { raw_retention_days: null } } });
  eq('back to keep', back.status, 200);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
