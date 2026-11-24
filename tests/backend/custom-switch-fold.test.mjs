/* SWITCHED TO CUSTOM AT THE DOOR: ONE STACK, ONE COUNTER, ONE PRICE (move-stop-1, coordinator call 2026-11-22).
 *
 * PRODUCTION, Sun 2026-11-22 (ids and numbers only; the Pagett stop, Warrick's route): a package with several count
 * sections was counted 111 + 55, then switched to Custom at the door. The Custom counter is section 0 only, so it showed
 * the pieces he could see, while stopTotalPieces still added the old sections: the phone asked $476.53 for 221 pieces
 * (166 shown + 55 in a section no screen showed); 166 is $357.94. The server never heard the switch (no ORDER_CHANGE),
 * and events.js reprices a count only when orders.package is CUSTOM, so HSF booked the old $490 and opened
 * PAYMENT_MISMATCH.
 *
 *   1  the phone: sections 111 + 55, switch to Custom -> one section, the counter opens at 166, custom_pieces 166,
 *      due 35794 cents; ORDER_CHANGE {to: CUSTOM} goes to HSF; every count payload says custom_at_door
 *   2  belt and braces: a CUSTOM stop prices section 0 only, whatever is left in other sections
 *   3  a Senior + Custom order (four sections) switched to Custom folds all four
 *   4  a package total typed by the office is not an agreement for a custom count (phone side)
 *   5  the server: DELIVERED / PAYMENT / COMPLETE with custom_at_door on an order still SENIOR book $357.94, no
 *      PAYMENT_MISMATCH, the ledger agrees; an office-typed package total does not override the count; the ORDER_CHANGE
 *      is accepted and tells the office; an older phone (no custom_at_door) is judged as before
 *
 *   node tests/backend/custom-switch-fold.test.mjs     (real app.js functions + the real schema in memory, no server)
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import Pricing from '../../pricing.js';
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestPost as eventsPost } from '../../functions/api/driver/events.js';
import { buildCommit } from '../../functions/_lib/day-commit.mjs';
import { countedAsCustom, countRow } from '../../functions/_lib/agreed-price.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const grab = (name) => {
  const m = new RegExp('\\n  function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}').exec(app);
  if (!m) throw new Error('app.js has no top-level function ' + name);
  return m[0];
};

/* ---------- the phone: the real functions on the change and count path ---------- */
const REAL = ['esc', 'money', 'parseMoney', 'stopLines', 'isFillStop', 'lineLabel', 'itemsLabel', 'pkgLabel', 'pkgTargetCount',
  'seniorPiecesOf', 'stopTargetCount', 'sectionTargets', 'sectionCount', 'sumLoads', 'stopSectionTotal', 'stopTotalPieces', 'rdTargetFor',
  'rdCountValue', 'oneCounterHtml', 'rdCounterHtml', 'rdCountTotal', 'appendIssue', 'describeOrder', 'applyOrderChange',
  'changedToCustomAtDoor', 'withDoorCustom', 'serviceCents', 'customTotalCentsNow', 'customCountFinal',
  'customCountedWoodCents', 'stopAgreedAtCount', 'stopSurchargeCents', 'stopBaseDueCents'];
