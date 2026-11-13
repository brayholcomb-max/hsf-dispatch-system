/* THE OWNER'S FACTS CLOSE THE PAST, AND TEACH NOTHING (5.0H.84).
 *
 * The owner confirmed that every recent charged delivery that actually
 * happened was paid in full. This suite rehearses, on fake data, exactly the
 * sequence 5.0H.84 applies to production, and proves each step lands once:
 *
 *   A  two deliveries the app completed, with the driver's reported method
 *      (VENMO, CASH) and no verified money. The owner's confirmation records
 *      received = charge, source OWNER_CONFIRMED, the method kept, once.
 *   B  a Saturday that ran off-app on a DRAFT route: three Juniors and a
 *      complimentary make-good. The delivery confirmation closes the orders
 *      (MANUAL_CONFIRMED), the owner's payment confirmation records received
 *      with the method left UNKNOWN, the make-good stays $0 / NO_PAYMENT_DUE,
 *      and nothing operational is invented (no events, no loads, no timing,
 *      no capacity evidence), and none of it stays on Lyle's screens.
 *   C  a lump of cash recorded once for two orders. Linking it and confirming
 *      the two deliveries books nothing a second time, however often repeated.
 *   D  the Revenue Track helper stays a helper: plain lines in the sheet's own
 *      columns, and no code anywhere writes a Google Sheet.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { emptyDays } from '../fixture-day.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data: data && data.data !== undefined && data.ok !== undefined ? data.data : data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const dbFile = globSync(join(ROOT, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite')).find((f) => !/metadata/.test(f));
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', dbFile, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
const key = (o) => 'HSF-ORDER-' + o;

const [DAY_A, DAY_B, DAY_C] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 8401, count: 3 });
const stamp = String(8401 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000)).slice(-6);
let phoneSeq = 0;
const phone = () => '(555) 084-' + String((Number(stamp) + (phoneSeq++) * 37) % 10000).padStart(4, '0');

async function order(tag, date, pkg = 'JUNIOR', qty = 1) {
  const o = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'own-' + stamp + '-' + tag,
    customer_name: 'ZZ ' + tag + ' ' + stamp, phone: phone(), address: '110 Academy St, Canton, GA 30114',
    service: 'STACKED', requested_date: date, expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: pkg, quantity: qty }] } });
  if (o.status !== 200 || !o.data.order_id) throw new Error('order refused: ' + JSON.stringify(o.data));
  return o.data.order_id;
}
const ledger = (o) => sql(`SELECT COUNT(*) || '|' || COALESCE(MAX(amount_cents),'') || '|' || COALESCE(MAX(received_cents),'') || '|' ||
  COALESCE(MAX(status),'') || '|' || COALESCE(MAX(payment_method),'UNKNOWN') || '|' || COALESCE(MAX(payment_verification_source),'')
  FROM revenue_entries WHERE status <> 'VOID' AND (source_key = ${lit(key(o))} OR order_id = ${lit(o)})`);
const verify = (o, cents, reason) => req('/api/operator/money-truth', { body: { action: 'VERIFY_PAYMENT',
  order_id: o, paid_cents: cents, source: 'OWNER_CONFIRMED', reason } });
const evidenceOf = (ids) => {
  const list = ids.map(lit).join(',');
  return sql(`SELECT
    (SELECT COUNT(*) FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id WHERE s.order_id IN (${list})) || '|' ||
    (SELECT COUNT(*) FROM driver_progress_checkpoints c JOIN route_stops s ON s.id = c.route_stop_id WHERE s.order_id IN (${list})) || '|' ||
    (SELECT COUNT(*) FROM standards_revisions) || '|' ||
    (SELECT COUNT(*) FROM trucks WHERE observed_lower_je IS NOT NULL OR observed_upper_je IS NOT NULL)`);
};

/* ======================================================================== A */
console.log('\n== A: app-completed deliveries, paid in full by the owner\'s word ==');
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Owner Driver ' + stamp, phone: phone(),
  training_status: 'READY', driver_tier: 2, issue_device: true } });
