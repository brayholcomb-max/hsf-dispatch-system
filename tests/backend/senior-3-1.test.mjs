/* A SENIOR IS A LITTLE MORE THAN THREE JUNIORS (senior-3-1, owner 2026-11-02: "senior should be 3.1 juniors").
 *
 * The website sells it as "a little more than three Juniors' worth, stored and delivered whenever you need it
 * through March". The app sizes it the same way: 3.1 Junior-equivalents of truck, brought in three deliveries
 * of a little more than a Junior each, in either wood, for the same one price ($1,299 from 2026-11-09, price-change-1). The size is data a standards
 * revision can carry (senior_junior_equivalents), and a revision that never set it reads 3.1. */
import Pricing from '../../pricing.js';
import { juniorEquivalent } from '../../functions/_lib/optimizer/adapter.mjs';
import { tripsForLines } from '../../functions/_lib/delivery-fee-policy.mjs';
import { deriveStandards, saveStandards, getActiveStandards, forWood } from '../../functions/_lib/standards.mjs';
import { freshDb } from './_memory-db.mjs';

let passes = 0, failures = 0;
const eq = (name, got, want) => {
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g === w) { passes++; console.log('PASS ' + name); }
  else { failures++; console.log('FAIL ' + name + '  got=' + g + '  ' + JSON.stringify({ expected: want })); }
};

console.log('\n== the rule ==');
const NORMAL = { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } };
const SECONDARY = { ...NORMAL, JUNIOR: { count: 160, price: 295 } };
eq('a Senior is 3.1 Junior-equivalents', Pricing.seniorJe(NORMAL), 3.1);
eq('  in three deliveries', Pricing.SENIOR_LOADS, 3);
eq('  651 pieces of normal wood, 217 a delivery', [Pricing.seniorTotalCount(NORMAL), Pricing.seniorLoadCount(NORMAL)], [651, 217]);
eq('  496 pieces of secondary wood, 165 a delivery', [Pricing.seniorTotalCount(SECONDARY), Pricing.seniorLoadCount(SECONDARY)], [496, 165]);
eq('  still one fixed price, $1,299 (price-change-1)', Pricing.seniorPriceCents(NORMAL), 129900);
eq('a revision may carry its own size', Pricing.seniorJe({ ...NORMAL, SENIOR_JE: 3.2 }), 3.2);
eq('  a nonsense size falls back to 3.1', [Pricing.seniorJe({ ...NORMAL, SENIOR_JE: 'x' }), Pricing.seniorJe({ ...NORMAL, SENIOR_JE: 40 })], [3.1, 3.1]);

console.log('\n== the trucks and the fee ==');
const std = { packages: NORMAL, seniorSections: 3 };
eq('the planner sizes a Senior at 3.1, not the old section count', juniorEquivalent('SENIOR', std), 3.1);
eq('a Senior is still three fee trips, never four for the extra tenth', tripsForLines([{ package: 'SENIOR', quantity: 1 }], std), 3);
eq('  two Seniors are six', tripsForLines([{ package: 'SENIOR', quantity: 2 }], std), 6);
eq('  a Senior and a Sophomore are four', tripsForLines([{ package: 'SENIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }], std), 4);

console.log('\n== the standards ==');
const { db } = freshDb();
const active = await getActiveStandards(db);
const d = deriveStandards(active);
eq('a revision that never set it shows 3.1, 651 pieces, 217 a delivery',
  [d.derived.senior.junior_equivalents, d.derived.senior.total_count, d.derived.senior.load_count, d.derived.senior.loads], [3.1, 651, 217, 3]);
eq('  the Senior package row says so', d.derived.packages.find((p) => p.key === 'SENIOR').derived_from, 'Fixed package price · 3.1 Juniors in 3 deliveries');
eq('  and the inputs name it', d.inputs.senior_junior_equivalents, 3.1);
const mx = forWood(active, 'MEXICAN');
eq('  secondary wood: 496, 165 a delivery', [Pricing.seniorTotalCount(mx.packages), Pricing.seniorLoadCount(mx.packages)], [496, 165]);
const saved = await saveStandards(db, { senior_junior_equivalents: 3.1, note: 'Senior is 3.1 Juniors (owner 2026-11-02)' }, { type: 'OPERATOR', id: 'test' });
eq('saving 3.1 stores it on the revision', saved.packages.SENIOR_JE, 3.1);
const saved2 = await saveStandards(db, { JUNIOR: { price: 295 } }, { type: 'OPERATOR', id: 'test' });
eq('  and a later price edit carries it forward', saved2.packages.SENIOR_JE, 3.1);
let refused = null;
try { await saveStandards(db, { senior_junior_equivalents: 9 }, { type: 'OPERATOR', id: 'test' }); } catch (e) { refused = e.message; }
eq('  a size past 6 Juniors is refused', refused, 'Senior size must be between 1 and 6 Juniors');

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