const ctx = { Pricing }; ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
const SOP = ctx.window.HSF;
const MX = Pricing.packagesForWood(SOP.PACKAGE_DEFAULTS, SOP.WOOD_COUNT_DEFAULTS, 'MEXICAN');
ctx.MX = MX;
vm.runInContext(`
  var SOP = window.HSF;
  var settings = { packages: MX };
  var toCents = Pricing.toCents, fromCents = Pricing.fromCents;
  var mirrored = [];
  function stdPk() { return MX; }
  function stopWood() { return 'MEXICAN'; }
  function stepSequence() { return ['arrive', 'count', 'payment']; }
  function seniorPriceCentsNow(pk) { return Pricing.seniorPriceCents(pk || MX); }
  function btn(label, act, cls, data, disabled) {
    return '<button data-act="' + act + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
  }
  function sharedMirror(type, s, payload) { mirrored.push({ type: type, payload: payload }); return { durable: true }; }
` + REAL.map(grab).join('\n'), ctx, { filename: 'app.js (lifted)' });
const A = (src) => vm.runInContext(src, ctx);
const mkStop = (id, pkg, items, loads) => {
  ctx.__s = { id, pkg, items, service: 'STACKED', sharedStopId: 'rs_' + id, amountDue: '',
    flow: { loads: loads || {}, adj: {}, countDraft: {}, rdLoads: {}, checks: {}, visual: {}, step: 'count' },
    result: { issue: '' } };
  return A('__s');
};
const switchToCustom = (s) => {
  s.change = { type: 'CUSTOM', status: 'PENDING', newPkg: 'CUSTOM', newService: s.service, newAmount: '' };
  ctx.__s = s; A('mirrored.length = 0; applyOrderChange(__s)');
  return JSON.parse(A('JSON.stringify(mirrored)'));
};
const priceOf = (n) => Pricing.serviceTotalCents(Pricing.customTotalCents(n, MX), 'STACKED', false);

eq('(setup) the secondary curve: 166 pieces stacked is $357.94, 221 is $476.53 (the production figures)',
  [priceOf(166), priceOf(221)], [35794, 47653]);

console.log('\n== 1. the Pagett stop: 111 + 55, then Custom at the door ==');
{
  const s = mkStop('pk', 'SENIOR', [{ package: 'SENIOR', quantity: 1, customPieces: null, seq: 1, done: 0 }],
    { 0: [60, 51], 1: [55] });
  s.flow.adj = { 1: 0 };
  s.flow.countDraft = { 2: '12' };
  s.flow.rdLoads = { 0: [60, 51], 1: [55] };
  ctx.__s = s;
  eq('(setup) a Senior: three sections, 111 + 55 recorded', [A('sectionCount(__s)'), A('stopTotalPieces(__s)')], [3, 166]);
  const sent = switchToCustom(s);
  ctx.__s = s;
  eq('after the switch: ONE section', A('sectionCount(__s)'), 1);
  eq('  the stop is one Custom line', s.items.map((l) => [l.package, l.quantity]), [['CUSTOM', 1]]);
  eq('  every piece is in section 0, nothing anywhere else', [s.flow.loads, s.flow.adj, s.flow.countDraft, s.flow.rdLoads],
    [{ 0: [166] }, {}, {}, {}]);
  eq('  the counter opens at the real total, 166', A('rdCountValue(__s, 0)'), 166);
  ok('  and shows it', /value="166"/.test(A('rdCounterHtml(__s, 0)')), A('rdCounterHtml(__s, 0)'));
  eq('  stopTotalPieces 166 (it said 221 in production)', A('stopTotalPieces(__s)'), 166);
  eq('  before the count is final: due $357.94', A('stopBaseDueCents(__s)'), 35794);
  s.flow.customFinal = true;
  eq('  the final count: due $357.94 (35794 cents)', A('stopBaseDueCents(__s)'), 35794);
  const oc = sent.find((e) => e.type === 'ORDER_CHANGE');
  ok('HSF hears the switch: ORDER_CHANGE to CUSTOM, from SENIOR, money affected',
    !!oc && oc.payload.to === 'CUSTOM' && oc.payload.from === 'SENIOR' && oc.payload.custom_at_door === true && oc.payload.affects_money === true, sent);
  eq('  with the pieces so far', oc && oc.payload.pieces_so_far, 166);
  eq('every count payload is marked custom_at_door', JSON.parse(A('JSON.stringify(withDoorCustom(__s, { custom_pieces: 166 }))')),
    { custom_pieces: 166, custom_at_door: true });
}

