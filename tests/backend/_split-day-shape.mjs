/* A HYLLINGHAM-SHAPED SATURDAY, IN MEMORY (split-order-1). Invented names and streets, the reserved 555-01xx range.
 * Two drivers, Conrad (2.45 Juniors, from 7:30) and Sawyer (1.9, from 7:30); Ryan Hyllingham's three Juniors for
 * 8-11 AM; and two ordinary Juniors so the day is a day. Every migration applied, the real loadInputs and the
 * real planner, no server. `split(parts, collects)` writes the Operator's split exactly as the endpoint does. */
import { freshDb, ins } from './_memory-db.mjs';
import { loadInputs } from '../../functions/_lib/day-inputs.mjs';
import { buildOptInput, recommendPlan, defaultAssumptions } from '../../functions/_lib/optimizer/adapter.mjs';

export const DATE = '2031-11-08';
const ts = '2031-11-01T12:00:00.000Z';
export const ORDERS = [
  { key: 'HYLLINGHAM', name: 'Ryan Hyllingham', qty: 3, window: '8:00am-11:00am' },
  { key: 'A', name: 'Alma Shape', qty: 1, window: '8:00am-6:00pm' },
  { key: 'B', name: 'Boyd Shape', qty: 1, window: '8:00am-6:00pm' }
];
const LEGS = { '0-1': 25, '0-2': 20, '0-3': 30, '1-2': 15, '1-3': 22, '2-3': 18 };
const leg = (i, j) => (i === j ? 0 : LEGS[Math.min(i, j) + '-' + Math.max(i, j)]);
export const matrix = () => ({ size: 4, providerName: 'split-shape', trafficAware: false, buckets: [8 * 60], degraded: false,
  basis: 'REAL_ROAD_DATA', minutes: leg, miles: (i, j) => leg(i, j) * 0.6, peakSpread: () => 1.0 });

export async function splitDay({ withSawyer = true } = {}) {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_split', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const driver = (id, name, cap, start) => {
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: ts, updated_at: ts });
    ins(raw, 'trucks', { id: 't_' + id, driver_id: id, name: 'Truck', active: 1, capacity_evidence: 'ESTIMATED', capacity_juniors: cap,
      evidence_note: 'fixture (not measured)', make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
  };
  driver('d_conrad', 'Conrad Shape', 2.45); driver('d_sawyer', 'Sawyer Shape', 1.9);
  ins(raw, 'driver_availability', { id: 'av_c', driver_id: 'd_conrad', delivery_date: DATE, response: 'YES', requested_start: '07:30',
    end_is_hard: 0, created_at: ts, updated_at: ts });
  if (withSawyer) ins(raw, 'driver_availability', { id: 'av_s', driver_id: 'd_sawyer', delivery_date: DATE, response: 'YES',
    requested_start: '07:30', end_is_hard: 0, created_at: ts, updated_at: ts });
  const ids = {};
  ORDERS.forEach((o, i) => {
    const id = 'ord_split_' + o.key; ids[o.key] = id;
    ins(raw, 'orders', { id, canonical_key: 'ksplit' + i, customer_name: o.name, phone: '(555) 010-01' + (70 + i),
      address: (300 + i) + ' Invented Way, Cumming, GA', package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED',
      requested_date: DATE, time_window: o.window, time_commitment: o.window, amount_due_cents: 29500 * o.qty,
      created_at: ts + i, updated_at: ts, data_mode: 'PRODUCTION' });
    ins(raw, 'order_items', { id: 'oi_split_' + i, order_id: id, seq: 1, package: 'JUNIOR', quantity: o.qty, created_at: ts, updated_at: ts });
  });
  const split = (parts, collects = null) => parts.forEach((p, i) => ins(raw, 'order_split_parts', { id: 'osp_' + i, order_id: ids.HYLLINGHAM,
    delivery_date: DATE, part_key: i + 1, part_count: parts.length, driver_id: p.driver_id, items_json: JSON.stringify(p.items),
    collects: collects === i + 1 ? 1 : 0, created_by: 'test', created_at: ts }));
  const plan = async () => {
    const inputs = await loadInputs(db, DATE);
    const input = buildOptInput({ orders: inputs.orders, drivers: inputs.planDrivers, trucks: inputs.trucks,
      availability: inputs.availability, standards: inputs.std, loadPoint: { id: 'barn', name: 'The barn' },
      assumptions: defaultAssumptions(), matrix: matrix() });
    return { input, plan: recommendPlan(input, {}) };
  };
  return { raw, db, ids, split, plan };
}
