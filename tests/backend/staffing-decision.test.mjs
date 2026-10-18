/* S5 — HOW MANY DRIVERS, AND WHO TO ASK. Real schema in memory, the real planner, synthetic people and roads.
 *
 * The owner's rules (2026-09-18): a customer window is hard — arrive no earlier than it opens and be FINISHED by the
 * time it closes; among plans that keep every promise the cheapest supported one wins; ties go to fewer drivers.
 * REQUIRED (the confirmed drivers cannot keep every promise), SUGGESTED (they can, but more would cost less), ENOUGH.
 * A driver whose truck size is unknown is still a driver: planned on an estimate, and Bray is asked for the truck.
 *
 * Scenarios are forced by WINDOWS, not distances (the synthetic road matrix is deterministic but not designed), and
 * the pure cost cases are proved on `decide` directly.
 *
 *   node tests/backend/staffing-decision.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { staffingDecision, decide, provisionalTruckFor, syncStaffingObligations, staffingWords }
  from '../../functions/_lib/staffing-decision.mjs';
import { dayWorld } from '../../functions/_lib/day-inputs.mjs';
import { summarize } from '../../functions/_lib/contingency.mjs';
import { ownerOf } from '../../functions/_lib/task-ownership.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const DATE = '2031-05-17';
const ENV = { HSF_TEST_CONTROLS: '1' };
const ts = '2031-05-01T12:00:00.000Z';
let seq = 0;

function world() {
  const { raw, db } = freshDb();
  ins(raw, 'standards_revisions', { id: 'std_sd', rev: 1, active: 1, created_at: ts, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  return { raw, db };
}
function driver(raw, name, { preferred = 0, training = 'READY', truckJe = 3.0, make = 'Ford', model = 'F-150', evidence = 'MODEL_ESTIMATE' } = {}) {
  const id = 'drv_sd' + (++seq);
  ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: training, driver_tier: 1, preferred_group: preferred,
    role: 'DRIVER', created_at: ts, updated_at: ts });
  if (truckJe !== null || evidence === 'UNKNOWN') {
    ins(raw, 'trucks', { id: 'trk_sd' + seq, driver_id: id, name: make + ' ' + model, active: 1, capacity_evidence: evidence,
      capacity_juniors: 0, model_planning_je: truckJe, make, model, created_at: ts, updated_at: ts });
  }
  return id;
}
function yes(raw, driverId, response = 'YES') {
  raw.prepare(`DELETE FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).run(driverId, DATE);
  ins(raw, 'driver_availability', { id: 'av_' + (++seq), driver_id: driverId, delivery_date: DATE, response,
    requested_start: '08:00', estimated_end: '17:00', end_is_hard: 0, created_at: ts, updated_at: ts });
}
function order(raw, { pkg = 'JUNIOR', window = '8:00am-6:00pm', pieces = null, amountOverride = null, mode = 'PRODUCTION', address = null } = {}) {
  const id = 'ord_sd' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'k' + seq, customer_name: 'Customer ' + seq, phone: '(555) 210-' + String(1000 + seq),
    address: address || ((100 + seq * 7) + ' Fixture Rd, Ball Ground, GA'), package: pkg, service: 'STACKED', custom_pieces: pieces,
    order_status: 'ACKNOWLEDGED', requested_date: DATE, time_window: window, time_commitment: window,
    amount_due_cents: pkg === 'JUNIOR' ? 29500 : 10900, amount_override_cents: amountOverride,
    created_at: ts, updated_at: ts, data_mode: mode });
  ins(raw, 'order_items', { id: 'oi_' + seq, order_id: id, seq: 1, package: pkg, quantity: 1, custom_pieces: pieces, created_at: ts, updated_at: ts });
  return id;
}
const decideDay = (db) => staffingDecision(db, ENV, DATE, { syntheticRoad: true });

console.log('\n== A. two easy deliveries, one driver: enough ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman One', { preferred: 1 }); yes(raw, b);
  driver(raw, 'Cole Two', { preferred: 1 });
  order(raw, { pkg: 'SOPHOMORE' }); order(raw, { pkg: 'SOPHOMORE' });
  const d = await decideDay(db);
  eq('STAFFING READY', [d.state, d.words.headline], ['ENOUGH', 'STAFFING READY']);
  eq('  1 driver confirmed, no one else needed', d.words.detail, '1 driver confirmed · no one else needed.');
  eq('  nobody to ask', d.ask.length, 0);
}

console.log('\n== D/K/L. two promises one driver cannot both finish: 1 more REQUIRED ==');
let W = null;
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman One', { preferred: 1 }); yes(raw, b);
  const c = driver(raw, 'Cole Two', { preferred: 1 });
  driver(raw, 'Dana Three', { training: 'NEEDS_TRAINING' });
  const o1 = order(raw, { window: '10:00am-11:00am' }), o2 = order(raw, { window: '10:00am-11:00am' });
  const d = await decideDay(db);
  eq('FIND 1 MORE DRIVER', [d.state, d.required_more, d.words.headline], ['REQUIRED', 1, 'FIND 1 MORE DRIVER']);
  eq('  1 confirmed · 2 required', d.words.detail, '1 confirmed · 2 required.');
  /* Owner 2026-10-17: training never filters who can be asked. The preferred, trained driver is asked first;
     the one not marked trained is still on the list (his first routes are a ride-along with Lyle). */
  eq('  the preferred trained person is asked first; the untrained one is still askable', d.ask.map((a) => a.name),
    ['Cole Two', 'Dana Three']);
  eq('  and the ask says so in a word', d.ask[0].says, 'Ask Cole');
  /* S7: what the call is about — Cole's own day, from Cole's best plan. */
  const w0 = d.ask[0].work || {};
  const toMin = (t) => { const m = /^(\d+):(\d+) (AM|PM)$/.exec(t || ''); return m ? (Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null; };
  ok('  with an expected work window', !!w0.starts_at && !!w0.ends_at && toMin(w0.ends_at) > toMin(w0.starts_at), w0);
  ok('  paid minutes that cover the window', w0.paid_minutes === toMin(w0.ends_at) - toMin(w0.starts_at), w0);
  eq('  and pay at the settled $16/hour', w0.pay_cents, Math.round(w0.paid_minutes / 60 * 1600));
  ok('  and at least one delivery of their own', w0.deliveries >= 1, w0);
  ok('  with only one driver a delivery is left over', d.comparison.find((x) => x.drivers === 1).deliveries_left_over === 1, d.comparison);

  /* K/L: the plan that keeps them both arrives no earlier than 10:00 and finishes each by 11:00. */
  const w = await dayWorld(db, ENV, DATE, { syntheticRoad: true });
  const inputs = w.inputs;
  const plan = w.planWith(inputs.drivers.filter((x) => x.id === b || x.id === c), inputs.availability.concat([{ driver_id: c,
    delivery_date: DATE, response: 'YES', requested_start: '08:00', estimated_end: '17:00', end_is_hard: 0 }]));
  const stops = plan.assignments.flatMap((a) => a.stops);
  eq('  both served with two drivers', stops.map((s) => s.order_id).sort(), [o1, o2].sort());
  ok('  nobody arrives before the window opens', stops.every((s) => s.planned_arrival_min >= 600), stops.map((s) => s.planned_arrival_min));
  ok('  and every visit is FINISHED by the close', stops.every((s) => s.planned_arrival_min + s.service_minutes <= 660),
    stops.map((s) => [s.planned_arrival_min, s.service_minutes]));
  W = { raw, db, b, c, o1, o2 };
}

