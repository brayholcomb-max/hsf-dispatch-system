/* THE OWNER CYCLE, ADVERSARIAL: ONE SATURDAY THROUGH ALL TWELVE STAGES, THEN NINE DAYS OF TRYING
 * TO BRING IT BACK (OS1, 2026-09-27).
 *
 * day-cycle.test.mjs PART C starts at the customer texts with the routes already inserted. This
 * suite drives ONE Saturday from the first order to DAY CLOSED through the real endpoints, called
 * in-process against the real schema in memory, on a fake clock, as Lyle (OPERATOR) and Bray:
 *
 *   ORDERS -> DRIVERS NEEDED -> DRIVERS CONTACTED -> DRIVERS CONFIRMED -> ROUTES READY ->
 *   CUSTOMER TEXTS SENT -> DRIVER PHONES READY -> READY FOR TOMORROW -> ROUTES COMPLETE ->
 *   MONEY BACK -> DRIVERS PAID -> DAY CLOSED
 *
 * At every stage: the day card's stage (TODAY's saturday.cycle, and the preflight's), the concern
 * head, the one action and whose it is (Lyle or Bray; the other one waits, with no button), and,
 * before the day, that the STORED staffing answer is the one answer TODAY, the preflight and
 * outreach all show.
 *
 * Then the clock runs nine days past the close, TODAY reloaded, obligations re-derived and the
 * cycle re-run each day, and each of these is actively poked to come back:
 *   R1 the closed day            R4 a driver's NO for that Saturday
 *   R2 paid driver compensation  R5 the old promise windows (day-before, promise risk, ETA)
 *   R3 a settled customer case   R6 a held REVIEW REPAIR, and one Lyle answered by sending the day
 *
 * And the adversarial rules: an exact driver-stated end gets zero grace (only an accepted offer
 * gets ACCEPTED_OFFER_TOLERANCE_MIN), a confirmed driver is never silently replaced (it surfaces
 * as a decision), and the order pins are placed in never changes the plan.
 *
 * THE REPAIRS. Friday evening a late order arrives on the sent day; Lyle answers its REVIEW REPAIR
 * the way the screen sends it (operator.js approveRepair). Then the driver's phone saves a smaller
 * truck: TRUCK_CHANGED, a review trigger, and Lyle never answers that one. It is the held repair.
 * DEFECT PROBES pin what the answered repair does to the frozen arrivals the texts read.
 *
 * WHEN IT CLOSES. Bray pays and Lyle confirms on Saturday evening, and the day is probed half an
 * hour after the close as well as on each of the nine days after.
 *
 * WRITERS. Every step goes through the endpoint the app itself calls (orders, messages-due,
 * outreach, availability, route-pins, plan GET / APPROVE_ALL / REPAIR, driver truck / phone-ready /
 * readiness / events / day-close, money-truth, back-office, day-review). Rows are inserted
 * directly only for the fixture's price book and the two operator phones, each with its reason.
 *
 * No server, no network, no port: everything is in-process.
 *
 *   node tests/backend/owner-cycle-adversarial.test.mjs
 */
import { freshDb, ins } from './_memory-db.mjs';
import { giveTruck, approveDay } from './_approve-helper.mjs';
import { sha256Hex } from '../../functions/_lib/auth.mjs';
import { dayCycle, loadDayFacts, planStageLabel, staffingFacts, LYLE, BRAY } from '../../functions/_lib/day-cycle.mjs';
import { storedStaffing, storedDecision, refreshStaffing } from '../../functions/_lib/staffing-refresh.mjs';
import { decide } from '../../functions/_lib/staffing-decision.mjs';
import { syncOutreachObligations, recordOutreach } from '../../functions/_lib/outreach.mjs';
import { deriveObligations } from '../../functions/_lib/obligations.mjs';
import { daySettlement } from '../../functions/_lib/day-review.mjs';
import { dayMoney } from '../../functions/_lib/day-money.mjs';
import { backOfficeNeeds } from '../../functions/_lib/back-office.mjs';
import { reviewHeldOpen } from '../../functions/_lib/route-repair-auto.mjs';
import { effectiveWindow, ACCEPTED_OFFER_TOLERANCE_MIN } from '../../functions/_lib/effective-window.mjs';
import { DEPARTURE_ITEMS } from '../../functions/_lib/readiness.mjs';
import { customerMessagesDue } from '../../functions/_lib/messages.mjs';
import { addDays } from '../../functions/_lib/business-date.mjs';
import { CREW_CLOSING } from '../../functions/_lib/day-packet.mjs';

let passes = 0, failures = 0;
const ok = (what, cond, got) => {
  if (cond) { passes += 1; console.log('PASS ' + what); }
  else { failures += 1; console.log('FAIL ' + what + '  got=' + JSON.stringify(got === undefined ? null : got).slice(0, 900)); }
};
const eq = (what, a, b) => ok(what + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { got: a, expected: b });

/* ------------------------------------------------------------------ THE FAKE CLOCK
   Everything in functions/ reads the time through Date, so moving Date moves the business day,
   the staffing refresh's coalescing window, the day-before rule and TODAY's own idea of today. */
const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) { if (a.length) super(...a); else super(RealDate.now() + offset); }
  static now() { return RealDate.now() + offset; }
}
const setClock = (iso) => { offset = RealDate.parse(iso) - RealDate.now(); };
const tick = (min) => setClock(new RealDate(Date.now() + min * 60000).toISOString());
globalThis.Date = FakeDate;

const D = '2031-05-17';                                        // a Saturday
const at = (days, hhmmEt) => {                                 // EDT is UTC-4 in May
  const [h, m] = hhmmEt.split(':').map(Number);
  return new RealDate(RealDate.parse(D + 'T00:00:00Z') + days * 86400000 + ((h + 4) * 60 + m) * 60000).toISOString();
};
const clockMin = (t) => { const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)$/i.exec(String(t || '').trim());
  return m ? (Number(m[1]) % 12 + (/PM/i.test(m[3]) ? 12 : 0)) * 60 + Number(m[2]) : null; };
const hhmmMin = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };

try {
  await main();
} catch (e) {
  failures += 1;
  console.log('FAIL the owner cycle threw: ' + ((e && e.stack) || e));
} finally {
  globalThis.Date = RealDate;
}

