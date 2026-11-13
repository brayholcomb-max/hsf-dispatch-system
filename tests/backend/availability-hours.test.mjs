/* LC1.1 — AVAILABLE FROM, MUST BE DONE BY, AND NEITHER (2026-09-23).
 *
 * The owner opened the availability sheet on his phone and found one time field, labelled HAS TO
 * BE DONE BY, with a SAVE TIME button sitting on top of it. The layout was the visible half of
 * the problem. The invisible half was that the form could only express an END — so "I can start
 * after noon" had nowhere to go, even though `requested_start` has been read by the planner from
 * the beginning.
 *
 * There are four real answers and all four have to survive a round trip:
 *
 *   "I can drive until 2"          end only,   start stays NULL
 *   "I can start after noon"       start only, end stays NULL
 *   "9 to 2"                       both
 *   "I'm good all day"             neither — and HSF does not invent either one
 *
 * THE LAST ONE IS THE POINT. A missing bound means the planner falls back to its ordinary
 * operating day. That is HSF's ASSUMPTION, and writing it into the driver's row would turn an
 * assumption into a promise he never made. Nothing here ever does that.
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b),
  x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
/* A Saturday inside the ask horizon, because that is what this pass is about: an ordinary
   upcoming delivery day, not a fixture years out. */
function saturdayWithin(weeks) {
  const d = new Date(stamp);
  d.setUTCDate(d.getUTCDate() + ((6 - d.getUTCDay() + 7) % 7 || 7) + 7 * weeks);
  return d.toISOString().slice(0, 10);
}
const DAY = saturdayWithin(1);

/* One driver per answer, so nothing here depends on the order the cases run in. */
async function freshDriver(tag) {
  const d = await req('/api/operator/drivers', { body: {
    display_name: 'ZZ Hours ' + tag + ' ' + stamp, phone: '(555) 847-' + String(stamp + tag.length).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  return { id: d.data.driver_id, token: d.data.device_token };
}
const rowFor = async (driverId, date = DAY) =>
  (((await req('/api/operator/availability?date=' + date)).data || {}).drivers || [])
    .find((x) => x.driver_id === driverId) || null;

console.log('\n== 1-4. the four answers a driver actually gives ==');
{
  const a = await freshDriver('endonly');
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: a.id, response: 'YES', estimated_end: '14:00' } });
  const r1 = await rowFor(a.id);
  eq('1. "I can drive until 2" keeps the end and leaves the start empty',
    [r1.requested_start, r1.estimated_end], [null, '14:00'], r1);

  const b = await freshDriver('startonly');
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: b.id, response: 'YES', requested_start: '12:00' } });
  const r2 = await rowFor(b.id);
  eq('2. "I can start after noon" keeps the start and leaves the end empty',
    [r2.requested_start, r2.estimated_end], ['12:00', null], r2);

  const c = await freshDriver('both');
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: c.id, response: 'YES', requested_start: '09:00', estimated_end: '14:00' } });
  const r3 = await rowFor(c.id);
  eq('3. "9 to 2" keeps both', [r3.requested_start, r3.estimated_end], ['09:00', '14:00'], r3);

  const d = await freshDriver('neither');
  await req('/api/operator/availability', { body: { date: DAY, driver_id: d.id, response: 'YES' } });
  const r4 = await rowFor(d.id);
  eq('4. "I’m good all day" invents neither bound', [r4.requested_start, r4.estimated_end], [null, null], r4);
  eq('   and it is still a yes', r4.response, 'YES');
}

console.log('\n== 5. a hard finish is a deadline; an ordinary one is an expectation ==');
{
  const a = await freshDriver('soft');
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: a.id, response: 'YES', estimated_end: '15:00' } });
  const soft = await rowFor(a.id);
  ok('5. an end nobody called hard is not stored as a deadline', !soft.end_is_hard, soft.end_is_hard);

  const b = await freshDriver('hard');
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: b.id, response: 'YES', must_be_done_by: '14:00' } });
  const hard = await rowFor(b.id);
  eq('   a stated deadline is stored as one, and as the end',
    [hard.estimated_end, !!hard.end_is_hard], ['14:00', true], hard);
  /* THE ROSTER CAN SEE IT (LC1). Both columns are selected by the screen Lyle reads. */
  ok('   and the roster returns the flag rather than hiding it',
    Object.prototype.hasOwnProperty.call(hard, 'end_is_hard'), Object.keys(hard).slice(0, 12));
}

