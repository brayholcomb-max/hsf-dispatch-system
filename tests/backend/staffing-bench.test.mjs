/* P3 — SOFT AVAILABILITY, TIGHTNESS, AND THE RESILIENCE PREMIUM (2026-09-20).
 *
 * The staffing engine already answered "can the people who said yes serve the orders that exist".
 * This suite covers the three things P3 adds, and every one of them exists because of a real
 * statement the owner made about two real drivers:
 *
 *   LOWELL  is "available for the day" — but nobody has captured what that means in hours, so HSF
 *          must not quote a window it invented as though Lowell had given it.
 *   COLBY "could take one delivery if it is around 7 PM" — which is neither a yes nor a no, and
 *          which must never make him look like the answer to a morning shortage. The engine used
 *          to hand EVERY candidate an invented 08:00–17:00 day; planned that way Colby appears
 *          to solve problems he physically cannot reach, and somebody rings a teenager to offer
 *          him work he already said he could not do.
 *
 * And the money rule: cheapest feasible is the baseline, a few per cent may be spent on a named
 * benefit, and "within the ceiling" is never by itself a reason to spend it.
 *
 *   node tests/backend/staffing-bench.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { staffingDecision } from '../../functions/_lib/staffing-decision.mjs';
import { absorptionScenarios, resilienceOption, PREMIUM_CEILING } from '../../functions/_lib/staffing-tightness.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DATE = '2031-05-17';
const ENV = { HSF_TEST_CONTROLS: '1' };
const ts = '2031-05-01T12:00:00.000Z';
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_b', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
function driver(raw, name, { truckJe = 3.0, training = 'READY' } = {}) {
  const id = 'drv_b' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: training, driver_tier: 1,
    preferred_group: 0, role: 'DRIVER', created_at: ts, updated_at: ts });
  ins(raw, 'trucks', { id: 'trk_b' + seq, driver_id: id, name: 'Truck', active: 1,
    capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0, model_planning_je: truckJe,
    make: 'Ford', model: 'F-150', created_at: ts, updated_at: ts });
  return id;
}
function answer(raw, driverId, response, { start = null, end = null, note = null, hardEnd = 0 } = {}) {
  raw.prepare(`DELETE FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).run(driverId, DATE);
  ins(raw, 'driver_availability', { id: 'av_b' + (++seq), driver_id: driverId, delivery_date: DATE,
    response, requested_start: start, estimated_end: end, end_is_hard: hardEnd, note,
    created_at: ts, updated_at: ts });
}
function order(raw, { pkg = 'JUNIOR', window = '8:00am-6:00pm' } = {}) {
  const id = 'ord_b' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'bk' + seq, customer_name: 'Customer ' + seq,
    phone: '(555) 310-' + String(1000 + seq), address: (100 + seq * 7) + ' Bench Rd, Ball Ground, GA',
    package: pkg, service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: DATE,
    time_window: window, time_commitment: window,
    amount_due_cents: pkg === 'JUNIOR' ? 29500 : (pkg === 'SOPHOMORE' ? 10900 : 3900),
    created_at: ts, updated_at: ts, data_mode: 'PRODUCTION' });
  ins(raw, 'order_items', { id: 'oi_b' + seq, order_id: id, seq: 1, package: pkg, quantity: 1,
    created_at: ts, updated_at: ts });
  return id;
}
const decide = (db) => staffingDecision(db, ENV, DATE, { syntheticRoad: true });

console.log('\n== COLBY: "one delivery, around 7 PM" is not a full shift ==');
{
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman One'); answer(raw, bowman, 'YES', { start: '08:00', end: '17:00' });
  const colby = driver(raw, 'Colby Bench');
  /* Exactly what the owner said, recorded as what it is: soft, narrow, and annotated. */
  answer(raw, colby, 'MAYBE', { start: '18:30', end: '19:30', hardEnd: 1,
    note: 'Could take one delivery if it is around 7 PM.' });
  /* A morning shortage Colby physically cannot reach. */
  order(raw, { window: '10:00am-11:00am' });
  order(raw, { window: '10:00am-11:00am' });

  const d = await decide(db);
  eq('the day is short of drivers', d.state, 'REQUIRED');
  const coop = (d.ask || []).find((a) => a.driver_id === colby);
  ok('Colby is not offered as the fix for a 10–11 AM shortage he cannot reach', !coop,
     (d.ask || []).map((a) => ({ name: a.name, window: a.stated_window })));
}

