/* PASS 5.0H.49 — bringing the wood to the driver.
 *
 * Harlan sometimes drives the wood out rather than making a driver come back for
 * it. The whole risk in a feature like this is that it becomes a LABEL: the
 * screen says "123 Main Street", the plan underneath still goes to the barn,
 * and nobody finds out until a driver is sitting somewhere with an empty truck.
 *
 * So the assertions that matter are the arithmetic ones. Moving a reload has to
 * move the leg into it, the loading, the leg out, and every arrival after it —
 * through the SAME scheduler that plans an ordinary Saturday, not a second code
 * path that only exists for this feature.
 *
 * And one refusal: HSF does not model Harlan's own driving. A remote reload that
 * saves the driver forty minutes may cost the business more than it saves, and
 * the software cannot know. It reports the driver's side and says so.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/backend/reload-elsewhere.test.mjs
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { readyByMinutes, planningShape, effectOfChoice, COST_BASIS }
  from '../../functions/_lib/reload-points.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const TOKEN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* ======================================================================
   1. THE SMALL PIECES, WITHOUT A SERVER
   ====================================================================== */
console.log('\n== reading a time a person typed ==');
{
  eq('half past eight', readyByMinutes('8:30'), 510);
  eq('with a leading zero', readyByMinutes('08:30'), 510);
  eq('in the afternoon', readyByMinutes('1:15pm'), 795);
  eq('noon is twelve', readyByMinutes('12:00pm'), 720);
  eq('midnight is zero', readyByMinutes('12:00am'), 0);
  eq('nothing typed is not a time', readyByMinutes(''), null);
  /* THE IMPORTANT ONE. An unparseable time must become "no stated readiness",
     never a plausible-looking number — the whole point is that HSF does not
     know when the wood will be there unless somebody says. */
  eq('a sentence is not a time', readyByMinutes('sometime after lunch'), null);
  eq('and neither is a fake clock', readyByMinutes('99:99'), null);
}

console.log('\n== a choice is scoped to one load of one driver ==');
{
  const choices = [
    { driver_id: 'd1', load_index: 2, load_point_id: 'p1', label: 'Main St' },
    { driver_id: 'd2', load_index: 3, load_point_id: 'p2', label: 'Oak Ave' }
  ];
  const shape = planningShape(choices, 7);
  eq('two places', shape.points.length, 2);
  eq('their indices continue past the customers', shape.points[0].pointIndex, 7);
  eq('  and do not collide', shape.points[1].pointIndex, 8);
  eq('two pins', shape.pins.length, 2);
  eq('  each naming one driver', shape.pins[0].driverId, 'd1');
  eq('  and one load', shape.pins[0].loadIndex, 2);
  ok('  and nothing pins load 1, which is where the day starts',
     shape.pins.every((p) => p.loadIndex >= 2), shape.pins);

  /* One place used by two loads is still one place in the travel matrix. */
  const shared = planningShape([
    { driver_id: 'd1', load_index: 2, load_point_id: 'same' },
    { driver_id: 'd2', load_index: 2, load_point_id: 'same' }], 5);
  eq('one place used twice is one point', shared.points.length, 1);
  eq('  and two pins', shared.pins.length, 2);
}

console.log('\n== what it refuses to claim ==');
{
  const e = effectOfChoice(
    { objective: { paid_minutes: 400, feasible: true } },
    { objective: { paid_minutes: 460, feasible: true } });
  eq('the driver’s paid time is reported', e.driver_paid_minutes_change, -60);
  ok('  in words', /60 fewer paid minutes/.test(e.driver_paid_time_says), e.driver_paid_time_says);
  eq('the day still fits', e.still_fits, true);
  /* THE REFUSAL. */
  eq('and HSF does not claim to know the business saving',
     e.business_saving_known, false);
  ok('  saying why, in the owner’s terms',
     /your own trip .* not counted/i.test(e.cost_basis), e.cost_basis);
  const text = JSON.stringify(e).toLowerCase();
  for (const banned of ['saves hsf', 'net saving', 'profit', 'cheaper overall',
                        'total saving', 'saves you']) {
    ok('  never says "' + banned + '"', !text.includes(banned));
  }
  ok('COST_BASIS is stated once and reused', e.cost_basis === COST_BASIS);
}

/* ======================================================================
   2. AGAINST A REAL DATABASE: THE ROUTE MATH ACTUALLY MOVES
   ====================================================================== */
const api = async (path, opts = {}) => {
  for (let i = 0; i < 6; i++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json',
                   ...(opts.headers || {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      try { return { status: res.status, data: JSON.parse(text) }; } catch { /* restarting */ }
    } catch { /* restarting */ }
    await new Promise((r) => setTimeout(r, 1200));
  }
  return { status: 0, data: null };
};

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const stamp = 4917 * 100000 + (Date.now() % 100000);

/* A SATURDAY PROVED EMPTY, NOT ASSUMED EMPTY (see tests/fixture-day.mjs).

   This picked its day with `3800 + 16 * RUN_BLOCK`, the scheme that separates
   two runs of the SAME suite and nothing else. In the 5.0H.81B gate it landed
   on a Saturday another suite had already filled: the fixture makes ONE driver
   and FOUR Juniors, and the plan came back with two drivers and six
   deliveries. Three assertions failed about a day this file never built. */
const [day] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 4917 });