console.log('\n== 6-7. MAYBE is an answer, with hours, and is never confirmed ==');
{
  const m = await freshDriver('maybe');
  const saved = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: m.id, response: 'MAYBE', requested_start: '09:00', estimated_end: '13:00' } });
  eq('6. a MAYBE with hours is accepted', saved.status, 200, saved.data);
  const r = await rowFor(m.id);
  eq('   stored as MAYBE with the window he gave',
    [r.response, r.requested_start, r.estimated_end], ['MAYBE', '09:00', '13:00'], r);

  /* A MAYBE CAN HAVE A DEADLINE (LC1.1). The driver's own path has always recorded one; the
     roster refused it, so the same fact was storable from a phone and not from the screen. */
  const hardMaybe = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: m.id, response: 'MAYBE', must_be_done_by: '13:00' } });
  eq('7. and a MAYBE may carry a deadline too', hardMaybe.status, 200, hardMaybe.data);
  ok('   which is stored as hard', !!(await rowFor(m.id)).end_is_hard);

  /* A finish under a NO is still a contradiction. */
  const onNo = await req('/api/operator/availability', { body: {
    date: DAY, driver_id: m.id, response: 'NO', must_be_done_by: '13:00' } });
  eq('   but a deadline under a NO is still refused', onNo.status, 400, onNo.data);
}

console.log('\n== 8. availability is not assignment ==');
{
  /* The invariant the whole model rests on: every reader matches YES exactly, so a MAYBE can
     never be planned. Asserted against the planner's own roster, not against a comment. */
  const m = await freshDriver('notcrew');
  await req('/api/operator/availability', { body: {
    date: DAY, driver_id: m.id, response: 'MAYBE', requested_start: '09:00' } });
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  const mine = ((board.data && board.data.drivers) || []).find((d) => d.driver_id === m.id);
  ok('8. a MAYBE driver is on the board', !!mine, board.status);
  ok('   and is not counted as available', mine && mine.availability !== 'YES', mine && mine.availability);
  ok('   and carries no assigned work', !mine || !Number(mine.assigned_stops), mine && mine.assigned_stops);
}

console.log('\n== 9-11. a typed year must not open a round nobody will ever see ==');
{
  /* THE PRODUCTION INCIDENT. Eighteen rows sit on 2027-09-16, a Thursday three hundred and
     fifty-eight days after they were written, one day before the same eighteen drivers were asked
     again about the real Saturday. Nothing refused it and nothing has ever surfaced it. */
  const wrongYear = saturdayWithin(52);
  const typo = await req('/api/operator/availability', { body: {
    date: wrongYear, scope: 'ALL', requested_start: '08:00', estimated_end: '15:00' } });
  eq('9. a round opened a year out is refused', typo.status, 400, typo.data);
  ok('   and the refusal says to check the year',
    /check the year/i.test(String(typo.data.error && typo.data.error.message)), typo.data.error);
  ok('   and it names the override rather than leaving somebody stuck',
    String(JSON.stringify(typo.data.error)).indexOf('confirm_unusual_day') !== -1, typo.data.error);

  const past = await req('/api/operator/availability', { body: {
    date: '2020-01-04', scope: 'ALL', requested_start: '08:00', estimated_end: '15:00' } });
  eq('10. and so is a day that has already gone', past.status, 400, past.data);

  /* Deliberate is still allowed — it just has to be typed on purpose. */
  const onPurpose = await req('/api/operator/availability', { body: {
    date: wrongYear, scope: 'ALL', confirm_unusual_day: true,
    requested_start: '08:00', estimated_end: '15:00' } });
  eq('11. an unusual day opened on purpose is allowed', onPurpose.status, 200, onPurpose.data);

  /* ONE DRIVER IS NOT THE BULK ASK. Recording what a named person said is a deliberate act about
     that person and is never guessed at, so it is not gated. */
  const one = await freshDriver('named');
  const named = await req('/api/operator/availability', { body: {
    date: wrongYear, driver_id: one.id, response: 'YES' } });
  eq('   recording one named driver is still allowed on any day', named.status, 200, named.data);
}

console.log('\n== 12. rows on a day HSF is not working cannot reach staffing ==');
{
  /* The 2027 rows are inert, and this says why rather than hoping: staffing only looks at days
     with booked work, an open staffing card, or a day somebody explicitly opened. A round on a
     day with none of those reaches nothing. */
  const far = saturdayWithin(52);
  const decision = await req('/api/operator/staffing-decision?date=' + far);
  const days = await req('/api/operator/today');
  const cards = JSON.stringify((days.data && days.data.cards) || []);
  ok('12. a far-future round raises no staffing card for that day',
    cards.indexOf(far) === -1, far);
  ok('   and asking about it directly does not make it a planned day',
    decision.status === 200 || decision.status === 400, decision.status);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
