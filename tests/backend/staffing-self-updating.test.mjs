/* CR1 — THE STAFFING ANSWER KEEPS ITSELF CURRENT, AND TODAY STAYS FAST (2026-09-21).
 *
 * P3's engine was live, but only `/api/operator/staffing-decision` ran it, and nothing in the
 * app called that. The one DAY_STAFFING card on TODAY was a snapshot from P3's own check.
 *
 * The architecture (functions/_lib/staffing-refresh.mjs): a business change is cheap; the day's
 * inputs are fingerprinted; a background run — one at a time, claimed atomically, coalesced over
 * COALESCE_SECONDS — solves only the days whose fingerprint moved; a failure keeps the last good
 * answer; TODAY reads hashes only and labels a stale card STAFFING UPDATING.
 *
 * Proven here, never calling the staffing endpoint:
 *   1 first real order → answer created        8 a burst of changes → coalesced
 *   2 nothing changed → no re-solve            9 concurrent attempts → one owns the claim
 *   3 another order → refresh                 10 a failed solve keeps the last answer, labelled
 *   4 driver YES → refresh                    11 REQUIRED → the card says so
 *   5 driver NO → refresh                     12 shortage resolved → the request clears
 *   6 hard end changes → refresh              13 TODAY stays fast
 *   7 truck working capacity changes → refresh
 * plus the card lifecycle READY / GETTING TIGHT / SUGGESTED / REQUIRED as a pure function.
 *
 *   node tests/backend/staffing-self-updating.test.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { giveTruck } from './_approve-helper.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { staffingObligations } from '../../functions/_lib/staffing-decision.mjs';
import { COALESCE_SECONDS } from '../../functions/_lib/staffing-refresh.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };

console.log('\n== the card lifecycle, as rules ==');
{
  const base = { date: '2099-01-02', words: { headline: 'X', detail: 'd.' }, ask: [{ name: 'Warrick Q' }], truck_info_needed: [] };
  const cardOf = (d) => staffingObligations(d).raise.find((r) => r.type === 'DAY_STAFFING') || null;
  ok('READY with room: no card', cardOf({ ...base, state: 'ENOUGH', tightness: { tight: false } }) === null);
  const tight = cardOf({ ...base, state: 'ENOUGH', tightness: { tight: true, says: 'Another junior would likely need one more driver.' } });
  ok('READY but tight: one NORMAL "GETTING TIGHT" card', tight && tight.urgency === 'NORMAL' && /GETTING TIGHT/.test(tight.summary), tight);
  const sug = cardOf({ ...base, state: 'SUGGESTED', words: { headline: '1 MORE DRIVER SUGGESTED', detail: 'd.' } });
  /* DO1: who to ask is Bray's (he texts drivers, from his own outreach card). Lyle's card says where
     the day stands and whose move it is — never a name he is expected to text. */
  ok('SUGGESTED: a NORMAL card, and whose move it is', sug && sug.urgency === 'NORMAL' && /SUGGESTED/.test(sug.summary) &&
     /Ask them from the driver list/.test(sug.detail) && !/Bray/.test(sug.detail) && !/Warrick/.test(sug.detail), sug);
  const req = cardOf({ ...base, state: 'REQUIRED', words: { headline: 'FIND 1 MORE DRIVER', detail: 'd.' } });
  ok('REQUIRED: a HIGH card', req && req.urgency === 'HIGH' && /FIND 1 MORE DRIVER/.test(req.summary), req);
  ok('all four are the SAME card (one entity per day), so a change updates it in place',
     [tight, sug, req].every((c) => c.entityType === 'delivery_day' && c.entityId === base.date));
}

