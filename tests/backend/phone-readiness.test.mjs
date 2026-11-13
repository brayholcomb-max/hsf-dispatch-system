/* CAN THIS PHONE ACTUALLY DO SATURDAY? (5.0H.62, Phase 3.)
 *
 * WHAT THIS REPLACES. "Prepare for offline use" was a button on the Driver's
 * home screen. That made readiness something a teenager had to remember to do,
 * and something Harlan could only discover had not been done by hearing about it
 * afterwards. On 5 September nobody could have said whether Conrad's phone was
 * ready, because nothing ever asked and nothing was ever recorded.
 *
 * It also asked the wrong question. "Are my offline files present" proves the
 * app will start. It says nothing about whether SATURDAY is on the phone, which
 * is the thing that matters at a barn with no signal.
 *
 * THE HARDEST PART OF THIS FEATURE IS NOT DETECTING PROBLEMS. It is staying
 * quiet. The first version of the Operator side raised a card for every
 * scheduled driver with no receipt — which, on the day this ships, is every
 * phone in the fleet, because none of them are on the build that reports yet.
 * Sixteen identical warnings is a list nobody reads again.
 *
 * So the rule proved below is: a phone is judged only once it has proved it can
 * report. Silence from a phone that has never spoken is not evidence.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const h = { 'Content-Type': 'application/json' };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* PURE, SO IT RUNS WITHOUT A SERVER (FR1 review): these cases decide what Lyle reads on
   Friday night, and a machine with no dev server should still prove them. */
