/* DRIVERS ARE ASKED BY ONE GROUP TEXT, NEVER ONE TEXT PER PERSON (owner rule 2026-10-11).
 *
 *   1  step 1 TEAM is the preferred drivers, with their names and numbers and the one finished message
 *   2  recipient lists leave out a driver who answered NO for that date, and inactive drivers
 *   3  step 2 EVERYONE ELSE is offered only after the team was asked AND the day is still short
 *   4  I SENT IT for a group marks exactly that list ASKED (waiting for answer), nobody else
 *   5  answers are still recorded per driver; a day that is no longer short stops offering step 2
 *   6  the Operator screen has no per-person TEXT / COPY / I SENT IT buttons left
 *
 *   node tests/backend/driver-group-text.test.mjs
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const stamp = String(Date.now()).slice(-5);

const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7317, count: 1 });
const mkDriver = async (first, { team = true, cap = 4 } = {}) => {
  const d = await call('/api/operator/drivers', { body: { display_name: first + ' Zzgt' + stamp,
    phone: '(555) 09' + String(first.length) + '-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data.driver_id;
  await giveTruck(call, id, { capacity_juniors: cap });
  sql(`UPDATE drivers SET preferred_group = ${team ? 1 : 0} WHERE id = ${lit(id)}`);
  return id;
};
const lowell = await mkDriver('Lowell'), bowman = await mkDriver('Bowman'), colby = await mkDriver('Colby'), paxton = await mkDriver('Paxton');
const will = await mkDriver('Warrick', { team: false }), ian = await mkDriver('Ian', { team: false });
sql(`UPDATE drivers SET active = 0 WHERE id = ${lit(paxton)}`);   // an inactive team driver
for (const i of [1, 2]) await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'gt-' + stamp + i,
  customer_name: 'Gtcust' + i + ' Zzgt' + stamp, phone: '(555) 084-2' + String(100 + i), address: (50 + i) + ' Group Rd, Cumming',
  service: 'STACKED', requested_date: DAY, time_window: '9:00am-1:00pm', items: [{ package: 'JUNIOR', quantity: 1 }] } });
await call('/api/operator/staffing-decision?date=' + DAY, { headers: { 'X-HSF-Test-Road': '1' } });
const view = async () => (await call('/api/operator/outreach?date=' + DAY)).data;
const ids = (list) => list.map((r) => r.driver_id);
const mine = [lowell, bowman, colby, paxton, will, ian];
const only = (list) => ids(list).filter((i) => mine.includes(i));
const asked = (id) => sql(`SELECT COUNT(*) FROM driver_outreach WHERE driver_id = ${lit(id)} AND delivery_date = ${lit(DAY)} AND state = 'SENT' AND reason LIKE 'GROUP_%'`);

console.log('\n== 1. step 1 TEAM: the preferred drivers, names and numbers, one finished message ==');
let v = await view();
ok('the view carries the group round', !!v.group_round && !!v.group_round.team && !!v.group_round.everyone, Object.keys(v));
{
  const t = v.group_round.team;
  eq('  the team is the preferred drivers who are active (Paxton is inactive, Warrick and Ian are not team)', only(t.recipients).sort(), [lowell, bowman, colby].sort());
  /* Of this suite's own drivers: other suites on a shared database leave preferred-group drivers with no number, and the list
     says "no number on file" for them on purpose, so the whole roster is not this suite's to assert about. */
  ok('  each recipient has a name and a number', t.recipients.filter((r) => mine.includes(r.driver_id)).every((r) => r.name && r.phone), t.recipients.slice(0, 2));
  ok('  one finished message to the team, no first name in it', /^Hi team, can you drive \w+day \d+\/\d+\? Reply YES \(all day\), YES with your hours, or NO\. Tell me if you have to be done by a certain time\.$/.test(t.message), t.message);
  ok('  no em dash', !/—/.test(t.message));
  eq('  nothing is sent yet', t.sent, false);
}

console.log('\n== 2. a driver who answered NO for the date is on neither list ==');
await call('/api/operator/availability', { body: { date: DAY, driver_id: colby, response: 'NO' } });
v = await view();
eq('Colby is off the team list', only(v.group_round.team.recipients).sort(), [lowell, bowman].sort());
ok('  and off the everyone-else list', !ids(v.group_round.everyone.recipients).includes(colby));
ok('  an inactive driver is on no list', !ids(v.group_round.team.recipients).concat(ids(v.group_round.everyone.recipients)).includes(paxton));
ok('  his NO is still recorded on his own card', v.candidates.find((c) => c.driver_id === colby).status === 'UNAVAILABLE');