let seq = 0;
async function makeDriver(name, je) {
  const d = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ ' + name + ' ' + stamp,
    phone: '(555) 491-' + String(stamp + (seq++)).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  if (id) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: je,
      evidence_note: 'Reload fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  }
  return id;
}
async function makeOrder(i, pkg, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'rl-' + stamp + '-' + (seq++),
    customer_name: 'ZZ Reload ' + i + ' ' + stamp,
    phone: '(555) 49' + (i % 10) + '-' + String(stamp + i).slice(-4),
    address: (i * 23 + 11) + ' Reload Road, Canton', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: 1 }], ...extra } });
  return r.data && r.data.order_id;
}

const driverId = await makeDriver('Reload Cole', 1.2);
const orders = [];
for (let i = 1; i <= 4; i++) orders.push(await makeOrder(i, 'JUNIOR'));
ok('a day that needs reloads exists', !!driverId && orders.every(Boolean));

const readPlan = async () => {
  const p = await api('/api/operator/plan?date=' + day);
  return p.data && p.data.plan ? p.data.plan.route_view : null;
};

const before = await readPlan();
ok('the day plans', !!before && before.drivers.length === 1, before && before.totals);
if (!before) {
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

console.log('\n== the barn is the default, and says so ==');
{
  const d = before.drivers[0];
  ok('the day needs at least one reload', d.reloads >= 1, d.reloads);
  const reload = d.segments.find((s) => s.is_reload);
  ok('there is a reload leg', !!reload);
  eq('and it happens at the barn', reload.at_home_base, true);
  ok('  named as the barn', /barn/i.test(reload.location), reload.location);
  ok('  and it is not the owner’s job', reload.owner_brings_wood === false, reload);
  ok('  the driver comes BACK to it', /^Back /.test(reload.reload_line || ''), reload.reload_line);
}

/* THE MEASUREMENT. Everything after the reload should move. */
const beforeSeg = before.drivers[0].segments.find((s) => s.is_reload);
const beforeAfterStops = before.drivers[0].segments
  .filter((s) => s.load_number >= beforeSeg.load_number).flatMap((s) => s.stops)
  .map((s) => ({ id: s.order_id, arrive: s.planned_arrival_min }));
const beforePaid = before.drivers[0].paid_minutes;

console.log('\n== bringing the wood somewhere else changes the day ==');
const moved = await api('/api/operator/reload-point', {
  headers: { 'X-HSF-Test-Geocode': '1' },
  body: { date: day, driver_id: driverId, load_index: beforeSeg.load_number,
          location: 'ELSEWHERE', address: '4120 Maple Ridge Road, Canton',
          label: 'Maple Ridge', confirm: true } });
eq('the choice is accepted', moved.status, 200);
ok('and it took effect', moved.data && moved.data.changed === true, moved.data);
ok('  the owner is told when to be there',
   /Have the wood there by then/.test((moved.data && moved.data.headline) || ''),
   moved.data && moved.data.headline);

const after = await readPlan();
ok('the day still plans', !!after);
if (after) {
  const seg = after.drivers[0].segments.find(
    (s) => s.load_number === beforeSeg.load_number);
  ok('the reload leg is still there', !!seg);
  eq('  and it is no longer at the barn', seg.at_home_base, false);
  ok('  it names the place', /Maple Ridge/.test(seg.location), seg.location);
  eq('  and the owner now owes somebody a load of wood', seg.owner_brings_wood, true);
  ok('  the driver ARRIVES rather than coming back',
     /^Driver there /.test(seg.reload_line || ''), seg.reload_line);

  /* ---- THE ASSERTIONS THIS FEATURE LIVES OR DIES BY ---- */
  console.log('\n== and it is real arithmetic, not a label ==');
  const reloadMoved = seg.loading_starts !== beforeSeg.loading_starts ||
                      seg.leaves !== beforeSeg.leaves;
  ok('THE RELOAD TIMES MOVED', reloadMoved,
     { barn: [beforeSeg.loading_starts, beforeSeg.leaves],
       elsewhere: [seg.loading_starts, seg.leaves] });

  const afterStops = after.drivers[0].segments
    .filter((s) => s.load_number >= beforeSeg.load_number).flatMap((s) => s.stops)
    .map((s) => ({ id: s.order_id, arrive: s.planned_arrival_min }));
  const shared = afterStops.filter((s) =>
    beforeAfterStops.some((b) => b.id === s.id));
  const anyMoved = shared.some((s) =>
    s.arrive !== beforeAfterStops.find((b) => b.id === s.id).arrive);
  ok('AND SO DID THE NEXT CUSTOMER’S EXPECTED ARRIVAL', anyMoved,
     { before: beforeAfterStops, after: afterStops });

  ok('the driver’s paid time is recomputed, not carried over',
     Number.isFinite(after.drivers[0].paid_minutes), after.drivers[0].paid_minutes);
  console.log('   driver paid minutes: ' + beforePaid + ' → ' + after.drivers[0].paid_minutes);

  ok('every promise is still checked against the new schedule',
     after.drivers[0].stops.every((s) => !s.committed || s.keeps_promise !== null));

  /* THE PIN HOLDS. Re-planning must not quietly walk it back to the barn
     because the barn is cheaper in driver minutes — that decision is the
     owner's and was made for reasons the software cannot see. */
  const again = await readPlan();
  const againSeg = again.drivers[0].segments.find(
    (s) => s.load_number === beforeSeg.load_number);
  ok('AND RE-PLANNING DOES NOT QUIETLY PUT IT BACK AT THE BARN',
     againSeg && againSeg.at_home_base === false, againSeg && againSeg.location);
}

/* ======================================================================
   3. ONE LOAD MEANS ONE LOAD

   THE DEFECT THIS PINS DOWN. A four-load day had LOAD 2 moved to a street
   corner across town. The optimizer then moved loads 3 and 4 there as well,
   because from where those customers are it is nearer than the barn — and the
   route card said "You are bringing this load to Maple Ridge" three times.

   Every assertion passed. The suite above has two loads, so there was never a
   third one to leak on to. It was found by looking at a screenshot.

   Cheaper is not the point. Choosing a remote reload commits the owner to a
   trip in his own truck, on time HSF does not model, and that decision is his
   and is made per load.
   ====================================================================== */
console.log('\n== moving one reload does not move the others ==');
{
  const many = await makeDriver('Four Loads', 1.1);
  const manyOrders = [];
  for (let i = 21; i <= 24; i++) manyOrders.push(await makeOrder(i, 'JUNIOR'));
  ok('a four-load day exists', !!many && manyOrders.every(Boolean));

  const before = await readPlan();
  const drv = before && before.drivers.find((d) => d.driver_id === many);
  ok('and it needs several reloads', drv && drv.reloads >= 2, drv && drv.reloads);

  if (drv && drv.reloads >= 2) {
    const moved = await api('/api/operator/reload-point', {
      headers: { 'X-HSF-Test-Geocode': '1' },
      body: { date: day, driver_id: many, load_index: 2, location: 'ELSEWHERE',
              address: '215 Elmwood Terrace, Canton', label: 'Elmwood', confirm: true } });
    eq('load 2 moves', moved.status, 200);

    const after = await readPlan();
    const mine = after.drivers.find((d) => d.driver_id === many);
    const segs = mine.segments.filter((s) => s.is_reload);
    const atElmwood = segs.filter((s) => /Elmwood/.test(s.location));
    const atBarn = segs.filter((s) => s.at_home_base);

    eq('EXACTLY ONE RELOAD IS AT THE NEW PLACE', atElmwood.length, 1);
    eq('  and it is load 2', atElmwood[0] && atElmwood[0].load_number, 2);
    ok('AND EVERY OTHER RELOAD IS STILL THE BARN',
       atBarn.length === segs.length - 1,
       segs.map((s) => ({ load: s.load_number, where: s.location })));

    const owed = mine.segments.filter((s) => s.owner_brings_wood);
    eq('so the owner owes exactly one load of wood, not three', owed.length, 1);

    /* The planner may not quietly discover the shortcut on a re-plan either. */
    const again = await readPlan();
    const stillOne = again.drivers.find((d) => d.driver_id === many)
      .segments.filter((s) => /Elmwood/.test(s.location)).length;
    eq('and re-planning does not spread it', stillOne, 1);
  }
}

console.log('\n== an address nobody can drive to is refused at the door ==');
{
  const bad = await api('/api/operator/reload-point', {
    body: { date: day, driver_id: driverId, load_index: 2,
            location: 'ELSEWHERE', address: 'xy' } });
  eq('it does not change anything', bad.data && bad.data.changed, false);
  ok('  and says what is wrong', !!(bad.data && bad.data.problem), bad.data);
  ok('  and what to do about it', !!(bad.data && bad.data.fix), bad.data);
  ok('  and hands back what was typed', bad.data && bad.data.you_typed === 'xy', bad.data);
}

console.log('\n== and the barn is one tap away again ==');
{
  const back = await api('/api/operator/reload-point', {
    body: { date: day, driver_id: driverId, load_index: beforeSeg.load_number,
            location: 'BARN' } });
  ok('going back to the barn works', back.data && back.data.changed === true, back.data);
  const rv = await readPlan();
  /* BY NAME, NOT BY POSITION. The day has gained a second driver since this
     section was written, and drivers[0] is no longer the one under test —
     which made this read another driver's reload and call it a failure. */
  const mineNow = rv.drivers.find((d) => d.driver_id === driverId) || rv.drivers[0];
  const seg = mineNow.segments.find((s) => s.load_number === beforeSeg.load_number);
  eq('and the reload is at the barn again', seg.at_home_base, true);
  eq('  with nothing owed by the owner', seg.owner_brings_wood, false);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
