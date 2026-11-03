/* DELIVERY IS INCLUDED THROUGH 45 MINUTES. PAST THAT, A FEE IS A PRICE (delivery-fee-economics-1).
 *
 * OWNER RULE, 2026-10-08. Delivery is included in every product (Freshman, Sophomore, Junior,
 * Senior, Fill My Space). One-way ROAD drive minutes from the barn at or under the free limit cost
 * the customer nothing, always, however many trips the order takes. The customer sees "Delivery
 * included".
 *
 * PAST THE FREE LIMIT:
 *
 *     base  = max($20, $2 x (minutes - 45)), to the NEAREST $5     50 min $20, 60 $30, 70 $50, 90 $90
 *     trips = ceil(order junior-equivalents / trip capacity)        Senior 3 (its deliveries), Sophomore 1, FMS by count
 *     fee   = base x (1 + 0.75 x (trips - 1)), to the NEAREST $5    $40 base: 1 trip $40, 2 $70, 3 $100
 *
 * There is no maximum distance. Past 90 minutes the figure is still shown, with "custom quote
 * allowed": the Operator may quote by hand or decline, and nothing is ever rejected automatically.
 *
 * ONE CONFIG OBJECT. Every constant lives in operator_settings key `delivery_fee_policy`, with the
 * defaults below in code, behind requireOperator (api/operator/delivery-fee-policy.js). Changing it
 * never re-prices an order that has already been measured, quoted or accepted: the quote keeps a
 * snapshot of the policy it was made under (order_distance_quotes.policy_json), and the money path
 * only ever reads the figure a person recorded.
 *
 * THE RECOMMENDATION READS OPERATIONAL FACTS ONLY: minutes, miles, trips, the policy. It is a pure
 * function of those four things and takes no customer, no order and no address. A test hands it a
 * Proxy that throws on any other property, so a demographic field cannot be added to it by accident.
 *
 * THE OLD FORMULA (wages $16/h + $0.76/mile x 1.35, $25 minimum, rounded up) is no longer what a
 * customer is recommended. A cost is not a price. What survives is an ESTIMATED INCREMENTAL COST for
 * the Operator's eyes: the driver's paid time for the extra minutes there and back, once per trip, at
 * the configured hourly pay. No IRS mileage: drivers are not reimbursed, so it is not a cost. It is
 * labelled an estimate wherever it is shown. */

import { juniorEquivalent } from './optimizer/adapter.mjs';
import Pricing from '../../pricing.js';

export const POLICY_KEY = 'delivery_fee_policy';

export const DEFAULT_POLICY = Object.freeze({
  free_minutes: 45,            // one-way road minutes included in every product
  per_minute_cents: 200,       // $2 per minute past the free limit
  min_cents: 2000,             // $20 minimum once past the free limit
  round_to_cents: 500,         // nearest $5
  extra_trip_pct: 75,          // each extra trip costs 75% of the base
  trip_capacity_je: 1.0,       // junior-equivalents one truck load carries
  custom_quote_minutes: 90,    // past this: the figure plus "custom quote allowed"
  driver_hourly_cents: 1600,   // pay for the ESTIMATED incremental cost only
  wood_cost_cents_per_je: 0,   // wood is often free; configurable for the expected-contribution model
  min_evidence: 20,            // decided quotes per cohort before the learning view speaks
  min_level_evidence: 5,       // decided quotes at one fee level before it can be recommended
  no_answer_hours: 24,         // a QUOTED fee with no outcome after this long is nudged once
  policy_version: 1
});

/* [key, min, max, integer?] — a stored or posted value outside its range is not accepted. */
const RANGES = [
  ['free_minutes', 0, 600, true], ['per_minute_cents', 0, 100000, true],
  ['min_cents', 0, 1000000, true], ['round_to_cents', 1, 100000, true],
  ['extra_trip_pct', 0, 1000, true], ['trip_capacity_je', 0.1, 50, false],
  ['custom_quote_minutes', 1, 1440, true], ['driver_hourly_cents', 0, 100000, true],
  ['wood_cost_cents_per_je', 0, 1000000, true], ['min_evidence', 1, 100000, true],
  ['min_level_evidence', 1, 100000, true], ['no_answer_hours', 1, 24 * 365, true],
  ['policy_version', 1, 1000000, true]
];

/* The whole policy, with anything missing or invalid replaced by the default. A corrupt stored row
   must never make delivery cost something it should not, so a bad field is the default, not zero. */
