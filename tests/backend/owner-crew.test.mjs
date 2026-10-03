/* SAT-CREW — THE OWNER PLANS WITH ALL COMMITTED DRIVERS, AND OWNER OUT BY (2026-09-29).
 *
 * The design flaw: the planner treated the fewest drivers it needed as the most it would use. Three
 * drivers said YES, the cheapest plan needed fewer, and the rest got no work and disappeared from the
 * day — even when the owner wanted them there so the day finished earlier.
 *
 * The owner's crew for a day is stored as the day's planning intent (operator_settings
 * `crew_intent:<date>`, no migration): DEFAULT (cheapest, today's behaviour), USE_ALL (every committed
 * driver gets work), include / exclude one driver; and OWNER OUT BY, the time the owner's barn work
 * (every load and reload, loading time included) should be finished.
 *
 * The matrix, each failing on the code before this change where it applies:
 *   1. minimum needed < 3, three committed, USE ALL -> all three get work, no collapse
 *   2. hard driver windows bind (and a driver whose hours cannot reach any delivery is named)
 *   3. customer windows bind (and a driver who cannot keep any promise is named)
 *   4. pins survive (a pinned driver cannot be left out)
 *   5. confirmed drivers are not replaced (exclusion is the owner's, staffing keeps the whole crew)
 *   6. route repair respects the owner's crew (REVIEW REPAIR does not drop a selected driver)
 *   7. truck capacity binds (and a truck too small for everything is named)
 *   8. a selected driver who cannot be used gets an explicit reason (fewer deliveries than drivers)
 *   9. OWNER OUT BY: the projected owner-out time is computed; a late reload is avoided when a
 *      feasible plan exists and flagged, with a reason, when none does
 *
 * Memory tier: the real schema, the real planner, the real plan / crew-intent / approval endpoints,
 * in-process. Invented ZZ fixtures only.
 *
 *   node tests/backend/owner-crew.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 900)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
const tick = (min = 1) => setClock(new RealDate(Date.now() + min * 60000).toISOString());
globalThis.Date = FakeDate;

const HM = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(t); return Number(m[1]) * 60 + Number(m[2]); };
const clockMin = (t) => { const m = /^(\d+):(\d+) (AM|PM)$/.exec(t || ''); return m ? (Number(m[1]) % 12 + (m[3] === 'PM' ? 12 : 0)) * 60 + Number(m[2]) : null; };

let seq = 0;
function world(date) {
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();
  ins(raw, 'standards_revisions', { id: 'std_oc', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-oc-admin-' + Math.random().toString(36).slice(2) };
  const MODS = {
    '/api/operator/plan': '../../functions/api/operator/plan.js',
    '/api/operator/crew-intent': '../../functions/api/operator/crew-intent.js',
    '/api/operator/trucks': '../../functions/api/operator/trucks.js',
    '/api/operator/drivers': '../../functions/api/operator/drivers.js',
    '/api/operator/orders': '../../functions/api/operator/orders.js',
    '/api/operator/availability': '../../functions/api/operator/availability.js'
  };
  const call = async (path, { body = null, method = null } = {}) => {
    let mod;
    try { mod = await import(MODS[path.split('?')[0]]); } catch { return { status: 404, data: null, missing: true }; }
    const m = method || (body ? 'POST' : 'GET');
    const fn = mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()];
    const bg = [];
    const res = await fn({ request: new Request('https://hsf.test' + path, { method: m,
        headers: { Authorization: 'Bearer ' + ENV.HSF_OPERATOR_TOKEN, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined }),
      env: ENV, params: {}, waitUntil: (pr) => bg.push(pr) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    await Promise.allSettled(bg);
    return { status: res.status, data: j && j.data !== undefined ? j.data : j, error: j && j.error };
  };
  /* The owner's crew, through the endpoint. On code that has no endpoint, the same row is written
     directly, so the suite shows what the planner then does with it (it ignored it). */
  const setCrew = async (intent) => {
    const r = await call('/api/operator/crew-intent', { body: { date, ...intent } });
    if (r.missing) {
      raw.prepare(`INSERT OR REPLACE INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'test')`)
        .run('crew_intent:' + date, JSON.stringify({ mode: 'DEFAULT', include: [], exclude: [], owner_out_by: null, all_done_by: null, ...intent }), new Date().toISOString());
      return { status: 200, data: null };
    }
    return r;
  };
  const driver = (name, je, av = {}) => {
    const id = 'drv_oc' + (++seq);
    ins(raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, preferred_group: 1,
      role: 'DRIVER', created_at: TS, updated_at: TS });
    ins(raw, 'trucks', { id: 'trk_oc' + seq, driver_id: id, name: name + ' truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0, model_planning_je: je, make: 'Ford', model: 'F-150', created_at: TS, updated_at: TS });
    ins(raw, 'driver_availability', { id: 'av_oc' + (++seq), driver_id: id, delivery_date: date, response: 'YES',
      end_is_hard: 0, created_at: TS, updated_at: TS, ...av });
    return id;
  };
  const juniors = (n, window = '8:00am-6:00pm') => {
    const ids = [];
    for (let i = 0; i < n; i++) {
      const id = 'ord_oc' + (++seq);
      ins(raw, 'orders', { id, canonical_key: 'koc' + seq, customer_name: 'ZZ Patron ' + seq, phone: '(555) 010-01' + String(10 + (seq % 80)),
        address: (100 + seq * 7) + ' Invented Fixture Rd, Ball Ground, GA', package: 'JUNIOR', service: 'STACKED',
        order_status: 'ACKNOWLEDGED', requested_date: date, time_window: window, time_commitment: window, amount_due_cents: 29500,
        created_at: TS, updated_at: TS, data_mode: 'PRODUCTION' });
      ins(raw, 'order_items', { id: 'oi_oc' + seq, order_id: id, seq: 1, package: 'JUNIOR', quantity: 1, created_at: TS, updated_at: TS });
      ids.push(id);
    }
    return ids;
  };
  const plan = async () => {
    const r = await call('/api/operator/plan?date=' + date);
    const env = r.data || {};
    const p = env.plan || {};
    const used = (p.assignments || []).filter((a) => (a.stops || []).length).map((a) => a.driver_id);
    return { env, p, used, crew: env.crew || null, status: r.status };
  };
  return { raw, db, ENV, call, setCrew, driver, juniors, plan, TS };
}
const lastDep = (a) => Math.max(clockMin(a.finishes) || 0, ...(a.stops || []).map((s) => s.planned_departure_min || 0));

