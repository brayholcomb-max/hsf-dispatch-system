/* ORDER SYNC IS OFF WITHIN HALF AN HOUR, NOT SIX (order-sync-30min, 2026-10-17).
 *
 * Owner, 10/17: orders must never be lost, and the volume is about to grow three or four times. The bridge
 * reports in every minute, but the ORDER SYNC IS OFF card and Bray's SYSTEM_FAILURE alert waited for six hours
 * of silence. Now:
 *
 *   · half an hour of silence while HSF is open (7 AM to 10 PM, Georgia time) is an outage;
 *   · three hours at night, so a quiet night does not wake Bray;
 *   · once raised it stays raised until the bridge is heard from (no flicker at 10 PM, no second buzz);
 *   · a bridge that reaches HSF but whose orders keep failing to save is an outage after a few minutes;
 *   · the notifier's fifteen-minute pass checks intake itself, so a dead bridge on a day nobody opens the app
 *     still reaches Bray (it used to raise nothing until somebody loaded TODAY);
 *   · the sources screen, system status, TODAY and the alert all use the one rule.
 *
 *   node tests/backend/order-sync-health.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import {
  isOperatingHours, silentTooLong, orderSourceHealth,
  QUIET_MINUTES_OPEN, QUIET_MINUTES_CLOSED, ERROR_MINUTES
} from '../../functions/_lib/order-sync-health.mjs';
import { orderSyncObligations, syncOrderSyncHealth, deriveObligations } from '../../functions/_lib/obligations.mjs';
import { writeRules } from '../../functions/_lib/notify-rules.mjs';
import { onRequestPost as bridgePost } from '../../functions/api/intake/bridge.js';
import { businessToday, addDays, businessMinutes } from '../../functions/_lib/business-date.mjs';
import { run as notifierRun } from '../../workers/notifier/index.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const iso = (ms) => new Date(ms).toISOString();
/* An instant at a Georgia clock time, found with the shared business clock (no time zone named here). */
function eastern(date, hh, mm) {
  let t = Date.parse(date + 'T12:00:00Z');
  for (let i = 0; i < 3; i++) t += ((hh * 60 + mm) - businessMinutes(t)) * 60000;
  return t;
}
const MIN = 60000;
const today = businessToday();
const tomorrow = addDays(today, 1);
const src = (over = {}) => ({ id: 'SOURCE_A', label: 'CURRENT WEBSITE', ...over });
const stateAt = (lastPoll, now, extra = {}) => orderSourceHealth(src({ last_poll_at: iso(lastPoll), last_success_at: iso(lastPoll), ...extra }), now).state;

console.log('\n== 1. HSF is open 7:00 AM to 10:00 PM, Georgia time ==');
{
  eq('6:59 AM is closed, 7:00 AM is open', [isOperatingHours(eastern(today, 6, 59)), isOperatingHours(eastern(today, 7, 0))], [false, true]);
  eq('9:59 PM is open, 10:00 PM is closed', [isOperatingHours(eastern(today, 21, 59)), isOperatingHours(eastern(today, 22, 0))], [true, false]);
  eq('the limits are half an hour open, three hours at night, five minutes of failing', [QUIET_MINUTES_OPEN, QUIET_MINUTES_CLOSED, ERROR_MINUTES], [30, 180, 5]);
}

console.log('\n== 2. half an hour of silence in the day is an outage ==');
{
  const ten = eastern(today, 10, 0);
  eq('heard from at 10:00 AM: fine at 10:29', stateAt(ten, ten + 29 * MIN), 'HEALTHY');
  eq('  and off at 10:30 (it used to wait until 4:00 PM)', stateAt(ten, ten + 30 * MIN), 'QUIET');
  eq('  still off at 3:00 PM', stateAt(ten, ten + 5 * 60 * MIN), 'QUIET');
  eq('never heard from at all is its own state', orderSourceHealth(src({ last_poll_at: null }), ten).state, 'NEVER_RAN');
}

