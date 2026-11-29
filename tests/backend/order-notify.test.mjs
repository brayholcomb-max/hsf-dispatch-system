/* ACCEPTED IS NOT ANSWERED: A PHONE THAT STOPPED SHOWING ITS ALERTS IS SAID SO (order-notify-1, Lyle through Bray, 11/23).
 *
 * Bray, Mon 11/23 ~5:50 PM: "The operator says he's not getting notified by new orders that come in."
 * Production: 41 new-order pushes since Thu 11/19, every one accepted by Apple for Lyle's one subscription, and Lyle's
 * phone had not asked HSF about any of them since Thu 11/20 4:16 PM ET. Every screen still said "Alerts on".
 *
 *   1. ANSWERING    a phone that asks for each alert (latestPushFor's claim) is not silent
 *   2. SILENT       two or more alerts pushed to it after its last answer, the oldest 90+ minutes ago: silent
 *   3. NOT TOO SOON one unanswered alert, or ones younger than the grace: not silent (a phone in a basement)
 *   4. WHOSE        Bray's alerts never count against Lyle's phone, and Lyle's new orders never against Bray's
 *   5. REPAIRED     the phone answering again (a test push after FIX NOTIFICATIONS) clears it
 *   6. THE SCREEN   GET /api/operator/push-test says THIS phone is not answering, and blocking names it
 *   7. THE APP      FIX NOTIFICATIONS makes a fresh subscription and retires the old endpoint; the header asks once
 *   8. 11/23        the production shape (claims stopped 11/20 21:16Z, 41 pushes after) reads silent, 41 unanswered
 *
 *   node tests/backend/order-notify.test.mjs
 */
import { readFileSync } from 'node:fs';
import { freshDb, ins } from './_memory-db.mjs';
import { phoneAnswers, ANSWER_GRACE_MINUTES } from '../../functions/_lib/push-health.mjs';
import { latestPushFor } from '../../functions/_lib/operator-events.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { onRequestGet as pushTestGet } from '../../functions/api/operator/push-test.js';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
let n = 0;
function world(subCreated) {
  const { raw, db } = freshDb();
  ins(raw, 'operator_devices', { id: 'opd_lyle', identity: 'OPERATOR', label: 'phone', device_token_hash: 'x', active: 1, created_at: subCreated });
  ins(raw, 'operator_devices', { id: 'opd_bray', identity: 'BRAY', label: 'Bray', device_token_hash: 'y', active: 1, created_at: subCreated });
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', operator_device_id: 'opd_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: subCreated, categories_json: null });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', operator_device_id: 'opd_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: subCreated, categories_json: null });
  return { raw, db };
}
/* An alert HSF pushed at `at` (what dispatchPushes leaves behind: pushed_at set). */
function pushed(raw, cat, at, owner = 'OPERATOR') {
  const id = 'oev_t' + (++n);
  ins(raw, 'operator_events', { id, event_type: cat, severity: 'ATTENTION', action_required: 1, occurred_at: iso(at),
    subject_type: 'order', subject_id: 'ord_' + n, owner, summary: 'x', state_key: 'K:' + n, dedupe_key: 'D:' + n,
    source: 'ORDER', push_category: cat, pushed_at: iso(at), push_attempted: 1, push_delivered: 1, created_at: iso(at) });
  return id;
}
const subsOf = async (db) => (await db.prepare(`SELECT id, identity, created_at, categories_json FROM push_subscriptions WHERE active = 1`).all()).results;
const health = async (db, now) => phoneAnswers(db, await subsOf(db), { now });

console.log('\n== 1. a phone that answers every alert is not silent ==');
{
  const now = Date.now();
  const { raw, db } = world(iso(now - 3 * 86400000));
  pushed(raw, 'NEW_ORDER', now - 300 * MIN);
  pushed(raw, 'NEW_ORDER', now - 200 * MIN);
  /* The phone's service worker asks, as it does on each push (sw.js -> /api/push/latest). latestPushFor only hands out
     alerts from the last hour, so the answers are made "then". */
  ok('the phone claims the first alert', !!(await latestPushFor(db, 'https://push.test/lyle', { now: now - 299 * MIN })));
  ok('  and the second', !!(await latestPushFor(db, 'https://push.test/lyle', { now: now - 199 * MIN })));
  const h = (await health(db, now)).get('sub_lyle');
  eq('Lyle\'s phone: not silent', h.silent, false);
  eq('  nothing unanswered', h.unanswered, 0);
  ok('  answered_at is when it last asked', !!h.answered_at, h);
}

