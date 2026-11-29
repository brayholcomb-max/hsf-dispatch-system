/* CUSTOMER NOT HOME / WILL PAY LATER (pay-later-1, Operator 5.0H.168.0 / Driver 4.36.0 / hsf-driver-v113, no migration).
 *
 * Owner (Bray, 2026-11-07): "We need an option for the guys to say that there wasn't [payment]... Alton Hixon: he just had
 * an order. The customer wasn't home. He couldn't select an option that said they didn't pay." And: "When they send a text
 * to these guys [customers], they say, 'Hey, how would you like to pay? We can send you a QR code accordingly.'"
 *
 *   1  the phone's PAYMENT says UNPAID with pay_later / PAY_LATER: payment_status UNPAID / PENDING, the COMPLETE books
 *      an UNPAID line with nothing received (never paid, anywhere), and it is NOT an unpaid-at-the-door alarm: no
 *      CRITICAL "Driver reported UNPAID", no payment problem on the driver's scorecard.
 *   2  Still owed / the money queue: "not home, will pay later", the phone, and the payment text due now (the driver
 *      has not said he texted anything yet).
 *   3  the pay link (NOTE PAY_LINK_SENT, Bowman 11/7): "Awaiting payment: link sent <time>", the methods offered; no
 *      second text today; Lyle's reminder 24 hours later, already written; no card for 24 hours, then Lyle's
 *      "Awaiting payment" follow-up.
 *   3b the thank-you's ask alone (NOTE PAY_ASK_SENT) counts the same way.
 *   4  a "Didn't pay" (no pay_later) reads as before; a later correction to CASH is no longer "will pay later".
 *   5  the words and the wiring in the shipped files (app.js, sop-data.js, events.js, operator.js).
 *   6  the bug under it (production 11/7, Hilger; 11/1, Kranz): COMPLETE booked a driver's UNPAID as
 *      AWAITING_CONFIRMATION ("a payment to confirm"), so it was never chased. statusFor now books UNPAID, and a line
 *      already booked that way reads as the debt it is (Still owed, the payment text, Still unpaid after 72 h).
 *
 *   node tests/backend/pay-later.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import * as driverEvents from '../../functions/api/driver/events.js';
import * as stillOwed from '../../functions/api/operator/still-owed.js';
import * as todayApi from '../../functions/api/operator/today.js';
import { moneyMessages, payLaterFacts, owedState } from '../../functions/_lib/money-texts.mjs';
import { statusFor } from '../../functions/_lib/revenue.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { moneyByDriver } from '../../functions/_lib/money-by-driver.mjs';
import { driverStats } from '../../functions/_lib/driver-stats.mjs';
import { businessDate } from '../../functions/_lib/business-date.mjs';
import { clockWords } from '../../functions/_lib/pay-later.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const today = businessToday();
const NOW = new Date().toISOString();
const ADMIN = 'pl-admin';
const DRIVER_TOKEN = 'pl_fixture_phone_token_for_tests';

/* ---------------------------------------------------------------- the world: Alton's Saturday, made-up customers */
const { raw, db } = freshDb();
const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: ADMIN, HSF_TEST_CONTROLS: '1' };
ins(raw, 'standards_revisions', { id: 'std_pl', rev: 1, active: 1, created_at: NOW, created_by: 'test', note: 'fixture',
  packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
  dump_discount_bp: 250, driver_hourly_cents: 1600 });