console.log('\n== 3. a quiet night does not page Bray: three hours at night ==');
{
  const eleven = eastern(today, 23, 0);
  eq('heard from at 11:00 PM: fine at 1:30 AM', stateAt(eleven, eleven + 150 * MIN), 'HEALTHY');
  eq('  off at 2:00 AM (three hours)', stateAt(eleven, eleven + 180 * MIN), 'QUIET');
  const five = eastern(tomorrow, 5, 0);
  eq('heard from at 5:00 AM: fine at 6:50 AM (night rule)', stateAt(five, eastern(tomorrow, 6, 50)), 'HEALTHY');
  eq('  off at 7:00 AM: two hours of silence the moment HSF opens', stateAt(five, eastern(tomorrow, 7, 0)), 'QUIET');
  const late = eastern(today, 21, 50);
  eq('heard from at 9:50 PM: fine at 10:25 PM (only ten open minutes of it)', stateAt(late, eastern(today, 22, 25)), 'HEALTHY');
}

console.log('\n== 4. once off, it stays off until the bridge is heard from (no flicker at 10 PM) ==');
{
  const last = eastern(today, 21, 20);
  eq('heard from at 9:20 PM: off at 9:50 PM', stateAt(last, eastern(today, 21, 50)), 'QUIET');
  eq('  still off at 10:30 PM, under the night rule', stateAt(last, eastern(today, 22, 30)), 'QUIET');
  eq('  still off at 11:59 PM, so it is never cleared and raised again', stateAt(last, eastern(today, 23, 59)), 'QUIET');
  ok('the rule is about the silence, both ends of it', silentTooLong(iso(last), eastern(today, 22, 30), 30) === true);
}

console.log('\n== 5. a bridge that reaches HSF but whose orders fail to save ==');
{
  const now = eastern(today, 11, 0);
  const failing = (lastGood, errAt) => orderSourceHealth(src({ last_poll_at: iso(now - MIN), last_success_at: iso(lastGood),
    last_error: 'Orders from this sheet failed to save: boom', last_error_at: iso(errAt) }), now).state;
  eq('one failed poll after a good one a minute before: not an outage (a blip)', failing(now - 2 * MIN, now - MIN), 'HEALTHY');
  eq('failing for five minutes in the day: off', failing(now - 6 * MIN, now - MIN), 'ERRORING');
  const night = eastern(today, 23, 30);
  eq('failing for six minutes at night: waits for the night rule',
     orderSourceHealth(src({ last_poll_at: iso(night - MIN), last_success_at: iso(night - 6 * MIN),
       last_error: 'x', last_error_at: iso(night - MIN) }), night).state, 'HEALTHY');
  eq('an error older than the last good poll is history',
     orderSourceHealth(src({ last_poll_at: iso(now - MIN), last_success_at: iso(now - MIN),
       last_error: 'old', last_error_at: iso(now - 60 * MIN) }), now).state, 'HEALTHY');
}

console.log('\n== 6. the card: one item, plain words, the same three sentences ==');
{
  const now = eastern(today, 11, 0);
  const quiet = orderSyncObligations([
    src({ last_poll_at: iso(now - 45 * MIN), last_success_at: iso(now - 45 * MIN) }),
    { id: 'SOURCE_B', label: 'BACKUP FORM', last_poll_at: iso(now - MIN), last_success_at: iso(now - MIN) }
  ], { now });
  const card = quiet.pending.find((p) => p.entityId === 'ORDER_SYNC');
  ok('45 minutes of silence on the website raises ORDER SYNC IS OFF, naming that feed',
     card && card.urgency === 'CRITICAL' && card.summary === 'ORDER SYNC IS OFF — CURRENT WEBSITE', card);
  ok('  the orders are safe, what to do, when they last arrived',
     /safe in Google Sheets/.test(card.detail) && /SYNC SOURCES NOW/.test(card.detail) && /Last arrived/.test(card.detail), card.detail);
  ok('  and the backup form, which is fine, is closed out', quiet.closing.some((c) => c.entityId === 'SOURCE_B'));
  const err = orderSyncObligations([
    src({ last_poll_at: iso(now - MIN), last_success_at: iso(now - 8 * MIN), last_error: 'D1_ERROR: x', last_error_at: iso(now - MIN) }),
    { id: 'SOURCE_B', label: 'BACKUP FORM', last_poll_at: iso(now - MIN), last_success_at: iso(now - MIN) }
  ], { now }).pending.find((p) => p.entityId === 'ORDER_SYNC');
  ok('a failing feed raises the same card, saying the bridge is running but the orders are failing to save',
     err && /running, but the orders it sends are failing to save/.test(err.detail) && /Last arrived/.test(err.detail), err);
  ok('  and never the error text or an internal code', err && !/D1_ERROR|[A-Z]{2,}_[A-Z_]+/.test(err.summary + ' ' + err.detail), err);
  const fine = orderSyncObligations([
    src({ last_poll_at: iso(now - MIN), last_success_at: iso(now - MIN) }),
    { id: 'SOURCE_B', label: 'BACKUP FORM', last_poll_at: iso(now - MIN), last_success_at: iso(now - MIN) }
  ], { now });
  ok('both feeds fine: nothing raised, the card closed', !fine.pending.length && fine.closing.some((c) => c.entityId === 'ORDER_SYNC'));
}

