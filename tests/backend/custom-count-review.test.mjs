/* A CUSTOM COUNT FAR FROM ITS ESTIMATE IS PUT IN FRONT OF LYLE (LD-3 review flag, 2026-09-29)
 *
 * POLICY-NEUTRAL. The owner has not decided how a custom order's price should
 * behave when the count at the door is far from the estimate (agree the price
 * before unloading, finalize it after the count, or something else) — that is
 * tests/policy/ld3-custom-undercount.test.mjs, outside the gate. This suite
 * proves only the part that does not depend on that decision:
 *
 *   when a final custom count deviates from the approved ESTIMATE (the stop
 *   snapshot's estimated pieces) by more than CUSTOM_COUNT_REVIEW_PCT (25%),
 *   a WARN review item, CUSTOM_COUNT_DEVIATION, is raised for Lyle — on
 *   Operator TODAY and on the day's review — carrying the original estimate
 *   (pieces and amount), the actual count and the resulting proposed amount.
 *
 * AND WHAT IT MUST NOT DO: change the price, block the delivery, or pick a
 * policy. The price is whatever the count already produces today.
 *
 * THE DAY CANNOT CLOSE SILENTLY OVER IT. The day's review (the close sheet
 * Lyle confirms) lists it under "Needs a decision"; confirming the settlement
 * records the unreviewed deviation by name; and the TODAY card stays open
 * after the day is settled, until Lyle resolves it on PROBLEMS.
 *
 * Synthetic ZZ customers, invented streets, 555 numbers only.
 *     node tests/backend/custom-count-review.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from './_approve-helper.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), a === b, { expected: b });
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
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 9567, count: 1 });
const ESTIMATE = 200;
const dollars = (c) => '$' + (c / 100).toFixed(2);
const priceOf = async (pieces) => {
  const p = await req('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED' } });
  return Number(p.data && (p.data.amount_due_cents ?? (p.data.pricing && p.data.pricing.amount_due_cents)));
};

const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Countreview Driver ' + stamp,
  phone: '(555) 018-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = drv.data && drv.data.driver_id, DTOK = drv.data && drv.data.device_token;
await giveTruck(call, DRV, { capacity_juniors: 8 });
await req('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });

const CASES = [
  { tag: 'Farunder', count: 20, flag: true, why: '200 estimated, 20 counted (90% under)' },
  { tag: 'Farover', count: 260, flag: true, why: '200 estimated, 260 counted (30% over)' },
  { tag: 'Nearcount', count: 170, flag: false, why: '200 estimated, 170 counted (15% under)' },
  { tag: 'Edgecount', count: 150, flag: false, why: '200 estimated, 150 counted (exactly 25%: not MORE than)' }
];
for (const [i, c] of CASES.entries()) {
  const o = await req('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'ld3r-' + c.tag + '-' + stamp,
    customer_name: 'ZZ Countreview ' + stamp + ' ' + c.tag, phone: '(555) 019-' + String(2000 + i),
    address: (80 + i) + ' Zzcountreview Bend, Cumming', service: 'STACKED',
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(),
    items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: ESTIMATE }] } });
  c.order = o.data && o.data.order_id;
}
const ap = await approveDay(call, DAY);
ok('the day with four ' + ESTIMATE + '-piece custom estimates approves', ap.ok, { status: ap.status, data: ap.data });
const cur = await req('/api/driver/route/current?date=' + DAY, { token: DTOK });
const stopOf = (orderId) => ((cur.data && cur.data.stops) || []).find((s) => s.order_id === orderId);

/* Exactly what the phone sends for a counted custom stop (app.js). */
async function deliverCounted(c) {
  const stop = stopOf(c.order);
  const counted = await priceOf(c.count);
  const ev = (type, payload) => ({ event_id: 'ld3r_' + c.tag + '_' + type + '_' + stamp, route_stop_id: stop.stop_id,
    event_type: type, client_created_at: new Date().toISOString(), payload });
  const r = await req('/api/driver/events', { token: DTOK, body: { events: [
    ev('DELIVERED', { pieces: c.count, pkg: 'Custom order', service: 'STACKED', at_door_dump: false, custom_pieces: c.count }),
    ev('PAYMENT', { method: 'CASH', verified_amount_cents: counted, tip_cents: 0, due_cents: counted,
      custom_pieces: c.count, service: 'STACKED', at_door_dump: false }),
    ev('COMPLETE', { pkg: 'Custom order', service: 'STACKED', at_door_dump: false, pieces: c.count, custom_pieces: c.count, issue: 'NONE' })
  ] } });
  return { stop, counted, status: r.status };
}
const reviewItems = (stopId) => {
  const t = sql(`SELECT COALESCE(json_group_array(json_object('id', id, 'severity', severity, 'message', message, 'order_id', order_id)), '[]')
                   FROM exceptions WHERE route_stop_id = ${lit(stopId)} AND type = 'CUSTOM_COUNT_DEVIATION' AND resolved = 0`);
  return JSON.parse(t || '[]');
};

