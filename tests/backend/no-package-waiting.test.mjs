/* THE NO-PACKAGE QUESTION IS A SENT QUESTION (operator-release-b-3, Operator 5.0H.120.8; coordinator 2026-10-12).
 *
 * intake-no-package-1 gave TODAY a NO_PACKAGE card with TEXT / COPY TEXT to ask the customer which package they want. Nothing recorded that the
 * question went out, so the card kept offering TEXT and Lyle could text the customer twice (Bray had already texted Raymond W. by hand).
 * Now the question is a WAITING-BOX question like the others:
 *
 *   1  TEXT / COPY records ASKED, once; the card then says "Asked <when>. Waiting on their answer." and TEXT AGAIN is demoted
 *   2  "Already asked outside the app" puts an order in waiting WITHOUT a text (Raymond's case)
 *   3  the follow-up rule is the waiting box's (about 48 h, sooner near the day, never more than one per 48 h, two and then CALL THEM)
 *   4  it clears when a package (or the custom line) is added, as the card does; both owners see the same row; no plain thank-you appears
 *
 * Against the real schema in memory, through the real TODAY and waiting handlers. It FAILS on the tree before this change: the ASKED action does
 * not exist and the card carries no `asked`.
 *
 *   node tests/backend/no-package-waiting.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { onRequestGet as todayGet } from '../../functions/api/operator/today.js';
import * as waitingApi from '../../functions/api/operator/waiting.js';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { waitingBox } from '../../functions/_lib/customer-waits.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const HOUR = 3600000;
const today = businessToday();
const NOW = new Date().toISOString();
const OLD = new Date(Date.now() - 3 * HOUR).toISOString();     // older than the settle minutes: the website's twin row had its chance
const LYLE_T = 'hsfo_np_lyle', BRAY_T = 'hsfo_np_bray';
let seq = 0;

const { raw, db } = freshDb();
ins(raw, 'operator_devices', { id: 'opd_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: NOW });
ins(raw, 'operator_devices', { id: 'opd_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY_T), active: 1, created_at: NOW });
const env = { HSF_DB: db, HSF_TEST_CONTROLS: '1', HSF_OPERATOR_TOKEN: 't' };
const jobs = [];
const call = async (mod, method, path, body, token = LYLE_T) => {
  const fn = typeof mod === 'function' ? mod : mod['onRequest' + method.charAt(0) + method.slice(1).toLowerCase()];
  const res = await fn({ request: new Request('https://x' + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, params: {}, waitUntil: (p) => { jobs.push(p); } });
  const data = await res.json().catch(() => null);
  await Promise.allSettled(jobs.splice(0));
  return { status: res.status, data };
};
/* An order with NO package: no package column, no lines. */
const noPkg = (name, { day = addDays(today, 6), phone = true } = {}) => {
  const id = 'ord_np' + (++seq);
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, phone: phone ? '(555) 010-' + (4000 + seq) : null, address: seq + ' Quiet Ln, Cumming, GA 30040',
    package: null, order_status: 'NEW', requested_date: day, planned_date: day, data_mode: 'PRODUCTION', created_at: OLD, updated_at: OLD });
  return id;
};
const card = async (id, { token = LYLE_T, nowMs = null } = {}) => {
  const q = '?no_package_settle_minutes=0' + (nowMs ? '&now_ms=' + nowMs : '');
  const t = (await call(todayGet, 'GET', '/api/operator/today' + q, null, token)).data || {};
  return ((t.needs_you || []).concat(t.needs || [])).find((n) => n.obligation_type === 'NO_PACKAGE' && n.entity_id === id) || null;
};
const box = async (who, nowMs = Date.now()) => waitingBox(db, { identity: who }, { now: nowMs });
const rowOf = async (id, who = 'OPERATOR', nowMs) => (await box(who, nowMs)).rows.find((r) => r.order_id === id) || null;
const asked = (id, body = {}, token = LYLE_T) => call(waitingApi, 'POST', '/api/operator/waiting', { action: 'ASKED', order_id: id, kind: 'PACKAGE', ...body }, token);