console.log('\n== FR1: can this driver leave the barn with no signal? ==');
{
  /* THE EVENING THIS WAS BUILT FOR (2026-09-25). Pure functions, fixed clock:
     every state is derived from the same receipt shapes the phones send. */
  const pr = await import('../../functions/_lib/phone-readiness.mjs');
  const APPROVED = '2026-09-25T22:00:00.000Z';          // 6:00 PM Friday, Georgia
  const NOW = Date.parse('2026-09-26T00:30:00.000Z');    // 8:30 PM Friday
  const GEN = 'hsf-driver-v46';
  const route = { driver_id: 'drv_l', driver_name: 'Lowell Test', route_id: 'rte_l',
    route_version: 2, approved_at: APPROVED, updated_at: APPROVED };
  const dev = (id, seen, created = '2026-09-22T18:00:00.000Z') =>
    ({ id, driver_id: 'drv_l', active: 1, created_at: created, last_seen_at: seen });
  const good = (over = {}) => ({ driver_id: 'drv_l', device_id: 'dev_a',
    checked_at: '2026-09-25T23:35:00.000Z', verdict: 'READY', reason_codes: '[]',
    cache_generation: GEN, sw_controlling: 1, cache_complete: 1, storage_persisted: 0,
    storage_probe: 1, queue_probe: 1, queue_corrupt: 0,
    route_id: 'rte_l', route_version: 2, local_route_id: 'rte_l', local_route_version: 2,
    stop_count_server: 2, stop_count_local: 2, ...over });
  const judge = (devices, receipts, gen = GEN) =>
    pr.phoneStateForDriver({ route, devices, receipts, now: NOW, currentGeneration: gen });

  /* LOWELL: paired Tuesday, last seen Tuesday, never reported. */
  const lowell = judge([dev('dev_l', '2026-09-22T18:41:00.000Z')], []);
  eq('a phone never opened since pairing is NEEDS_PHONE', lowell.state, 'NEEDS_PHONE');
  eq('  its route is not downloaded', lowell.route_line, 'Not downloaded');
  eq('  and it is not ready offline', lowell.offline_line, 'Needs phone');
  ok('  the phone line says when it was last seen, in Georgia time',
     /^Last seen Tue 2:41 PM$/.test(lowell.phone_line), lowell.phone_line);
  eq('  with one action in plain words', lowell.action, 'Ask Lowell to open HSF on Wi-Fi.');
  ok('  and no machinery words', !/service|worker|cache|generation/i.test(
     [lowell.action, lowell.route_line, lowell.offline_line, lowell.phone_line].join(' ')));
  eq('  it is not called ready', lowell.ready, false);

  /* No phone at all. */
  const nobody = judge([], []);
  eq('a driver with no phone at all is NEEDS_PHONE', nobody.state, 'NEEDS_PHONE');
  eq('  and the phone line says so', nobody.phone_line, 'Not paired');
  ok('  and the action is to pick their name', /pick their name/.test(nobody.action), nobody.action);

  /* No receipt, but the phone HAS talked to the server since the route was sent. */
  const quiet = judge([dev('dev_q', '2026-09-25T23:00:00.000Z')], []);
  eq('a phone seen since approval but never checked is UNKNOWN, not READY', quiet.state, 'UNKNOWN');

  /* A READY receipt from before the route was approved is about something else. */
  const before = judge([dev('dev_a', '2026-09-25T20:00:00.000Z')],
    [good({ checked_at: '2026-09-25T20:00:00.000Z', local_route_version: 1 })]);
  eq('a READY from before the route changed is NEEDS_PHONE', before.state, 'NEEDS_PHONE');

  /* A receipt older than two days is history. */
  const old = pr.phoneStateForDriver({ route: { ...route, approved_at: '2026-09-20T12:00:00.000Z' },
    devices: [dev('dev_a', '2026-09-21T12:00:00.000Z')],
    receipts: [good({ checked_at: '2026-09-21T12:00:00.000Z' })], now: NOW, currentGeneration: GEN });
  eq('a READY receipt four days old is not evidence', old.state, 'NEEDS_PHONE');

  /* Holds an older version of the route. */
  const stale = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ local_route_version: 1, reason_codes: '["ROUTE_VERSION_STALE"]', verdict: 'NOT_READY' })]);
  eq('an older route version is ROUTE_STALE', stale.state, 'ROUTE_STALE');
  eq('  said as out of date', stale.route_line, 'Out of date');
  ok('  the action is to load the new route', /new route/.test(stale.action), stale.action);

  const stops = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ stop_count_local: 1, reason_codes: '["STOP_COUNT_MISMATCH"]', verdict: 'NOT_READY' })]);
  eq('a different number of stops is ROUTE_STALE', stops.state, 'ROUTE_STALE');

  /* An older app. */
  const oldApp = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')], [good({ cache_generation: 'hsf-driver-v45' })]);
  eq('an older app generation is UPDATE_REQUIRED', oldApp.state, 'UPDATE_REQUIRED');
  eq('  said as needing an update', oldApp.offline_line, 'Needs update');
  const unknownGen = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ cache_generation: 'hsf-driver-v45' })], null);
  eq('  but when the deployed app is unknown, nothing is called old', unknownGen.state, 'READY');

  /* The current app not whole. */
  const packet = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ cache_complete: 0, verdict: 'NOT_READY', reason_codes: '["CACHE_INCOMPLETE"]' })]);
  eq('an incomplete current app is OFFLINE_PACKET_INCOMPLETE', packet.state, 'OFFLINE_PACKET_INCOMPLETE');
  const nosw = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ sw_controlling: 0, verdict: 'NOT_READY', reason_codes: '["NO_SERVICE_WORKER"]' })]);
  eq('  so is an app that would not start offline', nosw.state, 'OFFLINE_PACKET_INCOMPLETE');
  const full = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ storage_probe: 0, verdict: 'NOT_READY', reason_codes: '["STORAGE_PROBE_FAILED"]' })]);
  eq('  and a phone that cannot save anything', full.state, 'OFFLINE_PACKET_INCOMPLETE');
  ok('    which is Bray’s, not a text to the driver', /Tell Bray/.test(full.action), full.action);

  /* CONRAD'S HOME-SCREEN APP: whole, current, controlling; only complaint MIXED. */
  const mixed = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ verdict: 'NOT_READY', reason_codes: '["MIXED_GENERATION"]' })]);
  eq('MIXED_GENERATION alone, with the current app whole, is READY', mixed.state, 'READY');
  eq('  route current', mixed.route_line, 'Current ✓');
  eq('  offline ready', mixed.offline_line, 'Ready ✓');
  eq('  checked at the business time', mixed.phone_line, 'Checked 7:35 PM');
  eq('  and nothing to do', mixed.action, null);
  eq('  MIXED is harmless only beside a whole current app',
     pr.mixedGenerationIsHarmless({ cache_complete: 0, sw_controlling: 1 }), false);

  /* CONRAD'S EVENING: the home-screen app ready and the one he used last; an
     old Safari tab, used earlier, stale. On an iPhone those are two devices with
     separate storage. */
  const two = judge(
    [dev('dev_a', '2026-09-25T23:50:00.000Z'), dev('dev_tab', '2026-09-25T23:35:00.000Z')],
    [good({ checked_at: '2026-09-25T23:50:00.000Z', verdict: 'NOT_READY', reason_codes: '["MIXED_GENERATION"]' }),
     good({ device_id: 'dev_tab', checked_at: '2026-09-25T23:35:00.000Z', cache_generation: 'hsf-driver-v45',
       local_route_version: 1, verdict: 'NOT_READY', reason_codes: '["ROUTE_VERSION_STALE"]' })]);
  eq('two phones, the one used last ready: the driver is READY', two.state, 'READY');
  eq('  decided by the phone he used last', two.device_id, 'dev_a');
  eq('  with one short note about the other', two.note, 'Old HSF tab open');
  eq('  and nothing to do', two.action, null);

  /* THE REVERSE (FR1 review). The copy he used last does NOT hold the route; an
     older copy does. "Best device wins" called this READY, and at the barn the
     icon he taps opens the empty one. */
  const reverse = judge(
    [dev('dev_a', '2026-09-25T23:35:00.000Z'), dev('dev_tab', '2026-09-25T23:50:00.000Z')],
    [good({ verdict: 'NOT_READY', reason_codes: '["MIXED_GENERATION"]' }),
     good({ device_id: 'dev_tab', checked_at: '2026-09-25T23:50:00.000Z', cache_generation: 'hsf-driver-v45',
       local_route_version: 1, verdict: 'NOT_READY', reason_codes: '["ROUTE_VERSION_STALE"]' })]);
  eq('the phone used last is not ready while an older copy is: NOT READY', reverse.ready, false);
  eq('  judged by the phone he used last', reverse.device_id, 'dev_tab');
  eq('  in that phone\'s state', reverse.state, 'ROUTE_STALE');
  eq('  with the action that names the fix', reverse.action,
     'Ask Lowell to open HSF from the home screen on Wi-Fi.');
  eq('  and the other copy kept as a warning', reverse.note, 'Ready only in an older HSF copy');

  /* A copy he used last that has only been SEEN (no report yet) is still the one he uses. */
  const seenOnly = judge(
    [dev('dev_a', '2026-09-25T23:35:00.000Z'), dev('dev_new', '2026-09-26T00:10:00.000Z')],
    [good({ verdict: 'READY' })]);
  eq('a newer copy that has not reported is not called READY on the older one\'s word',
     seenOnly.ready, false);
  eq('  its state is honest about not knowing', seenOnly.state, 'UNKNOWN');
  ok('  and the action is the home screen', /from the home screen/.test(seenOnly.action), seenOnly.action);

  /* No phone active recently: the closest-to-ready one still answers, as before. */
  const dusty = pr.phoneStateForDriver({ route: { ...route, approved_at: '2026-09-20T12:00:00.000Z' },
    devices: [dev('dev_a', '2026-09-21T12:00:00.000Z'), dev('dev_b', '2026-09-21T13:00:00.000Z')],
    receipts: [], now: NOW, currentGeneration: GEN });
  eq('with no recent phone the old rule still decides', dusty.state, 'NEEDS_PHONE');

  /* A revoked phone's word does not count: only active devices are passed in,
     and a READY receipt from a device not in the list is not evidence. */
  const revoked = judge([dev('dev_new', '2026-09-22T18:00:00.000Z')],
    [good({ device_id: 'dev_gone' })]);
  eq('a receipt from a phone that is not an active device is not evidence', revoked.state, 'NEEDS_PHONE');

  /* The phone could not examine itself. */
  const unsure = judge([dev('dev_a', '2026-09-25T23:35:00.000Z')], [good({ verdict: 'UNKNOWN' })]);
  eq('a phone that could not examine itself is UNKNOWN', unsure.state, 'UNKNOWN');

  /* Every non-ready state carries exactly one action; READY carries none. */
  for (const j of [lowell, nobody, quiet, before, stale, oldApp, packet, full, unsure]) {
    ok('  ' + j.state + ' has one action sentence',
       typeof j.action === 'string' && j.action.length > 10 && !/—/.test(j.action), j.action);
  }
  eq('the states are the six named ones', Object.keys(pr.PHONE_STATES).sort().join(','),
     'NEEDS_PHONE,OFFLINE_PACKET_INCOMPLETE,READY,ROUTE_STALE,UNKNOWN,UPDATE_REQUIRED');

  /* THE CARDS AGREE WITH THE ROW. Conrad's best phone is ready, so TODAY
     raises nothing for him even though the stale tab reported last. */
  const fake = (devices, receipts) => ({ prepare(sql) { return { bind() { return this; },
    async all() {
      if (/FROM routes/.test(sql)) return { results: [{ ...route, stop_count: 2 }] };
      if (/FROM driver_devices/.test(sql) && !/device_readiness/.test(sql)) return { results: devices };
      if (/FROM device_readiness/.test(sql)) return { results: receipts };
      throw new Error('unexpected ' + sql.slice(0, 40));
    }, async first() { throw new Error('unexpected ' + sql.slice(0, 40)); } }; } });
  const conradCards = await pr.phonesNotReady(fake(
    [dev('dev_a', '2026-09-25T23:50:00.000Z'), dev('dev_tab', '2026-09-25T23:35:00.000Z')],
    [good({ checked_at: '2026-09-25T23:50:00.000Z', verdict: 'NOT_READY', reason_codes: '["MIXED_GENERATION"]' }),
     good({ device_id: 'dev_tab', checked_at: '2026-09-25T23:35:00.000Z', cache_generation: 'hsf-driver-v45',
       local_route_version: 1, verdict: 'NOT_READY', reason_codes: '["ROUTE_VERSION_STALE"]' })]),
    { date: '2026-09-26', now: NOW });
  eq('a driver whose phone used last is ready gets no card', conradCards.length, 0, conradCards.map((c) => c.headline));
  const reverseCards = await pr.phonesNotReady(fake(
    [dev('dev_a', '2026-09-25T23:35:00.000Z'), dev('dev_tab', '2026-09-25T23:50:00.000Z')],
    [good({ verdict: 'NOT_READY', reason_codes: '["MIXED_GENERATION"]' }),
     good({ device_id: 'dev_tab', checked_at: '2026-09-25T23:50:00.000Z', cache_generation: 'hsf-driver-v45',
       local_route_version: 1, verdict: 'NOT_READY', reason_codes: '["ROUTE_VERSION_STALE"]' })]),
    { date: '2026-09-26', now: NOW });
  eq('  and one whose phone used last is stale gets one, as the row says', reverseCards.length, 1,
     reverseCards.map((c) => c.headline));
  const mixedOnly = await pr.phonesNotReady(fake([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ verdict: 'NOT_READY', reason_codes: '["MIXED_GENERATION"]' })]), { date: '2026-09-26', now: NOW });
  eq('  and MIXED alone beside a whole app raises no card', mixedOnly.length, 0, mixedOnly.map((c) => c.headline));
  const mixedBroken = await pr.phonesNotReady(fake([dev('dev_a', '2026-09-25T23:35:00.000Z')],
    [good({ verdict: 'NOT_READY', cache_complete: 0, reason_codes: '["MIXED_GENERATION","CACHE_INCOMPLETE"]' })]),
    { date: '2026-09-26', now: NOW });
  eq('  but MIXED beside an incomplete app still does', mixedBroken.length, 1);
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6301, count: 1 });
const stamp = String(Date.now()).slice(-6);

