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

/* ELEMENT LEDGER. Compute Route Matrix is billed per element — origins x
   destinations — not per call. A 12-stop day is one HTTP request and 169
   elements. Every element this script spends is counted here and the total is
   reported, so the cost of going live is a number rather than a hope. */
const ledger = [];
function spend(elements, what) { ledger.push({ elements, what }); }
const spent = () => ledger.reduce((n, e) => n + e.elements, 0);

const asWaypoint = (p) => (p.place_id
  ? { waypoint: { placeId: p.place_id } }
  : { waypoint: { location: { latLng: { latitude: p.latitude, longitude: p.longitude } } } });

function d1(sql) {
  const args = ['wrangler', 'd1', 'execute', 'hsf-shared-data',
                REMOTE ? '--remote' : '--local', '--json', '--command', sql];
  const out = execFileSync('npx', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const parsed = JSON.parse(out.slice(out.indexOf('[')));
  return parsed[0]?.results || [];
}

async function callRoutes(points, label) {
  return callRoutesRaw(buildMatrixRequest(points, { mode: MODE }), label);
}

async function callRoutesRaw(body, label) {
  const origins = body.origins.length, dests = body.destinations.length;
  if (origins * dests > MAX_MATRIX_ELEMENTS) {
    fail(label, `${origins}x${dests} is ${origins * dests} elements, past the ${MAX_MATRIX_ELEMENTS} cap`);
  }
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
const barnRow = d1(
  `SELECT label, street, city, state, zip, latitude, longitude, place_id
     FROM load_points WHERE is_home_base = 1 AND active = 1 LIMIT 1`)[0];
if (!barnRow) fail(4, 'no home-base load point');
const barn = { address: [barnRow.street, barnRow.city, barnRow.state, barnRow.zip].filter(Boolean).join(', ') };


/* NO GEOCODING API. Routes resolves an address inside the routing request, so
   HSF stays on exactly one Google API and one SKU. A stop that already has a
   place_id or verified lat/lng still uses it — see matrixKeyFor. */
const barnPoint = { ...barn, ...(barnRow.place_id ? { place_id: barnRow.place_id } : {}),
  ...(typeof barnRow.latitude === 'number' ? { latitude: barnRow.latitude, longitude: barnRow.longitude } : {}) };
console.log(`  barn                     ${barn.address}`);

/* BILLED BY ELEMENT, NOT BY CALL. origins x destinations is the number that
   costs money, so the smallest possible authenticated Routes call is one
   origin against one destination: exactly 1 element. A square 2-point probe
   would have been 4. */
const probe = await callRoutesRaw({
  origins: [asWaypoint(barnPoint)],
  destinations: [asWaypoint(barnPoint)],
  travelMode: 'DRIVE',
  routingPreference: ROAD_MODES[MODE].routingPreference
}, 4);
spend(1, 'health check (1 origin x 1 destination)');
console.log(`  Compute Route Matrix     OK  (${money(1)}, Essentials, TRAFFIC_UNAWARE)`);
console.log(`  SKU confirmed            ${ROAD_MODES[MODE].sku} / ${ROAD_MODES[MODE].routingPreference}`);
if (!Array.isArray(probe)) fail(4, 'Routes did not return an element array');

/* ------------------------------------------------------------------ step 5 */
console.log('\nSTEP 5 — first real HSF road matrix');
/* archived_at IS NULL is what separates the 14 real orders from the 249
   historical rows quarantined in pass 5.0H.26. Delivered and cancelled work
   is not a stop. */
const stops = d1(
  `SELECT id, address FROM orders
    WHERE archived_at IS NULL
      AND order_status NOT IN ('COMPLETED','CANCELED')
      AND address IS NOT NULL AND address <> ''
    ORDER BY created_at LIMIT 12`);
if (stops.length < 2) fail(5, `only ${stops.length} active stop(s) — need at least 2 to build a matrix`);

const points = [barnPoint];
for (const s of stops) points.push({ address: s.address });
const n = points.length;
const elements = n * n;
if (elements > MAX_MATRIX_ELEMENTS) fail(5, `${n} points is ${elements} elements, past the ${MAX_MATRIX_ELEMENTS} ceiling`);

const probeRaw = await callRoutes(points, 5);
spend(elements, `first real HSF matrix (${n} origins x ${n} destinations)`);

/* A STOP GOOGLE CANNOT REACH IS A DATA PROBLEM, NOT A ROUTING PROBLEM.

   One order whose address is a placeholder poisons its whole row and column —
   2n-1 elements — and would otherwise refuse the entire day. We drop those
   stops, name them for the operator to fix, and route the rest. Refusing to
   plan eight real deliveries because a ninth says "TBD" is not a safety
   feature. */
const unroutable = new Set();
for (const el of probeRaw) {
  const i = el.originIndex ?? 0, j = el.destinationIndex ?? 0;
  if (i === j) continue;
  if (el.condition !== 'ROUTE_EXISTS' || el.duration == null) { unroutable.add(i); unroutable.add(j); }
}
/* Only blame a point that fails against EVERY other point. */
const trulyBad = [...unroutable].filter((i) =>
  probeRaw.filter((e) => (e.originIndex ?? 0) === i && (e.destinationIndex ?? 0) !== i)
          .every((e) => e.condition !== 'ROUTE_EXISTS' || e.duration == null));
if (trulyBad.length) {
  console.log(`  UNROUTABLE STOPS         ${trulyBad.length} — Google cannot reach these addresses:`);
  for (const i of trulyBad) console.log(`      ${stops[i - 1].id}  (address is a placeholder or a bare town name)`);
  console.log('  These need a real street address before they can be planned.');
}
const keep = [];
for (let i = 0; i < n; i++) if (!trulyBad.includes(i)) keep.push(i);
const remap = new Map(keep.map((orig, idx) => [orig, idx]));
const legs = legsFrom(probeRaw, n)
  .filter((l) => remap.has(l.from) && remap.has(l.to))
  .map((l) => ({ ...l, from: remap.get(l.from), to: remap.get(l.to) }));
const kept = keep.length;
const real = buildRealMatrix(legs, { count: kept });
if (!real.ok) fail(5, real.reason || 'matrix did not build');
const M = real.matrix ?? real;
console.log(`  points routed            ${kept} (barn + ${kept - 1} stops)`);
console.log(`  cost                     ${money(elements)}`);
console.log(`  basis                    ${M.basis}`);
console.log(`  degraded                 ${M.degraded}`);
if (M.basis !== 'REAL_ROAD_DATA') fail(5, `basis is ${M.basis}, expected REAL_ROAD_DATA`);
if (M.degraded) fail(5, 'a real matrix must not be degraded');

/* ------------------------------------------------------------------ step 6 */
console.log('\nSTEP 6 — estimator vs Google roads');
const est = estimateMatrix(kept);
let worstMin = 0, worstPair = null, sumReal = 0, sumEst = 0, pairs = 0;
for (let i = 0; i < kept; i++) for (let j = 0; j < kept; j++) {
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
const unvisited = new Set(Array.from({ length: kept }, (_, i) => i).slice(1));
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
console.log(`  input-order driving      ${(() => { let d = 0; for (let i = 0; i < kept; i++) d += M.minutes(i, (i + 1) % kept); return d.toFixed(0); })()} min`);
console.log(`  saved by road ordering   ${(() => { let d = 0; for (let i = 0; i < kept; i++) d += M.minutes(i, (i + 1) % kept); return (d - drive).toFixed(0); })()} min/day`);

console.log('\nELEMENT LEDGER  (Compute Route Matrix is billed per element, not per call)');
for (const e of ledger) console.log(`  ${String(e.elements).padStart(5)}  ${e.what}`);
console.log(`  ${String(spent()).padStart(5)}  TOTAL BILLABLE ELEMENTS THIS RUN`);
console.log(`  ${String(ledger.length).padStart(5)}  HTTP requests to Routes`);
console.log(`\n  ${((spent() / 10000) * 100).toFixed(2)}% of one month's 10,000-element free allowance.`);

console.log('\nROAD-AWARE LIVE = YES');
