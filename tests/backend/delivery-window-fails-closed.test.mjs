/* A DELIVERY WINDOW THAT CONTRADICTS ITSELF IS REFUSED AT EVERY DOOR (5.0H.58, Phase 2).
 *
 * THE FAILURE THIS EXISTS TO CATCH. 5.0H.57A's two-time control wrote whatever
 * was typed. "Not before 9:00 PM, not after 1:00 PM" was saved as
 * `9:00pm-1:00pm`; parseCommitment() read that as a window that closes before
 * it opens and returned UNKNOWN; commitmentInterval() returned null; the
 * planner built the day as though the customer had said nothing. The card
 * showed a promise. The route knew of none.
 *
 * THE RULE, held by functions/_lib/delivery-window.mjs and enforced here at
 * the Operator create path, the edit path, the import path and the approval:
 *
 *   latest must be strictly later than earliest      never swapped
 *   equal is invalid                                  never rolled to tomorrow
 *   long enough for the estimated service             one-sided stays valid
 *   never saved, never planned, never approved        the typed values survive
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { validateDeliveryWindow, validateWindowPair, windowPreview }
  from '../../functions/_lib/delivery-window.mjs';
import { emptyDays } from '../fixture-day.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

async function req(path, { method = 'GET', body = null, token = OP } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const JUNIOR = { package: 'JUNIOR', service: 'STACKED' };

/* ==========================================================================
   1. THE VALIDATOR ITSELF
   ========================================================================== */

console.log('\n== a reversed window is named, not swapped ==');
{
  const v = validateDeliveryWindow('9:00pm-1:00pm', JUNIOR);
  eq('it is refused', v.ok, false);
  eq('  as REVERSED', v.code, 'REVERSED');
  eq('  on the latest-time box', v.field, 'to');
  eq('  with the sentence the owner asked for', v.says,
     'Latest time must be after earliest time. For 1 PM–9 PM, enter 1 PM first.');
  eq('  and nothing was swapped into a canonical value', v.canonical, null);
  eq('  the typed text survives for the form', v.text, '9:00pm-1:00pm');
}

console.log('\n== the right way round is a promise with a preview ==');
{
  const v = validateDeliveryWindow('1:00pm-9:00pm', JUNIOR);
  eq('accepted', v.ok, true);
  eq('  as a WINDOW', v.kind, 'WINDOW');
  eq('  previewed in plain words', v.preview, 'Deliver between 1:00 PM and 9:00 PM');
  eq('  stored in the shape the planner reads', v.canonical, '1:00pm-9:00pm');
  eq('  earliest is arrival', v.start, 13 * 60);
  eq('  latest is completion', v.end, 21 * 60);
}

console.log('\n== equal values are invalid ==');
{
  const v = validateDeliveryWindow('1:00pm-1:00pm', JUNIOR);
  eq('refused', v.ok, false);
  eq('  as EQUAL', v.code, 'EQUAL');
  ok('  and says so', /Latest time must be after earliest time/.test(v.says), v.says);
}

console.log('\n== the window has to fit the delivery ==');
{
  const v = validateDeliveryWindow('1:00pm-1:20pm', JUNIOR);
  eq('20 minutes for a stacked Junior is refused', v.ok, false);
  eq('  as TOO_SHORT', v.code, 'TOO_SHORT');
  ok('  naming the service estimate', /about \d+ minutes/.test(v.says), v.says);
  ok('  and suggesting a latest time', /or later/.test(v.says), v.says);
  const fits = validateDeliveryWindow('1:00pm-2:00pm', JUNIOR);
  eq('an hour fits', fits.ok, true);
  const noEstimate = validateDeliveryWindow('1:00pm-1:20pm', {});
  eq('with no package known, length is not guessed at', noEstimate.ok, true);
}

console.log('\n== AM/PM reversal, noon and midnight ==');
{
  eq('9 PM to 1 PM is reversed, not overnight', validateDeliveryWindow('9:00pm-1:00pm').code, 'REVERSED');
  eq('noon to midnight is reversed (midnight is the start of the day)',
     validateDeliveryWindow('12:00pm-12:00am').code, 'REVERSED');
  const mid = validateDeliveryWindow('12:00am-12:00pm');
  eq('midnight to noon is a window', mid.kind, 'WINDOW');
  eq('  starting at minute 0', mid.start, 0);
  eq('  ending at noon', mid.end, 720);
  const noon = validateDeliveryWindow('12:00pm-3:00pm', JUNIOR);
  eq('noon to 3 is a window', noon.ok, true);
  eq('  from 720', noon.start, 720);
  const amb = validateDeliveryWindow('between 7 and 8', JUNIOR);
  eq('an hour with no AM/PM is asked about, not called backwards', amb.code, 'AMBIGUOUS');
  ok('  offering both readings', /7:00 AM–8:00 AM/.test(amb.says) && /7:00 PM–8:00 PM/.test(amb.says), amb.says);
}

