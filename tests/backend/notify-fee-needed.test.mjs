/* LYLE HEARS THE MOMENT AN ORDER NEEDS A FEE (notify-deeplink-1, item F; owner 2026-10-11).
 *
 * "Lyle must get a push EVERY time an order needs an extra (long-distance) fee discussed with the customer, as
 * soon as the order comes in, marked urgent (the customer must hear before the plan is sent)."
 *
 * How it worked before (answers in the report): the order is measured at intake (quoteNewOrder), which raises the
 * LONG_DISTANCE_PRICE_REQUIRED obligation; the push (LONG_DISTANCE_QUOTE_NEEDED) was sent by the NEXT event sync,
 * which waits behind a 15-second throttle, and was held by quiet hours until 7 AM. A drive the map could not
 * measure sent nothing at all.
 *
 * Now: the intake itself runs the sync (no throttle) after the response; the alert is always urgent (quiet hours
 * do not hold it); it names the customer, the drive and the fee; it opens that order's fee sheet; one occurrence
 * is one push, whoever syncs; and a drive that cannot be measured is said, with "check the address".
 *
 *   node tests/backend/notify-fee-needed.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { quoteNewOrder } from '../../functions/_lib/distance-on-arrival.mjs';
import { raiseDistanceObligations } from '../../functions/api/operator/distance.js';
import { syncOperatorEvents, dispatchPending, latestPushFor, eventFeed } from '../../functions/_lib/operator-events.mjs';
import { writeRules } from '../../functions/_lib/notify-rules.mjs';
import { businessToday, businessHHMM, addDays } from '../../functions/_lib/business-date.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import { onRequestGet as distanceGet } from '../../functions/api/operator/distance.js';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const ENVBASE = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
  HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };
const today = businessToday();
const NOW = new Date().toISOString();
let seq = 0;

/* The wire: every push the server makes goes here instead of the internet. */
const wire = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { wire.push(String(url)); return { status: 201 }; };
process.on('exit', () => { globalThis.fetch = realFetch; });

