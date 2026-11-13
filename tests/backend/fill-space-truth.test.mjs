/* FILL MY SPACE IS A TARGET, NOT A NUMBER (fill-my-space-2 P0, 2026-09-29)
 *
 * A real "fill my space" order (Casey) had its planning estimate entered — one CUSTOM line,
 * custom_pieces 275 — and from then on nothing told it apart from a customer who ordered exactly
 * 275 pieces. The Driver saw "275 pieces". The customer asked for their rack to be FILLED, and is
 * probably not home to say stop.
 *
 * Three quantities, kept apart:
 *   PLANNING ESTIMATE  order_items.custom_pieces (~275): truck capacity only, never a quote;
 *   LOAD RESERVE       what goes on the truck (a barn count of 325): never the estimate, never
 *                      the price, never the delivered quantity;
 *   ACTUAL COUNT       what the driver stacked at SPACE FULL: the quantity, the price, the payment,
 *                      the ledger, the completion and the closeout.
 * FILL_SPACE is explicit (orders.fill_mode, 0082): set by new website intake, or by the Operator.
 *
 * Owner matrix covered here (the Driver screens are in tests/browser/fill-space-driver.browser.mjs):
 *   1 website submission → durable FILL_SPACE     2 estimate edits keep FILL_SPACE
 *   5 SPACE FULL with nobody home, no approval    6/7 actual count below/above 275 wins the price
 *   8 a load reserve changes neither estimate nor final quantity
 *   10 the Operator order separates estimate / actual / final
 *   11 export, import and the route payload keep FILL_SPACE     12 a fixed-count CUSTOM is unchanged
 *
 * Invented ZZ customers, 555 numbers and invented streets only.
 *     node tests/backend/fill-space-truth.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { stopSeedFromSnapshot, planRouteSync, applyRouteSync } from '../../driver-sync.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
/* A query against a column an older build lacks answers SQL_ERROR, so the assertion fails by name. */
const sql = (q) => { try { return execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return 'SQL_ERROR'; } };
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { method, body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let d = null; try { d = JSON.parse(text); } catch { d = text; }
  return { status: r.status, data: d };
}
const call = (p, o = {}) => req(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });

/* ======================================================================== */
console.log('\n== 9 + 11. the phone keeps FILL_SPACE from the packet, and a live mark reaches an installed route ==');
{
  const snap = (fill) => ({ name: 'ZZ Fake Fill', address: '1 Zzfake Way', pkg: 'CUSTOM', service: 'STACKED',
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 275 }], route_version: 1, ...(fill ? { fill_mode: 'FILL_SPACE' } : {}) });
  const remote = (fill) => ({ route: { route_id: 'rte_zz', route_date: '2199-01-01', version: 1 },
    stops: [{ stop_id: 'stp_zz', order_id: 'ord_zz', stop_sequence: 1, load_index: 1, amount_due_display: '386.31', snapshot: snap(fill) }] });
  eq('the packet\'s FILL_SPACE becomes the stop\'s fillMySpace', [stopSeedFromSnapshot(remote(true).stops[0]).fillMySpace,
    stopSeedFromSnapshot(remote(false).stops[0]).fillMySpace], [true, false]);
  const makeStop = () => ({ id: 'local_zz', flow: {}, status: 'PENDING' });
  const inst = applyRouteSync({ stops: [] }, remote(false), planRouteSync({ stops: [] }, remote(false)), makeStop);
  const local = { sharedRoute: inst.sharedRoute, stops: inst.stops };
  eq('an unmarked route, same version, is up to date', planRouteSync(local, remote(false)).action, 'UP_TO_DATE');
  const p = planRouteSync(local, remote(true));
  eq('marked FILL_SPACE after the phone installed it: an update, same version', [p.action, p.update.length], ['UPDATE_AVAILABLE', 1]);
  const after = applyRouteSync(local, remote(true), p, makeStop);
  eq('  applied, the unstarted stop now says fill my space', after.stops[0].fillMySpace, true);
  eq('  and then it is up to date', planRouteSync({ sharedRoute: after.sharedRoute || local.sharedRoute, stops: after.stops }, remote(true)).action, 'UP_TO_DATE');
}

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const ESTIMATE = 275;
const [DAY_A, DAY_B, DAY_C] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9717, count: 3 });
const priceOf = async (pieces) => {
  const p = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED' } });
  return Number(p.data && p.data.amount_due_cents);
};
const fillOf = (id) => sql(`SELECT COALESCE(fill_mode, '-') FROM orders WHERE id = ${lit(id)}`);
const linesOf = (id) => sql(`SELECT COALESCE(group_concat(package || ':' || quantity || ':' || COALESCE(custom_pieces,'-'), ','), '')
  FROM (SELECT * FROM order_items WHERE order_id = ${lit(id)} ORDER BY seq)`);
