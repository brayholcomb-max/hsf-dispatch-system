/* HOW MUCH CPU ONE SATURDAY COSTS THE PLANNER, AT THE SIZE HSF IS GROWING TO (planner-speed-2).
 *
 * An audit on 2026-10-17 measured one solve at 0.9 s for 10 orders and 209 s for 60 — a Cloudflare
 * request is killed long before that. This is the reproducible version of that measurement: synthetic
 * days built through the same buildOptInput() every live plan goes through, no network, no database,
 * no clock in the input. Same size, same seed -> same day, so before/after numbers compare the solver
 * and nothing else.
 *
 * The day is the shape HSF actually has: Juniors and Sophomores (a few Freshmen), 1.55 JE trucks (one
 * Junior and one Sophomore a load), a barn that reloads one truck at a time, customers 30-60 road
 * minutes out, most with no promise, some with a promise window and a few narrow ones.
 *
 *   node scripts/planner-scale-bench.mjs                 # 10/20/30/40/60
 *   node scripts/planner-scale-bench.mjs 60x10 40x8      # chosen sizes
 *   BENCH_JSON=1 node scripts/planner-scale-bench.mjs    # one JSON line per size, for diffing
 */

import { buildOptInput, defaultAssumptions } from '../functions/_lib/optimizer/adapter.mjs';
import { solve, mulberry32 } from '../functions/_lib/optimizer/vendor/optimizer/solve.ts';
import { evaluationCount } from '../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';

const STD = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 } } };

/* Barn at the origin; a grid unit is ~3 road minutes (+4 to get going), the same model as the
   route-optimality suite. Customers sit 9-19 units out (31-61 minutes from the barn), in a band of
   bearings so neighbours are near each other the way Forsyth County addresses are. */
function gridMatrix(points) {
  const n = points.length;
  const mins = (i, j) => {
    if (i === j) return 0;
    const dx = points[i][0] - points[j][0], dy = points[i][1] - points[j][1];
    return Math.round(Math.sqrt(dx * dx + dy * dy) * 3 + 4);
  };
  return {
    size: n, providerName: 'bench-grid', trafficAware: false, buckets: [8 * 60],
    degraded: false, basis: 'REAL_ROAD_DATA',
    minutes: mins,
    miles: (i, j) => Math.round(mins(i, j) * (34 / 60) * 10) / 10,
    peakSpread: () => 1.0
  };
}

const WIDE = ['8-12', '12-6', '9-3', '10-4'];
const NARROW = ['9-11', '10-12', '1-3', '2-4'];

/* `tight` is the oversubscribed variant (customers 31-61 minutes out, more Juniors): not everyone
   fits, which is the day the eject-and-refill move works hardest on. The default day fits —
   customers 22-46 minutes out — which is the Saturday HSF is planning for. */
export function syntheticDay(orderCount, driverCount, seed = 1, tight = false) {
  const rng = mulberry32(seed * 7919 + orderCount * 31 + driverCount);
  const points = [[0, 0]];
  const orders = [];
  for (let i = 0; i < orderCount; i++) {
    const r = (tight ? 9 : 6) + rng() * (tight ? 10 : 8);
    const theta = rng() * Math.PI * 0.9;
    points.push([r * Math.cos(theta), r * Math.sin(theta)]);
    const roll = rng();
    const pkg = roll < (tight ? 0.45 : 0.35) ? 'JUNIOR' : roll < 0.9 ? 'SOPHOMORE' : 'FRESHMAN';
    const w = rng();
    const extra = w < 0.15 ? { time_commitment: NARROW[Math.floor(rng() * NARROW.length)] }
      : w < 0.35 ? { time_commitment: WIDE[Math.floor(rng() * WIDE.length)] } : {};
    orders.push({
      id: 'b' + i, customer_name: 'Bench ' + i, address: i + ' Bench Way',
      service: 'STACKED', package: pkg, order_status: 'ASSIGNED',
      amount_due_cents: pkg === 'JUNIOR' ? 29500 : pkg === 'SOPHOMORE' ? 10900 : 3900,
      items: [{ package: pkg, quantity: 1 }], ...extra
    });
  }
  const drivers = Array.from({ length: driverCount }, (_, i) => 'd' + i);
  return buildOptInput({
    orders, standards: STD, assumptions: defaultAssumptions(),
    loadPoint: { id: 'barn', name: 'The barn' },
    drivers: drivers.map((id) => ({ id, display_name: id, training_status: 'READY' })),
    trucks: drivers.map((id, i) => ({ id: 't' + i, driver_id: id, name: 'T' + i,
      capacity_evidence: 'OBSERVED', capacity_juniors: 1.55 })),
    availability: drivers.map((id) => ({ driver_id: id, response: 'YES' })),
    matrix: gridMatrix(points)
  });
}

function cpuSeconds(fn) {
  const c0 = process.cpuUsage();
  const t0 = performance.now();
  const out = fn();
  const c = process.cpuUsage(c0);
  return { out, cpu: (c.user + c.system) / 1e6, wall: (performance.now() - t0) / 1000 };
}

const TIGHT = !!process.env.BENCH_TIGHT;
const SIZES = process.argv.slice(2).length ? process.argv.slice(2)
  : ['10x3', '20x6', '30x8', '40x8', '60x10'];

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const size of SIZES) {
    const [n, d] = size.split('x').map(Number);
    const input = syntheticDay(n, d, 1, TIGHT);
    const before = evaluationCount();
    const { out, cpu, wall } = cpuSeconds(() => solve(input));
    const evals = evaluationCount() - before;
    const e = out.evaluation;
    const row = { size, orders: n, drivers: d, cpuS: +cpu.toFixed(2), wallS: +wall.toFixed(2), evals,
      paidMinutes: Math.round(e.paidMinutes), loads: e.loadCount, unassigned: e.unassignedCount,
      violations: e.violations.length, feasible: e.feasible, score: +e.score.toFixed(2),
      driversUsed: e.schedules.length };
    if (process.env.BENCH_JSON) console.log(JSON.stringify(row));
    else console.log(`${size.padEnd(6)} cpu ${String(row.cpuS).padStart(7)}s  evals ${String(evals).padStart(8)}  ` +
      `paid ${String(row.paidMinutes).padStart(5)}  loads ${String(row.loads).padStart(3)}  ` +
      `drivers ${row.driversUsed}  unassigned ${row.unassigned}  violations ${row.violations}  score ${row.score}`);
  }
}