console.log('\n== one-sided windows stay valid while any day is left ==');
{
  eq('after 4 PM is fine', validateDeliveryWindow('after 4:00pm', JUNIOR).kind, 'AFTER');
  eq('before 1 PM is fine', validateDeliveryWindow('before 1:00pm', JUNIOR).kind, 'BEFORE');
  eq('after 9 PM leaves no day', validateDeliveryWindow('after 9:00pm', JUNIOR).code, 'OUTSIDE_DAY');
  eq('before 6 AM leaves no day', validateDeliveryWindow('before 6:00am', JUNIOR).code, 'OUTSIDE_DAY');
  eq('after 7:30 PM cannot fit a Junior before 8', validateDeliveryWindow('after 7:30pm', JUNIOR).code, 'TOO_SHORT');
  eq('"not after 10am" means BEFORE ten and is stored that way',
     validateDeliveryWindow('not after 10:00am').canonical, 'before 10:00am');
}

console.log('\n== the two typed boxes ==');
{
  const v = validateWindowPair('21:00', '13:00', JUNIOR);
  eq('21:00 / 13:00 is reversed', v.code, 'REVERSED');
  eq('  the message names the customer\'s own times', v.says,
     'Latest time must be after earliest time. For 1 PM–9 PM, enter 1 PM first.');
  eq('13:00 / 21:00 is a window', validateWindowPair('13:00', '21:00', JUNIOR).canonical, '1:00pm-9:00pm');
  eq('13:00 / blank is AFTER', validateWindowPair('13:00', '', JUNIOR).canonical, 'after 1:00pm');
  eq('blank / 17:30 is BEFORE', validateWindowPair('', '17:30', JUNIOR).canonical, 'before 5:30pm');
  eq('blank / blank is no promise', validateWindowPair('', '', JUNIOR).kind, 'NONE');
  eq('nonsense is not a time', validateWindowPair('soon', '', JUNIOR).code, 'NOT_A_TIME');
}

console.log('\n== a customer\'s own words are kept, not refused ==');
{
  const w = validateDeliveryWindow('anytime except 11-1', JUNIOR);
  eq('an exclusion is words', w.kind, 'WORDS');
  eq('  kept verbatim', w.canonical, 'anytime except 11-1');
  eq('two alternatives are words', validateDeliveryWindow('8-9 or 5-6', JUNIOR).kind, 'WORDS');
  eq('"1-9pm" borrows the meridiem the way a person reads it',
     validateDeliveryWindow('1-9pm', JUNIOR).canonical, '1:00pm-9:00pm');
  eq('a blank is no promise', validateDeliveryWindow('', JUNIOR).kind, 'NONE');
  eq('  previewed as such', windowPreview('NONE'), 'Any time that day');
}

/* ==========================================================================
   2. EVERY DOOR THE API HAS
   ========================================================================== */

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\n   (no dev server — the API half of this suite needs one)');
  failures++;
  console.log('FAIL the API half of this suite could not run');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures);
  process.exit(1);
}

const [DAY, DAY2] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5807, count: 2 });
const stamp = String(Date.now()).slice(-6);
const orderBody = (name, extra) => ({
  source_type: 'MANUAL', submission_id: 'sub_' + name.replace(/\W/g, '') + stamp + Math.random().toString(36).slice(2, 6),
  customer_name: name + ' ' + stamp, phone: '(555) 010-01' + String(Math.floor(Math.random() * 90) + 10),
  address: '1 Window Test Ln, Ball Ground, GA 30107',
  items: [{ package: 'JUNIOR', quantity: 1 }], service: 'STACKED',
  requested_date: DAY, ...extra
});
async function orderCount() {
  const r = await req('/api/operator/orders');
  const list = (r.data && (r.data.orders || r.data)) || [];
  return Array.isArray(list) ? list.length : -1;
}
async function readOrder(id) {
  const r = await req('/api/operator/orders/' + id);
  return (r.data && (r.data.order || r.data)) || {};
}

console.log('\n== create: a reversed window is refused and nothing is written ==');
{
  const before = await orderCount();
  const r = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA Reversed', { time_commitment: '9:00pm-1:00pm' }) });
  eq('the create is refused', r.status, 400);
  ok('  with the owner\'s sentence', /Latest time must be after earliest time/.test(JSON.stringify(r.data || {})), r.data);
  eq('  pointing at the latest-time box', r.data && r.data.error && r.data.error.field, 'to');
  eq('  and no order was created', await orderCount(), before);

  const eqr = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA Equal', { time_commitment: '1:00pm-1:00pm' }) });
  eq('equal times are refused', eqr.status, 400);
  const short = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA Short', { time_commitment: '1:00pm-1:20pm' }) });
  eq('a window too short for a Junior is refused', short.status, 400);
  ok('  naming the service time', /takes about \d+ minutes/.test(JSON.stringify(short.data || {})), short.data);
  const late = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA Late', { time_commitment: 'after 9:00pm' }) });
  eq('after 9 PM is refused', late.status, 400);
  const early = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA Early', { time_commitment: 'before 6:00am' }) });
  eq('before 6 AM is refused', early.status, 400);
  eq('  still nothing written', await orderCount(), before);

  /* The Operator form sends the same text in time_window too. The check has
     to read either, or the second door stays open. */
  const viaWindow = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA ViaWindow', { time_window: '9:00pm-1:00pm' }) });
  eq('a reversed time_window is refused as well', viaWindow.status, 400);
}

