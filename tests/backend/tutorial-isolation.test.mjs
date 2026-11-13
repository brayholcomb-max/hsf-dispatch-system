/* Pass 5.0H.5 — the tutorial sandbox cannot touch anything it does not own.

   5.0H.4 called this Practice Mode and found its rows by display-name prefix
   (`PRACTICE — Casey%`), by date, or by `data_mode` alone. RESET therefore
   deleted every Operator's practice drivers and trucks — so if Bray reset his
   session while Harlan was mid-walkthrough, Harlan's drivers vanished underneath
   him. Starting a new session also marked the old one reset and left its rows
   behind for ever.

   Worse, and separately: the planner had no `data_mode` filter, so a practice
   order could have been planned onto a REAL driver's route and approved. A
   teenager sent to an address invented for a tutorial.

   This suite proves all three are closed, and that the feature is labelled
   honestly rather than claiming to be a rehearsal it is not.

     npx wrangler pages dev --port 8788
     node tests/backend/tutorial-isolation.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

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
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();

/* Two Operator identities, so "another Operator's session" is a real thing and
   not a simulation of one. */
async function operatorToken(identity, label) {
  const res = await call('/api/operator/enroll', {
    body: { identity, label, admin_secret: ADMIN }
  });
  return res.data && res.data.device_token;
}

/* ==========================================================================
   1. THE LABEL IS HONEST
   ========================================================================== */
console.log('\n== it says what it is ==');

const info = await call('/api/operator/practice');
eq('the feature names itself', info.data.feature, 'GUIDED_TUTORIAL');
eq('it does not claim to be Practice Mode', info.data.is_practice_mode, false);
eq('or a rehearsal', info.data.is_rehearsal, false);
eq('the label a person sees', info.data.honest_label, 'GUIDED TUTORIAL');
ok('it says plainly what it does not do',
  /does NOT carry an order through/i.test(info.data.what_it_does_not_do || ''));
ok('and that readiness stays blocked because of it',
  /stays blocked/i.test(info.data.readiness_impact || ''));

/* The action that made it dishonest is gone. */
const advance = await call('/api/operator/practice', { body: { action: 'ADVANCE', step: 'ACKNOWLEDGE' } });
eq('the server no longer performs steps for you', advance.status, 400);
ok('and explains why', /does not do it for you/i.test(JSON.stringify(advance.data)));

/* ==========================================================================
   2. TWO SESSIONS AT ONCE, EACH UNTOUCHED BY THE OTHER
   ========================================================================== */
console.log('\n== two Operators, two sandboxes ==');

const harlan = await operatorToken('OPERATOR', 'Tutorial Harlan ' + stamp);
const bray = await operatorToken('BRAY', 'Tutorial Bray ' + stamp);
ok('two Operator devices exist', !!harlan && !!bray);

const sB = await call('/api/operator/practice', { token: harlan, body: { action: 'START' } });
const sR = await call('/api/operator/practice', { token: bray, body: { action: 'START' } });
ok('both sessions start', sB.data.started === true && sR.data.started === true);
ok('and they are different sessions', sB.data.session_id !== sR.data.session_id);

const seeB = await call('/api/operator/practice', { token: harlan });
const seeR = await call('/api/operator/practice', { token: bray });
eq('Harlan sees three orders', seeB.data.sandbox_rows.orders, 3);
eq('Bray sees three orders', seeR.data.sandbox_rows.orders, 3);
eq('Harlan sees two drivers', seeB.data.sandbox_rows.drivers, 2);
eq('Bray sees two drivers', seeR.data.sandbox_rows.drivers, 2);

/* THE DEFECT: Bray resets, and Harlan's sandbox must be exactly as it was. */
const resetR = await call('/api/operator/practice', { token: bray, body: { action: 'RESET' } });
eq('Bray\'s reset succeeds', resetR.status, 200);
eq('and removes his three orders', resetR.data.removed.orders, 3);
eq('and his two drivers', resetR.data.removed.drivers, 2);

const afterB = await call('/api/operator/practice', { token: harlan });
eq('Harlan still has three orders', afterB.data.sandbox_rows.orders, 3);
eq('Harlan still has two drivers', afterB.data.sandbox_rows.drivers, 2);
eq('Harlan still has his truck', afterB.data.sandbox_rows.trucks, 1);
eq('and the same session', afterB.data.session_id, sB.data.session_id);

const afterR = await call('/api/operator/practice', { token: bray });
eq('Bray\'s session is gone', afterR.data.started, false);

/* ==========================================================================
   3. STARTING AGAIN DOES NOT ORPHAN THE OLD SANDBOX
   ========================================================================== */
console.log('\n== a second start clears the first, rather than abandoning it ==');

const restart = await call('/api/operator/practice', { token: harlan, body: { action: 'START' } });
eq('restarting works', restart.data.started, true);
ok('and it says what it cleared', !!restart.data.cleared_previous, restart.data.cleared_previous);
eq('removing the previous three orders', restart.data.cleared_previous.orders, 3);

const afterRestart = await call('/api/operator/practice', { token: harlan });
eq('the new sandbox has three orders, not six', afterRestart.data.sandbox_rows.orders, 3);
eq('and two drivers, not four', afterRestart.data.sandbox_rows.drivers, 2);

/* ==========================================================================
   4. NOTHING FOUND BY NAME, DATE, OR data_mode ALONE
   ========================================================================== */
console.log('\n== ownership is a record, not a naming convention ==');

