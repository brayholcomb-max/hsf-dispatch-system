/* A SYNTHETIC DAY THE SHAPE OF PRODUCTION'S 10/25 (plan-cpu-1).
 *
 * Production's Sunday 10/25 (13 deliveries, three drivers on 1.55 / 1.55 / 2.2 Junior trucks, one customer
 * promised 8 to 10, one 12 to 2, the rest wide windows, real road times) took ~30 s of Worker CPU per plan
 * open and sometimes died with 1102. This is that SHAPE with invented everything: no names, no addresses, no
 * road times from real houses. Customers sit 12-35 road minutes from the barn on a grid, in a band of bearings
 * so neighbours are near each other, and the matrix has ONE bucket (travel does not depend on the hour), like a
 * cached Google matrix.
 *
 * Same arguments, same day: the builder is deterministic, so CPU numbers compare the code and nothing else. */

import { buildOptInput, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';
import { mulberry32 } from '../../functions/_lib/optimizer/vendor/optimizer/solve.ts';

export const STD = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 } } };

export function gridMatrix(points) {
  const n = points.length;
  const mins = (i, j) => {
    if (i === j) return 0;
    const dx = points[i][0] - points[j][0], dy = points[i][1] - points[j][1];
    return Math.round(Math.sqrt(dx * dx + dy * dy) * 3 + 4);
  };
  return {
    size: n, providerName: 'plan-cpu-grid', trafficAware: false, buckets: [8 * 60],
    degraded: false, basis: 'REAL_ROAD_DATA',
    minutes: mins,
    miles: (i, j) => Math.round(mins(i, j) * (34 / 60) * 10) / 10,
    peakSpread: () => 1.0
  };
}

/* The 10/25 mix: mostly Juniors (one dumped), a Sophomore and two custom counts; one 8-10 and one 12-2
   promise; the rest wide. Extra deliveries past 13 repeat the wide Junior. */
const MIX = [
  { package: 'CUSTOM', custom_pieces: 30, tc: '8:00am-6:00pm' },
  { package: 'JUNIOR', tc: '8:00am-6:00pm' },
  { package: 'JUNIOR', service: 'DUMPED', tc: '8:00am-6:00pm' },
  { package: 'CUSTOM', custom_pieces: 180, tc: '8:30am-6:00pm' },
  { package: 'JUNIOR', tc: '10:00am-6:00pm' },
  { package: 'JUNIOR', tc: '12:00pm-2:00pm' },
  { package: 'JUNIOR', tc: '8:00am-6:00pm' },
  { package: 'SOPHOMORE', tc: '8:00am-7:00pm' },
  { package: 'JUNIOR', tc: '8:00am-6:00pm' },
  { package: 'JUNIOR', tc: '8:00am-7:00pm' },
  { package: 'JUNIOR', tc: '8:00am-6:00pm' },
  { package: 'JUNIOR', tc: '8:00am-5:00pm' },
  { package: 'JUNIOR', service: 'DUMPED', tc: '8:00am-10:00am' }
];
const TRUCKS = [1.55, 1.55, 2.2, 1.55, 1.9, 2.45];

export function productionShapeOrders(stopCount, seed = 1025) {
  const rng = mulberry32(seed * 31 + stopCount);
  const points = [[0, 0]];
  const orders = [];
  for (let i = 0; i < stopCount; i++) {
    const r = 3 + rng() * 9;
    const theta = rng() * Math.PI * 0.8;
    points.push([r * Math.cos(theta), r * Math.sin(theta)]);
    const m = MIX[i] || { package: 'JUNIOR', tc: '8:00am-6:00pm' };
    const pkg = m.package;
    orders.push({
      id: 'pc' + i, customer_name: 'Plan Cpu ' + i, address: i + ' Invented Way',
      service: m.service || 'STACKED', package: pkg, order_status: 'ASSIGNED',
      amount_due_cents: pkg === 'JUNIOR' ? 29500 : pkg === 'SOPHOMORE' ? 10900 : 5300,
      ...(m.custom_pieces ? { custom_pieces: m.custom_pieces } : {}),
      items: [{ package: pkg, quantity: 1, ...(m.custom_pieces ? { custom_pieces: m.custom_pieces } : {}) }],
      time_commitment: m.tc, time_window: m.tc
    });
  }
  return { orders, points };
}

/** buildOptInput for the day, with `extra` merged in (planWithPins' build()). A fresh matrix object every call,
 *  as every plan request builds its own. */
export function productionShapeDay(stopCount, driverCount, extra = {}, seed = 1025) {
  const { orders, points } = productionShapeOrders(stopCount, seed);
  const drivers = Array.from({ length: driverCount }, (_, i) => 'pcd' + i);
  return buildOptInput({
    orders, standards: STD, assumptions: defaultAssumptions(),
    loadPoint: { id: 'barn', name: 'The barn' },
    drivers: drivers.map((id) => ({ id, display_name: id, training_status: 'READY' })),
    trucks: drivers.map((id, i) => ({ id: 'pct' + i, driver_id: id, name: 'T' + i,
      capacity_evidence: 'OBSERVED', capacity_juniors: TRUCKS[i % TRUCKS.length] })),
    availability: drivers.map((id) => ({ driver_id: id, response: 'YES' })),
    matrix: gridMatrix(points),
    ...extra
  });
}
