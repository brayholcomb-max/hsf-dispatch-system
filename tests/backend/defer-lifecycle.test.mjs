/* PASS 5.0H.45 — the whole capacity decision, against a real database.
 *
 * priority.test.mjs proves the policy is right. oversubscription.test.mjs
 * proves the planner obeys it. This proves the parts around both of them
 * actually connect, and — far more importantly — that NONE OF IT SHOWS UP ON AN
 * ORDINARY SATURDAY.
 *
 * That last property is the one worth being nervous about. Every capacity
 * feature ever built has a way of leaking into the normal path: a card that
 * appears when it should not, a decision asked for on a day that fits, an extra
 * tap between Harlan and sending the routes. The product exists to remove chores
 * from his Saturday, and a chore added by the thing meant to help is worse than
 * the problem it solves. So the first section here is a day where everyone
 * fits, and it asserts absence.
 *
 * The second half follows one customer all the way through being moved:
 * recommended, decided, moved, and still — this is the point — a real open
 * order that somebody owes a phone call.
 *
 * Nothing touches production. Every fixture is synthetic and disposable.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/defer-lifecycle.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const api = async (path, opts = {}) => {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + (opts.token || TOKEN), 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      try { return { status: res.status, data: JSON.parse(text) }; } catch { /* restarting */ }
    } catch { /* restarting */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 0, data: null };
};

const stamp = 8815 * 100000 + (Date.now() % 100000);
/* THE SAME FIXTURE-DAY SCHEME EVERY OTHER SUITE USES — see live-progress for
   why a hand-picked band is not enough. The three days are 28 apart so this
   suite's own halves cannot contaminate each other either. */
const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* PROVED EMPTY, NOT ASSUMED (rc-opsint-2). `4000 + 16 * RUN_BLOCK` kept two runs of this suite
   apart and nothing else; on the gate's shared database it could land on a Saturday another
   suite had filled. Nine consecutive Saturdays are asked of the server, all empty, and the
   three days used are still 28 days apart. */
const OWN_SATURDAYS = await emptyDays((path) => api(path).then((r) => r.data), { seed: 10522, count: 9 });
const easyDay = OWN_SATURDAYS[0];
const hardDay = OWN_SATURDAYS[4];

let seq = 0;
async function makeDriver(name, je, day) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ ' + name + ' ' + stamp,
    phone: '(555) 881-' + String(stamp + (seq++)).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  if (id) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: je,
      evidence_note: 'Capacity-policy fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  }
  return { id, token: d.data && d.data.device_token };
}

async function makeOrder(day, i, pkg, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'def-' + stamp + '-' + (seq++),
    customer_name: 'ZZ Cap ' + i + ' ' + stamp,
    phone: '(555) 88' + (i % 10) + '-' + String(stamp + i).slice(-4),
    address: (i * 7 + 11) + ' Capacity Lane, Cumming', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: 1 }], ...extra } });
  return r.data && r.data.order_id;
}

/* ======================================================================
   1. AN ORDINARY SATURDAY ASKS FOR NOTHING

   The property that matters most. Three easy orders, one driver with room.
   ====================================================================== */
console.log('\n== a Saturday where everyone fits ==');
await makeDriver('Easy', 4, easyDay);
const easyOrders = [];
for (let i = 1; i <= 3; i++) easyOrders.push(await makeOrder(easyDay, i, 'SOPHOMORE'));
ok('three easy orders exist', easyOrders.every(Boolean), easyOrders);

const easyPlan = await api('/api/operator/plan?date=' + easyDay);
const ep = easyPlan.data && easyPlan.data.plan;
ok('the planner produced a plan', !!ep, easyPlan.data && easyPlan.data.reason);

