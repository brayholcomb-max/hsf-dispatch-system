/* FILL MY SPACE SAVES, AND MOVES (sat-casey P0, 2026-09-29)
 *
 * A real "Just fill my space" website order (Casey) could not be moved to Saturday 10/3. The
 * order sat exactly as FM1 intake leaves it: package CUSTOM, one order_items line CUSTOM ×1 with
 * custom_pieces NULL, $0 due, NEW. Every Operator SAVE sends the order's lines back, and both the
 * sheet ("A CUSTOM line needs a piece count.") and the server ("A CUSTOM line needs its piece
 * count.") refused a CUSTOM line with no count — so no field of that order, the date included,
 * could ever be saved.
 *
 * THE RULE NOW: saving is not planning.
 *   - SAVE never forces a final quantity. A blank count is FILL MY SPACE / QUANTITY TBD and stays
 *     so: no invented piece count, no invented price, nothing else on the order lost.
 *   - Planning needs an estimate. Until one is entered the Saturday preflight, the approval gate
 *     and TODAY say PLANNING QUANTITY NEEDED (the existing readiness mechanism, reason
 *     CUSTOM_NEEDS_PIECES) and the order stays saved and dated.
 *   - The estimate is the existing custom_pieces (what the day is approved at); the FINAL count
 *     still comes from the driver at CUSTOMER SAID STOP and reprices payment, the stop, the ledger
 *     and the day's review (LD-1 / LD-3).
 *   - A count that is typed must be real (whole, 1 or more), and a completed, counted delivery
 *     can have its count corrected but never erased.
 *
 * Invented ZZ customers, 555 numbers and invented streets only.
 *     node tests/backend/fill-my-space-save.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [SAT, SAT2] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9641, count: 2 });
/* The Wednesday before, the way Casey's order asked for 9/30 and is being moved to Saturday 10/3. */
const WED = new Date(Date.parse(SAT + 'T12:00:00Z') - 3 * 86400000).toISOString().slice(0, 10);
const priceOf = async (pieces) => {
  const p = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED' } });
  return Number(p.data && p.data.amount_due_cents);
};
const linesOf = (id) => sql(`SELECT COALESCE(group_concat(package || ':' || quantity || ':' || COALESCE(custom_pieces,'-'), ','), '')
  FROM (SELECT * FROM order_items WHERE order_id = ${lit(id)} ORDER BY seq)`);
const row = (id) => JSON.parse(sql(`SELECT json_object('requested_date', requested_date, 'planned_date', planned_date,
  'phone', phone, 'notes', notes, 'customer_name', customer_name, 'address', address, 'package', package,
  'custom_pieces', custom_pieces, 'amount_due_cents', amount_due_cents, 'order_status', order_status,
  'amount_override_cents', amount_override_cents, 'placement_access', placement_access, 'service', service)
  FROM orders WHERE id = ${lit(id)}`));

/* Exactly what the Operator's order sheet sends on SAVE (operator.js, openOrderSheet onSave),
   built from what GET returns — the items the sheet opens with, untouched. */
async function sheetSave(id, change = {}, itemsOverride = null) {
  const got = (await req('/api/operator/orders/' + id)).data;
  const o = got.order;
  const items = itemsOverride || (got.items || []).map((l) => {
    const it = { package: l.package, quantity: Number(l.quantity) || 1 };
    if (l.package === 'CUSTOM') it.custom_pieces = l.custom_pieces === null || l.custom_pieces === undefined ? null : Number(l.custom_pieces);
    return it;
  });
  return req('/api/operator/orders/' + id, { method: 'PATCH', body: {
    expected_revision: o.revision, items,
    customer_name: o.customer_name, phone: o.phone, email: o.email || null, address: o.address,
    requested_date: o.requested_date, planned_date: o.planned_date || null, service: o.service || null,
    time_window: o.time_commitment || o.time_window || null, time_commitment: o.time_commitment || o.time_window || null,
    expected_home: o.expected_home || null, placement_access: o.placement_access || null,
    review_status: o.review_status || null, payment_preference: o.payment_preference || null,
    preferred_driver_id: null,
    amount_override_cents: o.amount_override_cents === null || o.amount_override_cents === undefined ? null : o.amount_override_cents,
    amount_override_reason: o.amount_override_reason || null,
    notes: o.notes || null, order_status: o.order_status || null, ...change } });
}

/* A fill-my-space order, arriving the way the live one did: the website's own wording, through
   the real intake bridge (FM1), for the Wednesday. */
