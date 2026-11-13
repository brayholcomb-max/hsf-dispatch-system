/* Pass 5.0H.5 — the server holds the plan, and the database settles the race.

   Two things 5.0H.4 claimed and did not have.

   THE FIRST was "the submitted plan is checked against the offered one". The
   check compared `body.plan_fingerprint` to a fingerprint computed from
   `body.assignments` — two fields the caller controls. Change both together and
   it passed; omit the fingerprint and the check was skipped, because it was
   written `if (claimedFingerprint && …)`. This suite includes the exact attack:
   a caller that alters the assignments AND recomputes the fingerprint.

   THE SECOND was "the read/write race is closed". Re-reading a value
   immediately before a write does not close a race — two callers can both read
   the same value and both proceed. The fix is a database-enforced
   compare-and-swap inside the transaction, and this suite races two approvals
   with different idempotency keys to prove exactly one lands.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/plan-authority.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: {
      Authorization: 'Bearer ' + (opts.token || ADMIN),
      'Content-Type': 'application/json',
      ...(opts.headers || {})
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
/* DAYS THIS RUN OWNS AGAINST EVERY OTHER SUITE (5.0H.75).

   `61000 + (stamp % 2000)` owns a day against this suite's own earlier runs and
   against nothing else. With the gate at 178 suites a collision stopped being
   unlikely, and when one landed here the plan this suite read was not the plan
   it built: seventeen assertions failed on a day it never made, and every one
   of them passed when the suite was run alone. `emptyDays` asks the server
   which days are actually free. */
const [day, day2] = await emptyDays((path) => call(path).then((r) => r.data),
  { seed: 7503, count: 2 });

/* BEFORE ORDER, PRESENCE (5.0H.19).

   `src.indexOf(a) < src.indexOf(b)` is TRUE when `a` is missing, because
   indexOf returns -1. Every assertion of that shape in this project therefore
   passed when the thing it was checking for had been deleted — greener the more
   was removed. This asserts both tokens exist first, then their order. */
function orderedIn(src, first, second) {
  const a = src.indexOf(first), b = src.indexOf(second);
  return { ok: a !== -1 && b !== -1 && a < b, a, b,
    missing: a === -1 ? first : (b === -1 ? second : null) };
}


/* Every table an approval can touch, so "zero mutations" is a measurement. */
async function worldState(d) {
  const routes = await call('/api/operator/routes?date=' + d);
  const list = (routes.data.routes || []);
  let stops = 0;
  for (const r of list) {
    const detail = await call('/api/operator/routes/' + r.id);
    stops += (detail.data.stops || []).length;
  }
  const plan = await call('/api/operator/plan?date=' + d);
  return {
    routes: list.length,
    versions: list.map((r) => r.version).join(','),
    stops,
    last_commit: plan.data.last_commit ? plan.data.last_commit.created_at : null,
    revision: plan.data.plan_revision
  };
}

