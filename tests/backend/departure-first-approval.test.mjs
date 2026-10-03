/* OS1 REVIEW S3 — A RE-APPROVAL DOES NOT MAKE AN EARLIER DEPARTURE IMPLAUSIBLE (2026-09-27).
 *
 * The case: the route is first approved at 7:15. The driver leaves the barn with no signal at 7:30.
 * The day is re-approved at 8:15 (a REVIEW REPAIR, or an AUTO_APPLIED repair; every commit rewrites
 * routes.approved_at). The phone finds a bar at 8:45 and sends the 7:30 tap. The integration build
 * floored the tap at routes.approved_at (8:15), refused 7:30 as "before the route existed", audited
 * CLIENT_TIME_REFUSED and paid the shift from 8:45: 75 minutes short.
 *
 * The floor is the route's FIRST approval: the earliest COMMITTED plan_commits row that carries it.
 *
 * Memory tier: the real schema, the real /api/driver/readiness handler, real commit history rows.
 * The clock is the real one, so the Saturday is scaled to now: first approval 90 minutes ago, the tap
 * 75 minutes ago, the re-approval 30 minutes ago, the sync now.
 *
 *   node tests/backend/departure-first-approval.test.mjs     (pure: no server)
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost } from '../../functions/api/driver/readiness.js';
import { routeFirstApprovedAt, plausibleClientTime } from '../../functions/_lib/client-time.mjs';
import { businessToday } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const { raw, db } = freshDb();
const DAY = businessToday();
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();
const FIRST = ago(90), TAP = ago(75), REAPPROVED = ago(30);
const ts = ago(24 * 60);

ins(raw, 'standards_revisions', { id: 'std_fa', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ JUNIOR: { count: 210, price: 295 } }), dump_discount_bp: 250, driver_hourly_cents: 1600 });
const TOKENS = {};
const driver = (id, name) => {
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER',
    created_at: ts, updated_at: ts });
  TOKENS[id] = 'tok_' + id + '_' + Math.random().toString(36).slice(2);
  ins(raw, 'driver_devices', { id: 'dev_' + id, driver_id: id, device_token_hash: createHash('sha256').update(TOKENS[id]).digest('hex'),
    active: 1, created_at: ts });
};
const route = (id, drv, approvedAt) => ins(raw, 'routes', { id, route_date: DAY, driver_id: drv, status: 'APPROVED',
  version: 2, approved_at: approvedAt, created_at: ts, updated_at: approvedAt, data_mode: 'PRODUCTION' });
const commit = (id, at, routeIds) => ins(raw, 'plan_commits', { id, delivery_date: DAY, plan_id: 'plan_' + id,
  input_hash: 'h_' + id, idempotency_key: 'idem_' + id, status: 'COMMITTED',
  committed_state_json: JSON.stringify({ delivery_date: DAY, routes: routeIds.map((r) => ({ route_id: r, version: 1, stops: [] })) }),
  created_at: at });

driver('d_lowell', 'ZZ Lowell Pike');
driver('d_nova', 'ZZ Nova Reed');
route('r_lowell', 'd_lowell', REAPPROVED);
/* The 7:15 send carried Lowell's route; the 8:15 re-approval carried it again. */
commit('c1', FIRST, ['r_lowell']);
commit('c2', REAPPROVED, ['r_lowell']);
/* Nova's route was first sent in the 8:15 commit: her floor really is 8:15. */
route('r_nova', 'd_nova', REAPPROVED);
ins(raw, 'plan_commits', { id: 'c3', delivery_date: DAY, plan_id: 'plan_c3', input_hash: 'h_c3', idempotency_key: 'idem_c3',
  status: 'COMMITTED', committed_state_json: JSON.stringify({ delivery_date: DAY, routes: [{ route_id: 'r_nova', version: 1 }] }),
  created_at: REAPPROVED });