async function websiteFill(tag, n, extra = {}) {
  await req('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: 'zz-fms-' + stamp,
    sheet_name: 'Orders', rows: [{ row_number: 8100 + n, values: {
      'Submitted At': '2026-09-28 18:12:00', 'Customer Name': 'ZZ Fillspace ' + tag + ' ' + stamp,
      'Phone': '(555) 016-' + String(2100 + n), 'Delivery Address': (700 + n) + ' Zzfill Hollow Rd, Cumming',
      'Preferred Date': WED, 'Stacking': 'Stack neatly', 'Stack Location': 'Left of the garage',
      'Line Items': 'Custom — Fill the space shown on arrival — measured and priced on delivery',
      'Has Custom': 'Yes — Fill the space shown on arrival — measured and priced on delivery', ...extra } }] } });
  return sql(`SELECT id FROM orders WHERE customer_name = ${lit('ZZ Fillspace ' + tag + ' ' + stamp)}`);
}

const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Fillspace Driver ' + stamp,
  phone: '(555) 016-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = drv.data && drv.data.driver_id, DTOK = drv.data && drv.data.device_token;
await giveTruck(call, DRV, { capacity_juniors: 6 });
for (const d of [SAT, SAT2]) await req('/api/operator/availability', { body: { date: d, driver_id: DRV, response: 'YES' } });

console.log('\n== the production shape: FILL MY SPACE, no count, $0, NEW, asked for the Wednesday ==');
const CASEY = await websiteFill('Casey', 1);
ok('the fill-my-space order arrived', !!CASEY);
eq('one CUSTOM line with no count (the live row\'s shape)', linesOf(CASEY), 'CUSTOM:1:-');
const r0 = row(CASEY);
eq('package CUSTOM, $0 due, NEW, for the Wednesday', [r0.package, r0.amount_due_cents, r0.order_status, r0.requested_date],
  ['CUSTOM', 0, 'NEW', WED]);
const opened = (await req('/api/operator/orders/' + CASEY)).data;
eq('the order sheet opens it with the CUSTOM line and an empty count', (opened.items || []).map((l) => [l.package, l.custom_pieces ?? null]), [['CUSTOM', null]]);

console.log('\n== 1. move the date of an unmeasured fill-my-space order, SAVE ==');
/* THE BUG: old code answered 400 "A CUSTOM line needs its piece count." to this exact request. */
const moved = await sheetSave(CASEY, { requested_date: SAT, planned_date: SAT });
eq('SAVE with the new date goes through', [moved.status, moved.data && moved.data.error], [200, undefined]);
const r1 = row(CASEY);
eq('the order is now for Saturday', [r1.requested_date, r1.planned_date], [SAT, SAT]);
eq('it is still FILL MY SPACE: one CUSTOM line, count still TBD', linesOf(CASEY), 'CUSTOM:1:-');
eq('no invented count on the order either', r1.custom_pieces, null);
eq('no invented price: still $0 until counted', r1.amount_due_cents, 0);
eq('nothing else lost: name, address, stack location, status', [r1.customer_name, r1.address, r1.placement_access, r1.order_status],
  [r0.customer_name, r0.address, r0.placement_access, 'NEW']);
const summary1 = (await req('/api/operator/orders/' + CASEY)).data.items_summary;
ok('the order still reads as fill my space, not measured yet', /fill my space/i.test(String(summary1)), summary1);

console.log('\n== 2. an ordinary edit (phone, notes) on the same unmeasured order, SAVE ==');
const edited = await sheetSave(CASEY, { phone: '(555) 016-2999', notes: 'ZZ fixture: gate code 0000, dog is friendly' });
eq('SAVE of a phone and a note goes through', [edited.status, edited.data && edited.data.error], [200, undefined]);
const r2 = row(CASEY);
eq('the phone and the note are saved', [r2.phone, r2.notes], ['(555) 016-2999', 'ZZ fixture: gate code 0000, dog is friendly']);
eq('and the date, the line and the $0 are untouched', [r2.planned_date, linesOf(CASEY), r2.amount_due_cents], [SAT, 'CUSTOM:1:-', 0]);

console.log('\n== 3. an agreed dollar amount on a fill-my-space line, no count ==');
/* The model's fixed amount is the order-level override (amount_override_cents + a reason). */
const FIXED = await websiteFill('Fixed', 2);
const fixed = await sheetSave(FIXED, { requested_date: SAT2, planned_date: SAT2,
  amount_override_cents: 18000, amount_override_reason: 'ZZ fixture: agreed $180 for the space' });
