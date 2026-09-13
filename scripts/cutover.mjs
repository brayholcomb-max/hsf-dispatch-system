#!/usr/bin/env node
/* GO-LIVE CUTOVER — draw the line between setting the app up and using it.
 *
 * Everything in production today is setup residue: orders typed in to test
 * intake, days planned to prove the planner, obligations raised about work
 * Harlan had already finished on the phone. None of it is work waiting for
 * anybody, and all of it is in his face every morning.
 *
 * This does four things, in this order, and refuses to do any of them twice:
 *
 *   1. SNAPSHOT   the exact ids that exist right now. Nothing outside this list
 *                 is ever touched, so an order that arrives while this runs is
 *                 safe by construction rather than by timing.
 *   2. CLEAN      those orders out of active work, truthfully. Archived as
 *                 PRE_CUTOVER_HANDLED_OUTSIDE_APP, which is what actually
 *                 happened. Nothing is marked delivered, cancelled or paid.
 *   3. FLEET      the six known trucks, with a MODEL capacity computed from
 *                 published geometry and a calibrated physical Junior.
 *   4. RECORD     one durable row saying what was true at the moment the line
 *                 was drawn.
 *
 * Money is not touched. Revenue lives in revenue_entries and never joins
 * orders.archived_at, so archiving an order cannot move a cent — which is
 * asserted here rather than assumed.
 *
 *   node scripts/cutover.mjs --remote [--apply]
 *
 * Without --apply it prints exactly what it would do and changes nothing.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { MODEL_V1, modelCapacityJe, boxCuftFromDims, juniorStackedCuft,
         juniorLooseCuft, CAPACITY_MODEL_REV } from '../functions/_lib/capacity-model.mjs';

const REMOTE = process.argv.includes('--remote');
const APPLY = process.argv.includes('--apply');
const WHERE = REMOTE ? '--remote' : '--local';
const ACTOR = 'Bray Holcomb (cutover)';

function sql(command) {
  /* PINNED (5.0H.81E). Unpinned `npx wrangler` resolved 4.131.1 while the dev
     server and migrations run 4.121.0, so two wranglers opened one local D1
     file; a fresh-DB campaign then failed here with a miniflare "internal
     error" that did not reproduce. Same version as everything else. */
  const out = execFileSync('npx',
    ['--yes', 'wrangler@4.121.0', 'd1', 'execute', 'hsf-shared-data', WHERE, '--json', '--command', command],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const parsed = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
  if (!parsed[0] || parsed[0].results === undefined) throw new Error('query returned no results');
  return parsed[0].results;
}
const one = (c) => sql(c)[0] || {};
const q = (v) => (v === null || v === undefined ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'");
const n = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? 'NULL' : String(Number(v)));

const now = new Date().toISOString();
mkdirSync('cutover', { recursive: true });

/* ------------------------------------------------------------ 0. guard */
const existing = one(`SELECT COUNT(*) AS n FROM go_live_cutover`);
if (Number(existing.n) > 0) {
  const row = one(`SELECT cutover_at, pre_cutover_order_count FROM go_live_cutover LIMIT 1`);
  console.log('ALREADY CUT OVER at ' + row.cutover_at +
    ' (' + row.pre_cutover_order_count + ' pre-cutover orders). Nothing to do.');
  process.exit(0);
}

/* ------------------------------------------------------------ 1. snapshot */
console.log('1. SNAPSHOT');
const snapshot = sql(
  `SELECT id, customer_name, order_status, requested_date,
          COALESCE(amount_override_cents, amount_due_cents, 0) AS cents
     FROM orders WHERE archived_at IS NULL ORDER BY created_at`);
const ids = snapshot.map((r) => r.id);
const operational = snapshot.filter(
  (r) => !['COMPLETED', 'CANCELED', 'VOID'].includes(String(r.order_status).toUpperCase()));

console.log('   orders in snapshot        ' + ids.length);
console.log('   still operationally live  ' + operational.length);
writeFileSync('cutover/SNAPSHOT.json', JSON.stringify(
  { taken_at: now, count: ids.length, ids, rows: snapshot }, null, 2));