console.log('\n== 2. belt and braces: a CUSTOM stop prices what the counter shows ==');
{
  /* A stop that went Custom before this fix (or any path that leaves pieces behind) still prices section 0 only. */
  const s = mkStop('bb', 'CUSTOM', [{ package: 'SENIOR', quantity: 1 }], { 0: [166], 1: [55] });
  ctx.__s = s;
  eq('section 0 holds 166, a stale section 1 holds 55: stopTotalPieces 166', A('stopTotalPieces(__s)'), 166);
  s.flow.customFinal = true;
  eq('  and the price is 166\'s, $357.94, not 221\'s $476.53', A('stopBaseDueCents(__s)'), 35794);
  const plain = mkStop('pl', 'MIXED', [{ package: 'SENIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }],
    { 0: [160], 1: [160], 2: [160], 3: [53] });
  ctx.__s = plain;
  eq('a package stop still adds every section (533)', A('stopTotalPieces(__s)'), 533);
  ctx.__s = mkStop('nc', 'CUSTOM', [{ package: 'CUSTOM', quantity: 1, customPieces: 140 }], { 0: [140] });
  eq('an order that was Custom all along sends no custom_at_door', JSON.parse(A('JSON.stringify(withDoorCustom(__s, {}))')), {});
}

console.log('\n== 3. Senior + Custom (four sections) switched to Custom ==');
{
  const s = mkStop('sc', 'MIXED', [{ package: 'SENIOR', quantity: 1, seq: 1 }, { package: 'CUSTOM', quantity: 1, customPieces: 40, seq: 2 }],
    { 0: [160], 1: [150], 2: [30] });
  s.flow.adj = { 0: 0, 1: 0, 2: 2, 3: 0 };
  s.flow.loads[3] = [40];
  ctx.__s = s;
  eq('(setup) four sections: 160 + 150 + 32 + 40 = 382', [A('sectionCount(__s)'), A('stopTotalPieces(__s)')], [4, 382]);
  const sent = switchToCustom(s);
  ctx.__s = s;
  eq('after the switch: one section of 382, the counter at 382', [A('sectionCount(__s)'), A('rdCountValue(__s, 0)'), s.flow.loads],
    [1, 382, { 0: [382] }]);
  s.flow.customFinal = true;
  eq('  priced as 382 counted', A('stopBaseDueCents(__s)'), priceOf(382));
  eq('  ORDER_CHANGE from MIXED to CUSTOM', sent.filter((e) => e.type === 'ORDER_CHANGE').map((e) => [e.payload.from, e.payload.to]), [['MIXED', 'CUSTOM']]);
  const z = mkStop('z', 'JUNIOR', [{ package: 'JUNIOR', quantity: 1 }], {});
  switchToCustom(z);
  ctx.__s = z;
  eq('a switch before anything was counted: one empty section, the counter at 0', [A('sectionCount(__s)'), A('rdCountValue(__s, 0)'), z.flow.loads], [1, 0, {}]);
}

console.log('\n== 4. a total the office typed for the package is not an agreement for a custom count ==');
{
  const s = mkStop('ag', 'SENIOR', [{ package: 'SENIOR', quantity: 1 }], { 0: [111], 1: [55] });
  s.agreedPrice = { cents: 49000, pieces: null };
  switchToCustom(s);
  s.flow.customFinal = true;
  ctx.__s = s;
  eq('switched at the door: priced by the count, $357.94, not the $490 typed for the Senior', A('stopBaseDueCents(__s)'), 35794);
  const c = mkStop('ag2', 'CUSTOM', [{ package: 'CUSTOM', quantity: 1, customPieces: 140 }], { 0: [140] });
  c.agreedPrice = { cents: 20200, pieces: 140 };
  c.flow.customFinal = true;
  ctx.__s = c;
  eq('a Custom order with an agreed price still gets it ($202 for 140)', A('stopBaseDueCents(__s)'), 20200);
}

console.log('\n== 5. the server ==');
eq('countedAsCustom: a CUSTOM order, or a door switch; never a package on its own',
  [countedAsCustom({ package: 'CUSTOM' }, {}), countedAsCustom({ package: 'SENIOR' }, { custom_at_door: true }),
    countedAsCustom({ package: 'SENIOR' }, { custom_pieces: 166 }), countedAsCustom({ package: 'MIXED' }, null)], [true, true, false, false]);
eq('countRow drops a package total only on a door switch',
  [countRow({ package: 'SENIOR', amount_override_cents: 49000 }, { custom_at_door: true }).amount_override_cents,
    countRow({ package: 'CUSTOM', amount_override_cents: 20200 }, { custom_at_door: true }).amount_override_cents,
    countRow({ package: 'SENIOR', amount_override_cents: 49000 }, {}).amount_override_cents], [null, 20200, 49000]);

const { raw, db } = freshDb();
const DAY = addDays(businessToday(), 2);
const ts = new Date(Date.now() - 86400000).toISOString();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin' };
raw.prepare(`UPDATE standards_revisions SET active = 0`).run();
ins(raw, 'standards_revisions', { id: 'std_csf', rev: 9, active: 1, created_at: ts, created_by: 'test', note: 'the 11/9 prices',
  packages_json: JSON.stringify(SOP.PACKAGE_DEFAULTS), wood_counts_json: JSON.stringify(SOP.WOOD_COUNT_DEFAULTS),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_csf', display_name: 'ZZ Warrick Ashby', active: 1, training_status: 'READY', driver_tier: 1,
  role: 'DRIVER', created_at: ts, updated_at: ts });
ins(raw, 'trucks', { id: 'trk_csf', driver_id: 'drv_csf', capacity_evidence: 'ESTIMATED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.', active: 1, created_at: ts, updated_at: ts });
const TOKEN = 'tok_csf_' + Math.random().toString(36).slice(2);
ins(raw, 'driver_devices', { id: 'dev_csf', driver_id: 'drv_csf', device_token_hash: createHash('sha256').update(TOKEN).digest('hex'),
  active: 1, created_at: ts });
let seq = 0;
const order = (pkg, lines, extra = {}) => {
  const n = ++seq;
  const id = 'ord_csf_' + n;
  ins(raw, 'orders', { id, customer_name: 'ZZ Dana Packwood ' + n, phone: '(555) 010-02' + String(n).padStart(2, '0'),
    address: n + ' Zzmeadow Run, Cumming, GA 30040', canonical_key: 'ck_csf_' + n, package: pkg, service: 'STACKED',
    custom_pieces: null, wood_type: 'MEXICAN', order_status: 'NEW', amount_due_cents: pkg === 'SENIOR' ? 129900 : 0, planned_date: DAY, requested_date: DAY,
    created_at: ts, updated_at: ts, ...extra });
  lines.forEach((l, i) => ins(raw, 'order_items', { id: 'oi_csf_' + n + '_' + i, order_id: id, package: l[0], quantity: 1,
    custom_pieces: l[1] || null, seq: i + 1, created_at: ts, updated_at: ts }));
  return id;
};
const orders = {
  pagett: order('SENIOR', [['SENIOR']]),
  typed: order('SENIOR', [['SENIOR']], { amount_override_cents: 49000, amount_override_reason: 'ZZ typed Senior total' }),
  mixed: order('MIXED', [['SENIOR'], ['CUSTOM', 40]]),
  oldPhone: order('SENIOR', [['SENIOR']])
};
{
  const res = await buildCommit(db, { date: DAY, actorId: 'test',
    assignments: [{ driver_id: 'drv_csf', stops: Object.values(orders).map((order_id) => ({ order_id })) }] });
  await db.batch(res.statements);
  raw.prepare(`UPDATE routes SET status = 'APPROVED', approved_at = ?, version = 1 WHERE route_date = ?`).run(ts, DAY);
}
const stopOf = (o) => raw.prepare(`SELECT * FROM route_stops WHERE order_id = ?`).get(o);
const orderOf = (o) => raw.prepare(`SELECT * FROM orders WHERE id = ?`).get(o);
const open = (o, type) => raw.prepare(`SELECT severity, message FROM exceptions WHERE route_stop_id = ? AND type = ? AND resolved = 0`).all(stopOf(o).id, type);
const ledger = (o) => raw.prepare(`SELECT amount_cents FROM revenue_entries WHERE route_stop_id = ? AND status <> 'VOID'`).all(stopOf(o).id).map((r) => r.amount_cents);
let evn = 0;
const post = async (o, event_type, payload) => {
  const request = new Request('https://hsf.test/api/driver/events', { method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_id: 'ev_csf_' + (++evn), route_stop_id: stopOf(o).id, event_type, payload,
      client_created_at: new Date().toISOString() }) });
  const res = await eventsPost({ request, env, params: {}, waitUntil: () => {} });
  return res.json();
};
const accepted = (r) => r.ok !== false && !(r.results || []).some((y) => y.ok === false);
const DOOR = (pieces, door) => ({ pkg: 'Custom order (changed at delivery)', service: 'STACKED', at_door_dump: false,
  custom_pieces: pieces, wood_type: 'MEXICAN', wood_said: 'DOOR', count_basis: 'CUSTOMER_SAID_STOP', ...(door ? { custom_at_door: true } : {}) });