console.log('\n== 2. alerts pushed after the last answer, the oldest past the grace: SILENT ==');
{
  const now = Date.now();
  const { raw, db } = world(iso(now - 3 * 86400000));
  pushed(raw, 'NEW_ORDER', now - 600 * MIN);
  ok('the phone answered once', !!(await latestPushFor(db, 'https://push.test/lyle', { now: now - 599 * MIN })));
  pushed(raw, 'NEW_ORDER', now - 400 * MIN);
  pushed(raw, 'NEW_ORDER', now - 30 * MIN);
  const h = (await health(db, now)).get('sub_lyle');
  eq('silent', h.silent, true);
  eq('  two unanswered', h.unanswered, 2);
  eq('  since the oldest of them', h.unanswered_since, iso(now - 400 * MIN));
  eq('the grace is ninety minutes (a push lives an hour at Apple)', ANSWER_GRACE_MINUTES, 90);
}

console.log('\n== 3. one unanswered alert, or young ones, is not silent ==');
{
  const now = Date.now();
  const a = world(iso(now - 86400000));
  pushed(a.raw, 'NEW_ORDER', now - 500 * MIN);
  eq('one alert, never answered, 8 hours ago: not silent (one fetch can fail on no signal)', (await health(a.db, now)).get('sub_lyle').silent, false);
  const b = world(iso(now - 86400000));
  pushed(b.raw, 'NEW_ORDER', now - 60 * MIN);
  pushed(b.raw, 'NEW_ORDER', now - 20 * MIN);
  eq('two alerts, the oldest an hour old: not yet', (await health(b.db, now)).get('sub_lyle').silent, false);
  const c = world(iso(now - 10 * MIN));
  pushed(c.raw, 'NEW_ORDER', now - 500 * MIN);
  pushed(c.raw, 'NEW_ORDER', now - 400 * MIN);
  eq('alerts from before this phone subscribed never count against it', (await health(c.db, now)).get('sub_lyle').unanswered, 0);
}

console.log('\n== 4. only the alerts that went to THIS phone count ==');
{
  const now = Date.now();
  const { raw, db } = world(iso(now - 86400000));
  /* new-order-push-1: Lyle hears NEW_ORDER only; a PROMISE_MISS on Lyle's card goes to Bray. */
  pushed(raw, 'PROMISE_MISS', now - 500 * MIN);
  pushed(raw, 'PROMISE_URGENT', now - 400 * MIN);
  pushed(raw, 'DRIVER_LOCATION_DENIED', now - 300 * MIN);
  const h = await health(db, now);
  eq('Lyle\'s phone: Bray\'s alerts are not his, nothing unanswered', h.get('sub_lyle').unanswered, 0);
  eq('  Bray\'s phone: three unanswered, silent', [h.get('sub_bray').unanswered, h.get('sub_bray').silent], [3, true]);
  const w2 = world(iso(now - 86400000));
  pushed(w2.raw, 'NEW_ORDER', now - 500 * MIN);
  pushed(w2.raw, 'NEW_ORDER', now - 400 * MIN);
  const h2 = await health(w2.db, now);
  eq('new orders never count against Bray\'s phone', h2.get('sub_bray').unanswered, 0);
  eq('  and do against Lyle\'s', h2.get('sub_lyle').silent, true);
}