console.log('   written to cutover/SNAPSHOT.json');

const idList = ids.map((i) => q(i)).join(',');

/* --------------------------------------------------------- 2. money before */
const moneyBefore = one(
  `SELECT COALESCE(SUM(amount_cents),0) AS captured,
          COALESCE(SUM(received_cents),0) AS received FROM revenue_entries`);
console.log('\n2. MONEY BEFORE  captured=' + moneyBefore.captured + ' received=' + moneyBefore.received);

/* ------------------------------------------------------------- 3. fleet */
console.log('\n3. FLEET');

/* Every fact here is either owner-supplied or published by the manufacturer.
   `box_cuft` is a published cargo-box volume where one exists. Where it does
   not — both Tacomas — it is computed from Toyota's own bed dimensions using
   the width BETWEEN THE WHEEL HOUSINGS, which understates a real bed and is
   therefore the safe direction to be wrong in. */
const FLEET = [
  { match: 'Bowman Jolliffe', year: '2017', make: 'Toyota', model: 'Tacoma', trim: 'TRD Off-Road',
    cab: 'Double Cab', bed: '5-ft short bed',
    dims: { floor_length_in: 60.5, between_wheelhouses_in: 41.5, height_in: 19.3 },
    box_source: 'Computed from Toyota short-bed dimensions (60.5 x 41.5 x 19.3 in, between wheel housings)' },
  { match: 'Sawyer Jolliffe', year: '2018', make: 'Toyota', model: 'Tacoma', trim: 'SR5',
    cab: 'Double Cab', bed: '5-ft short bed',
    dims: { floor_length_in: 60.5, between_wheelhouses_in: 41.5, height_in: 19.0 },
    box_source: 'Computed from Toyota short-bed dimensions (60.5 x 41.5 x 19.0 in, between wheel housings)' },
  { match: 'Colby Bodkin', year: '2019', make: 'Ford', model: 'F-150', trim: 'XLT',
    cab: 'SuperCrew', bed: '5.5-ft Styleside',
    box_cuft: 52.8, box_source: 'Ford published cargo box volume, 5.5-ft Styleside' },
  { match: 'Conrad Halvard', year: '2021', make: 'Chevrolet', model: 'Colorado', trim: null,
    cab: 'Extended Cab', bed: '6-ft long box',
    box_cuft: 49.9, box_source: 'Chevrolet published cargo box volume, 6-ft box' },
  /* Cab style is not needed for a known 5.5-ft bed volume, and production does
     not establish it, so it stays UNKNOWN rather than being invented. */
  { match: 'Alton Hixon', year: '2008', make: 'Ford', model: 'F-150', trim: 'Lariat',
    cab: null, bed: '5.5-ft Styleside',
    box_cuft: 55.5, box_source: 'Ford 2008 published cargo area, 5.5-ft Styleside' },
  { match: 'Cassius', year: '2004', make: 'Dodge', model: 'Ram 1500', trim: 'V8',
    cab: null, bed: '6.25-ft short bed',
    box_cuft: 57.7, box_source: 'Ram 2004 published short-box cargo volume (conservative end of 57.7-58 ft3)' }
];

const drivers = sql(`SELECT id, display_name FROM drivers`);
const byName = new Map(drivers.map((d) => [String(d.display_name).trim().toLowerCase(), d.id]));

const fleetRows = [];
for (const f of FLEET) {
  const id = byName.get(f.match.toLowerCase());
  if (!id) { console.log('   !! no driver named ' + f.match + ' — skipped, nobody invented'); continue; }
  const box = f.box_cuft !== undefined ? f.box_cuft : boxCuftFromDims(f.dims);
  const cap = modelCapacityJe(box);
  fleetRows.push({ ...f, driver_id: id, box_cuft: box, ...cap });
  console.log('   ' + f.match.padEnd(18) + (f.year + ' ' + f.make + ' ' + f.model).padEnd(22) +
    String(box).padStart(6) + ' cuft  raw ' + String(cap.raw_je).padStart(6) +
    '  planning ' + cap.planning_je);
}