console.log('\n== 3. step 2 EVERYONE ELSE only after the team was asked, and only while the day is short ==');
ok('the day is short (nobody can drive yet)', v.group_round.short === true && v.feasibility.state === 'NOT_ENOUGH_CAPACITY', v.feasibility && v.feasibility.state);
eq('  but step 2 is not offered before the team was asked', v.group_round.everyone.offered, false);
const early = await call('/api/operator/outreach', { body: { date: DAY, action: 'group_sent', scope: 'EVERYONE' } });
eq('  and recording it is refused', [early.status, early.data && early.data.error && early.data.error.code], [400, 'NOT_SHORT']);
ok('  nobody was marked asked by the refused call', mine.every((i) => asked(i) === '0'));
const bad = await call('/api/operator/outreach', { body: { date: DAY, action: 'group_sent', scope: 'NOBODY' } });
eq('a made-up scope is refused', [bad.status, bad.data.error.code], [400, 'BAD_SCOPE']);

console.log('\n== 4. I SENT IT for the team marks exactly the team asked ==');
const sentTeam = await call('/api/operator/outreach', { body: { date: DAY, action: 'group_sent', scope: 'TEAM' } });
ok('the team round is recorded', sentTeam.status === 200 && sentTeam.data.state === 'SENT' && sentTeam.data.message_sent_by_hsf === false, sentTeam.data);
eq('  Lowell and Bowman are asked, once each', [asked(lowell), asked(bowman)], ['1', '1']);
eq('  Colby (NO), Paxton (inactive), Warrick and Ian (not the team) are not marked asked', [asked(colby), asked(paxton), asked(will), asked(ian)], ['0', '0', '0', '0']);
v = await view();
eq('  Lowell and Bowman now read WAITING FOR ANSWER', [v.candidates.find((c) => c.driver_id === lowell).group, v.candidates.find((c) => c.driver_id === bowman).group], ['WAITING', 'WAITING']);
ok('  the team round reads sent, with the time', v.group_round.team.sent === true && !!v.group_round.team.sent_at, v.group_round.team);
ok('  step 2 is offered now: the team was asked and the day is still short', v.group_round.everyone.offered === true, v.group_round.everyone);
eq('  and lists Warrick and Ian only (of ours), never Colby', only(v.group_round.everyone.recipients).sort(), [will, ian].sort());
ok('  its message says everyone, not team', /^Hi everyone, can you drive/.test(v.group_round.everyone.message), v.group_round.everyone.message);
const again = await call('/api/operator/outreach', { body: { date: DAY, action: 'group_sent', scope: 'TEAM' } });
ok('  tapping I SENT IT twice does not stack a second ask', again.status === 200 && asked(lowell) === '1', asked(lowell));

console.log('\n== 5. everyone else, then answers one driver at a time ==');
const sentAll = await call('/api/operator/outreach', { body: { date: DAY, action: 'group_sent', scope: 'EVERYONE' } });
ok('the everyone-else round is recorded', sentAll.status === 200, sentAll.data);
eq('  Warrick and Ian are asked', [asked(will), asked(ian)], ['1', '1']);
eq('  Colby still is not', asked(colby), '0');
const ans = await call('/api/operator/outreach', { body: { date: DAY, driver_id: lowell, action: 'answer', answer: 'YES', stated: true } });
eq('Lowell answers YES: recorded for Lowell alone, as CAN DRIVE', [ans.status, ans.data.state], [200, 'CAN_DRIVE']);
await call('/api/operator/outreach', { body: { date: DAY, driver_id: will, action: 'answer', answer: 'YES', stated: true } });
v = await view();
eq('  READY TO PLAN with two drivers', v.feasibility.state, 'READY_TO_PLAN');
eq('  step 2 is no longer offered once the day is not short, but still says it was sent', [v.group_round.short, v.group_round.everyone.offered, v.group_round.everyone.sent], [false, false, true]);
const late = await call('/api/operator/outreach', { body: { date: DAY, action: 'group_sent', scope: 'EVERYONE' } });
eq('  and a second everyone-else round is refused', [late.status, late.data.error.code], [400, 'NOT_SHORT']);

console.log('\n== 6. the screen has no per-person texting left ==');
const js = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
ok('no outreach-text / outreach-copy / outreach-sent button or handler', !/outreach-text|outreach-copy|data-act="outreach-sent"|act === 'outreach-sent'/.test(js));
ok('the group buttons exist: TEXT THE TEAM and I SENT IT for each step', /outreach-group-text/.test(js) && /outreach-group-sent/.test(js) && /TEXT THE ' \+/.test(js));
ok('with nobody on the team the one step is numbered 1 and called EVERYONE (not "2. EVERYONE ELSE")', /hasTeam \? 2 : 1, hasTeam \? 'EVERYONE ELSE' : 'EVERYONE'/.test(js));
ok('the group text goes through the existing Google Voice sheet, never sms:', /textInGoogleVoice\(gr\.message/.test(js));

sql(`UPDATE orders SET order_status = 'CANCELED' WHERE customer_name LIKE '%Zzgt${stamp}'`);
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
