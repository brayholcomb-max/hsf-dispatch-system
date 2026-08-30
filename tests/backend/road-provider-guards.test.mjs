/* PASS 5.0H.30 — spending Google's API like it is HSF's money, because it is.

   The failure this guards against is not a wrong route. It is a retry loop, or
   two screens asking for the same Saturday, quietly turning one $0 month into a
   bill. And the second failure is subtler: serving Google content past the
   window Google allows it to be kept.

   No network. A stub provider counts every call it is asked to make, which is
   the number that actually matters.

     node tests/backend/road-provider-guards.test.mjs */

import * as geo from '../../functions/_lib/geo-adapter.mjs';
import { buildRealMatrix } from '../../functions/_lib/geo-provider.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const LIVE = { HSF_MAPS_API_KEY: 'not-a-real-key', HSF_MAPS_ENABLED: 'true' };
const pts = (n) => Array.from({ length: n }, (_, i) => ({ place_id: 'p' + i }));

/* A database that remembers what was written, so the cache path is real. */
function fakeDb() {
  const rows = [];
  return {
    rows,
    batched: [],
    prepare(sql) {
      const self = this;
      return {
        bind(...args) {
          return {
            async first() {
              if (!/travel_matrix_cache/.test(sql)) return null;
              const [o, d, bucket, provider, now] = args;
              return self.rows.find((r) => r.origin_key === o && r.dest_key === d &&
                r.departure_bucket === bucket && r.provider === provider &&
                (!r.expires_at || r.expires_at > now)) || null;
            },
            async run() {},
            _insert: args
          };
        }
      };
    },
    async batch(stmts) {
      this.batched.push(stmts);
      for (const st of stmts) {
        const a = st._insert || [];
        rows.push({ id: a[0], origin_key: a[1], dest_key: a[2], departure_bucket: a[3],
                    duration_seconds: a[4], distance_meters: a[5], provider: 'GOOGLE',
                    status: 'OK', created_at: a[6], expires_at: a[7] });
      }
    }
  };
}

/* A provider that answers correctly and counts how often it is asked. */
function counter(n) {
  const state = { calls: 0 };
  state.fetch = async () => {
    state.calls++;
    const out = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      if (i === j) continue;
      out.push({ originIndex: i, destinationIndex: j, condition: 'ROUTE_EXISTS',
                 duration: '600s', distanceMeters: 5000 });
    }
    return { ok: true, json: async () => out };
  };
  return state;
}

console.log('== a day too big for one request is refused before it is billed ==');
{
  const big = await geo.computeTravelMatrix(LIVE, fakeDb(), pts(26), { fetchImpl: async () => {
    throw new Error('must not be called'); } });
  eq('it is refused', big.ok, false);
  eq('with a named status', big.status, 'TOO_LARGE');
  eq('and Google was never called', big.called_provider, false);
  ok('and the message says what to do', /Split the day/.test(big.reason), big.reason);
  eq('26 points is 676 elements, past the 625 limit', big.elements, 676);
}
eq('the guard matches Google’s published ceiling', geo.MAX_MATRIX_ELEMENTS, 625);

console.log('\n== identical inputs are never billed twice ==');
{
  const db = fakeDb();
  const c = counter(4);
  const first = await geo.computeTravelMatrix(LIVE, db, pts(4), { fetchImpl: c.fetch });
  eq('the first plan calls Google', first.ok, true);
  eq('exactly once', c.calls, 1);
  eq('and it was a real call', first.called_provider, true);

  const second = await geo.computeTravelMatrix(LIVE, db, pts(4), { fetchImpl: c.fetch });
  eq('planning the same day again succeeds', second.ok, true);
  eq('WITHOUT calling Google again', c.calls, 1);
  eq('served from the cache', second.from_cache, true);
  eq('and it is still real road data', second.basis, 'REAL_ROAD_DATA');

  /* Re-planning because a phone number changed must be free: the roads between
     the same houses have not moved. */
  const third = await geo.computeTravelMatrix(LIVE, db, pts(4), { fetchImpl: c.fetch });
  eq('and a third time is still free', c.calls, 1);
  ok('the matrix still answers', third.matrix.minutes(0, 1) === 10, third.matrix.minutes(0, 1));
}