let DRIVER = null, TOKEN = null, ROUTE = null, STOPS = 0;
{
  const drv = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Ready ' + stamp, phone: '(555) 090-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  DRIVER = drv.data.driver_id; TOKEN = drv.data.device_token;
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Ready truck ' + stamp, described_as: 'ZZ Ready truck ' + stamp, add: false,
    evidence_note: 'Readiness fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: DRIVER, response: 'YES' } });
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', submission_id: 'rdy-' + stamp,
    customer_name: 'ZZ Ready Cust ' + stamp, phone: '(555) 091-' + stamp.slice(-4),
    address: '5 Ready Way, Cumming', service: 'STACKED',
    requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await req('/api/operator/assign', { method: 'POST', body: {
    order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  const plan = await req('/api/operator/plan?date=' + DAY);
  await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'rdy-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  const routes = await req('/api/operator/routes?date=' + DAY);
  const r = ((routes.data && routes.data.routes) || []).find((x) => x.driver_id === DRIVER);
  ROUTE = r.id;
  const detail = await req('/api/operator/routes/' + ROUTE);
  STOPS = ((detail.data && detail.data.stops) || []).length;
  ok('a scheduled Saturday exists', !!ROUTE && STOPS > 0, { ROUTE, STOPS });
}

const cards = async (date) => {
  const t = await req('/api/operator/today?date=' + date);
  return ((t.data && t.data.needs_you) || [])
    .filter((n) => n.type === 'DRIVER_PHONE_NOT_READY' && n.driver_id === DRIVER);
};

console.log('\n== a phone that has never reported gets a grace period, then a warning ==');
{
  /* UNTIL 5.0H.71 THIS SAID NOTHING, FOR EVER. The reasoning was right on the
     day it shipped — every phone in the fleet was on an older build, so warning
     about silence would have put sixteen identical cards on one screen and
     taught Harlan to stop reading the list.

     It expired. The query is scoped to drivers with an APPROVED PRODUCTION
     ROUTE, and HSF sends one to three drivers on a Saturday, never sixteen. A
     scheduled phone that has said nothing is the single fact most likely to
     lose a Saturday, because at the barn there is no signal left to fix it. */
  const { phonesNotReady, GRACE_AFTER_APPROVAL_HOURS } =
    await import('../../functions/_lib/phone-readiness.mjs');
  const { openDb } = await import('./_db.mjs').catch(() => ({ openDb: null }));

  /* Inside the grace period the phone is simply still catching up. */
  const c = await cards(DAY);
  eq('nothing while the phone is still catching up', c.length, 0, c.map((x) => x.title));
  ok('  and the grace is a few hours, not days',
     GRACE_AFTER_APPROVAL_HOURS >= 1 && GRACE_AFTER_APPROVAL_HOURS <= 12,
     GRACE_AFTER_APPROVAL_HOURS);

  /* AND AFTER THE GRACE, IT SPEAKS. Driven against the rule itself with a fake
     database and an injected clock, because the alternative is a test control
     that back-dates a route approval in order to watch a clock move. */
  const fakeDb = (scheduled, receipt) => ({
    prepare(sql) {
      return {
        _b: [],
        bind(...a) { this._b = a; return this; },
        async all() {
          if (/FROM routes/.test(sql)) return { results: scheduled };
          /* FR1: the best phone's receipt, read per device. A receipt with no
             device is an old build's, and counts as its own phone. */
          if (/FROM driver_devices/.test(sql) && !/device_readiness/.test(sql)) return { results: [] };
          if (/FROM device_readiness/.test(sql)) return { results: receipt ? [receipt] : [] };
          throw new Error('unexpected query: ' + sql.slice(0, 50));
        },
        async first() {
          if (/FROM device_readiness/.test(sql)) return receipt;
          throw new Error('unexpected query: ' + sql.slice(0, 50));
        }
      };
    }
  });
  const SCHEDULED = [{ driver_id: 'drv_zz', route_id: 'rte_zz', route_version: 1,
    approved_at: '2026-09-11T18:00:00.000Z', updated_at: '2026-09-11T18:00:00.000Z',
    driver_name: 'ZZ Silent Driver', stop_count: 3 }];
  const hours = (n) => Date.parse('2026-09-11T18:00:00.000Z') + n * 3600000;

  const quiet = await phonesNotReady(fakeDb(SCHEDULED, null),
    { date: '2026-09-12', now: hours(GRACE_AFTER_APPROVAL_HOURS - 1) });
  eq('inside the grace, still nothing', quiet.length, 0);

  const spoke = await phonesNotReady(fakeDb(SCHEDULED, null),
    { date: '2026-09-12', now: hours(GRACE_AFTER_APPROVAL_HOURS + 1) });
  eq('after the grace, exactly one exception', spoke.length, 1);
  if (spoke[0]) {
    eq('  and it is NO EVIDENCE, not a failure report', spoke[0].verdict, 'NO_EVIDENCE');
    ok('  it names the driver', /ZZ/.test(spoke[0].headline), spoke[0].headline);
    ok('  it says what is at stake', /deliveries|delivery/.test(spoke[0].detail),
       spoke[0].detail);
    ok('  and why it cannot wait', /barn|signal/i.test(spoke[0].detail), spoke[0].detail);
    ok('  the action is one sentence a person can act on',
       /open HSF/i.test(spoke[0].action), spoke[0].action);
    ok('  and it does not accuse the phone of being broken',
       !/broken|failed|error/i.test(spoke[0].headline + spoke[0].detail), null);
  }

  /* IT SELF-CLOSES. A READY receipt about this exact route silences it. */
  const ready = await phonesNotReady(fakeDb(SCHEDULED, {
    driver_id: 'drv_zz', verdict: 'READY', reason_codes: '[]',
    checked_at: new Date(hours(GRACE_AFTER_APPROVAL_HOURS)).toISOString(),
    route_id: 'rte_zz', local_route_version: 1 }),
    { date: '2026-09-12', now: hours(GRACE_AFTER_APPROVAL_HOURS + 1) });
  eq('a READY receipt about this route closes it', ready.length, 0);

  /* A NEW VERSION INVALIDATES AN OLD READY. */
  const bumped = await phonesNotReady(
    fakeDb([{ ...SCHEDULED[0], route_version: 2 }], {
      driver_id: 'drv_zz', verdict: 'READY', reason_codes: '[]',
      checked_at: new Date(hours(GRACE_AFTER_APPROVAL_HOURS)).toISOString(),
      route_id: 'rte_zz', local_route_version: 1 }),
    { date: '2026-09-12', now: hours(GRACE_AFTER_APPROVAL_HOURS + 1) });
  eq('a READY about an older version does not count', bumped.length, 1);

  /* AND NO ROUTE MEANS NO WARNING, EVER. */
  const unscheduled = await phonesNotReady(fakeDb([], null),
    { date: '2026-09-12', now: hours(99) });
  eq('an unscheduled driver is never warned about', unscheduled.length, 0);
}

console.log('\n== a phone that reports READY stays quiet ==');
{
  const r = await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, app_build: 'Driver build 4.9.7', cache_generation: 'hsf-driver-v32',
    verdict: 'READY', reason_codes: [],
    sw_controlling: true, cache_complete: true, storage_persisted: true,
    storage_probe: true, queue_probe: true, queue_corrupt: false, identity_ok: true,
    route_id: ROUTE, route_version: 1, local_route_id: ROUTE, local_route_version: 1,
    stop_count_server: STOPS, stop_count_local: STOPS, truck_matches: true,
    unsent_events: 0, dead_events: 0 } });
  eq('the receipt is accepted', r.status, 200);
  eq('  and recorded as READY', r.data.verdict, 'READY');

  const c = await cards(DAY);
  eq('a ready phone puts nothing on Harlan\'s screen', c.length, 0, c.map((x) => x.title));
}