eq('SAVE with an agreed $180 and a blank count goes through', [fixed.status, fixed.data && fixed.data.error], [200, undefined]);
const r3 = row(FIXED);
eq('the agreed amount is the price; the count stays TBD', [r3.amount_due_cents, r3.amount_override_cents, linesOf(FIXED)], [18000, 18000, 'CUSTOM:1:-']);
const pfFixed = (await req('/api/operator/saturday-preflight?date=' + SAT2)).data.preflight;
const fixedBlock = (pfFixed.blockers || []).find((b) => (b.order_ids || []).includes(FIXED));
ok('the priced-but-unsized order is still held for its PLANNING QUANTITY, not called unpriced',
  !!fixedBlock && /PLANNING QUANTITY NEEDED/.test(fixedBlock.says), pfFixed.blockers);

console.log('\n== 4. a count that is typed must be a real one ==');
for (const [bad, why] of [[0, 'zero'], [-5, 'negative'], [2.5, 'a fraction']]) {
  const r = await sheetSave(FIXED, {}, [{ package: 'CUSTOM', quantity: 1, custom_pieces: bad }]);
  eq('a count of ' + bad + ' (' + why + ') is refused', r.status, 400);
}
eq('refusals changed nothing', linesOf(FIXED), 'CUSTOM:1:-');
const badPrice = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 0 }], service: 'STACKED' } });
eq('the price preview refuses a zero count too', badPrice.status, 400);
const tbdPrice = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: null }], service: 'STACKED' } });
eq('a blank count previews as quantity TBD', [tbdPrice.status, tbdPrice.data && tbdPrice.data.quantity_tbd], [200, true]);
const stdPieces = await sheetSave(FIXED, {}, [{ package: 'JUNIOR', quantity: 1, custom_pieces: 50 }]);
eq('a standard package still never takes a count', stdPieces.status, 400);

console.log('\n== 5. planning and approval with no planning quantity ==');
const pf = (await req('/api/operator/saturday-preflight?date=' + SAT)).data.preflight;
const blk = (pf.blockers || []).find((b) => b.code === 'ORDER_NOT_PRICED');
ok('the Saturday preflight holds the day for it', !!blk && (blk.order_ids || []).includes(CASEY), pf.blockers);
ok('  saying PLANNING QUANTITY NEEDED', !!blk && /PLANNING QUANTITY NEEDED/.test(blk.says), blk);
ok('  and that the final count still comes from CUSTOMER SAID STOP', !!blk && /CUSTOMER SAID STOP/.test(blk.says), blk);
ok('  and what to do: enter an estimated number of pieces', !!blk && /estimated number of pieces/.test(blk.do_this), blk);
eq('the day does not read READY', pf.state === 'READY_TO_SEND', false);
const plan = (await req('/api/operator/plan?date=' + SAT)).data;
ok('a plan can still be drawn for the day', !!(plan && plan.plan), plan && plan.reason);
eq('drawing the plan did not write a count onto the order', [linesOf(CASEY), row(CASEY).custom_pieces], ['CUSTOM:1:-', null]);
const ap0 = await approveDay(call, SAT);
eq('approval is refused', ap0.ok, false);
const probs = JSON.stringify(ap0.data || {});
ok('  naming this order as PLANNING QUANTITY NEEDED', probs.includes(CASEY) && /PLANNING QUANTITY NEEDED/.test(probs), probs.slice(0, 500));
const r5 = row(CASEY);
eq('the order stays saved and scheduled: Saturday, NEW, count TBD, $0', [r5.planned_date, r5.order_status, linesOf(CASEY), r5.amount_due_cents],
  [SAT, 'NEW', 'CUSTOM:1:-', 0]);
eq('no route was sent', Number(sql(`SELECT COUNT(*) FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE s.order_id = ${lit(CASEY)} AND r.status = 'APPROVED'`)), 0);
/* TODAY, focused on this Saturday (the way the live card focuses the coming Saturday). */
const today = (await req('/api/operator/today?date=' + SAT + '&focus=' + SAT)).data || {};
const cycleText = JSON.stringify((today.saturday && today.saturday.cycle) || {});
/* The day card's ORDERS step counts it among the orders to answer (a thank-you text owed for a new
   order is said first when there is one; the Saturday preflight card above it names the planning
   quantity — asserted above and on screen in tests/browser/fill-my-space-sheet.browser.mjs). */