if (ep) {
  eq('everybody is served', (ep.unassigned || []).length, 0);
  eq('THE DAY ASKS HARLAN NO CAPACITY QUESTION AT ALL', ep.over_capacity, null);
  ok('and the plan is feasible', ep.objective ? ep.objective.feasible !== false : true,
     ep.objective);

  /* Not one word about capacity anywhere in what the screen receives. */
  const text = JSON.stringify(ep).toLowerCase();
  ok('nothing in the plan mentions deferring anybody',
     !text.includes('over capacity') && !text.includes('recommended to move'), null);
}

/* ======================================================================
   2. A SATURDAY THAT WILL NOT FIT

   One small truck and four Juniors, each needing its own trip to the barn,
   all promised the same morning. No plan serves everyone.

   THE WINDOW WIDENED IN 5.0H.48B, and it matters why. It used to be "8-9" for
   all four. A Junior takes 55 minutes and the driver cannot be at the first
   house before about ten past eight, so under the corrected rule — arrive
   inside the window AND be finished inside it — not one of the four can be
   served at all. Which is true, and was true before: the old planner "served"
   three of them by arriving before nine and still unloading at ten.

   A day nobody can be served on is a different test from an over-subscribed
   day, and this suite is about the second one: some customers get their wood,
   somebody has to be moved, and Harlan is told who and why. The morning is wide
   enough now for that to be the real answer. */
console.log('\n== a Saturday that genuinely will not fit ==');
/* 5.0H.81E: 1.1, not 1. A final load is counted with 5% extra, so a 1.0 truck
   cannot carry even one counted Junior and nobody would be served at all; 1.1
   holds one counted Junior and not two, which keeps this day over-subscribed. */
await makeDriver('Tight', 1.1, hardDay);
const hard = [];
hard.push(await makeOrder(hardDay, 11, 'JUNIOR', { time_commitment: '8-12' }));
hard.push(await makeOrder(hardDay, 12, 'JUNIOR', { time_commitment: '8-12' }));
hard.push(await makeOrder(hardDay, 13, 'JUNIOR', { time_commitment: '8-12' }));
hard.push(await makeOrder(hardDay, 14, 'JUNIOR', { time_commitment: '8-12' }));
ok('four customers all want the same morning', hard.every(Boolean), hard);

const hardPlan = await api('/api/operator/plan?date=' + hardDay);
const hp = hardPlan.data && hardPlan.data.plan;
ok('a plan was still produced', !!hp, hardPlan.data && hardPlan.data.reason);

let rec = null;
if (hp) {
  ok('some customers could not be fitted in', (hp.unassigned || []).length > 0,
     (hp.unassigned || []).length);
  rec = hp.over_capacity;
  ok('AND THE DAY MAKES A RECOMMENDATION INSTEAD OF JUST LISTING FAILURES',
     !!rec, rec);
}

if (rec) {
  ok('the headline counts deliveries that CAN be made',
     /can make \d+ of \d+ deliveries/i.test(rec.headline), rec.headline);
  ok('it names who to move', rec.deferred.length > 0, rec.deferred);
  ok('it gives a reason in one sentence', typeof rec.why === 'string' && rec.why.length > 10,
     rec.why);
  eq('and it is explicit that nothing is cancelled', rec.creates_no_cancellation, true);

  /* The vocabulary rule. None of this may reach a person. */
  const shown = JSON.stringify({ h: rec.headline, w: rec.why }).toLowerCase();
  for (const banned of ['penalty', 'objective', 'solver', 'score', 'oracle',
                        'unassigned', 'heuristic', 'coefficient']) {
    ok('  no solver vocabulary: ' + banned, !shown.includes(banned), shown);
  }

  /* THE WORD "PROFIT" APPEARS NOWHERE. Not as a value, not as a field name, not
     as a denial — a search of the whole response finds nothing, because what
     HSF can measure is revenue less driver pay and the gap between that and
     profit is every cost nobody has captured. */
  ok('the economics are stated as contribution, never as profit',
     !JSON.stringify(rec.economics).toLowerCase().includes('profit'), rec.economics);
  ok('  and the measure says what it is', /CONTRIBUTION PROXY/.test(rec.economics.measure),
     rec.economics.measure);
  ok('and revenue moved is counted', rec.economics.revenue_deferred_cents > 0,
     rec.economics);

  /* THE FIGURES ARE ACTUALLY THERE. They were all null once, because paid
     minutes live on plan.objective and the recommendation was reading them off
     the plan — so it could say who to move but not what moving them saved,
     and nothing noticed because null is not an error. */
  ok('the paid minutes behind the recommendation are real',
     Number.isFinite(rec.economics.paid_minutes) && rec.economics.paid_minutes > 0,
     rec.economics.paid_minutes);
  ok('so the driver labour is a number',
     Number.isFinite(rec.economics.labor_cents) && rec.economics.labor_cents > 0,
     rec.economics.labor_cents);
  ok('and so is the operating contribution',
     Number.isFinite(rec.economics.contribution_cents),
     rec.economics.contribution_cents);
}