const call = async (p, o = {}) => {
  const t = Date.now();
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null), ms: Date.now() - t };
};
const up = (await call('/api/health').catch(() => ({ status: 0 }))).status === 200;
const DB_FILE = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
  { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
if (!up || !DB_FILE) { console.log('\n(integration half NOT RUN — no dev server)'); console.log(`\nPASSED ${passes}   FAILED ${failures}`); process.exit(failures ? 1 : 0); }
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* A NEAR day nobody else uses: the refresh looks 21 days ahead, which is the point. */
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
const cards = () => Number(sql(`SELECT COUNT(*) FROM operator_obligations
  WHERE type = 'DAY_STAFFING' AND entity_id = ${lit(DAY)} AND completed_at IS NULL`));
const answer = () => { const v = sql(`SELECT value_json FROM operator_settings WHERE key = ${lit('staffing_fp:' + DAY)}`);
  try { return v ? JSON.parse(v) : null; } catch { return null; } };
const computedAt = () => (answer() || {}).computed_at || '';
const runs = () => Number(sql(`SELECT COALESCE(json_extract(value_json, '$.runs'), 0) FROM operator_settings
  WHERE key = 'staffing_refresh_last'`) || 0);
const todayTimes = [];
const openToday = async () => { const r = await call('/api/operator/today'); todayTimes.push(r.ms); return r; };
/* The designed freshness: after a change, the next run (at most COALESCE_SECONDS later, started
   by the change itself or the next TODAY) solves it. Allow a few windows. */
async function settle(until, ms = (COALESCE_SECONDS * 4 + 20) * 1000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (until()) return true;
    await openToday();
    await wait(2000);
  }
  return until();
}
const refreshedSince = (t) => () => computedAt() > t;

