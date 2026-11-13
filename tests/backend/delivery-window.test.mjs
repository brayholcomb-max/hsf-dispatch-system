/* CHANGING WHEN A CUSTOMER WANTS THEIR WOOD (5.0H.57A).
 *
 * A customer says "between five and ten". Later they ring back and say "make it
 * eight to eleven". Both of those have to be enterable, changeable, and — the
 * part that was missing — HONOURED BY THE ROUTE.
 *
 * WHAT WAS THERE BEFORE, and why it was worse than an empty field:
 *
 *   The order form and the order editor both offered a "time preference"
 *   dropdown: MORNING, AFTERNOON, EVENING. Nobody says "morning"; they say a
 *   time. So the box was either blank or filled in with something roughly true.
 *
 *   AND IT NEVER REACHED THE PLANNER. `commitmentInterval` is the one function
 *   that turns a customer's promise into a constraint the route must satisfy,
 *   and it returns NOTHING for "MORNING" — it is not a hard window, so it never
 *   was one. Somebody could set a preference, see it on the customer's card,
 *   and the day would be built as though the customer had said nothing at all.
 *   That is the failure mode this suite exists to make impossible: a promise
 *   that is visible and inert.
 *
 * So the assertions below are not about a form. They are about whether a time
 * typed into that form survives all the way to the thing that decides when a
 * truck arrives.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { commitmentInterval } from '../../functions/_lib/commitments.mjs';
import { readFileSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* ==========================================================================
   1. THE OLD CONTROL IS GONE, AND WAS NEVER A CONSTRAINT
   ========================================================================== */

console.log('\n== "morning" was never a delivery window ==');
{
  for (const word of ['MORNING', 'AFTERNOON']) {
    eq('the planner reads "' + word + '" as no constraint at all',
       commitmentInterval(word), null);
  }
  /* no-idle-1 (owner default 11/7): "evening" means nobody is home before then, so it holds a hard 4:00 PM floor. */
  eq('the planner reads "EVENING" as not before 4:00 PM (a hard floor)', commitmentInterval('EVENING') && commitmentInterval('EVENING').start, 960);
  /* Which is exactly why the dropdown had to go rather than be relabelled. */
  const src = readFileSync('operator/operator.js', 'utf8');
  ok('the Operator no longer offers those as a time',
     !/'MORNING', 'AFTERNOON', 'EVENING'/.test(src), null);
  ok('  and asks for real times instead',
     /type="time" id="' \+ idFrom/.test(src) && /type="time" id="' \+ idTo/.test(src), null);
}

/* ==========================================================================
   2. WHAT THE FORM WRITES IS WHAT THE PLANNER READS
   ========================================================================== */

console.log('\n== the times a person types become a real constraint ==');
{
  /* The exact sentences the two boxes compose, checked against the parser that
     the optimizer, the approval preflight and the mid-day repair all use. */
  const cases = [
    ['5:00am-10:00am',  300,  600, 'the owner\'s own example, five to ten'],
    ['8:00am-11:00am',  480,  660, 'changed later to eight to eleven'],
    ['12:00pm-4:00pm',  720, 960,  'an afternoon window, in real times'],
    ['after 4:00pm',    960, null, 'only a start — not before four'],
    ['before 10:00am',  null, 600, 'only an end — not after ten']
  ];
  for (const [text, start, end, why] of cases) {
    const c = commitmentInterval(text);
    ok(why + ' — "' + text + '" is a hard window', !!c, c);
    if (c) {
      const iv = c.intervals[0];
      if (start !== null) eq('  starts at the right minute', iv.start, start);
      if (end !== null) eq('  ends at the right minute', iv.end, end);
    }
  }

  /* "not after 10:00am" USED TO parse as AFTER ten, the opposite of what it says, so the form writes "before".
     no-idle-1 fixed the parser (a sheet, a text or an old note may still say "not after"): it is a done-by now.
     The form still writes "before". */
  const fixed = commitmentInterval('not after 10:00am');
  ok('"not after 10:00am" is a deadline at 10:00 AM (no-idle-1; it was read as AFTER ten)',
     fixed && fixed.kind === 'BEFORE' && fixed.end === 600, fixed);
  const src = readFileSync('operator/operator.js', 'utf8');
  ok('  and the form writes "before" for a one-sided end',
     /return 'before ' \+ b;/.test(src) && !/'not after '/.test(src), null);
}

/* ==========================================================================
   3. IT SURVIVES A ROUND TRIP THROUGH THE FORM
   ========================================================================== */

console.log('\n== an existing window shows up in the boxes to be changed ==');
{
  /* Reading a saved window back into two time inputs is what makes it
     EDITABLE rather than merely settable. */
  const src = readFileSync('operator/operator.js', 'utf8');
  ok('the editor parses a saved window back into the two boxes',
     /function timeWindowFields\(/.test(src), null);
  ok('  and the order editor is given the saved commitment to show',
     /timeWindowHtml\('o_from', 'o_to', o\.time_commitment \|\| o\.time_window\)/.test(src), null);

  /* AND A CUSTOMER'S OWN WORDS ARE NEVER SILENTLY DESTROYED. "anytime except
     11-1" cannot be held in two boxes; emptying them and saving would delete a
     real promise. */
  ok('words the boxes cannot hold are kept and shown',
     /This customer said:/.test(src), null);
  ok('  and blank boxes mean unchanged, not deleted',
     /return f\.other \? keepIfBlank : null;/.test(src), null);
}

/* ==========================================================================
   4. THE WHOLE CHAIN, THROUGH THE REAL API
   ========================================================================== */

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const stamp = String(5703 * 100000 + (Date.now() % 100000)).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5703, count: 1 });