console.log('\n== 5. the phone answering again (a test after FIX NOTIFICATIONS) clears it ==');
{
  const now = Date.now();
  const { raw, db } = world(iso(now - 86400000));
  pushed(raw, 'NEW_ORDER', now - 500 * MIN);
  pushed(raw, 'NEW_ORDER', now - 400 * MIN);
  eq('silent before', (await health(db, now)).get('sub_lyle').silent, true);
  /* push-test.js POST records the test; the phone that shows it claims it. */
  await db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('push_test_last', ?, ?, 'PUSH_TEST')`)
    .bind(JSON.stringify({ identity: 'OPERATOR', at: iso(now - 2 * MIN) }), iso(now - 2 * MIN)).run();
  const shown = await latestPushFor(db, 'https://push.test/lyle', { now: now - MIN });
  eq('the test is what the phone is handed', shown && shown.tag, 'hsf-test');
  const h = (await health(db, now)).get('sub_lyle');
  eq('not silent after', h.silent, false);
  eq('  nothing unanswered', h.unanswered, 0);
}

console.log('\n== 6. GET /api/operator/push-test names THIS phone ==');
{
  const now = Date.now();
  const { raw, db } = world(iso(now - 86400000));
  const tok = 'hsfo_test_lyle_phone';
  raw.prepare(`UPDATE operator_devices SET device_token_hash = ? WHERE id = 'opd_lyle'`).run(await sha256Hex(tok));
  pushed(raw, 'NEW_ORDER', now - 500 * MIN);
  pushed(raw, 'NEW_ORDER', now - 400 * MIN);
  pushed(raw, 'NEW_ORDER', now - 300 * MIN);
  const res = await pushTestGet({ request: new Request('https://x.test/api/operator/push-test', { headers: { Authorization: 'Bearer ' + tok } }),
    env: { HSF_DB: db }, waitUntil: () => {} });
  const d = await res.json();
  eq('200', res.status, 200);
  eq('it is Lyle asking', d.identity, 'OPERATOR');
  eq('this_phone: silent, three unanswered', [d.server.this_phone && d.server.this_phone.silent, d.server.this_phone && d.server.this_phone.unanswered], [true, 3]);
  eq('  silent_here 1', d.server.silent_here, 1);
  eq('  blocking says so (after the signing key, which this test env lacks)', d.blocking, 'NO_SIGNING_KEY_ON_PAGES');
  const res2 = await pushTestGet({ request: new Request('https://x.test/api/operator/push-test', { headers: { Authorization: 'Bearer ' + tok } }),
    env: { HSF_DB: db, HSF_VAPID_PRIVATE_KEY: 'k' }, waitUntil: () => {} });
  eq('  with a signing key: THIS_PHONE_NOT_ANSWERING', (await res2.json()).blocking, 'THIS_PHONE_NOT_ANSWERING');
  ok('no endpoint is ever returned', !JSON.stringify(d).includes('push.test'), d.server.devices);
}

console.log('\n== 7. the app: FIX NOTIFICATIONS, a fresh subscription, the header asks once ==');
{
  const op = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  ok('Operator 5.0H.189.0', /OPERATOR_BUILD = 'Operator 5\.0H\.189\.0'/.test(op));
  ok('a silent phone is OFF, not ON', /&& chainState\.server\.active_here > 0 && !silent;/.test(op));
  ok('  and the button says FIX NOTIFICATIONS', /silent \? 'FIX NOTIFICATIONS'/.test(op));
  ok('  a row says this phone is not showing alerts', op.includes("row('This phone is showing HSF\\u2019s alerts'"));
  ok('FIX unsubscribes the old subscription and retires its endpoint before subscribing fresh',
     /if \(existing && !fresh\) return existing;[\s\S]{0,200}existing\.unsubscribe\(\)[\s\S]{0,200}push-subscription\?endpoint=[\s\S]{0,120}method: 'DELETE'[\s\S]{0,80}\.then\(subscribe\)/.test(op));
  ok('the header chip asks HSF once per opening', /if \(!locked\) \{ paintAlertsChip\(\); checkAlertsAnswering\(\); \}/.test(op) &&
     /function checkAlertsAnswering\(\)[\s\S]{0,400}api\('\/operator\/push-test'\)[\s\S]{0,200}tp\.silent\) setAlertsServerOk\(false\)/.test(op));
}

console.log('\n== 8. the 11/23 production shape reads silent ==');
{
  const now = Date.parse('2026-11-23T22:50:00Z');
  const { raw, db } = world('2026-10-08T13:55:34.990Z');
  /* Claims stopped at the 11/20 4:16 PM ET push (operator_settings push_claims:<Lyle's sub> updated_at 21:16:36Z). */
  await db.prepare(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('push_claims:sub_lyle', '{"ids":[]}', '2026-11-20T21:16:36.612Z', 'SYSTEM:push')`).run();
  const start = Date.parse('2026-11-20T21:51:31Z'), end = Date.parse('2026-11-23T22:48:31Z');
  for (let i = 0; i < 41; i++) pushed(raw, 'NEW_ORDER', start + Math.round((end - start) * i / 40));
  const h = (await health(db, now)).get('sub_lyle');
  eq('Lyle\'s phone: silent, 41 unanswered, since 11/20 21:51Z', [h.silent, h.unanswered, h.unanswered_since], [true, 41, '2026-11-20T21:51:31.000Z']);
  eq('  last answered 11/20 21:16Z', h.answered_at, '2026-11-20T21:16:36.612Z');
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