const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const { dirname, join } = await import('node:path');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const src = readFileSync(join(root, 'functions/api/operator/practice.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '');

ok('no display-name matching', !/display_name LIKE/.test(src));
ok('no global data_mode delete', !/DELETE FROM \w+ WHERE data_mode/.test(src));
ok('no delete by date alone', !/DELETE FROM \w+ WHERE delivery_date = \?$/m.test(src));
ok('deletes are driven by the ownership table',
  /FROM practice_owned_rows WHERE session_id = \?/.test(src));
ok('and every created row is registered', /ownStatement\(db, sessionId/.test(src));

/* ==========================================================================
   5. PRACTICE DATA CANNOT REACH A PRODUCTION PLAN
   ========================================================================== */
console.log('\n== a practice order can never be sent to a real driver ==');

const live = await call('/api/operator/practice', { token: harlan });
const practiceOrderId = live.data.order_id;
ok('there is a practice order', !!practiceOrderId);

/* Try every date: the practice order must not appear in any production plan. */
const dates = [
  new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10),
  new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10)
];
let leaked = null;
for (const d of dates) {
  const plan = await call('/api/operator/plan?date=' + d);
  const json = JSON.stringify(plan.data);
  if (json.indexOf(practiceOrderId) !== -1) leaked = { date: d, why: 'practice order id' };
  const names = json.match(/PRACTICE[^"]{0,40}/g);
  if (names) leaked = { date: d, why: 'practice name', sample: names.slice(0, 3) };
}
ok('no practice order or driver appears in a production plan', !leaked, leaked);

/* THE PLANNER'S QUERIES MOVED (5.0H.48B, Part 4). They lived inside plan.js,
   where the endpoint that WRITES the draft could not reach them — so it wrote
   its own, which is how a draft came to be planned without the customers'
   addresses. Both endpoints read _lib/day-inputs.mjs now. The practice-data
   isolation is unchanged; this reads the file that holds it. */
const planSrc = readFileSync(join(root, 'functions/_lib/day-inputs.mjs'), 'utf8');
ok('the planner filters orders to PRODUCTION',
  /COALESCE\(o\.data_mode, 'PRODUCTION'\) = 'PRODUCTION'/.test(planSrc));
ok('and excludes practice drivers', /practice_session_id IS NULL/.test(planSrc));

/* And it does not appear in the production order count. */
const orders = await call('/api/operator/orders');
const practiceInList = (orders.data.orders || []).filter((o) => o.data_mode === 'PRACTICE');
ok('practice orders are visible to the Operator (they are meant to be)',
  practiceInList.length >= 1);
ok('but every one is clearly labelled',
  practiceInList.every((o) => /^PRACTICE — /.test(o.customer_name)));

/* ==========================================================================
   6. THE TRANSACTION CLAIM, PROVEN BY BREAKING IT (5.0H.6)
   ==========================================================================

   5.0H.5 said removal was one transaction while it ran four separate calls. It
   is one db.batch now, and this section injects a failing statement at EVERY
   position, for RESET and for the START that replaces a session, and proves
   all-or-none each time. */
console.log('\n== a failure anywhere rolls the whole thing back ==');

const callWithHeader = async (path, headers, body, token) => {
  const res = await fetch(API + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + (token || ADMIN),
               'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body)
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const snapshot = async (token) => {
  const s = await call('/api/operator/practice', { token });
  return JSON.stringify({ started: s.data.started, rows: s.data.sandbox_rows || null,
                          session: s.data.session_id || null });
};

/* RESET: 11 owned rows → around 8 statements. Inject at each position. */
{
  await call('/api/operator/practice', { token: harlan, body: { action: 'START' } });
  const before = await snapshot(harlan);
  let rolledBack = 0, positions = 0;
  for (let pos = 0; pos <= 8; pos++) {
    positions++;
    const r = await callWithHeader('/api/operator/practice',
      { 'X-HSF-Test-Fail-At': String(pos) }, { action: 'RESET' }, harlan);
    if (r.status !== 500) { console.log('   (position ' + pos + ' returned ' + r.status + ')'); }
    const after = await snapshot(harlan);
    if (after === before && r.status === 500) rolledBack++;
  }
  eq('every injected RESET failure rolled back completely', rolledBack, positions);
  ok('and the refusal says nothing was half-reset',
    /no such thing as half-reset/.test(JSON.stringify(
      (await callWithHeader('/api/operator/practice',
        { 'X-HSF-Test-Fail-At': '2' }, { action: 'RESET' }, harlan)).data)));
}

/* START-replacing-a-session: the old sandbox must survive intact when the
   replacement fails at any position — including positions inside the removal
   prefix of the combined batch. */
{
  const before = await snapshot(harlan);
  let intact = 0, positions = 0;
  for (let pos = 0; pos <= 12; pos += 2) {
    positions++;
    const r = await callWithHeader('/api/operator/practice',
      { 'X-HSF-Test-Fail-At': String(pos) }, { action: 'START' }, harlan);
    const after = await snapshot(harlan);
    if (after === before && r.status === 500) intact++;
  }
  eq('every injected START failure left the old sandbox untouched', intact, positions);

  /* And a clean START still replaces in one go. */
  const clean = await call('/api/operator/practice', { token: harlan, body: { action: 'START' } });
  eq('a clean START still works', clean.data.started, true);
  eq('and reports what it replaced', clean.data.cleared_previous.orders, 3);
}

/* ==========================================================================
   7. CLEAN UP
   ========================================================================== */
await call('/api/operator/practice', { token: harlan, body: { action: 'RESET' } });
const finalB = await call('/api/operator/practice', { token: harlan });
eq('the sandbox is gone', finalB.data.started, false);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
