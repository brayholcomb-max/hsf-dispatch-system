/* OCP1 — WHAT IMPORTANTLY CHANGED, AND WHAT IS WORTH A BUZZ (2026-09-22).
 *
 * The event feed and its alerts against the real schema (every migration, in memory): events are
 * transitions of canonical records, one per business state, resolved by the truth and kept as
 * history; pushes are rare, exactly-once, and never for routine work.
 *
 *   node tests/backend/operator-events.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { raiseMany, dischargeMany } from '../../functions/_lib/obligations.mjs';
import { syncOperatorEvents, evaluatePromiseRisk, eventFeed, dispatchPending, latestPushFor, PUSH }
  from '../../functions/_lib/operator-events.mjs';
import { reproject } from '../../functions/_lib/reprediction.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { writeRules } from '../../functions/_lib/notify-rules.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey);
const b64u = (b) => Buffer.from(b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const PUB = b64u(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)));
const ENV = { HSF_VAPID_PRIVATE_KEY: jwk.d, HSF_VAPID_PUBLIC_KEY: PUB };
const pushes = [];
const fetchImpl = async (url) => { pushes.push(url); return { status: 201 }; };

const { raw, db } = freshDb();
/* QUIET HOURS OFF FOR THIS SUITE (ops-lane-1). This suite runs on the real clock (see below), and
   notify-lyle-1 made quiet hours (21:00-07:00 Eastern) the default: run after 9 pm, every ordinary
   alert here was correctly HELD and the push assertions failed (local run 2026-10-05 21:40 EDT).
   This suite is about the pipeline; quiet hours themselves are proven on fixed clocks in
   notify-lyle (section 6) and reorder-notify. */
await writeRules(db, { quiet: { on: false } }, { actor: 'TEST' });
const today = businessToday();
const soon = addDays(today, 4);
const count = (sql) => raw.prepare(sql).get().n;
const events = () => raw.prepare(`SELECT * FROM operator_events ORDER BY created_at, id`).all();
const active = (t) => raw.prepare(`SELECT * FROM operator_events WHERE resolved_at IS NULL AND event_type = ?`).all(t);
/* The real clock: obligations are stamped with it, and a fake one hours away makes a fresh card
   look stale (found in gate round 2, run after midnight Eastern). */
let clock = Date.now();
const tick = (min = 1) => { clock += min * 60000; return new Date(clock).toISOString(); };
const sync = () => syncOperatorEvents(db, ENV, { now: tick(), today, throttle: false, push: false });
const pushNow = () => dispatchPending(db, ENV, { now: new Date(clock).toISOString(), fetchImpl });

console.log('\n== 1. a new order is one event ==');
await raiseMany(db, [{ type: 'ACKNOWLEDGE', entityType: 'order', entityId: 'ord_1', urgency: 'NORMAL', summary: 'Acknowledge Pat Smith' }]);
await sync();
eq('one NEW_ORDER event, active, needing a person', active('NEW_ORDER').map((e) => [e.severity, e.action_required]), [['ATTENTION', 1]]);
ok('  its line names no internal type', /^New order/.test(active('NEW_ORDER')[0].summary), active('NEW_ORDER')[0].summary);
/* new-order-push-1 (Lyle, 2026-11-02): a new order is the one push Lyle's phone gets. */
eq('  and it is a push: NEW_ORDER, one state per order', active('NEW_ORDER').map((e) => [e.push_category, e.state_key]), [['NEW_ORDER', 'NEWORDER:ord_1']]);

console.log('\n== 2. the same truth re-derived is not a new event ==');
{
  const before = count(`SELECT COUNT(*) AS n FROM operator_events`);
  for (let i = 0; i < 20; i++) await sync();
  eq('twenty more syncs add nothing', count(`SELECT COUNT(*) AS n FROM operator_events`), before);
}

console.log('\n== 3. a driver required is actionable, and push-worthy when it is this week ==');
await raiseMany(db, [{ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: soon, urgency: 'HIGH',
  summary: 'ONE MORE DRIVER NEEDED — ' + soon }]);