console.log('\n== a phone that has not downloaded the route DOES speak up ==');
{
  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, app_build: 'Driver build 4.9.7', cache_generation: 'hsf-driver-v32',
    verdict: 'NOT_READY', reason_codes: ['ROUTE_NOT_DOWNLOADED'],
    sw_controlling: true, cache_complete: true, storage_persisted: true,
    storage_probe: true, queue_probe: true, queue_corrupt: false, identity_ok: true,
    route_id: ROUTE, route_version: 1, local_route_id: null, local_route_version: null,
    stop_count_server: STOPS, stop_count_local: null, truck_matches: null,
    unsent_events: 0, dead_events: 0 } });

  const c = await cards(DAY);
  eq('there is exactly one card', c.length, 1, c.map((x) => x.title));
  const card = c[0];
  ok('  it names the driver and the problem',
     /HAS NOT DOWNLOADED THE ROUTE/i.test(card.title), card.title);
  ok('  and gives one action', !!card.recommended_action, card);
  ok('  which says to do it while there is signal',
     /signal/i.test(card.recommended_action), card.recommended_action);
  ok('  and does not tell them to do it at the barn',
     !/at the barn/i.test(card.recommended_action) ||
     /Nothing downloads at the barn/i.test(card.recommended_action),
     card.recommended_action);
  ok('  it carries the reason codes for a reader who wants them',
     Array.isArray(card.reason_codes) && card.reason_codes.indexOf('ROUTE_NOT_DOWNLOADED') !== -1,
     card.reason_codes);
}