const tag = String(Date.now()).slice(-5);
const drv = await call('/api/operator/drivers', { body: { display_name: 'Zzstaff Selfdriver ' + tag,
  phone: '(555) 098-' + tag.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id;
const TRUCK = (await giveTruck(call, DRIVER, { capacity_juniors: 3, evidence_note: 'Staffing fixture. Not a real measurement.' }) || {});
const truckId = sql(`SELECT id FROM trucks WHERE driver_id = ${lit(DRIVER)} ORDER BY created_at DESC LIMIT 1`);
const orderIds = [];
const mk = async (n) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'staffself-' + tag + '-' + n,
    customer_name: 'Zzstaff Cust' + n + ' ' + tag, phone: '(555) 099-' + String(1000 + n),
    address: n + ' Staff Rd, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  orderIds.push(o.data.order_id);
};

try {
  console.log('\n== 1. the first real order ==');
  await mk(1);
  ok('1. the staffing answer is created automatically — nobody called the staffing endpoint',
     await settle(() => !!answer() && /HIGH\|FIND/.test(card())), { answer: answer(), card: card() });

  console.log('\n== 2. nothing changed ==');
  const t2 = computedAt(), r2 = runs();
  await wait((COALESCE_SECONDS + 2) * 1000);
  await openToday(); await wait(3000);
  ok('2. a refresh run happens, finds nothing changed, and solves nothing',
     runs() > r2 && computedAt() === t2, { runs_before: r2, runs_after: runs(), before: t2, after: computedAt() });

  console.log('\n== 3. another order ==');
  const t3 = computedAt();
  await mk(2);
  ok('3. the fingerprint moved and the day was re-solved', await settle(refreshedSince(t3)), { before: t3, after: computedAt() });

  console.log('\n== 11. REQUIRED, and 4. the driver says YES ==');
  ok('11. with nobody confirmed the card is REQUIRED (HIGH, FIND …)', /HIGH\|FIND/.test(card()), card());
  const t4 = computedAt();
  await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
  ok('4. YES re-solves the day', await settle(refreshedSince(t4)), { before: t4, after: computedAt() });
  ok('12. and the request for a driver clears (at most a NORMAL "getting tight" heads-up remains)',
     !/FIND|MORE DRIVER/.test(card()) && (card() === '' || /^NORMAL\|STAFFING READY — GETTING TIGHT/.test(card())), card());
  ok('   still ONE card for the day, never a duplicate', cards() <= 1, cards());

  console.log('\n== 6. the hard end changes ==');
  const t6 = computedAt();
  await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES', must_be_done_by: '10:00' } });
  ok('6. a hard end re-solves the day', await settle(refreshedSince(t6)), { before: t6, after: computedAt() });

  console.log('\n== 7. the truck’s working capacity changes (what P2R learns) ==');
  const t7 = computedAt();
  sql(`UPDATE trucks SET working_capacity_je = 2.0, working_capacity_basis = 'FIXTURE' WHERE id = ${lit(truckId)}`);
  ok('7. a new working capacity re-solves the day', await settle(refreshedSince(t7)), { before: t7, after: computedAt() });
  sql(`UPDATE trucks SET working_capacity_je = NULL, working_capacity_basis = NULL WHERE id = ${lit(truckId)}`);

  console.log('\n== 5. the driver says NO ==');
  const t5 = computedAt();
  await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'NO' } });
  ok('5. NO re-solves the day', await settle(refreshedSince(t5)), { before: t5, after: computedAt() });
  ok('   and the shortage is back (REQUIRED)', /HIGH\|FIND/.test(card()), card());

  console.log('\n== 8. a burst of changes ==');
  await wait((COALESCE_SECONDS + 2) * 1000);
  const r8 = runs();
  for (let n = 3; n <= 7; n++) await mk(n);              // five orders, seconds apart
  await wait(3000);
  ok('8. five changes inside one window started at most one run', runs() - r8 <= 1, { before: r8, after: runs() });

  console.log('\n== 9. concurrent attempts ==');
  await wait((COALESCE_SECONDS + 2) * 1000);
  const r9 = runs();
  await Promise.all(Array.from({ length: 6 }, () => call('/api/operator/today')));
  await wait(3000);
  ok('9. six simultaneous TODAY loads: exactly one run owned the claim', runs() - r9 === 1, { before: r9, after: runs() });

  console.log('\n== 10. a solve fails ==');
  await settle(() => !!answer() && answer().fingerprint && !((answer() || {}).failed_at));
  const good = answer(), goodCard = card();
  sql(`INSERT OR REPLACE INTO operator_settings (key, value_json, updated_at, updated_by)
       VALUES ('staffing_refresh_fail_next', '{}', datetime('now'), 'test')`);
  await mk(8);
  ok('10. the failed run is recorded', await settle(() => !!(answer() || {}).failed_at), answer());
  ok('    the last good answer and card are kept', (answer() || {}).state === good.state && card() === goodCard,
     { good, now: answer(), goodCard, card: card() });
  const t10 = await openToday();
  const shown = ((t10.data && t10.data.needs_you) || []).find((n) => n.obligation_type === 'DAY_STAFFING' && n.entity_id === DAY);
  ok('    and TODAY says it is updating rather than presenting it as current',
     !shown || (shown.staffing_updating === true && /STAFFING UPDATING/.test(shown.detail)), shown);
  ok('    the next run succeeds and clears the failure', await settle(() => !(answer() || {}).failed_at), answer());
} finally {
  /* The day is real and near: leave nothing that another suite or the seeded Saturday would read. */
  for (const id of orderIds) {
    await call('/api/operator/orders/' + id, { method: 'PATCH', body: { order_status: 'CANCELED',
      cancel_reason: 'staffing-self-updating fixture' } });
  }
  await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'NO' } });
  sql(`DELETE FROM operator_settings WHERE key = 'staffing_refresh_fail_next'`);
  sql(`UPDATE operator_obligations SET completed_at = datetime('now'), evidence_ref = 'fixture cleanup'
        WHERE entity_id = ${lit(DAY)} AND completed_at IS NULL`);
}

console.log('\n== a day that has passed ==');
{
  const past = addDays(today, -3);
  sql(`INSERT INTO operator_obligations (id, type, entity_type, entity_id, urgency, summary, detail, created_at)
       VALUES ('obl_staffpast_${tag}', 'DAY_STAFFING', 'delivery_day', ${lit(past)}, 'HIGH', 'FIND 1 MORE DRIVER — ${past}', 'fixture', datetime('now'))`);
  ok('its staffing card closes itself', await settle(() => sql(
    `SELECT COUNT(*) FROM operator_obligations WHERE id = 'obl_staffpast_${tag}' AND completed_at IS NULL`) === '0'));
}

console.log('\n== 13. TODAY stays fast ==');
{
  const s = todayTimes.slice().sort((a, b) => a - b);
  const median = s[Math.floor(s.length / 2)], p90 = s[Math.floor(s.length * 0.9)];
  console.log('  TODAY over ' + s.length + ' loads during this suite: median ' + median + ' ms, p90 ' + p90 + ' ms, max ' + s[s.length - 1] + ' ms');
  ok('13. TODAY never waits on a solve (median under 1 s on local dev)', median < 1000, { median, p90 });
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