export function normalizePolicy(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = { ...DEFAULT_POLICY };
  for (const [k, lo, hi, int] of RANGES) {
    const v = Number(src[k]);
    if (src[k] === undefined || src[k] === null || src[k] === '' || !Number.isFinite(v)) continue;
    if (v < lo || v > hi) continue;
    out[k] = int ? Math.round(v) : v;
  }
  if (out.custom_quote_minutes <= out.free_minutes) out.custom_quote_minutes = Math.max(DEFAULT_POLICY.custom_quote_minutes, out.free_minutes + 1);
  return out;
}

/* A POSTED change is checked strictly: say what is wrong rather than quietly keeping the old value. */
export function validatePolicyPatch(patch) {
  const problems = [];
  if (!patch || typeof patch !== 'object') return ['Send the settings to change.'];
  const known = new Set(RANGES.map((r) => r[0]));
  for (const k of Object.keys(patch)) {
    if (k === 'policy_version') continue;
    if (!known.has(k)) { problems.push(k + ' is not a delivery fee setting.'); continue; }
    const r = RANGES.find((x) => x[0] === k);
    const v = Number(patch[k]);
    if (patch[k] === null || patch[k] === '' || !Number.isFinite(v)) problems.push(k + ' must be a number.');
    else if (v < r[1] || v > r[2]) problems.push(k + ' must be between ' + r[1] + ' and ' + r[2] + '.');
    else if (r[3] && Math.round(v) !== v) problems.push(k + ' must be a whole number.');
  }
  return problems;
}

export async function readPolicy(db) {
  const row = await db.prepare(`SELECT value_json FROM operator_settings WHERE key = ?`)
    .bind(POLICY_KEY).first().catch(() => null);
  let v = null; try { v = row ? JSON.parse(row.value_json) : null; } catch { v = null; }
  return normalizePolicy(v);
}

export async function writePolicy(db, patch, { actor = 'OPERATOR', now = new Date().toISOString() } = {}) {
  const current = await readPolicy(db);
  const merged = normalizePolicy({ ...current, ...patch });
  const changed = RANGES.some(([k]) => k !== 'policy_version' && merged[k] !== current[k]);
  /* A new version only when something actually changed, so a save that changes nothing does not
     make every later quote look like it was made under a different policy. */
  merged.policy_version = changed ? current.policy_version + 1 : current.policy_version;
  await db.prepare(
    `INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at,
                                    updated_by = excluded.updated_by`
  ).bind(POLICY_KEY, JSON.stringify(merged), now, actor).run();
  return { policy: merged, changed, previous: current };
}

const money = (cents) => '$' + (Math.round(Number(cents) || 0) / 100).toFixed(2);
/* Half rounds up. Integer arithmetic on cents, never a float comparison on a half-way value. */
export const roundToNearest = (cents, to) => Math.round(Number(cents) / to) * to;

/* TRIPS FROM JUNIOR-EQUIVALENTS. A tiny tolerance so three Sophomores (1/3 each) are one Junior's
   worth, not 1.0000000000000002 and therefore two trips. Never fewer than one. */
export function tripsFor(je, capacity = DEFAULT_POLICY.trip_capacity_je) {
  const n = Number(je), cap = Number(capacity);
  if (!Number.isFinite(n) || n <= 0 || !Number.isFinite(cap) || cap <= 0) return 1;
  return Math.max(1, Math.ceil(n / cap - 1e-9));
}

/* Junior-equivalents of an order from its lines, by the repo's one package-to-JE rule
   (optimizer/adapter.mjs juniorEquivalent): Senior 3.1, Junior 1, Sophomore 1/3, Freshman 20/210, and
   a CUSTOM line (Fill My Space is one) by its piece count. `lines` are { package, quantity,
   custom_pieces }. */
export function orderJe(lines, standards) {
  const list = Array.isArray(lines) ? lines.filter((l) => l && l.package) : [];
  let je = 0;
  for (const l of list) {
    const q = Math.max(1, Number(l.quantity) || 1);
    je += q * juniorEquivalent(l.package, standards, l.custom_pieces);
  }
  return Math.round(je * 10000) / 10000;
}

/* TRIPS FROM AN ORDER'S LINES (senior-3-1). A Senior is a little more than three Juniors (3.1 JE) but it
   is brought in Pricing.SENIOR_LOADS deliveries, never a fourth trip for the extra tenth: each Senior
   line is that many trips, and everything else on the order is trips by its junior-equivalents as before. */
export function tripsForLines(lines, standards, capacity = DEFAULT_POLICY.trip_capacity_je) {
  const list = Array.isArray(lines) ? lines.filter((l) => l && l.package) : [];
  const senior = list.filter((l) => String(l.package).toUpperCase() === 'SENIOR')
    .reduce((n, l) => n + Math.max(1, Number(l.quantity) || 1), 0);
  const rest = list.filter((l) => String(l.package).toUpperCase() !== 'SENIOR');
  const seniorTrips = senior * Pricing.SENIOR_LOADS;
  if (!rest.length) return Math.max(1, seniorTrips);
  return seniorTrips + tripsFor(orderJe(rest, standards), capacity);
}