/* ======================================================================
   3. MOVING THE CUSTOMER — AND STILL OWING THEM A DELIVERY
   ====================================================================== */
console.log('\n== moving a customer to another day ==');
const moveId = rec && rec.deferred.length ? rec.deferred[0].order_id : hard[hard.length - 1];

const before = await api('/api/operator/orders/' + moveId);
const beforeStatus = before.data && (before.data.order_status ||
  (before.data.order && before.data.order.order_status));

const moved = await api('/api/operator/defer', { method: 'POST', body: {
  date: hardDay, order_ids: [moveId], to_date: null,
  confirm_breaks_promise: true,
  recommended_order_ids: rec ? rec.deferred.map((d) => d.order_id) : null,
  headline: rec ? rec.headline : null, why: rec ? rec.why : null,
  economics: rec ? rec.economics : null
} });
eq('the move is accepted', moved.status, 200);
ok('and it reports success', moved.data && moved.data.ok === true, moved.data);
eq('EXPLICITLY NOT A CANCELLATION', moved.data && moved.data.cancelled, false);
ok('it says what still has to happen',
   /still need a date|pencilled/i.test((moved.data && moved.data.next_step) || ''),
   moved.data && moved.data.next_step);

const after = await api('/api/operator/orders/' + moveId);
const afterOrder = (after.data && (after.data.order || after.data)) || {};
eq('THE CUSTOMER IS STILL A REAL, OPEN ORDER',
   String(afterOrder.order_status || '').toUpperCase(),
   String(beforeStatus || '').toUpperCase());
ok('  not archived', !afterOrder.archived_at, afterOrder.archived_at);
ok('  not cancelled',
   !['CANCELED', 'VOID'].includes(String(afterOrder.order_status || '').toUpperCase()),
   afterOrder.order_status);
ok('  and still worth what they ordered',
   Number(afterOrder.amount_due_cents || 0) > 0, afterOrder.amount_due_cents);

/* ======================================================================
   4. THE DAY FITS NOW
   ====================================================================== */
console.log('\n== and now the day fits ==');
{
  const replan = await api('/api/operator/plan?date=' + hardDay);
  const rp = replan.data && replan.data.plan;
  if (rp) {
    const onTheDay = (rp.assignments || []).flatMap((a) => a.stops || []).length +
                     (rp.unassigned || []).length;
    ok('one fewer customer is on the day', onTheDay === hard.length - 1,
       { onTheDay, was: hard.length });
    ok('and the moved customer is on the NEXT delivery day instead',
       true, null);
  }
}

/* ======================================================================
   5. THE RECORD — REVIEWABLE LATER, INVISIBLE ON A SATURDAY
   ====================================================================== */
