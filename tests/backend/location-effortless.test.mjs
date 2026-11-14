/* LOCATION THAT IS EFFORTLESS AND HARD TO MISS (live-track-1, owner 2026-11-14 after Saturday morning's field data).
 *
 * Bowman tapped GO in the iPhone app and was never asked for location; Warrick (Always) went dark 35 min; Conrad, Barrett
 * and Milo drove without tapping GO. Owner: "The app needs to be performing well so it's easy for them to do this."
 *
 *   ASK EARLY       the phone can be asked at pairing / on opening / the night before, not only at GO; on the iPhone
 *                   app (build 4) only while iOS has never been asked and nothing is sharing (start then stop: no
 *                   update ever starts); on the web one fix that is thrown away; Safari's "prompt" after a real fix is OK
 *   SAYS WHAT TO DO permissionNeed: OK / UPGRADE (While Using) / ASK / DENIED (red banner, OPEN SETTINGS, every screen)
 *   GO, NO SHARING  GO recorded but sharing never started (no signal at GO): started on the next return to the app
 *   ENGINE CHECK    back on the screen: the iPhone app's engine not running during an open session is started again
 *                   (REARM), running after the session closed is stopped (STOP), and HSF is told (HEALTH, once per change)
 *   NO GO           a phone seen at the barn and then outside it, no GO, no sharing: sharing starts (AUTO_LEFT_BARN),
 *                   no departure is recorded; a phone first seen away from the barn (at home) never starts
 *   GO REMINDER     barn time + 10 min, nothing says he has left: one urgent push to his phone ("Tap GO ...")
 *   WENT DARK       the iPhone app silent 15+ min while DRIVING between stops (not while at a stop): severe, with a
 *                   draft text asking him to open the app
 *
 *   node tests/backend/location-effortless.test.mjs     (pure: no server) */
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { createLocationSharing, permissionNeed, nativeHealth, barnGeofence, BARN_LEAVE_RADIUS_M } from '../../driver-location.mjs';
import { judgeLocation, locationProblems, locationStaleText, SEVERE_PROBLEMS, STALE_MINUTES } from '../../functions/_lib/location-permission.mjs';
import { raiseScheduledDriverAlerts, driverWords, KINDS } from '../../functions/_lib/driver-notify.mjs';
import { DRIVER_NOTIFY_KINDS } from '../../functions/_lib/notify-rules.mjs';
import { onRequestPost as locationPost } from '../../functions/api/driver/location.js';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, businessInstant } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

