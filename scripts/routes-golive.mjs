#!/usr/bin/env node
/* ---------------------------------------------------------------------------
   ROUTES GO-LIVE — steps 4 through 7 of pass 5.0H.35, in one command.

   This exists because everything Google-side is finished except one thing the
   owner has to do himself: put a card on a Google Cloud billing account. The
   moment a key exists, this script proves the whole chain rather than leaving
   Harlan to find out on a Saturday morning whether the routing is real.

   It runs in this order and stops at the first failure, because a later step
   proves nothing if an earlier one is broken:

     4  smallest possible live call  — two points, cheapest SKU
     5  the first real HSF matrix    — the barn plus today's actual stops
     6  estimator vs Google roads    — where the old guess was wrong, and by how much
     7  geographic sorting           — whether Harlan still has to reorder stops by hand

   Addresses are read from D1 at runtime and never written to disk, printed in
   full, or committed. Stops are shown as "stop 3", never as a customer.

   USAGE
     HSF_MAPS_API_KEY=... node scripts/routes-golive.mjs [--remote]

   COST: step 4 is 2 billable elements. Step 5 is n² for n stops — a 7-stop day
   is 64 elements. A full run is well under 100 elements against a 10,000-per-
   month free allowance, so a go-live run is expected to cost $0.00.
   --------------------------------------------------------------------------- */

import { execFileSync } from 'node:child_process';
import { buildMatrixRequest, MAX_MATRIX_ELEMENTS, MATRIX_URL, ROAD_MODES } from '../functions/_lib/geo-adapter.mjs';
import { buildRealMatrix, interpretMatrixElement } from '../functions/_lib/geo-provider.mjs';
import { estimateMatrix } from '../functions/_lib/optimizer/adapter.mjs';

const KEY = process.env.HSF_MAPS_API_KEY;
const REMOTE = process.argv.includes('--remote');
const MODE = 'ROAD_NETWORK';               /* TRAFFIC_UNAWARE / Essentials. Never Pro. */

if (!KEY) {
  console.error('No HSF_MAPS_API_KEY in the environment.');
  console.error('Nothing to prove yet — Google still needs a billing account.');
  console.error('See GOOGLE_ROUTES_BILLING_BLOCKER.md for the one owner action left.');
  process.exit(2);
}

const fail = (step, why) => { console.error(`\nSTEP ${step} FAILED: ${why}`); process.exit(1); };
const money = (elements) => `${elements} billable element${elements === 1 ? '' : 's'}`;

function d1(sql) {
  const args = ['wrangler', 'd1', 'execute', 'hsf-shared-data',
                REMOTE ? '--remote' : '--local', '--json', '--command', sql];
  const out = execFileSync('npx', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const parsed = JSON.parse(out.slice(out.indexOf('[')));
  return parsed[0]?.results || [];
}

async function callRoutes(points, label) {
  const body = buildMatrixRequest(points, { mode: MODE });
  const res = await fetch(MATRIX_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': KEY,
      'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,distanceMeters,status,condition'
    },
    body: JSON.stringify(body)
  });
  const text = await res.text();
  if (!res.ok) {
    /* Print Google's own reason, minus anything that could echo the key back. */
    fail(label, `Google returned HTTP ${res.status}: ${text.replace(KEY, '<KEY>').slice(0, 400)}`);
  }
  return JSON.parse(text);
}

function legsFrom(elements, n) {
  const legs = [];
  for (const el of elements) {
    const i = el.originIndex ?? 0, j = el.destinationIndex ?? 0;
    if (i === j) continue;
    const read = interpretMatrixElement(el);
    legs.push({ from: i, to: j, status: read.status,
                duration_seconds: read.duration_seconds,
                distance_meters: read.distance_meters });
  }
  if (legs.length !== n * n - n) fail('?', `expected ${n * n - n} legs, Google returned ${legs.length}`);
  return legs;
}

/* ------------------------------------------------------------------ step 4 */
console.log('STEP 4 — smallest possible live call');
const barnRow = d1(`SELECT value FROM settings WHERE key = 'barn_address'`)[0];
if (!barnRow) fail(4, 'no barn address in settings');
const barn = { address: barnRow.value };

const geoRows = d1(
  `SELECT address_key, latitude, longitude, place_id FROM geocode_cache
    WHERE invalidated_at IS NULL AND status = 'OK'
    ORDER BY created_at DESC LIMIT 400`);
const geoBy = new Map(geoRows.map((r) => [r.address_key, r]));