console.log('\n== and his real window is used, not an invented one ==');
{
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman One'); answer(raw, bowman, 'YES', { start: '08:00', end: '12:00', hardEnd: 1 });
  const colby = driver(raw, 'Colby Bench');
  /* HSF'S DAY ENDS AT SEVEN, and that is a business rule rather than a bug: the optimizer treats
     `dayLatestReturnMin` (19:00) as always hard — the truck is back at the barn by then. So a
     late-afternoon slot is the latest thing a soft evening driver can actually be given, and the
     block below proves what happens to anything past it. The uncertainty in "around 7" lives in
     the note, never invented as precise clock times. */
  answer(raw, colby, 'MAYBE', { start: '16:00', end: '18:45', hardEnd: 1,
    note: 'Could take one delivery if it is around 7 PM.' });
  order(raw, { window: '8:00am-11:00am' });
  order(raw, { pkg: 'SOPHOMORE', window: '4:00pm-6:30pm' });

  const d = await decide(db);
  const coop = (d.ask || []).find((a) => a.driver_id === colby);
  ok('Colby IS offered for the late stop his hours do reach', !!coop,
     { state: d.state, ask: (d.ask || []).map((a) => a.name) });
  if (coop) {
    ok('  marked as soft availability, not a confirmed driver', coop.soft === true, coop.soft);
    ok('  quoting the hours HE gave', coop.hours_stated === true &&
       coop.stated_window && coop.stated_window.start === '16:00', coop.stated_window);
    ok('  and carrying his own words about the limitation',
       !!(coop.stated_window && /around 7/i.test(String(coop.stated_window.note || ''))), coop.stated_window);
    ok('  with a work estimate inside that window, not a made-up 8-to-5 day',
       !coop.work || !/^[0-9]:\d\d AM/.test(String(coop.work.starts_at || '')), coop.work);
  }
}

console.log('\n== work HSF cannot actually schedule is never offered to anybody ==');
{
  /* The literal reading of "one delivery around 7 PM": a customer window that would put the truck
     back at the barn after HSF's 7 PM ceiling. The honest answer is that nobody can be given this
     work — not that a driver can. Whether HSF wants to deliver later than seven is the owner's
     decision to make, and until he makes it the app must not imply it already has. */
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman One'); answer(raw, bowman, 'YES', { start: '08:00', end: '12:00', hardEnd: 1 });
  const colby = driver(raw, 'Colby Bench');
  answer(raw, colby, 'MAYBE', { start: '18:30', end: '20:30', hardEnd: 1,
    note: 'Could take one delivery if it is around 7 PM.' });
  order(raw, { window: '8:00am-11:00am' });
  order(raw, { pkg: 'SOPHOMORE', window: '7:00pm-8:00pm' });

  const d = await decide(db);
  eq('the day cannot be staffed', d.state, 'REQUIRED');
  ok('  and nobody \u2014 Colby included \u2014 is named as the answer to work that cannot be scheduled',
     !(d.ask || []).some((a) => a.driver_id === colby), (d.ask || []).map((a) => a.name));
}

console.log('\n== LOWELL: "available for the day" with no hours captured says so ==');
{
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman One'); answer(raw, bowman, 'YES', { start: '08:00', end: '17:00' });
  const lowell = driver(raw, 'Lowell Bench');
  /* Soft yes, no bounds recorded — deliberately, because nobody has asked him for them. */
  answer(raw, lowell, 'MAYBE', { note: 'Said he is available for the day. Exact hours not captured.' });
  order(raw, { window: '10:00am-11:00am' });
  order(raw, { window: '10:00am-11:00am' });

  const d = await decide(db);
  const lg = (d.ask || []).find((a) => a.driver_id === lowell);
  ok('Lowell is on the bench for a day that needs somebody', !!lg,
     { state: d.state, ask: (d.ask || []).map((a) => a.name) });
  if (lg) {
    ok('  and HSF admits it is planning him on assumed hours', lg.hours_stated === false, lg);
    eq('  with no stated window to quote down a phone', lg.stated_window, null);
    ok('  though it still shows what his day would look like', !!lg.work, lg.work);
  }
}

