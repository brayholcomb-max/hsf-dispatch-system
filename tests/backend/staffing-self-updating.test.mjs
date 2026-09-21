/* CR1 — THE STAFFING ANSWER KEEPS ITSELF CURRENT (2026-09-21).
 *
 * P3's engine was live, but only `/api/operator/staffing-decision` ran it, and nothing in the
 * app called that. The one DAY_STAFFING card on TODAY was a snapshot from P3's own check.
 *
 * This walks one real day through the life a Saturday actually has, and never calls the
 * staffing endpoint:
 *   orders arrive, nobody is confirmed      → TODAY raises FIND … MORE DRIVER, on its own
 *   TODAY again with nothing changed        → no second solve (the fingerprint held)
 *   a driver says YES                       → the card follows (closes, or GETTING TIGHT)
 *   more wood than one truck can carry      → the shortage comes back
 *   the day passes                          → its card closes
 *
 *   node tests/backend/staffing-self-updating.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { giveTruck } from './_approve-helper.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const up = (await call('/api/health').catch(() => ({ status: 0 }))).status === 200;
const DB_FILE = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
  { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
if (!up || !DB_FILE) { console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const sql = (q) => execFileSync('sqlite3', [DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* A NEAR day nobody else uses: the refresh looks 21 days ahead, which is the point — a
   far-future fixture Saturday would never be refreshed. Weekdays first, away from the seeded
   demo Saturday. */
const today = businessToday();
let DAY = null;
for (let i = 3; i <= 20 && !DAY; i++) {
  const d = addDays(today, i);
  const dow = new Date(d + 'T12:00:00Z').getUTCDay();
  if (dow === 6 || dow === 0) continue;
  const busy = Number(sql(`SELECT
    (SELECT COUNT(*) FROM orders WHERE COALESCE(planned_date, requested_date) = ${lit(d)}) +
    (SELECT COUNT(*) FROM driver_availability WHERE delivery_date = ${lit(d)}) +
    (SELECT COUNT(*) FROM operator_obligations WHERE entity_id = ${lit(d)})`));
  if (!busy) DAY = d;
}
ok('a near, empty day is available for the fixture', !!DAY, DAY);

const card = () => sql(`SELECT COALESCE(urgency,'') || '|' || COALESCE(summary,'') FROM operator_obligations
  WHERE type = 'DAY_STAFFING' AND entity_id = ${lit(DAY)} AND completed_at IS NULL`);
const stamp = () => sql(`SELECT COALESCE(json_extract(value_json, '$.computed_at'), '') FROM operator_settings
  WHERE key = ${lit('staffing_fp:' + DAY)}`);
/* TODAY is what Lyle opens; the refresh runs after it answers. Wait for it to settle. */
/* The refresh runs at most once a minute (MIN_SECONDS_BETWEEN_RUNS), so a change can take a
   little over a minute to show: that is the designed behaviour, and the waits allow for it. */
async function openTodayAndSettle(until, ms = 150000) {
  const t0 = Date.now();
  await call('/api/operator/today');
  while (Date.now() - t0 < ms) {
    if (until()) return true;
    await wait(750);
    if ((Date.now() - t0) % 10000 < 800) await call('/api/operator/today');   // the next load after the minute picks it up
  }
  return until();
}

const tag = String(Date.now()).slice(-5);
const drv = await call('/api/operator/drivers', { body: { display_name: 'Zzstaff Selfdriver ' + tag,
  phone: '(555) 098-' + tag.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id;
await giveTruck(call, DRIVER, { capacity_juniors: 3, evidence_note: 'Staffing fixture. Not a real measurement.' });
const orderIds = [];
const mk = async (n) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'staffself-' + tag + '-' + n,
    customer_name: 'Zzstaff Cust' + n + ' ' + tag, phone: '(555) 099-' + String(1000 + n),
    address: n + ' Staff Rd, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  orderIds.push(o.data.order_id);
};

try {
  console.log('\n== orders arrive; nobody is confirmed ==');
  await mk(1); await mk(2);
  ok('TODAY raises the staffing card on its own — nobody called the staffing endpoint',
     await openTodayAndSettle(() => /HIGH\|FIND/.test(card())), card());
  const first = stamp();
  ok('  and records what it was computed from', !!first, first);

  console.log('\n== TODAY again, nothing changed ==');
  /* Past the one-minute throttle, so a refresh really runs — and finds nothing changed. */
  await wait(62000); await call('/api/operator/today'); await wait(5000);
  ok('no second solve: the fingerprint held', stamp() === first, { before: first, after: stamp() });

  console.log('\n== the driver says YES ==');
  await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
  ok('the card follows: no longer asking for a driver', await openTodayAndSettle(
    () => !/FIND|MORE DRIVER/.test(card())), card());
  const afterYes = card();
  ok('  and says STAFFING READY — GETTING TIGHT when one more order would not fit, or nothing at all',
     afterYes === '' || /NORMAL\|STAFFING READY — GETTING TIGHT/.test(afterYes), afterYes);

  console.log('\n== more wood than one truck and one day can carry ==');
  for (let n = 3; n <= 9; n++) await mk(n);
  ok('the shortage comes back on its own', await openTodayAndSettle(() => /HIGH\|FIND/.test(card())), card());
} finally {
  /* The day is real and near: leave nothing that another suite or the seeded Saturday would read. */
  for (const id of orderIds) {
    await call('/api/operator/orders/' + id, { method: 'PATCH', body: { order_status: 'CANCELED',
      cancel_reason: 'staffing-self-updating fixture' } });
  }
  await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'NO' } });
  sql(`UPDATE operator_obligations SET completed_at = datetime('now'), evidence_ref = 'fixture cleanup'
        WHERE entity_id = ${lit(DAY)} AND completed_at IS NULL`);
}

console.log('\n== a day that has passed ==');
{
  const past = addDays(today, -3);
  sql(`INSERT INTO operator_obligations (id, type, entity_type, entity_id, urgency, summary, detail, created_at)
       VALUES ('obl_staffpast_${tag}', 'DAY_STAFFING', 'delivery_day', ${lit(past)}, 'HIGH', 'FIND 1 MORE DRIVER — ${past}', 'fixture', datetime('now'))`);
  ok('its staffing card closes itself', await openTodayAndSettle(() => sql(
    `SELECT COUNT(*) FROM operator_obligations WHERE id = 'obl_staffpast_${tag}' AND completed_at IS NULL`) === '0'));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