for (const c of CASES) {
  console.log('\n== ' + c.why + ' ==');
  const stop = stopOf(c.order);
  c.stopId = stop && stop.stop_id;
  c.estimateCents = Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(c.stopId)}`));
  const d = await deliverCounted(c);
  c.counted = d.counted;
  eq(c.tag + ': the phone\'s events were accepted', d.status, 200);
  const f = {
    finalized: Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(c.stopId)}`)),
    ledger: Number(sql(`SELECT COALESCE(SUM(amount_cents), -1) FROM revenue_entries WHERE route_stop_id = ${lit(c.stopId)} AND status <> 'VOID'`)),
    status: sql(`SELECT status FROM route_stops WHERE id = ${lit(c.stopId)}`)
  };
  /* The flag changes nothing about money or the delivery — today's behaviour, whatever it is. */
  eq(c.tag + ': the delivery completed (the flag blocks nothing)', f.status, 'COMPLETE');
  eq(c.tag + ': the price is exactly what the count produces, flag or not', f.finalized, c.counted);
  eq(c.tag + ': and the ledger books that same figure', f.ledger, c.counted);
  const items = reviewItems(c.stopId);
  if (!c.flag) {
    eq(c.tag + ': NO review item — a guard must not cry wolf', items.length, 0);
    continue;
  }
  /* THE ASSERTIONS THAT FAIL ON THE OLD CODE: nothing is raised at all. */
  eq(c.tag + ': ONE review item for Lyle: CUSTOM_COUNT_DEVIATION', items.length, 1);
  const it = items[0] || {};
  c.exceptionId = it.id;
  eq(c.tag + ':   it is a WARN, not an alarm', it.severity, 'WARN');
  eq(c.tag + ':   on this customer\'s order', it.order_id, c.order);
  const m = String(it.message || '');
  ok(c.tag + ':   it carries the ESTIMATE: ' + ESTIMATE + ' pieces at ' + dollars(c.estimateCents),
     m.includes(ESTIMATE + ' pieces') && m.includes(dollars(c.estimateCents)), m);
  ok(c.tag + ':   the ACTUAL COUNT: ' + c.count, m.includes('counted ' + c.count + ' pieces'), m);
  ok(c.tag + ':   and the resulting PROPOSED AMOUNT: ' + dollars(c.counted), m.includes(dollars(c.counted)), m);
}

console.log('\n== Operator TODAY shows it to Lyle, with the three numbers ==');
const today = await req('/api/operator/today?date=' + DAY);
const cards = ((today.data && today.data.needs_you) || []).filter((n) => n.type === 'PROBLEM_CUSTOM_COUNT_DEVIATION');
for (const c of CASES) {
  const card = cards.find((n) => n.exception_id === c.exceptionId);
  if (!c.flag) {
    ok(c.tag + ': no TODAY card', !cards.some((n) => n.order_id === c.order));
    continue;
  }
  ok(c.tag + ': a TODAY card exists', !!card, cards);
  if (!card) continue;
  eq(c.tag + ':   owned by Lyle (OPERATIONS)', card.owner, 'OPERATOR');
  eq(c.tag + ':   WARN', card.severity, 'WARN');
  const facts = card.facts || {};
  eq(c.tag + ':   estimate pieces', facts.estimate_pieces, ESTIMATE);
  eq(c.tag + ':   estimate amount', facts.estimate_cents, c.estimateCents);
  eq(c.tag + ':   counted pieces', facts.counted_pieces, c.count);
  eq(c.tag + ':   proposed amount', facts.proposed_cents, c.counted);
  ok(c.tag + ':   and it says nothing was changed by the flag', /not changed|nothing .*changed/i.test(card.detail + ' ' + card.why_it_matters), card);
}