const DRIVER = drv.data.driver_id, TOKEN = drv.data.device_token;
ok('the test driver has a phone credential', !!TOKEN, drv.data && Object.keys(drv.data));
await req('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
await req('/api/operator/availability', { body: { date: DAY_A, driver_id: DRIVER, response: 'YES' } });
const V = await order('Alder', DAY_A, 'JUNIOR', 2);
const K = await order('Birch', DAY_A);
const { approveDay } = await import('./_approve-helper.mjs');
const approved = await approveDay((p, o) => req(p, o), DAY_A);
ok('the day is approved for the rehearsal', approved.ok, approved.data);
const stops = JSON.parse(sql(`SELECT json_group_array(json_object('id', s.id, 'order', s.order_id)) FROM route_stops s
  JOIN routes r ON r.id = s.route_id WHERE r.route_date = ${lit(DAY_A)} AND s.order_id IN (${lit(V)}, ${lit(K)})`));
async function driverEvent(stopId, type, payload) {
  const r = await fetch(API + '/api/driver/events', { method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ event_id: crypto.randomUUID(), route_stop_id: stopId, event_type: type,
      client_created_at: new Date().toISOString(), payload }) });
  return r.status;
}
eq('both deliveries are on the approved route', stops.length, 2, stops);
const eventCodes = [];
for (const s of stops) {
  const two = s.order === V;
  eventCodes.push(await driverEvent(s.id, 'PAYMENT', { method: two ? 'VENMO' : 'CASH', verified_amount_cents: null, tip_cents: 0 }));
  eventCodes.push(await driverEvent(s.id, 'COMPLETE', {}));
}
ok('the phone\'s payment reports and COMPLETEs are accepted', eventCodes.every((c) => c === 200), eventCodes);
const dueV = Number(sql(`SELECT amount_cents FROM revenue_entries WHERE source_key = ${lit(key(V))}`));
const dueK = Number(sql(`SELECT amount_cents FROM revenue_entries WHERE source_key = ${lit(key(K))}`));
ok('both charges exist, reported but not received', dueV > 0 && dueK > 0 &&
  /\|0\|AWAITING_CONFIRMATION\|/.test(ledger(V)) && /\|0\|AWAITING_CONFIRMATION\|/.test(ledger(K)), [ledger(V), ledger(K)]);