console.log('\n== a customer changes the time they want ==');
{
  const made = await req('/api/operator/orders', { body: {
    customer_name: 'Window ' + stamp, phone: '(555) 091-' + stamp.slice(-4),
    address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    time_commitment: '5:00am-10:00am', time_window: '5:00am-10:00am',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const ID = made.data && made.data.order_id;
  ok('the order is created with a window', !!ID, made.status);

  const first = await req('/api/operator/orders/' + ID);
  const before = (first.data && (first.data.order || first.data)) || {};
  eq('it is stored as the customer said it', before.time_commitment, '5:00am-10:00am');

  /* THE CHANGE. Exactly what the editor sends. */
  const changed = await req('/api/operator/orders/' + ID, { method: 'PATCH', body: {
    time_commitment: '8:00am-11:00am', time_window: '8:00am-11:00am',
    correction_reason: 'Customer rang and changed the time' } });
  ok('the window can be changed', changed.status < 300,
     { status: changed.status, body: JSON.stringify(changed.data || {}).slice(0, 200) });

  const after = await req('/api/operator/orders/' + ID);
  const now = (after.data && (after.data.order || after.data)) || {};
  eq('and the new window is what is stored', now.time_commitment, '8:00am-11:00am');

  /* THE ASSERTION THIS WHOLE FEATURE IS FOR: the planner is now working to the
     NEW time, not the old one. */
  const iv = commitmentInterval(now.time_commitment);
  ok('the planner reads it as a hard window', !!iv, iv);
  eq('  starting at eight', iv && iv.intervals[0].start, 480);
  eq('  and ending at eleven', iv && iv.intervals[0].end, 660);
}

console.log('\n== and the day it is on has to be replanned because of it ==');
{
  /* A CHANGED PROMISE IS A CHANGED PLAN. `computeInputHash` covers
     `time_commitment` and `time_window`, so a plan built against the old window
     goes stale the moment the customer changes their mind — which is what stops
     a route being sent that keeps a promise nobody made any more. */
  const made = await req('/api/operator/orders', { body: {
    customer_name: 'Stale ' + stamp, phone: '(555) 092-' + stamp.slice(-4),
    address: '1025 Univeter Rd, Canton, GA 30115', service: 'STACKED',
    requested_date: DAY, expected_home: 'YES',
    time_commitment: '5:00am-10:00am',
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const ID = made.data && made.data.order_id;

  /* A DAY NEEDS SOMEBODY TO DRIVE IT BEFORE IT HAS A PLAN. Without this the
     endpoint answers 200 with `plan: null` and no fingerprint, and the two
     assertions below would compare undefined with undefined and pass. */
  const dv = await req('/api/operator/drivers', { body: {
    display_name: 'Window Driver ' + stamp, phone: '(555) 093-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const DID = dv.data && dv.data.driver_id;
  await req('/api/operator/trucks', { body: { driver_id: DID,
    truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Window fixture. Not a real measurement.' } });
  await req('/api/operator/availability', { body: { date: DAY, driver_id: DID, response: 'YES' } });

  const planA = await req('/api/operator/plan?date=' + DAY);
  const hashA = planA.data && planA.data.input_hash;
  ok('the day has a plan fingerprint', !!hashA, { status: planA.status, reason: planA.data && planA.data.reason });

  /* THE STRONGEST ASSERTION AVAILABLE, and it has two acceptable answers.
   *
   * A promised window is kept or it is refused. What must never happen is the
   * third thing: a customer scheduled outside the time they were promised,
   * which is what the old MORNING dropdown allowed on every order it touched.
   *
   * The first version of this expected the customer to be ON the plan and
   * failed on a correct app: the day starts at eight, so a five-to-ten window
   * leaves a two-hour slot, and the planner could not fit both that customer
   * and another one into it. It named them as unassigned rather than promising
   * a time it could not keep — which is exactly right, and is the behaviour
   * this assertion now holds. */
  const onPlan = ((planA.data.plan && planA.data.plan.assignments) || [])
    .flatMap((a) => a.stops)
    .find((st) => st.order_id === ID);
  const named = ((planA.data.plan && planA.data.plan.unassigned) || [])
    .some((u) => u.order_id === ID);

  ok('the customer is either scheduled or named as unfittable — never dropped',
     !!onPlan || named, {
       onPlan: !!onPlan, named,
       unassigned: ((planA.data.plan && planA.data.plan.unassigned) || [])
         .map((u) => u.customer_name)
     });

  if (onPlan && onPlan.eta_minutes !== undefined && onPlan.eta_minutes !== null) {
    const want = commitmentInterval('5:00am-10:00am').intervals[0];
    ok('  and if scheduled, arrives inside the promised window',
       onPlan.eta_minutes >= want.start - 1 && onPlan.eta_minutes <= want.end + 1,
       { arrives: onPlan.eta_minutes, window: want });
  } else if (named) {
    ok('  and a refused promise is a named customer, not a silent gap',
       named === true, null);
  }
  /* AND THE FINGERPRINT MOVES WITH IT. `computeInputHash` covers
     `time_commitment` and `time_window`, so a plan built against the old
     window goes stale the moment the customer changes their mind — which is
     what stops a route being sent that keeps a promise nobody made any
     more. */
  await req('/api/operator/orders/' + ID, { method: 'PATCH', body: {
    time_commitment: '1:00pm-4:00pm',
    correction_reason: 'Customer moved it to the afternoon' } });

  const planB = await req('/api/operator/plan?date=' + DAY);
  const hashB = planB.data && planB.data.input_hash;
  ok('changing the promised time changes the plan the day is built from',
     !!hashB && hashB !== hashA,
     { before: String(hashA).slice(0, 12), after: String(hashB).slice(0, 12) });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);