const col = (id, c) => sql(`SELECT COALESCE(${c}, 'NULL') FROM orders WHERE id = ${lit(id)}`);

/* Exactly what the Operator's order sheet sends on SAVE (operator.js openOrderSheet), from GET. */
async function sheetSave(id, change = {}, itemsOverride = null) {
  const got = (await req('/api/operator/orders/' + id)).data;
  const o = got.order;
  const items = itemsOverride || (got.items || []).map((l) => {
    const it = { package: l.package, quantity: Number(l.quantity) || 1 };
    if (l.package === 'CUSTOM') it.custom_pieces = l.custom_pieces === null || l.custom_pieces === undefined ? null : Number(l.custom_pieces);
    return it;
  });
  return req('/api/operator/orders/' + id, { method: 'PATCH', body: {
    expected_revision: o.revision, items, fill_mode: o.fill_mode === 'FILL_SPACE' ? 'FILL_SPACE' : null,
    customer_name: o.customer_name, phone: o.phone, email: o.email || null, address: o.address,
    requested_date: o.requested_date, planned_date: o.planned_date || null, service: o.service || null,
    time_window: o.time_commitment || o.time_window || null, time_commitment: o.time_commitment || o.time_window || null,
    expected_home: o.expected_home || null, placement_access: o.placement_access || null,
    review_status: o.review_status || null, payment_preference: o.payment_preference || null,
    preferred_driver_id: null, amount_override_cents: o.amount_override_cents ?? null,
    amount_override_reason: o.amount_override_reason || null,
    notes: o.notes || null, order_status: o.order_status || null, ...change } });
}

async function websiteRow(tag, n, day, lineItems) {
  await req('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: 'zz-fst-' + stamp,
    sheet_name: 'Orders', rows: [{ row_number: 9300 + n, values: {
      'Submitted At': '2026-09-29 09:12:00', 'Customer Name': 'ZZ Fillspace ' + tag + ' ' + stamp,
      'Phone': '(555) 017-' + String(2100 + n), 'Delivery Address': (800 + n) + ' Zzfilltruth Ln, Cumming',
      'Preferred Date': day, 'Stacking': 'Stack neatly', 'Stack Location': 'The rack by the back door',
      'Line Items': lineItems, 'Has Custom': /custom/i.test(lineItems) ? 'Yes — ' + lineItems : 'No' } }] } });
  return sql(`SELECT id FROM orders WHERE customer_name = ${lit('ZZ Fillspace ' + tag + ' ' + stamp)}`);
}
const FILL_WORDS = 'Custom — Fill the space shown on arrival — measured and priced on delivery';

