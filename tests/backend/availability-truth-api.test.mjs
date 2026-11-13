/* AVAILABILITY TRUTH 1, OVER HTTP (2026-10-08).
 *
 * The owner's one-tap entry, the contact screen's groups and asks, "asked means I SENT IT", the
 * staffing card resolving itself when enough drivers say yes, and the feasibility floor in both
 * directions including a hard 8 to 11 promise. Against the real dev server and a real database.
 *
 *   node tests/backend/availability-truth-api.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || OP), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined) ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-5);

const [DAYA, DAYB] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 8821, count: 2 });
const mkDriver = async (first, cap = 4) => {
  const d = await call('/api/operator/drivers', { body: { display_name: first + ' Zzav' + stamp,
    phone: '(555) 09' + String(first.length) + '-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data.driver_id;
  await giveTruck(call, id, { capacity_juniors: cap });
  sql(`UPDATE drivers SET preferred_group = 1 WHERE id = ${lit(id)}`);
  return id;
};
const lowell = await mkDriver('Lowell'), bowman = await mkDriver('Bowman'), colby = await mkDriver('Colby'), will = await mkDriver('Warrick');
const mkOrder = (day, i, window) => call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'av-' + stamp + '-' + day + i,
  customer_name: 'Avcust' + i + ' Zzav' + stamp, phone: '(555) 083-1' + String(100 + i), address: (30 + i) + ' Truth Rd, Cumming',
  service: 'STACKED', requested_date: day, time_window: window, items: [{ package: 'JUNIOR', quantity: 1 }] } });
const view = async (day) => (await call('/api/operator/outreach?date=' + day)).data;
const cand = (v, id) => v.candidates.find((c) => c.driver_id === id);
const solve = (day) => call('/api/operator/staffing-decision?date=' + day, { headers: { 'X-HSF-Test-Road': '1' } });
const card = (day) => Number(sql(`SELECT COUNT(*) FROM operator_obligations WHERE type = 'DAY_STAFFING' AND entity_id = ${lit(day)} AND completed_at IS NULL`));
const avRow = (id, day) => sql(`SELECT response || '|' || COALESCE(requested_start,'') || '|' || COALESCE(estimated_end,'') || '|' || COALESCE(response_source,'') || '|' || override FROM driver_availability WHERE driver_id = ${lit(id)} AND delivery_date = ${lit(day)}`);

console.log('\n== 1. A short day: nothing basic is true, and the screen says what is short ==');
await mkOrder(DAYA, 1, '9:00am-1:00pm'); await mkOrder(DAYA, 2, '9:00am-1:00pm');
{
  const s = (await solve(DAYA)).data.staffing;
  eq('nobody has answered: the staffing engine says REQUIRED', s.state, 'REQUIRED');
  ok('  and the staffing answer carries the cheap floor', s.feasibility && s.feasibility.state === 'NOT_ENOUGH_CAPACITY', s.feasibility);
  ok('  the DAY_STAFFING card is open', card(DAYA) === 1, card(DAYA));
  const v = await view(DAYA);
  eq('the contact view says NOT ENOUGH DRIVER CAPACITY', v.feasibility.label, 'NOT ENOUGH DRIVER CAPACITY');
  ok('  and why: nobody has said they can drive', /Nobody has said they can drive/.test(v.feasibility.line), v.feasibility.line);
  const need = v.groups.NEEDS_ASKING;
  ok('  all four drivers are in NEEDS ASKING', [lowell, bowman, colby, will].every((id) => need.includes(id)), v.groups);
  eq('  and the other groups are empty', [v.groups.WAITING.length, v.groups.CAN_DRIVE.length, v.groups.CANNOT.length, v.groups.MAYBE.length], [0, 0, 0, 0]);
  /* operator-release-b-1: no per-driver draft; the ONE group text (group_round) is the ask. */
  const L = cand(v, lowell);
  ok('  no per-driver ask text (the one group text asks the team)', !('ask_text' in L) && !('message' in L), L);
  const gt = v.group_round.team.message;
  ok('  the group text names the day in the weekday and M/D form, no em dash', /^Hi team, can you drive Saturday \d{1,2}\/\d{1,2}\?/.test(gt) && !/—/.test(gt), gt);
  ok('  and lists the four preferred drivers (the shared database may hold more)', [lowell, bowman, colby, will].every((id) => v.group_round.team.recipients.some((r) => r.driver_id === id)), v.group_round.team.recipients.length);
}

console.log('\n== 2. ASKED means the owner tapped I SENT IT: opening Google Voice is not asking ==');
{
  let v = await view(DAYA);
  eq('before I SENT IT: still NEEDS ASKING (not ASKED)', [cand(v, lowell).group, cand(v, lowell).status], ['NEEDS_ASKING', 'NOT_ASKED']);
  ok('  no asked_at is invented', cand(v, lowell).availability.asked_at === null);
  const s = await call('/api/operator/outreach', { body: { date: DAYA, action: 'group_sent', scope: 'TEAM' } });
  eq('I SENT IT for the group text → SENT, and HSF sent nothing', [s.data.state, s.data.message_sent_by_hsf], ['SENT', false]);
  v = await view(DAYA);
  eq('  now WAITING FOR ANSWER', [cand(v, lowell).group, cand(v, lowell).status], ['WAITING', 'ASKED']);
  eq('  and so is everyone else on the team list', [bowman, colby, will].map((id) => cand(v, id).group), ['WAITING', 'WAITING', 'WAITING']);
}