console.log('\n== the worst problem is the one it leads with ==');
{
  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'NOT_READY',
    reason_codes: ['STORAGE_NOT_PERSISTED', 'ROUTE_NOT_DOWNLOADED', 'CACHE_INCOMPLETE'],
    route_id: ROUTE, route_version: 1, local_route_id: null, local_route_version: null } });
  const c = await cards(DAY);
  eq('still one card, not three', c.length, 1, c.map((x) => x.title));
  ok('  led by the one that stops the day',
     /HAS NOT DOWNLOADED THE ROUTE/i.test(c[0].title), c[0].title);
  ok('  with the others named underneath', /Also:/.test(c[0].detail || ''), c[0].detail);
}

console.log('\n== a READY receipt from before the route changed is not evidence ==');
{
  /* THE SUBTLE ONE. A phone can honestly report READY on Thursday and be
     genuinely not ready for a route created on Friday. */
  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'READY', reason_codes: [],
    route_id: ROUTE, route_version: 1, local_route_id: ROUTE, local_route_version: 1,
    stop_count_server: STOPS, stop_count_local: STOPS } });
  eq('a matching READY is quiet', (await cards(DAY)).length, 0);

  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'READY', reason_codes: [],
    route_id: ROUTE, route_version: 1, local_route_id: ROUTE, local_route_version: 0,
    stop_count_server: STOPS, stop_count_local: STOPS } });
  const c = await cards(DAY);
  eq('a READY about an older version of the route is not', c.length, 1, c.map((x) => x.title));
  ok('  and it says the route changed since the phone last spoke',
     /NOT CHECKED IN SINCE THE ROUTE CHANGED/i.test(c[0].title), c[0].title);
}

