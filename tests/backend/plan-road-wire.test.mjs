/* PASS 5.0H.35 — the wire between the road matrix and the plan.

   Everything needed for road-aware planning existed for several passes: the
   provider, the cache, the element cap, the engine's matrix interface. What
   did not exist was the line that handed the engine a matrix. Until it did,
   every plan silently fell back to the estimator — correctly labelled, but a
   guess. These tests hold that wire in place and, just as importantly, hold
   the fallback in place so a bad matrix can never be served as road data.

   No network.
     node tests/backend/plan-road-wire.test.mjs */

import { buildOptInput, defaultAssumptions, estimateMatrix } from '../../functions/_lib/optimizer/adapter.mjs';
import { buildRealMatrix } from '../../functions/_lib/geo-provider.mjs';
import { readFileSync } from 'node:fs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* --- the wire exists at all ---------------------------------------------- */
const planSrc = readFileSync(new URL('../../functions/api/operator/plan.js', import.meta.url), 'utf8');
ok('the plan endpoint asks the provider for a real matrix',
   /computeTravelMatrix\(/.test(planSrc));
ok('and hands what it gets to the engine',
   /buildOptInput\(\{[\s\S]{0,400}matrix\s*[,}]/.test(planSrc));
ok('it asks for the cheap road mode, never Pro traffic',
   /mode:\s*'ROAD_NETWORK'/.test(planSrc));
ok("it never asks for TRAFFIC_AWARE from the planning path",
   !/TRAFFIC_AWARE/.test(planSrc));
ok('the barn is point 0, matching the engine convention',
   /\[\s*barnPoint\s*,\s*\.\.\.orders/.test(planSrc));

/* --- a real matrix produces a ROUTE, not a CAPACITY DRAFT ---------------- */
const n = 4;
const legs = [];
const MIN = [[0, 19, 21, 30], [18.6, 0, 18.6, 19.3], [21.3, 18.9, 0, 14.3], [29.3, 18.9, 15.3, 0]];
for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
  if (i === j) continue;
  legs.push({ from: i, to: j, status: 'OK',
              duration_seconds: Math.round(MIN[i][j] * 60),
              distance_meters: Math.round(MIN[i][j] * 900) });
}
const real = buildRealMatrix(legs, { count: n });
ok('a complete set of legs builds a real matrix', real.ok, real.reason);
const M = real.matrix ?? real;
eq('and it is labelled as real road data', M.basis, 'REAL_ROAD_DATA');
eq('and it does not claim to be degraded', M.degraded, false);

/* asymmetry is the tell: an estimator cannot produce it */
ok('real road data is asymmetric — barn out and barn back differ',
   Math.abs(M.minutes(0, 1) - M.minutes(1, 0)) > 0.01,
   { out: M.minutes(0, 1), back: M.minutes(1, 0) });
const est = estimateMatrix(n);
eq('the estimator, by contrast, is perfectly symmetric',
   est.minutes(0, 1), est.minutes(1, 0));
eq('and uses one flat number for every barn leg', est.minutes(2, 0), est.minutes(3, 0));
ok('which is why it cannot sort stops: every ordering ties',
   est.minutes(1, 2) === est.minutes(2, 3));

/* --- return-to-barn / reload legs are real ------------------------------- */
for (let i = 1; i < n; i++) {
  ok(`stop ${i} -> barn uses measured road time, not the flat 15-minute guess`,
     Math.abs(M.minutes(i, 0) - est.minutes(i, 0)) > 1,
     { road: M.minutes(i, 0), guess: est.minutes(i, 0) });
}

/* --- the fallback still guards ------------------------------------------- */
const incomplete = buildRealMatrix(legs.slice(0, 3), { count: n });
ok('a matrix missing legs is refused rather than served as road data',
   !incomplete.ok, incomplete);

const base = {
  orders: [], drivers: [], trucks: [], availability: [],
  standards: { rev: 1, packages: {}, inputs: {} },
  loadPoint: { id: 'barn', name: 'The barn' }, assumptions: defaultAssumptions()
};
const noMatrix = buildOptInput({ ...base });
eq('with no matrix at all the engine falls back to the estimator',
   noMatrix.matrix.basis, 'ESTIMATED');
const junkMatrix = buildOptInput({ ...base, matrix: { basis: 'REAL_ROAD_DATA' } });
eq('an object that merely CLAIMS to be road data is rejected too',
   junkMatrix.matrix.basis, 'ESTIMATED');
eq('a genuine matrix is accepted', buildOptInput({ ...base, matrix: M }).matrix.basis, 'REAL_ROAD_DATA');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
