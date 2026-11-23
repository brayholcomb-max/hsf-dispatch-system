/* REFERRALS GO TO THE REFERRER (owner, 10/8)
 *
 * "The guys that get referred get those orders when the days are getting mapped."
 *
 * An order that names a driver (the order sheet's "Referred by / goes with (driver)",
 * orders.preferred_driver_id) is pinned to that driver when the day is planned — by the same
 * "who delivers it" pin the Operator sets himself, source REFERRAL, reason "Referred by <Driver>".
 *
 *   - referral + a driver who said YES: pinned once, and the day is planned with him;
 *   - a second look at the day makes no second pin;
 *   - the driver is not driving that day: no pin, and a note that BLOCKS APPROVE & SEND for the day
 *     (and a TODAY card) until he is driving or the owner records "deliver without him", with a reason;
 *   - an owner's own pin on the order is never touched;
 *   - taking the referral pin off does not stick: referrals ALWAYS go to the kids that get them;
 *   - a pin that would break the day is refused, with the note saying so, and that blocks too;
 *   - the referrer's name rides on the order in the referrals read and the order export.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, { method = 'GET', body = null } = {}) {
  const res = await fetch(API + path, { method,
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + OP },
    body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [HAPPY, GONE, OWNER, BREAK, OVR] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8101, count: 5 });
const stamp = String(Date.now()).slice(-6);

async function driver(tag, day, { response = 'YES', start = '08:00', end = '17:00', capacity = 8 } = {}) {
  const d = await req('/api/operator/drivers', { method: 'POST', body: {
    display_name: 'ZZ Ref ' + tag + ' ' + stamp, phone: '(555) 083-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1 } });
  const id = d.data && d.data.driver_id;
  await giveTruck(call, id, { capacity_juniors: capacity });
  if (response) {
    await req('/api/operator/availability', { method: 'POST', body: {
      date: day, driver_id: id, response, requested_start: start, estimated_end: end } });
  }
  return { id, name: 'ZZ Ref ' + tag + ' ' + stamp };
}
async function order(tag, day, extra = {}) {
  const o = await req('/api/operator/orders', { method: 'POST', body: {
    source_type: 'MANUAL', source_key: 'ref-' + tag + '-' + day + '-' + stamp,
    customer_name: 'ZZ Ref ' + tag + ' ' + stamp, phone: '(555) 084-' + stamp.slice(-4),
    address: tag + ' Referral Lane, Cumming', service: 'STACKED',
    requested_date: day, planned_date: day, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  return o.data && o.data.order_id;
}
const refer = (id, driverId) => call('/api/operator/orders/' + id, { method: 'PATCH', body: { preferred_driver_id: driverId } });
const planOf = async (day) => (await req('/api/operator/plan?date=' + day)).data;
const holderOf = (plan, orderId) => {
  const a = ((plan && plan.plan && plan.plan.assignments) || []).find((x) => (x.stops || []).some((s) => s.order_id === orderId));
  return a ? a.driver_id : null;
};
const pinsOf = async (day) => ((await req('/api/operator/route-pins?date=' + day)).data || {}).pins || [];
const notesOf = (p) => ((p && p.plan && p.plan.route_pins && p.plan.route_pins.referral_notes) || []);

/* ------------------------------------------------------------------ 1-3 a referral to a driver who is driving */
console.log('\n== a referred order goes with the driver who referred it ==');
const A = await driver('A', HAPPY), B = await driver('B', HAPPY);
const ids = [];
for (const t of ['Alpha', 'Bravo', 'Chester', 'Delta']) ids.push(await order(t, HAPPY));
const R = ids[0];
ok('a two-driver day was set up', !!A.id && !!B.id && ids.every(Boolean), { A, B, ids });
{
  const first = await planOf(HAPPY);
  const natural = holderOf(first, R);
  ok('HSF alone puts the delivery with somebody', !!natural, natural);
  eq('no pin exists before anyone is named', (await pinsOf(HAPPY)).length, 0);
  const referrer = natural === A.id ? B : A;
  eq('the Operator names the other driver as the referrer', (await refer(R, referrer.id)).status, 200);

  const p = await planOf(HAPPY);
  eq('the day is planned with the order on the referrer', holderOf(p, R), referrer.id);
  const pins = await pinsOf(HAPPY);
  eq('exactly one pin was made', pins.length, 1);
  const pin = pins[0] || {};
  eq('  for that order', pin.order_id, R);
  eq('  the Operator\'s own "who delivers it" kind', pin.kind, 'DRIVER');
  eq('  with the referrer', pin.target_driver_id, referrer.id);
  eq('  source REFERRAL', pin.created_by, 'REFERRAL');
  eq('  reason says who', pin.reason, 'Referred by ' + referrer.name);
  eq('  the plan lists it as applied', ((p.plan.route_pins || {}).applied || []).includes(R), true);
  eq('  and has nothing to tell the owner', notesOf(p).length, 0);

  console.log('\n== asking again makes no second pin ==');
  const again = await planOf(HAPPY);
  eq('the order is still on the referrer', holderOf(again, R), referrer.id);
  eq('still exactly one pin', (await pinsOf(HAPPY)).length, 1);
  const third = await planOf(HAPPY);
  eq('a third look changes nothing', JSON.stringify((await pinsOf(HAPPY)).map((x) => x.id)), JSON.stringify(pins.map((x) => x.id)));
  eq('  and the plan is the same plan', third.plan_id, again.plan_id);

  console.log('\n== taking the referral pin off does not stick ==');
  const un = await req('/api/operator/route-pins', { method: 'POST', body: { date: HAPPY, order_id: R, action: 'UNPIN' } });
  eq('UNPIN is accepted', un.status, 200);
  const back = await planOf(HAPPY);
  eq('the pin is made again at the next look', (await pinsOf(HAPPY)).length, 1);
  eq('  and the order is back with the referrer', holderOf(back, R), referrer.id);

  console.log('\n== the referrer rides on the order ==');
  const refs = (await req('/api/operator/referrals')).data || {};
  const mine = (refs.referrals || []).find((x) => x.order_id === R);
  ok('the referrals read names him, first name for the sticker', mine && mine.driver_id === referrer.id &&
     mine.first_name === referrer.name.replace(/^ZZ\s+/i, '').split(' ')[0] /* a fixture "ZZ" prefix is not a name */, mine);
  const exp = await req('/api/operator/export?entity=orders&format=json');
  const rows = (exp.data && (exp.data.rows || exp.data.data || exp.data)) || [];
  const row = (Array.isArray(rows) ? rows : []).find((x) => x.id === R);
  eq('the order\'s export row carries the referrer', row && row.referred_by_driver, referrer.name);
}