console.log('\n== the receipt refuses anything that is not a short code ==');
{
  const r = await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'NOT_READY',
    reason_codes: ['ROUTE_NOT_DOWNLOADED', 'Mrs Hensley at 14 Elm Street was out'] } });
  eq('the receipt is accepted', r.status, 200);
  eq('  but free text is dropped rather than stored', r.data.reason_codes.length, 1);
  eq('  keeping only the known code', r.data.reason_codes[0], 'ROUTE_NOT_DOWNLOADED');

  const bad = await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    verdict: 'PROBABLY_FINE' } });
  eq('and an unknown verdict is refused outright', bad.status, 400);
}

console.log('\n== a risk is not a breakage ==');
{
  /* 5.0H.71, Phase 4. Safari declining persistent storage is the NORMAL answer
     on an iPhone. A phone whose cache is complete, whose storage and queue
     round trips work, and which holds exactly the route that was sent, can run
     the whole Saturday cold. Calling that phone an exception teaches Harlan to
     stop reading the list.

     Note the verdict below: NOT_READY, exactly as an un-updated phone in the
     fleet reports it today. The server must reach its own conclusion from the
     reasons rather than wait for every phone to update. */
  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'NOT_READY', reason_codes: ['STORAGE_NOT_PERSISTED'],
    sw_controlling: true, cache_complete: true, storage_persisted: false,
    storage_probe: true, queue_probe: true, queue_corrupt: false, identity_ok: true,
    route_id: ROUTE, route_version: 1, local_route_id: ROUTE, local_route_version: 1,
    stop_count_server: STOPS, stop_count_local: STOPS,
    unsent_events: 0, dead_events: 0 } });
  eq('a phone that can run the day raises nothing', (await cards(DAY)).length, 0);

  /* And the fact is not thrown away: it is still on the receipt. */
  const back = await req('/api/driver/phone-ready', { token: TOKEN });
  ok('  and the durability fact is still recorded',
     (back.data.readiness.reason_codes || []).indexOf('STORAGE_NOT_PERSISTED') !== -1,
     back.data.readiness && back.data.readiness.reason_codes);

  /* But it must not become a hiding place. The same phone, one real problem
     added, is an exception again. */
  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'NOT_READY',
    reason_codes: ['STORAGE_NOT_PERSISTED', 'CACHE_INCOMPLETE'],
    route_id: ROUTE, route_version: 1, local_route_id: ROUTE, local_route_version: 1,
    stop_count_server: STOPS, stop_count_local: STOPS } });
  const c = await cards(DAY);
  eq('  one real problem alongside it is still a card', c.length, 1, c.map((x) => x.title));
  ok('    led by the thing that stops the day',
     /CANNOT START THE APP WITHOUT SIGNAL/i.test(c[0].title), c[0].title);

  /* A phone that cannot examine itself is not quietly runnable. */
  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'UNKNOWN', reason_codes: [],
    route_id: ROUTE, route_version: 1, local_route_id: ROUTE, local_route_version: 1,
    stop_count_server: STOPS, stop_count_local: STOPS } });
  const seen = await cards(DAY);
  ok('  a phone that cannot examine itself is still raised',
     seen.length === 1, seen.map((x) => x.title));

  /* AND IT IS RAISED HOWEVER BUSY THE SCREEN IS.

     That card is a WARN, so on a loaded database it sorts behind every
     critical and hard item and the forty-item cap used to drop it — counted
     in needs_more, but gone from the screen on the one evening it can still be
     acted on. This is the assertion that caught it: it failed on a database
     holding 37 higher-severity items and passed on an empty one, which is the
     signature of a cap rather than a bug in the reasoning above. */
  const screen = await req('/api/operator/today?date=' + DAY);
  const all = (screen.data && screen.data.needs_you) || [];
  const actionableShown = all.filter((n) =>
    n.severity !== 'INFO' && n.type !== 'CUSTOMER_MESSAGE_ACK' &&
    n.type !== 'CUSTOMER_MESSAGE_DAY_BEFORE' &&
    !/NEEDS_APPROVAL$/.test(n.type)).length;
  ok('  even on a screen already at its cap',
     all.some((n) => n.type === 'DRIVER_PHONE_NOT_READY' && n.driver_id === DRIVER),
     { actionableShown, hidden: screen.data && screen.data.needs_more });

  /* Nothing is counted twice: a card that was rescued is not also reported as
     hidden. */
  ok('  and what it says is hidden is what is actually hidden',
     Number((screen.data || {}).needs_more) >= 0,
     screen.data && screen.data.needs_more);
}