async function driverFor(tag, i, days) {
  const d = await req('/api/operator/drivers', { body: { display_name: 'ZZ Fillspace Driver ' + tag + ' ' + stamp,
    phone: '(555) 018-' + String(3100 + i), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  await giveTruck(call, id, { capacity_juniors: 6 });
  for (const day of days) await req('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
  return { id, token: d.data && d.data.device_token };
}

/* ======================================================================== */
console.log('\n== 1. a website "fill my space" submission becomes a durable FILL_SPACE ==');
const WEB = await websiteRow('Web', 1, DAY_A, FILL_WORDS);
ok('the website order arrived', !!WEB);
eq('it is FILL_SPACE from intake, with no invented count', [fillOf(WEB), linesOf(WEB)], ['FILL_SPACE', 'CUSTOM:1:-']);
const MIXWEB = await websiteRow('Mixweb', 2, DAY_A, '1x Junior — $295 | ' + FILL_WORDS);
eq('a Junior + fill-my-space cart is FILL_SPACE too, both lines kept', [fillOf(MIXWEB), linesOf(MIXWEB)], ['FILL_SPACE', 'JUNIOR:1:-,CUSTOM:1:-']);
const STICKS = await websiteRow('Sticks', 3, DAY_A, 'Custom — ~120 sticks (est. $172.14, subject to change)');
eq('a website custom with a stated stick count is NOT fill-my-space (explicit, never inferred)', [fillOf(STICKS), linesOf(STICKS)], ['-', 'CUSTOM:1:120']);
const JR = await websiteRow('Junior', 4, DAY_A, '1x Junior — $295');
eq('a plain Junior is untouched', fillOf(JR), '-');

console.log('\n== 2. the planning estimate is entered and edited; FILL_SPACE survives every save ==');
const e1 = await sheetSave(WEB, {}, [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }]);
eq('Lyle enters the planning estimate of 275 on the sheet', e1.status, 200);
eq('still FILL_SPACE, estimate 275', [fillOf(WEB), linesOf(WEB)], ['FILL_SPACE', 'CUSTOM:1:275']);
const beforeRev = Number(col(WEB, 'revision'));
const e2 = await req('/api/operator/orders/' + WEB, { method: 'PATCH', body: { expected_revision: beforeRev,
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 260 }] } });
eq('an API edit that does not mention fill_mode (estimate 260) saves', e2.status, 200);
eq('  and FILL_SPACE is not erased by it', [fillOf(WEB), linesOf(WEB)], ['FILL_SPACE', 'CUSTOM:1:260']);
const e3 = await sheetSave(WEB, { notes: 'ZZ fixture: rack is on the left' }, [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }]);
eq('back to 275 with a note, on the sheet', [e3.status, fillOf(WEB), linesOf(WEB)], [200, 'FILL_SPACE', 'CUSTOM:1:275']);
eq('the estimate never became a quote', col(WEB, 'quoted_amount_cents'), 'NULL');
const g2 = (await req('/api/operator/orders/' + WEB)).data;
ok('the order summary calls 275 a planning estimate, not the quantity',
  /fill my space · planning estimate ~275/.test(String(g2.items_summary)) && !/\(275 pieces\)/.test(String(g2.items_summary)), g2.items_summary);
const junk = await req('/api/operator/orders/' + JR, { method: 'PATCH', body: { fill_mode: 'FILL_SPACE' } });
eq('FILL_SPACE is refused on an order with no CUSTOM line', [junk.status, fillOf(JR)], [400, '-']);
const bad = await req('/api/operator/orders/' + WEB, { method: 'PATCH', body: { fill_mode: 'SOMETIMES' } });
eq('an unknown fill_mode is refused', bad.status, 400);

console.log('\n== CASEY: an existing order (estimate 275, no marker) is marked by the supported PATCH ==');
const drvA = await driverFor('A', 1, [DAY_A]);
const CASEY = (await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'zz-casey-' + stamp,
  customer_name: 'ZZ Fillspace Casey ' + stamp, phone: '(555) 017-2999', address: '899 Zzfilltruth Ln, Cumming',
  service: 'STACKED', requested_date: DAY_A, planned_date: DAY_A, expected_home: 'NO', source_timestamp: new Date().toISOString(),
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }] } })).data.order_id;
eq('Casey-shaped order: CUSTOM 275, not marked (the production state today)', [fillOf(CASEY), linesOf(CASEY)], ['-', 'CUSTOM:1:275']);
/* Tidy DAY_A to the orders this suite drives through a route. */
for (const id of [MIXWEB, STICKS, JR]) sql(`UPDATE orders SET requested_date = ${lit(DAY_C)}, planned_date = ${lit(DAY_C)} WHERE id = ${lit(id)}`);
sql(`UPDATE orders SET requested_date = ${lit(DAY_B)}, planned_date = ${lit(DAY_B)} WHERE id = ${lit(WEB)}`);
const ap = await approveDay(call, DAY_A);
eq('Casey\'s day is approved before anybody marks it', ap.ok, true);
const curBefore = await req('/api/driver/route/current?date=' + DAY_A, { token: drvA.token });
const stopA = ((curBefore.data && curBefore.data.stops) || []).find((s) => s.order_id === CASEY) || {};
eq('the route packet does not claim fill-my-space yet', (stopA.snapshot || {}).fill_mode ?? null, null);
const rev = Number(col(CASEY, 'revision'));
const mark = await req('/api/operator/orders/' + CASEY, { method: 'PATCH', body: { expected_revision: rev, fill_mode: 'FILL_SPACE' } });
eq('PATCH { expected_revision, fill_mode: "FILL_SPACE" } marks it', [mark.status, fillOf(CASEY)], [200, 'FILL_SPACE']);
eq('  without touching the estimate, the price or the quote', [linesOf(CASEY), col(CASEY, 'quoted_amount_cents')], ['CUSTOM:1:275', 'NULL']);
eq('  and it is not a logistics change: no re-approval', [mark.data && mark.data.needs_reapproval, mark.data && mark.data.affects_route], [false, false]);
eq('  and the change is on the record', sql(`SELECT after_value FROM order_changes WHERE order_id = ${lit(CASEY)} AND field = 'fill_mode'`), 'FILL_SPACE');