await sync();
{
  const e = active('DRIVER_REQUIRED');
  eq('one DRIVER_REQUIRED', e.length, 1);
  eq('  ACTION_REQUIRED, category DRIVER_REQUIRED, Bray’s (he asks the drivers; owner rule 2026-10-11)', [e[0].severity, e[0].push_category, e[0].owner],
     ['ACTION_REQUIRED', 'DRIVER_REQUIRED', 'BRAY']);
}
await raiseMany(db, [{ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: addDays(today, 20), urgency: 'HIGH',
  summary: 'ONE MORE DRIVER NEEDED' }]);
await sync();
eq('  a shortage three weeks out is feed-only', active('DRIVER_REQUIRED').filter((e) => e.subject_id === addDays(today, 20)).map((e) => e.push_category), [null]);

console.log('\n== push: nothing to send to writes nothing (5.0H.65) ==');
{
  const r = await pushNow();
  eq('no subscribed phone: nothing sent', r.length, 0);
  eq('  and no ledger row, so a later subscriber still hears it', count(`SELECT COUNT(*) AS n FROM notification_sends`), 0);
}
ins(raw, 'push_subscriptions', { id: 'sub_lyle', identity: 'OPERATOR', endpoint: 'https://web.push.apple.com/lyle',
  p256dh: 'x', auth: 'y', active: 1, created_at: new Date(clock).toISOString(),
  categories_json: JSON.stringify(Object.keys(PUSH)) });
ins(raw, 'push_subscriptions', { id: 'sub_bray', identity: 'BRAY', endpoint: 'https://web.push.apple.com/bray',
  p256dh: 'x', auth: 'y', active: 1, created_at: new Date(clock).toISOString(), categories_json: null });
{
  const noKey = await dispatchPending(db, {}, { now: new Date(clock).toISOString(), fetchImpl });
  /* notify-lyle-1: FAIL HONESTLY. Nothing is claimed or sent, but the ledger says why — naming the
     one secret — so "why did Lyle's phone not buzz?" has an answer in the table. */
  /* Two alerts are due: the new order (Lyle's) and the shortage (Bray's). */
  eq('no signing key here: nothing sent, nothing claimed, and the answer names the missing secret',
     [noKey.map((x) => x.category).sort(), noKey.every((x) => x.error === 'NOT_CONFIGURED' && x.missing === 'HSF_VAPID_PRIVATE_KEY' && x.delivered === 0)],
     [['DRIVER_REQUIRED', 'NEW_ORDER'], true]);
  eq('  the ledger records each as not sent (no round used), so a sender with the key still claims it',
     raw.prepare(`SELECT delivered, rounds, attempted, last_attempt_at, substr(last_error, 1, 14) AS e FROM notification_sends`).all()
       .map((x) => [x.delivered, x.rounds, x.attempted, x.last_attempt_at, x.e]),
     [[0, 0, 0, null, 'NOT_CONFIGURED'], [0, 0, 0, null, 'NOT_CONFIGURED']]);
  const r = await pushNow();
  eq('once the phones are subscribed, the fresh shortage and the new order each buzz once', [r.map((x) => x.category).sort(), pushes.length], [['DRIVER_REQUIRED', 'NEW_ORDER'], 2]);
  eq('  the shortage to Bray’s phone (he asks the drivers), the new order to Lyle’s, nothing else to Lyle',
     r.map((x) => [x.category, x.to]).sort(), [['DRIVER_REQUIRED', ['BRAY']], ['NEW_ORDER', ['OPERATOR']]]);
  const again = await pushNow();
  eq('  the same state again: no second buzz', [again.length, pushes.length], [0, 2]);
  const lock = await latestPushFor(db, 'https://web.push.apple.com/bray', { now: clock });
  ok('  the lock screen says what happened and the one thing to do, never a phone, address or amount',
     /^A driver is needed /.test(lock.title) && /Tap to see who is free/.test(lock.body) && !/Pat|Smith|\$|\d{3}-/.test(lock.title + lock.body), lock);
  /* notify-deeplink-1: the day, at who is available, carrying its own alert id and the task it points to. */
  ok('  and opens that day at who is available, with the alert id and the staffing task in the address',
     /^\/operator\/#to=routes&date=[\d-]+&open=avail&card=obl%3A[^&]+&task=obl%3A[^&]+&ev=oev_/.test(lock.url) &&
     lock.url.indexOf('date=' + soon) !== -1, lock.url);
}

