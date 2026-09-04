/* WHAT THE CAPACITY MODEL WOULD SAY AT EACH LOAD HEIGHT (5.0H.55, Part 21).
 *
 * The model has assumed every HSF load rises about 16 inches above the bed
 * rails — cab-roof height — because that is what the owner described when it
 * was written. The owner's operating fact has since changed:
 *
 *   Drivers load STACKED, using nearly the whole bed footprint, rounded over
 *   the top, with a crown that MAY approach roughly ten inches above the rails
 *   in the middle. That is a rough maximum, not a uniform layer, and some of it
 *   is given back to strap gaps and the wheelbarrow riding on top.
 *
 * So 16 inches is not current owner truth. The temptation is to change it to 10
 * and move on. That would replace one guess with another and would be WRONG in
 * a specific way: a crown is the tallest point of a rounded load, and capacity
 * needs the EFFECTIVE AVERAGE extra height across the whole bed. Those are
 * different numbers, and the average is smaller.
 *
 * This script changes nothing. It prints what each candidate height would do to
 * every truck HSF actually has, so a person can see where the numbers cross a
 * planning threshold before anybody writes one into the database.
 *
 *   node scripts/capacity-sensitivity.mjs
 */

import { hsfOperationalCapacity, CAB_RISE_ABOVE_RAILS_IN } from '../functions/_lib/capacity-model.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

/* The candidates, and what each one MEANS — because a column of numbers with no
   claim attached is how a sensitivity table turns into a decision by accident. */
const HEIGHTS = [
  { in: 0,  what: 'RAIL ONLY', means: 'level with the bed rails; a hard lower bound' },
  { in: 3,  what: '+3"',       means: 'conservative effective average over the bed' },
  { in: 5,  what: '+5"',       means: 'middle estimate' },
  { in: 7,  what: '+7"',       means: 'optimistic effective average' },
  { in: 10, what: '+10" FLAT', means: 'SENSITIVITY CEILING ONLY — the crown as if it ' +
                                      'were a uniform layer, which it is not' },
  { in: 16, what: '+16" OLD',  means: 'the retired cab-height assumption, for comparison' }
];

async function req(path) {
  const res = await fetch(API + path, { headers: { Authorization: 'Bearer ' + OP } });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const trucks = await req('/api/operator/trucks');
if (trucks.status !== 200) {
  console.log('Could not read the fleet (' + trucks.status + '). Is the server up?');
  process.exit(1);
}

const rows = (trucks.data && trucks.data.drivers) || [];
console.log('\nHSF CAPACITY SENSITIVITY — nothing here is written anywhere');
console.log('Current model constant: +' + CAB_RISE_ABOVE_RAILS_IN + '" above rails\n');

console.log('WHAT EACH COLUMN MEANS');
for (const h of HEIGHTS) console.log('  ' + h.what.padEnd(11) + h.means);
console.log('');

const head = ['DRIVER', 'TRUCK', 'NOW'].concat(HEIGHTS.map((h) => h.what));
const widths = [18, 26, 6].concat(HEIGHTS.map(() => 10));
console.log(head.map((c, i) => String(c).padEnd(widths[i])).join(''));
console.log('-'.repeat(widths.reduce((a, b) => a + b, 0)));

let modelled = 0, unknown = 0;
for (const r of rows.slice().sort((a, b) => String(a.driver_name).localeCompare(String(b.driver_name)))) {
  const p = r.profile || {};
  const name = String(r.driver_name || '?').slice(0, 17);
  const truck = String(p.described_as || '—').slice(0, 25);

  /* WHERE THE GEOMETRY ACTUALLY LIVES. The published box volume and depth were
     never stored as columns — they are recorded in the evidence note, which is
     the audit trail of how each capacity was reached. Parsing prose is fragile,
     and it is right for a one-off analysis and wrong for the product: nothing
     here writes anything, and the numbers are only ever used to show a person
     where a threshold would move.
     A measured bed, when one exists, is preferred over the note. */
  const note = String(p.evidence_note || '');
  const mVol = note.match(/box is ([\d.]+) cu ft/) ||
               note.match(/cargo (?:area|volume)[^\d]*([\d.]+)\s*ft3/i);
  const mDep = note.match(/box height ([\d.]+)\s*in/i) ||
               note.match(/x\s*([\d.]+)\s*in\)/);
  const boxCuft = Number(p.bed_length_in && p.bed_width_in && p.side_height_in
    ? (p.bed_length_in * p.bed_width_in * p.side_height_in * 0.85) / 1728
    : (mVol ? mVol[1] : NaN));
  const depth = Number(p.side_height_in || (mDep ? mDep[1] : NaN));
  if (!Number.isFinite(boxCuft) || !Number.isFinite(depth) || boxCuft <= 0 || depth <= 0) {
    unknown++;
    console.log([name, truck, String(r.capacity_juniors ?? '—')]
      .concat(HEIGHTS.map(() => 'no geometry'))
      .map((c, i) => String(c).padEnd(widths[i])).join(''));
    continue;
  }
  modelled++;
  const cells = HEIGHTS.map((h) => {
    const out = hsfOperationalCapacity({ boxCuft, boxDepthIn: depth, cabRise: h.in });
    return out ? String(out.hsf_planning_je) : '—';
  });
  console.log([name, truck, String(r.capacity_juniors ?? '—')].concat(cells)
    .map((c, i) => String(c).padEnd(widths[i])).join(''));
}

console.log('\n' + modelled + ' truck(s) the model can compute, ' + unknown + ' without usable geometry.');
console.log('\nREAD THIS BEFORE CHANGING ANYTHING');
console.log('  · +10" FLAT is a ceiling, not a proposal. The crown is the tallest');
console.log('    point of a rounded load, not a uniform extra layer.');
console.log('  · A real load that left the barn beats every column here.');
console.log('  · Capacity corrections are PROSPECTIVE. Routes already approved keep');
console.log('    the capacity and model revision they were approved under.');