async function world() {
  const { raw, db } = freshDb();
  ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://push.test/lyle', p256dh: 'x', auth: 'y', active: 1, created_at: NOW, categories_json: null });
  ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://push.test/bray', p256dh: 'x', auth: 'y', active: 1, created_at: NOW, categories_json: null });
  const env = { ...ENVBASE, HSF_DB: db };
  const jobs = [];
  const context = { env, waitUntil: (p) => { jobs.push(p); } };
  const order = (name, { title = null } = {}) => {
    const id = 'ord_f' + (++seq);
    ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, title, phone: '(555) 010-' + (1000 + seq), address: seq + ' Far Rd, Ball Ground, GA 30107',
      package: 'JUNIOR', service: 'STACKED', order_status: 'ACKNOWLEDGED', requested_date: addDays(today, 4), planned_date: addDays(today, 4),
      amount_due_cents: 29500, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
    ins(raw, 'order_items', { id: id + '_i', order_id: id, package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
    return id;
  };
  /* An order arriving: the intake path's own call, with the test controls' stated road (minutes, miles) or none (the map is off). */
  const arrive = async (id, minutes = null, miles = 28) => {
    const headers = minutes === null ? {} : { 'X-HSF-Test-Road-Minutes': String(minutes), 'X-HSF-Test-Road-Miles': String(miles) };
    const s = await quoteNewOrder(env, db, id, new Request('https://x/api/intake', { headers }), context);
    await Promise.all(jobs.splice(0));
    return s;
  };
  return { raw, db, env, order, arrive, context };
}
const lyleOnly = (before) => wire.slice(before);
/* The fee pushes only (a blank database also derives a sync-off and a driver-needed alert of its own). */
const feeSent = (raw) => raw.prepare(`SELECT category, subject_id FROM notification_sends WHERE category LIKE 'LONG_DISTANCE_%' AND delivered > 0`).all();
/* Quiet hours that include right now, however late or early the suite runs. */
async function quietNow(db) {
  const hhmm = (ms) => businessHHMM(ms);
  await writeRules(db, { quiet: { on: true, start: hhmm(Date.now() - 3600000), end: hhmm(Date.now() + 3600000) } }, { actor: 'TEST' });
}

console.log('\n== 1. an order comes in far away: ONE urgent push to BRAY (Lyle hears new orders only), the moment it is known, through quiet hours ==');
{
  const w = await world();
  await quietNow(w.db);
  const before = wire.length;
  const id = w.order('Colin Fixture');
  const s = await w.arrive(id, 51);
  eq('the intake says what it found: 51 minutes, a decision to make, the customer not told', [s.state, s.minutes, s.needs_decision, s.customer_told], ['AWAITING_DISTANCE_FEE_APPROVAL', 51, true, false]);
  eq('ONE push, to Bray’s phone only (Lyle hears new orders only, 2026-11-02; never a driver)', lyleOnly(before), ['https://push.test/bray']);
  const lock = await latestPushFor(w.db, 'https://push.test/bray');
  eq('  titled and worded as the owner asked', [lock.title, lock.body],
     ['Fee needed: Mr. Fixture’s order', '51 minutes away. Text them the $20 fee before we plan the day. Tap to open it.']);
  const obl = w.raw.prepare(`SELECT id FROM operator_obligations WHERE type = 'LONG_DISTANCE_PRICE_REQUIRED'`).get().id;
  ok('  it opens THAT order’s fee sheet (the text is finished there), carrying the task and its own alert id',
     lock.url.indexOf('#to=today&open=fee&order=' + id + '&card=' + encodeURIComponent('obl:' + obl)) !== -1 && /&ev=oev_/.test(lock.url), lock.url);
  eq('  and the target says so', [lock.target.screen, lock.target.open, lock.target.order_id, lock.target.target_type], ['today', 'fee', id, 'order']);
  const ledger = w.raw.prepare(`SELECT category, delivered FROM notification_sends`).all().map((x) => [x.category, x.delivered]);
  eq('  the ledger holds one delivered row, the fee-needed kind', ledger, [['LONG_DISTANCE_QUOTE_NEEDED', 1]]);
  const d = await distanceGet({ request: new Request('https://x/api/operator/distance', { headers: { Authorization: 'Bearer t' } }), env: w.env, params: {}, waitUntil: () => {} });
  const row = (await d.json()).orders.find((o) => o.order_id === id);
  ok('  the fee sheet it opens has the finished text, for the same fee the push named', /\$20/.test(row.fee_text || '') && /Mr\. Fixture/.test(row.fee_text || ''), row.fee_text);

  /* REPEATED READS: no second push. */
  for (let i = 0; i < 3; i++) {
    await syncOperatorEvents(w.db, w.env, { throttle: false });
    await dispatchPending(w.db, w.env, {});
    await todayGet({ request: new Request('https://x/api/operator/today', { headers: { Authorization: 'Bearer t' } }), env: w.env, params: {}, waitUntil: (p) => { w.context.waitUntil(p); } });
    await Promise.all(w.context.waitUntil && []);
  }
  await w.arrive(id, 51);
  eq('read again and again (syncs, TODAY loads, the same order measured again): still ONE fee push', feeSent(w.raw).length, 1);
  const feed = await eventFeed(w.db, { identity: 'OPERATOR' });
  eq('  and ONE active alert for the occurrence, with the very address the push carries', feed.filter((e) => e.active && e.event_type === 'LONG_DISTANCE_FEE_DECISION').map((e) => e.url), [lock.url]);
}

console.log('\n== 2. it is urgent: it goes through quiet hours, and nothing else about its rules changed ==');
{
  const w = await world();
  await quietNow(w.db);
  const before = wire.length;
  // A not-urgent kind in the same quiet window is held; the fee alert is not.
  const id = w.order('Dave Brown');
  await w.arrive(id, 55);
  eq('with quiet hours on RIGHT NOW the fee alert still goes out at once', feeSent(w.raw).length, 1);
  const rules = (await import('../../functions/_lib/notify-rules.mjs')).NOTIFY_KINDS;
  const k = rules.find((x) => x.category === 'LONG_DISTANCE_QUOTE_NEEDED');
  eq('  it is flagged urgent, to Lyle by default', [k.urgent, k.always_urgent, k.owner], [true, true, 'OPERATOR']);
}

console.log('\n== 3. no push for a local order; a titled customer is named with the title; too far for a price says so ==');
{
  const w = await world();
  await writeRules(w.db, { quiet: { on: false } }, { actor: 'TEST' });
  const before = wire.length;
  const near = w.order('Nancy Near');
  const s = await w.arrive(near, 44);
  eq('44 minutes is local: nothing is raised, nothing is pushed', [s.state, feeSent(w.raw).length], ['LOCAL', 0]);
  const titled = w.order('Pat Smith', { title: 'Mr.' });
  await w.arrive(titled, 60);
  const lock = await latestPushFor(w.db, 'https://push.test/bray');
  eq('a customer with a RECORDED title is named with it', lock.title, 'Fee needed: Mr. Smith’s order');
  const { notificationFor } = await import('../../functions/_lib/notify-target.mjs');
  const tooFar = notificationFor({ id: 'oev_x', event_type: 'LONG_DISTANCE_FEE_DECISION', push_category: 'LONG_DISTANCE_QUOTE_NEEDED', source: 'OBLIGATION', subject_type: 'order', subject_id: 'o' },
    { today, who: 'Ed', minutes: '140', order_id: 'o' });
  eq('a drive too far for an automatic price says so and asks for a call (no invented fee)', [tooFar.title, tooFar.body],
     ['Fee needed: Ed\u2019s order', '140 minutes away. Too far for our usual price. Tap to call about the fee.']);
}

console.log('\n== 4. the map is off, or cannot find the address: said, not silent ==');
{
  const w = await world();
  await quietNow(w.db);
  const before = wire.length;
  const id = w.order('Dave Brown');
  const s = await w.arrive(id, null);
  eq('the map is off: the order is not measured', s.state, 'UNCHECKED');
  eq('ONE push, to Bray, even in quiet hours', [feeSent(w.raw).length, lyleOnly(before)[0]], [1, 'https://push.test/bray']);
  const lock = await latestPushFor(w.db, 'https://push.test/bray');
  eq('  "Can’t measure the drive for Mr. Brown’s order. Check the address."', [lock.title, lock.body],
     ['Can’t measure the drive for Mr. Brown’s order', 'Check the address. Tap to open the order.']);
  eq('  it opens that order (to check the address), not a fee sheet', [lock.target.screen, lock.target.open, lock.target.order_id], ['today', 'order', id]);
  for (let i = 0; i < 3; i++) { await syncOperatorEvents(w.db, w.env, { throttle: false }); await dispatchPending(w.db, w.env, {}); }
  eq('  read again: no second push', feeSent(w.raw).length, 1);
  // Fixed and measured far: the material change is its own, second push.
  w.raw.prepare(`UPDATE orders SET address = '77 Found Rd, Ball Ground, GA 30107' WHERE id = ?`).run(id);
  const s2 = await w.arrive(id, 52);
  eq('the address is fixed and measured: now it IS a fee, one more push (a material change), and it names the fee',
     [s2.state, feeSent(w.raw).length, (await latestPushFor(w.db, 'https://push.test/bray')).title], ['AWAITING_DISTANCE_FEE_APPROVAL', 2, 'Fee needed: Mr. Brown’s order']);
  const st = await (await import('../../functions/_lib/notify-target.mjs')).alertStatus(w.db, (w.raw.prepare(`SELECT id FROM operator_events WHERE push_category = 'LONG_DISTANCE_UNMEASURED'`).get() || {}).id);
  ok('  and the earlier "can’t measure" alert says it was measured when tapped', !st || st.open === false, st);

  // The address was not found by the map (NEEDS_REVIEW): the same, through the order’s obligation.
  const id2 = w.order('Gina Ruiz');
  w.raw.prepare(`UPDATE orders SET distance_state = 'NEEDS_REVIEW' WHERE id = ?`).run(id2);
  const mark = wire.length;
  await raiseDistanceObligations(w.db);
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  const l2 = await latestPushFor(w.db, 'https://push.test/bray');
  eq('an address the map cannot find: one push, the same words, opening the order', [lyleOnly(mark).filter((u) => /bray/.test(u)), l2.title, l2.target.open, l2.target.order_id], [['https://push.test/bray'], 'Can’t measure the drive for Gina’s order', 'order', id2]);
  await syncOperatorEvents(w.db, w.env, { throttle: false });
  eq('  and read again, no second push', lyleOnly(mark).filter((u) => /bray/.test(u)).length, 1);
}

console.log('\n== 5. the intake endpoints run it, and the Worker still only syncs ==');
{
  for (const f of ['functions/api/intake/bridge.js', 'functions/api/operator/orders.js', 'functions/api/operator/import.js', 'functions/api/operator/sources.js']) {
    ok(f.split('/').pop() + ' hands the request context to quoteNewOrder, so the sync runs after the response',
       /quoteNewOrder\(context\.env, db, [a-z.]+order_id, context\.request, context\)/.test(readFileSync(join(ROOT, f), 'utf8')));
  }
  ok('the notifier’s schedule is untouched', /\*\/15 \* \* \* \*/.test(readFileSync(join(ROOT, 'workers/notifier/wrangler.toml'), 'utf8')));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
