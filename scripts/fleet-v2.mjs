#!/usr/bin/env node
/* FLEET, REVISION 2 — recompute every truck against what HSF actually loads,
 * and add the two trucks the owner has since named.
 *
 * Revision 1 planned from the manufacturer's rail-level box volume and made a
 * Tacoma hold 0.75 Juniors. Revision 2 keeps that number — it is the maker's
 * own measurement and a useful floor — and plans from the volume HSF fills:
 * the same bed footprint taken up to about cab height, stacked, tailgate shut.
 *
 * This does NOT touch orders, money, obligations or the cutover. Trucks only.
 *
 *   node scripts/fleet-v2.mjs --remote [--apply]
 */

import { execFileSync } from 'node:child_process';
import { hsfOperationalCapacity, railBoxCuftTwoTier, juniorStackedCuft,
         CAPACITY_MODEL_REV, CAB_RISE_ABOVE_RAILS_IN } from '../functions/_lib/capacity-model.mjs';

const REMOTE = process.argv.includes('--remote');
const APPLY = process.argv.includes('--apply');
const WHERE = REMOTE ? '--remote' : '--local';
const ACTOR = 'Bray Holcomb (fleet v2)';
const now = new Date().toISOString();

function sql(command) {
  const out = execFileSync('npx',
    ['wrangler', 'd1', 'execute', 'hsf-shared-data', WHERE, '--json', '--command', command],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const p = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
  if (!p[0] || p[0].results === undefined) throw new Error('no results');
  return p[0].results;
}
const q = (v) => (v === null || v === undefined ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'");
const n = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? 'NULL' : String(Number(v)));

/* A Tacoma short bed has no published cargo volume, so the rail-level figure is
   built from Toyota's own dimensions in two tiers — narrow between the wheel
   housings, full width above them — rather than pretending the bed is one
   width. Wheel-housing height is the one estimated dimension and it is
   deliberately generous, which understates the box. */
const TACOMA_SHORT = (depth) => railBoxCuftTwoTier({
  floor_length_in: 60.5, between_wheelhouses_in: 41.5, full_width_in: 56.7,
  wheelhouse_height_in: 13, depth_in: depth
});

const FLEET = [
  { match: 'Bowman Jolliffe', year: '2017', make: 'Toyota', model: 'Tacoma', trim: 'TRD Off-Road',
    cab: 'Double Cab', bed: '5-ft short bed (60.5 in)', depth: 19.1, box: TACOMA_SHORT(19.1),
    source: 'Toyota published bed dimensions 60.5 x 56.7 x 41.5 between wheel housings x 19.1 deep; ' +
            'rail-level volume computed in two tiers (no published Tacoma cargo volume)' },
  { match: 'Sawyer Jolliffe', year: '2018', make: 'Toyota', model: 'Tacoma', trim: 'SR5',
    cab: 'Double Cab', bed: '5-ft short bed (60.5 in)', depth: 19.0, box: TACOMA_SHORT(19.0),
    source: 'Toyota published bed dimensions, 19.0 in depth; two-tier rail-level volume' },
  { match: 'Milo McBurney', year: '2023', make: 'Toyota', model: 'Tacoma', trim: null,
    cab: 'Double Cab', bed: '5-ft short bed (60.5 in)', depth: 19.1, box: TACOMA_SHORT(19.1),
    source: 'Toyota 2023 configuration: a 5-ft bed is a Double Cab. Bed 60.5 x 56.7 x 41.5 ' +
            'between wheel housings x 19.1 deep; two-tier rail-level volume' },
  { match: 'Colby Bodkin', year: '2019', make: 'Ford', model: 'F-150', trim: 'XLT',
    cab: 'SuperCrew', bed: '5.5-ft Styleside', depth: 21.4, box: 52.8,
    source: 'Ford published cargo box volume 52.8 ft3, box depth 21.4 in' },
  { match: 'Conrad Halvard', year: '2021', make: 'Chevrolet', model: 'Colorado', trim: null,
    cab: 'Extended Cab', bed: '6-ft long box (74.0 in)', depth: 20.9, box: 49.9,
    source: 'Chevrolet published long-box cargo volume 49.9 ft3, floor length 74.0 in, depth 20.9 in' },
  { match: 'Alton Hixon', year: '2008', make: 'Ford', model: 'F-150', trim: 'Lariat',
    cab: null, bed: '5.5-ft Styleside', depth: 22.3, box: 55.5,
    source: 'Ford 2008 published cargo area 55.5 ft3, box height 22.3 in. Cab style not ' +
            'established and left UNKNOWN — it is not needed for a known bed volume' },
  { match: 'Cassius', year: '2004', make: 'Dodge', model: 'Ram 1500', trim: 'V8',
    cab: null, bed: '6.25-ft short bed', depth: 20.0, box: 57.7,
    source: 'Ram 2004 published short-box cargo volume, conservative end of the 57.7-58 ft3 ' +
            'range; box height ~20 in. Cab style not established and left UNKNOWN' },
  /* The owner wrote "Alton Spalding"; the roster has carried "Alton Spurlock"
     since the beginning. Same person. Matching on the existing spelling is the
     whole point — a second Alton would split his history in half. */
  { match: 'Alton Spurlock', alsoKnownAs: 'Alton Spalding',
    year: '2022', make: 'Chevrolet', model: 'Silverado 1500', trim: 'ZR2',
    cab: 'Crew Cab', bed: 'Short bed, 5’10” (69.9 in)', depth: 22.4, box: 62.9,
    source: 'Chevrolet 2022 Silverado 1500 ZR2 is Crew Cab / short bed / 4x4. Published ' +
            'short-box cargo volume 62.9 ft3, box depth 22.4 in. The bed is 5’10” ' +
            '(about 69.9 in), NOT 5’8”' },
  /* Lowell is a truck we can name and a bed we cannot. Nothing is guessed and
     nothing is zeroed: UNKNOWN is a true answer and a capacity of 0 is not. */
  { match: 'Lowell Hargrove', year: '2022', make: 'Nissan', model: 'Frontier', trim: 'SV 4x4',
    cab: null, bed: null, depth: null, box: null,
    source: 'Owner-supplied identity. A 2022 Frontier SV is offered with more than one bed, ' +
            'so bed length cannot be inferred from the trim. Capacity stays UNKNOWN until ' +
            'Lowell answers.' }
];

const drivers = sql(`SELECT id, display_name FROM drivers`);
const byName = new Map(drivers.map((d) => [String(d.display_name).trim().toLowerCase(), d.id]));
const trucks = sql(`SELECT id, driver_id FROM trucks WHERE active = 1`);
const truckByDriver = new Map(trucks.map((t) => [t.driver_id, t.id]));

const rows = [];
console.log('driver'.padEnd(19) + 'truck'.padEnd(26) + 'rail'.padStart(7) + 'railJE'.padStart(8) +
            'stack'.padStart(7) + 'env'.padStart(9) + 'rawJE'.padStart(7) + 'plan'.padStart(6));
for (const f of FLEET) {
  const driverId = byName.get(f.match.toLowerCase());
  if (!driverId) { console.log('  !! no driver named ' + f.match + ' — nobody invented'); continue; }
  const cap = f.box ? hsfOperationalCapacity({ boxCuft: f.box, boxDepthIn: f.depth, boxSource: f.source }) : null;
  rows.push({ ...f, driver_id: driverId, truck_id: truckByDriver.get(driverId) || null, cap });
  const label = [f.year, f.make, f.model, f.trim].filter(Boolean).join(' ');
  console.log(f.match.padEnd(19) + label.slice(0, 25).padEnd(26) +
    (cap ? String(cap.rail_level_box_cuft).padStart(7) + String(cap.rail_level_je).padStart(8) +
           String(cap.stack_height_in).padStart(7) + String(cap.hsf_envelope_cuft).padStart(9) +
           String(cap.hsf_raw_je).padStart(7) + String(cap.hsf_planning_je).padStart(6)
         : '       UNKNOWN — bed length pending'));
}

if (!APPLY) { console.log('\nDRY RUN. Re-run with --apply.'); process.exit(0); }

const stmts = [];
stmts.push(`INSERT OR REPLACE INTO capacity_model
  (rev, active, reference_truck, reference_box_cuft, reference_box_source,
   reference_fill_fraction, reference_stacking, loose_to_stacked_factor, factor_source,
   junior_loose_cuft, junior_stacked_cuft, planning_quantum_je, basis, created_at, created_by)
  SELECT 2, 1, reference_truck, reference_box_cuft, reference_box_source,
   reference_fill_fraction, reference_stacking, loose_to_stacked_factor, factor_source,
   junior_loose_cuft, junior_stacked_cuft, planning_quantum_je,
   'Revision 2. The physical Junior is unchanged at ' || junior_stacked_cuft ||
   ' cu ft stacked. What changed is the truck envelope: HSF loads stacked to about cab ' ||
   'height with the tailgate closed, so planning uses the bed footprint taken up to ' ||
   'box depth + ${CAB_RISE_ABOVE_RAILS_IN} in of cab standing above the rails, not the ' ||
   'manufacturer rail-level volume. Rail-level is kept beside it. Volume and fit only — ' ||
   'this says nothing about weight or what is safe to drive.',
   ${q(now)}, ${q(ACTOR)}
  FROM capacity_model WHERE rev = 1`);
stmts.push(`UPDATE capacity_model SET active = 0 WHERE rev != 2`);

for (const r of rows) {
  const c = r.cap;
  const note = c
    ? 'MODEL ESTIMATE, rev ' + CAPACITY_MODEL_REV + '. HSF loads stacked to about cab ' +
      'height, so planning uses ' + c.hsf_envelope_cuft + ' cu ft (bed area ' +
      c.effective_area_sqft + ' sq ft x ' + c.stack_height_in + ' in) / ' +
      c.junior_stacked_cuft + ' cu ft per stacked Junior. The manufacturer rail-level box ' +
      'is ' + c.rail_level_box_cuft + ' cu ft (' + c.rail_level_je + ' Juniors). ' +
      'Source: ' + r.source + '. The slight centre crown of a very full load is not ' +
      'included. Volume and fit only — nothing here is a weight or safety rating.'
    : 'Truck identified by the owner. Bed length is not established, so capacity is ' +
      'UNKNOWN — not zero. ' + r.source;

  const shared = `year = ${q(r.year)}, make = ${q(r.make)}, model = ${q(r.model)},
     trim = ${q(r.trim)}, cab_style = ${q(r.cab)}, bed_description = ${q(r.bed)},
     evidence_note = ${q(note)}, capacity_model_rev = ${n(CAPACITY_MODEL_REV)},
     model_computed_at = ${q(now)}, updated_at = ${q(now)},
     capacity_envelope = ${q(c ? 'HSF_OPERATIONAL_CAB_HEIGHT' : null)},
     capacity_method = ${q(c ? c.method : null)},
     rail_level_box_cuft = ${n(c && c.rail_level_box_cuft)},
     rail_level_je = ${n(c && c.rail_level_je)},
     box_depth_in = ${n(c && c.box_depth_in)},
     effective_area_sqft = ${n(c && c.effective_area_sqft)},
     cab_rise_above_rails_in = ${n(c && c.cab_rise_above_rails_in)},
     stack_height_in = ${n(c && c.stack_height_in)},
     hsf_envelope_cuft = ${n(c && c.hsf_envelope_cuft)},
     model_box_cuft = ${n(c && c.hsf_envelope_cuft)},
     model_box_source = ${q(r.source)},
     model_capacity_je = ${n(c && c.hsf_raw_je)},
     model_planning_je = ${n(c && c.hsf_planning_je)}`;

  if (r.truck_id) {
    stmts.push(`UPDATE trucks SET ${shared},
        capacity_evidence = CASE
          WHEN capacity_evidence IN ('UNKNOWN','MODEL_ESTIMATE','') OR capacity_evidence IS NULL
          THEN ${c ? "'MODEL_ESTIMATE'" : "'UNKNOWN'"} ELSE capacity_evidence END,
        capacity_source = CASE
          WHEN capacity_evidence IN ('UNKNOWN','MODEL_ESTIMATE','') OR capacity_evidence IS NULL
          THEN 'MODEL' ELSE capacity_source END
      WHERE id = ${q(r.truck_id)}`);
  } else {
    stmts.push(`INSERT INTO trucks
       (id, driver_id, name, capacity_juniors, capacity_source, capacity_evidence,
        truck_type, stacking_method, active, entered_by, entered_at, created_at, updated_at)
     VALUES (${q('trk_v2_' + r.driver_id.slice(-10))}, ${q(r.driver_id)},
        ${q(r.make + ' ' + r.model)}, 0, ${c ? "'MODEL'" : "'UNKNOWN'"},
        ${c ? "'MODEL_ESTIMATE'" : "'UNKNOWN'"}, 'PICKUP', 'STACKED', 1,
        ${q(ACTOR)}, ${q(now)}, ${q(now)}, ${q(now)})`);
    stmts.push(`UPDATE trucks SET ${shared} WHERE id = ${q('trk_v2_' + r.driver_id.slice(-10))}`);
  }
}

for (const s of stmts) {
  execFileSync('npx', ['wrangler', 'd1', 'execute', 'hsf-shared-data', WHERE, '--command', s],
    { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: 'pipe' });
}
console.log('\n' + stmts.length + ' statements applied. Junior unchanged at ' +
  juniorStackedCuft() + ' cu ft stacked.');