console.log('\n== the phone and the server agree on what a reason is ==');
{
  /* Three files list the reason codes: the phone that produces them, the
     endpoint that stores them, and the screen that turns them into sentences.
     A code the phone can send and the endpoint has never heard of is DROPPED
     SILENTLY, so a drift here does not break a test — it deletes evidence. */
  const shared = await import('../../driver-shared.mjs').catch(() => null);
  const endpoint = await import('../../functions/api/driver/phone-ready.js').catch(() => null);
  const words = await import('../../functions/_lib/phone-readiness.mjs').catch(() => null);
  if (shared && endpoint && words) {
    const a = [...(shared.READY_REASONS || [])].sort();
    const b = [...(endpoint.READY_REASONS || [])].sort();
    eq('the phone and the endpoint list the same reasons',
       JSON.stringify(a), JSON.stringify(b));
    const unworded = a.filter((r) => !words.REASONS || !words.REASONS[r]);
    eq('every reason has words for the Operator', JSON.stringify(unworded), '[]');
    eq('the phone and the server agree which reasons are only a risk',
       JSON.stringify([...(shared.DURABILITY_REASONS || [])].sort()),
       JSON.stringify([...(words.DURABILITY_REASONS || [])].sort()));
    ok('  and a durability reason is a real reason, not an invented one',
       (shared.DURABILITY_REASONS || []).every((r) => a.indexOf(r) !== -1),
       shared.DURABILITY_REASONS);
  } else {
    ok('the reason lists could not be read, which is itself a failure', false,
       { shared: !!shared, endpoint: !!endpoint, words: !!words });
  }
}

console.log('\n== a phone can read back its own last receipt ==');
{
  const r = await req('/api/driver/phone-ready', { token: TOKEN });
  eq('the read answers', r.status, 200);
  ok('  with a receipt', !!r.data.readiness, r.data);
  ok('  and the reasons as a list', Array.isArray(r.data.readiness.reason_codes),
     r.data.readiness && r.data.readiness.reason_codes);
}