console.log('\n== 4. the shortage resolves, and comes back ==');
await dischargeMany(db, [{ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: soon, evidence: 'STAFFING_ENOUGH' }]);
await sync();
{
  const e = raw.prepare(`SELECT * FROM operator_events WHERE state_key = ?`).all('STAFFING:' + soon);
  eq('the event resolved itself when the obligation closed', e.map((x) => [!!x.resolved_at, x.resolved_reason]), [[true, 'RESOLVED']]);
}
await raiseMany(db, [{ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: soon, urgency: 'HIGH', summary: 'ONE MORE DRIVER NEEDED — ' + soon }]);
await sync();
{
  const e = raw.prepare(`SELECT * FROM operator_events WHERE state_key = ?`).all('STAFFING:' + soon);
  eq('the same shortage coming back reopens its own row — no stack', e.map((x) => !!x.resolved_at), [false]);
  const r = await pushNow();
  eq('  and does not buzz again', [r.length, pushes.length], [0, 2]);
}

console.log('\n== 5–6. a repair that needs approval is actionable, and closes when approved ==');
await raiseMany(db, [{ type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: today, urgency: 'HIGH',
  summary: 'A new plan for ' + today + ' is ready and needs you' }]);
await sync();
eq('ROUTE_REPAIR_NEEDS_APPROVAL: actionable, push-worthy', active('ROUTE_REPAIR_NEEDS_APPROVAL').map((e) => [e.severity, e.push_category]),
   [['ACTION_REQUIRED', 'REPAIR_APPROVAL']]);
{ const r = await pushNow(); eq('  and buzzes once', r.map((x) => x.category), ['REPAIR_APPROVAL']); }
await dischargeMany(db, [{ type: 'ROUTE_REPAIR_NEEDS_APPROVAL', entityType: 'delivery_date', entityId: today }]);
await sync();
eq('  approved → resolved', active('ROUTE_REPAIR_NEEDS_APPROVAL').length, 0);

console.log('\n== 7. history stays visible ==');
{
  const feed = await eventFeed(db, { identity: 'OPERATOR' });
  const repair = feed.find((e) => e.event_type === 'ROUTE_REPAIR_NEEDS_APPROVAL');
  ok('the resolved repair is still in the feed, as history', repair && repair.active === false, repair);
  ok('  in words, not a database name', repair && repair.words === 'New plan needs you', repair && repair.words);
  /* The new-order alert is the order confirmation, which is Lyle's again (owner 2026-10-12; Release B had given it to Bray), so it leads
     HIS feed and is not on Bray's. */
  const brayFeed = await eventFeed(db, { identity: 'BRAY' });
  ok('  and active items that need a person come first (Lyle’s feed, where the new-order confirmation lives)', feed.findIndex((e) => e.active && e.action_required) === 0 &&
    feed.some((e) => e.event_type === 'NEW_ORDER') && !brayFeed.some((e) => e.event_type === 'NEW_ORDER'), [feed.map((e) => e.event_type), brayFeed.map((e) => e.event_type)]);
  ok('  Bray’s work is not on Lyle’s feed', !feed.some((e) => e.owner === 'BRAY'), feed.map((e) => e.owner));
}

console.log('\n== routine work never buzzes ==');
{
  await raiseMany(db, [{ type: 'CUSTOMER_FOLLOW_UP', entityType: 'follow_up_queue', entityId: 'QUEUE', urgency: 'NORMAL',
    summary: '12 customer follow-ups waiting' }]);
  ins(raw, 'drivers', { id: 'drv_1', display_name: 'Conrad Test', active: 1, created_at: new Date(clock).toISOString() });
  ins(raw, 'driver_availability', { id: 'av_1', driver_id: 'drv_1', delivery_date: soon, response: 'YES',
    created_at: new Date(clock).toISOString(), updated_at: new Date(clock).toISOString() });
  await sync();
  const fu = active('FOLLOW_UPS_WAITING');
  eq('the follow-up queue is a feed line with no push category', fu.map((e) => e.push_category), [null]);
  const av = events().filter((e) => e.event_type === 'DRIVER_AVAILABILITY_CHANGED');
  eq('a driver’s answer is history, not an alert', av.map((e) => [e.severity, !!e.resolved_at, e.push_category]), [['INFO', true, null]]);
  const before = pushes.length;
  await pushNow();
  eq('  and neither buzzes a phone', pushes.length, before);
}

