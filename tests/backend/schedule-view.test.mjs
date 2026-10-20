/* THE SCHEDULE TAB'S DATA (schedule-tab-1, owner 2026-10-18).
 *
 * Owner: "make a live updated and clear schedule for the operator to look at in the app that has its own tab."
 * GET /api/operator/schedule runs here against the real schema in memory and is held to what Lyle reads:
 *
 *   a SENT day: each driver, his barn time as approved, his stops in driving order with town, wood, amount
 *     (the accepted long-distance fee included), the promise, the planned arrival, and today where each stop
 *     stands (done / on the way / to go) from his own app events;
 *   a NOT SENT day: the orders booked for it and who said YES, with hours;
 *   an empty day says "Nothing booked";
 *   drivers who said YES and have no stops are "Free, not used";
 *   a canceled or archived order, a canceled stop, a route left empty, practice and test rows never appear;
 *   and it writes nothing: not one row changes in the database while it answers.
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestGet as scheduleGet } from '../../functions/api/operator/schedule.js';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { townOf, moneyWords } from '../../functions/_lib/schedule-view.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TS = '2026-10-01T16:00:00.000Z';
const ADMIN = 'test-admin';
const TODAY = businessToday(), D1 = addDays(TODAY, 1), D2 = addDays(TODAY, 2), D3 = addDays(TODAY, 3);
const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN };
const get = async (path, token = ADMIN) => {
  const res = await scheduleGet({ request: new Request('https://hsf.test' + path,
    { headers: token ? { Authorization: 'Bearer ' + token } : {} }), env, params: {}, waitUntil: () => {} });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: (j && (j.data || j)) || null };
};

ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
for (const [id, name, phone] of [['drv_a', 'Ana Sched', '(555) 010-0001'], ['drv_b', 'Ben Sched', '(555) 010-0002'],
  ['drv_c', 'Cal Free', '(555) 010-0003'], ['drv_d', 'Dee Tomorrow', '(555) 010-0004'], ['drv_e', 'Eli Empty', '(555) 010-0005'],
  ['drv_p', 'Pat Practice', '(555) 010-0006']]) {
  ins(raw, 'drivers', { id, display_name: name, phone, active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
}
const route = (id, driver, date, barn, extra = {}) => ins(raw, 'routes', { id, route_date: date, driver_id: driver, status: 'APPROVED',
  data_mode: 'PRODUCTION', version: 2, approved_at: TS, created_at: TS, updated_at: TS,
  planned_schedule_json: barn ? JSON.stringify({ frozen_at: TS, route_version: 2, starts_at_barn: barn }) : null, ...extra });
const order = (id, name, extra = {}) => ins(raw, 'orders', { id, canonical_key: id, customer_name: name, phone: '(555) 011-0' + id.slice(-3),
  address: id.slice(-3) + ' Invented Rd, Cumming, GA 30040', package: 'JUNIOR', service: 'STACKED', amount_due_cents: 29500,
  requested_date: TODAY, order_status: 'ASSIGNED', created_at: TS, updated_at: TS, ...extra });
const stop = (id, rte, ord, seq, extra = {}) => ins(raw, 'route_stops', { id, route_id: rte, order_id: ord, stop_sequence: seq,
  status: 'PENDING', standards_rev: 1, load_index: 1, version: 1, created_at: TS, updated_at: TS, ...extra });
const avail = (driver, date, start = null, extra = {}) => ins(raw, 'driver_availability', { id: 'av_' + driver + date, driver_id: driver,
  delivery_date: date, response: 'YES', requested_start: start, created_at: TS, updated_at: TS, ...extra });
const snap = (o) => JSON.stringify({ items_summary: '1× Junior', service: 'STACKED', ...o });

/* TODAY, SENT. Ana: three stops, the first done, the second the one she is driving to; a fee order on her route. */
route('rte_a', 'drv_a', TODAY, '6:45 AM');
order('ord_101', 'ZZ One', { time_commitment: '8:00am-10:00am', address: '101 Invented Rd, Cumming, GA 30040' });
order('ord_102', 'ZZ Two Fee', { address: '102 Far Rd, Dawsonville, GA 30534', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 4000 });
order('ord_103', 'ZZ Three', { time_window: 'AFTERNOON', address: '103 Invented Rd, Gainesville, GA 30501' });
order('ord_104', 'ZZ Canceled Order', { order_status: 'CANCELED' });
stop('stp_a1', 'rte_a', 'ord_101', 1, { status: 'COMPLETE', finalized_amount_cents: 29500, planned_arrival_min: 8 * 60 + 5,
  operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
stop('stp_a2', 'rte_a', 'ord_102', 2, { finalized_amount_cents: 33500, planned_arrival_min: 9 * 60 + 10,
  operational_snapshot_json: snap({ amount_due_cents: 33500 }) });
stop('stp_a4', 'rte_a', 'ord_104', 3, { finalized_amount_cents: 29500, operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
stop('stp_a3', 'rte_a', 'ord_103', 4, { finalized_amount_cents: 29500, planned_arrival_min: 10 * 60 + 30,
  operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
ins(raw, 'route_departures', { id: 'dep_a', route_id: 'rte_a', driver_id: 'drv_a', delivery_date: TODAY, departed_at: ago(90), created_at: TS, updated_at: TS });
ins(raw, 'completion_events', { event_id: 'ev_a1', route_stop_id: 'stp_a1', event_type: 'COMPLETE', client_created_at: ago(40), server_received_at: ago(40) });
/* Ben: no frozen barn time, so the start of the hours he gave; one stop, canceled stop beside it. */
route('rte_b', 'drv_b', TODAY, null);
order('ord_105', 'ZZ Five');
order('ord_106', 'ZZ Six Stop Canceled');
stop('stp_b1', 'rte_b', 'ord_105', 1, { finalized_amount_cents: 29500, operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
stop('stp_b2', 'rte_b', 'ord_106', 2, { status: 'CANCELED', finalized_amount_cents: 29500, operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
avail('drv_b', TODAY, '07:30');
/* Eli: a route that was sent and is now empty (its one stop canceled). Never drawn. */
route('rte_e', 'drv_e', TODAY, '7:00 AM');
order('ord_107', 'ZZ Seven Gone', { order_status: 'CANCELED' });
stop('stp_e1', 'rte_e', 'ord_107', 1, { status: 'CANCELED', operational_snapshot_json: snap({}) });
/* Cal said yes today and has nothing. */
avail('drv_c', TODAY, '08:00');
/* An order booked for today that is on no sent route. */
order('ord_108', 'ZZ Left Off');
/* Practice: a practice route and a test route on the same day. */
ins(raw, 'practice_sessions', { id: 'prs_1', started_at: TS });
order('ord_199', 'ZZ Practice Customer', { practice_session_id: 'prs_1', data_mode: 'PRACTICE' });
route('rte_p', 'drv_p', TODAY, '6:00 AM', { practice_session_id: 'prs_1' });
stop('stp_p1', 'rte_p', 'ord_199', 1, { finalized_amount_cents: 29500, operational_snapshot_json: snap({ amount_due_cents: 29500 }) });
order('ord_198', 'ZZ Test Customer', { data_mode: 'TEST' });

/* TOMORROW, NOT SENT: two orders (one with the fee, one with a preferred driver), a canceled and an archived one. */
order('ord_201', 'ZZ Tomorrow Fee', { requested_date: D1, order_status: 'NEW', distance_state: 'FEE_ACCEPTED', distance_fee_cents: 2500,
  address: '201 Long Rd, Jasper, GA 30143', time_window: 'MORNING' });
order('ord_202', 'ZZ Tomorrow Pinned', { requested_date: null, planned_date: D1, order_status: 'ACKNOWLEDGED', preferred_driver_id: 'drv_d',
  package: 'SENIOR', amount_due_cents: 59000 });
order('ord_203', 'ZZ Tomorrow Canceled', { requested_date: D1, order_status: 'CANCELED' });
order('ord_204', 'ZZ Tomorrow Archived', { requested_date: D1, archived_at: TS });
/* A fee that was NOT accepted is not money. */
order('ord_205', 'ZZ Tomorrow Fee Pending', { requested_date: D1, order_status: 'NEW', distance_state: 'FEE_QUOTED', distance_fee_cents: 3000 });
avail('drv_d', D1, '08:00');
avail('drv_c', D1, null, { response: 'NO' });

/* D2: nothing. D3: only a canceled order. */
order('ord_301', 'ZZ D3 Canceled', { requested_date: D3, order_status: 'CANCELED' });

const changesBefore = Number(raw.prepare('SELECT total_changes() AS n').get().n);

console.log('\n== four days ==');
const r = await get('/api/operator/schedule?days=4');
eq('it answers', r.status, 200);
const S = (r.data && r.data.schedule) || [];
eq('from the business today, four days', [r.data && r.data.from, S.map((d) => d.date)], [TODAY, [TODAY, D1, D2, D3]]);
eq('each day says which of three things is true', S.map((d) => d.state), ['SENT', 'NOT_SENT', 'NOTHING', 'NOTHING']);
eq('  in words', S.map((d) => d.state_words), ['Sent to drivers', 'Not sent yet', 'Nothing booked', 'Nothing booked']);
eq('today is marked', S.map((d) => d.is_today), [true, false, false, false]);
eq('it says how often to ask again', r.data && r.data.refresh_seconds, 60);

console.log('\n== a sent day ==');
const T = S[0] || {};
eq('the drivers with stops, the empty route and the practice route left off', (T.drivers || []).map((d) => d.driver_name), ['Ana Sched', 'Ben Sched']);
const A = (T.drivers || [])[0] || {}, B = (T.drivers || [])[1] || {};
eq('Ana\'s barn time is the approved one', A.barn_time, '6:45 AM');
eq('Ben has no frozen barn time: the start of the hours he gave', B.barn_time, '7:30 AM');
eq('the driver\'s phone is there to call', A.driver_phone, '(555) 010-0001');
eq('Ana\'s stops in driving order, the canceled order left off', (A.stops || []).map((s) => [s.number, s.customer_name]),
  [[1, 'ZZ One'], [2, 'ZZ Two Fee'], [3, 'ZZ Three']]);
eq('  where each stands, live: done, on the way, to go', (A.stops || []).map((s) => s.status), ['DONE', 'ON_THE_WAY', 'TO_GO']);
eq('  in words', (A.stops || []).map((s) => s.status_words), ['Done', 'On the way', 'To go']);
eq('  the town from the address', (A.stops || []).map((s) => s.town), ['Cumming', 'Dawsonville', 'Gainesville']);
eq('  the amount, with the accepted fee inside it', (A.stops || []).map((s) => s.amount_words), ['$295', '$335', '$295']);
eq('  and the fee said', ((A.stops || [])[1] || {}).fee_words, 'includes $40 long-distance fee');
eq('  the promise', (A.stops || []).map((s) => s.promise), ['8:00am-10:00am', null, 'Afternoon']);
eq('  the planned arrival', (A.stops || []).map((s) => s.planned_arrival), ['8:05 AM', '9:10 AM', '10:30 AM']);
eq('  the wood', ((A.stops || [])[0] || {}).package_words, '1× Junior');
ok('  the order id, so a tap opens the order', (A.stops || []).every((s) => /^ord_/.test(s.order_id)), A.stops);
eq('  how many are done', A.done, 1);
ok('  and what she is doing now, in NOW\'s words', /On the way to stop 2/.test(A.now_words || ''), A.now_words);
eq('Ben: one stop, the canceled stop left off', (B.stops || []).map((s) => s.customer_name), ['ZZ Five']);
eq('the day: four deliveries, $1,220 expected (fee included)', [T.deliveries, T.money_cents, T.money_words], [4, 122000, '$1,220']);
eq('Cal said yes and has no stops: free, not used', (T.free || []).map((d) => [d.driver_name, d.hours]), [['Cal Free', 'from 8:00 AM']]);
eq('an order booked today that is on no sent route is said (a stop taken off a route leaves its order on the day)',
  (T.not_on_route || []).map((o) => o.customer_name), ['ZZ Six Stop Canceled', 'ZZ Left Off']);
const all = JSON.stringify(r.data);
ok('no practice, test, canceled or archived customer anywhere', !/ZZ Practice|ZZ Test|Canceled Order|Seven Gone|Tomorrow Canceled|Tomorrow Archived|D3 Canceled|Eli Empty/.test(all));

console.log('\n== a day not sent yet ==');
const N = S[1] || {};
eq('the orders booked for it', (N.orders || []).map((o) => o.customer_name), ['ZZ Tomorrow Fee', 'ZZ Tomorrow Pinned', 'ZZ Tomorrow Fee Pending']);
const [f1, f2, f3] = N.orders || [];
eq('  the accepted fee is in the amount', [f1 && f1.amount_words, f1 && f1.fee_words], ['$320', 'includes $25 long-distance fee']);
eq('  a fee only quoted is not', [f3 && f3.amount_words, f3 && f3.fee_words], ['$295', null]);
eq('  town, wood and the promise', [f1 && f1.town, f1 && f1.package_words, f1 && f1.promise], ['Jasper', 'Junior, stacked', 'Morning']);
eq('  the driver it is pinned to', [f2 && f2.preferred_driver, f2 && f2.amount_words], ['Dee', '$590']);
eq('who said YES, with hours (a NO is not listed)', (N.said_yes || []).map((d) => [d.driver_name, d.hours]), [['Dee Tomorrow', 'from 8:00 AM']]);
eq('the day: three deliveries, $1,205', [N.deliveries, N.money_words], [3, '$1,205']);
eq('no drivers are drawn for a day not sent', (N.drivers || []).length, 0);

console.log('\n== an empty day ==');
eq('nothing booked, nothing to count', [S[2].deliveries, S[2].money_cents, S[2].orders.length, S[2].drivers.length], [0, 0, 0, 0]);

console.log('\n== read-only ==');
await get('/api/operator/schedule?days=21');
await get('/api/operator/schedule?from=' + D1 + '&days=2');
eq('not one row changed while it answered', Number(raw.prepare('SELECT total_changes() AS n').get().n) - changesBefore, 0);

console.log('\n== the question ==');
{
  const s = await get('/api/operator/schedule');
  eq('seven days by default', ((s.data && s.data.schedule) || []).length, 7);
  const m = await get('/api/operator/schedule?days=60');
  eq('at most 21', ((m.data && m.data.schedule) || []).length, 21);
  const f = await get('/api/operator/schedule?from=' + D1 + '&days=1');
  eq('from another day', ((f.data && f.data.schedule) || []).map((d) => d.date), [D1]);
  eq('a malformed day is refused', (await get('/api/operator/schedule?from=soon')).status, 400);
  eq('a malformed count is refused', (await get('/api/operator/schedule?days=two')).status, 400);
  ok('and it is not open to the world', [401, 403].includes((await get('/api/operator/schedule', null)).status));
}

console.log('\n== room for N more, and what could move (schedule-capacity-1) ==');
{
  /* A WORLD OF ITS OWN: two drivers with known trucks and hours on the weekend day, an over-full weekday, a weekday order
     that could go to the weekend, a day with orders and nobody, and a day with nothing. */
  const w = freshDb();
  const TS2 = '2026-09-01T12:00:00.000Z';
  ins(w.raw, 'standards_revisions', { id: 'std_cap', rev: 1, active: 1, created_at: TS2, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  let seq = 0;
  const drv = (name, cap) => { const id = 'drv_cap' + (++seq);
    ins(w.raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS2, updated_at: TS2 });
    ins(w.raw, 'trucks', { id: 'trk_cap' + seq, driver_id: id, name: 'Truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
      model_planning_je: cap, make: 'Ford', model: 'F-150', created_at: TS2, updated_at: TS2 });
    return id; };
  const yes = (d, date, start, end) => ins(w.raw, 'driver_availability', { id: 'av_' + d + date, driver_id: d, delivery_date: date, response: 'YES',
    requested_start: start, estimated_end: end, end_is_hard: 1, end_basis: 'STATED', created_at: TS2, updated_at: TS2 });
  const ord = (date, name, extra = {}) => { const id = 'ord_cap' + (++seq);
    ins(w.raw, 'orders', { id, canonical_key: 'kc' + id, customer_name: name, address: seq + ' Oak St, Cumming, GA', package: 'JUNIOR',
      service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: date, planned_date: date, amount_due_cents: 29500,
      created_at: '2026-10-0' + Math.min(9, 1 + (seq % 9)) + 'T12:00:00.000Z', updated_at: TS2, data_mode: 'PRODUCTION', revision: 1, pre_cutover: 0, ...extra });
    ins(w.raw, 'order_items', { id: 'oi_cap' + seq, order_id: id, seq: 1, package: extra.package || 'JUNIOR', quantity: 1, created_at: TS2, updated_at: TS2 });
    return id; };
  const days = Array.from({ length: 7 }, (_, i) => addDays(TODAY, i));
  const dowOf = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
  const ahead = days.slice(1);
  const WEEKEND = ahead.find((d) => dowOf(d) === 6) || ahead.find((d) => dowOf(d) === 0);
  const weekdays = ahead.filter((d) => dowOf(d) >= 1 && dowOf(d) <= 5);
  const WK = weekdays[0], OVER = weekdays[1], NOBODY = weekdays[2];
  const a = drv('Ann Cap', 3), b = drv('Bo Cap', 3), c = drv('Cy Cap', 3), d = drv('Di Cap', 3);
  yes(a, WEEKEND, '08:00', '17:00'); yes(b, WEEKEND, '08:00', '17:00');
  ord(WEEKEND, 'ZZ Weekend One'); ord(WEEKEND, 'ZZ Weekend Two');
  yes(c, WK, '08:00', '17:00');
  const movable = ord(WK, 'ZZ Weekday Mover');
  const promised = ord(WK, 'ZZ Weekday Promised', { time_commitment: '9:00am-11:00am', time_window: '9:00am-11:00am' });
  yes(d, OVER, '08:00', '12:00');
  const overIds = ['ZZ Over First', 'ZZ Over Second', 'ZZ Over Third', 'ZZ Over Fourth'].map((n, i) =>
    ord(OVER, n, { created_at: '2026-10-1' + i + 'T12:00:00.000Z' }));
  ord(NOBODY, 'ZZ Nobody Yet');
  const res = await scheduleGet({ request: new Request('https://hsf.test/api/operator/schedule', { headers: { Authorization: 'Bearer ' + ADMIN } }),
    env: { HSF_DB: w.db, HSF_OPERATOR_TOKEN: ADMIN }, params: {}, waitUntil: () => {} });
  const J = await res.json();
  const SV = (J.data || J).schedule || [];
  const at = (date) => SV.find((x) => x.date === date) || {};
  eq('always seven days: today and the next six', SV.map((x) => x.date), days);
  ok('every day says its room, or why not', SV.every((x) => x.room && typeof x.room.line === 'string' && x.room.line.length > 0), SV.map((x) => x.room));
  const W = at(WEEKEND).room || {};
  eq('the weekend day: two drivers 8 to 5 with 3-Junior trucks, two Juniors booked', [W.state, W.booked_je], ['ROOM', 2]);
  eq('  room is capacity minus booked', W.room_je, Math.floor((W.capacity_je - W.booked_je) * 2) / 2);
  ok('  capacity comes from each driver\'s trips in his hours (more than one load each, less than a truck an hour)',
    W.capacity_je > 6 && W.capacity_je < 2 * 9 * 3 && (W.drivers || []).every((x) => x.trips >= 2), W);
  eq('  and says so in words', W.line, 'Room for ' + String(W.room_je).replace('.5', '½') + ' more Juniors');
  eq('a day with orders and nobody who said yes: No drivers yet', [at(NOBODY).room.state, at(NOBODY).room.line], ['NO_DRIVERS', 'No drivers yet']);
  const empty = SV.find((x) => x.state === 'NOTHING' && !(x.said_yes || []).length);
  ok('a day with nothing booked still shows, with No drivers yet', !!empty && empty.room.line === 'No drivers yet', empty && empty.room);
  const O = at(OVER);
  eq('the over-full day: one driver for the morning, four Juniors booked', [O.room.state, O.room.booked_je], ['OVER', 4]);
  ok('  says by how much', /^Over by about \d/.test(O.room.line), O.room.line);
  const overNames = (O.could_move || []).filter((m) => /^Doesn’t fit/.test(m.reason)).map((m) => m.customer_name);
  ok('  and names the ones that do not fit, the last booked first', overNames.length >= 1 && overNames[0] === 'ZZ Over Fourth' &&
    !overNames.includes('ZZ Over First'), O.could_move);
  const K = at(WK);
  const mv = (K.could_move || []).find((m) => m.order_id === movable);
  ok('a weekday order with a weekend day that has room is under could move', !!mv && mv.to_date === WEEKEND &&
    /^Weekday delivery: /.test(mv.reason), K.could_move);
  ok('  a customer promised a time is not', !(K.could_move || []).some((m) => m.order_id === promised), K.could_move);
  ok('today is never asked to move', !(at(TODAY).could_move || []).length);
  ok('at most three per day', SV.every((x) => (x.could_move || []).length <= 3));
}

console.log('\n== the live false alarm of 10/20 (schedule-capacity-2) ==');
{
  /* Today's shape on a day ahead (so the clock does not shorten anybody's hours): Conrad from 4 PM with no end given,
     Gunnar 4:30 to 8:45 PM hard, both 2.45-Junior trucks; Bollingham (Junior) on Gunnar's route, Bensworth (Sophomore) then
     Evan (Junior) on Conrad's, approved by hand. The same three drivers' hours on a second day with nothing sent. */
  const w = freshDb();
  const TS2 = '2026-09-01T12:00:00.000Z';
  ins(w.raw, 'standards_revisions', { id: 'std_live', rev: 1, active: 1, created_at: TS2, created_by: 't', note: 'f',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1600 });
  const drv = (id, name) => {
    ins(w.raw, 'drivers', { id, display_name: name, active: 1, training_status: 'READY', driver_tier: 1, role: 'DRIVER', created_at: TS2, updated_at: TS2 });
    ins(w.raw, 'trucks', { id: 'trk_' + id, driver_id: id, name: 'Truck', active: 1, capacity_evidence: 'MODEL_ESTIMATE', capacity_juniors: 0,
      model_planning_je: 2.45, make: 'Chevrolet', model: 'Colorado', created_at: TS2, updated_at: TS2 });
  };
  drv('drv_conrad', 'Conrad Live'); drv('drv_gunnar', 'Gunnar Live');
  const SENT_DAY = addDays(TODAY, 2), OPEN_DAY = addDays(TODAY, 3);
  for (const day of [SENT_DAY, OPEN_DAY]) {
    ins(w.raw, 'driver_availability', { id: 'av_c' + day, driver_id: 'drv_conrad', delivery_date: day, response: 'YES',
      requested_start: '16:00', estimated_end: null, end_is_hard: 0, created_at: TS2, updated_at: TS2 });
    ins(w.raw, 'driver_availability', { id: 'av_g' + day, driver_id: 'drv_gunnar', delivery_date: day, response: 'YES',
      requested_start: '16:30', estimated_end: '20:45', end_is_hard: 1, end_basis: 'STATED', created_at: TS2, updated_at: TS2 });
  }
  let n = 0;
  const ord = (day, name, pkg) => { const id = 'ord_live' + (++n);
    ins(w.raw, 'orders', { id, canonical_key: 'kl' + id, customer_name: name, address: n + ' Pine St, Cumming, GA', package: pkg,
      service: 'STACKED', order_status: 'ASSIGNED', requested_date: day, planned_date: day, amount_due_cents: 29500,
      created_at: TS2, updated_at: TS2, data_mode: 'PRODUCTION', revision: 1, pre_cutover: 0 });
    ins(w.raw, 'order_items', { id: 'oi_live' + n, order_id: id, seq: 1, package: pkg, quantity: 1, created_at: TS2, updated_at: TS2 });
    return id; };
  const bollingham = ord(SENT_DAY, 'ZZ Bollingham', 'JUNIOR'), bensworth = ord(SENT_DAY, 'ZZ Bensworth', 'SOPHOMORE'), evan = ord(SENT_DAY, 'ZZ Evan', 'JUNIOR');
  const rte = (id, driver) => ins(w.raw, 'routes', { id, route_date: SENT_DAY, driver_id: driver, status: 'APPROVED', data_mode: 'PRODUCTION',
    version: 1, approved_at: TS2, created_at: TS2, updated_at: TS2 });
  const stp = (id, route, order, seq) => ins(w.raw, 'route_stops', { id, route_id: route, order_id: order, stop_sequence: seq, status: 'PENDING',
    standards_rev: 1, load_index: 1, version: 1, created_at: TS2, updated_at: TS2 });
  rte('rte_g', 'drv_gunnar'); rte('rte_c', 'drv_conrad');
  stp('stp_g1', 'rte_g', bollingham, 1); stp('stp_c1', 'rte_c', bensworth, 1); stp('stp_c2', 'rte_c', evan, 2);
  ord(OPEN_DAY, 'ZZ Open Junior', 'JUNIOR');
  const res = await scheduleGet({ request: new Request('https://hsf.test/api/operator/schedule', { headers: { Authorization: 'Bearer ' + ADMIN } }),
    env: { HSF_DB: w.db, HSF_OPERATOR_TOKEN: ADMIN }, params: {}, waitUntil: () => {} });
  const J2 = await res.json();
  const SV2 = (J2.data || J2).schedule || [];
  const sent = SV2.find((x) => x.date === SENT_DAY) || {}, open = SV2.find((x) => x.date === OPEN_DAY) || {};
  eq('the sent day is sent, every order on a route', [sent.state, (sent.not_on_route || []).length], ['SENT', 0]);
  eq('  so it is planned, never Over, and not said loudly', [sent.room && sent.room.state, sent.room && sent.room.attention], ['SENT', false]);
  ok('  it says the routes are sent (and any room beside it)', /^Routes sent( · room for .+ more Juniors?)?$/.test((sent.room || {}).line || ''), sent.room);
  ok('  and offers nothing to move for not fitting', !(sent.could_move || []).some((m) => /^Doesn’t fit/.test(m.reason)), sent.could_move);
  const conrad = ((open.room || {}).drivers || []).find((d) => d.driver_id === 'drv_conrad') || {};
  ok('Conrad, from 4 PM with no end given, has the evening to the latest return: at least one trip', conrad.trips >= 1 && conrad.je >= 1, open.room);
  const gunnar = ((open.room || {}).drivers || []).find((d) => d.driver_id === 'drv_gunnar') || {};
  ok('  Gunnar, 4:30 to 8:45 PM (back by the latest return), one part-load trip', gunnar.trips >= 1 && gunnar.je >= 1, open.room);
  ok('  so the open day has room for its one Junior', open.room && ['ROOM', 'FULL'].includes(open.room.state) && open.room.state !== 'OVER', open.room);
}

console.log('\n== words ==');
eq('the town is the part after the first comma', [townOf('1 A St, Cumming, GA 30040'), townOf('2 B Rd, Ball Ground GA 30107'), townOf('no comma')],
  ['Cumming', 'Ball Ground', null]);
eq('money reads like money', [moneyWords(29500), moneyWords(122000), moneyWords(1050)], ['$295', '$1,220', '$10.50']);

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