console.log('\n== 1. TEXT / COPY records ASKED, once ==');
const RAY = noPkg('Raymond Willingham');
{
  const c0 = await card(RAY);
  ok('the NO_PACKAGE card is there, and nobody has asked yet', !!c0 && !c0.asked && /has no package/.test(c0.title || ''), c0 && Object.keys(c0));
  eq('  the box has nobody in it', (await box('OPERATOR')).rows.length, 0);
  const r = await asked(RAY, { via: 'TEXT', body_text: c0.body_text, idempotency_key: 'k1' });
  eq('TEXT records the question as asked', [r.status, r.data.recorded, r.data.via], [200, true, 'TEXT']);
  const ev = raw.prepare(`SELECT type, channel, actor_id, body_text FROM communication_events WHERE order_id = ? AND type = 'NO_PACKAGE_ASKED'`).all(RAY);
  eq('  one NO_PACKAGE_ASKED row, by Lyle, with the words that went out', ev.map((e) => [e.type, e.channel, e.actor_id, e.body_text === c0.body_text]), [['NO_PACKAGE_ASKED', 'SMS', 'OPERATOR', true]]);
  const c1 = await card(RAY);
  ok('the card says it was asked, when, and that we are waiting', !!c1 && !!c1.asked && c1.asked.ago === 'just now' && c1.asked.outside === false && c1.asked.follow_up.state === 'NOT_YET', c1 && c1.asked);
  eq('  and gives no follow-up yet', [c1.asked.follow_up.draft, /^Follow-up in /.test(c1.asked.follow_up.words)], [null, true]);
  const row = await rowOf(RAY);
  eq('the order is in the waiting box: "Package answer", for Bray too', [row.kind, row.what, (await rowOf(RAY, 'BRAY')).key], ['PACKAGE', 'Package answer', row.key]);
  const again = await asked(RAY, { via: 'TEXT', body_text: 'x', idempotency_key: 'k2' }, BRAY_T);
  eq('TEXT AGAIN (or Bray pressing it) records nothing more: the ask stays dated from the first', [again.data.already, raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE order_id = ? AND type = 'NO_PACKAGE_ASKED'`).get(RAY).n], [true, 1]);
  const ack = (await customerMessagesDue(db, { identity: 'OPERATOR' })).filter((m) => m.kind === 'ACKNOWLEDGMENT' && m.order_id === RAY);
  eq('still no plain thank-you for an order with no package', ack.length, 0);
}

console.log('\n== 2. already asked outside the app: in waiting, no text ==');
const OUT = noPkg('Raymond Outside');
{
  const r = await asked(OUT, { via: 'OUTSIDE', note: 'Bray texted him from his own phone' }, BRAY_T);
  eq('recorded as asked outside the app', [r.status, r.data.recorded, r.data.via], [200, true, 'OUTSIDE']);
  const ev = raw.prepare(`SELECT channel, actor_id, body_text FROM communication_events WHERE order_id = ?`).all(OUT);
  eq('  one event, the OUTSIDE channel, in words, with no text body invented', ev.map((e) => [e.channel, e.actor_id, e.body_text]), [['OUTSIDE', 'BRAY', 'Asked outside the app: Bray texted him from his own phone']]);
  const c = await card(OUT);
  ok('  the card says asked outside the app', !!c.asked && c.asked.outside === true && c.asked.by === 'BRAY', c.asked);
  ok('  and the box has him, for both', !!(await rowOf(OUT, 'OPERATOR')) && !!(await rowOf(OUT, 'BRAY')));
  eq('  no customer text was recorded anywhere', raw.prepare(`SELECT COUNT(*) AS n FROM communication_events WHERE order_id = ? AND channel = 'SMS'`).get(OUT).n, 0);
}

console.log('\n== 3. the follow-up rule is the waiting box’s ==');
{
  const id = noPkg('Raymond Follow', { day: addDays(today, 20) });
  await asked(id, { via: 'COPY', body_text: 'x' });
  const t0 = Date.now();
  eq('24 hours on: nothing is due', (await card(id, { nowMs: t0 + 24 * HOUR })).asked.follow_up.state, 'NOT_YET');
  const due = await card(id, { nowMs: t0 + 49 * HOUR });
  eq('49 hours on: a follow-up is due, with words that restate the one question', [due.asked.follow_up.state,
    !!due.asked.follow_up.draft && /Thanks again for your order! Just following up: would you like us to fill your space/.test(due.asked.follow_up.draft)], ['DUE', true]);
  ok('  thanks at the start, the same question, no "stacked"', /^Hi .*this is Lyle with High School Firewood\. Thanks again for your order!/.test(due.asked.follow_up.draft) && !/stack/i.test(due.asked.follow_up.draft), due.asked.follow_up.draft);
  eq('  the box row says so too', (await rowOf(id, 'OPERATOR', t0 + 49 * HOUR)).follow_up.state, 'DUE');
  eq('a follow-up recorded too early is refused', (await call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: id, kind: 'PACKAGE', now_ms: t0 + 10 * HOUR })).status, 400);
  const n1 = await call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: id, kind: 'PACKAGE', body_text: due.asked.follow_up.draft, now_ms: t0 + 49 * HOUR });
  eq('the first follow-up is recorded', [n1.status, n1.data.nudges_sent], [200, 1]);
  eq('  never more than one per 48 hours', (await card(id, { nowMs: t0 + 60 * HOUR })).asked.follow_up.state, 'NOT_YET');
  const n2 = await call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: id, kind: 'PACKAGE', body_text: 'again', now_ms: t0 + 98 * HOUR }, BRAY_T);
  eq('the second is recorded', [n2.status, n2.data.nudges_sent], [200, 2]);
  const call3 = await card(id, { nowMs: t0 + 400 * HOUR });
  eq('two and then CALL THEM, no more follow-up words', [call3.asked.follow_up.state, call3.asked.follow_up.draft, call3.asked.follow_up.words], ['CALL_THEM', null, 'Followed up twice. Call them.']);
  eq('  a third is refused', (await call(waitingApi, 'POST', '/api/operator/waiting', { action: 'NUDGED', order_id: id, kind: 'PACKAGE', now_ms: t0 + 400 * HOUR })).status, 400);
  ok('  the row stays until the package is added', !!(await rowOf(id, 'OPERATOR', t0 + 400 * HOUR)));
}

console.log('\n== 4. it clears when a package is added; a package needs no asking ==');
{
  const id = noPkg('Raymond Clears');
  await asked(id, { via: 'TEXT', body_text: 'x' });
  ok('in the box before', !!(await rowOf(id)));
  raw.prepare(`UPDATE orders SET package = 'JUNIOR' WHERE id = ?`).run(id);
  eq('a package is added: the row is gone for both owners', [await rowOf(id, 'OPERATOR'), await rowOf(id, 'BRAY')], [null, null]);
  eq('  and the card is gone (the obligation closes itself, as before)', await card(id), null);
  const custom = noPkg('Raymond Custom');
  await asked(custom, { via: 'TEXT', body_text: 'x' });
  raw.prepare(`UPDATE orders SET package = 'CUSTOM' WHERE id = ?`).run(custom);
  eq('  the custom line clears it the same way', await rowOf(custom), null);
  const has = noPkg('Has Package');
  raw.prepare(`UPDATE orders SET package = 'SOPHOMORE' WHERE id = ?`).run(has);
  eq('asking about an order that has a package is refused', (await asked(has, { via: 'TEXT', body_text: 'x' })).status, 400);
  eq('  and an unknown way of asking is refused', (await asked(noPkg('Odd Way'), { via: 'CARRIER_PIGEON' })).status, 400);
  const done = noPkg('Raymond Done');
  raw.prepare(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ?`).run(done);
  eq('a cancelled order cannot be put in the box', (await asked(done, { via: 'OUTSIDE' })).status, 400);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
