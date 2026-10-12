/* SNOOZE AND DON'T ASK AGAIN REACH THE FEED AND THE PUSH (operator-release-b-1).
 *
 * Until now they only hid a card on TODAY: a snoozed task still wrote its feed row and still buzzed the
 * phone. The event derivation (operator-events.mjs, which the notifier's pass also calls) now honours them
 * for THAT occurrence:
 *
 *   1  snoozed occurrence: no new feed row, no push; another entity of the same type still pushes
 *   2  the snooze runs out: it is written and pushed once (and never twice)
 *   3  don't-ask-again occurrence: never a row, never a push; another entity of the same type still pushes
 *   4  an alert written BEFORE the snooze does not buzz while it lasts
 *   5  a defined escalation of a snoozed item waits for the snooze to end
 *   6  the owner map: who the rows belong to follows task-ownership, and open rows move with it
 *
 *   node tests/backend/task-actions-feed.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { raiseMany } from '../../functions/_lib/obligations.mjs';
import { syncOperatorEvents, dispatchPending } from '../../functions/_lib/operator-events.mjs';
import { applyTaskAction } from '../../functions/_lib/task-actions.mjs';
import { writeRules } from '../../functions/_lib/notify-rules.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const today = businessToday();
const [d1, d2, d3, d4] = [1, 2, 3, 4].map((n) => addDays(today, n));
const need = (date, urgency = 'HIGH') => ({ type: 'DAY_STAFFING', entityType: 'delivery_date', entityId: date, urgency, summary: urgency === 'HIGH' ? 'STAFFING SHORT: a driver is needed' : 'STAFFING SHORT' });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))) };

async function world() {
  const { raw, db } = freshDb();
  const at = new Date().toISOString();
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: at, categories_json: null });
  await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
  const hits = [];
  const fetchImpl = async (url) => { hits.push(url); return { status: 201 }; };
  let clock = Date.now();
  const w = { raw, db, hits, tick: (ms = 1000) => { clock += ms; return new Date(clock).toISOString(); }, now: () => new Date(clock).toISOString() };
  w.sync = async (push = true) => {
    const now = w.tick();
    await syncOperatorEvents(db, ENV, { now, today, throttle: false, push: false });
    return push ? dispatchPending(db, ENV, { now, fetchImpl }) : [];
  };
  w.rows = (date) => raw.prepare(`SELECT id, level, owner, pushed_at, resolved_at FROM operator_events WHERE state_key = ?`).all('STAFFING:' + date);
  w.sends = (date) => raw.prepare(`SELECT COUNT(*) AS n FROM notification_sends WHERE subject_id = ? AND delivered > 0`).get(date).n;
  w.obl = (date) => raw.prepare(`SELECT id FROM operator_obligations WHERE type = 'DAY_STAFFING' AND entity_id = ? AND completed_at IS NULL`).get(date);
  w.act = (who, task, action, extra = {}) => applyTaskAction(db, { identity: who }, { task_id: 'obl:' + task, action, ...extra }, { now: clock });
  w.endSnooze = (task) => raw.prepare(`UPDATE operator_settings SET value_json = ? WHERE key = ?`)
    .run(JSON.stringify({ until: new Date(clock - 60000).toISOString(), by: 'BRAY', at: w.now() }), 'task_snooze:obl:' + task);
  return w;
}

console.log('\n== 1. a snoozed occurrence writes no feed row and sends no push; another entity of the same type still does ==');
{
  const w = await world();
  await raiseMany(w.db, [need(d1), need(d2)]);
  const o1 = w.obl(d1).id;
  eq('Bray snoozes day 1’s staffing for two hours', (await w.act('BRAY', o1, 'SNOOZE', { preset: '2H' })).ok, true);
  const pushed = await w.sync();
  eq('no feed row was written for the snoozed occurrence', w.rows(d1).length, 0);
  eq('  and nothing was pushed for it', w.sends(d1), 0);
  eq('another entity of the same type (day 2) has its row, and pushes once', [w.rows(d2).length, w.sends(d2), pushed.filter((p) => p.category === 'DRIVER_REQUIRED').length], [1, 1, 1]);
  await w.sync();
  eq('  syncing again changes nothing: still no row for day 1, no second push for day 2', [w.rows(d1).length, w.sends(d1), w.sends(d2)], [0, 0, 1]);

  console.log('\n== 2. when the snooze runs out it is written and pushed once ==');
  w.endSnooze(o1);
  const back = await w.sync();
  eq('the row appears', w.rows(d1).length, 1);
  eq('  and it pushes once', [w.sends(d1), back.filter((p) => p.category === 'DRIVER_REQUIRED').length], [1, 1]);
  await w.sync(); await w.sync();
  eq('  never twice', w.sends(d1), 1);
}

console.log('\n== 3. DON’T ASK AGAIN: never for that occurrence, still for another entity ==');
{
  const w = await world();
  await raiseMany(w.db, [need(d3), need(d4)]);
  const o3 = w.obl(d3).id;
  eq('Bray says don’t ask again about day 3', (await w.act('BRAY', o3, 'DONT_ASK_AGAIN')).closed, true);
  await w.sync();
  eq('no row and no push for day 3', [w.rows(d3).length, w.sends(d3)], [0, 0]);
  await raiseMany(w.db, [need(d3)]);
  await w.sync(); await w.sync();
  eq('  and the derivation that would raise it again changes nothing', [w.rows(d3).length, w.sends(d3), w.obl(d3) || null], [0, 0, null]);
  eq('day 4 (same type, another entity) still pushes once', [w.rows(d4).length, w.sends(d4)], [1, 1]);
}

console.log('\n== 4. an alert written before the snooze does not buzz while it lasts ==');
{
  const w = await world();
  await raiseMany(w.db, [need(d1)]);
  await w.sync(false);                         // the row exists, the push has not gone out yet
  const o = w.obl(d1).id;
  eq('setup: an active, unpushed alert', [w.rows(d1).length, w.rows(d1)[0].pushed_at], [1, null]);
  await w.act('BRAY', o, 'SNOOZE', { preset: '2H' });
  const held = await w.sync();
  eq('snoozed: dispatch sends nothing for it', [held.filter((p) => p.category === 'DRIVER_REQUIRED').length, w.sends(d1)], [0, 0]);
  eq('  and its row is left exactly as it was (not resolved, not duplicated)', [w.rows(d1).length, w.rows(d1)[0].resolved_at], [1, null]);
}

console.log('\n== 5. a defined escalation of a snoozed item waits until the snooze ends ==');
{
  const w = await world();
  await raiseMany(w.db, [need(d2, 'NORMAL')]);
  await w.sync();
  const before = w.rows(d2);
  eq('setup: a routine SHORT row, no push', [before.length, before[0].level, w.sends(d2)], [1, 'SHORT', 0]);
  await w.act('BRAY', w.obl(d2).id, 'SNOOZE', { preset: '2H' });
  await raiseMany(w.db, [need(d2, 'HIGH')]);                 // the day became REQUIRED
  await w.sync();
  const mid = w.rows(d2);
  eq('during the snooze the escalation is not written: still one row, still SHORT, no push', [mid.length, mid[0].level, mid[0].resolved_at, w.sends(d2)], [1, 'SHORT', null, 0]);
  w.endSnooze(w.obl(d2).id);
  const after = await w.sync();
  const live = w.rows(d2).filter((r) => !r.resolved_at);
  eq('after it ends: the escalated row is the active one and pushes once', [live.length, live[0] && live[0].level, w.sends(d2), after.filter((p) => p.category === 'DRIVER_REQUIRED').length], [1, 'REQUIRED', 1, 1]);
}

console.log('\n== 6. rows follow the ownership map: staffing is Bray’s, and a row written under the old owner moves ==');
{
  const w = await world();
  await raiseMany(w.db, [need(d1)]);
  await w.sync();
  eq('a new staffing alert belongs to Bray', w.rows(d1)[0].owner, 'BRAY');
  w.raw.prepare(`UPDATE operator_events SET owner = 'OPERATOR' WHERE state_key = ?`).run('STAFFING:' + d1);   // as written before this release
  await w.sync();
  eq('  an open row written under the old owner is moved on the next sync (no one-time backfill needed)', w.rows(d1)[0].owner, 'BRAY');
  eq('  and its push went to Bray’s phone only', [w.hits.includes('https://push.test/bray'), w.hits.includes('https://push.test/lyle')], [true, false]);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
