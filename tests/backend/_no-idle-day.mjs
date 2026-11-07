/* A CONRAD-SHAPED SATURDAY, IN MEMORY (no-idle-1). Invented names and streets, the reserved 555-01xx range.
 * Conrad Shape (2.45 Juniors, from 12:00) and, when asked, Warrick Shape (2.0, from 12:00). Patrick (1:00-2:30 PM) is
 * Conrad's; Dan's time_commitment is 5:00pm-6:30pm, the time HSF had narrowed it to, though Dan only asked for
 * "tomorrow evening". Every migration applied, the real loadInputs and the real planner, no server. */
import { freshDb, ins } from './_memory-db.mjs';
import { loadInputs } from '../../functions/_lib/day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';

export const DATE = '2031-11-08';
export const TS = '2031-11-01T12:00:00.000Z';
const LEGS = { '0-1': 25, '0-2': 20, '0-3': 30, '0-4': 22, '1-2': 15, '1-3': 22, '1-4': 18, '2-3': 18, '2-4': 16, '3-4': 20 };
const leg = (i, j) => (i === j ? 0 : (LEGS[Math.min(i, j) + '-' + Math.max(i, j)] ?? 25));
export const matrix = () => ({ size: 8, providerName: 'no-idle-shape', trafficAware: false, buckets: [8 * 60], degraded: false,
  basis: 'REAL_ROAD_DATA', minutes: leg, miles: (i, j) => leg(i, j) * 0.6, peakSpread: () => 1.0 });

export function conradDay({ withWarrick = false, orders = null } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_idle', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const driver = (id, name, cap, start) => {
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 't_' + id, driver_id: id, name: 'Truck', active: 1, capacity_evidence: 'ESTIMATED', capacity_juniors: cap,
      evidence_note: 'fixture (not measured)', make: 'Ford', model: 'F-150', created_at: TS, updated_at: TS });
    ins(raw, 'driver_availability', { id: 'av_' + id, driver_id: id, delivery_date: DATE, response: 'YES', requested_start: start,
      end_is_hard: 0, created_at: TS, updated_at: TS });
  };
  driver('d_conrad', 'Conrad Shape', 2.45, '12:00');
  if (withWarrick) driver('d_warrick', 'Warrick Shape', 2.0, '12:00');
  const list = orders || [
    { key: 'PATRICK', name: 'Patrick Shape', window: '1:00pm-2:30pm' },
    { key: 'DAN', name: 'Dan Price', window: '5:00pm-6:30pm' }
  ];
  const ids = {};
  list.forEach((o, i) => {
    const id = 'ord_idle_' + o.key; ids[o.key] = id;
    ins(raw, 'orders', { id, canonical_key: 'kidle' + i, customer_name: o.name, phone: '(555) 010-01' + (40 + i),
      address: (400 + i) + ' Invented Idle Way, Cumming, GA', package: o.pkg || 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
      requested_date: DATE, time_window: o.form || o.window, time_commitment: o.window, amount_due_cents: 29500,
      created_at: TS.replace('12:00', '12:0' + i), updated_at: TS, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_idle_' + i, order_id: id, seq: 1, package: o.pkg || 'JUNIOR', quantity: 1, created_at: TS, updated_at: TS });
    if (o.form) ins(raw, 'raw_order_sources', { id: 'raw_idle_' + i, source_type: 'WEBSITE', source_key: 'web-idle-' + i, source_timestamp: TS,
      raw_fingerprint: 'fp_idle_' + i, imported_at: TS, raw_payload_json: JSON.stringify({ customer_name: o.name, time_window: o.form }),
      canonical_order_id: id, review_flag: 0 });
  });
  const plan = async (assumptions = {}) => {
    const inputs = await loadInputs(db, DATE);
    const input = buildOptInput({ orders: inputs.orders, drivers: inputs.planDrivers, trucks: inputs.trucks,
      availability: inputs.availability, standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' },
      assumptions: defaultAssumptions(assumptions), matrix: matrix() });
    return { input, inputs, plan: recommendPlan(input, {}) };
  };
  return { raw, db, ids, plan };
}