try { await main(); }
catch (e) { failures += 1; console.log('FAIL the suite threw: ' + ((e && e.stack) || e)); }
finally { globalThis.Date = RealDate; }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);

async function main() {
  setClock('2031-05-15T21:00:00.000Z');                  // the Thursday before, 5 PM in Georgia

  /* ===================================================================================== 1 */
  console.log('\n==== 1. three committed, the cheapest plan needs fewer, the owner says USE ALL COMMITTED ====');
  {
    const D = '2031-05-17';
    const w = world(D);
    const A = w.driver('ZZ Arlo Pinewood', 2.5), B = w.driver('ZZ Bram Oakhurst', 2.5), C = w.driver('ZZ Cole Ashgrove', 2.5);
    w.juniors(4);
    const before = await w.plan();
    ok('the cheapest plan (DEFAULT) uses fewer than the three committed drivers — the flaw, as it was', before.used.length < 3, before.used);
    const hashBefore = before.env.input_hash;
    const set = await w.setCrew({ mode: 'USE_ALL' });
    ok('USE ALL COMMITTED is stored', set.status === 200, set);
    const after = await w.plan();
    eq('USE ALL: every committed driver has work — no collapse to the cheapest crew', after.used.slice().sort(), [A, B, C].sort());
    ok('  and the plan still keeps every promise (feasible, nobody left over)', !!(after.p.objective && after.p.objective.feasible) && !(after.p.unassigned || []).length, after.p.objective);
    eq('  no violations', (after.p.violations || []).length, 0);
    ok('the input hash moved, so a plan read before the choice cannot be approved after it', !!after.env.input_hash && after.env.input_hash !== hashBefore, [hashBefore, after.env.input_hash]);
    const c = after.crew || {};
    eq('the screen gets MINIMUM NEEDED from the cheapest plan', c.minimum_needed, before.used.length);
    eq('  and OWNER SELECTED: 3', c.owner_selected, 3);
    ok('  and says what the extra drivers buy and cost, in words', !!(c.comparison && /extra driver/.test(c.comparison.says || '') && Number.isFinite(c.comparison.extra_cents)),
      c.comparison);
    ok('  finishing earlier than the cheapest plan', !!(c.comparison && c.comparison.done_earlier_minutes > 0), c.comparison);
    ok('  and the projected owner-out time is always there', !!(c.owner_out && c.owner_out.projected_at), c.owner_out);
    eq('back to DEFAULT: the cheapest plan again', (await w.setCrew({ mode: 'DEFAULT' })).status, 200);
    const back = await w.plan();
    eq('  same drivers as before the choice', back.used.slice().sort(), before.used.slice().sort());
    eq('  and the same input hash (the default leaves no row)', back.env.input_hash, hashBefore);
    /* include one by one */
    await w.setCrew({ mode: 'DEFAULT', include: [C] });
    const inc = await w.plan();
    ok('INCLUDE Cole alone: Cole has work', inc.used.includes(C), inc.used);
  }

  /* ===================================================================================== 2 */
  console.log('\n==== 2. hard driver windows bind ====');
  {
    const D = '2031-05-24';
    const w = world(D);
    const A = w.driver('ZZ Dex Larchmont', 2.5, { requested_start: '08:00', estimated_end: '12:00', end_is_hard: 1, end_basis: 'STATED' });
    const B = w.driver('ZZ Eli Rowanby', 2.5);
    const C = w.driver('ZZ Finn Sprucedale', 2.5, { requested_start: '08:00', estimated_end: '08:40', end_is_hard: 1, end_basis: 'STATED' });
    w.juniors(4);
    await w.setCrew({ mode: 'USE_ALL' });
    const r = await w.plan();
    const a = (r.p.assignments || []).find((x) => x.driver_id === A);
    ok('Dex (must be done by 12:00) is used and finishes by 12:00', !!a && lastDep(a) <= HM('12:00'), a && a.finishes);
    ok('Finn (done by 8:40) gets no work — no delivery fits inside 8:00–8:40', !r.used.includes(C), r.used);
    const idle = ((r.crew && r.crew.idle) || []).find((x) => x.driver_id === C);
    eq('  and is named with the reason: his hours', idle && idle.reason, 'DRIVER_AVAILABILITY');
    ok('  in words Lyle reads', !!(idle && /Finn Sprucedale has no work/.test(idle.says)), idle);
    ok('the others still keep every promise', !!(r.p.objective && r.p.objective.feasible), r.p.objective);
    ok('  and B is used too', r.used.includes(B), r.used);
  }

  /* ===================================================================================== 3 */
  console.log('\n==== 3. customer windows bind ====');
  {
    const D = '2031-05-31';
    const w = world(D);
    const A = w.driver('ZZ Gus Hollowell', 3.0), B = w.driver('ZZ Hal Quarrington', 3.0);
    const C = w.driver('ZZ Ike Tamsworth', 3.0, { requested_start: '12:30' });
    w.juniors(4, '8:00am-12:00pm');
    await w.setCrew({ mode: 'USE_ALL' });
    const r = await w.plan();
    const stops = (r.p.assignments || []).flatMap((a) => a.stops || []);
    ok('every delivery arrives and finishes inside 8:00–12:00', stops.length === 4 && stops.every((s) => s.planned_arrival_min >= HM('08:00') && s.planned_departure_min <= HM('12:00')),
      stops.map((s) => [s.planned_arrival_min, s.planned_departure_min]));
    ok('Ike (starts 12:30) gets no work', !r.used.includes(C), r.used);
    const idle = ((r.crew && r.crew.idle) || []).find((x) => x.driver_id === C);
    eq('  and the reason is the customers’ promised times', idle && idle.reason, 'CUSTOMER_WINDOW');
    eq('  A and B carry the day', r.used.slice().sort(), [A, B].sort());
  }

  /* ===================================================================================== 4 */
  console.log('\n==== 4. pins survive ====');
  {
    const D = '2031-06-07';
    const w = world(D);
    const A = w.driver('ZZ Jory Wexcombe', 2.5), B = w.driver('ZZ Kit Brambleton', 2.5), C = w.driver('ZZ Lew Fernsby', 2.5);
    const O = w.juniors(4);
    ins(w.raw, 'route_order_pins', { id: 'pin_oc1', delivery_date: D, order_id: O[3], kind: 'DRIVER', target_driver_id: C,
      created_by: 'test', created_at: w.TS });
    await w.setCrew({ mode: 'USE_ALL' });
    const r = await w.plan();
    const holder = (r.p.assignments || []).find((a) => (a.stops || []).some((s) => s.order_id === O[3]));
    eq('the pinned delivery stays with the driver Lyle pinned it to', holder && holder.driver_id, C);
    eq('  and all three committed drivers have work', r.used.slice().sort(), [A, B, C].sort());
    const refuse = await w.call('/api/operator/crew-intent', { body: { date: D, mode: 'USE_ALL', exclude: [C] } });
    ok('leaving out a driver with a pinned delivery is refused, with his name', refuse.status === 409 && /pinned/.test(JSON.stringify(refuse.error || '')), refuse);
    /* even a stored exclusion (written before the pin) never overrides the pin */
    w.raw.prepare(`INSERT OR REPLACE INTO operator_settings (key, value_json, updated_at, updated_by) VALUES (?, ?, ?, 'test')`)
      .run('crew_intent:' + D, JSON.stringify({ mode: 'USE_ALL', include: [], exclude: [C], owner_out_by: null }), w.TS);
    const r2 = await w.plan();
    ok('a stored exclusion does not beat the pin: Lew keeps the pinned delivery', ((r2.p.assignments || []).find((a) => a.driver_id === C) || { stops: [] })
      .stops.some((s) => s.order_id === O[3]), r2.used);
    ok('  and the screen says why he stayed', ((r2.crew && r2.crew.idle) || []).some((x) => x.driver_id === C && x.reason === 'PINNED_WORK'), r2.crew && r2.crew.idle);
  }

  /* ===================================================================================== 5 */
  console.log('\n==== 5. confirmed drivers are not replaced ====');
  {
    const D = '2031-06-14';
    const w = world(D);
    const A = w.driver('ZZ Moss Ferrington', 2.5), B = w.driver('ZZ Ned Harrowgate', 2.5), C = w.driver('ZZ Oz Whitlock', 2.5);
    w.juniors(4);
    await w.setCrew({ mode: 'USE_ALL', exclude: [C] });
    const r = await w.plan();
    eq('USE ALL except Oz: Arlo and Bram both work, Oz is out by the owner’s choice only', r.used.slice().sort(), [A, B].sort());
    ok('  and the screen lists Oz as left out, not missing', ((r.crew && r.crew.excluded) || []).some((x) => x.driver_id === C), r.crew && r.crew.excluded);
    await w.setCrew({ mode: 'USE_ALL' });
    const { staffingDecision } = await import('../../functions/_lib/staffing-decision.mjs');
    const s = await staffingDecision(w.db, { HSF_TEST_CONTROLS: '1' }, D, { syntheticRoad: true });
    eq('staffing: all three stay confirmed', s.confirmed, 3);
    ok('  and each confirmed driver has his own work in the crew plan (outreach tells all three)',
      [A, B, C].every((id) => s.crew_work && s.crew_work[id] && s.crew_work[id].paid_minutes > 0), s.crew_work);
    ok('  nobody is replaced or released', !s.replaces || !s.replaces.length, s.replaces);
  }

  /* ===================================================================================== 6 */
  console.log('\n==== 6. route repair respects the owner’s crew ====');
  {
    setClock('2031-06-19T21:00:00.000Z');
    const D = '2031-06-21';
    const w = world(D);
    const DRV = [];
    for (const [name, ph] of [['ZZ Pell Saddlecombe', '61'], ['ZZ Quin Draybrook', '62'], ['ZZ Rolf Ambergate', '63']]) {
      const r = await w.call('/api/operator/drivers', { body: { display_name: name, phone: '(555) 010-01' + ph, training_status: 'READY', driver_tier: 1, issue_device: true } });
      const id = r.data && r.data.driver_id;
      await giveTruck((p, o = {}) => w.call(p, { body: o.body || null, method: o.method || null }), id, { capacity_juniors: 2.5 });
      await w.call('/api/operator/availability', { body: { date: D, driver_id: id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
      DRV.push(id);
    }
    for (let i = 0; i < 4; i++) {
      await w.call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'oc-r' + i, customer_name: 'ZZ Sentday Patron ' + i,
        phone: '(555) 010-01' + (70 + i), address: (301 + i * 13) + ' Invented Crewline Rd, Cumming', service: 'STACKED',
        requested_date: D, time_window: '8:00am-6:00pm', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    }
    const helper = (p, o = {}) => w.call(p, { body: o.body || null, method: o.method || null });
    const sentDrivers = () => w.raw.prepare(`SELECT DISTINCT r.driver_id FROM routes r JOIN route_stops s ON s.route_id = r.id
      WHERE r.route_date = ? AND r.status = 'APPROVED' AND s.status != 'CANCELED'`).all(D).map((x) => x.driver_id).sort();
    const ap = await approveDay(helper, D);
    ok('setup: the cheapest day is sent', ap.ok, ap.data && (ap.data.error || ap.data));
    const sent0 = sentDrivers();
    ok('setup: the sent day leaves at least one committed driver home', sent0.length < 3, sent0);
    tick(2);
    const set = await w.setCrew({ mode: 'USE_ALL' });
    ok('the owner selects all committed on the sent day', set.status === 200, set);
    const run = w.raw.prepare(`SELECT verdict FROM repair_attempts WHERE delivery_date = ? AND trigger_kind = 'CREW_CHANGED' AND verdict != 'COALESCED' ORDER BY started_at DESC LIMIT 1`).get(D);
    eq('the change is worked out and WAITS for Lyle (REVIEW REPAIR), nothing moves by itself', run && run.verdict, 'NEEDS_APPROVAL');
    eq('  the sent routes are untouched', sentDrivers(), sent0);
    tick(2);
    const rp = await w.call('/api/operator/plan?date=' + D + '&replan=1');
    const used = (((rp.data || {}).plan || {}).assignments || []).filter((a) => (a.stops || []).length).map((a) => a.driver_id).sort();
    eq('REVIEW REPAIR gives every selected driver work', used, DRV.slice().sort());
    tick(2);
    const post = await w.call('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: rp.data.plan_id,
      server_plan_token: rp.data.server_plan_token, input_hash: rp.data.input_hash, plan_fingerprint: rp.data.plan_fingerprint,
      source: 'REPAIR', idempotency_key: 'oc-review-1', assignments: rp.data.plan.assignments } });
    ok('Lyle sends it', post.status === 200, post.error || post.data);
    eq('  the sent day now has all three', sentDrivers(), DRV.slice().sort());
    tick(2);
    const again = await w.call('/api/operator/plan?date=' + D + '&replan=1');
    const used2 = (((again.data || {}).plan || {}).assignments || []).filter((a) => (a.stops || []).length).map((a) => a.driver_id).sort();
    ok('a later repair of that day does not drop a selected driver', used2.length === 0 || JSON.stringify(used2) === JSON.stringify(DRV.slice().sort()),
      { used2, source: again.data && again.data.source });
    const sentView = await w.call('/api/operator/plan?date=' + D);
    ok('the sent day carries the crew too (MINIMUM NEEDED / OWNER SELECTED on the same control)', !!(sentView.data && sentView.data.crew && sentView.data.crew.owner_selected === 3),
      sentView.data && sentView.data.crew);
    setClock('2031-05-15T21:00:00.000Z');
  }

  /* ===================================================================================== 7 */
  console.log('\n==== 7. truck capacity binds ====');
  {
    const D = '2031-06-28';
    const w = world(D);
    const A = w.driver('ZZ Sid Cobblestone', 2.5), B = w.driver('ZZ Tad Wickerfield', 2.5);
    const C = w.driver('ZZ Ugo Plumbridge', 0.5);
    w.juniors(4);
    await w.setCrew({ mode: 'USE_ALL' });
    const r = await w.plan();
    const loads = (r.p.assignments || []).flatMap((a) => (a.load_segments || []).map((s) => [s.capacity_used, a.capacity_juniors]));
    ok('no load is over its truck', loads.length && loads.every(([u, c]) => u <= c + 1e-9), loads);
    ok('Ugo (a half-Junior truck) gets no Junior', !r.used.includes(C), r.used);
    eq('  and the reason is his truck', (((r.crew && r.crew.idle) || []).find((x) => x.driver_id === C) || {}).reason, 'TRUCK_TOO_SMALL');
    eq('  A and B carry the day', r.used.slice().sort(), [A, B].sort());
  }

  /* ===================================================================================== 8 */
  console.log('\n==== 8. a selected driver who cannot be used is named ====');
  {
    const D = '2031-07-05';
    const w = world(D);
    const A = w.driver('ZZ Vic Heathcote', 2.5), B = w.driver('ZZ Wes Marlowby', 2.5), C = w.driver('ZZ Yan Oakhampton', 2.5);
    w.juniors(2);
    await w.setCrew({ mode: 'USE_ALL' });
    const r = await w.plan();
    eq('two deliveries, three selected: two drivers work', r.used.length, 2);
    const idle = (r.crew && r.crew.idle) || [];
    eq('  the third is named, with the reason', idle.map((x) => x.reason), ['NO_DELIVERIES_LEFT']);
    ok('  in words', idle.length === 1 && /fewer deliveries than selected drivers/.test(idle[0].says), idle);
    ok('  nobody is left undelivered for it', !(r.p.unassigned || []).length, r.p.unassigned);
  }

  /* ===================================================================================== 9 */
  console.log('\n==== 9. OWNER OUT BY ====');
  {
    const D = '2031-07-12';
    const w = world(D);
    const A = w.driver('ZZ Zeb Kettlewell', 2.5), B = w.driver('ZZ Abe Norrington', 2.5);
    w.juniors(4);
    const base = await w.plan();
    const reload = (base.p.assignments || []).flatMap((a) => (a.load_segments || []).filter((s) => s.is_reload));
    ok('setup: the cheapest plan reloads (one driver, two loads)', reload.length >= 1, base.used);
    ok('the projected owner-out time is computed on every plan', !!(base.p.owner && base.p.owner.out_at), base.p.owner);
    /* The owner loads the morning; a reload is the driver's own (owner, 2026-10-03). */
    const lastLoadEnd = Math.max(...(base.p.assignments || []).flatMap((a) => (a.load_segments || []).filter((s) => !s.is_reload).map((s) => clockMin(s.leaves_barn) || 0)));
    eq('  and it is when the last first load finishes loading (reloads are the drivers\' own)', base.p.owner && base.p.owner.out_min, lastLoadEnd);
    const deadline = base.p.owner.out_min;
    const by = String(Math.floor(deadline / 60)).padStart(2, '0') + ':' + String(deadline % 60).padStart(2, '0');
    await w.setCrew({ mode: 'DEFAULT', owner_out_by: by });
    const r = await w.plan();
    ok('OWNER OUT BY ' + by + ': the plan finishes the morning loading by then (a reload does not hold him)',
      !!(r.p.owner && r.p.owner.out_min <= deadline && !r.p.owner.late_loads.length), r.p.owner);
    eq('  met', r.crew && r.crew.owner_out && r.crew.owner_out.met, true);
    ok('  without dropping anyone or breaking a promise', !!(r.p.objective && r.p.objective.feasible) && !(r.p.unassigned || []).length, r.p.objective);
    ok('  and the comparison says what meeting it costs', !!(r.crew && r.crew.comparison && Number.isFinite(r.crew.comparison.extra_cents)), r.crew && r.crew.comparison);

    await w.setCrew({ mode: 'DEFAULT', owner_out_by: '08:05' });
    const x = await w.plan();
    ok('OWNER OUT BY 8:05 cannot be met: every late load is flagged', !!(x.crew && x.crew.owner_out.met === false && x.crew.owner_out.late_loads.length), x.crew && x.crew.owner_out);
    ok('  each with a named reason and words', (x.crew.owner_out.late_loads || []).every((l) => l.kind && l.says && l.driver_name && l.loading_ends), x.crew.owner_out.late_loads);
    ok('  a warning Lyle reads', (x.crew.warnings || []).some((s) => /OWNER OUT BY 8:05 AM is not met/.test(s)), x.crew.warnings);
    ok('  and still nobody is dropped for it', !(x.p.unassigned || []).length && !!x.p.objective.feasible, x.p.unassigned);

    /* one truck, a reload it cannot avoid: the reason is capacity */
    const D2 = '2031-07-19';
    const w2 = world(D2);
    w2.driver('ZZ Bo Lindenfield', 2.5);
    w2.juniors(4);
    const p0 = await w2.plan();
    const end1 = (((p0.p.assignments || [])[0] || {}).load_segments || [])[0];
    const dl = clockMin(end1 && end1.leaves_barn) + 5;
    await w2.setCrew({ mode: 'DEFAULT', owner_out_by: String(Math.floor(dl / 60)).padStart(2, '0') + ':' + String(dl % 60).padStart(2, '0') });
    const p1 = await w2.plan();
    const ll = ((p1.crew && p1.crew.owner_out.late_loads) || [])[0];
    ok('one 2.5 truck, four Juniors: the reload after the deadline is the driver\'s, never a late owner load', !ll && p1.crew.owner_out.met === true, p1.crew && p1.crew.owner_out);
    ok('  and the reload is still on the plan', (((p1.p.assignments || [])[0] || {}).load_segments || []).some((s) => s.is_reload), p1.p.assignments);

    /* the owner compares crews: a committed driver home and the deadline missed -> USE ALL is tried */
    const D3 = '2031-07-26';
    const w3 = world(D3);
    w3.driver('ZZ Cy Pemberly', 2.5); w3.driver('ZZ Dov Rushmere', 2.5); w3.driver('ZZ Ely Stanwick', 2.5);
    w3.juniors(4);
    await w3.setCrew({ mode: 'DEFAULT', owner_out_by: '08:05' });
    const p3 = await w3.plan();
    ok('a missed deadline with a committed driver home: USE ALL COMMITTED is priced beside it',
      !!(p3.crew && p3.crew.alternative && p3.crew.alternative.mode === 'USE_ALL' && p3.crew.alternative.owner_out_at),
      p3.crew && { alt: p3.crew.alternative, used: p3.used });
  }
}