ins(raw, 'drivers', { id: 'drv_pl', display_name: 'Alton Hixon', active: 1, created_at: NOW, updated_at: NOW });
ins(raw, 'driver_devices', { id: 'dev_pl', driver_id: 'drv_pl', device_token_hash: await sha256Hex(DRIVER_TOKEN), active: 1, created_at: NOW });
ins(raw, 'routes', { id: 'rt_pl', route_date: today, driver_id: 'drv_pl', status: 'APPROVED', version: 1, data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
let seq = 0;
function fixtureOrder(name, phone) {
  const id = 'ord_pl' + (++seq);
  const address = (60 + seq) + ' Invented Pine Ct, Cumming, GA 30041';
  ins(raw, 'orders', { id, canonical_key: 'k_' + id, customer_name: name, phone, address, package: 'JUNIOR', service: 'STACKED',
    order_status: 'ASSIGNED', requested_date: today, planned_date: today, amount_due_cents: 29500, payment_preference: 'CASH',
    placement_access: 'Wood rack beside the shed.', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
  ins(raw, 'order_items', { id: id + '_i', order_id: id, package: 'JUNIOR', quantity: 1, seq: 1, created_at: NOW });
  const sid = 'stp_' + id;
  ins(raw, 'route_stops', { id: sid, route_id: 'rt_pl', order_id: id, stop_sequence: seq, status: 'PENDING', standards_rev: 1,
    finalized_amount_cents: 29500, finalized_basis: 'APPROVAL', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW,
    operational_snapshot_json: JSON.stringify({ name, address, pkg: 'JUNIOR', service: 'STACKED',
      items: [{ package: 'JUNIOR', quantity: 1, custom_pieces: null }], amount_due_cents: 29500,
      payment_obligation: 'PAYMENT_DUE', work_kind: 'DELIVERY', standards_rev: 1 }) });
  return { id, sid };
}
const call = async (mod, method, path, { body, token = ADMIN, params = {} } = {}) => {
  const fn = mod['onRequest' + method.charAt(0) + method.slice(1).toLowerCase()];
  const res = await fn({ request: new Request('https://x' + path, { method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
    env, params, waitUntil: () => {} });
  let j = null; try { j = await res.json(); } catch { j = null; }
  return { status: res.status, data: j && j.data !== undefined ? j.data : j };
};
let evn = 0;
const event = (sid, type, payload, id) => call(driverEvents, 'POST', '/api/driver/events', { token: DRIVER_TOKEN,
  body: { events: [{ event_id: id || ('ev_pl_' + (++evn)), route_stop_id: sid, event_type: type, client_created_at: new Date().toISOString(), payload }] } });
const row = (sql, ...a) => raw.prepare(sql).get(...a);
const rows = (sql, ...a) => raw.prepare(sql).all(...a);
const ledger = (orderId) => row(`SELECT amount_cents, received_cents, status, payment_method FROM revenue_entries WHERE source_key = ?`, 'HSF-ORDER-' + orderId);
const finish = async (o, payPayload) => {
  const p = await event(o.sid, 'PAYMENT', { tip_cents: 0, due_cents: 29500, service: 'STACKED', at_door_dump: false, ...payPayload }, 'ev_pay_' + o.sid);
  const c = await event(o.sid, 'COMPLETE', { pkg: 'Junior', service: 'STACKED', pieces: 210, issue: 'NONE' }, 'ev_done_' + o.sid);
  return [p.data && p.data.results && p.data.results[0].status, c.data && c.data.results && c.data.results[0].status];
};
const owedRow = (m, o) => (m.owed || []).find((x) => x.order_id === o.id) || null;
const textFor = (m, o) => (m.texts || []).find((x) => x.order_id === o.id) || null;

/* ---------------------------------------------------------------- 1. the phone's answer */
console.log('\n== 1. "Customer not home / will pay later" reaches HSF as UNPAID with the reason, never as paid ==');
const H = fixtureOrder('Brian Hartwell', '(555) 010-4401');
{
  eq('PAYMENT and COMPLETE recorded', await finish(H, { method: 'UNPAID', verified_amount_cents: null, pay_later: true, payment_state: 'PAY_LATER',
    unpaid_reason: 'NOT_HOME_PAY_LATER' }), ['RECORDED', 'RECORDED']);
  const ps = row(`SELECT method, verified_amount_cents, reconciliation_status FROM payment_status WHERE route_stop_id = ?`, H.sid);
  eq('payment_status: UNPAID, no amount, PENDING (not FLAGGED, not verified)', [ps.method, ps.verified_amount_cents, ps.reconciliation_status],
    ['UNPAID', null, 'PENDING']);
  const ex = rows(`SELECT type, severity, message FROM exceptions WHERE route_stop_id = ? AND resolved = 0`, H.sid);
  eq('NOT an unpaid-at-the-door alarm: no open problem on the stop', ex.map((e) => [e.type, e.severity, e.message]), []);
  const l = ledger(H.id);
  eq('the books: $295 due, $0 received, UNPAID', l && [l.amount_cents, l.received_cents, l.status], [29500, 0, 'UNPAID']);
  const stored = rows(`SELECT event_payload_json AS p FROM completion_events WHERE route_stop_id = ? AND event_type = 'PAYMENT'`, H.sid)
    .map((r) => JSON.parse(r.p));
  eq('the reason is kept on the PAYMENT event', stored.map((p) => [p.method, p.pay_later, p.payment_state, p.unpaid_reason]),
    [['UNPAID', true, 'PAY_LATER', 'NOT_HOME_PAY_LATER']]);
  const mbd = await moneyByDriver(db, today);
  const all = (mbd.drivers || []).flatMap((d) => d.stops || d.rows || []);
  const r = all.find((x) => x.route_stop_id === H.sid || x.order_id === H.id);
  ok('money by driver: no cash or e-pay counted for it', !r || !(Number(r.collected_cents || r.received_cents || r.reported_cents || 0) > 0), r || mbd);
  const ds = await driverStats(db, {});
  const card = (ds.windows[0].drivers || []).find((d) => d.driver_id === 'drv_pl' || d.id === 'drv_pl');
  const pp = card && card.figures && card.figures.payment_problems;
  eq('the driver\'s scorecard: one delivery, not a payment problem', [card && card.figures.deliveries.value, pp && pp.value], [1, 0]);
}

/* ---------------------------------------------------------------- 2. Still owed, before the driver says he asked */
console.log('\n== 2. Still owed: "not home, will pay later", the phone, a text ready now ==');
{
  const m = await moneyMessages(db, { identity: 'OPERATOR' }, { today });
  const o = owedRow(m, H);
  ok('it is on Still owed', !!o, m.owed);
  eq('owed $295, state UNPAID, pay_later, in the owner\'s words', o && [o.owed_cents, o.state, o.pay_later, o.state_words],
    [29500, 'UNPAID', true, 'not home, will pay later']);
  eq('  with the customer\'s phone', o && o.phone, '(555) 010-4401');
  eq('  nobody has asked yet', o && [o.driver_asked_at, o.last_text], [null, null]);
  const t = textFor(m, H);
  eq('the payment text is due now (Lyle\'s, as before)', t && [t.kind, t.due_date], ['UNPAID_AFTER_DELIVERY', today]);
  eq('  and says why', t && t.why, 'Not home today, will pay later ($295)');
  ok('  the words: Lyle, Alton, sorry we missed you, the total, Zelle first (not home, owner 11/7)', t && /^Hi Mr\. Hartwell, this is Bray with High School Firewood\. Alton stacked your Junior/.test(t.draft) &&
    /Sorry we missed you!/.test(t.draft) && /Your total is \$295\. Zelle is easiest: highschool\.firewood@gmail\.com\. Cash works too\./.test(t.draft) && !/[—–]/.test(t.draft), t && t.draft);
  const g = await call(stillOwed, 'GET', '/api/operator/still-owed');
  const go = (g.data.owed || []).find((x) => x.order_id === H.id);
  eq('GET /operator/still-owed carries pay_later, the phone and the text to send', go && [go.pay_later, go.phone, !!go.next_item, go.next_item && go.next_item.type],
    [true, '(555) 010-4401', true, 'UNPAID_AFTER_DELIVERY']);
}

/* ---------------------------------------------------------------- 3. the pay link */
console.log('\n== 3. Alton texted the pay link: awaiting payment, Lyle reminds 24 hours later ==');
{
  const linkAt = new Date().toISOString();
  const n = await event(H.sid, 'NOTE', { kind: 'PAY_LINK_SENT', payment_state: 'PAY_LATER', methods: ['ZELLE', 'VENMO'], owed_cents: 29500, at: linkAt }, 'ev_link_' + H.sid);
  eq('the NOTE is recorded', n.data.results[0].status, 'RECORDED');
  const facts = payLaterFacts(rows(`SELECT event_type, event_payload_json AS payload, server_received_at AS at FROM completion_events WHERE route_stop_id = ? ORDER BY server_received_at`, H.sid));
  eq('payLaterFacts reads it', [facts.pay_later, facts.link_sent_at, facts.link_methods], [true, linkAt, ['ZELLE', 'VENMO']]);
  const m = await moneyMessages(db, { identity: 'OPERATOR' }, { today });
  const o = owedRow(m, H);
  eq('still owed, still $295, still not paid', o && [o.owed_cents, o.state, o.pay_later], [29500, 'UNPAID', true]);
  eq('  "Awaiting payment: link sent <time>", with the methods offered', o && [o.state_words, o.pay_link_sent_at, o.pay_link_methods],
    ['Awaiting payment: link sent ' + clockWords(linkAt), linkAt, ['ZELLE', 'VENMO']]);
  eq('the last text is the driver\'s pay link', o && o.last_text && [o.last_text.words, o.last_text.by, o.last_text.by_driver],
    ['Pay link texted', 'Alton', true]);
  ok('NO second payment text today', !textFor(m, H), textFor(m, H));
  const due = businessDate(Date.parse(linkAt) + 24 * 3600 * 1000);
  eq('the next is Lyle\'s reminder, 24 hours after the link', o && o.next && [o.next.kind, o.next.due_date, o.next.due_now], ['UNPAID_FOLLOW_UP', due, false]);
  ok('  already written: a friendly reminder, $295, Zelle first, no em dash', o && o.next && /friendly reminder that \$295 is still open/.test(o.next.draft) &&
    /Zelle is easiest: highschool\.firewood@gmail\.com\./.test(o.next.draft) && !/[—–]/.test(o.next.draft), o && o.next);
  const g = await call(stillOwed, 'GET', '/api/operator/still-owed');
  const go = (g.data.owed || []).find((x) => x.order_id === H.id);
  eq('GET /operator/still-owed: on the list, no text due now', go && [go.pay_later, go.next_item, go.last_text && go.last_text.by_driver], [true, null, true]);
  const later = await moneyMessages(db, { identity: 'OPERATOR' }, { today: due });
  const lt = textFor(later, H);
  eq('the next day, with no money: the reminder is due', lt && [lt.kind, lt.due_date], ['UNPAID_FOLLOW_UP', due]);

  const rid = row(`SELECT id FROM revenue_entries WHERE source_key = ?`, 'HSF-ORDER-' + H.id).id;
  const open = () => rows(`SELECT type, summary, detail FROM operator_obligations WHERE entity_id = ? AND completed_at IS NULL`, rid);
  await deriveObligations(db, { date: today });
  eq('inside 24 hours: no follow-up card, no "Confirm payment" card', open().map((x) => x.type), []);
  const ago = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  raw.prepare(`UPDATE completion_events SET server_received_at = ? WHERE route_stop_id = ?`).run(ago, H.sid);
  await deriveObligations(db, { date: today });
  const ob = open();
  eq('24 hours with no payment: Lyle\'s follow-up card (shared with Bray)', ob.map((x) => [x.type, x.summary]), [['FOLLOW_UP_UNPAID', 'Awaiting payment: Brian Hartwell']]);
  ok('  it says the pay link went and nothing came in', ob[0] && /pay link/.test(ob[0].detail) && /No payment recorded in 24 hours\. Text a reminder\./.test(ob[0].detail), ob[0]);
  const td = await call(todayApi, 'GET', '/api/operator/today');
  const fu = ((td.data && td.data.needs_you) || []).find((x) => x.obligation_type === 'FOLLOW_UP_UNPAID' && x.entity_id === rid);
  ok('TODAY: the card carries the phone and the reminder text, signed by whoever is looking', fu && fu.pay_later && fu.pay_later.phone === '(555) 010-4401' &&
    /^Hi Mr\. Hartwell, this is .*High School Firewood\. Just a friendly reminder that \$295 is still open/.test(fu.pay_later.text || ''), fu || td.status);
  ok('  on Lyle\'s TODAY and Bray\'s (shared), never folded into the books', fu && (fu.shared_owners || []).includes('OPERATOR') && (fu.shared_owners || []).includes('BRAY') &&
    fu.folded_under !== 'BOOKS', fu && [fu.shared_owners, fu.folded_under]);
}

/* ---------------------------------------------------------------- 3b. the thank-you's ask alone */
console.log('\n== 3b. only the thank-you asked (no pay link): the same first ask, the reminder 24 hours later ==');
const T = fixtureOrder('Nora Tillman', '(555) 010-4405');
{
  await finish(T, { method: 'UNPAID', verified_amount_cents: null, pay_later: true, payment_state: 'PAY_LATER', unpaid_reason: 'NOT_HOME_PAY_LATER' });
  const askAt = new Date().toISOString();
  await event(T.sid, 'NOTE', { kind: 'PAY_ASK_SENT', pay_later: true, owed_cents: 29500, via: 'THANK_YOU', at: askAt }, 'ev_ask_' + T.sid);
  const m = await moneyMessages(db, { identity: 'OPERATOR' }, { today });
  const o = owedRow(m, T);
  eq('"not home, will pay later", the ask recorded as his', o && [o.state_words, o.last_text && o.last_text.words, o.pay_link_sent_at],
    ['not home, will pay later', 'Asked how they would like to pay', null]);
  eq('  no second text today; the reminder 24 hours later', [!!textFor(m, T), o && o.next && o.next.due_date],
    [false, businessDate(Date.parse(askAt) + 24 * 3600 * 1000)]);
}

/* ---------------------------------------------------------------- 4. the others are unchanged */
console.log('\n== 4. a plain "Didn\'t pay" reads as before; a correction to cash is not "will pay later" ==');
const D = fixtureOrder('Karen Dowling', '(555) 010-4402');
const C = fixtureOrder('Peter Calloway', '(555) 010-4403');
{
  eq('Didn\'t pay: recorded', await finish(D, { method: 'UNPAID', verified_amount_cents: null }), ['RECORDED', 'RECORDED']);
  eq('  the problem reads as before', rows(`SELECT message FROM exceptions WHERE route_stop_id = ? AND type = 'UNPAID'`, D.sid).map((e) => e.message), ['Driver reported UNPAID']);
  const m = await moneyMessages(db, { identity: 'OPERATOR' }, { today });
  const o = owedRow(m, D);
  eq('  Still owed: "not paid", no pay_later', o && [o.state_words, o.pay_later], ['not paid', false]);
  eq('  its text: "Not paid at the door today"', textFor(m, D) && textFor(m, D).why, 'Not paid at the door today ($295)');
  await event(D.sid, 'PAYMENT', { method: 'UNPAID', verified_amount_cents: null, tip_cents: 0, due_cents: 29500, pay_later: true, payment_state: 'PAY_LATER' }, 'ev_d2');
  eq('  changed to "will pay later": the alarm is resolved', rows(`SELECT resolved FROM exceptions WHERE route_stop_id = ? AND type = 'UNPAID'`, D.sid).map((e) => e.resolved), [1]);

  await event(C.sid, 'PAYMENT', { method: 'UNPAID', verified_amount_cents: null, tip_cents: 0, due_cents: 29500, pay_later: true, unpaid_reason: 'NOT_HOME_PAY_LATER' }, 'ev_c1');
  await event(C.sid, 'PAYMENT', { method: 'CASH', verified_amount_cents: 29500, tip_cents: 0, due_cents: 29500 }, 'ev_c2');
  await event(C.sid, 'COMPLETE', { pkg: 'Junior', service: 'STACKED', pieces: 210, issue: 'NONE' }, 'ev_c3');
  const ps = row(`SELECT method, verified_amount_cents FROM payment_status WHERE route_stop_id = ?`, C.sid);
  eq('he came out and paid cash after all: the payment is CASH $295', [ps.method, ps.verified_amount_cents], ['CASH', 29500]);
  eq('  payLaterFacts follows the latest payment', payLaterFacts(rows(`SELECT event_type, event_payload_json AS payload, server_received_at AS at FROM completion_events WHERE route_stop_id = ? ORDER BY server_received_at`, C.sid)).pay_later, false);
  const m2 = await moneyMessages(db, { identity: 'OPERATOR' }, { today });
  ok('  and it is not a "will pay later" debt', !(m2.owed || []).some((x) => x.order_id === C.id && x.pay_later), (m2.owed || []).filter((x) => x.order_id === C.id));
}

/* ---------------------------------------------------------------- 5. the shipped files */
console.log('\n== 5. the words and the wiring ==');
{
  const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
  const sop = readFileSync(join(ROOT, 'sop-data.js'), 'utf8');
  const ev = readFileSync(join(ROOT, 'functions/api/driver/events.js'), 'utf8');
  const op = readFileSync(join(ROOT, 'operator/operator.js'), 'utf8');
  const ask = (sop.match(/HSF\.PAY_ASK = '([^']+)'/) || [])[1];
  eq('the ask, in the owner\'s words, cash first', ask, 'How would you like to pay? We prefer cash, but we can send you a Zelle or Venmo QR code.');
  ok('  no em dash, no curly quotes, no "barn"', ask && !/[—–‘’“”]/.test(ask) && !/barn/i.test(ask));
  ok('the payment page has the one button, with that label', /var PAY_LATER_LABEL = 'Customer not home \/ will pay later'/.test(app) && /data-act="pay-later"/.test(app));
  ok('  it records UNPAID with payLater (never another method)', /'pay-later': function \(d\) \{[\s\S]{0,200}s\.result\.payMethod = 'UNPAID'; s\.result\.payLater = true;/.test(app));
  ok('  every other pick clears it', /s\.result\.payMethod = d\.v; s\.result\.payLater = false;/.test(app) && /r\.payMethod = ''; r\.payLater = false;/.test(app));
  ok('the PAYMENT carries pay_later only on such a stop (older payloads compare equal)', /payload\.pay_later = true;\s*payload\.payment_state = 'PAY_LATER';\s*payload\.unpaid_reason = 'NOT_HOME_PAY_LATER';/.test(app) &&
    /if \(s && s\.result && s\.result\.payLater && payload\.method === 'UNPAID'\)/.test(app));
  ok('the thank-you to an unpaid stop says who is texting and ENDS with the ask (only our info to share may follow, links last)', /'Hi' \+ \(nm \? ' ' \+ nm : ''\) \+ ', this is ' \+ driverIntroName\(\) \+ ' with High School Firewood\. '/.test(app) &&
    /lines\.push\(payAskLine\(s\)\);\s*\/\*[^*]*\*\/\s*if \(rdReferralIncluded\(s\)/.test(app));
  ok('  the review link is its own text, the link alone on its last line', /Here is the link:\\n\\n' \+ settings\.reviewLink/.test(app) && /data-review-link-text="1"/.test(app));
  ok('marking the thank-you sent records PAY_ASK_SENT (once)', /kind: 'PAY_ASK_SENT'/.test(app) && /milestoneEventId\(s, 'PAY_ASK'\)/.test(app));
  ok('one tap sends the Zelle or Venmo code (share sheet, else full screen)', /'rd-pay-qr': function/.test(app) && /navigator\.share\(\{ files: \[file\], text: payQrWords\(s, k\) \}\)/.test(app) &&
    /Actions\['qt-qrshow'\]\(\{ id: d\.id, v: k \}\)/.test(app));
  ok('  and from Help, for an answer that comes later', /rdRow\('Send a payment code \(Zelle or Venmo\)', 'goto-paycodes'\)/.test(app));
  ok('the server reads pay_later and raises no UNPAID alarm for it', /const payLater = method === 'UNPAID' && \(p\.pay_later === true/.test(ev) &&
    /The driver changed it to: customer not home, paying later/.test(ev));
  ok('the pay link: Messages to the customer, Zelle and Venmo first, the Venmo link alone on the last line, only a valid handle',
    /'rd-pay-link-text': function/.test(app) && /textBoundTextarea\('stop\.' \+ s\.id \+ '\.flow\.payLinkText', s\.id, 'PAY_LINK'\)/.test(app) &&
    /if \(venmo\) lines\.push\('Or pay with Venmo here ' \+ VENMO_NAME_NOTE \+ ':', 'https:\/\/venmo\.com\/u\/' \+ venmo\);/.test(app) &&
    /return \/\^\[A-Za-z0-9_-\]\{2,30\}\$\/\.test\(h\) \? h : null;/.test(app));
  ok('  "I sent the pay link" records PAY_LINK_SENT with the methods, once', /kind: 'PAY_LINK_SENT', payment_state: 'PAY_LATER', methods: methods/.test(app) &&
    /milestoneEventId\(s, 'PAY_LINK'\)/.test(app));
  ok('HSF\'s one Venmo is the default and is enforced on every phone (owner 11/7: HighSchoolFirewood)',
    /var OFFICIAL_VENMO_HANDLE = '@HighSchoolFirewood';/.test(app) && /venmoHandle: OFFICIAL_VENMO_HANDLE,/.test(app) &&
    /if \(s\.venmoHandle !== OFFICIAL_VENMO_HANDLE\) \{ s\.venmoHandle = OFFICIAL_VENMO_HANDLE;/.test(app));
  ok('  the same account as the code the app shows (qr-venmo.png decodes to user_id=3916701976495137175, the profile\'s id)',
    /* The full id lives in HSF_STATE_CURRENT, not in the shipped app.js: a 10-digit run in app.js reads as a customer phone
       number to browser/text-the-customer (live-dispatch-1 gate). */
    /qr-venmo\.png decodes to venmo\.com\/code with the account id that ends 137175/.test(app) &&
      (!existsSync(join(ROOT, 'HSF_STATE_CURRENT.md')) || /user_id=3916701976495137175/.test(readFileSync(join(ROOT, 'HSF_STATE_CURRENT.md'), 'utf8'))) && existsSync(join(ROOT, 'assets/img/qr-venmo.png')));
  {
    /* The real payLinkText from app.js, the default handle, a not-home stop: the Venmo link alone on the last line. */
    const start = app.indexOf('  function venmoHandleOk()');
    const end = app.indexOf('  function rdPayLinkHtml(s)');
    const ctx = { VENMO_NAME_NOTE: (app.match(/var VENMO_NAME_NOTE = '([^']+)'/) || [])[1], settings: { venmoHandle: '@HighSchoolFirewood' }, SOP: { greetName: () => 'Mr. Hartwell' }, stopDueCents: () => 29500,
      custDollars: (c) => '$' + c / 100, driverIntroName: () => 'Alton', zelleRecipient: () => 'highschool.firewood@gmail.com' };
    vm.createContext(ctx);
    vm.runInContext(app.slice(start, end) + '\nthis.payLinkText = payLinkText; this.payLinkMethods = payLinkMethods;', ctx);
    const t = ctx.payLinkText({ title: 'Mr.', name: 'Brian Hartwell', flow: { present: false } });
    const L = t.split('\n\n');
    eq('  the pay link text with the default handle', L, ['Hi Mr. Hartwell, this is Alton with High School Firewood. Your firewood is delivered. Sorry we missed you!',
      'Your total is $295. Since you weren\'t home, Zelle or Venmo is easiest.', 'Zelle: highschool.firewood@gmail.com (it shows as High School Firewood LLC)',
      'Or pay with Venmo here (Venmo shows it as Bray Holcomb, our owner):', 'https://venmo.com/u/HighSchoolFirewood']);
    ok('  under 600 characters, plain quotes', t.length < 600 && !/[\u2014\u2013\u2018\u2019\u201c\u201d]/.test(t), t.length);
    eq('  methods offered', [...ctx.payLinkMethods()], ['ZELLE', 'VENMO']);
    /* Owner 11/7: the Venmo is a personal account named Bray Holcomb. Every place Venmo is offered says so. */
    eq('  the name note, in the owner\'s words', (app.match(/var VENMO_NAME_NOTE = '([^']+)'/) || [])[1], '(Venmo shows it as Bray Holcomb, our owner)');
    const qs = app.indexOf('  function payQrWords(s, k) {');
    const ctx2 = { VENMO_NAME_NOTE: '(Venmo shows it as Bray Holcomb, our owner)', settings: { venmoHandle: '@HighSchoolFirewood' },
      paymentDue: () => true, stopDueCents: () => 29500, custDollars: (c) => '$' + c / 100, zelleRecipient: () => 'highschool.firewood@gmail.com' };
    vm.createContext(ctx2);
    vm.runInContext(app.slice(qs, app.indexOf('\n  }\n', qs) + 4) + '\nthis.payQrWords = payQrWords;', ctx2);
    eq('  the Venmo code\'s share text says it', ctx2.payQrWords({}, 'venmo'),
      'Here is our Venmo code, @HighSchoolFirewood (Venmo shows it as Bray Holcomb, our owner). Your total is $295. Thank you!');
    ok('  the Zelle one does not', !/Bray Holcomb/.test(ctx2.payQrWords({}, 'zelle')));
    ok('  and the Venmo code on the screen', /'To ' \+ \(settings\.venmoHandle \? esc\(settings\.venmoHandle\) : 'High School Firewood'\) \+ ' ' \+ esc\(VENMO_NAME_NOTE\)/.test(app));
    ctx.settings.venmoHandle = 'not a handle!';
    ok('  an unusable handle is never guessed at: Zelle only', !/venmo/i.test(ctx.payLinkText({ title: 'Mr.', name: 'Brian Hartwell', flow: { present: false } })) &&
      ctx.payLinkMethods().join() === 'ZELLE');
  }
  ok('the not-home ask leads with Zelle and Venmo', /Since you weren\\'t home, Zelle or Venmo is easiest\./.test(sop));
  ok('Still owed shows the phone and the ready reminder; TODAY counts a pay-later debt', /data-owed-phone="1"/.test(op) && /function owedPayLaterWaiting/.test(op) &&
    /count: owDue \+ owLater\.length/.test(op));
  ok('Operator 5.0H.189.0', /OPERATOR_BUILD = 'Operator 5\.0H\.189\.0'/.test(op));
  ok('Driver 4.52.0 / hsf-driver-v129', /APP_BUILD = 'Driver build 4\.52\.0'/.test(app) &&
    /Driver build 4\.52\.0 \/ hsf-driver-v129/.test(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')) &&
    /HSF_CACHE = 'hsf-driver-v129'/.test(readFileSync(join(ROOT, 'precache-manifest.js'), 'utf8')));
}

/* ---------------------------------------------------------------- 6. the ledger bug under it */
console.log('\n== 6. a driver\'s UNPAID is a debt, never "a payment to confirm" ==');
{
  eq('statusFor: UNPAID at the door books UNPAID; a reported Venmo is still awaiting; cash in hand is received',
    [statusFor(29500, 0, { reportedMethod: 'UNPAID' }), statusFor(29500, 0, { reportedMethod: 'unpaid' }), statusFor(29500, 0, { reportedMethod: 'VENMO' }),
      statusFor(29500, 0, {}), statusFor(29500, 29500, { reportedMethod: 'CASH' })],
    ['UNPAID', 'UNPAID', 'AWAITING_CONFIRMATION', 'UNPAID', 'RECEIVED']);
  eq('a line booked the old way (AWAITING_CONFIRMATION, door UNPAID, nothing reported) reads as not paid',
    [owedState({ amount_cents: 29500, received_cents: 0, status: 'AWAITING_CONFIRMATION', door_method: 'UNPAID', door_cents: null }).state,
      owedState({ amount_cents: 29500, received_cents: 0, status: 'AWAITING_CONFIRMATION', door_method: 'VENMO', door_cents: null }).state],
    ['UNPAID', 'AMOUNT_UNKNOWN']);
  /* Hilger's production row, as it is stored today. */
  const O = fixtureOrder('Allen Oldbook', '(555) 010-4404');
  await finish(O, { method: 'UNPAID', verified_amount_cents: null });
  raw.prepare(`UPDATE revenue_entries SET status = 'AWAITING_CONFIRMATION', occurred_date = ? WHERE source_key = ?`).run(addDays(today, -4), 'HSF-ORDER-' + O.id);
  const m = await moneyMessages(db, { identity: 'OPERATOR' }, { today });
  const o = owedRow(m, O);
  eq('  on Still owed: not paid, with a text to send', o && [o.state, o.state_words, !!(o.next && o.next.draft)], ['UNPAID', 'not paid', true]);
  await deriveObligations(db, { date: today });
  const rid = row(`SELECT id FROM revenue_entries WHERE source_key = ?`, 'HSF-ORDER-' + O.id).id;
  const obl = rows(`SELECT type, summary FROM operator_obligations WHERE entity_id = ? AND completed_at IS NULL`, rid);
  eq('  TODAY: "Still unpaid" after 72 h, and no "Confirm payment" card', obl.map((x) => [x.type, x.summary]),
    [['FOLLOW_UP_UNPAID', 'Still unpaid: Allen Oldbook']]);
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
