/* I'M AT THE BARN, AND WHERE THE PHONE WAS (barn-checkin-1, migration 0128, Driver 4.46.0 / hsf-driver-v123).
 *
 * Owner Bray, Sun 2026-11-22: "these guys need to login when they get to the barn." That morning Milo tapped LOAD
 * STARTED and the wood 2 seconds apart while still driving in (he got to the barn after 10:00), and Desmond tapped started
 * and ready 3 seconds apart with his phone offline and no GPS. Everything here runs against every migration in memory,
 * through the real handlers:
 *
 *   1. the check-in on site: recorded with the fix and ON_SITE, a replay is the same row, GET says so
 *   2. an off-site load tap is ACCEPTED and flagged OFF_SITE, and it is never his barn arrival (Milo)
 *   3. started and ready 3 seconds apart is IMPLAUSIBLE_GAP; started and the wood 2 seconds apart is the app as built
 *   4. no fix with the tap and none shared within 10 minutes is NO_LOCATION (Desmond); a shared fix at the barn is ON_SITE
 *   5. the phone's fixes entering the barn, from sharing a check-in started, are a barn arrival; sharing that started
 *      because he LEFT is never one
 *   6. what the office sees (barnDay / plan-actuals / learning GET): told time, check-in, minutes late, load minutes, flags
 *   7. learning skips flagged loads: LOAD_MINUTES quarantined with the reason, the clean load eligible; plan_actuals never
 *      records a flagged load; driver-stats never uses one for minutes per JE
 *
 *   node tests/backend/barn-checkin.test.mjs */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { businessToday, businessMinutes, businessDate } from '../../functions/_lib/business-date.mjs';
import { onRequestPost as checkinPost, onRequestGet as checkinGet } from '../../functions/api/driver/barn-checkin.js';
import { onRequestPost as loadPost } from '../../functions/api/driver/load.js';
import { onRequestPost as locationPost } from '../../functions/api/driver/location.js';
import { onRequestGet as planActualsGet } from '../../functions/api/operator/plan-actuals.js';
import { onRequestGet as learningGet, deriveDay } from '../../functions/api/operator/learning.js';
import { barnDay, judgeFix, loadFlags, startToDoneSeconds, IMPLAUSIBLE_GAP_SECONDS } from '../../functions/_lib/barn-checkin.mjs';
import { factsStatement, barnArrivalOf } from '../../functions/_lib/shift-evidence.mjs';
import { driverFacts } from '../../functions/_lib/driver-stats.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

/* Every tap below is between 100 minutes ago and now, on the business clock. Within 110 minutes of midnight Eastern they
   would straddle two days, so the suite says it did not run rather than reporting a failure that is the calendar's. */