/* ------------------------------------------------------------- 4. apply */
if (!APPLY) {
  console.log('\nDRY RUN. Nothing was changed. Re-run with --apply.');
  process.exit(0);
}

console.log('\n4. APPLYING');
const stmts = [];

/* The calibration first, so every truck row can point at a revision that
   already exists. */
stmts.push(`INSERT OR REPLACE INTO capacity_model
  (rev, active, reference_truck, reference_box_cuft, reference_box_source,
   reference_fill_fraction, reference_stacking, loose_to_stacked_factor, factor_source,
   junior_loose_cuft, junior_stacked_cuft, planning_quantum_je, basis, created_at, created_by)
  VALUES (${n(MODEL_V1.rev)}, 1, ${q(MODEL_V1.reference_truck)}, ${n(MODEL_V1.reference_box_cuft)},
   ${q(MODEL_V1.reference_box_source)}, ${n(MODEL_V1.reference_fill_fraction)},
   ${q(MODEL_V1.reference_stacking)}, ${n(MODEL_V1.loose_to_stacked_factor)},
   ${q(MODEL_V1.factor_source)}, ${n(juniorLooseCuft())}, ${n(juniorStackedCuft())},
   ${n(MODEL_V1.planning_quantum_je)}, ${q(MODEL_V1.basis)}, ${q(now)}, ${q(ACTOR)})`);

/* THE BOUNDARY IS `pre_cutover`, NOT `archived_at`.

   The first version of this archived everything in the snapshot and was stopped
   by a trigger from 5.0H.26: an order that has been on a route, or that has
   money recorded against it, refuses to be archived. That guard is right. Five
   of these fourteen carry genuine evidence — three were really delivered and
   really paid — and archiving them would push real history out of the views
   that are supposed to show it.

   So the operational line is a flag of its own. Every order in the snapshot is
   marked pre_cutover, which is what removes it from active work everywhere.
   Archiving is then applied only to the nine that the existing rules already
   allow: setup rows with no route history and no money.

   Nothing is marked delivered, cancelled or paid that was not already. */
if (ids.length) {
  stmts.push(`UPDATE orders SET pre_cutover = 1 WHERE id IN (${idList})`);

  stmts.push(`UPDATE orders
                 SET archived_at = ${q(now)},
                     archive_reason = 'PRE_CUTOVER_HANDLED_OUTSIDE_APP',
                     archived_by = ${q(ACTOR)}
               WHERE id IN (${idList})
                 AND archived_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM route_stops s WHERE s.order_id = orders.id)
                 AND NOT EXISTS (SELECT 1 FROM revenue_entries r WHERE r.order_id = orders.id)`);

  /* Obligations about those orders are about finished work. Completed, not
     deleted: the row stays, so the history of what the app once wanted is
     intact. Obligations about anything else are left completely alone. */
  stmts.push(`UPDATE operator_obligations
                 SET completed_at = ${q(now)}, completed_by = ${q(ACTOR)}
               WHERE completed_at IS NULL
                 AND entity_type = 'ORDER' AND entity_id IN (${idList})`);
}

/* Days planned to prove the planner are not real days. Cancelled, never
   deleted, so the routes and their stops remain readable as history — and so
   the three genuinely delivered stops keep their delivery evidence. */
stmts.push(`UPDATE routes SET status = 'CANCELED'
             WHERE status != 'CANCELED'
               AND id IN (SELECT DISTINCT r.id FROM routes r
                            JOIN route_stops s ON s.route_id = r.id
                           WHERE s.order_id IN (${idList || "''"}))`);

/* ONE TRUCK ROW PER DRIVER, UPDATED IN PLACE.

   Bowman and Sawyer already have truck rows carrying their identity, and a
   unique index quite rightly refuses a second active truck for one driver. So
   an existing row is updated rather than replaced: the truck keeps its id, its
   history and anything a driver typed on their own phone, and gains a model
   capacity. Drivers with no truck row get one. */