let goodId = null;
console.log('\n== create: the right way round is stored canonically ==');
{
  const r = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA Good', { time_commitment: '1-9pm', time_window: '1-9pm' }) });
  eq('created', r.status, 200);
  goodId = r.data && r.data.order_id;
  const o = await readOrder(goodId);
  eq('  stored as the shape the planner reads', o.time_commitment, '1:00pm-9:00pm');
  const side = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA OneSided', { time_commitment: 'after 4:00pm' }) });
  eq('one-sided is accepted', side.status, 200);
  const words = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA Words', { time_commitment: 'anytime except 11-1' }) });
  eq('a customer\'s own words are accepted', words.status, 200);
  eq('  and kept verbatim', (await readOrder(words.data.order_id)).time_commitment, 'anytime except 11-1');
}

console.log('\n== the same rule on daylight-saving dates ==');
{
  for (const date of ['2026-11-01', '2027-03-14']) {
    const bad = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA DST bad', { requested_date: date, time_commitment: '9:00pm-1:00pm' }) });
    eq(date + ': reversed is still reversed', bad.status, 400);
    const good = await req('/api/operator/orders', { method: 'POST', body: orderBody('QA DST ok', { requested_date: date, time_commitment: '1:00pm-9:00pm' }) });
    eq(date + ': the right way round is fine', good.status, 200);
    eq('  and stored on the same day, never rolled', (await readOrder(good.data.order_id)).time_commitment, '1:00pm-9:00pm');
  }
}

console.log('\n== edit: a reversed window is refused and the order is untouched ==');
{
  const o = await readOrder(goodId);
  const r = await req('/api/operator/orders/' + goodId, { method: 'PATCH',
    body: { expected_revision: o.revision, time_commitment: '9:00pm-1:00pm', time_window: '9:00pm-1:00pm' } });
  eq('the edit is refused', r.status, 400);
  eq('  pointing at the latest-time box', r.data && r.data.error && r.data.error.field, 'to');
  eq('  the stored window is unchanged', (await readOrder(goodId)).time_commitment, '1:00pm-9:00pm');
  eq('  and the revision did not move', (await readOrder(goodId)).revision, o.revision);

  const good = await req('/api/operator/orders/' + goodId, { method: 'PATCH',
    body: { expected_revision: o.revision, time_commitment: '2:00pm-6:00pm', time_window: '2:00pm-6:00pm' } });
  eq('a valid change is accepted', good.status, 200);
  eq('  and stored canonically', (await readOrder(goodId)).time_commitment, '2:00pm-6:00pm');

  const o2 = await readOrder(goodId);
  const tooShort = await req('/api/operator/orders/' + goodId, { method: 'PATCH',
    body: { expected_revision: o2.revision, time_commitment: '2:00pm-2:10pm' } });
  eq('a window that no longer fits the package is refused', tooShort.status, 400);
  const cleared = await req('/api/operator/orders/' + goodId, { method: 'PATCH',
    body: { expected_revision: o2.revision, time_commitment: null, time_window: null } });
  eq('clearing the window is allowed', cleared.status, 200);
}

console.log('\n== import: a contradictory window from a sheet is kept as words and flagged ==');
{
  const r = await req('/api/operator/import', { method: 'POST', body: {
    source_type: 'SOURCE_B',
    rows: [{ source_key: 'qa-window-' + stamp, customer_name: 'QA Imported Window ' + stamp,
             phone: '(555) 010-0177', address: '2 Window Test Ln, Ball Ground, GA 30107',
             package: 'Junior', service: 'Stacked', requested_date: DAY2, time_commitment: '9pm-1pm' }]
  } });
  eq('the row is imported (a customer is never dropped over a time)', r.status, 200);
  const row = r.data && r.data.results && r.data.results[0];
  ok('  and the import says the window needs a person', !!(row && row.review_flag), row);
  const o = row && row.order_id ? await readOrder(row.order_id) : {};
  eq('  the contradiction was not stored as a promise', o.time_commitment, null);
  ok('  the customer\'s words are still on the order', /9pm-1pm/.test(String(o.notes || '')), o.notes);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
