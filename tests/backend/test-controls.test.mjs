/* Pass 5.0H.7 — test controls exist locally and cannot exist in production.

   The race pause, the failure injection and the write meter are gated on
   HSF_TEST_CONTROLS=1, which only .dev.vars supplies — a file wrangler never
   deploys and the deliverables builder never packs. This suite proves the
   LOCAL half (the controls work here, and only through the gate) and the
   STRUCTURAL half (no production path can enable them). The deployed half —
   the live /api/health reporting test_controls:false and both headers doing
   nothing — is checked by the release gate against the real site after
   deploying.

     npx wrangler pages dev --port 8788     (with .dev.vars)
     node tests/backend/test-controls.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json',
               ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

console.log('\n== locally, the controls exist and are honest about it ==');

const health = await call('/api/health');
eq('health reports test controls ON locally', health.data.test_controls, true);

const meter = await call('/api/test/writes');
eq('the write meter answers locally', meter.status, 200);

/* The pause hook genuinely pauses: a full approval flow with the header takes
   at least the requested hold longer than the same flow without it. */
const stamp = Date.now();
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10542 });
const drv = await call('/api/operator/drivers', {
  body: { display_name: 'TC Driver ' + stamp, training_status: 'CLEARED', driver_tier: 2 } });
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await call('/api/operator/trucks', { method: 'POST', body: {
  driver_id: drv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
await call('/api/operator/availability', {
  body: { date: day, driver_id: drv.data.driver_id, response: 'YES' } });
await call('/api/operator/orders', {
  body: { source_key: 'tc-' + stamp, customer_name: 'ZZ TestCtl ' + stamp,
          phone: '(555) 951-0001', address: stamp + ' Ctl Rd', package: 'JUNIOR',
          service: 'DUMPED', requested_date: day, source_timestamp: new Date().toISOString() } });
const plan = await call('/api/operator/plan?date=' + day);
ok('a plan was offered', !!plan.data.server_plan_token);
if (plan.data.server_plan_token) {
  const t0 = Date.now();
  const approved = await call('/api/operator/plan', {
    headers: { 'X-HSF-Test-Pause-Ms': '1500' },
    body: { date: day, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
      input_hash: plan.data.input_hash, plan_fingerprint: plan.data.plan_fingerprint,
      server_plan_token: plan.data.server_plan_token, idempotency_key: 'tc_' + stamp,
      assignments: (plan.data.plan && plan.data.plan.assignments) || [] } });
  const elapsed = Date.now() - t0;
  eq('the paused approval succeeded', approved.status, 200);
  ok('and genuinely held for the requested pause', elapsed >= 1500, { elapsed });
}

console.log('\n== structurally, production cannot enable them ==');

const { readFileSync, existsSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const { dirname, join } = await import('node:path');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const wranglerToml = readFileSync(join(root, 'wrangler.toml'), 'utf8');
ok('wrangler.toml carries no HSF_TEST_CONTROLS var',
  !/HSF_TEST_CONTROLS/.test(wranglerToml));
ok('.dev.vars is not in the deploy directory',
  !existsSync(join(root, 'deploy/.dev.vars')));
ok('the deliverables builder skips .dev.vars',
  /SKIP_FILE.*\.dev\.vars|'\.dev\.vars'/.test(readFileSync(join(root, 'scripts/build-deliverables.mjs'), 'utf8')));

/* Every header read goes through the gate — no ungated read can come back. */
const planSrc = readFileSync(join(root, 'functions/api/operator/plan.js'), 'utf8');
const practiceSrc = readFileSync(join(root, 'functions/api/operator/practice.js'), 'utf8');
/* suggest-assignments.js joined the list in 5.0H.48, when it gained the same
   road-fixture header plan.js reads. A file that reads a test header and is not
   on this list is a file whose gating nobody is checking. */
const suggestSrc = readFileSync(join(root, 'functions/api/operator/suggest-assignments.js'), 'utf8');
/* And two more in 5.0H.49. A laptop has no Maps key, so proving that a reload
   moved across town actually changes the route — and photographing the map
   drawing a real day — both need a stand-in geocoder. Every one of those reads
   sits behind the same gate as the road fixture, and this is what checks it. */
const reloadSrc = readFileSync(join(root, 'functions/api/operator/reload-point.js'), 'utf8');
const mapSrc = readFileSync(join(root, 'functions/api/operator/route-map.js'), 'utf8');
for (const [name, src] of [['plan.js', planSrc], ['practice.js', practiceSrc],
                           ['suggest-assignments.js', suggestSrc],
                           ['reload-point.js', reloadSrc], ['route-map.js', mapSrc]]) {
  const reads = src.match(/headers\.get\('X-HSF-Test-[^']*'\)/g) || [];
  const gated = src.match(/testControlsEnabled\(context\.env\)\s*\n?\s*\?\s*context\.request\.headers\.get\('X-HSF-Test-/g) || [];
  eq(name + ': every test-header read is gated', reads.length, gated.length);
}
const httpSrc = readFileSync(join(root, 'functions/_lib/http.mjs'), 'utf8');
ok('the flag is a strict comparison, not truthiness',
  /HSF_TEST_CONTROLS[^=]*===\s*'1'|===\s*'1'/.test(httpSrc));
const testWrites = readFileSync(join(root, 'functions/api/test/writes.js'), 'utf8');
ok('the meter endpoint 404s without the flag',
  /if \(!testControlsEnabled\(context\.env\)\)[\s\S]{0,80}404/.test(testWrites));

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