/* A world with Bray's phone subscribed, alerts unheld, and both order feeds heard from at `at`. */
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };
/* `now` is the moment the block pretends it is: the review feed was heard from then. It used to be the real
   clock, so block 7's 10:45 AM was hours AFTER the review feed's last poll whenever the suite ran between
   midnight and about 10 AM ET, and a second (review) stall card was raised (gate 4104c1fd, 01:2x ET). */
async function world(at, now = Date.now()) {
  const { raw, db } = freshDb();
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: iso(Date.now()), categories_json: null });
  await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
  raw.prepare(`UPDATE order_sources SET last_poll_at = ?, last_success_at = ?, last_error = NULL WHERE id IN ('SOURCE_A', 'SOURCE_B')`).run(iso(at), iso(at));
  raw.prepare(`UPDATE order_sources SET last_poll_at = ?, last_success_at = ? WHERE id = 'REVIEW_SOURCE'`).run(iso(now), iso(now));
  return { raw, db };
}
const openSync = (raw) => raw.prepare(`SELECT id, summary, detail FROM operator_obligations
  WHERE type = 'SOURCE_STALLED' AND entity_id = 'ORDER_SYNC' AND completed_at IS NULL`).all();

console.log('\n== 7. the heartbeat check: raises, stays put, closes ==');
{
  const now = eastern(today, 10, 45);
  const { raw, db } = await world(now - 40 * MIN, now);
  const r1 = await syncOrderSyncHealth(db, { now });
  eq('40 minutes of silence at 10:45 AM: raised', [r1.off, r1.created, openSync(raw).length], [true, 1, 1]);
  const changesBefore = raw.prepare(`SELECT total_changes() AS n`).get().n;
  const r2 = await syncOrderSyncHealth(db, { now: now + MIN });
  eq('  the next check a minute later writes nothing (the bridge calls this every minute)',
     [r2.off, r2.created, r2.closed, raw.prepare(`SELECT total_changes() AS n`).get().n - changesBefore], [true, 0, 0, 0]);
  raw.prepare(`UPDATE order_sources SET last_poll_at = ?, last_success_at = ? WHERE id = 'SOURCE_A' OR id = 'SOURCE_B'`).run(iso(now + 2 * MIN), iso(now + 2 * MIN));
  const r3 = await syncOrderSyncHealth(db, { now: now + 3 * MIN });
  eq('  heard from again: closed by itself', [r3.off, r3.closed > 0, openSync(raw).length], [false, true, 0]);
  /* deriveObligations reads the real clock, so the feeds are heard from now. */
  raw.prepare(`UPDATE order_sources SET last_poll_at = ?, last_success_at = ?`).run(iso(Date.now()), iso(Date.now()));
  const d = await deriveObligations(db);
  ok('  and a TODAY pass agrees (no card back)', d && openSync(raw).length === 0);
}

console.log('\n== 8. the notifier notices a dead bridge on a day nobody opens the app ==');
{
  /* Four hours of silence is an outage day or night, so this block does not depend on when it is run. */
  const now = Date.now();
  const { raw, db } = await world(now - 4 * 60 * MIN);
  eq('setup: nothing has raised the card (nobody opened TODAY)', openSync(raw).length, 0);
  const realFetch = globalThis.fetch, wire = [];
  globalThis.fetch = async (url) => { wire.push(String(url)); return { status: 201 }; };
  let r1, r2;
  try {
    r1 = await notifierRun({ DB: db, ...ENV }, { now });
    r2 = await notifierRun({ DB: db, ...ENV }, { now: now + 15 * MIN });
  } finally { globalThis.fetch = realFetch; }
  eq('the fifteen-minute pass raises ORDER SYNC IS OFF itself', [r1.order_sync && r1.order_sync.off, openSync(raw).length], [true, 1]);
  const sent = raw.prepare(`SELECT category, delivered FROM notification_sends WHERE category = 'SYSTEM_FAILURE'`).all();
  eq('  and Bray is buzzed once, by SYSTEM_FAILURE, not again on the next pass',
     [sent.length, sent.every((s) => s.delivered > 0), wire.filter((u) => u === 'https://push.test/bray').length], [1, true, 1]);
}