console.log('\n== 11. the route payload, the export and the import keep FILL_SPACE ==');
const cur = await req('/api/driver/route/current?date=' + DAY_A, { token: drvA.token });
const stop = ((cur.data && cur.data.stops) || []).find((s) => s.order_id === CASEY) || {};
eq('the SAME approved route now hands the phone FILL_SPACE (read live, no re-approval)', (stop.snapshot || {}).fill_mode, 'FILL_SPACE');
eq('  with the estimate still on the CUSTOM line for truck planning', ((stop.snapshot || {}).items || []).map((i) => [i.package, i.custom_pieces]), [['CUSTOM', ESTIMATE]]);
const exp = (await req('/api/operator/export?entity=orders')).data;
const expRow = ((exp && exp.rows) || []).find((r) => r.id === CASEY) || {};
eq('the orders export carries fill_mode', expRow.fill_mode, 'FILL_SPACE');
const csv = await req('/api/operator/export-business-data?file=orders.csv');
const csvText = String(csv.data || '');
const csvHead = csvText.split('\n')[0];
const csvRow = csvText.split('\n').find((l) => l.includes(CASEY)) || '';
ok('orders.csv has a fill_mode column and Casey\'s row says FILL_SPACE', /"fill_mode"/.test(csvHead) && /FILL_SPACE/.test(csvRow), csvHead.slice(0, 300));
const itemsCsv = String((await req('/api/operator/export-business-data?file=order_items.csv')).data || '');
ok('order_items.csv marks the CUSTOM line FILL_SPACE', (itemsCsv.split('\n').find((l) => l.includes(CASEY)) || '').includes('FILL_SPACE'), itemsCsv.split('\n')[0]);
const imp = await req('/api/operator/import', { body: { rows: [{ customer_name: 'ZZ Fillspace Pasted ' + stamp,
  phone: '(555) 017-2888', address: '870 Zzfilltruth Ln, Cumming', package: FILL_WORDS, requested_date: DAY_C,
  source_key: 'zz-fst-paste-' + stamp }] } });
const PASTED = sql(`SELECT id FROM orders WHERE customer_name = ${lit('ZZ Fillspace Pasted ' + stamp)}`);
eq('the manual website import (paste) marks a fill-my-space row FILL_SPACE', [imp.status, fillOf(PASTED)], [200, 'FILL_SPACE']);
const replay = await websiteRow('Web', 1, DAY_B, FILL_WORDS);
eq('a replayed website row changes nothing', [replay, fillOf(WEB), linesOf(WEB)], [WEB, 'FILL_SPACE', 'CUSTOM:1:275']);

console.log('\n== 8. a LOAD RESERVE of 325 on the truck is not the estimate and not the delivered quantity ==');
const routeId = cur.data && cur.data.route && cur.data.route.route_id;
const bev = ((cur.data && cur.data.route && cur.data.route.barn_events) || []).find((e) => Number(e.load_index) === 1) || {};
eq('the day\'s only load is its final COUNT load', bev.count, 'COUNT');
const loaded = await req('/api/driver/load', { token: drvA.token, body: { route_id: routeId, load_index: 1,
  event: 'LOAD_COUNTED', counted_pieces: 325, write_key: 'zz-fst-load-' + stamp } });
eq('the driver records 325 counted onto the truck (a full Tacoma, nobody can reload)', loaded.status, 200);
eq('the planning estimate is still 275', linesOf(CASEY), 'CUSTOM:1:275');