console.log('\n== the floor is the first approval that carried the route ==');
{
  const lowell = raw.prepare(`SELECT * FROM routes WHERE id = 'r_lowell'`).get();
  eq('routes.approved_at says 8:15 (the re-approval rewrote it)', lowell.approved_at, REAPPROVED);
  eq('  but the route was first approved at 7:15', await routeFirstApprovedAt(db, lowell), FIRST);
  const nova = raw.prepare(`SELECT * FROM routes WHERE id = 'r_nova'`).get();
  eq('a route first sent at 8:15 is floored at 8:15 (another route\'s earlier commit is not hers)',
    await routeFirstApprovedAt(db, nova), REAPPROVED);
  eq('no history and no approved_at: no floor (the other checks still apply)',
    await routeFirstApprovedAt(db, { id: 'r_none', route_date: DAY, approved_at: null }), null);
  eq('the old floor refused the 7:30 tap', plausibleClientTime(TAP, new Date().toISOString(), { notBefore: REAPPROVED }), null);
}

const depart = async (drv, routeId, body, dbUsed = db) => {
  const request = new Request('https://hsf.test/api/driver/readiness', { method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKENS[drv], 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'DEPART', route_id: routeId, date: DAY, ...body }) });
  const res = await onRequestPost({ request, env: { HSF_DB: dbUsed }, params: {}, waitUntil: () => {} });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const audits = (routeId) => raw.prepare(`SELECT action FROM audit_log WHERE entity_id = ?`).all(routeId).map((r) => r.action);

console.log('\n== 7:30 offline, 8:15 re-approval, 8:45 sync: the 7:30 is kept ==');
{
  const res = await depart('d_lowell', 'r_lowell', { leaving_anyway: true, client_departed_at: TAP, write_key: 'dep_r_lowell_' + DAY });
  eq('the departure is recorded', res.status, 200);
  eq('  at the 7:30 tap, not the 8:45 sync', res.data && res.data.departed_at, TAP);
  const a = audits('r_lowell');
  ok('  no CLIENT_TIME_REFUSED', !a.includes('ROUTE_DEPARTED_CLIENT_TIME_REFUSED'), a);
  ok('  and the late sync is audited with both times', a.includes('ROUTE_DEPARTED_LATE_SYNC'), a);
}

console.log('\n== a tap before the route ever existed is still refused ==');
{
  const res = await depart('d_nova', 'r_nova', { leaving_anyway: true, client_departed_at: TAP, write_key: 'dep_r_nova_' + DAY });
  eq('the departure is recorded', res.status, 200);
  ok('  at the receipt, not a 7:30 from before her route was first sent',
    res.data && res.data.departed_at !== TAP && Date.parse(res.data.departed_at) >= Date.now() - 60000, res.data && res.data.departed_at);
  ok('  and the refused claim is audited', audits('r_nova').includes('ROUTE_DEPARTED_CLIENT_TIME_REFUSED'), audits('r_nova'));
}

console.log('\n== two POSTs of one queued departure, racing: one departure, one record (rc-os1-1 R1) ==');
{
  driver('d_race', 'ZZ Race Tolliver');
  route('r_race', 'd_race', FIRST);
  commit('c_race', FIRST, ['r_race']);
  const body = { leaving_anyway: true, client_departed_at: TAP, write_key: 'dep_r_race_' + DAY };
  /* A write that takes a moment, as a real database round-trip does, so the second request reads
     "no departure yet" while the first is still writing (in memory both finish instantly). */
  const slowWrites = Object.create(db);
  slowWrites.batch = async (stmts) => { await new Promise((r) => setTimeout(r, 25)); return db.batch(stmts); };
  const [a, b] = await Promise.all([depart('d_race', 'r_race', body, slowWrites),
    depart('d_race', 'r_race', body, slowWrites)]);
  ok('both requests are answered as departed', a.status === 200 && b.status === 200 &&
    a.data.departed === true && b.data.departed === true, [a, b]);
  eq('  with the same tap time', [a.data.departed_at, b.data.departed_at], [TAP, TAP]);
  eq('one departure row', raw.prepare(`SELECT COUNT(*) AS n FROM route_departures WHERE route_id = 'r_race'`).get().n, 1);
  const acts = audits('r_race');
  eq('exactly one departure audit row',
    acts.filter((x) => x === 'ROUTE_DEPARTED' || x === 'ROUTE_DEPARTED_WITH_OUTSTANDING').length, 1);
  eq('  and one late-sync note, not two', acts.filter((x) => x === 'ROUTE_DEPARTED_LATE_SYNC').length, 1);
  const again = await depart('d_race', 'r_race', body);
  eq('a third, later POST adds nothing', audits('r_race').length, acts.length);
  ok('  and still answers departed at the tap', again.data && again.data.departed_at === TAP, again.data);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