const NOW = Date.now();
if (businessMinutes(NOW) < 110 || businessDate(NOW - 110 * 60000) !== businessToday(NOW)) {
  console.log('\nNOT RUN — within 110 minutes of midnight Eastern; run it later in the day.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const TODAY = businessToday(NOW);
const ago = (min, sec = 0) => new Date(NOW - min * 60000 + sec * 1000).toISOString();
const TS = '2026-09-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const sha = (t) => createHash('sha256').update(t).digest('hex');
const clockWords = (min) => { const h = Math.floor(min / 60), m = min % 60; return ((h + 11) % 12 + 1) + ':' + String(m).padStart(2, '0') + (h < 12 ? ' AM' : ' PM'); };

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN, HSF_TEST_CONTROLS: '1' };

/* THE BARN, mapped (invented coordinates). 0.05 degrees of latitude is about 5.5 km: the road in. */
const BARN = { lat: 34.3101, lng: -84.1702 };
const ROAD = { lat: BARN.lat + 0.05, lng: BARN.lng };
raw.prepare(`UPDATE load_points SET latitude = ?, longitude = ?, geocode_status = 'OK' WHERE id = 'barn'`).run(BARN.lat, BARN.lng);
const at = (p, when, acc = 8) => ({ lat: p.lat, lng: p.lng, accuracy_m: acc, at: when });

/* Told 90 minutes ago, frozen with the route (told-barn-time.mjs reads planned_schedule_json.told_barn_at). */
const TOLD_MIN = businessMinutes(NOW - 90 * 60000);
const drivers = {};
function driver(key, name) {
  const token = 'tok_barn_' + key + '_' + Math.random().toString(36).slice(2);
  ins(raw, 'drivers', { id: 'drv_' + key, display_name: name, phone: '(555) 010-01' + String(40 + Object.keys(drivers).length),
    active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  ins(raw, 'driver_devices', { id: 'dev_' + key, driver_id: 'drv_' + key, device_token_hash: sha(token), active: 1, created_at: TS });
  ins(raw, 'routes', { id: 'rte_' + key, route_date: TODAY, driver_id: 'drv_' + key, status: 'APPROVED', version: 1,
    data_mode: 'PRODUCTION', load_count: 2, approved_at: TS, created_at: TS, updated_at: TS,
    planned_schedule_json: JSON.stringify({ starts_at_barn: clockWords(TOLD_MIN + 15), told_barn_at: clockWords(TOLD_MIN),
      load_segments: [{ segment: 1, loading_starts: clockWords(TOLD_MIN + 15), leaves_barn: clockWords(TOLD_MIN + 45) }] }) });
  ins(raw, 'orders', { id: 'ord_' + key, canonical_key: 'ord_' + key, customer_name: 'ZZ Customer ' + key, phone: '(555) 011-0' + (100 + Object.keys(drivers).length),
    address: '1' + Object.keys(drivers).length + ' Invented Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 34500,
    requested_date: TODAY, planned_date: TODAY, order_status: 'ASSIGNED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: 'stp_' + key, route_id: 'rte_' + key, order_id: 'ord_' + key, stop_sequence: 1, status: 'PENDING',
    load_index: 1, load_je: 1, created_at: TS, updated_at: TS });
  drivers[key] = { token, id: 'drv_' + key, route: 'rte_' + key, name };
  return drivers[key];
}
const milo = driver('milo', 'Milo McBride');
const desmond = driver('desmond', 'Desmond Reyes');
const owen = driver('owen', 'Owen Price');
const lena = driver('lena', 'Lena Ortiz');

const call = async (fn, path, { token = ADMIN, body = null } = {}) => {
  const res = await fn({ request: new Request('https://hsf.test' + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, body: j, data: (j && (j.data || j)) || null };
};
const tap = (d, event, when, { load = 1, position = null, key = null, wood = null } = {}) => call(loadPost, '/api/driver/load', {
  token: d.token, body: { route_id: d.route, load_index: load, event, client_created_at: when, write_key: key || (d.route + ':' + load + ':' + event),
    ...(position ? { position } : {}), ...(wood ? { wood_type: wood } : {}) } });
const row = (d, event, load = 1) => raw.prepare(`SELECT * FROM route_load_events WHERE route_id = ? AND event = ? AND load_index = ?
  ORDER BY rowid DESC LIMIT 1`).get(d.route, event, load);
const facts = async (d) => { await Promise.resolve(); return (await factsStatement(db, 'r.id = ?', [d.route]).first()); };

console.log('\n== the judgement itself ==');
{
  eq('a fix 8 m out at the barn is ON_SITE', judgeFix({ ...BARN, accuracy_m: 8 }, [BARN]).verdict, 'ON_SITE');
  eq('  5.5 km up the road is OFF_SITE', judgeFix({ ...ROAD, accuracy_m: 8 }, [BARN]).verdict, 'OFF_SITE');
  eq('  a 2 km-vague fix says nothing: NO_LOCATION', judgeFix({ ...ROAD, accuracy_m: 2000 }, [BARN]).verdict, 'NO_LOCATION');
  eq('  no fix: NO_LOCATION', judgeFix(null, [BARN]).verdict, 'NO_LOCATION');
  eq('  no barn coordinates: BARN_NOT_MAPPED (no flag)', judgeFix({ ...ROAD }, []).verdict, 'BARN_NOT_MAPPED');
  const edge = { lat: BARN.lat + 0.0040, lng: BARN.lng };     // about 445 m
  eq('  445 m out with 200 m of stated error is given the benefit of the doubt', judgeFix({ ...edge, accuracy_m: 200 }, [BARN]).verdict, 'ON_SITE');
  eq('  but not with 10 m of error', judgeFix({ ...edge, accuracy_m: 10 }, [BARN]).verdict, 'OFF_SITE');
}

console.log('\n== 1. the check-in, on site ==');
{
  const r = await call(checkinPost, '/api/driver/barn-checkin', { token: owen.token, body: { date: TODAY, route_id: owen.route,
    client_at: ago(95), write_key: 'ci-owen', position: at(BARN, ago(95), 6) } });
  eq('Owen checks in at the barn: recorded, ON_SITE, 0 m', [r.status, r.data.recorded, r.data.verdict, r.data.distance_m], [200, true, 'ON_SITE', 0]);
  eq('  said back plainly', r.data.says, 'Checked in at the barn.');
  const se = raw.prepare(`SELECT * FROM shift_events WHERE route_id = ? AND evidence = 'CHECKIN:TAP'`).all(owen.route);
  eq('  one BARN_ARRIVAL row from the phone, with the fix beside it', se.map((x) => [x.event, x.source, x.time_basis, x.location_verdict,
    x.fix_source, x.accuracy_m, x.occurred_at]), [['BARN_ARRIVAL', 'PHONE', 'PHONE', 'ON_SITE', 'TAP', 6, ago(95)]]);
  const again = await call(checkinPost, '/api/driver/barn-checkin', { token: owen.token, body: { date: TODAY, client_at: ago(95),
    write_key: 'ci-owen', position: at(BARN, ago(95), 6) } });
  eq('  the same tap replayed is the same row', [again.data.recorded, again.data.already_recorded,
    raw.prepare(`SELECT COUNT(*) AS n FROM shift_events WHERE route_id = ? AND evidence = 'CHECKIN:TAP'`).get(owen.route).n], [false, true, 1]);
  const g = await call(checkinGet, '/api/driver/barn-checkin?date=' + TODAY, { token: owen.token });
  eq('  GET: checked in, ON_SITE', [g.data.checked_in, g.data.verdict, g.data.at], [true, 'ON_SITE', ago(95)]);
  eq('  his barn arrival is the check-in', barnArrivalOf(await facts(owen)), ago(95));
  const none = await call(checkinGet, '/api/driver/barn-checkin?date=' + TODAY, { token: desmond.token });
  eq('  Desmond has not checked in', none.data.checked_in, false);
  const other = await call(checkinPost, '/api/driver/barn-checkin', { token: owen.token, body: { date: '2026-01-03', client_at: ago(1) } });
  eq('  no route that day: 404, nothing stored', other.status, 404);
}

console.log('\n== 2. Milo: load taps on the road are accepted, flagged OFF_SITE, and are not his arrival ==');
{
  const s = await tap(milo, 'LOAD_STARTED', ago(80), { position: at(ROAD, ago(80)) });
  eq('LOAD STARTED 5.5 km out: recorded (never refused), OFF_SITE', [s.status, s.data.recorded, s.data.location_verdict, s.data.flags],
    [200, true, 'OFF_SITE', ['OFF_SITE']]);
  const w = await tap(milo, 'WOOD_LOADED', ago(80, 2), { position: at(ROAD, ago(80, 2)), wood: 'MEXICAN', key: 'milo-wood' });
  eq('  the wood 2 seconds later: recorded, OFF_SITE, and NOT an implausible gap (the app asks the wood as the load opens)',
    [w.data.recorded, w.data.flags], [true, ['OFF_SITE']]);
  const r1 = row(milo, 'LOAD_STARTED');
  eq('  the row keeps where the phone was', [r1.location_verdict, r1.honesty_flags, r1.fix_source, r1.barn_distance_m > 5000],
    ['OFF_SITE', 'OFF_SITE', 'TAP', true]);
  const se = raw.prepare(`SELECT location_verdict FROM shift_events WHERE route_id = ? AND event = 'BARN_ARRIVAL'`).all(milo.route);
  eq('  the shift fact the tap wrote carries OFF_SITE', se.map((x) => x.location_verdict), ['OFF_SITE']);
  eq('  and it is NOT his barn arrival (HSF had filed 9:13)', barnArrivalOf(await facts(milo)), null);
  const c = await call(checkinPost, '/api/driver/barn-checkin', { token: milo.token, body: { date: TODAY, client_at: ago(40),
    write_key: 'ci-milo', position: at(BARN, ago(40), 12) } });
  eq('he gets to the barn 40 minutes later and checks in: ON_SITE', c.data.verdict, 'ON_SITE');
  eq('  his arrival is now the check-in', barnArrivalOf(await facts(milo)), ago(40));
  await tap(milo, 'LOAD_CONFIRMED', ago(15), { position: at(BARN, ago(15)) });
  await tap(milo, 'LEFT_BARN', ago(10));
  const off = await call(checkinPost, '/api/driver/barn-checkin', { token: lena.token, body: { date: TODAY, client_at: ago(70),
    write_key: 'ci-lena', position: at(ROAD, ago(70), 15) } });
  eq('a check-in tapped from the road is recorded, OFF_SITE, and said back to him', [off.data.recorded, off.data.verdict,
    /not at the barn/.test(off.data.says)], [true, 'OFF_SITE', true]);
  eq('  and it is not her arrival', barnArrivalOf(await facts(lena)), null);
}

console.log('\n== 3 + 4. Desmond: no location, and started-to-ready in 3 seconds ==');
{
  const s = await tap(desmond, 'LOAD_STARTED', ago(85));
  eq('LOAD STARTED with no fix and none shared: recorded, NO_LOCATION', [s.data.recorded, s.data.location_verdict, s.data.flags],
    [true, 'NO_LOCATION', ['NO_LOCATION']]);
  const r = await tap(desmond, 'LOAD_CONFIRMED', ago(85, 3));
  eq('  LOAD READY 3 seconds later: NO_LOCATION and IMPLAUSIBLE_GAP', r.data.flags, ['NO_LOCATION', 'IMPLAUSIBLE_GAP']);
  eq('  stored on the row', row(desmond, 'LOAD_CONFIRMED').honesty_flags, 'NO_LOCATION,IMPLAUSIBLE_GAP');
  eq('  NO_LOCATION still counts as an arrival (HSF cannot prove it wrong), flagged for the office', barnArrivalOf(await facts(desmond)), ago(85));
  /* A tap flushed out of order: READY reaches HSF before STARTED. The read side still sees the gap. */
  const evs = [{ event: 'LOAD_CONFIRMED', at: ago(30, 1) }, { event: 'LOAD_STARTED', at: ago(30) }];
  eq('  out of order, the gap is still 1 second and still flagged', [startToDoneSeconds(evs), loadFlags(evs)], [1, ['IMPLAUSIBLE_GAP']]);
  eq('  a GO-inferred start (one-load day) is never a gap', startToDoneSeconds([{ event: 'LOAD_STARTED', at: ago(30),
    note: 'Recorded from GO: a one-load day has no separate load step' }, { event: 'LEFT_BARN', at: ago(30, 1) }]), null);
  eq('  the threshold is two minutes', IMPLAUSIBLE_GAP_SECONDS, 120);

  /* Owen's load 1: his sharing (started by his check-in) put a fix at the barn a minute before his tap, and the tap itself
     carried none. The shared fix decides it. */
  const st = await call(locationPost, '/api/driver/location', { token: owen.token, body: { action: 'START', route_id: owen.route,
    date: TODAY, provider: 'NATIVE_BACKGROUND', started_by: 'BARN_CHECKIN' } });
  eq('Owen’s check-in opens sharing (started_by BARN_CHECKIN)', [st.status, st.data.tracking], [200, true]);
  const sm = await call(locationPost, '/api/driver/location', { token: owen.token, body: { samples: [
    { lat: BARN.lat + 0.0002, lng: BARN.lng, accuracy_m: 9, recorded_at: ago(91), write_key: 'ow-1' }] } });
  eq('  a fix at the barn lands', sm.data.accepted, 1);
  const o1 = await tap(owen, 'LOAD_STARTED', ago(90));
  eq('  his LOAD STARTED with no fix of its own is judged by the shared one: ON_SITE, no flags', [o1.data.location_verdict, o1.data.flags],
    ['ON_SITE', []]);
  eq('  and says it was the shared fix', row(owen, 'LOAD_STARTED').fix_source, 'SHARED');
  await tap(owen, 'WOOD_LOADED', ago(90, 5), { position: at(BARN, ago(90, 5)), wood: 'MEXICAN', key: 'owen-wood' });
  const oc = await tap(owen, 'LOAD_CONFIRMED', ago(62), { position: at(BARN, ago(62)) });
  eq('  LOAD READY 28 minutes later: no flags', oc.data.flags, []);
  await tap(owen, 'LEFT_BARN', ago(60));
}

console.log('\n== 5. the geofence: arriving seen by the phone, never leaving ==');
{
  const fence = (d) => raw.prepare(`SELECT occurred_at, source, location_verdict FROM shift_events WHERE route_id = ? AND evidence = 'GEOFENCE:ENTER'`).all(d.route);
  eq('Owen already has a geofence arrival from his first barn fix (server, ON_SITE)', fence(owen).map((x) => [x.occurred_at, x.source, x.location_verdict]),
    [[ago(91), 'SERVER', 'ON_SITE']]);
  /* Lena checked in from the road and drove in; her phone shares from the check-in. */
  await call(locationPost, '/api/driver/location', { token: lena.token, body: { action: 'START', route_id: lena.route, date: TODAY,
    provider: 'NATIVE_BACKGROUND', started_by: 'BARN_CHECKIN' } });
  await call(locationPost, '/api/driver/location', { token: lena.token, body: { samples: [
    { lat: ROAD.lat, lng: ROAD.lng, accuracy_m: 10, recorded_at: ago(69), write_key: 'le-1' },
    { lat: BARN.lat + 0.02, lng: BARN.lng, accuracy_m: 10, recorded_at: ago(63), write_key: 'le-2' },
    { lat: BARN.lat + 0.0005, lng: BARN.lng, accuracy_m: 10, recorded_at: ago(58), write_key: 'le-3' },
    { lat: BARN.lat, lng: BARN.lng, accuracy_m: 5, recorded_at: ago(55), write_key: 'le-4' }] } });
  eq('Lena’s first fix on the barn property is her arrival from the server', fence(lena).map((x) => x.occurred_at), [ago(58)]);
  eq('  and it is the arrival HSF stands behind (her road check-in is not)', barnArrivalOf(await facts(lena)), ago(58));
  await call(locationPost, '/api/driver/location', { token: lena.token, body: { samples: [
    { lat: BARN.lat, lng: BARN.lng, accuracy_m: 5, recorded_at: ago(50), write_key: 'le-5' }] } });
  eq('  one per route: a later batch adds nothing', fence(lena).length, 1);
  /* Milo's sharing starts BECAUSE he left (LOAD_LEFT_BARN): the first fix is at the barn as he pulls out. Not an arrival. */
  await call(locationPost, '/api/driver/location', { token: milo.token, body: { action: 'START', route_id: milo.route, date: TODAY,
    provider: 'NATIVE_BACKGROUND', started_by: 'LOAD_LEFT_BARN' } });
  await call(locationPost, '/api/driver/location', { token: milo.token, body: { samples: [
    { lat: BARN.lat, lng: BARN.lng, accuracy_m: 5, recorded_at: ago(9), write_key: 'ma-1' }] } });
  eq('sharing that started because he left never makes an arrival', fence(milo).length, 0);
}

console.log('\n== 6. what the office sees ==');
const day = await barnDay(db, TODAY);
const of = (d) => day.find((x) => x.driver_id === d.id) || {};
{
  const m = of(milo);
  /* The told clock is a whole minute, the check-in is not: 50 or 51 minutes late depending on the second this runs. */
  eq('Milo: told ' + clockWords(TOLD_MIN) + ', checked in, arrival = the check-in, about 50 min late',
    [m.told_barn_clock, m.checked_in_at, m.checkin_verdict, m.arrived_at, m.arrival_basis, [50, 51].includes(m.minutes_late), m.on_time],
    [clockWords(TOLD_MIN), ago(40), 'ON_SITE', ago(40), 'CHECKIN:TAP', true, false]);
  eq('  load minutes from the check-in to GO: 30', [m.load_minutes, m.load_minutes_from, m.left_barn_at], [30, 'ARRIVAL', ago(10)]);
  eq('  load 1 flagged OFF_SITE and not learnable', [m.loads[0].flags, m.loads[0].learnable], [['OFF_SITE'], false]);
  eq('  the day’s flags', m.flags, ['LOAD_1_OFF_SITE']);
  const d = of(desmond);
  eq('Desmond: no check-in, NO_LOCATION and an implausible load', [d.checked_in_at, d.flags],
    [null, ['NO_CHECKIN', 'LOAD_1_NO_LOCATION', 'LOAD_1_IMPLAUSIBLE_GAP']]);
  eq('  his started-to-ready was 3 seconds', d.loads[0].started_to_done_seconds, 3);
  const o = of(owen);
  eq('Owen: checked in 5 min early, on time, 35 min at the barn, no flags',
    [o.minutes_late, o.on_time, o.load_minutes, o.flags, o.loads[0].learnable, o.geofence_arrived_at], [0, true, 35, [], true, ago(91)]);
  const l = of(lena);
  eq('Lena: check-in OFF_SITE, arrival from the geofence', [l.checkin_verdict, l.flags, l.arrived_at, l.arrival_basis],
    ['OFF_SITE', ['CHECKIN_OFF_SITE'], ago(58), 'GEOFENCE:ENTER']);

  const pa = await call(planActualsGet, '/api/operator/plan-actuals?date=' + TODAY);
  eq('plan-actuals carries the barn section, one row per driver', [pa.status, (pa.data.barn || []).length], [200, 4]);
  const loads = pa.data.loads || [];
  const lr = (d) => loads.find((x) => x.route_id === d.route && x.load_index === 1) || {};
  eq('  and each load’s flags', [lr(milo).flags, lr(desmond).flags, lr(owen).flags, lr(owen).learnable],
    [['OFF_SITE'], ['NO_LOCATION', 'IMPLAUSIBLE_GAP'], [], true]);
}

console.log('\n== 7. learning skips flagged loads ==');
{
  await deriveDay(db, TODAY);
  const obs = (d) => raw.prepare(`SELECT quality, quality_reason, observed_value FROM learning_observations
    WHERE metric = 'LOAD_MINUTES' AND route_id = ? AND load_index = 1`).get(d.route) || {};
  eq('Owen’s clean load: ELIGIBLE, 28 min', [obs(owen).quality, obs(owen).observed_value], ['ELIGIBLE', 28]);
  eq('Milo’s off-site load: QUARANTINED, said why', [obs(milo).quality, /BARN TAP FLAGGED — OFF_SITE/.test(obs(milo).quality_reason || '')],
    ['QUARANTINED', true]);
  eq('Desmond’s 3-second load: never ELIGIBLE', obs(desmond).quality !== 'ELIGIBLE', true);
  const lg = await call(learningGet, '/api/operator/learning?date=' + TODAY);
  eq('learning GET with a date carries the barn check-ins', [lg.status, (lg.data.barn_checkins || []).length], [200, 4]);
  const { recordRouteActuals } = await import('../../functions/api/operator/plan-actuals.js');
  for (const d of [milo, desmond, owen]) await recordRouteActuals(db, d.route);
  const rec = raw.prepare(`SELECT route_id FROM plan_actuals WHERE scope = 'LOAD'`).all().map((x) => x.route_id).sort();
  eq('plan_actuals records only the clean load as evidence', rec, [owen.route]);
  /* driver-stats' load facts (the Drivers page and the scorecard both read them): minutes_ok is what minutes per JE uses. */
  const { ctx } = await driverFacts(db, { lo: TODAY, hi: TODAY, today: TODAY });
  const lf = (d) => (ctx.loadFacts || []).find((l) => l.route_id === d.route && l.load_index === 1) || {};
  eq('driver-stats: Owen\u2019s clean load is a loading-speed sample (28 min, 1 JE)', [lf(owen).minutes_ok, lf(owen).minutes, lf(owen).je], [true, 28, 1]);
  eq('  Milo\u2019s and Desmond\u2019s flagged loads are not, and say why', [lf(milo).minutes_ok, lf(milo).flags, lf(desmond).minutes_ok],
    [false, ['OFF_SITE'], false]);
}

console.log('\n== never blocks a load ==');
{
  const before = raw.prepare(`SELECT COUNT(*) AS n FROM route_load_events`).get().n;
  raw.prepare(`UPDATE load_points SET latitude = NULL, longitude = NULL WHERE id = 'barn'`).run();
  const r = await tap(lena, 'LOAD_STARTED', ago(57), { position: at(ROAD, ago(57)) });
  eq('with no barn coordinates at all the tap is recorded with no flag (BARN_NOT_MAPPED)', [r.data.recorded, r.data.location_verdict, r.data.flags],
    [true, 'BARN_NOT_MAPPED', []]);
  eq('  every tap in this suite was recorded', raw.prepare(`SELECT COUNT(*) AS n FROM route_load_events`).get().n, before + 1);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
