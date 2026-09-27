/* THE 2026-09-26 SATURDAY, AS A SHAPE (ST1). Anonymised: invented names and streets, the reserved
 * 555-01xx range. What is real is what decided the day:
 *
 *   - the five deliveries' packages, sizes and promised windows (a 100-piece custom, two Juniors with
 *     wide windows, a Sophomore 10–1, a Junior 9–12 48 road-minutes out, a Junior 8–4);
 *   - the two drivers: Lowell, 06:00 start and a hard 12:40 finish, 1.9 Juniors (owner's estimate,
 *     not measured); Conrad, 07:30 to about 12:15, 2.45 (model estimate). No capacity is inflated;
 *   - the five pins Lyle made: three stops to Lowell, two to Conrad;
 *   - every road leg the approved and draft plans of that night actually drove, in minutes, from the
 *     real road matrix (REAL_ROAD_DATA). Legs no plan drove are filled so they never beat going
 *     through a leg that was driven (triangle-consistent), and are marked as such below.
 *
 * Nothing here is read from production; the legs were taken from the local copies of that night's plans.
 */
import { freshDb, ins } from './_memory-db.mjs';
import { loadInputs } from '../../functions/_lib/day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';
import { planWithPins } from '../../functions/_lib/route-pins.mjs';

export const DATE = '2031-09-27';
const ts = '2031-09-20T12:00:00.000Z';

/* Point 0 is the barn; 1..5 are the deliveries in the order below. */
export const STOPS = [
  { key: 'S1', pkg: 'CUSTOM', pieces: 100, window: '8:00am-6:00pm' },   // 100 pieces, 0.476 JE, 31 min
  { key: 'S2', pkg: 'JUNIOR', window: '8:00am-6:00pm' },
  { key: 'S3', pkg: 'SOPHOMORE', window: '10:00am-1:00pm' },
  { key: 'S4', pkg: 'JUNIOR', window: '9:00am-12:00pm' },               // 48 road-minutes out
  { key: 'S5', pkg: 'JUNIOR', window: '8:00am-4:00pm' }
];
/* Minutes, symmetric. DRIVEN = seen in that night's plans; FILLED = no plan drove it. */
const LEGS = {
  '0-1': 38, '1-2': 22, '2-3': 18, '0-3': 24, '0-4': 49, '0-5': 35, '3-4': 26, '0-2': 24, '4-5': 20,   // DRIVEN
  '1-3': 35, '1-4': 55, '1-5': 50, '2-4': 40, '2-5': 45, '3-5': 40                                      // FILLED
};
export const legMinutes = (i, j) => (i === j ? 0 : LEGS[Math.min(i, j) + '-' + Math.max(i, j)]);
export function day0926Matrix() {
  return {
    size: 6, providerName: 'day-0926-shape', trafficAware: false, buckets: [8 * 60], degraded: false,
    basis: 'REAL_ROAD_DATA',
    minutes: (i, j) => legMinutes(i, j),
    miles: (i, j) => legMinutes(i, j) * (34 / 60),
    peakSpread: () => 1.0
  };
}

export async function day0926({ conradEnd = { estimated_end: '12:15' } } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_0926', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const driver = (id, name) => ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1,
    preferred_group: 1, role: 'DRIVER', created_at: ts, updated_at: ts });
  driver('d_lowell', 'Lowell Shape'); driver('d_conrad', 'Conrad Shape');
  ins(raw, 'trucks', { id: 't_lowell', driver_id: 'd_lowell', name: 'Frontier', active: 1, capacity_evidence: 'ESTIMATED',
    capacity_juniors: 1.9, evidence_note: 'owner said a 6-ft bed (not measured)', make: 'Nissan', model: 'Frontier', created_at: ts, updated_at: ts });
  ins(raw, 'trucks', { id: 't_conrad', driver_id: 'd_conrad', name: 'Truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
    capacity_juniors: 0, model_planning_je: 2.45, make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
  ins(raw, 'driver_availability', { id: 'av_l', driver_id: 'd_lowell', delivery_date: DATE, response: 'YES',
    requested_start: '06:00', estimated_end: '12:40', end_is_hard: 1, created_at: ts, updated_at: ts });
  ins(raw, 'driver_availability', { id: 'av_c', driver_id: 'd_conrad', delivery_date: DATE, response: 'YES',
    requested_start: '07:30', end_is_hard: 0, created_at: ts, updated_at: ts, ...conradEnd });
  const ids = [];
  STOPS.forEach((s, i) => {
    const id = 'ord_0926_' + s.key; ids.push(id);
    ins(raw, 'orders', { id, canonical_key: 'k0926' + i, customer_name: 'Shape ' + s.key, phone: '(555) 010-01' + (60 + i),
      address: (200 + i) + ' Invented Way, Ball Ground, GA', package: s.pkg, service: 'STACKED', custom_pieces: s.pieces || null,
      order_status: 'ACKNOWLEDGED', requested_date: DATE, time_window: s.window, time_commitment: s.window,
      amount_due_cents: 29500, created_at: ts + i, updated_at: ts, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_0926_' + i, order_id: id, seq: 1, package: s.pkg, quantity: 1, custom_pieces: s.pieces || null,
      created_at: ts, updated_at: ts });
  });
  const inputs = await loadInputs(db, DATE);
  /* loadInputs orders by created_at, which is the STOPS order above, so point i+1 is STOPS[i]. */
  const byKey = Object.fromEntries(STOPS.map((s, i) => [s.key, ids[i]]));
  const build = (extra) => buildOptInput({ orders: inputs.orders, drivers: inputs.planDrivers, trucks: inputs.trucks,
    availability: inputs.availability, standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions(), matrix: day0926Matrix(), ...(extra || {}) });
  const pinsNight = [['S1', 'd_lowell'], ['S2', 'd_lowell'], ['S3', 'd_lowell'], ['S4', 'd_conrad'], ['S5', 'd_conrad']]
    .map(([k, d]) => ({ order_id: byKey[k], kind: 'DRIVER', target_driver_id: d }));
  return { raw, db, inputs, build, byKey, pinsNight,
    plan: (pins) => planWithPins({ build, recommend: (inp) => recommendPlan(inp, {}), pins }) };
}

export function permutations(xs) {
  if (xs.length <= 1) return [xs.slice()];
  const out = [];
  xs.forEach((x, i) => { for (const p of permutations(xs.slice(0, i).concat(xs.slice(i + 1)))) out.push([x, ...p]); });
  return out;
}

/* One plan, as the facts that matter: who has what, in what order, and how many trips. */
export function shapeOf(r, byKey) {
  const key = Object.fromEntries(Object.entries(byKey).map(([k, v]) => [v, k]));
  const p = r.plan;
  return {
    pinned: !!r.pinned, refused: r.refused ? r.refused.reason || 'REFUSED' : null,
    unassigned: (p.unassigned || []).map((u) => key[u.order_id]).sort(),
    drivers: (p.assignments || []).filter((a) => (a.stops || []).length).map((a) => ({
      d: a.driver_id, loads: a.loads, stops: a.stops.map((s) => key[s.order_id] + '@' + s.load_index), finishes: a.finishes }))
      .sort((a, b) => a.d.localeCompare(b.d))
  };
}
