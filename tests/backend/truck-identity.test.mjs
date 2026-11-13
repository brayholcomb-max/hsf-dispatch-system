/* Pass 5.0H.24A — the trucks HSF knows, and the capacity it does not.

   Bowman and Sawyer each told the owner their Tacoma has a 5-ft bed. That is a
   real fact and it belongs in the record so nobody has to ask twice.

   THE WHOLE POINT OF THIS SUITE is that recording it must not create a
   capacity. A five-foot bed is a shape; how much firewood goes in it safely
   depends on stacking, distance, suspension and who is driving. The number that
   decides whether a Saturday can be sent is what somebody has actually seen fit
   — and for these two, nobody has.

   FAKE DATA for the behavioural cases. The two real drivers are only READ.

     npx wrangler pages dev --port 8788
     node tests/backend/truck-identity.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => DB_FILE
  ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim() : null;
const sqlRaw = (q) => {
  try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch (e) { return String((e && (e.stderr || e.message)) || 'refused'); }
};

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN),
               'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
ok('the suite can read the database the server writes', !!DB_FILE, D1_ROOT);

/* ==========================================================================
   1 & 2 & 3 — A DRIVER'S OWN BED FACT SURVIVES THE ROUND TRIP

   Deliberately a FIXTURE, not Bowman and Sawyer. The two real trucks live only
   in production; the local database has test drivers who happen to share a
   first name, and matching on that reported a fixture's measured capacity as
   though it were Bowman's. The real pair is verified against production itself
   after the migration is applied there — which is the only place that check
   means anything.
   ========================================================================== */
console.log('\n== a bed the driver told us about survives storage ==');
{
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Bedfact ' + stamp,
    phone: '(555) 605-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const driverId = made.data.driver_id;
  ok('a fixture driver exists', !!driverId);

  const saved = await call('/api/operator/trucks', { body: {
    driver_id: driverId,
    year: '2017', make: 'Toyota', model: 'Tacoma', trim: 'TRD Off-Road',
    cab_style: 'Double Cab', bed_description: '5-ft bed', bed_length_in: 60,
    capacity_evidence: 'UNKNOWN' } });
  eq('the truck saves', saved.status, 200);

  /* Read back from the database, not from the response that wrote it. */
  const row = sql(
    `SELECT COALESCE(year,'?') || ' ' || COALESCE(make,'?') || ' ' ||
            COALESCE(model,'?') || ' ' || COALESCE(trim,'?') || ' | ' ||
            COALESCE(cab_style,'?') || ' | ' || COALESCE(bed_description,'NOT SET') ||
            ' | ' || COALESCE(bed_length_in,-1) || ' | ' || capacity_evidence
       FROM trucks WHERE driver_id='${driverId}' AND active=1 LIMIT 1`);
  const [identity, cab, bed, bedIn, evidence] = String(row).split(' | ');
  eq('the truck is identified', identity, '2017 Toyota Tacoma TRD Off-Road');
  eq('  the cab is on file', cab, 'Double Cab');
  eq('  and the bed the driver told us about', bed, '5-ft bed');
  eq('    as five feet in inches', Number(bedIn), 60);

  /* THE ASSERTION THIS SUITE EXISTS FOR. */
  eq('knowing the bed did NOT create a capacity', evidence, 'UNKNOWN');
  eq('  and no number came with it', sql(
    `SELECT COALESCE(capacity_juniors, 0) FROM trucks
      WHERE driver_id='${driverId}' AND active=1`), '0.0');
}

/* ==========================================================================
   4 & 5 — A BED IS NOT A CAPACITY, AND THE DATABASE ENFORCES IT
   ========================================================================== */