const stopV = (stops.find((x) => x.order === V) || {}).id;
const openProblem = () => sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(stopV)} AND resolved = 0 AND type = 'PAYMENT_UNVERIFIED'`);
eq('the driver\'s "Venmo, amount not seen" opened a payment-unverified problem', openProblem(), '1');
const rV = await verify(V, dueV, 'Owner confirmed paid in full');
const rK = await verify(K, dueK, 'Owner confirmed paid in full');
eq('the owner\'s confirmation is recorded for both', [rV.status, rK.status], [200, 200], [rV.data, rK.data]);
eq('  received equals the charge, the driver\'s VENMO kept, source OWNER_CONFIRMED',
  ledger(V), '1|' + dueV + '|' + dueV + '|RECEIVED|VENMO|OWNER_CONFIRMED');
eq('  and CASH kept on the other', ledger(K), '1|' + dueK + '|' + dueK + '|RECEIVED|CASH|OWNER_CONFIRMED');
const again = await verify(V, dueV, 'Owner confirmed paid in full');
eq('saying it twice changes nothing', [again.status, again.data && again.data.changed], [200, false]);
eq('  the verified payment closed the payment-unverified problem', openProblem(), '0');
eq('  with a note saying how',
  sql(`SELECT resolution_note FROM exceptions WHERE route_stop_id = ${lit(stopV)} AND type = 'PAYMENT_UNVERIFIED'`), 'Payment verified (OWNER_CONFIRMED).');
sql(`UPDATE exceptions SET resolved = 0, resolved_at = NULL WHERE route_stop_id = ${lit(stopV)} AND type = 'PAYMENT_UNVERIFIED'`);
await verify(V, dueV, 'Owner confirmed paid in full');
eq('  a problem left open by an earlier build is closed by saying it again (the Sep 5 case)', openProblem(), '0');
eq('  still one money line each', [ledger(V).split('|')[0], ledger(K).split('|')[0]], ['1', '1']);
eq('  and the change is in the history with who and why',
  sql(`SELECT COUNT(*) || '|' || MIN(source) || '|' || MIN(reason) FROM economic_corrections
       WHERE source_key = ${lit(key(V))} AND field = 'received_cents'`), '1|OWNER_CONFIRMED|Owner confirmed paid in full');
eq('  the payments to verify no longer include them',
  (((await req('/api/operator/money-truth')).data || {}).payments || []).filter((p) => [V, K].includes(p.order_id)).length, 0);

/* ======================================================================== B */
console.log('\n== B: a Saturday that ran off-app, three Juniors and a make-good ==');
const J = [await order('Cedar', DAY_B), await order('Dogwood', DAY_B), await order('Hazel', DAY_B)];
const drvB = await req('/api/operator/drivers', { body: { display_name: 'ZZ Owner DriverB ' + stamp, phone: phone(),
  training_status: 'READY', driver_tier: 2 } });
const rec = await req('/api/operator/back-office', { body: { recovery: { original_order_id: V,
  reason: 'Short load. Make-up agreed.', custom_description: '220 large sticks', custom_quantity: 220,
  custom_unit: 'LARGE_STICK', pricing_treatment: 'COMPLIMENTARY' } } });
const recId = rec.data && (rec.data.service_recovery_id || rec.data.id || (rec.data.recovery && rec.data.recovery.id));
ok('the make-good promise is recorded', rec.status === 200 && !!recId, rec.data);
const mg = await req('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'own-' + stamp + '-mg',
  customer_name: 'ZZ Alder ' + stamp, phone: phone(), address: '110 Academy St, Canton, GA 30114',
  service: 'STACKED', requested_date: DAY_B, expected_home: 'YES', source_timestamp: new Date().toISOString(),
  service_recovery_id: recId, items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 220 }] } });
const MG = mg.data && mg.data.order_id;
ok('the make-good is scheduled as its own order', mg.status === 200 && !!MG, mg.data);
for (const o of [...J, MG]) await req('/api/operator/assign', { body: { order_id: o, driver_id: drvB.data.driver_id, date: DAY_B } });
eq('the route was left a DRAFT (the day ran off-app)',
  sql(`SELECT GROUP_CONCAT(DISTINCT r.status) FROM routes r JOIN route_stops s ON s.route_id = r.id WHERE s.order_id IN (${[...J, MG].map(lit).join(',')})`), 'DRAFT');
const EVIDENCE = evidenceOf([...J, MG]);

const day = await req('/api/operator/manual-day', { body: { date: DAY_B,
  reason: 'Owner confirmed the day ran off-app; recorded afterwards',
  deliveries: [...J, MG].map((o) => ({ order_id: o, delivered: true, payment_state: 'UNKNOWN' })) } });
eq('the delivery confirmation records all four', [day.status, day.data && day.data.recorded_count], [200, 4], day.data);
eq('  every order is COMPLETED', sql(`SELECT GROUP_CONCAT(DISTINCT order_status) FROM orders WHERE id IN (${[...J, MG].map(lit).join(',')})`), 'COMPLETED');
eq('  every stop is COMPLETE (the draft asks nothing)', sql(`SELECT GROUP_CONCAT(DISTINCT status) FROM route_stops WHERE order_id IN (${[...J, MG].map(lit).join(',')})`), 'COMPLETE');
eq('  the confirmation is MANUAL_CONFIRMED on the real day',
  sql(`SELECT COUNT(*) || '|' || GROUP_CONCAT(DISTINCT source) || '|' || GROUP_CONCAT(DISTINCT delivered_on) FROM past_deliveries WHERE order_id IN (${[...J, MG].map(lit).join(',')})`),
  '4|MANUAL_CONFIRMED|' + DAY_B);
const dueJ = Number(sql(`SELECT amount_cents FROM revenue_entries WHERE source_key = ${lit(key(J[0]))}`));
ok('  each Junior is charged once, payment still unknown until somebody says', dueJ > 0 &&
  J.every((o) => ledger(o) === '1|' + dueJ + '|0|PAYMENT_UNKNOWN|UNKNOWN|'), J.map(ledger));
eq('  the make-good is $0, NO_PAYMENT_DUE, COMPLIMENTARY',
  sql(`SELECT COUNT(*) || '|' || amount_cents || '|' || received_cents || '|' || status || '|' || charge_kind FROM revenue_entries WHERE source_key = ${lit(key(MG))}`),
  '1|0|0|NO_PAYMENT_DUE|COMPLIMENTARY');

for (const o of J) await verify(o, dueJ, 'Owner confirmed paid in full');
ok('the owner\'s payment confirmation: received equals the charge, method UNKNOWN, OWNER_CONFIRMED',
  J.every((o) => ledger(o) === '1|' + dueJ + '|' + dueJ + '|RECEIVED|UNKNOWN|OWNER_CONFIRMED'), J.map(ledger));
for (const o of J) await verify(o, dueJ, 'Owner confirmed paid in full');
ok('  repeated, still one line each and unchanged', J.every((o) => ledger(o) === '1|' + dueJ + '|' + dueJ + '|RECEIVED|UNKNOWN|OWNER_CONFIRMED'));
eq('  the make-good is still $0 and owes nothing',
  sql(`SELECT amount_cents || '|' || received_cents || '|' || status FROM revenue_entries WHERE source_key = ${lit(key(MG))}`), '0|0|NO_PAYMENT_DUE');

eq('nothing operational was invented (events | checkpoints | standards | observed trucks)', evidenceOf([...J, MG]), EVIDENCE);
eq('  no finalized-at-the-door time on any of the four stops',
  sql(`SELECT COUNT(*) FROM route_stops WHERE order_id IN (${[...J, MG].map(lit).join(',')}) AND finalized_at IS NOT NULL`), '0');

const replay = await req('/api/operator/manual-day', { body: { date: DAY_B, reason: 'again',
  deliveries: [...J, MG].map((o) => ({ order_id: o, delivered: true, payment_state: 'UNKNOWN' })) } });
eq('recording the day again records nothing', replay.data && replay.data.recorded_count, 0);

const todayB = await req('/api/operator/today?date=' + new Date(Date.parse(DAY_B + 'T12:00:00Z') + 2 * 86400000).toISOString().slice(0, 10));
const mentions = JSON.stringify((todayB.data && [todayB.data.needs_you, todayB.data.obligations]) || []);
ok('none of the four orders is left on TODAY', ![...J, MG].some((o) => mentions.includes(o)), [...J, MG].filter((o) => mentions.includes(o)));
const orders = ((await req('/api/operator/orders')).data || {});
const promiseCards = JSON.stringify(orders.recoveries || orders.service_recoveries || orders.make_goods || []);
ok('  and the make-good does not come back as a promise still owed',
  !JSON.stringify((orders.orders || []).filter((o) => o.kind === 'SERVICE_RECOVERY' && !o.live_fulfilment)).includes(String(recId)) &&
  !/"live_fulfilment":false/.test(promiseCards.includes(String(recId)) ? promiseCards : ''), null);

/* ======================================================================== C */
console.log('\n== C: one lump of cash for two orders, never booked twice ==');
const L1 = await order('Maple', DAY_C, 'SOPHOMORE');
const L2 = await order('Willow', DAY_C, 'JUNIOR', 2);
const dues = Number(sql(`SELECT SUM(COALESCE(amount_override_cents, amount_due_cents)) FROM orders WHERE id IN (${lit(L1)}, ${lit(L2)})`));
const LUMP = 'rev_ownlump' + stamp;
sql(`INSERT INTO revenue_entries (id, occurred_date, amount_cents, received_cents, status, payment_method, source_type,
       data_mode, note, created_by, created_at, updated_at)
     VALUES (${lit(LUMP)}, ${lit(DAY_C)}, ${dues}, ${dues}, 'RECEIVED', 'CASH', 'MANUAL', 'PRODUCTION',
       'Fake lump for two fake orders', 'OPERATOR', datetime('now'), datetime('now'))`);
const linesBefore = sql(`SELECT COUNT(*) FROM revenue_entries WHERE status <> 'VOID'`);
const link = await req('/api/operator/money-truth', { body: { action: 'LINK_ENTRY', entry_id: LUMP, order_ids: [L1, L2], reason: 'Owner: this cash covers both' } });
eq('the lump is linked to both orders', [link.status, link.data && link.data.changed], [200, true], link.data);
const linkAgain = await req('/api/operator/money-truth', { body: { action: 'LINK_ENTRY', entry_id: LUMP, order_ids: [L1, L2], reason: 'again' } });
eq('  linking again changes nothing', [linkAgain.status, linkAgain.data && linkAgain.data.changed], [200, false]);
const other = await order('Poplar', DAY_C);
const linkOther = await req('/api/operator/money-truth', { body: { action: 'LINK_ENTRY', entry_id: LUMP, order_ids: [other], reason: 'wrong' } });
eq('  and it cannot be linked to a different order as well', linkOther.status, 400);
const lumpDay = await req('/api/operator/manual-day', { body: { date: DAY_C, reason: 'Owner confirmed both deliveries',
  deliveries: [L1, L2].map((o) => ({ order_id: o, delivered: true, payment_state: 'UNKNOWN' })) } });
eq('confirming both deliveries matches the lump', ((lumpDay.data && lumpDay.data.recorded) || []).map((r) => r.matched_existing_revenue), [true, true], lumpDay.data);
await req('/api/operator/money-truth', { body: { action: 'CONVERGE' } });
await req('/api/operator/money-truth', { body: { action: 'CONVERGE' } });
eq('  no new money line for either order, however often it converges',
  sql(`SELECT COUNT(*) FROM revenue_entries WHERE status <> 'VOID'`), linesBefore);
eq('  the lump itself is untouched', sql(`SELECT amount_cents || ':' || received_cents FROM revenue_entries WHERE id = ${lit(LUMP)}`), dues + ':' + dues);
eq('  and it is no longer a money question', ((await req('/api/operator/money-truth')).data.data_questions || [])
  .filter((q) => q.entry_id === LUMP).length, 0);

/* ======================================================================== D */
console.log('\n== D: Revenue Track is the owner\'s; HSF only offers lines ==');
/* The owner's row a week off (the Sep 5 / Sep 12 case). Fixture days are not
   adjacent, so the wrong date is derived from the delivery day, never another fixture day. */
const WEEK_EARLIER = new Date(Date.parse(DAY_B + 'T12:00:00Z') - 7 * 86400000).toISOString().slice(0, 10);
const prev = await req('/api/operator/money-truth', { body: { action: 'TRACKER_PREVIEW', from: WEEK_EARLIER, rows: [
  { row_ordinal: 1, name: 'ZZ Cedar ' + stamp, date: WEEK_EARLIER, order: 'Junior', due: String(dueJ / 100), paid: String(dueJ / 100) },
  { row_ordinal: 2, name: 'ZZ Dogwood ' + stamp, date: DAY_B, order: 'Junior', due: String(dueJ / 100), paid: '' }
] } });
const raw = prev.data && prev.data.lines;
ok('the answer is three short lists: add, correct, ask', !!raw && Array.isArray(raw.add) && Array.isArray(raw.correct) && Array.isArray(raw.ask),
  prev.data && Object.keys(prev.data));
/* An older answer without lines is a FAIL line per expectation, never a crash. */
const lines = { add: (raw && raw.add) || [], correct: (raw && raw.correct) || [], ask: (raw && raw.ask) || [] };
ok('  a row on the wrong date is one CORRECT line', (lines.correct || []).some((l) => l === 'ZZ Cedar ' + stamp + ' | Date: ' + WEEK_EARLIER + ' -> ' + DAY_B), lines);
ok('  a blank Paid is one CORRECT line', (lines.correct || []).some((l) => l === 'ZZ Dogwood ' + stamp + ' | Paid: blank -> ' + (dueJ / 100)), lines);
ok('  the missing Junior is one ADD line in the sheet\'s columns',
  (lines.add || []).some((l) => l === ['ZZ Hazel ' + stamp, DAY_B, 'Junior', String(dueJ / 100), String(dueJ / 100)].join(' | ')), lines);
ok('  the make-good is added as 0 / 0 with its pieces',
  (lines.add || []).some((l) => l === ['ZZ Alder ' + stamp, DAY_B, 'Custom make-good - 220 pieces', '0', '0'].join(' | ')), lines);
ok('  no HSF id, key or sync word appears in any line', !!raw && !/ord_|HSF-ORDER|HSF_KEY|SYNC|rev_/.test(JSON.stringify(lines)), lines);
{
  const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === 'vendor' ? [] : walk(p)) : (/\.(m?js)$/.test(n) ? [p] : []); });
  const writers = walk(join(ROOT, 'functions')).filter((f) =>
    /sheets\.googleapis\.com|spreadsheets\/[^'"]*:(append|batchUpdate)|values:append|values\.update|SpreadsheetApp/.test(readFileSync(f, 'utf8')));
  eq('no code in functions/ writes a Google Sheet', writers.map((f) => f.slice(ROOT.length + 1)), []);
  const back = readFileSync(join(ROOT, 'functions/_lib/back-office.mjs'), 'utf8');
  ok('  and Revenue Track is never a back-office task', !/TRACKER_SYNC_MISSING/.test(back.replace(/\/\*[\s\S]*?\*\//g, '')));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