const deliver = async (o, pieces, collected, door = true) => [
  await post(o, 'DELIVERED', { pieces, ...DOOR(pieces, door), at: new Date().toISOString() }),
  await post(o, 'PAYMENT', { method: 'CASH', verified_amount_cents: collected, tip_cents: 0, due_cents: collected,
    custom_pieces: pieces, service: 'STACKED', at_door_dump: false, wood_type: 'MEXICAN', ...(door ? { custom_at_door: true } : {}) }),
  await post(o, 'COMPLETE', { pieces, ...DOOR(pieces, door), issue: 'NONE', photo_sent: true })
];

{
  const before = stopOf(orders.pagett).finalized_amount_cents;
  ok('(setup) approval froze the Senior price on the stop', before > 0 && before !== 35794, before);
  const oc = await post(orders.pagett, 'ORDER_CHANGE', { type: 'CUSTOM', from: 'SENIOR', to: 'CUSTOM', custom_at_door: true,
    pieces_so_far: 166, affects_money: true, affects_logistics: false, message: 'Changed to Custom at the door (was Senior Stacked): priced by the final count' });
  ok('the ORDER_CHANGE is accepted', accepted(oc), oc);
  ok('  and the office has it in words', open(orders.pagett, 'ORDER_CHANGE_AFFECTS_PLAN').some((e) => /Changed to Custom at the door/.test(e.message)),
    open(orders.pagett, 'ORDER_CHANGE_AFFECTS_PLAN'));
  const r = await deliver(orders.pagett, 166, 35794);
  ok('DELIVERED, PAYMENT and COMPLETE (custom_at_door, 166) are accepted', r.every(accepted), r);
  eq('no PAYMENT_MISMATCH for $357.94 collected', open(orders.pagett, 'PAYMENT_MISMATCH'), []);
  eq('the stop books $357.94', stopOf(orders.pagett).finalized_amount_cents, 35794);
  eq('  the order\'s amount due too', orderOf(orders.pagett).amount_due_cents, 35794);
  eq('  and the ledger', ledger(orders.pagett), [35794]);
}
{
  const r = await deliver(orders.typed, 166, 35794);
  ok('a Senior with a $490 total typed by the office, switched at the door, 166 counted: accepted', r.every(accepted), r);
  eq('  priced by the count: $357.94, no PAYMENT_MISMATCH', [stopOf(orders.typed).finalized_amount_cents, open(orders.typed, 'PAYMENT_MISMATCH')], [35794, []]);
  eq('  no agreed-price item (it was never an agreement for a count)',
    raw.prepare(`SELECT COUNT(*) n FROM exceptions WHERE route_stop_id = ? AND type LIKE 'AGREED_PRICE%' AND resolved = 0`).get(stopOf(orders.typed).id).n, 0);
}
{
  const r = await deliver(orders.mixed, 382, priceOf(382));
  ok('Senior + Custom switched to Custom, 382 counted: accepted', r.every(accepted), r);
  eq('  books 382\'s price, no PAYMENT_MISMATCH', [stopOf(orders.mixed).finalized_amount_cents, open(orders.mixed, 'PAYMENT_MISMATCH')], [priceOf(382), []]);
}
{
  const before = stopOf(orders.oldPhone).finalized_amount_cents;
  await deliver(orders.oldPhone, 166, 35794, false);
  ok('an older phone (no custom_at_door) is judged as before: the order is a Senior, so $357.94 is a mismatch',
    open(orders.oldPhone, 'PAYMENT_MISMATCH').length === 1, open(orders.oldPhone, 'PAYMENT_MISMATCH'));
  eq('  and the Senior price stays booked', stopOf(orders.oldPhone).finalized_amount_cents, before);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