console.log('\n== 5 + 7. nobody home: SPACE FULL at 312 (above 275), not paid ==');
const ABOVE = 312;
const aboveCents = await priceOf(ABOVE);
const ev = (id, type, payload) => ({ event_id: 'fst_' + type + '_' + id + '_' + stamp, route_stop_id: id,
  event_type: type, client_created_at: new Date().toISOString(), payload });
/* Exactly what the Driver app sends after SPACE FULL → CONFIRM ACTUAL COUNT, then UNPAID. */
const sent = await req('/api/driver/events', { token: drvA.token, body: { events: [
  ev(stop.stop_id, 'DELIVERED', { pieces: ABOVE, pkg: 'FILL MY SPACE', service: 'STACKED', at_door_dump: false,
    custom_pieces: ABOVE, count_basis: 'SPACE_FULL', counted_loads: 6 }),
  ev(stop.stop_id, 'PAYMENT', { method: 'UNPAID', verified_amount_cents: null, tip_cents: 0, due_cents: aboveCents,
    custom_pieces: ABOVE, service: 'STACKED', at_door_dump: false }),
  ev(stop.stop_id, 'COMPLETE', { pkg: 'FILL MY SPACE', service: 'STACKED', at_door_dump: false, pieces: ABOVE,
    custom_pieces: ABOVE, count_basis: 'SPACE_FULL', issue: 'NONE' })
] } });
eq('the phone\'s SPACE FULL events are accepted', sent.status, 200);
eq('the stop is complete', sql(`SELECT status FROM route_stops WHERE id = ${lit(stop.stop_id)}`), 'COMPLETE');
eq('FINAL PRICE (stop) = price of the actual 312, not 275, not 325', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stop.stop_id)}`)), aboveCents);
eq('FINAL PRICE (order)', Number(col(CASEY, 'amount_due_cents')), aboveCents);
eq('LEDGER books the actual count\'s price', Number(sql(`SELECT COALESCE(SUM(amount_cents), -1) FROM revenue_entries WHERE route_stop_id = ${lit(stop.stop_id)} AND status <> 'VOID'`)), aboveCents);
eq('PAYMENT: recorded as UNPAID — the existing follow-up path', sql(`SELECT UPPER(method) FROM payment_status WHERE route_stop_id = ${lit(stop.stop_id)}`), 'UNPAID');
eq('  and the Operator is asked to follow it up (the UNPAID problem)', Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stop.stop_id)} AND type = 'UNPAID' AND resolved = 0`)), 1);
eq('  and no payment mismatch was invented', Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stop.stop_id)} AND type = 'PAYMENT_MISMATCH' AND resolved = 0`)), 0);
const payloads = sql(`SELECT group_concat(event_payload_json, ' ') FROM completion_events WHERE route_stop_id = ${lit(stop.stop_id)}`);
ok('NO customer-approval claim: no CUSTOMER_SAID_STOP, no "said stop", no approval', !/CUSTOMER_SAID_STOP|said stop|approv|accept/i.test(payloads), payloads);
eq('the completion records SPACE FULL as what ended the fill', sql(`SELECT json_extract(event_payload_json, '$.count_basis') FROM completion_events WHERE route_stop_id = ${lit(stop.stop_id)} AND event_type = 'COMPLETE'`), 'SPACE_FULL');
eq('the estimate is STILL 275 and the quote still empty', [linesOf(CASEY), col(CASEY, 'quoted_amount_cents'), fillOf(CASEY)], ['CUSTOM:1:275', 'NULL', 'FILL_SPACE']);

console.log('\n== 10. the Operator order separates estimate / actual / final ==');
const g = (await req('/api/operator/orders/' + CASEY)).data;
const t = g.custom_truth || {};
eq('custom_truth: FILL_SPACE, estimate 275, actual 312 (SPACE FULL), final = price(312)',
  [t.fill_mode, t.planning_estimate_pieces, t.actual_count, t.count_basis, t.final_price_cents],
  ['FILL_SPACE', ESTIMATE, ABOVE, 'SPACE_FULL', aboveCents]);
eq('  the final price display is the ledger figure', t.final_price_display, (aboveCents / 100).toFixed(2));
const rv = (await req('/api/operator/day-review?date=' + DAY_A)).data || {};
ok('CLOSEOUT (day review) carries the actual count\'s price', JSON.stringify(rv).includes((aboveCents / 100).toFixed(2)) ||
  JSON.stringify(rv).includes(String(aboveCents)), JSON.stringify(rv).slice(0, 400));

console.log('\n== 6. customer home, below the estimate: 240 wins the price (CASH) ==');
const drvB = await driverFor('B', 2, [DAY_B]);
const apB = await approveDay(call, DAY_B);
eq('the website order\'s day is approved', apB.ok, true);
const curB = await req('/api/driver/route/current?date=' + DAY_B, { token: drvB.token });
const stopB = ((curB.data && curB.data.stops) || []).find((s) => s.order_id === WEB) || {};
eq('its packet says FILL_SPACE from the approval snapshot itself', (stopB.snapshot || {}).fill_mode, 'FILL_SPACE');
const BELOW = 240;
const belowCents = await priceOf(BELOW);
const estCents = await priceOf(ESTIMATE);
eq('approved at the ESTIMATE price', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stopB.stop_id)}`)), estCents);
const sentB = await req('/api/driver/events', { token: drvB.token, body: { events: [
  ev(stopB.stop_id, 'DELIVERED', { pieces: BELOW, pkg: 'FILL MY SPACE', service: 'STACKED', at_door_dump: false,
    custom_pieces: BELOW, count_basis: 'SPACE_FULL' }),
  ev(stopB.stop_id, 'PAYMENT', { method: 'CASH', verified_amount_cents: belowCents, tip_cents: 0, due_cents: belowCents,
    custom_pieces: BELOW, service: 'STACKED', at_door_dump: false }),
  ev(stopB.stop_id, 'COMPLETE', { pkg: 'FILL MY SPACE', service: 'STACKED', at_door_dump: false, pieces: BELOW,
    custom_pieces: BELOW, count_basis: 'SPACE_FULL', issue: 'NONE' })
] } });
eq('accepted', sentB.status, 200);
eq('FINAL PRICE (stop) = price(240)', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stopB.stop_id)}`)), belowCents);
eq('LEDGER = price(240)', Number(sql(`SELECT COALESCE(SUM(amount_cents), -1) FROM revenue_entries WHERE route_stop_id = ${lit(stopB.stop_id)} AND status <> 'VOID'`)), belowCents);
eq('PAYMENT = price(240), no mismatch', [Number(sql(`SELECT verified_amount_cents FROM payment_status WHERE route_stop_id = ${lit(stopB.stop_id)}`)),
  Number(sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stopB.stop_id)} AND type = 'PAYMENT_MISMATCH' AND resolved = 0`))], [belowCents, 0]);