async function main() {
  setClock(at(-6, '10:00'));                                   // the Sunday before, 10 AM
  const { raw, db } = freshDb();
  const TS = new Date().toISOString();

  /* DIRECT INSERT: the fixture's price book. A fresh schema has no active standards revision and
     standards.js edits the active one, so the first revision is seeded. */
  ins(raw, 'standards_revisions', { id: 'std_oca', rev: 1, active: 1, created_at: TS, created_by: 'test', note: 'fixture',
    packages_json: JSON.stringify({ FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 }, JUNIOR: { count: 210, price: 295 } }),
    dump_discount_bp: 250, driver_hourly_cents: 1650 });
  /* DIRECT INSERT: Lyle's and Bray's phones. Enrolment is gated on the deployment's admin secret
     and a pairing approval; the identity split is what is under test, so the two enrolled devices
     are seeded exactly as day-cycle.test.mjs PART C seeds them. */
  const LYLE_T = 'hsfo_oca_lyle', BRAY_T = 'hsfo_oca_bray';
  ins(raw, 'operator_devices', { id: 'opd_oca_j', identity: 'OPERATOR', device_token_hash: await sha256Hex(LYLE_T), active: 1, created_at: TS });
  ins(raw, 'operator_devices', { id: 'opd_oca_b', identity: 'BRAY', device_token_hash: await sha256Hex(BRAY_T), active: 1, created_at: TS });

  /* The server's admin secret, in-process only: the automatic repair calls plan.js with it
     (route-repair-auto.mjs planCall). Invented here; it never leaves this process. */
  const ENV = { HSF_DB: db, HSF_OPERATOR_TOKEN: 'zz-oca-admin-' + Math.random().toString(36).slice(2) };

  /* ------------------------------------------------------------------ THE ENDPOINTS, IN-PROCESS */
  const MODS = {
    '/api/operator/plan': '../../functions/api/operator/plan.js',
    '/api/operator/trucks': '../../functions/api/operator/trucks.js',
    '/api/operator/day-packet': '../../functions/api/operator/day-packet.js',
    '/api/operator/drivers': '../../functions/api/operator/drivers.js',
    '/api/operator/orders': '../../functions/api/operator/orders.js',
    '/api/operator/orders/:id': '../../functions/api/operator/orders/[orderId].js',
    '/api/operator/today': '../../functions/api/operator/today.js',
    '/api/operator/messages-due': '../../functions/api/operator/messages-due.js',
    '/api/operator/outreach': '../../functions/api/operator/outreach.js',
    '/api/operator/availability': '../../functions/api/operator/availability.js',
    '/api/operator/route-pins': '../../functions/api/operator/route-pins.js',
    '/api/operator/saturday-preflight': '../../functions/api/operator/saturday-preflight.js',
    '/api/operator/money-truth': '../../functions/api/operator/money-truth.js',
    '/api/operator/back-office': '../../functions/api/operator/back-office.js',
    '/api/operator/day-review': '../../functions/api/operator/day-review.js',
    '/api/operator/day-money': '../../functions/api/operator/day-money.js',
    '/api/driver/truck': '../../functions/api/driver/truck.js',
    '/api/driver/phone-ready': '../../functions/api/driver/phone-ready.js',
    '/api/driver/readiness': '../../functions/api/driver/readiness.js',
    '/api/driver/events': '../../functions/api/driver/events.js',
    '/api/driver/day-close': '../../functions/api/driver/day-close.js'
  };
  const call = async (path, { token = LYLE_T, body = null, method = null } = {}) => {
    let p = path.split('?')[0];
    const params = {};
    const om = /^\/api\/operator\/orders\/([^/]+)$/.exec(p);
    if (om) { params.orderId = om[1]; p = '/api/operator/orders/:id'; }
    const mod = await import(MODS[p]);
    const m = method || (body ? 'POST' : 'GET');
    const fn = mod['onRequest' + m.charAt(0) + m.slice(1).toLowerCase()];
    const bg = [];
    const res = await fn({ request: new Request('https://hsf.test' + path, { method: m,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }),
      env: ENV, params, waitUntil: (pr) => bg.push(pr) });
    let j = null; try { j = await res.json(); } catch { j = null; }
    /* What the Worker finishes after the response (staffing refresh, repairs) is finished before
       the next step, so the next read sees it, as the next TODAY load would. */
    await Promise.allSettled(bg);
    return { status: res.status, data: j && j.data !== undefined ? j.data : j };
  };
  /* approveDay / giveTruck take the suite's request function: (path, { body, method }). */
  const helperCall = (path, o = {}) => call(path, { body: o.body || null, method: o.method || null });

  const todayOf = async (token, q = '') => (await call('/api/operator/today' + q, { token })).data || {};
  const cardOf = (t) => (t && t.saturday && t.saturday.cycle) || null;
  /* A mutation, then the next TODAY load after the refresh's coalescing window: the background
     staffing refresh and the obligation derivation run on the product's own path. */
  const settle = async () => { tick(1); await todayOf(LYLE_T); tick(1); };
  const due = (orderId) => raw.prepare(`SELECT amount_due_cents AS c FROM orders WHERE id = ?`).get(orderId).c;

  /* ------------------------------------------------------------------ THE STAGE CHECK */
  const TABLE = [];
  const WHO = { [LYLE]: 'Lyle', [BRAY]: 'Bray' };
  const txt = (x) => (x instanceof RegExp ? x.source : x);
  async function stage(label, want) {
    const jt = await todayOf(LYLE_T), bt = await todayOf(BRAY_T);
    const j = cardOf(jt), b = cardOf(bt);
    if (!j || !b) { ok(label + ': both viewers have a day card', false, { j, b }); return { j: { done: [], concern: {} }, b: { concern: {} }, jt, bt }; }
    const headOk = (c) => want.head instanceof RegExp ? want.head.test(c.concern.head) : c.concern.head === want.head;
    eq(label + ': the card is the Saturday, at ' + want.stage, [j.date, j.stage, b.date, b.stage], [D, want.stage, D, want.stage]);
    ok(label + ': concern "' + txt(want.head) + '" for both', headOk(j) && headOk(b), [j.concern, b.concern]);
    if (want.state) eq(label + ': state', j.state, want.state);
    if (want.action) {
      const mine = want.owner === LYLE ? j : b, other = want.owner === LYLE ? b : j;
      const lab = (mine.action && mine.action.label) || '';
      const labOk = want.action.label instanceof RegExp ? want.action.label.test(lab) : lab === want.action.label;
      ok(label + ': one action, ' + txt(want.action.label) + ' (' + want.action.act + '), and it is ' + WHO[want.owner] + '’s',
        mine.owner === want.owner && labOk && mine.action.act === want.action.act && mine.waiting_on === null,
        { owner: mine.owner, action: mine.action, waiting_on: mine.waiting_on });
      eq(label + ': ' + WHO[want.owner === LYLE ? BRAY : LYLE] + ' sees the same card waiting on ' + WHO[want.owner] + ', with no button',
        [other.action, other.waiting_on, other.state], [null, want.owner === LYLE ? 'LYLE' : 'BRAY', 'WAITING_ON_OTHER']);
    } else {
      eq(label + ': nothing to press, for either of them', [j.action, b.action, j.waiting_on, b.waiting_on, j.owner], [null, null, null, null, want.owner]);
    }
    const mine = want.owner === BRAY ? b : j;
    TABLE.push({ label, stage: j.stage, head: j.concern.head, action: (mine.action && mine.action.label) || '(none)',
      owner: want.action ? WHO[want.owner] : WHO[want.owner] + ' (nothing to do)' });
    return { j, b, jt, bt };
  }

  /* THE ONE STAFFING ANSWER. The stored row is read directly, and TODAY's card, TODAY's stage line,
     the DAY_STAFFING card, the preflight and outreach must all be that answer, never their own. */
  async function oneAnswer(label, j, jt) {
    const S = await storedStaffing(db, D);
    const d = S.decision;
    ok(label + ' · ONE ANSWER: the stored staffing answer exists and is current', !!d && S.fresh === true, { fresh: S.fresh, state: d && d.state });
    if (!d) return null;
    const pf = (await call('/api/operator/saturday-preflight?date=' + D)).data || {};
    const ps = (pf.preflight && pf.preflight.staffing) || {};
    eq(label + ' · the preflight shows the stored answer (state, more, headline, who to ask)',
      [ps.state, ps.required_more, ps.headline, (ps.ask || []).map((a) => a.driver_id || a).sort(), ps.updating],
      [d.state, d.required_more, d.words && d.words.headline, (d.ask || []).map((a) => a.driver_id).sort(), false]);
    eq(label + ' · the preflight’s own day card is at the same stage', pf.cycle && pf.cycle.stage, j.stage);
    const ov = (await call('/api/operator/outreach?date=' + D)).data || {};
    eq(label + ' · outreach shows the stored answer, not a new one', [ov.state, !!ov.updating], [d.state, false]);
    const offered = (ov.candidates || []).filter((c) => c.outreach_type === 'WORK_OFFER').map((c) => c.driver_id).sort();
    ok(label + ' · outreach offers work only to people the stored answer asks for',
      offered.every((id) => (d.ask || []).some((a) => a.driver_id === id)), { offered, ask: (d.ask || []).map((a) => a.driver_id) });
    if (d.state === 'REQUIRED' && j.stage === 'DRIVERS_NEEDED') {
      const n = Number(d.required_more);
      eq(label + ' · TODAY’s card says the stored count', j.concern.head, 'NEED ' + (n === 1 ? '1 DRIVER' : n + ' DRIVERS'));
    }
    const sat = jt && jt.saturday;
    if (sat && sat.stage === 'PLAN') eq(label + ' · TODAY’s stage line is the stored answer', sat.stage_label, planStageLabel(S));
    const card = raw.prepare(`SELECT summary FROM operator_obligations WHERE type = 'DAY_STAFFING' AND entity_id = ? AND completed_at IS NULL`).get(D);
    if (card) ok(label + ' · the DAY_STAFFING card’s headline is the stored words', card.summary.startsWith(d.words.headline), card.summary);
    return d;
  }

  /* ================================================================== SETUP THROUGH THE ROSTER */
  console.log('\n==== setup: two drivers, two trucks, through the roster endpoints ====');
  const DRV = {};
  for (const [k, name, ph] of [['arlo', 'ZZ Arlo Pemberton', '41'], ['bree', 'ZZ Bree Hollister', '42']]) {
    const r = await call('/api/operator/drivers', { body: { display_name: name, phone: '(555) 010-01' + ph, training_status: 'READY', driver_tier: 1, issue_device: true } });
    ok('setup: driver ' + name + ' created, with a paired phone', r.status === 200 && r.data.driver_id && r.data.device_token, r.data);
    DRV[k] = { key: k, id: r.data.driver_id, token: r.data.device_token, name, first: name.split(' ')[1] };
    const t = await giveTruck(helperCall, r.data.driver_id);
    ok('setup: ' + DRV[k].first + ' has a truck', t && t.status === 200, t && t.data);
  }
  const byId = (id) => Object.values(DRV).find((x) => x.id === id);

  /* ================================================================== 1. ORDERS */
  console.log('\n==== 1. ORDERS (the Sunday before) ====');
  const ORD = {};
  const newOrder = async (k, name, i) => {
    const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'oca-' + k, customer_name: name,
      phone: '(555) 010-015' + i, address: (101 + i) + ' Invented Ridge Rd, Cumming', service: 'STACKED', requested_date: D,
      source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
    ok('setup: the order for ' + name + ' is taken and priced by the server', o.status === 200 && !!o.data.order_id && due(o.data.order_id) > 0, o.data);
    ORD[k] = o.data.order_id;
  };
  for (const [i, [k, name]] of [['cedarby', 'ZZ Orrin Cedarby'], ['pellham', 'ZZ Dana Pellham'], ['thornwell', 'ZZ Hazel Thornwell']].entries()) {
    await newOrder(k, name, i);
  }
  const keyOf = (orderId) => Object.keys(ORD).find((k) => ORD[k] === orderId);
  await settle();
  await stage('ORDERS', { stage: 'ORDERS', head: '3 ORDERS TO ANSWER', owner: LYLE, action: { label: 'REVIEW', act: 'msg-open' } });
  const sendAcks = async () => {
    const list = ((await call('/api/operator/messages-due')).data.due || []).filter((m) => m.kind === 'ACKNOWLEDGMENT');
    for (const m of list) {
      const r = await call('/api/operator/messages-due', { body: { order_id: m.order_id, type: m.type, body_text: m.suggested_text, idempotency_key: 'oca-ack-' + m.order_id } });
      ok('setup: Lyle records the thank-you text for ' + keyOf(m.order_id), r.status === 200, r.data);
    }
    return list.length;
  };
  eq('three thank-you texts were owed', await sendAcks(), 3);
  await settle();

  /* ================================================================== 2-4. DRIVERS */
  console.log('\n==== 2. DRIVERS NEEDED ====');
  let s = await stage('DRIVERS NEEDED', { stage: 'DRIVERS_NEEDED', head: 'NEED 1 DRIVER', owner: BRAY, action: { label: /^ASK [A-Z]+$/, act: 'outreach-open' } });
  const d1 = await oneAnswer('DRIVERS NEEDED', s.j, s.jt);
  /* The engine names who to ask; the card must name the same person. */
  const X = d1 && d1.ask && d1.ask[0] ? byId(d1.ask[0].driver_id) : null;
  if (!X) { ok('the stored answer asks one of our drivers', false, d1 && d1.ask); return; }
  const Y = Object.values(DRV).find((v) => v.id !== X.id);
  eq('  the one it asks is the one the stored answer names (Bray’s button; Lyle waits)', s.b.action && s.b.action.label, 'ASK ' + X.first.toUpperCase());
  ok('  and it says what the work is', /barn \d{1,2}:\d{2} (AM|PM), done ~/.test(s.j.concern.says), s.j.concern.says);

  /* Asking is ONE group text (owner rule 2026-10-11): the per-driver copied / sent actions are deleted. The driver being asked is
     the only one on the TEAM list, so I SENT IT for the team marks exactly him as asked. */
  const offer = async (drv) => {
    raw.prepare(`UPDATE drivers SET preferred_group = CASE WHEN id = ? THEN 1 ELSE 0 END WHERE id IN (?, ?)`).run(drv.id, DRV.arlo.id, DRV.bree.id);
    return call('/api/operator/outreach', { body: { date: D, action: 'group_sent', scope: 'TEAM' } });
  };
  const answer = (drv, ans, said) => call('/api/operator/outreach', { body: { date: D, driver_id: drv.id, action: 'answer', answer: ans, said } });

  console.log('\n==== 3. DRIVERS CONTACTED ====');
  let r = await offer(X);
  ok('setup: Lyle records the work offer to ' + X.first + ' as asked, in the group text (HSF sends nothing)', r.status === 200 && r.data.message_sent_by_hsf === false && r.data.recipients === 1, r.data);
  tick(1);
  s = await stage('DRIVERS CONTACTED', { stage: 'DRIVERS_CONTACTED', head: 'WAITING ON ' + X.first.toUpperCase(), owner: BRAY,
    action: { label: 'RECORD ANSWER', act: 'outreach-open' } });
  await oneAnswer('DRIVERS CONTACTED', s.j, s.jt);

  console.log('\n==== ' + X.first + ' says NO ====');
  r = await answer(X, 'NO', 'can’t that Saturday');
  ok('setup: ' + X.first + '’s NO is recorded', r.status === 200 && r.data.status === 'UNAVAILABLE', r.data);
  s = await stage('the NO, before the refresh', { stage: 'DRIVERS_NEEDED', head: 'STAFFING UPDATING', owner: BRAY, state: 'UNKNOWN' });
  ok('  unknown is never done: no driver step is counted', !s.j.done.includes('DRIVERS_NEEDED'), s.j.done);
  await settle();
  s = await stage('DRIVERS NEEDED, again', { stage: 'DRIVERS_NEEDED', head: 'NEED 1 DRIVER', owner: BRAY,
    action: { label: 'ASK ' + Y.first.toUpperCase(), act: 'outreach-open' } });
  const d2 = await oneAnswer('DRIVERS NEEDED, again', s.j, s.jt);
  ok('  the new answer never asks ' + X.first + ' again', !!d2 && !(d2.ask || []).some((a) => a.driver_id === X.id) &&
    !(d2.bench || []).some((b) => b.driver_id === X.id), d2 && { ask: d2.ask, bench: (d2.bench || []).map((b) => b.driver_id) });

  /* R4 before the day: Lyle opens a group round for the whole roster. The NO is left alone. */
  r = await call('/api/operator/availability', { body: { date: D, scope: 'ALL' } });
  ok('R4 before the day: a group round for everyone leaves ' + X.first + '’s NO alone', r.status === 200 &&
    raw.prepare(`SELECT response FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(X.id, D).response === 'NO', r.data);
  await settle();

  r = await offer(Y);
  ok('setup: Lyle records the work offer to ' + Y.first + ' as sent', r.status === 200, r.data);
  tick(1);
  await stage('DRIVERS CONTACTED (' + Y.first + ')', { stage: 'DRIVERS_CONTACTED', head: 'WAITING ON ' + Y.first.toUpperCase(), owner: BRAY,
    action: { label: 'RECORD ANSWER', act: 'outreach-open' } });

  console.log('\n==== 4. DRIVERS CONFIRMED ====');
  r = await answer(Y, 'MAYBE', 'maybe, not sure yet');
  ok('setup: ' + Y.first + ' says maybe', r.status === 200 && r.data.status === 'UNSURE', r.data);
  await settle();
  s = await stage('DRIVERS CONFIRMED', { stage: 'DRIVERS_CONFIRMED', head: Y.first.toUpperCase() + ' SAID MAYBE', owner: BRAY,
    action: { label: 'ASK SOMEONE ELSE', act: 'outreach-open' } });
  ok('  a maybe is not a yes: DRIVERS CONFIRMED is not done', !s.j.done.includes('DRIVERS_CONFIRMED'), s.j.done);
  await oneAnswer('DRIVERS CONFIRMED', s.j, s.jt);
  r = await offer(Y);
  ok('setup: Lyle asks ' + Y.first + ' again, with the same work', r.status === 200, r.data);
  tick(1);
  r = await answer(Y, 'YES', 'yes, I can do it');
  /* The group text carries no shift (owner rule 2026-10-11), so a YES to it is CAN DRIVE, all day: availability, not an accepted offer. */
  ok('setup: ' + Y.first + ' says YES to the group text: CAN DRIVE, all day', r.status === 200 && r.data.status === 'CAN_DRIVE' && r.data.saved_as === 'CAN DRIVE, all day', r.data);
  await settle();

  /* ================================================================== 5. ROUTES READY */
  console.log('\n==== 5. ROUTES READY (Thursday) ====');
  setClock(at(-2, '17:00'));
  await settle();
  s = await stage('ROUTES READY', { stage: 'ROUTES_READY', head: 'PLAN THE DAY', owner: LYLE, action: { label: 'PLAN THE DAY', act: 'go-routes' } });
  ok('  the three driver steps are done, from the stored answer', ['DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED'].every((x) => s.j.done.includes(x)), s.j.done);
  const d3 = await oneAnswer('ROUTES READY', s.j, s.jt);
  eq('  the stored answer: ENOUGH, one confirmed', [d3 && d3.state, d3 && d3.confirmed], ['ENOUGH', 1]);
  eq('  TODAY’s stage line from the same answer', s.jt.saturday && s.jt.saturday.stage_label, '1 driver confirmed');

  /* ADVERSARIAL: the order Lyle pins in never changes the plan. Two call orders of the same three
     decisions, through the real route-pins endpoint, planned by the real plan endpoint. */
  console.log('\n==== ADVERSARIAL: pin call order never changes the plan ====');
  const pin = (body) => call('/api/operator/route-pins', { body: { date: D, ...body } });
  const planShape = async () => {
    const p = (await call('/api/operator/plan?date=' + D)).data || {};
    const plan = p.plan || {};
    return JSON.stringify({ a: (plan.assignments || []).map((x) => ({ d: x.driver_id, stops: (x.stops || []).map((st) => st.order_id),
      finishes: x.finishes })), un: (plan.unassigned || []).map((u) => u.order_id).sort() });
  };
  const seqA = [{ order_id: ORD.cedarby, action: 'ASSIGN', driver_id: Y.id }, { order_id: ORD.pellham, action: 'ASSIGN', driver_id: Y.id },
    { order_id: ORD.thornwell, action: 'FIRST', reason: 'ZZ fixture: asked for early' }];
  const shapes = [];
  for (const seq of [seqA, seqA.slice().reverse()]) {
    const reset = await pin({ action: 'RESET' });
    ok('pins: back to HSF’s own plan before this call order', reset.status === 200, reset.data);
    const codes = [];
    for (const body of seq) codes.push((await pin(body)).status);
    eq('pins: every decision is accepted in this call order', codes, [200, 200, 200]);
    shapes.push(await planShape());
  }
  ok('pins placed in two different orders give ONE plan', shapes[0] === shapes[1] && /"stops":\["/.test(shapes[0]), shapes);
  ok('  and the FIRST pin is honoured', JSON.parse(shapes[0]).a.some((x) => x.stops[0] === ORD.thornwell), JSON.parse(shapes[0]));
  r = await pin({ action: 'RESET' });
  ok('pins: reset, so the day is sent on HSF’s own plan', r.status === 200, r.data);
  await settle();

  /* ADVERSARIAL (was: the accepted offer binds with the tolerance, and only because it was accepted). The group text carries no
     shift, so nobody accepts an offer in this scenario any more: Y's YES is CAN DRIVE, all day, and binds nothing but the end he
     gave (none). The accepted-offer tolerance itself is still pinned by effectiveWindow below. */
  const yRow = raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(Y.id, D);
  const yWin = effectiveWindow(yRow);
  eq('GRACE: ' + Y.first + '’s plain YES binds no end and no tolerance (no accepted offer behind it)', [yWin.basis, yWin.tolerance_min, !!yRow.commit_offer_id], ['ASSUMED', 0, false]);

  const ap = await approveDay(helperCall, D);
  ok('Lyle sends the day (APPROVE_ALL, the one safe service)', ap.ok, { status: ap.status, data: ap.data && (ap.data.error || ap.data) });
  await settle();

  /* ================================================================== 6. CUSTOMER TEXTS SENT */
  console.log('\n==== 6. CUSTOMER TEXTS SENT ====');
  s = await stage('CUSTOMER TEXTS, two days out', { stage: 'CUSTOMER_TEXTS_SENT', head: 'CUSTOMER TEXTS LATER', owner: LYLE, state: 'LATER' });
  ok('  sent routes are the authority: drivers and routes done', ['DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'ROUTES_READY'].every((x) => s.j.done.includes(x)), s.j.done);
  await oneAnswer('CUSTOMER TEXTS LATER', s.j, s.jt);

  const repairs = () => raw.prepare(`SELECT id, trigger_kind, verdict, started_at, finished_at FROM repair_attempts WHERE delivery_date = ? ORDER BY started_at`).all(D);
  const openRepairCard = () => raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'ROUTE_REPAIR_NEEDS_APPROVAL' AND entity_id = ? AND completed_at IS NULL`).get(D).n;
  const route = () => raw.prepare(`SELECT * FROM routes WHERE route_date = ? AND status = 'APPROVED'`).get(D);
  const stopsOf = () => raw.prepare(`SELECT s.* FROM route_stops s JOIN routes r ON r.id = s.route_id WHERE r.route_date = ? AND r.status = 'APPROVED' ORDER BY s.stop_sequence`).all(D);
  const phoneReady = (R, n) => call('/api/driver/phone-ready', { token: Y.token, body: { for_date: D, verdict: 'READY', reason_codes: [], sw_controlling: 1,
    cache_complete: 1, storage_persisted: 1, storage_probe: 1, queue_probe: 1, queue_corrupt: 0, identity_ok: 1, route_id: R.id,
    route_version: R.version, local_route_id: R.id, local_route_version: R.version, stop_count_server: n,
    stop_count_local: n, truck_matches: 1, unsent_events: 0, dead_events: 0, route_ready: 1, route_on_server: 'ROUTE' } });

  setClock(at(-1, '18:00'));
  s = await stage('CUSTOMER TEXTS SENT', { stage: 'CUSTOMER_TEXTS_SENT', head: 'CUSTOMER TEXTS 3 READY', owner: LYLE, action: { label: 'REVIEW', act: 'texts-open' } });
  await oneAnswer('CUSTOMER TEXTS', s.j, s.jt);
  const dayBefore = ((await call('/api/operator/messages-due')).data.due || []).filter((m) => /^DAY_BEFORE/.test(String(m.kind || '')) && m.delivery_date === D);
  eq('three day-before texts, none needing a decision', [dayBefore.length, dayBefore.filter((m) => m.needs_review).length], [3, 0]);
  /* A draft HSF could not time honestly has no suggested text: Lyle writes his own and says the
     window he gave (the messages-due contract for a text that needs review). */
  const recordText = async (m) => {
    const last = String(m.customer_name || '').trim().split(/\s+/).pop();
    const body = m.suggested_text ? { body_text: m.suggested_text }
      : { body_text: 'Hi Mr. ' + last + ', this is Lyle with High School Firewood. We expect to deliver your firewood tomorrow between 9:00 AM and 1:00 PM.',
          range_start_min: 540, range_end_min: 780, range_confirmed: true };
    return call('/api/operator/messages-due', { body: { order_id: m.order_id, type: m.type, ...body,
      route_stop_id: m.route_stop_id || null, idempotency_key: 'oca-db-' + m.type + '-' + m.order_id } });
  };
  for (const m of dayBefore) {
    const rr = await recordText(m);
    ok('setup: Lyle records the day-before text for ' + keyOf(m.order_id), rr.status === 200, rr.data);
  }
  tick(1);

  /* ================================================================== 6b. DRIVER & LYLE TEXTS */
  console.log('\n==== 6b. DRIVER & LYLE TEXTS (owner-review-train-3) ====');
  {
    const jt = await todayOf(LYLE_T), bt = await todayOf(BRAY_T);
    const j = cardOf(jt), b = cardOf(bt);
    eq('driver & Lyle texts: the card is the Saturday, at DRIVER_LYLE_PACKET, for both', [j.date, j.stage, b.date, b.stage], [D, 'DRIVER_LYLE_PACKET', D, 'DRIVER_LYLE_PACKET']);
    /* crew-text-1: the crew text leads the card, by day. */
    eq('  the same concern for both', [j.concern.head, b.concern.head], ['TEXT THE CREW FOR SATURDAY', 'TEXT THE CREW FOR SATURDAY']);
    eq('  Bray\u2019s step with one button; Lyle sees it waiting on Bray and keeps the button (said, never a lock)',
      [b.owner, b.action && b.action.act, b.waiting_on, j.waiting_on, j.action && j.action.act], [BRAY, 'day-packet', null, 'BRAY', 'day-packet']);
    TABLE.push({ label: 'DRIVER & LYLE TEXTS', stage: j.stage, head: j.concern.head, action: b.action.label, owner: WHO[BRAY] });
    const pk = (await call('/api/operator/day-packet?date=' + D)).data;
    eq('  two drafts from the sent routes, both NOT SENT', [pk.status, pk.packets.DRIVER_GROUP.state, pk.packets.LYLE.state], ['CURRENT', 'NOT_SENT', 'NOT_SENT']);
    const crewDraft = pk.packets.DRIVER_GROUP.draft.text;
    ok('  crew-text-1: the crew draft is the schedule: ' + Y.first + '\u2019s barn time, his stops in order, the one closing line',
      new RegExp('^' + Y.first + ': at the barn \\d{1,2}:\\d{2} [AP]M', 'm').test(crewDraft) && /^1\. .+\n2\. .+\n3\. /m.test(crewDraft) &&
        crewDraft.endsWith(CREW_CLOSING) && !/[\u2014\u2013]/.test(crewDraft), crewDraft);
    for (const kind of ['DRIVER_GROUP', 'LYLE']) {
      const sent = await call('/api/operator/day-packet', { body: { action: 'SENT', date: D, kind, fingerprint: pk.packets[kind].draft.fingerprint } });
      ok('setup: Bray records that he sent the ' + kind + ' text', sent.status === 200 && sent.data.recorded === true, sent.data);
    }
    tick(1);
  }

  /* ================================================================== 7. DRIVER PHONES READY */
  console.log('\n==== 7. DRIVER PHONES READY ====');
  s = await stage('DRIVER PHONES READY', { stage: 'DRIVER_PHONES_READY', head: 'DRIVER PHONES 1 NEEDS ATTENTION', owner: LYLE, action: { label: 'OPEN', act: 'cycle-phones' } });
  ok('  naming ' + Y.first + ': no receipt is never READY', new RegExp('^' + Y.first + '’s phone is not ready').test(s.j.concern.says), s.j.concern.says);
  await oneAnswer('DRIVER PHONES', s.j, s.jt);
  let R = route(), STOPS = stopsOf();
  eq('one sent route, ' + Y.first + '’s, with the three deliveries', [R && R.driver_id, STOPS.length], [Y.id, 3]);
  setClock(at(-1, '19:00'));
  r = await phoneReady(R, STOPS.length);
  ok('setup: ' + Y.first + '’s phone reports READY for the sent route', r.status === 200 && r.data.verdict === 'READY', r.data);
  tick(1);

  /* ================================================================== 8. READY FOR TOMORROW */
  console.log('\n==== 8. READY FOR TOMORROW ====');
  s = await stage('READY FOR TOMORROW', { stage: 'READY_FOR_TOMORROW', head: 'SATURDAY READY', owner: LYLE });
  ok('  everything before the day is done', s.j.done.includes('READY_FOR_TOMORROW') && /texts sent · phones ready/.test(s.j.concern.says), s.j.concern);
  await oneAnswer('READY FOR TOMORROW', s.j, s.jt);

  /* Friday 7:30 PM: a fourth order for the sent day. Its repair is worked out at once and WAITS for
     Lyle (a new order never applies by itself). He answers it the way the card says. */
  console.log('\n==== Friday evening: a late order on the sent day, and the repair Lyle answers ====');
  setClock(at(-1, '19:30'));
  await newOrder('ashgrove', 'ZZ Lee Ashgrove', 3);
  await settle();
  const friRepair = repairs().filter((x) => x.trigger_kind === 'ORDER_ADDED' && x.verdict === 'NEEDS_APPROVAL').pop();
  ok('the late order’s repair waits for Lyle (NEEDS_APPROVAL)', !!friRepair, repairs());
  eq('  and TODAY carries one REVIEW REPAIR card for the day', openRepairCard(), 1);
  await stage('ORDERS (the late order)', { stage: 'ORDERS', head: '1 ORDER TO ANSWER', owner: LYLE, action: { label: 'REVIEW', act: 'msg-open' } });
  eq('the late order’s thank-you text', await sendAcks(), 1);
  await settle();
  await stage('ROUTES READY (the late order)', { stage: 'ROUTES_READY', head: '1 DELIVERY ON NO ROUTE', owner: LYLE, action: { label: 'PLAN THE DAY', act: 'go-routes' } });
  /* Lyle answers the repair by sending it, the way the REVIEW REPAIR screen sends it
     (operator.js approveRepair): the repair envelope, back as APPROVE_ALL, source REPAIR, with the
     envelope's own assignments. */
  const env1 = (await call('/api/operator/plan?date=' + D + '&replan=1')).data || {};
  ok('the REVIEW REPAIR screen gets a repair envelope with the late order on it', env1.source === 'REPAIR' && !!env1.plan &&
    (env1.plan.assignments || []).some((a) => (a.stops || []).some((st) => st.order_id === ORD.ashgrove)), { source: env1.source });
  const frozenBefore = stopsOf().map((x) => ({ order_id: x.order_id, planned_arrival_min: x.planned_arrival_min }));
  r = await call('/api/operator/plan', { body: { date: D, action: 'APPROVE_ALL', plan_id: env1.plan_id, server_plan_token: env1.server_plan_token,
    input_hash: env1.input_hash, plan_fingerprint: env1.plan_fingerprint, source: 'REPAIR', idempotency_key: 'oca-review-repair-' + D,
    assignments: (env1.plan && env1.plan.assignments) || [] } });
  ok('Lyle sends the repair: the day goes out again with the late order on it', r.status === 200, r.data && (r.data.error || r.data));
  await settle();
  eq('  the REVIEW REPAIR card is answered', openRepairCard(), 0);
  eq('  and the answered repair no longer holds the day', await reviewHeldOpen(db, D), null);
  R = route(); STOPS = stopsOf();
  eq('  the sent route now carries all four deliveries', [R && R.driver_id, STOPS.length], [Y.id, 4]);
  /* crew-text-1: a stop added after the crew text was sent re-offers it, and the new text is only what changed. */
  {
    const g2 = ((await call('/api/operator/day-packet?date=' + D)).data.packets || {}).DRIVER_GROUP || {};
    eq('the crew text, sent before the late order, is re-offered as only what changed', [g2.state, !!(g2.draft && g2.draft.changes_only)], ['STALE_NEW_PLAN', true]);
    ok('  it is ' + Y.first + '\u2019s block again, with the late stop on it', !!g2.draft && /^Update for Saturday /.test(g2.draft.text) &&
      new RegExp('^' + Y.first + ': at the barn ', 'm').test(g2.draft.text) && /Lee A\./.test(g2.draft.text), g2.draft && g2.draft.text);
  }

  /* DEFECT PROBES. The three stops sent on Thursday had an approved arrival; the day-before text,
     its update rule and the hard-end repair signal all read it (route_stops.planned_arrival_min). */
  const frozenAfter = new Map(stopsOf().map((x) => [x.order_id, x.planned_arrival_min]));
  const lost = frozenBefore.filter((x) => x.planned_arrival_min !== null && frozenAfter.get(x.order_id) === null).map((x) => keyOf(x.order_id));
  eq('sending the REVIEW REPAIR keeps every stop’s approved arrival (none erased to NULL)', lost, []);
  const afterRepair = ((await call('/api/operator/messages-due')).data.due || []).filter((m) => m.delivery_date === D);
  const midnight = afterRepair.filter((m) => m.kind === 'DAY_BEFORE_UPDATE' && (m.changes || []).some((c) => c.what === 'OUTSIDE_SENT_RANGE' && c.to === '12:00 AM'));
  eq('no customer is owed a "your delivery changed" text claiming the arrival is now 12:00 AM',
    midnight.map((m) => keyOf(m.order_id) + ': ' + m.changes.map((c) => c.from + ' -> ' + c.to).join()), []);
  for (const m of afterRepair.filter((x) => x.kind === 'DAY_BEFORE')) {
    const rr = await recordText(m);
    ok('setup: Lyle records the late order’s day-before text' + (m.suggested_text ? '' : ' (his own window: HSF had no time for it)'), rr.status === 200, rr.data);
  }

  /* Friday 8 PM: Y tells Lyle he may have to be done by 11:00 tomorrow, and Lyle records it as a
     hard end. The sent day runs past it, so this is a review trigger: the repair must wait for Lyle. */
  setClock(at(-1, '20:00'));
  r = await call('/api/operator/availability', { body: { date: D, driver_id: Y.id, response: 'YES', must_be_done_by: '11:00' } });
  ok('setup: Lyle records ' + Y.first + '’s "done by 11:00"', r.status === 200 && r.data.must_be_done_by === '11:00', r.data);
  const hoursRun = repairs().filter((x) => x.trigger_kind === 'DRIVER_HOURS_CHANGED').pop();
  eq('a hard end the sent day runs past is a REVIEW REPAIR held for Lyle, not "no change"', hoursRun && hoursRun.verdict, 'NEEDS_APPROVAL');

  /* Friday 8:15 PM: Y's phone saves the smaller truck he has this weekend. The sent loads were built
     on the bigger one: TRUCK_CHANGED, a review trigger. This is the repair Lyle never answers. */
  setClock(at(-1, '20:15'));
  r = await call('/api/driver/truck', { token: Y.token, body: { truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2, evidence_note: 'ZZ fixture: the smaller truck this weekend' } });
  ok('setup: ' + Y.first + '’s phone saves the smaller truck', r.status === 200, r.data);
  const heldRepair = repairs().filter((x) => x.trigger_kind === 'TRUCK_CHANGED').pop();
  eq('the truck change is a REVIEW REPAIR, held for Lyle', heldRepair && heldRepair.verdict, 'NEEDS_APPROVAL');
  ok('  and it holds the day', !!(await reviewHeldOpen(db, D)), repairs());
  await settle();
  eq('  one live REVIEW REPAIR card for the day', openRepairCard(), 1);

  /* ADVERSARIAL: an exact end a person stated gets NO grace, even beside an accepted offer. */
  const hardWin = effectiveWindow(raw.prepare(`SELECT * FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(Y.id, D));
  eq('GRACE: "done by 11:00" binds at exactly 11:00 with zero tolerance',
    [hardWin.basis, hardWin.end, hardWin.tolerance_min, hardWin.end_is_hard], ['DRIVER_HARD', '11:00', 0, true]);
  const held = (await call('/api/operator/plan?date=' + D + '&replan=1')).data || {};
  const yHeld = ((held.plan && held.plan.assignments) || []).find((a) => a.driver_id === Y.id);
  /* The repair's own schedule: the last customer he keeps is left by 11:00, and the rest are left
     for Lyle to decide about rather than squeezed into the offer's extra minutes. */
  const heldStops = (yHeld && yHeld.stops) || [];
  const lastOut = heldStops.length ? heldStops[heldStops.length - 1].planned_departure_min : null;
  ok('  the repair it waits on has him leave his last customer by 11:00 (not 11:' + ACCEPTED_OFFER_TOLERANCE_MIN + '), and leaves the rest for Lyle',
    heldStops.length > 0 && Number.isFinite(Number(lastOut)) && lastOut !== null && Number(lastOut) <= 11 * 60 &&
      ((held.plan && held.plan.unassigned) || []).length === 4 - heldStops.length,
    { kind: held.repair_kind, kept: heldStops.map((x) => [keyOf(x.order_id), x.planned_arrival_min, x.planned_departure_min]),
      left: ((held.plan && held.plan.unassigned) || []).map((u) => keyOf(u.order_id)) });

  /* Friday 8:30 PM: the phone picks up the re-sent route. */
  setClock(at(-1, '20:30'));
  r = await phoneReady(R, STOPS.length);
  ok('setup: ' + Y.first + '’s phone reports READY for the re-sent route (version ' + (R && R.version) + ')', r.status === 200 && r.data.verdict === 'READY', r.data);
  tick(1);

  /* ================================================================== 9. ROUTES COMPLETE */
  console.log('\n==== 9. ROUTES COMPLETE (Saturday) ====');
  /* 7 AM: the REVIEW REPAIR worked out on Friday is still waiting for Lyle, on the day itself. */
  setClock(at(0, '07:00'));
  await todayOf(LYLE_T);
  ok('Saturday 7 AM: the held REVIEW REPAIR still holds the day, and it is a live card', !!(await reviewHeldOpen(db, D)) && openRepairCard() === 1,
    { held: await reviewHeldOpen(db, D), open: openRepairCard() });

  setClock(at(0, '07:10'));
  for (const it of DEPARTURE_ITEMS.filter((x) => !x.optional)) {
    const c = await call('/api/driver/readiness', { token: Y.token, body: { item_key: it.key, state: 'CONFIRMED', route_id: R.id, date: D, write_key: 'oca-chk-' + it.key } });
    if (c.status !== 200) ok('setup: checklist ' + it.key, false, c.data);
  }
  s = await stage('ROUTES COMPLETE, not left yet', { stage: 'ROUTES_COMPLETE', head: 'ROUTES GO OUT TODAY', owner: LYLE, state: 'WAITING' });
  await oneAnswer('ROUTES COMPLETE, the morning of', s.j, s.jt);
  setClock(at(0, '07:40'));
  r = await call('/api/driver/readiness', { token: Y.token, body: { action: 'DEPART', route_id: R.id, date: D, write_key: 'oca-dep-' + R.id } });
  ok('setup: ' + Y.first + ' leaves the barn (the real departure gate)', r.status === 200 && r.data.departed === true, r.data);
  await stage('ROUTES COMPLETE, on the road', { stage: 'ROUTES_COMPLETE', head: 'ON THE ROAD · 0 OF 4 DONE', owner: LYLE, state: 'RUNNING' });
  const PAY = { cedarby: { method: 'CASH', tip_cents: 1500 }, pellham: { method: 'VENMO' }, thornwell: { method: 'UNPAID' }, ashgrove: { method: 'CASH' } };
  let hh = 8;
  for (const st of stopsOf()) {
    setClock(at(0, String(++hh).padStart(2, '0') + ':15'));
    const k = keyOf(st.order_id);
    const p = PAY[k].method === 'UNPAID' ? { method: 'UNPAID' } : { method: PAY[k].method, verified_amount_cents: due(st.order_id), tip_cents: PAY[k].tip_cents || 0 };
    const now = new Date().toISOString();
    const e = await call('/api/driver/events', { token: Y.token, body: { events: [
      { event_id: 'oca_arr_' + k, route_stop_id: st.id, event_type: 'ARRIVED', client_created_at: now, payload: {} },
      { event_id: 'oca_pay_' + k, route_stop_id: st.id, event_type: 'PAYMENT', client_created_at: now, payload: p },
      { event_id: 'oca_done_' + k, route_stop_id: st.id, event_type: 'COMPLETE', client_created_at: now, payload: {} }] } });
    ok('setup: ' + k + ' delivered and paid (' + PAY[k].method + ') from the phone', e.status === 200 && e.data.accepted === 3, e.data);
  }
  await stage('ROUTES COMPLETE, his day not closed', { stage: 'ROUTES_COMPLETE', head: Y.first.toUpperCase() + ' HASN’T CLOSED HIS DAY', owner: LYLE });

  /* R3's case: Pellham calls about a short load. A make-up is owed; Bray opens it. */
  r = await call('/api/operator/back-office', { token: BRAY_T, body: { recovery: { reason: 'ZZ fixture: the load came up short', package: 'FRESHMAN',
    quantity: 1, original_order_id: ORD.pellham, original_date: D, pricing_treatment: 'COMPLIMENTARY' } } });
  ok('setup: a make-up delivery is owed to Pellham (service recovery opened)', r.status === 200 && !!r.data.service_recovery_id, r.data);
  const REC = r.data && r.data.service_recovery_id;
  const recoveryCards = async (jt, bt) => {
    const src = (await backOfficeNeeds(db).catch(() => [])).filter((n) => n.type === 'SERVICE_RECOVERY_DUE' && n.service_recovery_id === REC).length;
    const shown = [...((jt && jt.needs_you) || []), ...((bt && bt.needs_you) || [])]
      .filter((n) => n.type === 'SERVICE_RECOVERY_DUE' && n.service_recovery_id === REC).length;
    return { src, shown };
  };
  {
    const rc = await recoveryCards(await todayOf(LYLE_T), await todayOf(BRAY_T));
    ok('  the concern is a live card while it is owed', rc.src === 1 && rc.shown >= 1, rc);
  }

  setClock(at(0, '12:55'));
  r = await call('/api/driver/day-close', { token: Y.token, body: { route_id: R.id, closed_at: new Date().toISOString(), return_kind: 'BARN',
    return_at: new Date().toISOString(), money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 4, stops_settled: 4, write_key: 'oca-close-' + R.id } });
  ok('setup: ' + Y.first + ' closes his day on the phone', r.status === 200 && r.data.recorded === true, r.data);
  tick(1);

  /* ================================================================== 10. MONEY BACK */
  console.log('\n==== 10. MONEY BACK ====');
  s = await stage('MONEY BACK', { stage: 'MONEY_BACK', head: 'MONEY 2 THINGS TO CLOSE', owner: BRAY, action: { label: 'CLOSE OUT', act: 'day-review' } });
  ok('  cash with a driver and the unchecked Venmo, said as kinds', /cash still with a driver/.test(s.b.concern.says) && /not checked/.test(s.b.concern.says), s.b.concern.says);
  ok('  and Lyle reads "Waiting on Bray"', /^Waiting on Bray: /.test(s.j.concern.says), s.j.concern.says);
  setClock(at(0, '15:00'));
  for (const k of ['cedarby', 'ashgrove', 'pellham']) {
    const v = await call('/api/operator/money-truth', { token: BRAY_T, body: { action: 'VERIFY_PAYMENT', order_id: ORD[k], paid_cents: due(ORD[k]),
      method: PAY[k].method, source: PAY[k].method === 'CASH' ? 'CASH_COUNTED' : 'VENMO_ACCOUNT', reason: 'ZZ fixture: checked in' } });
    ok('setup: Bray checks ' + k + '’s ' + PAY[k].method + ' in (money truth)', v.status === 200, v.data);
  }
  tick(1);

  /* ================================================================== 11. DRIVERS PAID */
  console.log('\n==== 11. DRIVERS PAID ====');
  s = await stage('DRIVERS PAID', { stage: 'DRIVERS_PAID', head: /^PAY 1 DRIVER · \$\d+\.\d{2}$/, owner: BRAY, action: { label: 'PAY ' + Y.first.toUpperCase(), act: 'day-review' } });
  ok('  tips are not in it', /Tips not included/.test(s.b.concern.says), s.b.concern.says);
  setClock(at(0, '18:00'));
  const dm = (await call('/api/operator/day-money?date=' + D, { token: BRAY_T })).data;
  const yLine = dm.drivers.find((x) => x.driver_id === Y.id);
  ok('the pay text is the close-out’s now: the money screen carries none', !!yLine && yLine.pay_text === undefined, yLine && Object.keys(yLine));
  const COMP = yLine && yLine.comp_id;
  r = await call('/api/operator/back-office', { token: BRAY_T, body: { pay: { compensation_id: COMP, method: 'VENMO' } } });
  ok('setup: Bray records ' + Y.first + ' paid', r.status === 200 && r.data.paid === true, r.data);
  const paidRow = raw.prepare(`SELECT paid_at, owed_cents FROM employee_compensation WHERE id = ?`).get(COMP);
  tick(1);

  /* ================================================================== 12. DAY CLOSED */
  console.log('\n==== 12. DAY CLOSED (Saturday evening) ====');
  s = await stage('DAY CLOSED, to confirm', { stage: 'DAY_CLOSED', head: 'CLOSE THE DAY', owner: BRAY, action: { label: 'CLOSE OUT DAY', act: 'day-review' } });
  ok('  naming the balance it closes with', /Thornwell still owes \$\d+\.\d{2}/.test(s.j.concern.says), s.j.concern.says);
  setClock(at(0, '20:00'));
  r = await call('/api/operator/day-review', { body: { date: D } });
  ok('Lyle confirms: the day is closed, naming Thornwell’s balance', r.status === 200 && r.data.settled === true &&
    (r.data.closing_with || []).some((c) => /Thornwell/.test(c.name)), r.data);
  const settledAt = (await daySettlement(db, D)).completed_at;
  {
    const pinned = cardOf(await todayOf(LYLE_T, '?focus=' + D));
    eq('the pinned card: DAY CLOSED, terminal, all thirteen done, no action', [pinned && pinned.stage, pinned && pinned.terminal, pinned && pinned.done.length, pinned && pinned.action],
      ['DAY_CLOSED', true, 13, null]);
    TABLE.push({ label: 'DAY CLOSED, confirmed', stage: pinned && pinned.stage, head: pinned && pinned.concern.head, action: '(none, terminal)', owner: 'Lyle (nothing to do)' });
  }

  /* Saturday 8:30 PM, the day closed half an hour ago: nothing about it may still be a live card. */
  console.log('\n==== Saturday 8:30 PM, just after the close ====');
  setClock(at(0, '20:30'));
  {
    const jt = await todayOf(LYLE_T), bt = await todayOf(BRAY_T);
    ok('R1 Saturday evening: the unpinned focus has moved off the closed day', ![cardOf(jt), cardOf(bt)].some((c) => c && c.date === D),
      [cardOf(jt) && cardOf(jt).date, cardOf(bt) && cardOf(bt).date]);
    const live = [...(jt.needs_you || []), ...(bt.needs_you || [])].filter((n) => n.type === 'OBLIGATION_ROUTE_REPAIR_NEEDS_APPROVAL');
    eq('R6 Saturday evening: the held REVIEW REPAIR is not a live card after DAY CLOSED (obligation, TODAY cards)', [openRepairCard(), live.length], [0, 0]);
    const promise = [...(jt.needs_you || []), ...(bt.needs_you || [])].filter((n) => ['CUSTOMER_MESSAGE_DAY_BEFORE', 'CUSTOMER_MESSAGE_UPDATE', 'PROMISE_AT_RISK'].includes(n.type) &&
      (Object.values(ORD).includes(n.order_id) || n.delivery_date === D));
    eq('R5 Saturday evening: no promise card for a delivered order', promise.map((n) => n.type), []);
  }

  /* ================================================================== THE NINE DAYS AFTER */
  console.log('\n==== nine days after: TODAY, obligations and the cycle, every day, and every resurrection tried ====');
  /* Sunday: the concern is settled with the customer (a person's word, with a name). */
  setClock(at(1, '09:00'));
  r = await call('/api/operator/back-office', { token: BRAY_T, body: { recovery_action: { id: REC, action: 'RESOLVE', resolution: 'RESOLVED_WITH_CUSTOMER', note: 'ZZ fixture: credited' } } });
  ok('setup: Bray settles Pellham’s case with the customer', r.status === 200 && r.data.resolved === true, r.data);

  const orderIds = Object.values(ORD);
  const xRows = () => raw.prepare(`SELECT COUNT(*) AS n FROM driver_outreach WHERE driver_id = ? AND delivery_date = ?`).get(X.id, D).n;
  const xRowsAtClose = xRows();
  const bad = { R1: [], R2: [], R3: [], R4: [], R5: [], R6: [] };
  const PROMISE_TYPES = new Set(['CUSTOMER_MESSAGE_DAY_BEFORE', 'CUSTOMER_MESSAGE_UPDATE', 'PROMISE_AT_RISK', 'CUSTOMER_TIMES_WAITING']);
  const attempts = [];
  const attempt = (k, what, res) => attempts.push({ day: k, what, status: res && res.status,
    says: res && res.data && res.data.error ? (res.data.error.code || res.data.error.message) : null });
  for (let k = 1; k <= 9; k++) {
    setClock(at(k, '09:00'));
    const today = addDays(D, k);

    /* ---- the pokes ---- */
    if (k === 1) {
      /* R4: a group round for the gone Saturday, and one pushed through the "unusual day" override. */
      attempt(k, 'group round for D', await call('/api/operator/availability', { body: { date: D, scope: 'ALL' } }));
      attempt(k, 'group round for D, override', await call('/api/operator/availability', { body: { date: D, scope: 'ALL', confirm_unusual_day: true } }));
      /* R2: pay swept and work derived again. */
      attempt(k, 'sweep unpaid', await call('/api/operator/back-office', { token: BRAY_T, body: { sweep_unpaid: true } }));
      attempt(k, 'derive work again', await call('/api/operator/back-office', { token: BRAY_T, body: { derive_work: R.id } }));
    }
    if (k === 2) {
      /* R4: the staffing answer forced for the gone day, and Bray's outreach cards re-synced. */
      await refreshStaffing(db, ENV, { throttle: false, include: [D], force: [D] });
      await syncOutreachObligations(db, D, {});
      let refused = null;
      /* The group text for D leaves out a driver who said NO: asking again cannot reach him. */
      raw.prepare(`UPDATE drivers SET preferred_group = 1 WHERE id IN (?, ?)`).run(DRV.arlo.id, DRV.bree.id);
      try { await recordOutreach(db, { date: D, action: 'group_sent', scope: 'TEAM' }); } catch (e) { refused = e.code; }
      const askedNo = raw.prepare(`SELECT COUNT(*) AS n FROM driver_outreach WHERE driver_id = ? AND delivery_date = ? AND state = 'SENT' AND reason = 'GROUP_TEAM'`).get(X.id, D).n;
      attempts.push({ day: k, what: 'work offer to the NO driver for D', says: refused, asked_no: askedNo });
      /* R2: the driver's close replayed from the phone's queue. */
      attempt(k, 'day-close replayed', await call('/api/driver/day-close', { token: Y.token, body: { route_id: R.id, closed_at: at(0, '12:55'),
        return_kind: 'BARN', return_at: at(0, '12:55'), money_handoff: 'DONE', property_handoff: 'DONE', stops_total: 4, stops_settled: 4, write_key: 'oca-close-' + R.id } }));
    }
    if (k === 3) {
      /* R3: the settled case pushed back on the list, settled again, and a make-up order raised on it. */
      attempt(k, 'unschedule a settled case', await call('/api/operator/back-office', { token: BRAY_T, body: { recovery_action: { id: REC, action: 'UNSCHEDULE' } } }));
      attempt(k, 'resolve it again', await call('/api/operator/back-office', { token: BRAY_T, body: { recovery_action: { id: REC, action: 'RESOLVE', resolution: 'NO_ACTION_NEEDED' } } }));
      attempt(k, 'make-up order for a settled case', await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'oca-makeup',
        service_recovery_id: REC, requested_date: addDays(D, 14), items: [{ package: 'FRESHMAN', quantity: 1 }] } }));
      /* R2: Bray taps PAY again. */
      attempt(k, 'pay again', await call('/api/operator/back-office', { token: BRAY_T, body: { pay: { compensation_id: COMP, method: 'VENMO' } } }));
    }
    if (k === 4) {
      /* R5: a delivered order's window corrected after the fact, and the gone day re-planned. */
      attempt(k, 'correct a delivered order’s window', await call('/api/operator/orders/' + ORD.cedarby, { method: 'PATCH',
        body: { time_window: '1:00pm-3:00pm', correction_reason: 'ZZ fixture: customer said afternoon' } }));
      attempt(k, 'replan the gone day', await call('/api/operator/plan?date=' + D + '&replan=1'));
    }
    if (k === 5) {
      /* R6: a late hours change for the gone Saturday sets off the automatic repair path. */
      attempt(k, 'late hours change for D', await call('/api/operator/availability', { body: { date: D, driver_id: Y.id, response: 'YES', must_be_done_by: '10:00' } }));
    }
    if (k === 6) {
      /* R1: the close confirmed again. */
      attempt(k, 'confirm the closed day again', await call('/api/operator/day-review', { body: { date: D } }));
    }

    /* ---- the day's loads ---- */
    const jt = await todayOf(LYLE_T), bt = await todayOf(BRAY_T);
    await deriveObligations(db, {});
    const pinned = cardOf(await todayOf(LYLE_T, '?focus=' + D));
    const direct = dayCycle(await loadDayFacts(db, D, { today }), { viewer: BRAY, today });
    const cards = [...(jt.needs_you || []), ...(bt.needs_you || [])];

    /* R1 */
    const st = await daySettlement(db, D);
    const openReview = raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type = 'DAY_REVIEW' AND entity_id = ? AND completed_at IS NULL`).get(D).n;
    const focusIsD = [cardOf(jt), cardOf(bt)].some((c) => c && c.date === D);
    if (!pinned || pinned.stage !== 'DAY_CLOSED' || !pinned.terminal || pinned.action || direct.stage !== 'DAY_CLOSED' || !direct.terminal ||
        openReview || !st || st.completed_at !== settledAt || focusIsD) {
      bad.R1.push({ k, pinned: pinned && pinned.stage, direct: direct.stage, openReview, focusIsD });
    }
    /* R2 */
    const m = await dayMoney(db, D);
    const comps = raw.prepare(`SELECT id, status, payment_status, paid_cents, paid_at, owed_cents FROM employee_compensation
      WHERE driver_id = ? AND work_date = ? AND status != 'VOID'`).all(Y.id, D);
    const owedCard = cards.filter((n) => n.type === 'EMPLOYEE_OWED').length +
      (await backOfficeNeeds(db).catch(() => [])).filter((n) => n.type === 'EMPLOYEE_OWED').length;
    const yl = m.drivers.find((x) => x.driver_id === Y.id);
    if (m.drivers.length !== 1 || !yl || yl.pay_state !== 'PAID' || comps.length !== 1 || comps[0].payment_status !== 'PAID' || comps[0].paid_cents !== comps[0].owed_cents ||
        comps[0].paid_at !== paidRow.paid_at || comps[0].owed_cents !== paidRow.owed_cents || owedCard ||
        yl.paid_method !== 'VENMO' || !(m.closeout && m.closeout.drivers_paid === true)) {
      bad.R2.push({ k, drivers: m.drivers.map((x) => [x.first_name, x.pay_state]), comps, owedCard, method: yl && yl.paid_method });
    }
    /* R3 */
    const rc = await recoveryCards(jt, bt);
    const recRow = raw.prepare(`SELECT status, resolution FROM service_recovery WHERE id = ?`).get(REC);
    if (rc.src || rc.shown || recRow.status !== 'FULFILLED' || recRow.resolution !== 'RESOLVED_WITH_CUSTOMER') bad.R3.push({ k, rc, recRow });
    /* R4 */
    const xAv = raw.prepare(`SELECT response FROM driver_availability WHERE driver_id = ? AND delivery_date = ?`).get(X.id, D);
    const xLive = raw.prepare(`SELECT COUNT(*) AS n FROM driver_outreach WHERE driver_id = ? AND delivery_date = ? AND state IN ('COPIED','SENT')`).get(X.id, D).n;
    const outreachCard = raw.prepare(`SELECT COUNT(*) AS n FROM operator_obligations WHERE type IN ('DRIVER_OUTREACH', 'DAY_STAFFING') AND entity_id = ? AND completed_at IS NULL`).get(D).n;
    const S = await storedStaffing(db, D);
    const counted = !S.decision || (S.decision.ask || []).some((a) => a.driver_id === X.id) ||
      Object.keys(S.decision.crew_work || {}).includes(X.id) || Number(S.decision.confirmed) !== 1;
    if (!xAv || xAv.response !== 'NO' || xLive || xRows() !== xRowsAtClose || outreachCard || counted) {
      bad.R4.push({ k, xAv, xLive, rows: xRows(), outreachCard, counted });
    }
    /* R5 */
    const md = await customerMessagesDue(db).catch(() => null);
    const owedTexts = (md || []).filter((x) => orderIds.includes(x.order_id) && /^(DAY_BEFORE|ACKNOWLEDGMENT)/.test(String(x.kind)));
    const promiseCards = cards.filter((n) => (PROMISE_TYPES.has(n.type) || /ETA/.test(String(n.type))) &&
      (orderIds.includes(n.order_id) || n.delivery_date === D));
    if (md === null || owedTexts.length || promiseCards.length) {
      bad.R5.push({ k, owedTexts: owedTexts.map((x) => x.kind + ':' + keyOf(x.order_id)), promiseCards: promiseCards.map((n) => n.type) });
    }
    /* R6 */
    const liveRepair = cards.filter((n) => n.type === 'OBLIGATION_ROUTE_REPAIR_NEEDS_APPROVAL');
    const answeredStill = raw.prepare(`SELECT COUNT(*) AS n FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED' AND created_at > ?`)
      .get(D, (friRepair && (friRepair.finished_at || friRepair.started_at)) || '9999').n;
    if (openRepairCard() || liveRepair.length || !answeredStill) bad.R6.push({ k, open: openRepairCard(), liveRepair: liveRepair.length, answeredStill });
  }
  console.log('attempts: ' + JSON.stringify(attempts));
  const statusOf = (what) => (attempts.find((a) => a.what === what) || {}).status;

  console.log('\n==== the resurrections ====');
  eq('R1 the closed day: nine days of TODAY loads, re-derived obligations and re-run cycles; DAY_CLOSED, terminal, same settlement, focus moved on', bad.R1, []);
  ok('  confirming it again changes nothing', statusOf('confirm the closed day again') === 200 && (await daySettlement(db, D)).completed_at === settledAt,
    attempts.filter((a) => /confirm/.test(a.what)));
  eq('R2 paid compensation: one record, PAID, the same payment, never re-owed, no EMPLOYEE_OWED card, no new pay text', bad.R2, []);
  eq('  the pokes (sweep, derive again, a replayed close, a second PAY) were all answered without harm',
    ['sweep unpaid', 'derive work again', 'day-close replayed', 'pay again'].map(statusOf), [200, 200, 200, 200]);
  eq('R3 the settled customer case never returns as a card, and stays settled', bad.R3, []);
  eq('  unscheduling it, settling it again and a make-up order against it are all refused',
    ['unschedule a settled case', 'make-up order for a settled case', 'resolve it again'].map(statusOf), [400, 400, 400]);
  eq('R4 the NO: never asked again, never pending, never counted, no outreach or staffing card', bad.R4, []);
  eq('  a group round for the gone day is refused, and the override still leaves the NO alone',
    ['group round for D', 'group round for D, override'].map(statusOf), [400, 200]);
  eq('  and the group text for that day never reaches him (he said NO)', (attempts.find((a) => a.what === 'work offer to the NO driver for D') || {}).asked_no, 0);
  eq('R5 old promise windows: no day-before text, update, promise-risk or ETA card for the delivered orders, even after a window correction and a replan', bad.R5, []);
  eq('R6 repairs: the held one never comes back after DAY CLOSED, the answered one stays answered, and a late hours change raises nothing', bad.R6, []);

  /* ================================================================== ADVERSARIAL, PURE */
  console.log('\n==== ADVERSARIAL: grace, and the confirmed driver ====');
  {
    const offerWin = { window_start: '08:00', window_end: '12:15' };
    const w = (row) => effectiveWindow(row, offerWin);
    const f = (x) => [x.basis, x.end, x.tolerance_min];
    eq('an end he STATED exactly at the offer’s end: hard at 12:15, no grace', f(w({ requested_start: '07:30', estimated_end: '12:15', end_basis: 'STATED' })), ['DRIVER_HARD', '12:15', 0]);
    eq('an end he stated inside the tolerance (12:25): hard at 12:25, never 12:30', f(w({ requested_start: '07:30', estimated_end: '12:25', end_basis: 'STATED' })), ['DRIVER_HARD', '12:25', 0]);
    eq('a ticked hard end, no offer: exactly that end', f(effectiveWindow({ requested_start: '07:30', estimated_end: '12:40', end_is_hard: 1 })), ['DRIVER_HARD', '12:40', 0]);
    eq('only the accepted offer gets the tolerance: 12:15 + ' + ACCEPTED_OFFER_TOLERANCE_MIN, f(w({ requested_start: '07:30', estimated_end: '17:00' })), ['ACCEPTED_OFFER', '12:30', ACCEPTED_OFFER_TOLERANCE_MIN]);
    eq('a later stated end beside an accepted offer: the earlier (offer) binds, with its tolerance', f(w({ requested_start: '07:30', estimated_end: '14:00', end_basis: 'STATED' })), ['ACCEPTED_OFFER', '12:30', ACCEPTED_OFFER_TOLERANCE_MIN]);
    eq('an estimate nobody stated binds nothing', ((x) => [x.basis, x.end_is_hard, x.tolerance_min])(effectiveWindow({ requested_start: '08:00', estimated_end: '15:00' })), ['DRIVER_SOFT', false, 0]);
  }
  {
    /* A cheaper plan exists without the confirmed driver. The real decision engine, what it stores,
       and the day card read from the stored row: a question for Lyle, never a swap. */
    const names = { yd: 'ZZ Bree Hollister', zd: 'ZZ Cyrus Vale' };
    const W = (ids, cents, feasible = true) => ({ drivers_used: ids.length, labor_cents: cents, feasible, deferred: feasible ? 0 : 1, violations: 0,
      work_by_driver: Object.fromEntries(ids.map((id) => [id, { deliveries: 1 }])) });
    const cardFor = (dec, viewer) => dayCycle({ date: D, orders: { n: 4, acks_owed: [], unpriced: [], fee_open: [] },
      staffing: staffingFacts({ fresh: true, decision: JSON.parse(JSON.stringify(storedDecision(dec))) }),
      routes: { n: 0, approved: 0, stops: 0 }, texts: { known: true, owed: 0 }, phones: [], closeout: { unfinished: 0 }, money: null, settlement: null },
    { viewer, today: addDays(D, -3) });
    const cheaper = decide({ confirmed: 1, confirmed_ids: ['yd'], accepted_ids: ['yd'], names,
      base: W(['yd'], 30000), options: [{ added: ['zd'], summary: W(['zd'], 20000) }] });
    ok('a cheaper swap on a staffed day: he is kept (never REPLACE), and a keep-or-release question is raised',
      cheaper.mode !== 'REPLACE' && cheaper.state === 'ENOUGH' && !!cheaper.decision_needed && cheaper.decision_needed.kind === 'KEEP_OR_RELEASE',
      { mode: cheaper.mode, state: cheaper.state, dn: cheaper.decision_needed });
    const c1 = cardFor(cheaper, BRAY);
    eq('  the stored answer’s card: KEEP OR RELEASE BREE?, DECIDE, Bray’s (staffing is his), the driver steps not done',
      [c1.stage, c1.concern.head, c1.action && c1.action.label, c1.owner, c1.done.includes('DRIVERS_NEEDED')],
      ['DRIVERS_NEEDED', 'KEEP OR RELEASE BREE?', 'DECIDE', BRAY, false]);
    const infeasible = decide({ confirmed: 1, confirmed_ids: ['yd'], accepted_ids: ['yd'], names, base: W(['yd'], 20000, false),
      options: [{ added: ['zd'], summary: W(['zd'], 25000) }, { added: ['zd'], keep_for: 'zd', summary: W(['yd', 'zd'], 26000, false) }] });
    eq('keeping him is infeasible: still a decision, never a replacement', [infeasible.mode, infeasible.decision_needed && infeasible.decision_needed.why],
      ['KEEP_OR_RELEASE', 'KEEP_NOT_FEASIBLE']);
    const c2 = cardFor(infeasible, BRAY);
    eq('  the card asks; it never says NEED 1 DRIVER / ASK CYRUS', [c2.concern.head, c2.action && c2.action.label, /ASK CYRUS|NEED 1 DRIVER/.test(JSON.stringify(c2))],
      ['KEEP OR RELEASE BREE?', 'DECIDE', false]);
    const b2 = cardFor(infeasible, LYLE);
    eq('  Lyle sees it waiting on Bray, with no button', [b2.action, b2.waiting_on], [null, 'BRAY']);
  }
  {
    /* The real day: once Y accepted, every plan sent kept him, and the first-asked NO never drove. */
    const commits = raw.prepare(`SELECT committed_state_json FROM plan_commits WHERE delivery_date = ? AND status = 'COMMITTED' ORDER BY created_at`).all(D);
    const driversIn = (c) => { try { const j = JSON.parse(c.committed_state_json); return (j.routes || []).map((x) => x.driver_id).filter(Boolean); } catch { return null; } };
    const routeDrivers = raw.prepare(`SELECT DISTINCT driver_id FROM routes WHERE route_date = ? AND status = 'APPROVED'`).all(D).map((x) => x.driver_id);
    ok('on the real day, the confirmed driver was never swapped out: every sent route is his (' + commits.length + ' sends)',
      commits.length >= 2 && JSON.stringify(routeDrivers) === JSON.stringify([Y.id]) && commits.every((c) => { const ids = driversIn(c); return ids && ids.every((id) => id === Y.id); }),
      { routeDrivers, commits: commits.map(driversIn) });
  }

  console.log('\n==== the stage table ====');
  for (const t of TABLE) console.log('  ' + [String(t.stage).padEnd(20), String(t.head).padEnd(34), String(t.action).padEnd(18), t.owner].join(' | ') + '   (' + t.label + ')');
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