console.log('\n== 3. The owner’s one tap: CAN DRIVE is the whole day, and the day resolves itself ==');
{
  const t = await call('/api/operator/availability', { body: { date: DAYA, driver_id: lowell, response: 'YES', whole_day: true } });
  eq('CAN DRIVE → saved as CAN_DRIVE, all day', [t.data.state, t.data.saved_as], ['CAN_DRIVE', 'CAN DRIVE, all day']);
  eq('  the row: YES, no hours, source OWNER, not an override', avRow(lowell, DAYA), 'YES|||OWNER|0');
  const g = (await call('/api/operator/availability?date=' + DAYA)).data.drivers.find((d) => d.driver_id === lowell);
  eq('  the roster reads it back as CAN_DRIVE with a whole-day window', [g.availability.state, g.availability.window.whole_day], ['CAN_DRIVE', true]);
  let v = await view(DAYA);
  eq('  Lowell moves to CAN DRIVE, and the ask he was waiting on is closed', [cand(v, lowell).group, sql(`SELECT state FROM driver_outreach WHERE driver_id = ${lit(lowell)} AND delivery_date = ${lit(DAYA)}`)], ['CAN_DRIVE', 'ANSWERED']);
  ok('  one driver is not enough for two 9 to 1 deliveries? the floor says what it can', ['READY_TO_PLAN', 'NOT_ENOUGH_CAPACITY'].includes(v.feasibility.state), v.feasibility.line);
  await call('/api/operator/availability', { body: { date: DAYA, driver_id: bowman, response: 'YES', whole_day: true } });
  v = await view(DAYA);
  eq('two drivers say yes: READY TO PLAN', v.feasibility.state, 'READY_TO_PLAN');
  /* The staffing card resolves itself: nobody clears it. TODAY is what an owner opens, so it drives the refresh too. */
  let gone = false;
  for (let i = 0; i < 40 && !gone; i++) {
    await call('/api/operator/today');
    gone = card(DAYA) === 0;
    if (!gone) await wait(1500);
  }
  ok('the DAY_STAFFING card closes by itself once enough drivers can drive', gone, card(DAYA));
  const s2 = (await solve(DAYA)).data.staffing;
  ok('  and the engine agrees the day is staffed', s2.state === 'ENOUGH' && s2.confirmed >= 1, [s2.state, s2.confirmed]);
}

console.log('\n== 4. CAN’T carries no hours; MAYBE is shown and never planned; limited hours bind ==');
{
  await call('/api/operator/availability', { body: { date: DAYA, driver_id: colby, response: 'YES', requested_start: '09:00', must_be_done_by: '13:00' } });
  eq('limited hours: from 9, must leave by 1 PM', avRow(colby, DAYA).slice(0, 15), 'YES|09:00|13:00');
  let g = (await call('/api/operator/availability?date=' + DAYA)).data.drivers.find((d) => d.driver_id === colby);
  eq('  the contract window is limited, with a hard end', [g.availability.window.whole_day, g.availability.window.start, g.availability.window.end, g.availability.window.end_is_hard], [false, '09:00', '13:00', true]);
  await call('/api/operator/availability', { body: { date: DAYA, driver_id: colby, response: 'NO' } });
  eq('CAN’T clears the hours', avRow(colby, DAYA).slice(0, 5), 'NO|||');
  await call('/api/operator/availability', { body: { date: DAYA, driver_id: colby, response: 'YES', whole_day: true } });
  eq('  and CAN DRIVE after it is the whole day, not last week’s hours', avRow(colby, DAYA).slice(0, 6), 'YES|||');
  await call('/api/operator/availability', { body: { date: DAYA, driver_id: will, response: 'MAYBE', note: 'depends on my ride' } });
  g = (await call('/api/operator/availability?date=' + DAYA)).data.drivers.find((d) => d.driver_id === will);
  eq('MAYBE reads back as MAYBE', g.availability.state, 'MAYBE');
  const plan = (await call('/api/operator/plan?date=' + DAYA)).data;
  const planned = ((plan.plan && plan.plan.assignments) || []).map((a) => a.driver_id);
  ok('  and Warrick is never on the plan', !planned.includes(will), planned);
  const nad = await call('/api/operator/availability', { body: { date: DAYA, driver_id: will, response: 'NOT_ASKED' } });
  eq('NOT ASKED puts him back to nothing on file', [nad.status, (await view(DAYA)).candidates.find((c) => c.driver_id === will).group], [200, 'NEEDS_ASKING']);
}