console.log('\n== a materially different day DOES get its own request ==');
{
  const db = fakeDb();
  const c4 = counter(4), c5 = counter(5);
  await geo.computeTravelMatrix(LIVE, db, pts(4), { fetchImpl: c4.fetch });
  await geo.computeTravelMatrix(LIVE, db, pts(5), { fetchImpl: c5.fetch });
  eq('adding a customer is a new question', c5.calls, 1);
}

console.log('\n== concurrent identical requests collapse into one ==');
{
  const db = fakeDb();
  const c = counter(4);
  const [a, b, d] = await Promise.all([
    geo.computeTravelMatrix(LIVE, db, pts(4), { fetchImpl: c.fetch }),
    geo.computeTravelMatrix(LIVE, db, pts(4), { fetchImpl: c.fetch }),
    geo.computeTravelMatrix(LIVE, db, pts(4), { fetchImpl: c.fetch })
  ]);
  ok('all three callers get an answer', a.ok && b.ok && d.ok);
  eq('but Google was asked once', c.calls, 1);
}

console.log('\n== Google content expires; HSF content does not ==');
{
  const db = fakeDb();
  const c = counter(3);
  await geo.computeTravelMatrix(LIVE, db, pts(3), { fetchImpl: c.fetch });
  ok('every cached leg carries an expiry', db.rows.length > 0 && db.rows.every((r) => !!r.expires_at),
     db.rows.map((r) => r.expires_at));
  eq('thirty days, the conservative reading of Google’s terms', geo.GOOGLE_CONTENT_TTL_DAYS, 30);

  /* Age every row out and ask again: expired content must not be served. */
  db.rows.forEach((r) => { r.expires_at = '2020-01-01T00:00:00.000Z'; });
  const after = await geo.computeTravelMatrix(LIVE, db, pts(3), { fetchImpl: c.fetch });
  eq('expired legs are refetched rather than reused', c.calls, 2);
  eq('and the result is real again', after.basis, 'REAL_ROAD_DATA');
}

console.log('\n== every way Google can fail, and none of them lie ==');
{
  const cases = [
    ['a 500', async () => ({ ok: false, status: 500, text: async () => 'boom' })],
    ['a quota refusal', async () => ({ ok: false, status: 429, text: async () => 'RESOURCE_EXHAUSTED' })],
    ['a timeout', async () => { throw new Error('network timeout'); }],
    ['a malformed body', async () => ({ ok: true, json: async () => ({ nonsense: true }) })],
    ['one unroutable destination', async () => ([
      { originIndex: 0, destinationIndex: 1, condition: 'ROUTE_NOT_FOUND' },
      { originIndex: 1, destinationIndex: 0, condition: 'ROUTE_EXISTS', duration: '300s', distanceMeters: 100 }
    ])].map((v, i) => i === 1 ? (async () => ({ ok: true, json: async () => v })) : v)
  ];
  for (const [name, impl] of cases) {
    const r = await geo.computeTravelMatrix(LIVE, fakeDb(), pts(2), { fetchImpl: impl });
    ok(name + ' never produces a road matrix', !r.ok, { name, r: r.status });
    ok(name + ' says it falls back to estimates',
       r.falls_back_to === 'ESTIMATED' || r.status === 'INCOMPLETE' || r.status === 'ERROR',
       { status: r.status, falls_back_to: r.falls_back_to });
  }
}

console.log('\n== with no credential, nothing is attempted ==');
{
  const r = await geo.computeTravelMatrix({}, fakeDb(), pts(3),
    { fetchImpl: async () => { throw new Error('must not be called'); } });
  eq('it is not configured', r.status, 'NOT_CONFIGURED');
  eq('and Google was never called', r.called_provider, false);
}

console.log('\n== a half-returned matrix is never served as road data ==');
{
  const half = buildRealMatrix([{ from: 0, to: 1, status: 'OK', duration_seconds: 600 }], { count: 3 });
  ok('it refuses to build', !half.ok, half);
  ok('and says how far short it fell', half.have < half.needed, half);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