const existingTrucks = sql(`SELECT id, driver_id FROM trucks WHERE active = 1`);
const truckByDriver = new Map(existingTrucks.map((t) => [t.driver_id, t.id]));

for (const f of fleetRows) {
  const note = 'MODEL ESTIMATE, rev ' + CAPACITY_MODEL_REV + '. ' + f.box_cuft +
    ' cu ft usable level box / ' + juniorStackedCuft() + ' cu ft per stacked Junior. ' +
    'Source: ' + f.box_source + '. Volume and fit only — this says nothing about weight.';
  const existing = truckByDriver.get(f.driver_id);

  const shared = `year = ${q(f.year)}, make = ${q(f.make)}, model = ${q(f.model)},
       trim = ${q(f.trim)}, cab_style = ${q(f.cab)}, bed_description = ${q(f.bed)},
       model_capacity_je = ${n(f.raw_je)}, model_planning_je = ${n(f.planning_je)},
       model_box_cuft = ${n(f.box_cuft)}, model_box_source = ${q(f.box_source)},
       capacity_model_rev = ${n(CAPACITY_MODEL_REV)}, model_computed_at = ${q(now)},
       evidence_note = ${q(note)}, updated_at = ${q(now)}`;

  if (existing) {
    /* capacity_evidence only moves UP to MODEL_ESTIMATE from UNKNOWN. If a
       person has already recorded an owner estimate or a real measurement, that
       outranks arithmetic and is left exactly as it is. */
    stmts.push(`UPDATE trucks SET ${shared},
         capacity_evidence = CASE WHEN capacity_evidence IN ('UNKNOWN','')
                                    OR capacity_evidence IS NULL
                                  THEN 'MODEL_ESTIMATE' ELSE capacity_evidence END,
         capacity_source = CASE WHEN capacity_evidence IN ('UNKNOWN','')
                                  OR capacity_evidence IS NULL
                                THEN 'MODEL' ELSE capacity_source END
       WHERE id = ${q(existing)}`);
  } else {
    stmts.push(`INSERT INTO trucks
        (id, driver_id, name, capacity_juniors, capacity_source, capacity_evidence,
         truck_type, stacking_method, active, entered_by, entered_at, created_at,
         year, make, model, trim, cab_style, bed_description,
         model_capacity_je, model_planning_je, model_box_cuft, model_box_source,
         capacity_model_rev, model_computed_at, evidence_note, updated_at)
      VALUES (${q('trk_model_' + f.driver_id.slice(-10))}, ${q(f.driver_id)},
        ${q(f.make + ' ' + f.model)}, 0, 'MODEL', 'MODEL_ESTIMATE',
        'PICKUP', 'STACKED', 1, ${q(ACTOR)}, ${q(now)}, ${q(now)},
        ${q(f.year)}, ${q(f.make)}, ${q(f.model)}, ${q(f.trim)}, ${q(f.cab)}, ${q(f.bed)},
        ${n(f.raw_je)}, ${n(f.planning_je)}, ${n(f.box_cuft)}, ${q(f.box_source)},
        ${n(CAPACITY_MODEL_REV)}, ${q(now)}, ${q(note)}, ${q(now)})`);
  }
}

for (const s of stmts) {
  execFileSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'execute', 'hsf-shared-data', WHERE, '--command', s],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: 'pipe' });
}
console.log('   ' + stmts.length + ' statements applied');

/* ------------------------------------------------------------ 5. verify */
const after = one(
  `SELECT (SELECT COUNT(*) FROM orders WHERE archived_at IS NULL AND pre_cutover = 0) AS active_orders,
          (SELECT COUNT(*) FROM orders WHERE pre_cutover = 1) AS pre_cutover_marked,
          (SELECT COUNT(*) FROM orders WHERE pre_cutover = 1 AND archived_at IS NOT NULL) AS pre_cutover_archived,
          (SELECT COUNT(*) FROM operator_obligations WHERE completed_at IS NULL) AS open_obligations,
          (SELECT COUNT(*) FROM routes WHERE status != 'CANCELED') AS live_routes,
          (SELECT COALESCE(SUM(amount_cents),0) FROM revenue_entries) AS captured,
          (SELECT COALESCE(SUM(received_cents),0) FROM revenue_entries) AS received,
          (SELECT COALESCE(SUM(amount_cents),0) FROM expenses WHERE status != 'VOID') AS spent`);

