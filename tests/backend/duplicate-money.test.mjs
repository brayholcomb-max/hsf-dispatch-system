/* DUPLICATE MONEY UNDER OVERLAP (ops-integrity-1, 2026-10-07; code scan of live 468173c).
 *
 *   BUG-1   ENTER HOURS sent no key and the one-record check was a read: two saves in flight (a
 *           double tap, a retry after a lost reply) both inserted a typed work row, and each became
 *           its own pay row. Now: one write_key per opening, spent in write_keys in the same batch
 *           as the row; and the insert itself refuses a second record for the person and day unless
 *           it is ADDITIONAL with a reason.
 *   RISK-1  I HAVE IT read the custody row OPEN, then wrote the owner row and settled the old one in
 *           a separate batch with no OPEN guard: two overlapping taps doubled the cash in the house.
 *           Now the owner row is written only while the old row is OPEN and unsuperseded, in the
 *           same batch as the guarded settle; the loser is answered as a replay.
 *   RISK-2  FINISH DAY derived APP work whenever there was no earlier APP row, so hours already
 *           typed for that person and day were paid again. Now any recorded work for the day holds
 *           the derivation; the app's figure is kept for comparison (audit WORK_DERIVATION_HELD)
 *           and raised as a review when it differs, never paid twice. The insert is conditional in
 *           one statement, so the check cannot be split by hours typed at the same moment.
 *
 * Part A runs the real handlers against the real schema in memory, with true interleaving: each
 * group is fired with Promise.all through a gate that holds every money write until all of the
 * requests have reached theirs, so each is past its reads before any writes (see gated()).
 * Part B fires overlapping HTTP requests at the dev server (local D1) when one is running.
 *
 * FAKE DATA ONLY.   node tests/backend/duplicate-money.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { spawnSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { freshDb, ins } from './_memory-db.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { deriveWorkFromDayClose, recordDerivedWork, releasePayForRoute, backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import * as officeApi from '../../functions/api/operator/back-office.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let passes = 0, failures = 0, notRun = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got)); }
};
const eq = (what, a, b) => ok(what, JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

const TS = '2031-05-17T20:00:00.000Z';
const TOKEN = 'hsfo_dupmoney_bray';
let seq = 0;
const nid = (p) => p + '_' + (++seq).toString().padStart(4, '0');

/* TRUE OVERLAP, MADE DETERMINISTIC. A single-threaded in-memory database would otherwise let one
   request run from its read to its write before the other reads (no overlap at all). The handlers get
   a database whose money writes (employee_work / cash_custody inserts and settles) wait at a gate
   until every request in the group has reached its write — so each has done its reads first, which
   is exactly the window two phones or two taps open on D1. Writes outside a group pass straight through. */
const MONEY_WRITE = /\b(INSERT\s+INTO\s+(employee_work|cash_custody)|UPDATE\s+cash_custody)\b/i;
function gated(db) {
  let gate = null;
  const pass = async () => {
    if (!gate || gate.open) return;
    gate.arrived += 1;
    if (gate.arrived >= gate.n) { gate.open = true; gate.release(); return; }
    await Promise.race([gate.p, new Promise((r) => setTimeout(r, 300))]);
  };
  const wrap = (u, sql) => ({
    __u: u, __sql: u.__sql, __args: u.__args,
    bind: (...a) => wrap(u.bind(...a), sql),
    first: (...a) => u.first(...a), all: (...a) => u.all(...a), raw: (...a) => u.raw(...a),
    run: async (...a) => { if (MONEY_WRITE.test(sql)) await pass(); return u.run(...a); }
  });
  return {
    prepare: (sql) => wrap(db.prepare(sql), sql),
    batch: async (stmts) => {
      if (stmts.some((x) => MONEY_WRITE.test(x.__sql || ''))) await pass();
      return db.batch(stmts.map((x) => x.__u || x));
    },
    exec: (...a) => db.exec(...a),
    /* Every request in fn() reaches its money write before any of them makes it. */
    together: async (n, fn) => {
      let release; const p = new Promise((r) => { release = r; });
      gate = { n, arrived: 0, open: false, p, release };
      try { return await fn(); } finally { gate = null; }
    }
  };
}