console.log('\n== a shape is not a measurement ==');
{
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Bed Fixture ' + stamp,
    phone: '(555) 606-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const driverId = made.data.driver_id;
  ok('a fixture driver exists', !!driverId);

  /* Every dimension in the world, and no evidence. */
  const described = await call('/api/operator/trucks', { body: {
    driver_id: driverId,
    year: '2017', make: 'Toyota', model: 'Tacoma', trim: 'TRD Off-Road',
    cab_style: 'Double Cab', bed_description: '5-ft bed',
    bed_length_in: 60, bed_width_in: 56, side_height_in: 18,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'UNKNOWN' } });
  ok('a fully described truck is accepted', described.status === 200,
    { status: described.status, body: JSON.stringify(described.data).slice(0, 250) });
  if (described.status !== 200) {
    console.log('\n---------------------------------------------');
    console.log('PASSED ' + passes + '   FAILED ' + failures);
    process.exit(1);
  }
  /* REVISED BY 5.0H.39. A shape is still not a MEASUREMENT — but since rev 2 a
     measured bed plus the calibrated physical Junior is arithmetic, and it
     produces a MODEL estimate that is labelled as one. The identity fields —
     make, model, trim, cab, the words "5-ft bed" — still produce nothing on
     their own; it is the three numbers that do the work. */
  eq('  the bed measurements produce a MODEL estimate, not a measurement',
     described.data.profile.capacity_evidence, 'MODEL_ESTIMATE');
  ok('  which never claims to have been observed',
     described.data.profile.capacity_evidence !== 'OBSERVED');
  ok('  and reads as a real number rather than as zero',
     !/^0 /.test(String(described.data.profile.capacity_display)),
     described.data.profile.capacity_display);
  ok('  with the identity assembled for a person to read',
    /2017 Toyota Tacoma TRD Off-Road/.test(String(described.data.profile.identity)),
    described.data.profile.identity);
  ok('  and the configuration on its own line',
    /Double Cab/.test(String(described.data.profile.configuration)) &&
    /5-ft bed/.test(String(described.data.profile.configuration)),
    described.data.profile.configuration);
  eq('  and it is now usable for planning, which is what rev 2 is for',
     described.data.readiness.ready, true);

  /* And the database refuses the contradiction outright. */
  const truckId = sql(`SELECT id FROM trucks WHERE driver_id='${driverId}' AND active=1`);
  const forced = sqlRaw(
    `UPDATE trucks SET capacity_evidence='UNKNOWN', capacity_juniors=2 WHERE id='${truckId}'`);
  ok('the database refuses an UNKNOWN truck carrying a number',
    /cannot carry a number|abort/i.test(forced), forced.slice(0, 120));
}

/* ==========================================================================
   6 — AN IDENTITY UPDATE NEVER DOWNGRADES REAL EVIDENCE
   ========================================================================== */
console.log('\n== a measured truck is not demoted by describing it ==');
{
  const made = await call('/api/operator/drivers', { body: {
    display_name: 'ZZ Measured ' + stamp,
    phone: '(555) 607-' + String(stamp).slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const driverId = made.data.driver_id;

  await call('/api/operator/trucks', { body: {
    driver_id: driverId, capacity_evidence: 'OBSERVED', capacity_juniors: 2,
    evidence_note: 'Two Juniors went in it on a real run. Fixture, not a real load.' } });
  eq('the truck starts measured', sql(
    `SELECT capacity_evidence FROM trucks WHERE driver_id='${driverId}' AND active=1`),
    'OBSERVED');

  /* Now somebody fills in the year and the bed — pure identity. */
  const enriched = await call('/api/operator/trucks', { body: {
    driver_id: driverId, year: '2018', make: 'Toyota', model: 'Tacoma',
    trim: 'SR5', cab_style: 'Double Cab', bed_description: '5-ft bed',
    bed_length_in: 60,
    capacity_evidence: 'OBSERVED', capacity_juniors: 2,
    evidence_note: 'Two Juniors went in it on a real run. Fixture, not a real load.' } });
  eq('describing it is accepted', enriched.status, 200);
  eq('  the measurement survives', enriched.data.profile.capacity_evidence, 'OBSERVED');
  eq('    at the number that was measured', Number(enriched.data.profile.capacity_juniors), 2);
  eq('    and reads as measured, not estimated',
    enriched.data.profile.capacity_basis, 'Measured on a real run');
  eq('  and the bed is on file too', enriched.data.profile.configuration,
    'Double Cab · 5-ft bed');
  eq('  it is usable for planning', enriched.data.readiness.ready, true);
}

/* ==========================================================================
   7 — THE OPERATOR CAN ACTUALLY SEE ALL OF THIS
   ========================================================================== */
console.log('\n== the fleet is readable ==');
{
  const trucks = await call('/api/operator/trucks');
  eq('the trucks endpoint answers', trucks.status, 200);
  const withTrucks = (trucks.data.drivers || []).filter((r) => r.profile);
  ok('it lists trucks', withTrucks.length > 0, withTrucks.length);

  /* Asserted as a property over the whole fleet rather than once per truck.
     The per-truck version produced a thousand identical PASS lines in a
     database with a season of fixtures in it — which buries the one line that
     would have mattered. */
  const missingDisplay = withTrucks.filter((r) => !r.profile.capacity_display);
  eq('every truck says what its planning capacity is', missingDisplay.length, 0);

  const leaksCode = withTrucks.filter(
    (r) => /^(UNKNOWN|ESTIMATED|OBSERVED)$/.test(String(r.profile.capacity_display)));
  eq('  in words, never a raw evidence code', leaksCode.length, 0);

  const unsetButNumbered = withTrucks.filter(
    (r) => r.profile.capacity_display === 'Not set' &&
           Number(r.profile.capacity_juniors || 0) !== 0);
  eq('  and nothing reads "Not set" while carrying a number', unsetButNumbered.length, 0);

  /* Bowman and Sawyer themselves live only in production. Verified there after
     the migration, not here — the local database has fixtures sharing their
     first names, and matching on that reported a fixture's measured capacity
     as though it were Bowman's truck. */
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