console.log('\n== 5. Free text: shown as read BEFORE it is saved ==');
{
  const r1 = await call('/api/operator/outreach', { body: { action: 'read', text: 'yes' } });
  eq('"yes" would be saved as', r1.data.saved_as, 'CAN DRIVE, all day');
  ok('  and reading saved nothing', r1.data.saves_nothing === true);
  const r2 = await call('/api/operator/outreach', { body: { action: 'read', text: 'only until noon' } });
  ok('"only until noon" → a limited CAN DRIVE', r2.data.state === 'CAN_DRIVE' && r2.data.window.end === '12:00' && r2.data.window.whole_day === false, r2.data);
  const r3 = await call('/api/operator/outreach', { body: { action: 'read', text: 'no problem' } });
  ok('"no problem" is not a no', r3.data.state === 'MAYBE', r3.data);
  const before = avRow(will, DAYA);
  const sv = await call('/api/operator/outreach', { body: { date: DAYA, driver_id: will, action: 'answer', said: 'yes, no problem' } });
  eq('saving it writes what it showed', [sv.data.state, sv.data.saved_as], ['CAN_DRIVE', 'CAN DRIVE, all day']);
  eq('  as IMPORTED_MESSAGE, words kept', sql(`SELECT response_source || '|' || response_text FROM driver_availability WHERE driver_id = ${lit(will)} AND delivery_date = ${lit(DAYA)}`), 'IMPORTED_MESSAGE|yes, no problem');
  ok('  (it was nothing before)', before === '' || /NOT_ASKED/.test(before), before);
}

console.log('\n== 6. The owner changing what the driver said himself is an override ==');
{
  sql(`UPDATE driver_availability SET response_source = 'DRIVER_APP', source = 'DRIVER_APP', response_text = 'I can all day', responded_at = '2031-01-01T00:00:00Z' WHERE driver_id = ${lit(bowman)} AND delivery_date = ${lit(DAYA)}`);
  const t = await call('/api/operator/availability', { body: { date: DAYA, driver_id: bowman, response: 'NO', reason: 'his mom called' } });
  ok('the change is accepted', t.status === 200, t.data);
  eq('  recorded as an override by the OWNER', avRow(bowman, DAYA), 'NO|||OWNER|1');
  const prior = JSON.parse(sql(`SELECT override_prior FROM driver_availability WHERE driver_id = ${lit(bowman)} AND delivery_date = ${lit(DAYA)}`));
  eq('  what he had said is kept', [prior.state, prior.text], ['CAN_DRIVE', 'I can all day']);
  eq('  and the reason', sql(`SELECT override_reason FROM driver_availability WHERE driver_id = ${lit(bowman)} AND delivery_date = ${lit(DAYA)}`), 'his mom called');
  const again = await call('/api/operator/availability', { body: { date: DAYA, driver_id: bowman, response: 'NO' } });
  eq('  an identical re-tap changes nothing', avRow(bowman, DAYA), 'NO|||OWNER|1');
}

console.log('\n== 7. A hard 8 to 11 promise: no one available then, and then someone is ==');
{
  const o = await mkOrder(DAYB, 3, '8:00am-11:00am');
  ok('the order is booked', !!(o.data && (o.data.order_id || o.data.id || (o.data.order && o.data.order.id))), [o.status, o.data]);

  await call('/api/operator/availability', { body: { date: DAYB, driver_id: lowell, response: 'YES', requested_start: '12:00' } });
  let v = await view(DAYB);
  ok('the only driver is free from noon: NOT ENOUGH DRIVER CAPACITY, naming the window', v.feasibility.state === 'NOT_ENOUGH_CAPACITY' && v.feasibility.short.some((s) => s.kind === 'WINDOW' && /8:00 AM to 11:00 AM/.test(s.says)), [v.feasibility.line, sql(`SELECT order_status || '|' || COALESCE(requested_date,'') || '|' || COALESCE(planned_date,'') || '|' || COALESCE(time_window,'') || '|' || COALESCE(time_commitment,'') || '|' || archived_at IS NULL || '|' || pre_cutover FROM orders WHERE requested_date = ${lit(DAYB)}`)]);
  await call('/api/operator/availability', { body: { date: DAYB, driver_id: bowman, response: 'YES', whole_day: true } });
  v = await view(DAYB);
  eq('a second driver, all day: READY TO PLAN', v.feasibility.state, 'READY_TO_PLAN');
}

sql(`UPDATE orders SET order_status = 'CANCELED' WHERE customer_name LIKE '%Zzav${stamp}'`);
sql(`UPDATE operator_obligations SET completed_at = ${lit(new Date().toISOString())}, completed_by = 'TEST_CLEANUP'
      WHERE completed_at IS NULL AND (entity_id IN (${lit(DAYA)}, ${lit(DAYB)}) OR entity_id LIKE ${lit(DAYA + '|%')} OR entity_id LIKE ${lit(DAYB + '|%')})`);
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