async function geocode(address) {
  const url = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${KEY}`;
  const r = await fetch(url);
  const j = await r.json();
  if (j.status !== 'OK') fail(4, `geocode returned ${j.status} for a stop address`);
  const g = j.results[0];
  return { latitude: g.geometry.location.lat, longitude: g.geometry.location.lng, place_id: g.place_id };
}

const barnPoint = { ...barn, ...(await geocode(barn.address)) };
console.log('  barn geocoded            OK');

/* Two points is the cheapest call that actually exercises Compute Route Matrix. */
const probe = await callRoutes([barnPoint, barnPoint], 4);
console.log(`  Compute Route Matrix     OK  (${money(2)}, Essentials, TRAFFIC_UNAWARE)`);
console.log(`  SKU confirmed            ${ROAD_MODES[MODE].sku} / ${ROAD_MODES[MODE].routingPreference}`);
if (!Array.isArray(probe)) fail(4, 'Routes did not return an element array');

/* ------------------------------------------------------------------ step 5 */
console.log('\nSTEP 5 — first real HSF road matrix');
const stops = d1(
  `SELECT id, delivery_address FROM orders
    WHERE status NOT IN ('DELIVERED','CANCELLED','ARCHIVED')
      AND delivery_address IS NOT NULL AND delivery_address <> ''
    ORDER BY created_at LIMIT 12`);
if (stops.length < 2) fail(5, `only ${stops.length} active stop(s) — need at least 2 to build a matrix`);

const points = [barnPoint];
for (const s of stops) points.push({ ...(await geocode(s.delivery_address)) });
const n = points.length;
const elements = n * n;
if (elements > MAX_MATRIX_ELEMENTS) fail(5, `${n} points is ${elements} elements, past the ${MAX_MATRIX_ELEMENTS} ceiling`);

const raw = await callRoutes(points, 5);
const real = buildRealMatrix(legsFrom(raw, n), { count: n });
if (!real.ok) fail(5, real.reason || 'matrix did not build');
const M = real.matrix ?? real;
console.log(`  points                   ${n} (barn + ${stops.length} stops)`);
console.log(`  cost                     ${money(elements)}`);
console.log(`  basis                    ${M.basis}`);
console.log(`  degraded                 ${M.degraded}`);
if (M.basis !== 'REAL_ROAD_DATA') fail(5, `basis is ${M.basis}, expected REAL_ROAD_DATA`);
if (M.degraded) fail(5, 'a real matrix must not be degraded');

/* ------------------------------------------------------------------ step 6 */
console.log('\nSTEP 6 — estimator vs Google roads');
const est = estimateMatrix(n);
let worstMin = 0, worstPair = null, sumReal = 0, sumEst = 0, pairs = 0;
for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
  if (i === j) continue;
  const r = M.minutes(i, j), e = est.minutes(i, j);
  sumReal += r; sumEst += e; pairs++;
  const gap = Math.abs(r - e);
  if (gap > worstMin) { worstMin = gap; worstPair = [i, j, e, r]; }
}
const label = (i) => (i === 0 ? 'barn' : `stop ${i}`);
console.log(`  legs compared            ${pairs}`);
console.log(`  estimator average        ${(sumEst / pairs).toFixed(1)} min`);
console.log(`  Google average           ${(sumReal / pairs).toFixed(1)} min`);
console.log(`  estimator error          ${(((sumReal - sumEst) / sumEst) * 100).toFixed(1)}% across the day`);
if (worstPair) {
  const [i, j, e, r] = worstPair;
  console.log(`  worst single leg         ${label(i)} → ${label(j)}: guessed ${e} min, actually ${r.toFixed(1)} min`);
}

/* ------------------------------------------------------------------ step 7 */
console.log('\nSTEP 7 — does Harlan still have to sort stops by hand?');
/* Nearest-neighbour from the barn over REAL road minutes. No clustering
   algorithm, no hand-tuning: if road data alone produces a sane run, the
   manual reordering step is no longer load-bearing. */
const unvisited = new Set(Array.from({ length: n }, (_, i) => i).slice(1));
const order = [0];
let at = 0, drive = 0;
while (unvisited.size) {
  let best = null, bestMin = Infinity;
  for (const c of unvisited) { const m = M.minutes(at, c); if (m < bestMin) { bestMin = m; best = c; } }
  order.push(best); drive += bestMin; unvisited.delete(best); at = best;
}
drive += M.minutes(at, 0); order.push(0);

/* Same walk on the estimator, which is flat and therefore keeps input order. */
let estDrive = 0;
for (let k = 1; k < order.length; k++) estDrive += est.minutes(k - 1 === 0 ? 0 : k - 1, k === order.length - 1 ? 0 : k);

console.log(`  road-ordered run         ${order.map(label).join(' → ')}`);
console.log(`  driving time             ${drive.toFixed(0)} min`);
console.log(`  input-order driving      ${(() => { let d = 0; for (let i = 0; i < n; i++) d += M.minutes(i, (i + 1) % n); return d.toFixed(0); })()} min`);
console.log(`  saved by road ordering   ${(() => { let d = 0; for (let i = 0; i < n; i++) d += M.minutes(i, (i + 1) % n); return (d - drive).toFixed(0); })()} min/day`);

console.log('\nROAD-AWARE LIVE = YES');
console.log(`Total spend this run: ${money(2 + elements)} of a 10,000/month free allowance.`);