/* ------------------------------------------------------------------ 4 the referrer is not driving */
console.log('\n== the referrer is not driving that day ==');
{
  const C = await driver('C', GONE), X = await driver('X', GONE, { response: 'NO' });
  const gids = [];
  for (const t of ['Echo', 'Foxtrot']) gids.push(await order(t, GONE));
  await refer(gids[0], X.id);
  const p = await planOf(GONE);
  eq('no pin is made', (await pinsOf(GONE)).length, 0);
  ok('the order is still planned (with whoever is driving)', holderOf(p, gids[0]) === C.id, holderOf(p, gids[0]));
  const notes = notesOf(p);
  eq('one small note for the owner', notes.length, 1);
  const m = /^(\d+)-(\d+)-(\d+)$/.exec(GONE);
  const label = Number(m[2]) + '/' + Number(m[3]);
  eq('  saying who, and that he is not driving', notes[0] && notes[0].says,
     'ZZ Ref Echo ' + stamp + ' was referred by ' + X.name + ', who is not driving ' + label + '.');
  eq('  pointing at the order', notes[0] && notes[0].order_id, gids[0]);
  eq('  and it blocks the day', notes[0] && notes[0].blocks, true);
  eq('asking again still makes no pin', ((await planOf(GONE)), (await pinsOf(GONE)).length), 0);
  const blocked = await approveDay(call, GONE);
  ok('APPROVE & SEND is refused for that day', !blocked.ok && JSON.stringify(blocked.data).includes('REFERRER_NOT_WITH_ORDER'), blocked.status);
  const later = await req('/api/operator/availability', { method: 'POST', body: {
    date: GONE, driver_id: X.id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  eq('he says yes later', later.status, 200);
  const q = await planOf(GONE);
  eq('then the order goes with him', holderOf(q, gids[0]), X.id);
  eq('  and the note is gone', notesOf(q).length, 0);
  const sent = await approveDay(call, GONE);
  ok('  and the day can be sent', sent.ok, sent.data);
}

/* ------------------------------------------------------------------ the override */
console.log('\n== deliver without him this time: explicit, with a reason ==');
{
  const C2 = await driver('C2', OVR), X2 = await driver('X2', OVR, { response: 'NO' });
  const oo = [];
  for (const t of ['Lima', 'Mike']) oo.push(await order(t, OVR));
  await refer(oo[0], X2.id);
  const p0 = await planOf(OVR);
  eq('first it blocks', notesOf(p0)[0] && notesOf(p0)[0].blocks, true);
  const noWhy = await req('/api/operator/referral-override', { method: 'POST', body: { date: OVR, order_id: oo[0], action: 'SET', reason: '' } });
  eq('an override without a reason is refused', noWhy.status, 400);
  const stillBlocked = await approveDay(call, OVR);
  ok('  and the day is still blocked', !stillBlocked.ok, stillBlocked.status);
  const set = await req('/api/operator/referral-override', { method: 'POST', body: { date: OVR, order_id: oo[0], action: 'SET', reason: 'Deliver without ' + X2.name + ' this time' } });
  eq('with a reason it is recorded', set.status, 200);
  const p1 = await planOf(OVR);
  const n1 = notesOf(p1)[0] || {};
  eq('the plan says the order is delivered without him', n1.kind, 'OVERRIDDEN');
  eq('  and no longer blocks', n1.blocks, false);
  ok('  with the reason on it', String(n1.says).includes('Deliver without'), n1.says);
  eq('  no pin is made', (await pinsOf(OVR)).length, 0);
  ok('  the order is planned with the driver who is driving', holderOf(p1, oo[0]) === C2.id, holderOf(p1, oo[0]));
  const sent = await approveDay(call, OVR);
  ok('  and the day can be sent', sent.ok, sent.data);
}

/* ------------------------------------------------------------------ the TODAY card */
console.log('\n== the TODAY card for a referrer who is not driving ==');
{
  const ymd = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);
  const near = ymd(new Date(Date.now() + 2 * 86400000));
  const Z = await driver('Z', near, { response: null });
  const zid = await order('Papa', near);
  await refer(zid, Z.id);
  /* A CARD PAST TODAY'S CAP (move-stop-1 gate, 11/22 evening: the gate's shared database held 142 actionable cards and
     TODAY shows 40, so this card was cut and the suite read it as missing). The card is the open obligation row (its
     summary and detail are what the card says), so when TODAY is over its cap the row is read from the export. */
  const find = async () => {
    const t = (await req('/api/operator/today')).data || {};
    const shown = (t.needs_you || []).filter((n) => n.obligation_type === 'REFERRER_NOT_DRIVING' && String(n.entity_id).startsWith(zid));
    if (shown.length || !(Number(t.needs_more) > 0)) return shown;
    const rows = ((await req('/api/operator/export?entity=operator_obligations')).data || {}).rows || [];
    return rows.filter((r) => r.type === 'REFERRER_NOT_DRIVING' && !r.completed_at && String(r.entity_id).startsWith(zid))
      .map((r) => ({ obligation_type: r.type, entity_id: r.entity_id, summary: r.summary, detail: r.detail }));
  };
  const cards = await find();
  eq('one card appears', cards.length, 1);
  ok('  naming the customer, the referrer and the day', cards[0] && /was referred by/.test(JSON.stringify(cards[0])) &&
     JSON.stringify(cards[0]).includes(Z.name), cards[0]);
  ok('  and saying what it blocks, in plain words (no "Blocking: yes", no em dash)', cards[0] && /cannot be sent until/.test(JSON.stringify(cards[0])) && !/Blocking: yes|\\u2014|\u2014/.test(JSON.stringify(cards[0])), cards[0]);
  await req('/api/operator/availability', { method: 'POST', body: { date: near, driver_id: Z.id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  eq('he says yes: the card goes', (await find()).length, 0);
}

/* ------------------------------------------------------------------ 5 the owner already decided */
console.log('\n== an owner pin on the order is never touched ==');
{
  const P = await driver('P', OWNER), Q = await driver('Q', OWNER);
  const oids = [];
  for (const t of ['Golf', 'Hotel', 'India']) oids.push(await order(t, OWNER));
  const target = oids[0];
  const owner = P;
  const assign = await req('/api/operator/route-pins', { method: 'POST', body: { date: OWNER, order_id: target, action: 'ASSIGN', driver_id: owner.id } });
  eq('the owner assigns it to one driver', assign.status, 200);
  await refer(target, Q.id);
  const p = await planOf(OWNER);
  const pins = await pinsOf(OWNER);
  eq('still one pin', pins.length, 1);
  eq('  the owner\'s, not a referral', pins[0] && pins[0].created_by === 'REFERRAL', false);
  eq('  still with the driver he chose', pins[0] && pins[0].target_driver_id, owner.id);
  eq('the order is planned with the owner\'s choice', holderOf(p, target), owner.id);
  eq('and nothing to tell him: he has decided', notesOf(p).length, 0);
}

/* ------------------------------------------------------------------ 6 it would break the day */
console.log('\n== a referral that would break the day is refused, with the reason ==');
{
  /* The referrer is only free from 3 PM; the customer was promised the morning (8 to 11). */
  const early = await driver('Early', BREAK), late = await driver('Late', BREAK, { start: '15:00', end: '18:00' });
  const promised = await order('Juliet', BREAK, { time_commitment: '8:00am-11:00am', time_window: '8:00am-11:00am' });
  const other = await order('Kilo', BREAK);
  ok('the day was set up', !!early.id && !!late.id && !!promised && !!other, { early, late, promised, other });
  const base = await planOf(BREAK);
  ok('HSF alone serves the promised customer', !!holderOf(base, promised), holderOf(base, promised));
  await refer(promised, late.id);
  const p = await planOf(BREAK);
  eq('no pin is made', (await pinsOf(BREAK)).length, 0);
  ok('the promised customer is still served', !!holderOf(p, promised), holderOf(p, promised));
  const notes = notesOf(p);
  eq('one note', notes.length, 1);
  ok('  says who referred, and that it would break the day',
     notes[0] && notes[0].kind === 'WOULD_BREAK_DAY' && notes[0].says.includes('was referred by ' + late.name) &&
     notes[0].says.includes('would break the day'), notes[0]);
  eq('  that blocks the day', notes[0] && notes[0].blocks, true);
  eq('  and shows no refusal against the owner\'s plan', (p.plan.route_pins || {}).refused || null, null);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