const tB = ((await req('/api/operator/orders/' + WEB)).data || {}).custom_truth || {};
eq('Operator: estimate 275, actual 240, final price(240)', [tB.planning_estimate_pieces, tB.actual_count, tB.final_price_cents], [ESTIMATE, BELOW, belowCents]);
ok('the ESTIMATE price was not booked anywhere', estCents !== belowCents &&
  Number(sql(`SELECT COUNT(*) FROM revenue_entries WHERE route_stop_id = ${lit(stopB.stop_id)} AND amount_cents = ${estCents} AND status <> 'VOID'`)) === 0);

console.log('\n== 12. a fixed-count CUSTOM order and a standard package are unchanged ==');
const drvC = await driverFor('C', 3, [DAY_C]);
for (const id of [MIXWEB, PASTED, JR]) sql(`UPDATE orders SET requested_date = '2199-01-01', planned_date = '2199-01-01' WHERE id = ${lit(id)}`);
const apC = await approveDay(call, DAY_C);
eq('the day with the 120-stick custom order approves', apC.ok, true);
const curC = await req('/api/driver/route/current?date=' + DAY_C, { token: drvC.token });
const stopC = ((curC.data && curC.data.stops) || []).find((s) => s.order_id === STICKS) || {};
eq('the fixed-count custom carries no fill_mode', (stopC.snapshot || {}).fill_mode ?? null, null);
eq('  and its summary still states its pieces', (stopC.snapshot || {}).items_summary, '1× Custom (120 pieces)');
const gC = (await req('/api/operator/orders/' + STICKS)).data || {};
eq('  and the Operator does not call it fill my space', [gC.custom_truth && gC.custom_truth.fill_mode, gC.items_summary], [null, '1× Custom (120 pieces)']);

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