console.log('\n== 9. the bridge records a batch that fails part-way, and clears it on the next good poll ==');
{
  const SECRET = 'zz-bridge-secret-for-tests';
  const now = Date.now();
  const { raw, db } = await world(now - MIN);
  /* The rows cannot be looked up: the batch throws after the heartbeat, every time. */
  const broken = { ...db, prepare: (sql) => { if (/FROM raw_order_sources/.test(sql)) throw new Error('database is locked'); return db.prepare(sql); } };
  const jobs = [];
  const post = async (binding, rows) => bridgePost({ request: new Request('https://x/api/intake/bridge', { method: 'POST',
      headers: { Authorization: 'Bearer ' + SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ source_id: 'SOURCE_A', spreadsheet_id: 'sheet', sheet_name: 'Form', rows }) }),
    env: { HSF_DB: binding, HSF_BRIDGE_SECRET: SECRET }, params: {}, waitUntil: (p) => { jobs.push(p); } });
  const bad = await post(broken, [{ row_number: 7, values: { Name: 'Pat Fixture', Phone: '404-555-0107' } }]);
  await Promise.all(jobs.splice(0));
  const row = raw.prepare(`SELECT last_poll_at, last_success_at, last_error, last_error_at FROM order_sources WHERE id = 'SOURCE_A'`).get();
  ok('the bridge still gets its failure (so it keeps its place and retries)', bad.status >= 500, bad.status);
  ok('  and the source now says why, in plain words', /failed to save/.test(row.last_error || '') && !!row.last_error_at, row);
  eq('  one failed poll is not yet an outage', openSync(raw).length, 0);
  /* Five minutes of it, at 11 AM: polled a minute ago, the last good poll eight minutes ago. */
  const eleven = eastern(today, 11, 0);
  raw.prepare(`UPDATE order_sources SET last_poll_at = ?, last_success_at = ?, last_error_at = ? WHERE id = 'SOURCE_A'`)
    .run(iso(eleven - MIN), iso(eleven - 8 * MIN), iso(eleven - MIN));
  const r = await syncOrderSyncHealth(db, { now: eleven });
  eq('  minutes of failing in the day raises the card', [r.off, openSync(raw).length], [true, 1]);
  ok('  saying the orders are failing to save', /failing to save/.test((openSync(raw)[0] || {}).detail || ''), openSync(raw));
  const good = await post(db, []);
  await Promise.all(jobs.splice(0));
  const after = raw.prepare(`SELECT last_error FROM order_sources WHERE id = 'SOURCE_A'`).get();
  eq('the next good poll clears the error and closes the card', [good.status, after.last_error, openSync(raw).length], [200, null, 0]);
}

console.log('\n== 10. one rule, everywhere ==');
{
  const read = (f) => readFileSync(join(ROOT, f), 'utf8');
  const obl = read('functions/_lib/obligations.mjs');
  ok('obligations no longer carries its own six-hour copy', !/hoursSince\(s\.last_poll_at\)\s*>=\s*6/.test(obl));
  for (const f of ['functions/_lib/obligations.mjs', 'functions/api/operator/sources.js', 'functions/api/operator/system-status.js']) {
    ok('  ' + f + ' asks order-sync-health.mjs', /from '\.\.\/(\.\.\/)?(_lib\/)?order-sync-health\.mjs'|from '\.\/order-sync-health\.mjs'/.test(read(f)));
  }
  ok('  the sources screen has no 360-minute threshold of its own', !/mins <= 360/.test(read('functions/api/operator/sources.js')));
  ok('the notifier runs the intake check before the alert feed', /syncOrderSyncHealth[\s\S]*syncOperatorEvents\(db/.test(read('workers/notifier/index.mjs').split('export async function run')[1] || ''));
  ok('the bridge runs it after every poll', /syncOrderSyncHealth\(db\)/.test(read('functions/api/intake/bridge.js')));
  ok('the health module names no time zone (it uses the business clock)', !/America\/New_York/.test(read('functions/_lib/order-sync-health.mjs')));
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