/* THE ESTIMATED INCREMENTAL COST, an Operator-side figure and an ESTIMATE: the driver's paid time
   for the extra minutes beyond the free limit, there and back, once per trip, at the configured
   hourly pay. No mileage reimbursement exists, so none is counted. */
export function estimatedIncrementalCostCents({ minutes, trips = 1, policy = DEFAULT_POLICY } = {}) {
  const p = normalizePolicy(policy);
  const m = Math.round(Number(minutes));
  if (!Number.isFinite(m) || m <= p.free_minutes) return 0;
  const t = Math.max(1, Math.round(Number(trips) || 1));
  return Math.round(t * 2 * ((m - p.free_minutes) / 60) * p.driver_hourly_cents);
}

/* THE RECOMMENDATION.
 *
 * INPUTS ARE OPERATIONAL ONLY: one-way road minutes, road miles (information, never in the
 * arithmetic), expected trips and the policy. Nothing about a customer can reach it: the function
 * reads exactly these four properties of its argument and nothing else. */
export function recommendDeliveryFee(input) {
  const minutesIn = input.minutes;
  const milesIn = input.miles;
  const tripsIn = input.trips;
  const policy = normalizePolicy(input.policy);

  const minutes = Math.round(Number(minutesIn));
  const miles = Number.isFinite(Number(milesIn)) && Number(milesIn) > 0 ? Math.round(Number(milesIn) * 10) / 10 : null;
  const trips = Math.max(1, Math.round(Number(tripsIn) || 1));

  if (!Number.isFinite(minutes) || minutes <= 0) {
    return { measured: false, free: false, fee_cents: null, base_cents: null, trips, minutes: null, miles,
      custom_quote_allowed: false, policy_version: policy.policy_version, estimated_cost_cents: null,
      why: 'The drive to this address could not be measured, so no fee is recommended.', working: [] };
  }

  const estimated = estimatedIncrementalCostCents({ minutes, trips, policy });
  if (minutes <= policy.free_minutes) {
    return { measured: true, free: true, fee_cents: 0, base_cents: 0, trips, minutes, miles,
      custom_quote_allowed: false, policy_version: policy.policy_version, estimated_cost_cents: 0,
      included_label: 'Delivery included',
      why: 'Delivery included. ' + minutes + ' minutes one way is inside the ' + policy.free_minutes +
        ' minutes every delivery includes, however many trips it takes.',
      working: [minutes + ' min one way, ' + policy.free_minutes + ' included: $0.00'] };
  }

  const excess = minutes - policy.free_minutes;
  const raw = Math.max(policy.min_cents, policy.per_minute_cents * excess);
  const base = roundToNearest(raw, policy.round_to_cents);
  const multiplied = trips <= 1 ? base
    : roundToNearest(base * (100 + policy.extra_trip_pct * (trips - 1)) / 100, policy.round_to_cents);
  const custom = minutes > policy.custom_quote_minutes;

  const working = [
    minutes + ' min one way, ' + policy.free_minutes + ' included, so ' + excess + ' min over',
    money(policy.per_minute_cents) + ' x ' + excess + ' min = ' + money(policy.per_minute_cents * excess) +
      ', minimum ' + money(policy.min_cents) + ' = ' + money(raw),
    'to the nearest ' + money(policy.round_to_cents) + ' = ' + money(base)
  ];
  if (trips > 1) {
    working.push(trips + ' trips: ' + money(base) + ' x (1 + ' + (policy.extra_trip_pct / 100) + ' x ' +
      (trips - 1) + ') = ' + money(base * (100 + policy.extra_trip_pct * (trips - 1)) / 100) +
      ', to the nearest ' + money(policy.round_to_cents) + ' = ' + money(multiplied));
  }
  return { measured: true, free: false, fee_cents: multiplied, base_cents: base, trips, minutes, miles,
    custom_quote_allowed: custom, policy_version: policy.policy_version, estimated_cost_cents: estimated,
    why: minutes + ' minutes one way is ' + excess + ' past the ' + policy.free_minutes +
      ' included. Recommended fee ' + money(multiplied) + (trips > 1 ? ' for ' + trips + ' trips' : '') + '.' +
      (custom ? ' Past ' + policy.custom_quote_minutes + ' minutes a custom quote is allowed: quote it yourself or decline it.' : ''),
    working };
}