console.log('\n== L. a window too short for the visit cannot be kept by any number of drivers ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman One'); yes(raw, b);
  driver(raw, 'Cole Two'); driver(raw, 'Eli Four');
  order(raw, { window: '10:00am-10:30am' });           // a Junior takes 55 minutes: arriving at 10:00 finishes 10:55
  const d = await decideDay(db);
  eq('no crew can finish it by 10:30', [d.state, d.required_more], ['REQUIRED', null]);
  ok('  and the words say to move it or find more', /could not keep every promise/.test(d.words.detail), d.words);
}

console.log('\n== E/F. an order arrives, then one cancels: the need follows ==');
{
  const { raw, db, o1 } = W;
  const o3 = order(raw, { window: '10:00am-11:00am' });
  driver(raw, 'Eli Four', { preferred: 1 });
  let d = await decideDay(db);
  eq('three simultaneous promises: 2 more required', [d.state, d.required_more], ['REQUIRED', 2]);
  eq('  1 confirmed · 3 required', d.words.detail, '1 confirmed · 3 required.');
  raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ?`).run(o3);
  d = await decideDay(db);
  eq('one cancels: back to 1 more', [d.state, d.required_more], ['REQUIRED', 1]);
}

/* CR1: a staffed day may still carry ONE heads-up card — STAFFING READY — GETTING TIGHT (NORMAL)
   — when one more order of something HSF sells would not fit. It is never a request for a driver. */
const staffedCardOk = (raw, d) => {
  const open = raw.prepare(`SELECT summary, urgency FROM operator_obligations WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).all();
  if (d.tightness && d.tightness.tight) return open.length === 1 && open[0].urgency === 'NORMAL' && /GETTING TIGHT/.test(open[0].summary) && !/FIND/.test(open[0].summary);
  return open.length === 0;
};
console.log('\n== H/G. a driver says YES, then the other says NO ==');
{
  const { raw, db, b, c } = W;
  yes(raw, c);
  let d = await decideDay(db);
  eq('Cole says yes: staffing ready', [d.state, d.confirmed], ['ENOUGH', 2]);
  await syncStaffingObligations(db, d);
  ok('  and no card asks for a driver (at most a NORMAL "getting tight" heads-up)', staffedCardOk(raw, d),
     raw.prepare(`SELECT summary, urgency FROM operator_obligations WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).all());
  yes(raw, b, 'NO');
  d = await decideDay(db);
  eq('Bowman says no: 1 more required again', [d.state, d.confirmed, d.required_more], ['REQUIRED', 1, 1]);
  ok('  and Bowman, who said no, is not suggested', !d.ask.some((a) => a.name === 'Bowman One'), d.ask);
  await syncStaffingObligations(db, d);
  await syncStaffingObligations(db, d);
  const cards = raw.prepare(`SELECT summary, urgency FROM operator_obligations WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).all();
  eq('  ONE staffing card, however many times it is looked at', cards.length, 1);
  ok('  in words, with who to ask', /FIND 1 MORE DRIVER/.test(cards[0].summary), cards[0]);
  eq('  it is Bray’s (owner rule 2026-10-11: a short day is solved by asking drivers; was Lyle’s)', ownerOf({ type: 'OBLIGATION_DAY_STAFFING' }).owner, 'BRAY');
  yes(raw, b);
  d = await decideDay(db);
  await syncStaffingObligations(db, d);
  ok('  and the request for a driver closes on its own when someone says yes', staffedCardOk(raw, d),
     raw.prepare(`SELECT summary, urgency FROM operator_obligations WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).all());
}

console.log('\n== I/J. the person to ask has no known truck size ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman One', { make: 'Toyota', model: 'Tacoma', truckJe: 1.55 }); yes(raw, b);
  const tess = driver(raw, 'Tess Tacoma', { make: 'Toyota', model: 'Tacoma', truckJe: 1.55 }); // fleet evidence for the model
  const u = driver(raw, 'Uri Unknown', { preferred: 1, make: 'Toyota', model: 'Tacoma', truckJe: null, evidence: 'UNKNOWN' });
  /* Tess is fleet evidence only. She is kept off the ask list by saying NO for the day: training no longer
     keeps anybody off it (owner 2026-10-17). */
  yes(raw, tess, 'NO');
  order(raw, { window: '10:00am-11:00am', pkg: 'SOPHOMORE' }); order(raw, { window: '10:00am-11:00am', pkg: 'SOPHOMORE' });
  const d = await decideDay(db);
  eq('the unknown-truck driver is still asked about', d.ask.map((a) => a.name), ['Uri Unknown']);
  const a0 = d.ask[0] || {};
  eq('  planned on a truck of the same model in HSF, marked estimated', [a0.truck_estimated, a0.truck_basis, a0.capacity_je],
    [true, 'SAME_MODEL_IN_FLEET', 1.55]);
  eq('  and Bray is asked for the truck', d.truck_info_needed.map((t) => t.name), ['Uri Unknown']);
  await syncStaffingObligations(db, d);
  const q = raw.prepare(`SELECT summary FROM operator_obligations WHERE type = 'GET_TRUCK_INFO' AND entity_id = ? AND completed_at IS NULL`).get(u);
  ok('  GET TRUCK INFO — Uri Unknown', q && /Get truck info — Uri Unknown/.test(q.summary), q);
  eq('  it is Bray’s, not Lyle’s', ownerOf({ type: 'OBLIGATION_GET_TRUCK_INFO' }).owner, 'BRAY');
  ok('  and nothing was written to the truck', raw.prepare(`SELECT capacity_evidence FROM trucks WHERE driver_id = ?`).get(u).capacity_evidence === 'UNKNOWN');
  /* J: the real size arrives. */
  raw.prepare(`UPDATE trucks SET capacity_evidence = 'OBSERVED', capacity_juniors = 2.2, evidence_note = 'measured at the barn' WHERE driver_id = ?`).run(u);
  const d2 = await decideDay(db);
  eq('the recorded size is used now', [d2.ask[0].truck_estimated, d2.ask[0].capacity_je], [false, 2.2]);
  await syncStaffingObligations(db, d2);
  eq('  and the truck question closed itself', raw.prepare(`SELECT COUNT(*) n FROM operator_obligations WHERE type = 'GET_TRUCK_INFO' AND completed_at IS NULL`).get().n, 0);
}

console.log('\n== the provisional size, from fleet evidence ==');
{
  const fleet = [{ id: 't1', make: 'Toyota', model: 'Tacoma', capacity_evidence: 'MODEL_ESTIMATE', model_planning_je: 1.5, capacity_juniors: 0, active: 1 },
                 { id: 't2', make: 'Ford', model: 'F-150', capacity_evidence: 'MODEL_ESTIMATE', model_planning_je: 2.5, capacity_juniors: 0, active: 1 },
                 { id: 't3', make: 'Chevrolet', model: 'Colorado', capacity_evidence: 'MODEL_ESTIMATE', model_planning_je: 2.4, capacity_juniors: 0, active: 1 }];
  eq('same model first', provisionalTruckFor('d', { make: 'toyota', model: 'tacoma', capacity_evidence: 'UNKNOWN' }, fleet).je, 1.5);
  eq('then the truck’s own model figure', provisionalTruckFor('d', { make: 'Nissan', model: 'Frontier', capacity_evidence: 'UNKNOWN', model_planning_je: 1.9 }, fleet).basis, 'THIS_TRUCK_MODEL_FIGURE');
  eq('then the fleet median', provisionalTruckFor('d', null, fleet).je, 2.4);
  eq('a recorded truck is not an estimate', provisionalTruckFor('d', fleet[1], fleet).estimated, false);
  eq('no fleet evidence at all: no invented number', provisionalTruckFor('d', null, []).je, null);
}

console.log('\n== B/C and the tie: the cheapest plan that keeps every promise ==');
{
  const S = (used, cents, feasible = true, deferred = 0) => ({ drivers_used: used, labor_cents: cents, feasible, deferred, violations: 0 });
  eq('B. one driver is cheapest: ENOUGH, however long the day', decide({ confirmed: 1, base: S(1, 24000), options: [{ added: ['x'], summary: S(2, 26000) }] }).state, 'ENOUGH');
  const c = decide({ confirmed: 1, base: S(1, 24300), options: [{ added: ['x'], summary: S(2, 20800) }] });
  eq('C. two drivers cheaper: 1 more SUGGESTED', [c.state, c.optimal_more, c.saves_cents], ['SUGGESTED', 1, 3500]);
  eq('  worded without numbers for Lyle', staffingWords(c).headline, '1 MORE DRIVER SUGGESTED');
  eq('equal cost: fewer drivers', decide({ confirmed: 1, base: S(1, 20000), options: [{ added: ['x'], summary: S(2, 20000) }] }).state, 'ENOUGH');
  eq('offered but left home by the planner is not "more"', decide({ confirmed: 1, base: S(1, 20000), options: [{ added: ['x'], summary: S(1, 19000) }] }).state, 'ENOUGH');
  const r = decide({ confirmed: 1, base: S(1, 15000, false, 1), options: [{ added: ['x'], summary: S(2, 20000) }, { added: ['x', 'y'], summary: S(3, 19000) }] });
  eq('REQUIRED 1, but the cheapest keeps 2 more', [r.state, r.required_more, r.optimal_more], ['REQUIRED', 1, 2]);
  eq('a cheaper plan that breaks a promise never wins', decide({ confirmed: 1, base: S(1, 30000), options: [{ added: ['x'], summary: S(2, 1000, false, 1) }] }).state, 'ENOUGH');
}

console.log('\n== M. a make-good is a delivery, and moves nobody’s money ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman One'); yes(raw, b); driver(raw, 'Cole Two');
  order(raw, { window: '10:00am-11:00am' });
  const mg = order(raw, { window: '10:00am-11:00am', amountOverride: 0 });
  const d = await decideDay(db);
  eq('the free delivery still needs a truck there: 1 more required', [d.state, d.required_more], ['REQUIRED', 1]);
  eq('  and its price is still $0', raw.prepare(`SELECT amount_override_cents v FROM orders WHERE id = ?`).get(mg).v, 0);
}

console.log('\n== N. the exact stick count is the load ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman One', { truckJe: 1.8 }); yes(raw, b);
  order(raw, { pkg: 'JUNIOR' });
  const cu = order(raw, { pkg: 'CUSTOM', pieces: 120 });
  const loads = async () => { const w = await dayWorld(db, ENV, DATE, { syntheticRoad: true });
    const p = w.planWith(w.inputs.planDrivers, w.inputs.availability); return p.objective.loads; };
  eq('Junior + 120 sticks (1.57 of 1.8): one load', await loads(), 1);
  raw.prepare(`UPDATE order_items SET custom_pieces = 200 WHERE order_id = ?`).run(cu);
  eq('Junior + 200 sticks (1.95): a reload', await loads(), 2);
}

console.log('\n== O. practice is never staffed ==');
{
  const { raw, db } = world();
  const b = driver(raw, 'Bowman One'); yes(raw, b); driver(raw, 'Cole Two');
  order(raw, { window: '10:00am-11:00am', mode: 'PRACTICE' }); order(raw, { window: '10:00am-11:00am', mode: 'PRACTICE' });
  const d = await decideDay(db);
  eq('no real deliveries: no staffing answer', d.state, 'NO_DELIVERIES');
  await syncStaffingObligations(db, { ...d, date: DATE, words: { headline: null } });
  eq('  and no card', raw.prepare(`SELECT COUNT(*) n FROM operator_obligations WHERE type IN ('DAY_STAFFING','GET_TRUCK_INFO') AND completed_at IS NULL`).get().n, 0);
}

console.log('\n== H3 (ST1, owner rule 2026-09-27): a confirmed driver is never silently replaced ==');
{
  /* Lowell (1.2 truck) is confirmed; Conrad's 2.45 truck could take both Juniors alone, which is
     cheaper. The engine keeps Lowell on his own base stops (the KEEP twin) and asks a person. */
  const run = async (window) => {
    const { raw, db } = world();
    const lowell = driver(raw, 'Lowell Pike', { preferred: 1, truckJe: 1.2 }); yes(raw, lowell);
    const conrad = driver(raw, 'Conrad Vale', { preferred: 1, truckJe: 2.45 });
    /* Fixed addresses: the synthetic road is deterministic per address, and this case is about who is kept. */
    order(raw, { window, address: '100 Fixture Rd, Ball Ground, GA' }); order(raw, { window, address: '107 Fixture Rd, Ball Ground, GA' });
    return { d: await decideDay(db), raw, db, lowell, conrad };
  };
  const { d, raw, lowell, conrad } = await run('9:00am-11:30am');
  eq('the crew cannot do it alone: REQUIRED 1, and Lowell is KEPT (never replaced)', [d.state, d.required_more, d.mode], ['REQUIRED', 1, 'KEEP_ADD']);
  eq('  the one to ask is Conrad', d.ask.map((a) => a.name), ['Conrad Vale']);
  ok('  the KEEP twin was solved and kept Lowell working', (d.keep_replace || []).length === 1 && d.keep_replace[0].keep_cents > 0 &&
    d.crew_work[lowell] !== undefined, d.keep_replace);
  eq('  Conrad’s offer is his work in the KEEP plan, not the swap', Object.keys(d.fewest_work || {}), [conrad]);
  ok('  keeping him costs more than the ceiling, so a person is asked, in words',
    d.decision_needed && d.decision_needed.why === 'KEEP_COSTS_MORE' && /Keeping Lowell costs \$[\d.]+ more \([\d.]+%\) than Conrad instead\. Keep or release\?/.test(d.words.detail),
    { dn: d.decision_needed, words: d.words });
  ok('  and the words never say he is replaced or released', !/instead of Lowell|released\b(?! unless)/.test(d.words.headline + ' ' + d.words.detail), d.words);

  const staffed = await run('9:00am-12:00pm');
  eq('a staffed day where releasing him would save >7%: still ENOUGH, Lowell stays', [staffed.d.state, staffed.d.mode], ['ENOUGH', null]);
  ok('  and the question is asked', staffed.d.decision_needed && /Keep or release\?/.test(staffed.d.words.detail), staffed.d.words);
  await syncStaffingObligations(staffed.db, staffed.d);
  const card = staffed.raw.prepare(`SELECT summary, urgency FROM operator_obligations WHERE type = 'DAY_STAFFING' AND completed_at IS NULL`).get();
  ok('  on one NORMAL card: STAFFING READY — KEEP OR RELEASE?', card && card.urgency === 'NORMAL' && /KEEP OR RELEASE\?/.test(card.summary), card);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