/* ---------- setup ---------- */
console.log('\n== a day we control completely ==');
const drivers = [];
for (const n of ['A', 'B']) {
  const d = await call('/api/operator/drivers', {
    body: { display_name: 'ZZ Auth ' + n + ' ' + tag, training_status: 'READY',
            driver_tier: 1, issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  drivers.push({ id: d.data.driver_id, token: d.data.device_token });
  for (const dd of [day, day2]) {
    await call('/api/operator/availability', {
      body: { date: dd, driver_id: d.data.driver_id, response: 'YES',
              requested_start: '08:00', estimated_end: '15:00' }
    });
  }
}
const orders = [];
for (let i = 0; i < 3; i++) {
  const name = 'ZZ Auth Cust ' + letters[i] + ' ' + tag;
  await call('/api/operator/orders', {
    body: { source_key: 'auth-' + stamp + '-' + i, customer_name: name,
            phone: '(555) 930-000' + i, address: (stamp + i * 17) + ' Authority Way',
            package: 'SOPHOMORE', service: 'STACKED', requested_date: day,
            source_timestamp: new Date().toISOString() }
  });
  orders.push(name);
}
const all = (await call('/api/operator/orders')).data.orders;
const O = orders.map((n) => all.find((o) => o.customer_name === n));
ok('three orders exist', O.every(Boolean));

/* ==========================================================================
   1. GET ISSUES A SERVER-HELD PLAN
   ========================================================================== */
console.log('\n== the plan is issued, and the server keeps it ==');

const plan = await call('/api/operator/plan?date=' + day);
ok('a plan was produced', !!plan.data.plan, { reason: plan.data.reason });
ok('with a server plan token', !!plan.data.server_plan_token, plan.data.server_plan_token);
ok('and the token is high-entropy, not guessable',
  String(plan.data.server_plan_token || '').length >= 60);
ok('with a fingerprint the server computed', !!plan.data.plan_fingerprint);
ok('and the planning revision it was built against',
  typeof plan.data.plan_revision === 'number', { revision: plan.data.plan_revision });
/* `|| true` MAKES AN ASSERTION UNFALSIFIABLE (5.0H.20).

   It passes whatever the server does, so the thing it names has never actually
   been checked — and it reads in the output exactly like a real pass. Replaced
   with what the property actually is. */
ok('and an expiry', !!plan.data.plan_expires_at,
  { expires: plan.data.plan_expires_at });

const offered = plan.data.plan.assignments.map((a) => ({
  driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
}));

const goodBody = () => ({
  date: day, action: 'APPROVE_ALL',
  plan_id: plan.data.plan_id,
  input_hash: plan.data.input_hash,
  plan_fingerprint: plan.data.plan_fingerprint,
  server_plan_token: plan.data.server_plan_token,
  idempotency_key: 'auth_' + stamp + '_' + Math.random().toString(36).slice(2, 9),
  assignments: JSON.parse(JSON.stringify(offered))
});

/* ==========================================================================
   2. THE ATTACK 5.0H.4 COULD NOT STOP
   ========================================================================== */
console.log('\n== altered assignments with a matching client fingerprint ==');

const before = await worldState(day);

/* A caller that drops a house and recomputes the fingerprint exactly as the
   server would. Against 5.0H.4 this succeeded. */
function clientFingerprint(assignments) {
  return assignments
    .map((a) => String(a.driver_id) + ':' + a.stops.map((s) => String(s.order_id)).join(','))
    .join('|');
}

const tampered = JSON.parse(JSON.stringify(offered));
tampered[0].stops = tampered[0].stops.slice(0, Math.max(1, tampered[0].stops.length - 1));

const attack = await call('/api/operator/plan', {
  body: { ...goodBody(), assignments: tampered,
          plan_fingerprint: clientFingerprint(tampered) }
});
eq('a tampered plan with a recomputed fingerprint is refused', attack.status, 400);
eq('and named as an altered plan', attack.data.error.refusal, 'ALTERED_PLAN');
ok('the message says what to do',
  /Open ROUTES again|MANUAL ARRANGEMENT/i.test(JSON.stringify(attack.data)));
eq('zero routes changed', attack.data.error.routes_changed, 0);

const afterAttack = await worldState(day);
eq('routes unchanged', afterAttack.routes, before.routes);
eq('versions unchanged', afterAttack.versions, before.versions);
eq('stops unchanged', afterAttack.stops, before.stops);
eq('no commit recorded', afterAttack.last_commit, before.last_commit);

/* Adding a stop is refused the same way. */
const padded = JSON.parse(JSON.stringify(offered));
padded[0].stops.push({ order_id: O[2].id });
const attack2 = await call('/api/operator/plan', {
  body: { ...goodBody(), assignments: padded, plan_fingerprint: clientFingerprint(padded) }
});
eq('adding a stop is refused too', attack2.status, 400);
eq('and named', attack2.data.error.refusal, 'ALTERED_PLAN');

/* Reordering is a different driving order, so it is a different plan. */
if (offered[0].stops.length > 1) {
  const reordered = JSON.parse(JSON.stringify(offered));
  reordered[0].stops.reverse();
  const attack3 = await call('/api/operator/plan', {
    body: { ...goodBody(), assignments: reordered, plan_fingerprint: clientFingerprint(reordered) }
  });
  eq('reordering the stops is refused', attack3.status, 400);
  eq('and named', attack3.data.error.refusal, 'ALTERED_PLAN');
}

/* Swapping the driver is refused. */
const swapped = JSON.parse(JSON.stringify(offered));
swapped[0].driver_id = drivers[1].id;
const attack4 = await call('/api/operator/plan', {
  body: { ...goodBody(), assignments: swapped, plan_fingerprint: clientFingerprint(swapped) }
});
eq('swapping the driver is refused', attack4.status, 400);

/* ==========================================================================
   3. THE FINGERPRINT IS NOT OPTIONAL
   ========================================================================== */
console.log('\n== you cannot skip the check by omitting the field ==');

const noPrint = goodBody();
delete noPrint.plan_fingerprint;
const noPrintRes = await call('/api/operator/plan', { body: noPrint });
eq('a missing fingerprint is refused', noPrintRes.status, 400);
ok('and named', /plan_fingerprint/.test(JSON.stringify(noPrintRes.data)));

const noToken = goodBody();
delete noToken.server_plan_token;
const noTokenRes = await call('/api/operator/plan', { body: noToken });
eq('a missing server plan token is refused', noTokenRes.status, 400);
ok('and named', /server_plan_token/.test(JSON.stringify(noTokenRes.data)));

/* ==========================================================================
   4. A TOKEN IS SCOPED
   ========================================================================== */
console.log('\n== a plan token belongs to one day, one source, one operator ==');

const wrongDate = await call('/api/operator/plan', {
  body: { ...goodBody(), date: day2 }
});
eq('a token replayed against another date is refused', wrongDate.status, 400);
ok('and named', /WRONG_DATE|not \d{4}/.test(JSON.stringify(wrongDate.data)), wrongDate.data);

const wrongSource = await call('/api/operator/plan', {
  body: { ...goodBody(), source: 'MANUAL' }
});
eq('an optimizer token cannot approve a manual plan', wrongSource.status, 400);
ok('and named', /WRONG_SOURCE/.test(JSON.stringify(wrongSource.data)));

const bogusToken = await call('/api/operator/plan', {
  body: { ...goodBody(), server_plan_token: 'plt_' + '0'.repeat(64) }
});
eq('an invented token is refused', bogusToken.status, 400);
ok('and named', /UNKNOWN_TOKEN/.test(JSON.stringify(bogusToken.data)));

const afterScope = await worldState(day);
eq('after every refusal, still zero routes changed', afterScope.routes, before.routes);
eq('and no commit', afterScope.last_commit, before.last_commit);

/* ==========================================================================
   5. THE HONEST PLAN COMMITS, ONCE
   ========================================================================== */
console.log('\n== the plan the server offered is approved ==');

/* THE SCOPE IS COMPOSITE SINCE 0017, AND THIS SECTION PROVES BOTH HALVES.

   Every probe above was REFUSED — and in 0016 each refusal wrote a REJECTED
   plan_commits row that bumped the one global counter, so by this point the
   good token was already stale from nothing but refusals. That was the
   invalidation storm the 5.0H.7 audit condemned: eligibility reads only
   COMMITTED rows, so a rejection changes no planning input. Under the
   composite scope the token must still be CURRENT here — and then a REAL
   global input change (a new open order) must stale it. */
const survivedRefusals = await call('/api/operator/plan?date=' + day);
eq('after every refusal above, the revisions have not moved',
  survivedRefusals.data.plan_revision + '/' + survivedRefusals.data.plan_date_revision,
  plan.data.plan_revision + '/' + plan.data.plan_date_revision);

/* SELECTED-DATE SCOPE (0018): an order for ANOTHER day no longer stales this
   one — 5.0H.7 enshrined the opposite and the 5.0H.8 audit called it out.
   Both directions are asserted: other-day order → still current; SAME-day
   order → stale. */
await call('/api/operator/orders', {
  body: { source_key: 'auth-other-' + stamp, customer_name: 'ZZ OtherDay ' + tag,
          phone: '(555) 930-0098', address: (stamp % 90000) + ' Other St',
          package: 'JUNIOR', service: 'DUMPED', requested_date: day2,
          source_timestamp: new Date().toISOString() }
});
const afterOtherDay = await call('/api/operator/plan?date=' + day);
eq('an order for ANOTHER day does not move this day\'s revisions',
  afterOtherDay.data.plan_revision + '/' + afterOtherDay.data.plan_date_revision,
  plan.data.plan_revision + '/' + plan.data.plan_date_revision);

await call('/api/operator/orders', {
  body: { source_key: 'auth-stale-' + stamp, customer_name: 'ZZ Staler ' + tag,
          phone: '(555) 930-0099', address: (stamp % 90000) + ' Staler St',
          package: 'JUNIOR', service: 'DUMPED', requested_date: day,
          source_timestamp: new Date().toISOString() }
});
const staleAfterOrder = await call('/api/operator/plan', { body: goodBody() });
eq('a token issued before a SAME-day order is stale', staleAfterOrder.status, 400);
ok('and says a replan is required',
  /replan_required|REPLAN/i.test(JSON.stringify(staleAfterOrder.data)), staleAfterOrder.data);

const fresh = await call('/api/operator/plan?date=' + day);
ok('a fresh look issues a new token', !!fresh.data.server_plan_token);
const freshOffered = (fresh.data.plan && fresh.data.plan.assignments) || [];
const freshBody = () => ({
  date: day, action: 'APPROVE_ALL',
  plan_id: fresh.data.plan_id,
  input_hash: fresh.data.input_hash,
  plan_fingerprint: fresh.data.plan_fingerprint,
  server_plan_token: fresh.data.server_plan_token,
  idempotency_key: 'auth_' + stamp + '_' + Math.random().toString(36).slice(2, 9),
  assignments: JSON.parse(JSON.stringify(freshOffered))
});

const key = 'auth_' + stamp + '_real';
const good = await call('/api/operator/plan', { body: { ...freshBody(), idempotency_key: key } });
eq('it commits', good.status, 200);
ok('with routes', (good.data.routes || []).length >= 1);

const replay = await call('/api/operator/plan', { body: { ...freshBody(), idempotency_key: key } });
eq('the same key replays', replay.status, 200);
eq('and says so', replay.data.replayed, true);
eq('with the same plan version', replay.data.plan_version, good.data.plan_version);

/* A spent token cannot be reused with a different key. (The FRESH token is the
   one that was spent; the original goodBody token was never consumed — it died
   stale, which section 5 proved above.) */
const spent = await call('/api/operator/plan', {
  body: { ...freshBody(), idempotency_key: key + '_different' }
});
eq('a spent token cannot be reused', spent.status, 400);
ok('and named', /ALREADY_USED/.test(JSON.stringify(spent.data)), spent.data);

/* ==========================================================================
   6. THE RACE, SETTLED BY THE DATABASE
   ========================================================================== */
console.log('\n== two approvals at once: exactly one lands ==');

/* Two DIFFERENT tokens for the same day, issued before either commits — which
   is exactly what two Operator phones looking at ROUTES produces. */
for (let i = 0; i < 3; i++) {
  await call('/api/operator/orders', {
    body: { source_key: 'race-' + stamp + '-' + i, customer_name: 'ZZ Race Cust ' + letters[i] + ' ' + tag,
            phone: '(555) 931-000' + i, address: (stamp + 500 + i * 19) + ' Race Way',
            package: 'SOPHOMORE', service: 'STACKED', requested_date: day2,
            source_timestamp: new Date().toISOString() }
  });
}

const planA = await call('/api/operator/plan?date=' + day2);
const planB = await call('/api/operator/plan?date=' + day2);
ok('two plans were issued for the same day', !!planA.data.server_plan_token && !!planB.data.server_plan_token);
ok('with different tokens', planA.data.server_plan_token !== planB.data.server_plan_token);
eq('and the same revision', planA.data.plan_revision, planB.data.plan_revision);

const bodyFor = (p, k) => ({
  date: day2, action: 'APPROVE_ALL',
  plan_id: p.data.plan_id, input_hash: p.data.input_hash,
  plan_fingerprint: p.data.plan_fingerprint,
  server_plan_token: p.data.server_plan_token,
  idempotency_key: k,
  assignments: p.data.plan.assignments.map((a) => ({
    driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
  }))
});

const [resA, resB] = await Promise.all([
  call('/api/operator/plan', { body: bodyFor(planA, 'race_' + stamp + '_A') }),
  call('/api/operator/plan', { body: bodyFor(planB, 'race_' + stamp + '_B') })
]);

const winners = [resA, resB].filter((r) => r.status === 200);
const losers = [resA, resB].filter((r) => r.status !== 200);
eq('exactly one approval succeeded', winners.length, 1);
eq('and exactly one was refused', losers.length, 1);
ok('the loser is told to replan',
  /REPLAN REQUIRED/i.test(JSON.stringify(losers[0].data)), losers[0].data);
eq('with zero routes changed', losers[0].data.error.routes_changed, 0);

const raceState = await worldState(day2);
const commits = await call('/api/operator/plan?date=' + day2);
eq('one plan version exists, not two', commits.data.last_commit.plan_version, 1);

/* A mutation racing an approval loses in the same way. */
console.log('\n== a change racing an approval ==');
/* AN APPROVED DAY IS NOT AN OFFER (5.0H.51). An ordinary read of a sent day
   returns the commitment and no approval token — that is the whole point of the
   committed-plan work. Changing a sent day is a repair, and a repair asks for a
   fresh plan explicitly. This block is about what happens when something
   changes UNDER that fresh plan, so it asks for one. */
const planC = await call('/api/operator/plan?date=' + day2 + '&replan=1');
if (planC.data.plan) {
  /* Something changes AFTER the plan was issued. */
  await call('/api/operator/availability', {
    body: { date: day2, driver_id: drivers[1].id, response: 'NO' }
  });
  const staleAfterChange = await call('/api/operator/plan', {
    body: bodyFor(planC, 'race_' + stamp + '_C') });
  eq('the plan issued before the change cannot commit', staleAfterChange.status, 400);
  ok('and it says replan',
    /REPLAN REQUIRED|refusal/i.test(JSON.stringify(staleAfterChange.data)), staleAfterChange.data);
}

/* ==========================================================================
   7. THE CAS IS IN THE DATABASE, NOT IN JAVASCRIPT
   ========================================================================== */
console.log('\n== the assertion lives in the schema ==');
const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const { dirname, join } = await import('node:path');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const mig = readFileSync(join(root, 'migrations/0015_server_authority.sql'), 'utf8');
ok('there is a trigger', /CREATE TRIGGER trg_plan_cas_check/.test(mig));
ok('it raises ABORT, which rolls the whole batch back', /RAISE\(ABORT/.test(mig));
ok('and it compares against the live revision', /SELECT revision FROM plan_revisions/.test(mig));

const planSrc = readFileSync(join(root, 'functions/api/operator/plan.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');
ok('the CAS statement is inside the batch',
  orderedIn(planSrc, 'casStatement', 'await db.batch(statements)').ok);
ok('the token is spent inside the batch too',
  orderedIn(planSrc, 'consumeArtifactStatement', 'await db.batch(statements)').ok);
/* THE REVISION IS ADVANCED BY TRIGGERS, NOT BY THE ENDPOINT (5.0H.19).

   This asserted `orderedIn(src, 'bumpRevisionStatement', 'db.batch')`, and
   `bumpRevisionStatement` does not exist anywhere in functions/ — by design.
   plan-authority.mjs says so in as many words: "There is deliberately no
   bumpRevision()", because the discipline-based model failed and the authority
   is advanced by database triggers that no caller can forget. The assertion
   passed for four passes purely because `indexOf` returns -1 for a missing
   token, so it was checking that something absent came before something
   present.

   What actually protects an approval is asserted instead, and it is real: the
   compare-and-swap row naming the revision it expects, inserted inside the same
   batch, where a BEFORE INSERT trigger aborts the whole thing if the authority
   has moved. */
ok('the plan authority is advanced by triggers, not by endpoint code',
  !/bumpRevisionStatement/.test(planSrc));
ok('and the compare-and-swap reads the authority it must match',
  /currentRevision|currentDateRevision/.test(planSrc));
ok('the old re-read-then-hope check is gone',
  !/const hashAtCommit/.test(planSrc));

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