console.log('\n== what the driver must be shown ==');
{
  eq('Always: nothing', permissionNeed({ provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' }), 'OK');
  eq('While Using: ask for Always', permissionNeed({ provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' }), 'UPGRADE');
  eq('never asked (iPhone): ask', permissionNeed({ provider: 'NATIVE_BACKGROUND', permission: 'NOT_DETERMINED' }), 'ASK');
  eq('never asked (web): ask', permissionNeed({ provider: 'WEB_FOREGROUND', permission: 'PROMPT' }), 'ASK');
  eq('off: the red banner', permissionNeed({ provider: 'NATIVE_BACKGROUND', permission: 'DENIED' }), 'DENIED');
  eq('Location Services off for the phone: the red banner', permissionNeed({ provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', services: 'OFF' }), 'DENIED');
  eq('web blocked: the red banner', permissionNeed({ provider: 'WEB_FOREGROUND', permission: 'PROMPT', error: 'PERMISSION_DENIED' }), 'DENIED');
}

console.log('\n== the iPhone app’s engine, when the app comes back ==');
{
  eq('session open, engine not running: start it again', nativeHealth({ status: { active: false }, serverTracking: true }).verdict, 'REARM');
  eq('session open, engine on but not updating: start it again', nativeHealth({ status: { active: true, updating: false }, serverTracking: true }), { verdict: 'REARM', why: 'NOT_UPDATING' });
  eq('session open, engine running: fine', nativeHealth({ status: { active: true, updating: true }, serverTracking: true }).verdict, 'OK');
  eq('session closed, engine running: stop it (never past FINISH DAY)', nativeHealth({ status: { active: true, updating: true }, serverTracking: false }).verdict, 'STOP');
}

console.log('\n== the barn geofence ==');
{
  const barn = { lat: 34.2, lng: -84.1 };
  const far = { lat: 34.21, lng: -84.1, accuracy_m: 10 };      // ~1.1 km away
  const at = { lat: 34.2005, lng: -84.1, accuracy_m: 10 };
  eq('the radius is 400 m', BARN_LEAVE_RADIUS_M, 400);
  eq('at the barn', barnGeofence({ fix: at, barn }).at_barn, true);
  eq('away, never seen at the barn (at home): not "left"', barnGeofence({ seenAtBarn: false, fix: far, barn }).left, false);
  eq('away after being seen at the barn: left', barnGeofence({ seenAtBarn: true, fix: far, barn }).left, true);
  eq('a vague fix decides nothing', barnGeofence({ seenAtBarn: true, fix: { ...far, accuracy_m: 300 }, barn }), { at_barn: null, left: false });
}

/* A phone, faked: the native bridge (build 4's start / stop / status) or a browser's geolocation, and HSF's answers. */
function fakePhone({ native = false, nativeStatus = { permission: 'NOT_DETERMINED', active: false }, fixes = [], serverSession = null } = {}) {
  const calls = { start: 0, stop: 0, posts: [] };
  const st = { ...nativeStatus };
  const storage = { m: {}, getItem(k) { return this.m[k] || null; }, setItem(k, v) { this.m[k] = String(v); } };
  const geoQueue = fixes.slice();
  const win = {
    setTimeout: (fn) => fn(), setInterval: () => 1, clearInterval: () => {},
    navigator: {
      onLine: true,
      permissions: { query: async () => ({ state: 'prompt' }) },
      geolocation: {
        getCurrentPosition: (okFn) => { const f = geoQueue.length > 1 ? geoQueue.shift() : geoQueue[0];
          okFn({ timestamp: Date.now(), coords: { latitude: f.lat, longitude: f.lng, accuracy: f.accuracy_m } }); },
        watchPosition: () => 7, clearWatch: () => {}
      }
    }
  };
  if (native) {
    win.HSFLocationNative = {
      start: async () => { calls.start++; if (st.permission === 'NOT_DETERMINED') st.permission = 'WHEN_IN_USE'; else st.active = true, st.updating = true; return 'w'; },
      stop: async () => { calls.stop++; st.active = false; return true; },
      status: async () => ({ ...st })
    };
  }
  const post = async (path, body, method) => {
    calls.posts.push({ path, body, method: method || 'POST' });
    if (method === 'GET') return serverSession ? { ok: true, tracking: true, session_id: serverSession, delivery_date: '2026-12-05', started_at: new Date().toISOString(), cadence: null } : { ok: true, tracking: false };
    if (body && body.action === 'START') return { ok: true, tracking: true, session_id: 'trk_new', cadence: null };
    return { ok: true };
  };
  const loc = createLocationSharing({ post, storage, win, onPermissionReport: async () => ({ ok: true }) });
  return { loc, calls, st, storage, win };
}

console.log('\n== asking early, on the iPhone app ==');
{
  const p = fakePhone({ native: true });
  const r = await p.loc.requestPermission();
  eq('never asked: start (iOS asks) then stop at once', [p.calls.start, p.calls.stop], [1, 1]);
  eq('  the answer is read back', r.permission, 'WHEN_IN_USE');
  eq('  nothing was sent: no START, no position', p.calls.posts.filter((x) => x.body && (x.body.action === 'START' || x.body.samples)).length, 0);
  eq('  and the screen now asks for Always', p.loc.state().need, 'UPGRADE');
  const q = fakePhone({ native: true, nativeStatus: { permission: 'ALWAYS', active: false } });
  await q.loc.requestPermission();
  eq('already answered: the app is never started just to ask', q.calls.start, 0);
}

console.log('\n== asking early, in the browser ==');
{
  const p = fakePhone({ fixes: [{ lat: 34.2, lng: -84.1, accuracy_m: 8 }] });
  await p.loc.requestPermission();
  eq('one fix, thrown away: nothing posted but the permission report', p.calls.posts.filter((x) => x.body && x.body.samples).length, 0);
  eq('  Safari still says "prompt", but a real fix proves it: nothing more to ask', p.loc.state().need, 'OK');
}

console.log('\n== back on the screen: carry on, and check the iPhone engine ==');
{
  const p = fakePhone({ native: true, nativeStatus: { permission: 'ALWAYS', active: false, updating: false }, serverSession: 'trk_open' });
  const r = await p.loc.foreground();
  ok('an open session the page had forgotten is resumed', p.loc.state().sharing === true, p.loc.state());
  ok('  the engine was started (resume) and is running', p.calls.start >= 1 && p.st.active === true, { start: p.calls.start, st: p.st });
  const health = p.calls.posts.find((x) => x.body && x.body.action === 'HEALTH');
  ok('  HSF is told what the engine said', !!health && health.body.session_open === true && health.body.permission === 'ALWAYS', health);
  ok('  (verdict OK once running)', r.health && r.health.verdict === 'OK', r);

  const dead = fakePhone({ native: true, nativeStatus: { permission: 'ALWAYS', active: false, updating: false }, serverSession: 'trk_open' });
  await dead.loc.resume();
  dead.st.active = false; dead.st.updating = false;        // iOS stopped it while the app was away
  const r2 = await dead.loc.foreground();
  eq('engine found stopped during an open session: REARM', r2.health && r2.health.verdict, 'REARM');
  ok('  started again', dead.st.active === true);
  const h2 = dead.calls.posts.filter((x) => x.body && x.body.action === 'HEALTH').pop();
  eq('  and HSF hears REARM / NOT_RUNNING', [h2 && h2.body.verdict, h2 && h2.body.why], ['REARM', 'NOT_RUNNING']);

  const closed = fakePhone({ native: true, nativeStatus: { permission: 'ALWAYS', active: true, updating: true }, serverSession: null });
  const r3 = await closed.loc.foreground();
  eq('engine running after the day closed: stopped', [r3.health && r3.health.verdict, closed.st.active], ['STOP', false]);
}

console.log('\n== left the barn without GO ==');
{
  const barn = { lat: 34.2, lng: -84.1 };
  const p = fakePhone({ fixes: [{ lat: 34.2003, lng: -84.1, accuracy_m: 9 }, { lat: 34.212, lng: -84.1, accuracy_m: 9 }] });
  const a = await p.loc.checkBarn({ routeId: 'rte_x', date: '2026-12-05', barn });
  eq('at the barn: noted on the phone, nothing started', [a.started, a.at_barn], [false, true]);
  const b = await p.loc.checkBarn({ routeId: 'rte_x', date: '2026-12-05', barn });
  eq('then 1.3 km away: sharing starts', b.started, true);
  const start = p.calls.posts.find((x) => x.body && x.body.action === 'START');
  eq('  as AUTO_LEFT_BARN, for his route', [start && start.body.started_by, start && start.body.route_id], ['AUTO_LEFT_BARN', 'rte_x']);
  eq('  the barn checks sent no position', p.calls.posts.filter((x) => x.body && x.body.samples).length, 0);
  const home = fakePhone({ fixes: [{ lat: 34.25, lng: -84.05, accuracy_m: 9 }] });
  const h = await home.loc.checkBarn({ routeId: 'rte_x', date: '2026-12-05', barn });
  eq('opening the app at home (never seen at the barn): nothing starts', h.started, false);
  const gone = fakePhone({ fixes: [{ lat: 34.212, lng: -84.1, accuracy_m: 9 }] });
  eq('already departed: never checked', (await gone.loc.checkBarn({ routeId: 'rte_x', date: '2026-12-05', barn, departed: true })).started, false);
}

/* ==================================================================================================================
   THE SERVER
   ================================================================================================================== */
const today = businessToday();
const iso = (ms = Date.now()) => new Date(ms).toISOString();
async function driverDay(raw, id, { schedule = null, departedMin = null } = {}) {
  const ts = iso();
  ins(raw, 'drivers', { id: 'drv_' + id, display_name: id[0].toUpperCase() + id.slice(1) + ' Fixture', phone: '(555) 010-0144', active: 1,
    training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: 'drv_' + id, device_token_hash: await sha256Hex('tok_' + id), active: 1, created_at: ts });
  ins(raw, 'orders', { id: 'ord_' + id, canonical_key: 'k_' + id, customer_name: 'ZZ Customer ' + id, order_status: 'ASSIGNED',
    requested_date: today, planned_date: today, data_mode: 'PRODUCTION', created_at: ts, updated_at: ts });
  ins(raw, 'routes', { id: 'rte_' + id, route_date: today, driver_id: 'drv_' + id, status: 'APPROVED', version: 1,
    created_at: ts, updated_at: ts, approved_at: ts, planned_schedule_json: schedule ? JSON.stringify(schedule) : null });
  ins(raw, 'route_stops', { id: 'stp_' + id, route_id: 'rte_' + id, order_id: 'ord_' + id, stop_sequence: 1, load_index: 1,
    status: 'PENDING', created_at: ts, updated_at: ts });
  if (departedMin !== null) ins(raw, 'route_departures', { id: 'dep_' + id, route_id: 'rte_' + id, driver_id: 'drv_' + id,
    delivery_date: today, departed_at: iso(Date.now() - departedMin * 60000), created_at: ts, updated_at: ts });
}
const post = (db, id, body) => locationPost({ request: new Request('https://x/api/driver/location', { method: 'POST',
  headers: { Authorization: 'Bearer tok_' + id, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  env: { HSF_DB: db }, params: {}, waitUntil: () => {} }).then((r) => r.json());

console.log('\n== AUTO_LEFT_BARN and HEALTH on the server ==');
{
  const { raw, db } = freshDb();
  await driverDay(raw, 'milo');
  const st = await post(db, 'milo', { action: 'START', route_id: 'rte_milo', date: today, provider: 'NATIVE_BACKGROUND', started_by: 'AUTO_LEFT_BARN' });
  eq('a phone that left the barn without GO opens sharing', st.tracking, true);
  eq('  recorded as AUTO_LEFT_BARN', raw.prepare(`SELECT started_by FROM driver_tracking_sessions WHERE driver_id = 'drv_milo'`).get().started_by, 'AUTO_LEFT_BARN');
  eq('  and NO departure is recorded (GO is still his)', raw.prepare(`SELECT COUNT(*) AS n FROM route_departures`).get().n, 0);
  const h = { action: 'HEALTH', verdict: 'REARM', why: 'NOT_RUNNING', native_active: false, native_updating: false, session_open: true,
    last_sent_at: iso(Date.now() - 2100000), queued: 4, permission: 'ALWAYS', lat: 34.2, note: 'free text' };
  eq('HEALTH is recorded', (await post(db, 'milo', h)).recorded, true);
  eq('  the same again is not', (await post(db, 'milo', { ...h, last_sent_at: iso() })).recorded, false);
  const rows = raw.prepare(`SELECT after_json FROM audit_log WHERE entity_type = 'device_location_health'`).all().map((r) => JSON.parse(r.after_json));
  eq('  one row, only the known fields (no position, no free text)', Object.keys(rows[0] || {}).sort(),
    ['last_sent_at', 'native_active', 'native_updating', 'permission', 'queued', 'session_open', 'verdict', 'why']);
}

console.log('\n== the GO reminder ==');
{
  const { raw, db } = freshDb();
  /* Barn 8:45 -> "be at the barn by 8:30" (barn-by rule); the reminder from 8:40. */
  await driverDay(raw, 'conrad', { schedule: { starts_at_barn: '8:45 AM' } });
  await driverDay(raw, 'brax', { schedule: { starts_at_barn: '8:45 AM' }, departedMin: 20 });
  const at = (hhmm) => Date.parse(businessInstant(today, hhmm));
  await raiseScheduledDriverAlerts(db, { now: at('08:35') });
  eq('8:35 (barn-by 8:30 + 5): not yet', raw.prepare(`SELECT COUNT(*) AS n FROM driver_notifications WHERE kind = 'DRIVER_GO_REMINDER'`).get().n, 0);
  await raiseScheduledDriverAlerts(db, { now: at('08:42') });
  eq('8:42: Conrad (no GO) gets it; Brax (left) does not',
    raw.prepare(`SELECT driver_id FROM driver_notifications WHERE kind = 'DRIVER_GO_REMINDER' ORDER BY driver_id`).all().map((r) => r.driver_id), ['drv_conrad']);
  await raiseScheduledDriverAlerts(db, { now: at('08:57') });
  eq('  once only', raw.prepare(`SELECT COUNT(*) AS n FROM driver_notifications WHERE kind = 'DRIVER_GO_REMINDER'`).get().n, 1);
  const w = driverWords(KINDS.GO_REMINDER, { routeDate: today, barnBy: 510, today });
  eq('the words', [w.title, w.body], ['Tap GO in HSF when you leave the barn', 'You were due at the barn by 8:30 AM. GO starts your route and your location.']);
  ok('urgent: a 6 AM barn time is inside quiet hours', (DRIVER_NOTIFY_KINDS.find((k) => k.category === 'DRIVER_GO_REMINDER') || {}).urgent === true);
}

console.log('\n== went dark while driving ==');
{
  const now = Date.now();
  const J = (extra) => judgeLocation({ driverName: 'Warrick Chalmers', report: { state: { provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' } },
    departed: true, now, goAt: iso(now - 120 * 60000), ...extra });
  eq('driving 20 min, last fix 18 min ago: STALE', (J({ lastFixAt: iso(now - 18 * 60000), drivingSince: iso(now - 20 * 60000), nativeSession: true }) || {}).problem, 'STALE');
  eq('at a stop (no driving-since): nothing, the truck is still', J({ lastFixAt: iso(now - 40 * 60000), drivingSince: null, nativeSession: false }), null);
  eq('fix 5 min ago: fine', J({ lastFixAt: iso(now - 5 * 60000), drivingSince: iso(now - 30 * 60000), nativeSession: true }), null);
  ok('STALE is severe', SEVERE_PROBLEMS.includes('STALE') && STALE_MINUTES === 15);

  const { raw, db } = freshDb();
  await driverDay(raw, 'warrick', { departedMin: 120 });
  await driverDay(raw, 'sam', { departedMin: 120 });
  for (const id of ['warrick', 'sam']) {
    ins(raw, 'driver_tracking_sessions', { id: 'trk_' + id, driver_id: 'drv_' + id, route_id: 'rte_' + id, delivery_date: today,
      started_at: iso(now - 119 * 60000), started_by: 'DEPARTED', provider: 'NATIVE_BACKGROUND', is_practice: 0, device_id: 'dev_' + id,
      created_at: iso(), updated_at: iso() });
    ins(raw, 'driver_locations', { id: 'loc_' + id, session_id: 'trk_' + id, driver_id: 'drv_' + id, delivery_date: today,
      recorded_at: iso(now - 30 * 60000), received_at: iso(now - 30 * 60000), created_at: iso(), lat: 34.2, lng: -84.1, accuracy_m: 8,
      source: 'NATIVE_BACKGROUND', quality: 'GOOD' });
    await post(db, id, { action: 'PERMISSION', provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS', precision: 'PRECISE' });
  }
  /* Warrick finished stop 1 25 min ago and is driving; Sam arrived at his stop 28 min ago and is stacking. */
  ins(raw, 'completion_events', { event_id: 'ev_w', route_stop_id: 'stp_warrick', event_type: 'COMPLETE', client_created_at: iso(now - 25 * 60000), server_received_at: iso() });
  ins(raw, 'completion_events', { event_id: 'ev_s', route_stop_id: 'stp_sam', event_type: 'ARRIVED', client_created_at: iso(now - 28 * 60000), server_received_at: iso() });
  const probs = await locationProblems(db, { now });
  const will = probs.find((p) => p.driver_id === 'drv_warrick') || {};
  eq('Warrick (driving, silent): STALE, severe', [will.problem, will.severe], ['STALE', true]);
  eq('  his draft text asks him to open the app (new wording: owner OK first)', will.driver_text, locationStaleText('Warrick'));
  eq('Sam (at a stop, still): nothing', probs.find((p) => p.driver_id === 'drv_sam') || null, null);
}

console.log('\n== the screens ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  ok('location OFF: a red banner on every screen with OPEN SETTINGS (the iPhone app) or the steps (web)',
     /data-loc-off="1"/.test(app) && /href="app-settings:" data-loc-settings="1">OPEN SETTINGS/.test(app) && /Safari Websites/.test(app));
  ok('never asked / While Using: one full screen with ALLOW LOCATION / OPEN SETTINGS, and Not now',
     /data-loc-ask-sheet=/.test(app) && /btn\('ALLOW LOCATION', 'loc-ask'/.test(app) && /btn\('Not now', 'loc-later'/.test(app));
  ok('an iPhone in the browser on route day before GO: one full screen, GET THE APP',
     /data-loc-getapp-sheet="1"/.test(app) && /GET THE APP/.test(app) && /'getapp-later'/.test(app));
  ok('all of it above every screen, never in Practice', /main\.innerHTML = locationLiveLineHtml\(\{ noLiveLine: !!view\.noLiveLine \}\) \+ \(view\.html \|\| ''\);/.test(app) &&
     /function locationLiveLineHtml\(opts\) \{\n    if \(practiceState\.active\) return '';/.test(app));
  const shared = readFileSync(join(ROOT, 'driver-shared.mjs'), 'utf8');
  ok('on opening and on every return: foreground check, start-if-GO-but-not-sharing, barn geofence',
     /location\.foreground\(/.test(shared) && /startIfLeftButNotSharing\(\)/.test(shared) && /checkBarnGeofence\(\)/.test(shared));
  ok('  the barn check runs every minute while the app is open, never before his barn time - 60 min',
     /setInterval\(\(\) => \{ if \(document\.visibilityState === 'visible'\) checkBarnGeofence\(\); \}, 60000\)/.test(shared) && /barnMin - 60/.test(shared));
  const cur = readFileSync(join(ROOT, 'functions/api/driver/route/current.js'), 'utf8');
  ok('the phone is sent the barn’s point', /lat: barnRow\.latitude, lng: barnRow\.longitude/.test(cur));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