async function world() {
  const { raw, db: plainDb } = freshDb();
  const db = gated(plainDb);
  ins(raw, 'standards_revisions', { rev: 1, active: 1, driver_hourly_cents: 1600, packages_json: '{}', created_at: TS });
  ins(raw, 'operator_devices', { id: 'opd_bray', identity: 'BRAY', device_token_hash: await sha256Hex(TOKEN), active: 1, created_at: TS });
  ins(raw, 'drivers', { id: 'drv_a', display_name: 'Ana Driver', phone: '(555) 010-0111', active: 1, role: 'DRIVER', created_at: TS, updated_at: TS });
  const call = async (body) => {
    const res = await officeApi.onRequestPost({ request: new Request('https://x/api/operator/back-office',
      { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
    const j = await res.json();
    return { status: res.status, data: j.data || j, error: j.error || null };
  };
  const work = (date) => raw.prepare(`SELECT id, source, minutes, notes FROM employee_work WHERE driver_id = 'drv_a' AND work_date = ?
                                        AND status = 'RECORDED' ORDER BY created_at, id`).all(date);
  return { raw, db, call, work };
}

/* ============================================================ A. BUG-1 */
console.log('\n== A1. ENTER HOURS: two saves in flight with the same key are one record ==');
{
  const { raw, db, call, work } = await world();
  const D = '2031-05-03';
  const [a, b] = await db.together(2, () => Promise.all([
    call({ work: { driver_id: 'drv_a', work_date: D, hours: 6.5, write_key: 'hrs-k1' } }),
    call({ work: { driver_id: 'drv_a', work_date: D, hours: 6.5, write_key: 'hrs-k1' } })]));
  eq('both answered 200', [a.status, b.status], [200, 200]);
  eq('  one work record for the day', work(D).length, 1);
  ok('  both name the same record', a.data.work_id && a.data.work_id === b.data.work_id, [a.data, b.data]);
  eq('  exactly one of them says it was already recorded', [!!a.data.already, !!b.data.already].filter(Boolean).length, 1);
  const again = await call({ work: { driver_id: 'drv_a', work_date: D, hours: 6.5, write_key: 'hrs-k1' } });
  ok('a retry after the reply was lost gets the original back, no 409', again.status === 200 && again.data.already && again.data.work_id === a.data.work_id, again);
  const [c1, c2] = await Promise.all([call({ calculate: a.data.work_id }), call({ calculate: b.data.work_id })]);
  eq('  calculating it from both replies owes it once', raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation WHERE work_id = ?`).get(a.data.work_id).n, 1);
  ok('  (calculate answered)', c1.status === 200 && c2.status === 200, [c1, c2]);
}

console.log('\n== A2. ENTER HOURS: overlapping saves with different keys (or none) cannot both land ==');
{
  const { db, call, work } = await world();
  const D = '2031-05-10';
  const r = await db.together(2, () => Promise.all([
    call({ work: { driver_id: 'drv_a', work_date: D, hours: 6, write_key: 'hrs-x' } }),
    call({ work: { driver_id: 'drv_a', work_date: D, hours: 6, write_key: 'hrs-y' } })]));
  eq('one saved, one refused WORK_ALREADY_RECORDED', r.map((x) => x.status).sort(), [200, 409]);
  eq('  one record', work(D).length, 1);
  const D2 = '2031-05-24';
  const five = await db.together(5, () => Promise.all([1, 2, 3, 4, 5].map(() => call({ work: { driver_id: 'drv_a', work_date: D2, hours: 5 } }))));
  eq('five overlapping saves with no key: one record', work(D2).length, 1);
  eq('  one 200 and four 409', five.map((x) => x.status).sort(), [200, 409, 409, 409, 409]);
  const extra = await call({ work: { driver_id: 'drv_a', work_date: D2, hours: 1, additional: true, additional_reason: 'Drive back', write_key: 'hrs-add' } });
  eq('ADDITIONAL with a reason is still allowed', extra.status, 200);
  const [e1, e2] = await db.together(2, () => Promise.all([
    call({ work: { driver_id: 'drv_a', work_date: D2, hours: 1, additional: true, additional_reason: 'Second load', write_key: 'hrs-add2' } }),
    call({ work: { driver_id: 'drv_a', work_date: D2, hours: 1, additional: true, additional_reason: 'Second load', write_key: 'hrs-add2' } })]));
  eq('  two overlapping ADDITIONAL saves with one key are one extra record', work(D2).length, 3);
  ok('  and both replies name it', e1.data.work_id === e2.data.work_id && e1.status === 200 && e2.status === 200, [e1, e2]);
}

/* ============================================================ A. RISK-1 */
console.log('\n== A3. I HAVE IT: two overlapping taps hand the cash over once ==');
{
  const { raw, db, call } = await world();
  const made = await call({ custody: { amount: 295, held_by_kind: 'DRIVER', driver_id: 'drv_a' } });
  const cid = made.data.custody_id;
  const [a, b] = await db.together(2, () => Promise.all([call({ custody: { settle: cid, to: 'OWNER' } }), call({ custody: { settle: cid, to: 'OWNER' } })]));
  eq('both answered 200', [a.status, b.status], [200, 200]);
  eq('  one owner row supersedes the driver row', raw.prepare(`SELECT COUNT(*) AS n FROM cash_custody WHERE supersedes_id = ?`).get(cid).n, 1);
  eq('  one moved, one answered as a replay', [!!a.data.moved, !!b.data.moved].sort(), [false, true]);
  ok('  both name the same owner row', a.data.custody_id === b.data.custody_id, [a.data, b.data]);
  eq('  the driver row is SETTLED', raw.prepare(`SELECT status FROM cash_custody WHERE id = ?`).get(cid).status, 'SETTLED');
  eq('  cash in the house is $295, not $590',
    raw.prepare(`SELECT SUM(amount_cents) AS c FROM cash_custody WHERE held_by_kind = 'OWNER' AND status = 'OPEN'`).get().c, 29500);
  const m2 = await call({ custody: { amount: 100, held_by_kind: 'DRIVER', driver_id: 'drv_a' } });
  const five = await db.together(5, () => Promise.all([1, 2, 3, 4, 5].map(() => call({ custody: { settle: m2.data.custody_id, to: 'OWNER' } }))));
  eq('five overlapping taps: one owner row', raw.prepare(`SELECT COUNT(*) AS n FROM cash_custody WHERE supersedes_id = ?`).get(m2.data.custody_id).n, 1);
  eq('  all answered 200, one moved', [five.every((x) => x.status === 200), five.filter((x) => x.data.moved).length], [true, 1]);
  const [d1, d2] = await db.together(2, () => Promise.all([call({ custody: { settle: a.data.custody_id, to: 'DEPOSITED' } }),
                                      call({ custody: { settle: a.data.custody_id, to: 'DEPOSITED' } })]));
  eq('two overlapping BANKED taps deposit it once', raw.prepare(`SELECT COUNT(*) AS n FROM cash_custody WHERE supersedes_id = ?`).get(a.data.custody_id).n, 1);
  ok('  (both answered)', d1.status === 200 && d2.status === 200, [d1, d2]);
}

/* ============================================================ A. RISK-2 */
function closedDay(raw, { rid, D, departed, closed }) {
  ins(raw, 'routes', { id: rid, route_date: D, driver_id: 'drv_a', status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  const oid = 'ord_' + rid, sid = 'stp_' + rid;
  ins(raw, 'orders', { id: oid, customer_name: 'ZZ Customer ' + rid, canonical_key: oid, amount_due_cents: 29500,
    order_status: 'COMPLETED', pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_stops', { id: sid, route_id: rid, order_id: oid, stop_sequence: 0, status: 'COMPLETE', finalized_amount_cents: 29500,
    data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
  ins(raw, 'route_departures', { id: 'dep_' + rid, route_id: rid, driver_id: 'drv_a', delivery_date: D, departed_at: departed, created_at: TS, updated_at: TS });
  ins(raw, 'route_day_close', { route_id: rid, driver_id: 'drv_a', delivery_date: D, return_kind: 'BARN', return_at: closed,
    closed_at: closed, received_at: closed, closed_by: 'DRIVER', recorded_late: 0, created_at: TS });
}

console.log('\n== A4. FINISH DAY after typed hours: no second paid row; the app\'s figure is kept and raised ==');
{
  const { raw, db, call, work } = await world();
  const D = '2031-06-07', rid = 'rte_r2a';
  const typed = await call({ work: { driver_id: 'drv_a', work_date: D, hours: 6, write_key: 'hrs-r2' } });
  await call({ calculate: typed.data.work_id });
  closedDay(raw, { rid, D, departed: D + 'T13:00:00.000Z', closed: D + 'T21:00:00.000Z' });   // 480 min by the app
  const d = await deriveWorkFromDayClose(db, { routeId: rid, now: TS, entered_by: 'FINISH_DAY' });
  eq('the derivation is held: WORK_ALREADY_RECORDED, pointing at the typed record', [d.created, d.reason, d.work_id], [false, 'WORK_ALREADY_RECORDED', typed.data.work_id]);
  eq('  the app\'s figure travels with it', d.app_record && d.app_record.minutes, 480);
  eq('  still one work record for the day', work(D).map((w) => w.source), ['MANUAL_CONFIRMED']);
  eq('  the app\'s figure is kept once in audit_log', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'WORK_DERIVATION_HELD' AND entity_id = ?`).get(rid).n, 1);
  await deriveWorkFromDayClose(db, { routeId: rid, now: TS });
  eq('  and a second FINISH DAY does not add a second note', raw.prepare(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'WORK_DERIVATION_HELD' AND entity_id = ?`).get(rid).n, 1);
  const rel = await releasePayForRoute(db, rid, { now: TS, entered_by: 'FINISH_DAY' });
  eq('pay release for the route creates nothing', [rel.created, raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation WHERE driver_id = 'drv_a' AND work_date = ?`).get(D).n], [false, 1]);
  let needs = (await backOfficeNeeds(db, { now: Date.parse(TS) })).filter((n) => n.type === 'POSSIBLE_DUPLICATE_WORK' && n.work_date === D);
  ok('Needs attention raises the difference (6 h typed, 8 h by the app) as a review, not an amount',
    needs.length === 1 && needs[0].held_app_record && /6 h/.test(needs[0].detail) && /8 h/.test(needs[0].detail) && needs[0].severity === 'WARN', needs);
  const comp = raw.prepare(`SELECT id FROM employee_compensation WHERE work_id = ?`).get(typed.data.work_id);
  await call({ pay: { compensation_id: comp.id, method: 'CASH' } });
  needs = (await backOfficeNeeds(db, { now: Date.parse(TS) })).filter((n) => n.type === 'POSSIBLE_DUPLICATE_WORK' && n.work_date === D);
  eq('  and stops asking once the typed day is paid', needs.length, 0);

  const D2 = '2031-06-14', rid2 = 'rte_r2b';
  await call({ work: { driver_id: 'drv_a', work_date: D2, hours: 8 } });
  closedDay(raw, { rid: rid2, D: D2, departed: D2 + 'T13:00:00.000Z', closed: D2 + 'T21:05:00.000Z' });   // 485 min
  const viaOffice = await call({ derive_work: rid2 });
  eq('the back office\'s derive_work is held the same way', [viaOffice.data.created, viaOffice.data.reason], [false, 'WORK_ALREADY_RECORDED']);
  eq('  no difference worth raising when they agree within 15 min',
    (await backOfficeNeeds(db, { now: Date.parse(TS) })).filter((n) => n.type === 'POSSIBLE_DUPLICATE_WORK' && n.work_date === D2).length, 0);

  const D3 = '2031-06-21', rid3 = 'rte_r2c';
  closedDay(raw, { rid: rid3, D: D3, departed: D3 + 'T13:00:00.000Z', closed: D3 + 'T21:00:00.000Z' });
  const plain = await deriveWorkFromDayClose(db, { routeId: rid3, now: TS });
  const w3 = await recordDerivedWork(db, plain.record, { enteredBy: 'FINISH_DAY', ts: TS });
  eq('control: a day with no typed hours still derives its app record', [plain.created, w3.inserted, work(D3).map((w) => w.source)], [true, true, ['APP_DERIVED']]);
  const typedAfter = await call({ work: { driver_id: 'drv_a', work_date: D3, hours: 7 } });
  eq('  and hours typed after it are refused unless ADDITIONAL', typedAfter.status, 409);
}

console.log('\n== A5. FINISH DAY and typed hours at the same moment: one record either way ==');
{
  for (const order of ['derive-first', 'typed-first']) {
    const { raw, db, call, work } = await world();
    const D = order === 'derive-first' ? '2031-07-05' : '2031-07-12', rid = 'rte_race_' + order;
    closedDay(raw, { rid, D, departed: D + 'T13:00:00.000Z', closed: D + 'T21:00:00.000Z' });
    /* Both past their reads before either writes: the derivation sees no work, the typed save sees none. */
    const finishDay = async () => {
      const d = await deriveWorkFromDayClose(db, { routeId: rid, now: TS, entered_by: 'FINISH_DAY' });
      return d.created ? recordDerivedWork(db, d.record, { enteredBy: 'FINISH_DAY', ts: TS }) : { inserted: false, held: d };
    };
    const typing = () => call({ work: { driver_id: 'drv_a', work_date: D, hours: 6, write_key: 'hrs-race-' + order } });
    const [fd, ty] = await db.together(2, () => order === 'derive-first'
      ? Promise.all([finishDay(), typing()]) : Promise.all([typing(), finishDay()]).then((x) => x.reverse()));
    eq(order + ': exactly one work record for the day', work(D).length, 1);
    const won = work(D)[0].source;
    ok('  the loser wrote nothing and says so (' + won + ' kept)',
      won === 'APP_DERIVED' ? (ty.status === 409 && fd.inserted) : (ty.status === 200 && !fd.inserted), { fd, ty });
    await call({ derive_work: rid });
    await call({ calculate: work(D)[0].id });
    await releasePayForRoute(db, rid, { now: TS });
    eq('  and at most one amount owed for the day', raw.prepare(`SELECT COUNT(*) AS n FROM employee_compensation WHERE driver_id = 'drv_a' AND work_date = ?`).get(D).n, 1);
  }
}

/* ============================================================ B. against the dev server */
console.log('\n== B. the same overlaps over HTTP, against the dev server and its D1 ==');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  notRun += 1;
  console.log('NOT RUN — no dev server on ' + API);
} else {
  const req = async (path, body) => {
    const res = await fetch(API + path, { method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const j = await res.json().catch(() => ({}));
    return { status: res.status, data: j.data || j };
  };
  const stamp = String(Date.now()).slice(-6);
  const drv = await req('/api/operator/drivers', { display_name: 'ZZ Dup Driver ' + stamp, phone: '(555) 075-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: false });
  const DRIVER = drv.data.driver_id;
  ok('B0. a fixture driver', !!DRIVER, drv);
  const yr = 2900 + (Number(stamp) % 90);
  const D1 = yr + '-02-03', D2 = yr + '-02-10';
  const same = await Promise.all([1, 2].map(() => req('/api/operator/back-office', { work: { driver_id: DRIVER, work_date: D1, hours: 6.5, write_key: 'hrs-b-' + stamp } })));
  eq('B1. same key, two requests in flight: both 200', same.map((r) => r.status), [200, 200]);
  ok('  and both name one record', same[0].data.work_id && same[0].data.work_id === same[1].data.work_id, same.map((r) => r.data));
  const diff = await Promise.all(['a', 'b', 'c'].map((k) => req('/api/operator/back-office', { work: { driver_id: DRIVER, work_date: D2, hours: 6, write_key: 'hrs-b-' + k + stamp } })));
  eq('B2. three keys in flight for one day: one 200, two 409', diff.map((r) => r.status).sort(), [200, 409, 409]);
  const m = await req('/api/operator/back-office', { custody: { amount: 295, held_by_kind: 'DRIVER', driver_id: DRIVER } });
  const settle = await Promise.all([1, 2, 3].map(() => req('/api/operator/back-office', { custody: { settle: m.data.custody_id, to: 'OWNER' } })));
  eq('B3. three I HAVE IT taps in flight: all 200, one moved', [settle.map((r) => r.status), settle.filter((r) => r.data.moved).length], [[200, 200, 200], 1]);
  ok('  and all name one owner row', new Set(settle.map((r) => r.data.custody_id)).size === 1, settle.map((r) => r.data));
  /* The database's own count, read locally (never --remote). */
  const q = (sql) => {
    const r = spawnSync('npx', ['--yes', 'wrangler@4.121.0', 'd1', 'execute', 'hsf-shared-data', '--local', '--json', '--command', sql],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
    try { return JSON.parse(r.stdout)[0].results; } catch { return null; }
  };
  const w = q(`SELECT work_date, COUNT(*) AS n FROM employee_work WHERE driver_id = '${DRIVER}' AND status = 'RECORDED' GROUP BY work_date ORDER BY work_date`);
  const c = q(`SELECT COUNT(*) AS n FROM cash_custody WHERE supersedes_id = '${m.data.custody_id}'`);
  if (!w || !c) { notRun += 1; console.log('NOT RUN — local D1 could not be read for the counts'); }
  else {
    eq('B4. local D1: one work record on each day', w.map((r) => [r.work_date, r.n]), [[D1, 1], [D2, 1]]);
    eq('  and one owner row for the cash', c[0].n, 1);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN ' + notRun);
if (failures) process.exit(1);