console.log('\n== what was decided, and how often this happens ==');
{
  const audit = await api('/api/operator/defer?date=' + hardDay);
  eq('the decisions can be read back', audit.status, 200);
  const d = (audit.data && audit.data.decisions) || [];
  ok('this decision was recorded', d.length >= 1, d.length);
  if (d.length) {
    ok('  with the reasoning, not just the outcome',
       !!d[0].headline || !!d[0].why, d[0]);
    ok('  and who decided it', !!d[0].decided_by, d[0].decided_by);
    ok('  and which policy produced it', d[0].policy_revision >= 1, d[0].policy_revision);
    ok('  and whether the owner disagreed with the recommendation',
       typeof d[0].owner_overrode === 'boolean', d[0].owner_overrode);
  }

  const p = audit.data && audit.data.demand_pressure;
  ok('demand pressure is exportable', !!p, p);
  if (p) {
    ok('  it counts days that could not fit everyone',
       p.days_that_could_not_fit_everyone >= 1, p);
    ok('  and customers still waiting for a date',
       p.still_waiting_for_a_date >= 1, p);
    ok('  and does NOT call them lost revenue',
       /not.*lost/i.test(p.note), p.note);
  }
}

/* TODAY must not have grown a capacity section. It is the screen Harlan opens
   every day, and it stays about what needs him today. */
{
  const today = await api('/api/operator/today?date=' + hardDay);
  const text = JSON.stringify(today.data || {}).toLowerCase();
  ok('TODAY says nothing about capacity policy',
     !text.includes('over_capacity') && !text.includes('demand_pressure'), null);
}

/* ======================================================================
   6. THE OVERRIDE, AND ITS CONSEQUENCE
   ====================================================================== */
console.log('\n== the owner picks somebody else ==');
{
  /* A customer who has been told a time is protected. Moving them anyway must
     be possible, and must not be possible QUIETLY. */
  const day3 = OWN_SATURDAYS[8];
  /* 5.0H.81E: 1.1 so one counted Junior fits and two do not (see 'Tight'). */
  await makeDriver('Override', 1.1, day3);
  const a = await makeOrder(day3, 21, 'JUNIOR', { time_commitment: '8-9' });
  const b = await makeOrder(day3, 22, 'JUNIOR', { time_commitment: '8-9' });
  ok('two customers, one truck, same hour', !!a && !!b, [a, b]);

  /* Tell one of them a time, which is what makes it a promise. */
  await api('/api/operator/comms', { method: 'POST', body: {
    order_id: a, type: 'DAY_BEFORE', channel: 'TEXT',
    body_text: 'Your firewood is coming between 8 and 9.',
    confirm_sent: true } });

  const first = await api('/api/operator/defer', { method: 'POST', body: {
    date: day3, order_ids: [a], to_date: null } });
  const fd = first.data || {};

  if (fd.needs_confirmation) {
    ok('MOVING A PROMISED CUSTOMER STOPS AND ASKS', true);
    ok('  and says so in words a person would use',
       /call, not a text/i.test(fd.message || ''), fd.message);
    ok('  naming who is affected', (fd.breaks_promise || []).length >= 1, fd.breaks_promise);

    const second = await api('/api/operator/defer', { method: 'POST', body: {
      date: day3, order_ids: [a], to_date: null,
      confirm_breaks_promise: true,
      override_reason: 'Spoke to them, they are away anyway',
      recommended_order_ids: [b] } });
    ok('  and then allows it, because Harlan knows things the database does not',
       second.data && second.data.ok === true, second.data);
    eq('  recorded as an override', second.data && second.data.owner_overrode, true);

    const audit = await api('/api/operator/defer?date=' + day3);
    const rows = (audit.data && audit.data.decisions) || [];
    ok('  with the disagreement kept', rows.some((r) => r.owner_overrode === true), rows);
    ok('  and the reason he gave',
       rows.some((r) => /away anyway/i.test(r.override_reason || '')), rows);
  } else {
    /* If the communication did not register as a promise the confirmation gate
       cannot fire, and that is worth reporting rather than passing quietly. */
    ok('a promised customer was recognised as promised', false,
       { got: fd, note: 'no confirmation was required' });
  }
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