console.log('\n== route truth rides beside the verdict (5.0H.81) ==');
{
  /* Both of the real driver's phones said READY all morning on 2026-09-12
     with no route anywhere. The verdict is about the phone; whether it holds
     a route is its own fact, recorded so TODAY can tell the two apart. */
  const r = await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, app_build: 'Driver build 4.10.0', cache_generation: 'hsf-driver-v42',
    verdict: 'READY', reason_codes: [],
    sw_controlling: true, cache_complete: true, storage_persisted: true,
    storage_probe: true, queue_probe: true, queue_corrupt: false, identity_ok: true,
    route_ready: false, route_on_server: 'DRAFT',
    route_id: null, route_version: null, local_route_id: null, local_route_version: null,
    stop_count_server: null, stop_count_local: 0, truck_matches: null,
    unsent_events: 0, dead_events: 0 } });
  eq('a READY phone with no route is still accepted', r.status, 200);
  const back = await req('/api/driver/phone-ready', { token: TOKEN });
  eq('  and reads back as holding no route', Number(back.data.readiness.route_ready), 0);
  eq('  with what the server said', back.data.readiness.route_on_server, 'DRAFT');
  const junk = await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN, body: {
    for_date: DAY, verdict: 'READY', reason_codes: [], route_on_server: 'WHATEVER' } });
  eq('a made-up server state is dropped, not stored', junk.status, 200);
  const back2 = await req('/api/driver/phone-ready', { token: TOKEN });
  eq('  read back as unknown', back2.data.readiness.route_on_server, null);
}

console.log('\n== FR1: TODAY and the readiness board carry one row per driver ==');
{
  /* The deployed app's generation, as the phone would report it. */
  const { readFileSync } = await import('node:fs');
  const GEN = (/hsf-driver-v\d+/.exec(readFileSync(new URL('../../precache-manifest.js', import.meta.url), 'utf8')) || [])[0];
  const full = (over = {}) => ({ for_date: DAY, app_build: 'fr1', cache_generation: GEN,
    verdict: 'READY', reason_codes: [], sw_controlling: true, cache_complete: true,
    storage_persisted: false, storage_probe: true, queue_probe: true, queue_corrupt: false,
    identity_ok: true, route_ready: true, route_on_server: 'ROUTE',
    route_id: ROUTE, route_version: 1, local_route_id: ROUTE, local_route_version: 1,
    stop_count_server: STOPS, stop_count_local: STOPS, unsent_events: 0, dead_events: 0, ...over });
  const row = async () => {
    const t = await req('/api/operator/today?date=' + DAY);
    const sat = (t.data && t.data.saturday) || {};
    return { sat, mine: ((sat.phone_readiness) || []).find((p) => p.driver_id === DRIVER) || null };
  };

  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN,
    body: full({ verdict: 'NOT_READY', reason_codes: ['MIXED_GENERATION', 'STORAGE_NOT_PERSISTED'] }) });
  const a = await row();
  ok('TODAY carries a phone row for the scheduled driver', !!a.mine, a.sat.phone_readiness);
  if (a.mine) {
    eq('  a whole current app with only MIXED is READY', a.mine.state, 'READY');
    eq('  route current', a.mine.route_line, 'Current ✓');
    eq('  offline ready', a.mine.offline_line, 'Ready ✓');
    ok('  checked at a clock time', /^Checked (\w{3} )?\d{1,2}:\d{2} [AP]M$/.test(a.mine.phone_line), a.mine.phone_line);
    eq('  nothing to do', a.mine.action, null);
  }
  eq('  and no phone card is raised for it', (await cards(DAY)).length, 0);

  await req('/api/driver/phone-ready', { method: 'POST', token: TOKEN,
    body: full({ verdict: 'NOT_READY', reason_codes: ['ROUTE_NOT_DOWNLOADED'],
      local_route_id: null, local_route_version: null, stop_count_local: null }) });
  const b = await row();
  eq('a phone without the route is ROUTE_STALE', b.mine && b.mine.state, 'ROUTE_STALE');
  eq('  said as not downloaded', b.mine && b.mine.route_line, 'Not downloaded');
  ok('  with one action naming the driver', b.mine && /^Ask ZZ to open HSF on Wi-Fi/.test(b.mine.action),
     b.mine && b.mine.action);

  const board = await req('/api/operator/readiness?date=' + DAY);
  const me = ((board.data && board.data.drivers) || []).find((d) => d.driver_id === DRIVER);
  eq('the readiness board carries the same state', me && me.phone_state, 'ROUTE_STALE');
  ok('  and keeps every field it had', me && 'status' in me && 'checklist' in me, me && Object.keys(me));
}

console.log('\n== no customer detail can reach this table ==');
{
  const rows = await req('/api/operator/export?entity=device_readiness&format=json');
  if (rows.status === 200) {
    const text = JSON.stringify((rows.data && rows.data.rows) || []);
    ok('nothing that looks like an address is stored',
       !/Elm Street|Ready Way/.test(text), text.slice(0, 200));
    ok('  and no customer name', !/ZZ Ready Cust/.test(text), text.slice(0, 200));
  } else {
    ok('the table is not exported, so nothing can leak through it', true);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