console.log('\n== a correction that brings the count back within 25% closes its own item ==');
{
  const c = CASES[1];
  const corr = await req('/api/driver/events', { token: DTOK, body: { events: [{
    event_id: 'ld3r_corr_' + stamp, route_stop_id: c.stopId, event_type: 'CORRECTION',
    client_created_at: new Date().toISOString(),
    payload: { changes: ['Pieces 260 -> 190'], custom_pieces: 190, service: 'STACKED', at_door_dump: false } }] } });
  eq('the correction is accepted', corr.status, 200);
  eq(c.tag + ': no open review item after the count is corrected to 190', reviewItems(c.stopId).length, 0);
  const note = sql(`SELECT COALESCE(resolution_note, '') FROM exceptions WHERE id = ${lit(c.exceptionId)}`);
  ok('  and the closed item says why', /within 25%/.test(note), note);
}

console.log('\n== the day does not close silently over an unreviewed deviation ==');
const far = CASES[0];
const rv = await req('/api/operator/day-review?date=' + DAY);
const rex = ((rv.data && rv.data.review && rv.data.review.exceptions) || []).filter((x) => x.kind === 'CUSTOM_COUNT_DEVIATION');
ok('the day review lists the unreviewed deviation under "Needs a decision"',
   rex.length === 1 && rex[0].order_id === far.order, rv.data && rv.data.review && rv.data.review.exceptions);
ok('  with the estimate, the count and the proposed amount in its words',
   rex[0] && rex[0].what.includes(ESTIMATE + ' pieces') && rex[0].what.includes(String(far.count)) &&
   rex[0].what.includes(dollars(far.counted)), rex[0]);
eq('  so the day is not "clean"', rv.data && rv.data.review && rv.data.review.clean, false);

const settle = await req('/api/operator/day-review', { body: { date: DAY } });
eq('Lyle can still confirm the settlement (the flag decides nothing)', settle.status, 200);
const named = (settle.data && settle.data.unreviewed_custom_counts) || [];
ok('  and the settlement NAMES the unreviewed deviation it closed with',
   named.length === 1 && named[0].order_id === far.order && named[0].exception_id === far.exceptionId, settle.data);
const audited = sql(`SELECT COALESCE(after_json, '') FROM audit_log WHERE action = 'DAY_SETTLEMENT_CONFIRMED' AND entity_id = ${lit(DAY)} ORDER BY created_at DESC LIMIT 1`);
ok('  and the audit record of the close carries it', audited.includes(far.exceptionId), audited);
const today2 = await req('/api/operator/today?date=' + DAY);
ok('the TODAY card is still open after the day is settled — only Lyle\'s review closes it',
   ((today2.data && today2.data.needs_you) || []).some((n) => n.exception_id === far.exceptionId));

const res = await req('/api/operator/problems', { body: { exception_id: far.exceptionId, action: 'RESOLVE',
  note: 'Checked with the customer: the space held 20 pieces.' } });
eq('Lyle reviews it on PROBLEMS', res.status, 200);
const today3 = await req('/api/operator/today?date=' + DAY);
ok('  and the card is gone', !((today3.data && today3.data.needs_you) || []).some((n) => n.exception_id === far.exceptionId));
const rv2 = await req('/api/operator/day-review?date=' + DAY);
ok('  and the day review no longer lists it',
   !((rv2.data && rv2.data.review && rv2.data.review.exceptions) || []).some((x) => x.kind === 'CUSTOM_COUNT_DEVIATION'));
eq('the price never moved because of any of this', Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(far.stopId)}`)), far.counted);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