console.log('\n== a MAYBE is never counted as a confirmed driver ==');
{
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman One'); answer(raw, bowman, 'YES', { start: '08:00', end: '17:00' });
  const lowell = driver(raw, 'Lowell Bench'); answer(raw, lowell, 'MAYBE', { start: '08:00', end: '17:00' });
  order(raw, { window: '10:00am-11:00am' });
  order(raw, { window: '10:00am-11:00am' });

  const d = await decide(db);
  eq('one confirmed driver, not two', d.confirmed, 1);
  eq('  so the day still reads as needing somebody', d.state, 'REQUIRED');
  ok('  and Lowell appears as somebody to ask rather than as staff',
     (d.ask || []).some((a) => a.driver_id === lowell), d.ask);
}

console.log('\n== tightness: what one more order would do ==');
{
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman One', { truckJe: 3.0 });
  answer(raw, bowman, 'YES', { start: '08:00', end: '17:00' });
  order(raw, { pkg: 'SOPHOMORE' });
  const d = await decide(db);
  eq('one driver is enough for what is booked', d.state, 'ENOUGH');
  ok('  and HSF has asked what one more of each size would do', !!d.tightness, d.tightness);
  if (d.tightness) {
    const sizes = d.tightness.scenarios.map((s) => s.package).sort();
    ok('  across the packages HSF actually sells',
       sizes.includes('JUNIOR') && sizes.includes('SOPHOMORE') && sizes.includes('FRESHMAN'), sizes);
    ok('  and says it in one sentence', typeof d.tightness.says === 'string' && d.tightness.says.length > 10,
       d.tightness.says);
  }
}

console.log('\n== a day that is short of drivers is not ALSO called "getting tight" ==');
{
  const { raw, db } = world();
  const bowman = driver(raw, 'Bowman One'); answer(raw, bowman, 'YES', { start: '08:00', end: '17:00' });
  driver(raw, 'Spare Two');
  order(raw, { window: '10:00am-11:00am' });
  order(raw, { window: '10:00am-11:00am' });
  const d = await decide(db);
  eq('it is REQUIRED', d.state, 'REQUIRED');
  eq('  and tightness is not computed for a day that is already short', d.tightness, null);
}

console.log('\n== the resilience premium: a ceiling, not a target ==');
const cheap = { feasible: true, deferred: 0, violations: 0, labor_cents: 20000, drivers_used: 2, reloads: 2 };
{
  const r = resilienceOption({ cheapest: cheap, alternatives: [
    { key: 'plus Lowell', summary: { ...cheap, labor_cents: 21100, drivers_used: 3, reloads: 1 },
      benefits: ['removes 1 reload'] }
  ]});
  ok('a +5.5% plan that buys something named is offered', !!r.recommended, r);
  eq('  with the premium stated as a percentage', r.recommended.premium_pct, 5.5);
  ok('  and the money it costs, in dollars', /\+\$11\.00/.test(r.recommended.says), r.recommended.says);
  ok('  described as readiness, never as being more profitable',
     !/profit/i.test(r.recommended.says), r.recommended.says);
}
{
  const r = resilienceOption({ cheapest: cheap, alternatives: [
    { key: 'plus somebody', summary: { ...cheap, labor_cents: 21100, drivers_used: 3, reloads: 2 }, benefits: [] }
  ]});
  eq('within the ceiling but buying nothing nameable: not recommended', r.recommended, null);
  eq('  and the reason is recorded', r.considered[0].rejected_because, 'NO_IDENTIFIABLE_BENEFIT');
}
{
  const r = resilienceOption({ cheapest: cheap, alternatives: [
    { key: 'plus two', summary: { ...cheap, labor_cents: 22000, drivers_used: 4, reloads: 0 },
      benefits: ['removes 2 reloads'] }
  ]});
  eq('a +10% plan is refused even though it buys something', r.recommended, null);
  eq('  for being over the ceiling', r.considered[0].rejected_because, 'OVER_CEILING');
}
{
  eq('the ceiling is the owner’s 7%', PREMIUM_CEILING, 0.07);
  const r = resilienceOption({ cheapest: cheap, alternatives: [
    { key: 'cheaper crew', summary: { ...cheap, labor_cents: 18000, drivers_used: 3 }, benefits: ['removes 1 reload'] }
  ]});
  eq('something CHEAPER is not a premium question at all', r.considered.length, 0);
}
{
  const r = resilienceOption({ cheapest: cheap, alternatives: [
    { key: 'finishes earlier', summary: { ...cheap, labor_cents: 20800, drivers_used: 3, reloads: 2 },
      benefits: [] }
  ]});
  ok('finishing earlier, on its own, is not a benefit worth paying for', !r.recommended, r.recommended);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
