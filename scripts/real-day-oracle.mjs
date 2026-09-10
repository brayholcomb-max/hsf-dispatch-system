/* IS THE REAL SATURDAY THE BEST REAL SATURDAY? (5.0H.77)
 *
 * 5.0H.76 said the route was "provably optimal". It was not. That oracle ran on
 * a synthetic coordinate grid — sqrt(dx² + dy²) × 3 + 4 — and proved something
 * real but different: the solver is exact on a representative four-stop SHAPE.
 * Real geography is the thing route optimization optimizes, so a grid cannot
 * answer whether the ACTUAL day is the best actual day.
 *
 * This closes that gap. It reads the day exactly as the planner saw it, through
 * an endpoint that carries indices and minutes and no customer field at all,
 * and hands it to the same exact oracle the synthetic tests use.
 *
 *   node scripts/real-day-oracle.mjs 2026-09-12 [--prod]
 *
 * IT WRITES NOTHING AND PRINTS NO PII. Stops are numbered. That is deliberate:
 * a diagnostic whose output cannot be pasted anywhere dangerous is a diagnostic
 * somebody will actually run.
 */

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { exactBest } from '../tests/backend/_oracle.mjs';

const date = process.argv[2] || new Date().toISOString().slice(0, 10);
const useProd = process.argv.includes('--prod');
const API = useProd ? 'https://sop-20i.pages.dev' : 'http://127.0.0.1:8788';
const token = useProd
  ? readFileSync(join(homedir(), '.hsf', 'operator-token'), 'utf8').trim()
  : 'local-dev-operator-token-abc123';

const res = await fetch(API + '/api/operator/plan-input?date=' + date, {
  headers: { Authorization: 'Bearer ' + token }
});
const body = await res.json();
if (!body || !body.ok) {
  console.error('could not read the day:', JSON.stringify(body).slice(0, 300));
  process.exit(1);
}

const hhmm = (m) => {
  if (!Number.isFinite(m)) return '—';
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + ':' + String(r).padStart(2, '0') + ' ' + ampm;
};
const hm = (m) => Math.floor(m / 60) + 'h ' + String(Math.round(m % 60)).padStart(2, '0') + 'm';

console.log('\nREAL DAY ORACLE — ' + date);
console.log('road basis      : ' + body.travel.basis + ' via ' + body.travel.provider +
            (body.travel.degraded ? '  (DEGRADED)' : ''));
console.log('stops           : ' + body.stops.length +
            '   drivers: ' + body.drivers.length);
if (!body.stops.length) { console.log('\nnothing planned on that day.\n'); process.exit(0); }

/* Rebuild the optimizer input from indices and minutes only.

   THE MATRIX IS TIME-DEPENDENT and is rebuilt as one, by nearest departure
   bucket, exactly as production reads it. Collapsing it to a single hour would
   hand the oracle an easier day than the planner actually solved. */
const B = (body.travel.buckets && body.travel.buckets.length)
  ? body.travel.buckets : [480];
const CUBE = body.travel.minutes;
const MILES = body.travel.miles;
const bucketFor = (departAt) => {
  let best = 0, bestGap = Infinity;
  for (let k = 0; k < B.length; k++) {
    const gap = Math.abs(B[k] - (Number.isFinite(departAt) ? departAt : B[0]));
    if (gap < bestGap) { bestGap = gap; best = k; }
  }
  return best;
};
const matrix = {
  size: body.travel.size,
  providerName: body.travel.provider || 'production',
  trafficAware: !!body.travel.traffic_aware,
  buckets: B,
  degraded: !!body.travel.degraded,
  basis: body.travel.basis,
  minutes: (i, j, departAt) => CUBE[bucketFor(departAt)][i][j],
  miles: (i, j) => MILES[i][j],
  peakSpread: () => 1.0
};
const input = {
  stops: body.stops.map((s) => ({
    orderId: 'stop' + s.index, pointIndex: s.point_index,
    juniorEquivalent: s.junior_equivalent, serviceMinutes: s.service_minutes,
    extraServiceMinutes: s.extra_service_minutes || 0,
    hardStart: s.hard_start, hardEnd: s.hard_end,
    hardIntervals: s.hard_intervals && s.hard_intervals.length ? s.hard_intervals : null,
    isCommitted: s.committed,
    /* Without this, "deliver nothing" scores as the best possible day. */
    deferPenalty: s.defer_penalty
  })),
  drivers: body.drivers.map((d, i) => ({
    driverId: 'driver' + i, truckId: 'truck' + i,
    capacityJuniors: d.capacity_juniors,
    availableStart: d.available_start, availableEnd: d.available_end,
    availableEndIsHard: d.available_end_is_hard,
    maxPaidMinutes: null, preference: 'NORMAL',
    returnToBarnRequired: d.return_to_barn_required
  })),
  loadPoints: body.load_points || [],
  homeBaseId: ((body.load_points || [])[0] || {}).id || 'barn',
  assumptions: body.assumptions,
  matrix,
  weights: body.weights || undefined
};

const t0 = Date.now();
const best = exactBest(input);
const ms = Date.now() - t0;

const prod = body.production.paid_minutes;
console.log('\n  plans enumerated: ' + best.candidatesConsidered + '   (' + ms + 'ms)');
console.log('  best feasible   : ' + (best.feasible ? hm(best.paidMinutes) +
            '  (' + Math.round(best.paidMinutes) + ' min)' : 'INFEASIBLE'));
console.log('  HSF plan        : ' + hm(prod) + '  (' + Math.round(prod) + ' min)');
if (best.feasible) {
  const gap = Math.round((prod - best.paidMinutes) * 10) / 10;
  console.log('  gap             : ' + gap + ' min' +
              (gap === 0 ? '   HSF matched the best plan that exists'
                : '   $' + ((gap / 60) * 16).toFixed(2) + ' of labour'));
}
console.log('\n  best plan, by stop number (no customer detail):');
for (const d of (best.plan && best.plan.driverLoads) || []) {
  (d || []).forEach((seg, i) => {
    console.log('    load ' + (i + 1) + ': stops ' +
      (seg.stops || []).map((n) => '#' + (n + 1)).join(' → ') +
      '   at ' + (seg.loadPointId || 'barn'));
  });
}
console.log('\n  HSF: ' + body.production.stops + ' stops, ' +
  body.production.drivers_used + ' driver(s), ' + body.production.reloads +
  ' reload(s), ' + body.production.violations + ' violation(s)\n');