const cyc = (today.saturday && today.saturday.cycle) || {};
ok('TODAY\'s day card holds the ORDERS step open for it',
  cyc.stage === 'ORDERS' && cyc.concern && cyc.concern.code === 'ORDERS_TO_ANSWER' && cyc.concern.count >= 1, cyc.concern);
ok('  its words are the planning quantity when that is the only thing left, or the owed text first',
  /PLANNING QUANTITY NEEDED|thank-you text/.test(String(cyc.concern && cyc.concern.says)), cyc.concern);
ok('TODAY shows no internal code', !/CUSTOM_NEEDS_PIECES/.test(JSON.stringify({ s: today.saturday, n: today.needs_you })), today.saturday);
console.log('  TODAY day card: ' + cycleText.slice(0, 900));

console.log('\n== 6. the planning estimate, then the driver\'s count at CUSTOMER SAID STOP ==');
const EST = 150, COUNT = 180;
const estSaved = await sheetSave(CASEY, {}, [{ package: 'CUSTOM', quantity: 1, custom_pieces: EST }]);
eq('Lyle enters a planning estimate of ' + EST + ' and it saves', [estSaved.status, estSaved.data && estSaved.data.error], [200, undefined]);
const estCents = await priceOf(EST), countCents = await priceOf(COUNT);
eq('the approval estimate is priced from it', row(CASEY).amount_due_cents, estCents);
const pf2 = (await req('/api/operator/saturday-preflight?date=' + SAT)).data.preflight;
ok('the planning-quantity hold is gone', !(pf2.blockers || []).some((b) => (b.order_ids || []).includes(CASEY)), pf2.blockers);
const ap = await approveDay(call, SAT);
eq('the day approves', [ap.ok, ap.status], [true, 200]);
const cur = await req('/api/driver/route/current?date=' + SAT, { token: DTOK });
const stop = ((cur.data && cur.data.stops) || []).find((s) => s.order_id === CASEY) || {};
ok('the driver has the stop', !!stop.stop_id, cur.data);
eq('approved at the estimate', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stop.stop_id)}`)), estCents);
const ev = (type, payload) => ({ event_id: 'fms_' + type + '_' + stamp, route_stop_id: stop.stop_id,
  event_type: type, client_created_at: new Date().toISOString(), payload });
const sent = await req('/api/driver/events', { token: DTOK, body: { events: [
  ev('DELIVERED', { pieces: COUNT, pkg: 'Custom order', service: 'STACKED', at_door_dump: false, custom_pieces: COUNT }),
  ev('PAYMENT', { method: 'CASH', verified_amount_cents: countCents, tip_cents: 0, due_cents: countCents,
    custom_pieces: COUNT, service: 'STACKED', at_door_dump: false }),
  ev('COMPLETE', { pkg: 'Custom order', service: 'STACKED', at_door_dump: false, pieces: COUNT, custom_pieces: COUNT, issue: 'NONE' })
] } });
eq('the phone\'s CUSTOMER SAID STOP events are accepted', sent.status, 200);
eq('the stop completed', sql(`SELECT status FROM route_stops WHERE id = ${lit(stop.stop_id)}`), 'COMPLETE');
eq('the stop\'s amount is the counted price', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stop.stop_id)}`)), countCents);
eq('the order\'s amount is the counted price', row(CASEY).amount_due_cents, countCents);
eq('the ledger books the counted price', Number(sql(`SELECT COALESCE(SUM(amount_cents), -1) FROM revenue_entries WHERE route_stop_id = ${lit(stop.stop_id)} AND status <> 'VOID'`)), countCents);
eq('no payment mismatch for collecting exactly that', Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stop.stop_id)} AND type = 'PAYMENT_MISMATCH' AND resolved = 0`)), 0);
const rv = (await req('/api/operator/day-review?date=' + SAT)).data || {};
ok('the day\'s review (closeout) carries the counted price', JSON.stringify(rv).includes(String(countCents)) ||
  JSON.stringify(rv).includes((countCents / 100).toFixed(2)), JSON.stringify(rv).slice(0, 600));

console.log('\n== 4b. a completed, counted delivery keeps its count ==');
const linesDone = linesOf(CASEY);
eq('the order is COMPLETED', row(CASEY).order_status, 'COMPLETED');
const erase = await sheetSave(CASEY, { correction_reason: 'ZZ fixture: try to erase the count' },
  [{ package: 'CUSTOM', quantity: 1, custom_pieces: null }]);
eq('a correction that erases the counted pieces is refused', erase.status, 400);
eq('  and the counted line stands', linesOf(CASEY), linesDone);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