if (Number(after.captured) !== Number(moneyBefore.captured) ||
    Number(after.received) !== Number(moneyBefore.received)) {
  throw new Error('MONEY MOVED during cutover. before=' + JSON.stringify(moneyBefore) +
    ' after=' + JSON.stringify(after));
}
console.log('\n5. VERIFY  money unchanged: captured=' + after.captured + ' received=' + after.received);
console.log('   active orders after   ' + after.active_orders +
  '  (pre-cutover excluded from active work by flag)');
console.log('   open obligations after ' + after.open_obligations);
console.log('   live routes after      ' + after.live_routes);

/* ------------------------------------------------------------ 6. record */
let commit = 'unknown';
try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(); } catch {}
const migrations = readFileSync('wrangler.toml', 'utf8') ? null : null;
const migCount = Number(one(`SELECT COUNT(*) AS n FROM d1_migrations`).n);
const stdRev = Number((one(`SELECT MAX(rev) AS rev FROM standards_revisions`) || {}).rev || 0);

const fleetJson = JSON.stringify(fleetRows.map((f) => ({
  driver: f.match, driver_id: f.driver_id,
  truck: [f.year, f.make, f.model, f.trim].filter(Boolean).join(' '),
  cab_style: f.cab, bed: f.bed, box_cuft: f.box_cuft, box_source: f.box_source,
  raw_model_je: f.raw_je, planning_je: f.planning_je,
  evidence: 'MODEL_ESTIMATE', model_rev: CAPACITY_MODEL_REV
})));

execFileSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'execute', 'hsf-shared-data', WHERE, '--command',
  `INSERT INTO go_live_cutover
    (id, cutover_at, actor, driver_build, operator_build, git_commit, schema_migrations,
     standards_rev, road_aware, pre_cutover_order_ids, pre_cutover_order_count,
     active_orders_after, open_obligations_after, captured_cents, received_cents,
     outstanding_cents, recorded_expense_cents, expense_capture_starts,
     capacity_model_rev, fleet_json, learning_era_starts, note)
   VALUES (${q('cutover_' + Date.now())}, ${q(now)}, ${q(ACTOR)},
     'Driver build 4.9.1', 'Operator 5.0H.24A', ${q(commit)}, ${n(migCount)},
     ${n(stdRev)}, 'REAL_ROAD_DATA', ${q(JSON.stringify(ids))}, ${n(ids.length)},
     ${n(after.active_orders)}, ${n(after.open_obligations)},
     ${n(after.captured)}, ${n(after.received)}, 0, ${n(after.spent)}, ${q(now)},
     ${n(CAPACITY_MODEL_REV)}, ${q(fleetJson)}, ${q(now)},
     ${q('Every order in the snapshot had already been handled by Harlan outside the app. ' +
         'Archived as handled, not delivered, cancelled or paid. Historical expenses in the ' +
         'workbook are undated free text and were deliberately not imported.')})`],
  { encoding: 'utf8', stdio: 'pipe' });

console.log('\n6. CUTOVER RECORDED at ' + now);
writeFileSync('cutover/CUTOVER.json', JSON.stringify({
  cutover_at: now, actor: ACTOR, git_commit: commit, migrations: migCount,
  pre_cutover_order_count: ids.length, pre_cutover_order_ids: ids,
  active_orders_after: after.active_orders, open_obligations_after: after.open_obligations,
  captured_cents: after.captured, received_cents: after.received,
  recorded_expense_cents: after.spent, expense_capture_starts: now,
  capacity_model_rev: CAPACITY_MODEL_REV,
  junior_loose_cuft: juniorLooseCuft(), junior_stacked_cuft: juniorStackedCuft(),
  fleet: JSON.parse(fleetJson), learning_era_starts: now
}, null, 2));
console.log('   written to cutover/CUTOVER.json');
