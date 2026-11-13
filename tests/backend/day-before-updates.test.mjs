/* THE FRIDAY FOLLOW-UP IS REACHABLE FOR EVERY WAY THE PLAN CAN CHANGE (owner-review-train-3, C1, 2026-10-09).

   Owner: "when we send out messages to people on Friday, sometimes the routes get changed. We need to keep the
   wording ready ... We have additional wording to send them after if it does change."

   The follow-up (dayBeforeUpdateText) is raised from the snapshot of what the customer was told. Until now that
   snapshot was matched to the stop by stop id, and a delivery handed to another driver is a DELETED stop and a new
   one with a new id, while a delivery taken off the day has no stop at all. The card never appeared for either.

   Each case here goes through the real endpoints on a clean future day, standing the message queue on the day
   before it (?as_of=), so the whole chain is proved: send -> snapshot -> change -> ONE card -> update text -> TEXT
   (the queue row and its primary action) -> recorded -> the card closes. Also C2: an appointment customer's draft.

   Synthetic data only. Every name is prefixed ZZ. */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

async function req(path, { method = 'GET', body = null, token = OP, headers = {} } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const up = await req('/api/health');
if (up.status !== 200) {
  console.log('NOT RUN — no server at ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 6733, count: 1 });
const addDays = (iso, n) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const EVE = addDays(DAY, -1);                   /* the Friday: the business day the queue is read on */
const LATER = addDays(DAY, 7);
const SPLIT = '8:00am-10:00am or 11:00am-6:00pm';

const mkDriver = async (n) => {
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Upd ' + n + ' ' + stamp, phone: '(555) 60' + n + '-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await req('/api/operator/trucks', { method: 'POST', body: {
    driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    name: 'ZZ Upd truck ' + n, described_as: 'ZZ Upd truck ' + n, add: false,
    evidence_note: 'Fixture. Not a measurement.' } });
  await req('/api/operator/availability', { method: 'POST', body: { date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  return d.data.driver_id;
};
const D1 = await mkDriver(1);
const D2 = await mkDriver(2);

const mkOrder = async (i, extra = {}) => {
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'WEBSITE', submission_id: 'upd-' + stamp + '-' + i,
    customer_name: 'ZZ Upd Cust' + i + ' ' + stamp, phone: '(555) 61' + i + '-' + stamp.slice(-4),
    address: (i + 1) + ' Update Way, Cumming', service: 'STACKED',
    requested_date: DAY, items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  return o.data.order_id;
};
const A = await mkOrder(0);                      /* handed to the other driver, then moved a day, then cancelled */
const B = await mkOrder(1);                      /* taken off the day */
const C = await mkOrder(2, { time_commitment: SPLIT, notes: 'Has a dentist appointment 10 to 11' });
const D = await mkOrder(3, { time_commitment: SPLIT, notes: 'Gate code 4411' });
const ORDERS = [A, B, C, D];

/* The plan the optimizer works out, approved exactly as shown. The optimizer chooses who drives, so a change of driver
   is made the way the Operator makes it: the driver who was on the day answers NO and the other answers YES. */
const ROAD = { 'X-HSF-Test-Road': '1' };
const replan = async (key, { on = null, off = null, date = DAY, again = true } = {}) => {
  if (on) await req('/api/operator/availability', { method: 'POST', body: { date, driver_id: on, response: 'YES' } });
  if (off) await req('/api/operator/availability', { method: 'POST', body: { date, driver_id: off, response: 'NO' } });
  const re = await req('/api/operator/plan?date=' + date + (again ? '&replan=1' : ''), { headers: ROAD });
  if (!(re.data && re.data.plan)) return { status: 0, data: re.data };
  return req('/api/operator/plan', { method: 'POST', headers: ROAD, body: {
    date, action: 'APPROVE_ALL', plan_id: re.data.plan_id,
    server_plan_token: re.data.server_plan_token, input_hash: re.data.input_hash,
    plan_fingerprint: re.data.plan_fingerprint, idempotency_key: key,
    assignments: re.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
};

const first = await replan('upd-1-' + stamp, { again: false });
ok('the day is approved', first.status === 200, first.data);

const due = async () => ((await req('/api/operator/messages-due?as_of=' + EVE)).data || {}).due || [];
const firsts = async () => (await due()).filter((m) => m.kind === 'DAY_BEFORE' && ORDERS.includes(m.order_id));
const updates = async (orderId) => (await due()).filter((m) => m.kind === 'DAY_BEFORE_UPDATE' && m.order_id === orderId);
const queueRow = async (orderId, type) => {
  const q = (await req('/api/operator/messages?as_of=' + EVE)).data;
  const items = (q && (q.items || q.queue)) || [];
  return items.find((i) => i.order_id === orderId && i.type === type) || null;
};
const send = (card, extra = {}) => req('/api/operator/messages-due', { method: 'POST', body: {
  order_id: card.order_id, route_stop_id: card.route_stop_id, type: card.type,
  body_text: card.suggested_text, range_start_min: card.range_start_min, range_end_min: card.range_end_min, ...extra } });
const stopOf = async (orderId) => {
  const stops = ((await req('/api/operator/export?entity=route_stops&format=json')).data || {}).rows || [];
  const routes = ((await req('/api/operator/export?entity=routes&format=json')).data || {}).rows || [];
  const st = stops.filter((x) => x.order_id === orderId).pop();
  return st ? { stop: st, route: routes.find((r) => r.id === st.route_id) } : null;
};

console.log('\n== C2: an appointment customer\'s draft, from the real plan ==');
let cards = await firsts();
eq('all four are due a Friday text', cards.length, 4);
{
  const c = cards.find((m) => m.order_id === C), d = cards.find((m) => m.order_id === D), a = cards.find((m) => m.order_id === A);
  ok('the appointment customer\'s draft is not held back', c && !c.needs_review && !!c.suggested_text, c && c.review_reason);
  if (c && c.suggested_text) {
    ok('  "appointment", because their notes say so, and the hole is named',
       /We know you have an appointment from 10:00 AM to 11:00 AM, so we will (make sure to get there after it|be there before it), between \d{1,2}:\d{2} (AM|PM) and \d{1,2}:\d{2} (AM|PM)\./.test(c.suggested_text), c.suggested_text);
    ok('  and no bare "arriving between"', !/arriving between/.test(c.suggested_text), c.suggested_text);
    /* cash-first-1 (owner 2026-10-27): the cash line sits on its own line between the change line and the thanks. */
    ok('  the change line is on (owner 2026-10-16), then we prefer cash, and the text ends with the thanks',
      /This could change, and we'll let you know if it does\.\n\nWe prefer cash, paid to your driver once it's delivered\.\n\nThank you!$/.test(c.suggested_text), c.suggested_text);
    ok('  the card\'s own range is the one promised (11:00 on the far side of the hole)',
       (/after it/.test(c.suggested_text) ? c.range_start_min >= 660 : c.range_end_min <= 600), [c.range_start_min, c.range_end_min]);
  }
  ok('another appointment-hole customer, no "appointment" in notes, says something',
     d && d.suggested_text && /We know you have something from 10:00 AM to 11:00 AM/.test(d.suggested_text), d && d.suggested_text);
  ok('a plain-window customer keeps the plain sentence, unchanged',
     a && /will be your driver, arriving between/.test(a.suggested_text) && /This could change/.test(a.suggested_text) &&
     !/We know you have/.test(a.suggested_text), a && a.suggested_text);
  /* The recorded window is the promise, not the customer's own busy time. */
  const rc = c && await send(c);
  eq('recording the appointment text works with no question about which window', rc && rc.status, 200);
  const snaps = ((await req('/api/operator/export?entity=customer_message_snapshots&format=json')).data || {}).rows || [];
  const sn = snaps.filter((s) => s.order_id === C)[0];
  ok('  and the stored window is the promised one', sn && Number(sn.range_start_min) === c.range_start_min && Number(sn.range_end_min) === c.range_end_min, [sn, c.range_start_min, c.range_end_min]);
}

console.log('\n== everyone is told once ==');
for (const o of [A, B, D]) {
  const c = (await firsts()).find((m) => m.order_id === o);
  const r = c && await send(c);
  ok('first text recorded for ' + o.slice(-4), r && r.data && r.data.recorded === true, r && r.data);
}
eq('nothing is left to tell', (await firsts()).length, 0);
for (const o of ORDERS) eq('no update card yet for ' + o.slice(-4), (await updates(o)).length, 0);

console.log('\n== a delivery handed to another driver: one update, aimed at the new stop ==');
{
  const was = await stopOf(A);
  const toDriver = was.route.driver_id === D1 ? D2 : D1;
  const r = await replan('upd-swap-' + stamp, { on: toDriver, off: was.route.driver_id });
  ok('the swap is approved', r.status === 200, r.data);
  const now = await stopOf(A);
  ok('it really is a new stop row on the other driver', now.stop.id !== was.stop.id && now.route.driver_id === toDriver, [was.stop.id, now.stop.id]);
  const u = await updates(A);
  eq('exactly one update card', u.length, 1);
  if (u[0]) {
    ok('  it names the driver change', (u[0].changes || []).some((c) => c.what === 'DRIVER_CHANGED'), u[0].changes);
    eq('  same-day wording', u[0].update_kind, 'TIME');
    eq('  aimed at the stop the delivery is on now', u[0].route_stop_id, now.stop.id);
    ok('  with the text ready', /Quick update on your [\w ]+ tomorrow: \w+ is now expected between \d{1,2}:\d{2} (AM|PM) and \d{1,2}:\d{2} (AM|PM), and he'll text you an updated arrival time when he leaves with your order\. Sorry for the change\./.test(u[0].suggested_text), u[0].suggested_text);
    ok('  and it can be sent', u[0].action_label === 'I SENT THIS TEXT' && !u[0].needs_review, u[0]);
    const row = await queueRow(A, 'DAY_BEFORE_UPDATE');
    ok('  the message queue holds it with the TEXT THE UPDATE button', row && row.primary && row.primary.act === 'msgq-text' && row.primary.label === 'TEXT THE UPDATE', row);
    ok('  and the queue row\'s draft is the update text', row && row.auto_draft === u[0].suggested_text, row && row.auto_draft);
    const rec = await send(u[0]);
    eq('  recording it succeeds', rec.status, 200);
    eq('  recorded', rec.data.recorded, true);
    eq('  and the card closes', (await updates(A)).length, 0);
    eq('  a double tap sends nothing', (await send(u[0])).data.recorded, false);
  }
  eq('no second FIRST text for the order that changed hands', (await firsts()).filter((m) => m.order_id === A).length, 0);
}

console.log('\n== a second real change the same evening is not swallowed ==');
{
  const was = await stopOf(A);
  const back = was.route.driver_id === D1 ? D2 : D1;
  await replan('upd-swap2-' + stamp, { on: back, off: was.route.driver_id });
  const u = await updates(A);
  eq('the second change raises its card', u.length, 1);
  if (u[0]) {
    const rec = await send(u[0]);
    eq('and recording it works the same day', rec.data.recorded, true);
    eq('and it closes', (await updates(A)).length, 0);
  }
}

console.log('\n== a stop that only slides inside the told window raises nothing ==');
{
  const at = await stopOf(A);
  const snaps = ((await req('/api/operator/export?entity=customer_message_snapshots&format=json')).data || {}).rows || [];
  const told = snaps.filter((s) => s.order_id === A).sort((x, y) => String(y.sent_at).localeCompare(String(x.sent_at)))[0];
  const mid = Math.round((Number(told.range_start_min) + Number(told.range_end_min)) / 2);
  const n = await req('/api/test/nudge-arrival', { method: 'POST', body: { route_stop_id: at.stop.id, planned_arrival_min: mid } });
  eq('moved inside the window they hold', n.status, 200);
  eq('no card', (await updates(A)).length, 0);
}

console.log('\n== a delivery taken off the day: a cancel notice with its own words ==');
{
  /* THE WAY A DELIVERY LEAVES A DAY (day-commit.test): cancel the order, then re-plan; the re-plan deletes the stop. */
  const bo = (await req('/api/operator/orders/' + B)).data;
  const pr = await req('/api/operator/orders/' + B, { method: 'PATCH', body: {
    order_status: 'CANCELED', correction_reason: 'ZZ drop test', expected_revision: (bo.order || bo).revision } });
  ok('the order is cancelled', pr.status === 200, pr.data);
  const r = await replan('upd-drop-' + stamp);
  ok('the day is re-approved without them', r.status === 200, r.data);
  eq('and their stop is gone altogether', await stopOf(B), null);
  const u = await updates(B);
  eq('one card', u.length, 1);
  if (u[0]) {
    eq('  of the cancel kind', u[0].update_kind, 'CANCEL');
    ok('  plain words and no time', /we are not able to deliver your firewood tomorrow after all\. Sorry for the change\./.test(u[0].suggested_text) &&
       !/\d:\d\d/.test(u[0].suggested_text) && !/now expected/.test(u[0].suggested_text), u[0].suggested_text);
    ok('  no em dash', !/[\u2014\u2013]/.test(u[0].suggested_text));
    ok('  and it can be sent', u[0].action_label === 'I SENT THIS TEXT' && !u[0].needs_review && u[0].range_start_min === null, u[0]);
    const rec = await send(u[0], { range_start_min: null, range_end_min: null });
    eq('  a cancel notice needs no window', rec.status, 200);
    eq('  recorded', rec.data.recorded, true);
    eq('  the card closes', (await updates(B)).length, 0);
    eq('  a double tap sends nothing', (await send(u[0], { range_start_min: null, range_end_min: null })).data.recorded, false);
    eq('  and it stays closed on the next look', (await updates(B)).length, 0);
  }
}

console.log('\n== a delivery moved to another day says so ==');
{
  const at = await stopOf(A);
  const mv = await req('/api/test/backdate', { method: 'POST', body: { route_id: at.route.id, date: LATER } });
  eq('the route moves a week', mv.status, 200);
  const u = await updates(A);
  eq('one card', u.length, 1);
  if (u[0]) {
    eq('  of the day kind', u[0].update_kind, 'DAY');
    ok('  it names the new day', /we need to move your delivery to \w+, \w+ \d+\./.test(u[0].suggested_text) && !/now expected/.test(u[0].suggested_text), u[0].suggested_text);
    ok('  and gives the window for that day', /is expected between \d{1,2}:\d{2} (AM|PM) and \d{1,2}:\d{2} (AM|PM) that day, and he'll text you an updated arrival time when he leaves with your order\./.test(u[0].suggested_text), u[0].suggested_text);
    ok('  no em dash', !/[\u2014\u2013]/.test(u[0].suggested_text));
    eq('  recorded', (await send(u[0])).data.recorded, true);
    eq('  and closes', (await updates(A)).length, 0);
  }
}

console.log('\n== a delivery cancelled in the app is a cancel notice ==');
{
  const ao = (await req('/api/operator/orders/' + A)).data;
  const c = await req('/api/operator/orders/' + A, { method: 'PATCH', body: {
    order_status: 'CANCELED', correction_reason: 'ZZ update test', expected_revision: (ao.order || ao).revision } });
  eq('cancelled', c.status, 200);
  const u = await updates(A);
  eq('one card', u.length, 1);
  if (u[0]) {
    eq('  of the cancel kind', u[0].update_kind, 'CANCEL');
    ok('  with the cancel words', /not able to deliver your firewood/.test(u[0].suggested_text || ''), u[0].suggested_text);
    eq('  recorded with no window', (await send(u[0], { range_start_min: null, range_end_min: null })).data.recorded, true);
    eq('  and closed', (await updates(A)).length, 0);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