console.log('\n== promise risk: escalates, holds through jitter, recovers ==');
{
  const M = (h, m = 0) => h * 60 + m;
  const stopAt = (arrive) => ({ route_stop_id: 'stp_r1', order_id: 'ord_r1', name: 'Pat Smith', stop_sequence: 1,
    status: 'PENDING', time_commitment: '2-3', planned_arrival_min: M(14), planned_departure_min: M(14, 45),
    actual_arrival_min: null, actual_departure_min: null, arrive });
  /* The forecast is injected: the same `reproject` the day uses, pinned to a clock. */
  const liveWith = (arrival) => {
    const s = stopAt();
    const proj = reproject([{ ...s, planned_arrival_min: arrival, planned_departure_min: arrival + 45 }], { nowMin: M(12) });
    proj.stops[0].planned_arrival_min = M(14); proj.stops[0].planned_departure_min = M(14, 45);
    return { is_delivery_day: true, drivers: [{ driver_id: 'drv_1', driver_name: 'Conrad Test', projection_is_stale: false, stops: proj.stops }] };
  };
  const at = (arrival) => evaluatePromiseRisk(db, { date: today, live: liveWith(arrival), now: tick(), actor: 'OPERATOR' });
  const risk = () => raw.prepare(`SELECT level, resolved_at, resolved_reason, push_category FROM operator_events WHERE state_key = 'RISK:stp_r1' ORDER BY created_at`).all();

  let r = await at(M(14));                       // finish 2:45 → 15 to spare
  eq('15 minutes to spare → PUSH', r.risks.map((x) => x.level), ['PUSH']);
  eq('  and the customer is not texted inside the promise', r.risks[0].customer_update.needed, false);
  await pushNow();
  const afterFirst = pushes.length;
  for (const a of [M(13, 58), M(14, 1), M(13, 57), M(14, 2)]) await at(a);   // 17, 14, 18, 13 → jitter
  eq('jitter across 20 min keeps one PUSH row', risk().filter((x) => !x.resolved_at).map((x) => x.level), ['PUSH']);
  await pushNow();
  eq('  and one buzz', pushes.length, afterFirst);
  r = await at(M(14, 12));                       // finish 2:57 → 3 to spare
  eq('3 minutes to spare → URGENT', r.risks.map((x) => x.level), ['URGENT']);
  await pushNow();
  eq('  a worse category buzzes again, once', pushes.length, afterFirst + 1);
  r = await at(M(14, 27));                       // finish 3:12 → 12 over
  eq('12 minutes over → PROJECTED MISS', r.risks.map((x) => x.level), ['MISS']);
  const draft = r.risks[0].customer_update;
  ok('  with a customer update prepared for Lyle to send, signed Bray (owner 11/10)', draft.needed && /this is Bray/.test(draft.text) && draft.sends_itself === false, draft);
  r = await at(M(13, 30));                       // back to 15 to spare after waiting? arrival 1:30 waits to 2:00 → 15
  ok('recovering eases the level (not straight to calm)', r.risks.length === 1 && r.risks[0].level !== 'MISS', r.risks);
  r = await at(M(13, 0));
  const plan = { ...liveWith(M(14)) };
  plan.drivers[0].stops[0].planned_departure_min = M(14, 5);      // a 5-minute stop: 55 to spare
  r = await evaluatePromiseRisk(db, { date: today, live: plan, now: tick() });
  eq('a route that recovers clears the alert', r.risks.length, 0);
  eq('  and the risk is resolved, not deleted', risk().every((x) => !!x.resolved_at), true);
  ok('  its history kept every level it passed through', ['PUSH', 'URGENT', 'MISS'].every((l) => risk().some((x) => x.level === l)), risk());
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
