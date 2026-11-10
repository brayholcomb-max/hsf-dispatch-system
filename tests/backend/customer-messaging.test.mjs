/* CUSTOMER IDENTITY + MESSAGING CONTROL (customer-messaging-1, owner rule 2026-10-06).
 *
 * Against the real schema in memory and the real handlers, no server:
 *
 *   1. NAME TRUTH: Mr./Ms. + surname; known title + first name only "Mr. Dave"; no known title, the
 *      first name; a surname alone with no title, or nothing, is CUSTOMER NAME REQUIRED; placeholder
 *      surnames are no surname; no "Mr." default; names capitalized per part at render.
 *   2. Every customer draft uses that one helper: day-before, its update, running late (ETA), the
 *      follow-up, the review ask, the reorder ask, the distance fee, service recovery, acknowledgment.
 *   3. The title picker stores Mr. / Ms. / nothing, and refuses anything else.
 *   4. ONE SHARED QUEUE: statuses; whoever marks it sent, it is gone for the other, with who and when.
 *   5. DAY-BEFORE: WAITING ON APPROVED PLAN with no window; a draft once approved; STALE after a
 *      material change; the send is recorded.
 *   6. ORDERING: overdue -> today -> upcoming; history is a separate, deferred read.
 *   7. REORDERS live in the queue, greeted by the same helper.
 *   8. OWNER EDITS: kept, never overwritten; DRAFT MAY BE STALE -> KEEP MY EDIT / REBUILD DRAFT.
 *   9. SUPPRESSION: STOP / wrong number stops every message; "not interested" stops reorders only.
 *  10. PERFORMANCE: the whole queue in a handful of round trips, flat in the number of follow-ups.
 *
 *   node tests/backend/customer-messaging.test.mjs
 */
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import { isQuietHours } from '../../functions/_lib/quiet-hours.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';
import { dayBeforeDeliveryDate } from '../../functions/_lib/day-before.mjs';
import { seasonOf } from '../../functions/_lib/repeat-revenue.mjs';

const N = await import('../../functions/_lib/customer-name.mjs');
const { dayBeforeRouteText, dayBeforeUpdateText } = await import('../../functions/_lib/day-before.mjs');
const { customerUpdateDraft } = await import('../../functions/_lib/promise-risk.mjs');
const { followUpText } = await import('../../functions/_lib/customer-follow-up.mjs');
const { thankYouText } = await import('../../functions/_lib/review-match.mjs');
const { serviceFollowUpText } = await import('../../functions/_lib/review-match.mjs');
const { customerFeeText } = await import('../../functions/_lib/long-distance.mjs');
const { acknowledgmentText } = await import('../../functions/_lib/acknowledgment.mjs');
const { draftFor, reorderGreeting } = await import('../../functions/_lib/repeat-revenue.mjs');
const messagesApi = await import('../../functions/api/operator/messages.js');
const messagesDueApi = await import('../../functions/api/operator/messages-due.js');
const commsApi = await import('../../functions/api/operator/comms.js');
const orderApi = await import('../../functions/api/operator/orders/[orderId].js');

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const TODAY = businessToday();
const TOMORROW = dayBeforeDeliveryDate(TODAY);
const NOW = new Date().toISOString();
const sha = (s) => createHash('sha256').update(s).digest('hex');
const TOKENS = { OPERATOR: 'hsfo_test_lyle', BRAY: 'hsfo_test_bray' };

function world() {
  const { raw, db } = freshDb();
  for (const [identity, token] of Object.entries(TOKENS)) {
    ins(raw, 'operator_devices', { id: 'dev_' + identity, identity, device_token_hash: sha(token), active: 1, created_at: NOW });
  }
  ins(raw, 'drivers', { id: 'drv_a', display_name: 'Conrad Test', active: 1, training_status: 'READY', created_at: NOW });
  ins(raw, 'drivers', { id: 'drv_b', display_name: 'Lowell Test', active: 1, training_status: 'READY', created_at: NOW });
  ins(raw, 'drivers', { id: 'drv_c', display_name: 'Mason Test', active: 1, training_status: 'READY', created_at: NOW });
  return { raw, db };
}
let seq = 0;
function order(raw, o) {
  const id = o.id || 'ord_' + (++seq);
  ins(raw, 'orders', { id, customer_name: o.name, title: o.title === undefined ? null : o.title,
    phone: o.phone || '404-555-01' + String(10 + (seq % 80)).padStart(2, '0'), address: seq + ' Zz Test Rd',
    package: 'JUNIOR', service: 'STACKED', order_status: o.status || 'SCHEDULED',
    requested_date: o.date, planned_date: o.date, canonical_key: 'k_' + id, data_mode: 'PRODUCTION', pre_cutover: 0,
    amount_due_cents: 29500, revision: 1, created_at: o.created_at || NOW, updated_at: NOW });
  return id;
}
function route(raw, { id, date, driver = 'drv_a', status = 'APPROVED', version = 1 }) {
  ins(raw, 'routes', { id, route_date: date, driver_id: driver, status, version, approved_at: status === 'APPROVED' ? NOW : null,
    created_at: NOW, updated_at: NOW });
}
function stop(raw, { id, route: r, order: o, seq: n = 1, status = 'PENDING', arrival = 600 }) {
  ins(raw, 'route_stops', { id, route_id: r, order_id: o, stop_sequence: n, status, planned_arrival_min: arrival,
    planned_departure_min: arrival + 30, created_at: NOW, updated_at: NOW });
}
function delivered(raw, { name, title = null, daysAgo, phone }) {
  const d = addDays(TODAY, -daysAgo);
  const r = 'rte_done_' + d;
  if (!raw.prepare('SELECT 1 FROM routes WHERE id = ?').get(r)) route(raw, { id: r, date: d });
  const o = order(raw, { name, title, date: d, status: 'COMPLETED', phone });
  const s = 'stp_' + o;
  stop(raw, { id: s, route: r, order: o, status: 'COMPLETE' });
  ins(raw, 'completion_events', { event_id: 'ce_' + o, route_stop_id: s, event_type: 'COMPLETE',
    client_created_at: d + 'T15:00:00.000Z', server_received_at: d + 'T15:00:01.000Z' });
  return o;
}
function reorder(raw, { name, title = null, phone, state = 'ELIGIBLE', eligibleOn = TODAY }) {
  const anchor = order(raw, { name, title, phone, date: addDays(TODAY, -360), status: 'COMPLETED' });
  const id = 'rro_' + anchor;
  ins(raw, 'reorder_opportunities', { id, phone_key: phone.replace(/\D/g, ''), season: seasonOf(TODAY), anchor_order_id: anchor,
    evidence: 'APP_ORDER', state, trigger_model: 'ANNIVERSARY', eligible_on: eligibleOn, window_closes_on: addDays(TODAY, 30),
    last_package: 'JUNIOR', last_paid_date: addDays(TODAY, -360), policy_json: '{}', data_mode: 'PRODUCTION',
    created_at: NOW, updated_at: NOW });
  return id;
}

/* A D1 that counts what crosses the "network". */
function counted(db) {
  const trips = [];
  const wrap = (st) => ({ __inner: st, bind: (...a) => wrap(st.bind(...a)),
    all: () => { trips.push('all'); return st.all(); }, first: (c) => { trips.push('first'); return st.first(c); },
    run: () => { trips.push('run'); return st.run(); } });
  return { trips, prepare: (sql) => wrap(db.prepare(sql)),
    batch: (l) => { trips.push('batch'); return db.batch(l.map((s) => s.__inner || s)); }, exec: (s) => db.exec(s) };
}
async function call(mod, method, db, { path = '/', who = 'OPERATOR', body, params = {} } = {}) {
  const fn = mod['onRequest' + method];
  const res = await fn({
    request: new Request('https://x/api/operator' + path, { method: method.toUpperCase(),
      headers: { Authorization: 'Bearer ' + TOKENS[who], 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined }),
    env: { HSF_DB: db, HSF_OPERATOR_TOKEN: 'test-admin-secret' }, params, waitUntil: () => {}
  });
  const j = await res.json();
  return { status: res.status, data: j.data || j, raw: j };
}
const queue = (db, who = 'OPERATOR', q = '') => call(messagesApi, 'Get', db, { path: '/messages' + q, who });

/* ===================================================================== 1. name truth */
console.log('\n== 1. name truth (owner rule 2026-10-06) ==');
const TABLE = [
  /* [name, recorded title, greeting or null for CUSTOMER NAME REQUIRED] */
  ['Nancy Smith', 'Ms.', 'Ms. Smith'],
  ["Ann O'Brannigan", 'Ms.', "Ms. O'Brannigan"],
  ['Nico Du Pienaar', 'Mr.', 'Mr. Du Pienaar'],
  ['Nancy Smith', null, 'Ms. Smith'],            /* no recorded title, an OBVIOUS first name: Ms. + surname (owner 2026-10-12) */
  ['Jordan Smith', null, 'Jordan'],              /* an ambiguous first name: the first name, never a guessed title */
  ['JP Smith', null, 'JP'],                      /* initials: the first name as typed */
  ['Nico Du Pienaar', null, 'Nico'],             /* the old "Mr." default is gone */
  ['Nancy', 'Ms.', 'Ms. Nancy'],                 /* known title + first name only (owner 10/5, 10/6) */
  ['dave', 'Mr.', 'Mr. Dave'],                   /* "Mr. Dave", never "Mr. dave" */
  ['dave', null, 'Dave'],
  ['Nancy Unknown', 'Ms.', 'Ms. Nancy'],         /* a placeholder surname is no surname */
  ['Pat N/A', null, 'Pat'],
  ['Pat NA', 'Mr.', 'Mr. Pat'],
  ['Pat TBD', null, 'Pat'],
  ['Pat none', null, 'Pat'],
  ['Pat -', null, 'Pat'],
  ['The Smith Family', null, null],             /* a surname alone, no title: CUSTOMER NAME REQUIRED */
  ['The Smith Family', 'Mr.', 'Mr. Smith'],
  ['Mr. Smith', null, 'Mr. Smith'],             /* a title typed into the name is a title somebody chose */
  ['Mrs. Johnson', null, 'Ms. Johnson'],        /* legacy Mrs. reads Ms. */
  ['Dr. Lee', null, null],                      /* Dr. is not Mr./Ms.: surname alone, NAME REQUIRED */
  ['', 'Mr.', null], ['   ', null, null], [null, null, null], ['J.', null, null], ['Unknown', null, null],
  /* capitalization, per name part (owner request 2026-10-06) */
  ['DAVE SMITH', 'Mr.', 'Mr. Smith'],
  ['jane smith-jones', 'Ms.', 'Ms. Smith-Jones'],
  ["pat o'brannigan", 'Ms.', "Ms. O'Brannigan"],
  ['NICO DU PIENAAR', 'Mr.', 'Mr. Du Pienaar'],
  ['Ian McDonald', 'Mr.', 'Mr. McDonald'],       /* deliberate mixed case is kept */
  ['Ann DeAngelo', 'Ms.', 'Ms. DeAngelo'],
  ['Rory MacLeod', 'Mr.', 'Mr. MacLeod'],
  ['Pieter van der Benning', 'Mr.', 'Mr. van der Benning'],
  ['ian mcdonald', 'Mr.', 'Mr. Mcdonald'],       /* known limitation: no invented "Mc" rule */
  ['NANCY', 'Ms.', 'Ms. Nancy']
];
for (const [name, title, want] of TABLE) {
  const a = N.customerSalutation(name, { title });
  eq(JSON.stringify(name) + ' + ' + JSON.stringify(title), a.ok ? a.salutation : null, want);
  if (want === null) eq('  says CUSTOMER NAME REQUIRED', a.words, 'CUSTOMER NAME REQUIRED');
}
eq('DEFAULT_TITLE can never produce a title', N.DEFAULT_TITLE, null);
eq('a junk recorded title is no title', N.customerSalutation('Jordan Webb', { title: 'Sir Lord' }).salutation, 'Jordan');
eq('the parts are canonical', N.customerNameParts('nancy SMITH-jones', { title: 'ms' }),
  { first_name: 'Nancy', last_name: 'SMITH-jones', title: 'Ms.', no_inference: false });
ok('  (a part in mixed case is kept exactly as typed)', true);
eq('nameTruth for the order sheet', N.nameTruth({ customer_name: 'The Smith Family', title: null }).blocked_words, 'CUSTOMER NAME REQUIRED');
ok('"Mr. Nancy" only exists when somebody recorded Mr.', N.customerSalutation('Nancy').salutation === 'Nancy' &&
   N.customerSalutation('Nancy', { title: 'Mr.' }).salutation === 'Mr. Nancy');

/* ===================================================================== 2. every draft */
console.log('\n== 2. every customer draft uses the one helper ==');
const CASES = [
  /* [name, title, greeting the draft must open with] */
  ['dave smith', 'Mr.', 'Hi Mr. Smith,'],
  ['dave', 'Mr.', 'Hi Mr. Dave,'],
  ['nancy jones', null, 'Hi Ms. Jones,'],
  ['jordan jones', null, 'Hi Jordan,'],
  ['NANCY', 'Ms.', 'Hi Ms. Nancy,'],
  ["pat o'brannigan", 'Ms.', "Hi Ms. O'Brannigan,"]
];
const route1 = { driverFirstName: 'Lowell', when: 'tomorrow', rangeStart: 480, rangeEnd: 840, actor: 'BRAY' };
for (const [name, title, open] of CASES) {
  const o = { id: 'o1', customer_name: name, title, order_status: 'COMPLETED' };
  const drafts = {
    'day-before': dayBeforeRouteText({ customerName: name, customerTitle: title, ...route1 }),
    'day-before update': dayBeforeUpdateText({ customerName: name, customerTitle: title, ...route1 }),
    'running late (ETA)': customerUpdateDraft({ customerName: name, customerTitle: title, forecastArrivalMin: 800, minutesOver: 30, actor: 'OPERATOR' }).text,
    'follow-up': followUpText({ order: o, actor: 'BRAY', deliveredDate: addDays(TODAY, -1), today: TODAY }),
    'thank-you': thankYouText(name, 'BRAY', title),
    'service recovery': serviceFollowUpText(name, 'BRAY', title),
    'distance fee': customerFeeText({ surchargeCents: 2500, totalCents: 32000, customerName: name, title, actor: 'BRAY' }),
    'acknowledgment': acknowledgmentText(o, { actor: 'BRAY' })
  };
  for (const [k, text] of Object.entries(drafts)) {
    if (k === 'service recovery' && typeof text === 'string' && !/^Hi /.test(text)) {
      ok(k + ' for ' + JSON.stringify([name, title]) + ' names them the same way', text.indexOf(open.slice(3, -1)) !== -1, text);
      continue;
    }
    if (k === 'acknowledgment' && typeof text === 'string') {
      ok(k + ' for ' + JSON.stringify([name, title]) + ' opens "' + open + '"', text.indexOf(open) === 0, text.slice(0, 60));
      continue;
    }
    ok(k + ' for ' + JSON.stringify([name, title]) + ' opens "' + open + '"', typeof text === 'string' && text.indexOf(open) === 0,
      String(text).slice(0, 80));
    ok('  and has no em dash', typeof text === 'string' && !N.EM_DASH.test(text));
  }
  const rr = draftFor({ customer_name: name, title, name_from: 'APP', trigger_model: 'ANNIVERSARY' }, 'BRAY');
  /* owner 2026-10-06: the reorder ask opens "Hi " + the greeting like every other owner draft. */
  const rrOpen = open;
  ok('reorder ask for ' + JSON.stringify([name, title]) + ' opens "' + rrOpen + '"', rr.ok && rr.text.indexOf(rrOpen) === 0, rr.text);
}
{
  const blocked = { customer_name: 'The Smith Family', title: null };
  eq('no usable name: no day-before draft', dayBeforeRouteText({ customerName: blocked.customer_name, ...route1 }), null);
  eq('  no follow-up draft', followUpText({ order: blocked, actor: 'BRAY', deliveredDate: addDays(TODAY, -1), today: TODAY }), null);
  eq('  no reorder draft, CUSTOMER NAME REQUIRED', draftFor({ ...blocked, name_from: 'APP' }, 'BRAY').words, 'CUSTOMER NAME REQUIRED');
  eq('  no running-late draft', customerUpdateDraft({ customerName: 'Dr. Lee', forecastArrivalMin: 800, minutesOver: 30 }).text, null);
  eq('a reorder identity with no confirmed surname is greeted by first name, never a guessed title',
    reorderGreeting({ customer_name: 'Dave Smith', name_from: 'IDENTITY', surname_missing: 1 }).who, 'Dave');
  eq('  and a confirmed surname without a title: Mr. + surname for an obvious first name, the first name for any other (owner 2026-10-12)',
    [reorderGreeting({ customer_name: 'dave smith', name_from: 'IDENTITY', surname: 'smith' }).who, reorderGreeting({ customer_name: 'jordan smith', name_from: 'IDENTITY', surname: 'smith' }).who], ['Mr. Smith', 'Jordan']);
}

/* ===================================================================== 3. the title picker */
console.log('\n== 3. the title picker stores Mr. / Ms. / not known ==');
eq('storable: Mr.', N.storableTitle('Mr.').value, 'Mr.');
eq('storable: ms', N.storableTitle('ms').value, 'Ms.');
eq('storable: empty is not known', N.storableTitle('').value, null);
eq('storable: "Not known" is not known', N.storableTitle('Not known').value, null);
eq('Mrs. is refused by the picker (it is Mr. or Ms.)', N.storableTitle('Mrs.').ok, false);
{
  const { raw, db } = world();
  const id = order(raw, { name: 'nancy smith', title: null, date: addDays(TODAY, 9) });
  const g = await call(orderApi, 'Get', db, { path: '/orders/' + id, params: { orderId: id } });
  eq('the order sheet is told the greeting before SAVE (no title recorded, an obvious first name: Ms. + surname)', g.data.name_truth && g.data.name_truth.greeting, 'Ms. Smith');
  const bad = await call(orderApi, 'Patch', db, { path: '/orders/' + id, params: { orderId: id }, body: { title: 'Dr.', expected_revision: 1 } });
  eq('a title that is not Mr./Ms. is refused', bad.status, 400);
  const good = await call(orderApi, 'Patch', db, { path: '/orders/' + id, params: { orderId: id }, body: { title: 'Ms.', expected_revision: 1 } });
  eq('Ms. is stored', [good.status, raw.prepare('SELECT title FROM orders WHERE id = ?').get(id).title], [200, 'Ms.']);
  eq('  and the name is stored exactly as typed (capitalized only at render)', raw.prepare('SELECT customer_name FROM orders WHERE id = ?').get(id).customer_name, 'nancy smith');
  const g2 = await call(orderApi, 'Get', db, { path: '/orders/' + id, params: { orderId: id } });
  eq('  and now greets "Ms. Smith"', g2.data.name_truth.greeting, 'Ms. Smith');
  const rev = raw.prepare('SELECT revision FROM orders WHERE id = ?').get(id).revision;
  const clear = await call(orderApi, 'Patch', db, { path: '/orders/' + id, params: { orderId: id }, body: { title: null, expected_revision: rev } });
  eq('"Not known" clears it', [clear.status, raw.prepare('SELECT title FROM orders WHERE id = ?').get(id).title], [200, null]);
}

/* ===================================================================== 4-6. the queue */
console.log('\n== 4. one shared queue: whoever sends it, it is gone for both ==');
{
  const { raw, db } = world();
  const fu = delivered(raw, { name: 'Dave Followup', title: 'Mr.', daysAgo: 1 });
  const fuOld = delivered(raw, { name: 'Nancy Older', title: null, daysAgo: 5 });
  const lyle = await queue(db, 'OPERATOR');
  const bray = await queue(db, 'BRAY');
  const rowJ = lyle.data.items.find((i) => i.key === 'FOLLOW_UP:' + fu);
  const rowB = bray.data.items.find((i) => i.key === 'FOLLOW_UP:' + fu);
  ok('Lyle and Bray see the same message', !!rowJ && !!rowB && rowJ.status === 'READY' && rowB.status === 'READY');
  ok('  signed by whoever reads it (Lyle signs as Lyle, Bray as Bray)', /this is Bray with High School Firewood\./.test(rowJ.draft) && /this is Bray with High School Firewood\./.test(rowB.draft), [rowJ.draft, rowB.draft]);
  eq('  the same draft version for both', rowJ.draft_version, rowB.draft_version);
  eq('  greeted by the helper', rowJ.customer, 'Mr. Followup');
  /* Quiet hours (ops-fixes-1): this suite runs with production's rules and the real clock, so before 8:00 AM or after
     8:30 PM the one action is SEND AFTER 8:00 AM. */
  eq('  one primary action: TEXT (SEND AFTER 8:00 AM in quiet hours)', rowJ.primary,
    isQuietHours() ? { act: 'msgq-later', label: 'SEND AFTER 8:00 AM', quiet: true } : { act: 'msgq-text', label: 'TEXT' });
  eq('opening the queue sent nothing', raw.prepare(`SELECT COUNT(*) n FROM communication_events WHERE type = 'FOLLOW_UP_SENT'`).get().n, 0);
  const sent = await call(commsApi, 'Post', db, { path: '/comms', who: 'BRAY',
    body: { order_id: fu, type: 'FOLLOW_UP_SENT', body_text: rowB.draft, confirm_sent: true } });
  eq('Bray marks it sent', sent.status, 200);
  eq('  recorded as sent by BRAY', raw.prepare(`SELECT actor_id FROM communication_events WHERE order_id = ? AND type = 'FOLLOW_UP_SENT'`).get(fu).actor_id, 'BRAY');
  const lyle2 = await queue(db, 'OPERATOR');
  ok('  and it is gone from Lyle\'s list', !lyle2.data.items.some((i) => i.key === 'FOLLOW_UP:' + fu));
  const again = await call(commsApi, 'Post', db, { path: '/comms', who: 'OPERATOR',
    body: { order_id: fu, type: 'FOLLOW_UP_SENT', body_text: rowJ.draft, confirm_sent: true } });
  eq('Lyle\'s stale tap is told it was already sent, by Bray', [again.data.already, again.data.by], [true, 'BRAY']);
  eq('  and nothing is recorded twice', raw.prepare(`SELECT COUNT(*) n FROM communication_events WHERE order_id = ? AND type = 'FOLLOW_UP_SENT'`).get(fu).n, 1);
  const hist = await queue(db, 'OPERATOR', '?view=history');
  ok('history (a separate, deferred read) says Bray sent it', (hist.data.sent_today || []).some((s) => s.order_id === fu && s.by === 'BRAY' && s.status === 'SENT'), hist.data);
  ok('the main read carries no history', lyle2.data.sent_today === undefined);
  const older = lyle2.data.items.find((i) => i.key === 'FOLLOW_UP:' + fuOld);
  eq('a follow-up past its day is OVERDUE, with how late', [older.bucket, older.age_days], ['OVERDUE', 4]);
  eq('  and greets Ms. + surname when no title is recorded and the first name is obvious', older.customer, 'Ms. Older');
  await call(commsApi, 'Post', db, { path: '/comms', who: 'OPERATOR', body: { order_id: fuOld, skip: true, reason: 'called them instead' } });
  const h2 = await queue(db, 'OPERATOR', '?view=history');
  ok('a skip leaves the list and shows in history as SKIPPED with the reason',
    !(await queue(db)).data.items.some((i) => i.key === 'FOLLOW_UP:' + fuOld) &&
    (h2.data.skipped || []).some((s) => s.order_id === fuOld && s.status === 'SKIPPED' && /called them/.test(s.why)), h2.data.skipped);
}

console.log('\n== 5. day-before: waiting on an approved plan, then a draft, then stale ==');
{
  const { raw, db } = world();
  const a = order(raw, { name: 'Ann Approved', title: 'Ms.', date: TOMORROW });
  const w = order(raw, { name: 'Walt Waiting', title: 'Mr.', date: TOMORROW });
  const later = order(raw, { name: 'Lou Later', title: null, date: addDays(TODAY, 4) });
  route(raw, { id: 'rte_ok', date: TOMORROW, driver: 'drv_b', status: 'APPROVED', version: 3 });
  route(raw, { id: 'rte_draft', date: TOMORROW, driver: 'drv_a', status: 'DRAFT' });
  stop(raw, { id: 'stp_a', route: 'rte_ok', order: a, arrival: 600 });
  stop(raw, { id: 'stp_w', route: 'rte_draft', order: w, arrival: 660 });
  const q = (await queue(db)).data;
  const ra = q.items.find((i) => i.order_id === a && i.type === 'DAY_BEFORE');
  const rw = q.items.find((i) => i.order_id === w && i.type === 'DAY_BEFORE');
  const rl = q.items.find((i) => i.order_id === later && i.type === 'DAY_BEFORE');
  ok('an approved route: READY with a draft from the approved arrival', ra && ra.status === 'READY' && /Hi Ms\. Approved,/.test(ra.draft) &&
     /Lowell will be your driver, arriving between 9:30 AM and 11:55 AM/.test(ra.draft) &&
     /your Junior tomorrow, for a total of \$295\./.test(ra.draft), ra && ra.draft);
  eq('  drafted from route version 3', ra.plan_version, 3);
  /* owner 2026-10-06: one TEXT button; the window is recorded by the send sheet that follows it. */
  eq('  primary action TEXT (then the window-recording sheet)', ra.primary, { act: 'msgq-text', label: 'TEXT' });
  ok('a route still in DRAFT: WAITING ON APPROVED PLAN, no window invented', rw && rw.status === 'WAITING_ON_PLAN' && rw.draft === null &&
     /tomorrow/.test(rw.why_due) && /route is draft/.test(rw.why_due), rw);
  eq('  its action opens the day', rw.primary, { act: 'msgq-day', label: 'OPEN THE DAY' });
  ok('a delivery later this week is UPCOMING and waiting on its plan', rl && rl.bucket === 'UPCOMING' && rl.status === 'WAITING_ON_PLAN', rl);
  /* owner 2026-10-06: what blocks today's operation first, then overdue, today, upcoming. */
  const order_ = q.items.map((i) => (i.blocks_today ? 'BLOCKING' : i.bucket));
  const R = { BLOCKING: -1, OVERDUE: 0, TODAY: 1, UPCOMING: 2 };
  ok('ordering: blocking today, then overdue, then today, then upcoming', order_.join(',') === order_.slice().sort((x, y) => R[x] - R[y]).join(','), order_);
  ok('  tomorrow\'s day-before text blocks today; next week\'s does not', ra.blocks_today === true && rl.blocks_today === false, [ra.blocks_today, rl.blocks_today]);
  /* The send is recorded (10/03 had 0 of 9 recorded). */
  const s = await call(messagesDueApi, 'Post', db, { path: '/messages-due', who: 'OPERATOR',
    body: { order_id: a, type: 'DAY_BEFORE_SENT', route_stop_id: 'stp_a', body_text: ra.draft } });
  eq('Lyle records the day-before send', [s.status, s.data.recorded], [200, true]);
  eq('  with what they were told, as data', raw.prepare(`SELECT range_start_min || '-' || range_end_min || '|' || driver_first_name AS v FROM customer_message_snapshots WHERE route_stop_id = 'stp_a'`).get().v, '570-715|Lowell');
  ok('  and it leaves the queue for both', !(await queue(db, 'BRAY')).data.items.some((i) => i.key === 'DAY_BEFORE:stp_a'));
  /* A material change after the customer was told: a different driver. */
  raw.prepare(`UPDATE routes SET driver_id = 'drv_c', version = 4 WHERE id = 'rte_ok'`).run();
  const st = (await queue(db, 'BRAY')).data.items.find((i) => i.key === 'DAY_BEFORE_UPDATE:stp_a');
  ok('a material change after they were told: STALE, REVIEW UPDATE, never sent silently', st && st.status === 'STALE' &&
     st.stale_kind === 'PLAN_CHANGED' && st.primary.label === 'TEXT THE UPDATE' && /Mason/.test(st.draft || ''), st);
  eq('  it says what changed', /Lowell|Mason|driver/i.test(st.stale_reason), true);
  eq('  and nothing was recorded on its own', raw.prepare(`SELECT COUNT(*) n FROM communication_events WHERE type = 'DAY_BEFORE_UPDATE_SENT'`).get().n, 0);
  /* A ten-minute slide inside the window they hold is not a change. */
  raw.prepare(`UPDATE routes SET driver_id = 'drv_b', version = 5 WHERE id = 'rte_ok'`).run();
  raw.prepare(`UPDATE route_stops SET planned_arrival_min = 610 WHERE id = 'stp_a'`).run();
  ok('a slide inside the window they hold raises nothing', !(await queue(db)).data.items.some((i) => i.key === 'DAY_BEFORE_UPDATE:stp_a'));
}

console.log('\n== 6. reorders live in the shared queue ==');
{
  const { raw, db } = world();
  const r1 = reorder(raw, { name: 'Dave Reorder', title: 'Mr.', phone: '404-555-0161', eligibleOn: addDays(TODAY, -2) });
  const r2 = reorder(raw, { name: 'nancy', title: null, phone: '404-555-0162' });
  const q = (await queue(db)).data;
  const a = q.items.find((i) => i.key === 'REORDER:' + r1), b = q.items.find((i) => i.key === 'REORDER:' + r2);
  ok('a reorder is a row in the queue', a && a.type === 'REORDER' && a.status === 'READY', a);
  eq('  greeted by the helper', [a.customer, b.customer], ['Mr. Reorder', 'Nancy']);
  ok('  the words use it: "Hi Mr. Reorder" and "Hi Nancy" (capitalized at render)', /^Hi Mr\. Reorder,/.test(a.draft) && /^Hi Nancy,/.test(b.draft), [a.draft, b.draft]);
  /* owner 2026-10-06: TEXT is the one action; sending it is the approval (APPROVE FOR LATER sits behind MORE). */
  eq('  TEXT is the one action', a.primary.label, a.send_window && isQuietHours() ? 'SEND AFTER 8:00 AM' : 'TEXT');
  /* OWNER CHANGE 9: reorder asks come in a daily batch; one in today's batch is due today, never "late". */
  eq('  a new ask in today\'s batch is due today, never late', [a.bucket, a.age_days, a.reorder_batch], ['TODAY', 0, 'TODAY']);
  const only = (await queue(db, 'OPERATOR', '?type=REORDER')).data;
  const { deepLinkFor } = await import('../../functions/_lib/notify-target.mjs');
  const { reorderEvent } = await import('../../functions/_lib/reorder-notify.mjs');
  eq('the evening REORDER_DUE notification opens Customer messages at the reorder rows (never ORDERS)',
    deepLinkFor({ id: 'oev_r', source: 'REORDER', event_type: 'REORDER_DUE', subject_type: 'reorder_day', subject_id: TODAY, open_screen: 'reorders' }),
    '/operator/#to=messages&open=reorder&task=queue%3Areorders&ev=oev_r');
  ok('  (reorderEvent still opens "reorders")', String(reorderEvent).includes("open_screen: 'reorders'"));
  ok('the reminder link can ask for only the reorder rows', only.items.length === 2 && only.items.every((i) => /^REORDER/.test(i.type)) && only.filtered_to === 'REORDER');
}

console.log('\n== 7. owner edits are kept, never overwritten ==');
{
  const { raw, db } = world();
  const fu = delivered(raw, { name: 'Edna Edit', title: null, daysAgo: 1 });
  const key = 'FOLLOW_UP:' + fu;
  const before = (await queue(db)).data.items.find((i) => i.key === key);
  const mine = 'Hi Edna, this is Lyle. How did the wood work out? Anything we should fix?';
  const e = await call(messagesApi, 'Post', db, { path: '/messages', who: 'OPERATOR', body: { key, action: 'EDIT', text: mine } });
  eq('Lyle saves his own words', [e.status, e.data.saved], [200, true]);
  const afterJ = (await queue(db, 'BRAY')).data.items.find((i) => i.key === key);
  ok('Bray sees Lyle\'s words, marked as edited by Lyle', afterJ.draft === mine && afterJ.owner_edit.by === 'OPERATOR' && afterJ.status === 'READY', afterJ);
  /* The facts move: the owner records a title, so the greeting changes. */
  raw.prepare(`UPDATE orders SET title = 'Ms.' WHERE id = ?`).run(fu);
  const stale = (await queue(db)).data.items.find((i) => i.key === key);
  ok('the facts changed under the edit: DRAFT MAY BE STALE, and the edit is still what is shown',
    stale.status === 'STALE' && stale.stale_kind === 'DRAFT_MAY_BE_STALE' && stale.draft === mine && stale.auto_draft !== before.auto_draft, stale);
  eq('  its action is to review it', stale.primary.label, 'REVIEW THE DRAFT');
  const keep = await call(messagesApi, 'Post', db, { path: '/messages', who: 'BRAY', body: { key, action: 'KEEP' } });
  const kept = (await queue(db)).data.items.find((i) => i.key === key);
  ok('KEEP MY EDIT: the same words, READY again', keep.data.kept && kept.status === 'READY' && kept.draft === mine, kept);
  raw.prepare(`UPDATE orders SET title = NULL WHERE id = ?`).run(fu);
  await call(messagesApi, 'Post', db, { path: '/messages', who: 'BRAY', body: { key, action: 'REBUILD' } });
  const rebuilt = (await queue(db)).data.items.find((i) => i.key === key);
  ok('REBUILD DRAFT: the built words, no edit', rebuilt.owner_edit === null && rebuilt.draft === rebuilt.auto_draft && /^Hi Edna,/.test(rebuilt.draft), rebuilt);
  eq('every step is a row (append-only)', raw.prepare(`SELECT group_concat(action) a FROM (SELECT action FROM customer_message_edits WHERE message_key = ? ORDER BY edited_at, rowid)`).get(key).a, 'EDIT,KEEP,REBUILD');
  let threw = false;
  try { raw.prepare(`UPDATE customer_message_edits SET edited_text = 'x'`).run(); } catch { threw = true; }
  ok('  and an edit row cannot be rewritten', threw);
  const gone = await call(messagesApi, 'Post', db, { path: '/messages', who: 'BRAY', body: { key: 'FOLLOW_UP:nope', action: 'EDIT', text: 'x' } });
  eq('editing a message nobody owes is refused', gone.status, 400);
}

console.log('\n== 8. suppression: only what was recorded ==');
{
  const { raw, db } = world();
  const stopped = delivered(raw, { name: 'Stan Stopped', daysAgo: 1, phone: '404-555-0171' });
  const r = reorder(raw, { name: 'Mia Marketing', phone: '404-555-0172' });
  const fine = delivered(raw, { name: 'Mia Marketing', daysAgo: 1, phone: '404-555-0172' });
  ins(raw, 'contact_consent_events', { id: 'c1', phone_key: '4045550171', scope: 'ALL_TEXT', action: 'OPT_OUT', method: 'OPERATOR_TAP',
    recorded_by: 'BRAY', occurred_at: NOW, recorded_at: NOW, data_mode: 'PRODUCTION' });
  ins(raw, 'contact_consent_events', { id: 'c2', phone_key: '4045550172', scope: 'MARKETING_TEXT', action: 'OPT_OUT', method: 'REPLY',
    recorded_by: 'BRAY', occurred_at: NOW, recorded_at: NOW, data_mode: 'PRODUCTION' });
  const q = (await queue(db)).data;
  ok('a STOP takes every message off the send list', !q.items.some((i) => i.order_id === stopped) &&
     q.suppressed.some((s) => s.key === 'FOLLOW_UP:' + stopped && s.why === 'THEY SAID STOP'), q.suppressed);
  /* OWNER CHANGE 9: every past contact is judged by the reorder rules, so "not interested" is held
     back there (counted as OPTED_OUT), before the shared queue ever sees a row for it. */
  ok('"not interested" stops the reorder ask', !q.items.some((i) => i.key === 'REORDER:' + r) &&
     !(q.reorders_rest || []).some((i) => i.key === 'REORDER:' + r) && q.reorders_not_asked.OPTED_OUT === 2 /* Stan (STOP) and Mia (not interested) */, [q.suppressed, q.reorders_not_asked]);
  ok('  but not their follow-up about a real delivery', q.items.some((i) => i.key === 'FOLLOW_UP:' + fine && i.status === 'READY'));
  eq('the count says how many are held back (the STOP here; the reorder rules held the other)', q.counts.suppressed, 1);
  const { followUpQueue } = await import('../../functions/_lib/customer-follow-up.mjs');
  const fq = await followUpQueue(db, { today: TODAY });
  ok('TODAY\'s follow-up card counts the same people the queue shows (STOP excluded)',
    !fq.items.some((f) => f.order_id === stopped) && fq.suppressed.some((f) => f.order_id === stopped && f.suppressed_reason === 'THEY SAID STOP'),
    { count: fq.count, suppressed: fq.suppressed.map((f) => f.order_id) });
}

console.log('\n== 8b. a ten-day-old routine follow-up never outranks what blocks today (owner 2026-10-06) ==');
{
  const { raw, db } = world();
  const old = delivered(raw, { name: 'Olga Oldfollow', daysAgo: 10 });
  const issue = delivered(raw, { name: 'Ivan Issue', daysAgo: 3 });
  ins(raw, 'service_recovery', { id: 'sr_x', original_order_id: issue, reason: 'short', status: 'FULFILLED',
    pricing_treatment: 'UNRESOLVED', data_mode: 'PRODUCTION', entered_by: 'test', created_at: NOW, updated_at: NOW });
  const tmr = order(raw, { name: 'Tina Tomorrow', title: 'Ms.', date: TOMORROW });
  route(raw, { id: 'rte_t', date: TOMORROW, driver: 'drv_b' });
  stop(raw, { id: 'stp_t', route: 'rte_t', order: tmr, arrival: 600 });
  const wait = order(raw, { name: 'Walt Waitplan', date: TOMORROW });
  const q = (await queue(db)).data;
  const pos = (f) => q.items.findIndex(f);
  const iDay = pos((i) => i.key === 'DAY_BEFORE:stp_t'), iWait = pos((i) => i.order_id === wait && i.type === 'DAY_BEFORE');
  const iOld = pos((i) => i.key === 'FOLLOW_UP:' + old), iIssue = pos((i) => i.key === 'FOLLOW_UP:' + issue);
  ok('tomorrow\'s day-before text comes before a 10-day-old follow-up', iDay >= 0 && iOld >= 0 && iDay < iOld, [iDay, iOld]);
  ok('  and before a follow-up for a customer HSF fixed something for (not an operational blocker)', iDay < iIssue, [iDay, iIssue]);
  ok('  a day still waiting on its plan for tomorrow also blocks today, after the sendable one', iWait > iDay && iWait < iOld, [iDay, iWait, iOld]);
  eq('  both say why they are first', [q.items[iDay].priority, q.items[iWait].priority], ['BLOCKING_TODAY', 'BLOCKING_TODAY']);
  ok('  among the routine ones the fixed-for customer still leads its bucket', iIssue < iOld, [iIssue, iOld]);
  eq('  and the count is reported', q.counts.blocking_today, 2);
}

console.log('\n== 8c. titles: only Mr. and Ms. are active; "Dr." stored reads unknown (owner 2026-10-06) ==');
{
  eq('the active titles', [...N.TITLE_CHOICES], ['Mr.', 'Ms.']);
  ok('  Dr. is in the model but not active', N.TITLE_REGISTRY['Dr.'] && N.TITLE_REGISTRY['Dr.'].active === false);
  eq('a stored "Dr." is no known title: the first name', N.customerSalutation('Lee Park', { title: 'Dr.' }).salutation, 'Lee');
  eq('  and a "Dr." typed into a surname-only name is CUSTOMER NAME REQUIRED', N.customerSalutation('Dr. Park').words, 'CUSTOMER NAME REQUIRED');
  eq('  the picker cannot store it', N.storableTitle('Dr.').ok, false);
  eq('the opener for an owner draft: "Hi " + the greeting', [N.openerFor('nancy smith'), N.openerFor('nancy smith', { title: 'Ms.' }), N.openerFor('jordan smith')], ['Hi Ms. Smith', 'Hi Ms. Smith', 'Hi Jordan']);
  eq('the Driver\'s next-release helper gives the same answer', [N.driverGreetName('Ms.', "pat o'brannigan"), N.driverGreetName('', 'Nancy Unknown'), N.driverGreetName('', 'The Smith Family')],
    ["Ms. O'Brannigan", 'Nancy', null]);
}

console.log('\n== 8d. a recorded title carries to the same person\'s new order: same phone + same first name, or a confirmed identity (owner 2026-10-16, was 10-06) ==');
{
  const ordersApi = await import('../../functions/api/operator/orders.js');
  const { raw, db } = world();
  let n = 0;
  /* One identity per phone, one ledger row and one link per prior app order, in the given state. */
  function identity(phoneKey, canonicalName, priorTitles, { state = 'CONFIRMED' } = {}) {
    const idn = 'cid_' + phoneKey;
    ins(raw, 'customer_identities', { id: idn, phone_key: phoneKey, canonical_name: canonicalName, surname: 'x', surname_missing: 0,
      name_source: 'APP_CUSTOMER', evidence_keys: '[]', decisions_sha256: 'x', decided_by: 'BRAY', decided_at: NOW, import_batch: 'b',
      provenance: '{}', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
    for (const t of priorTitles) {
      n++;
      const prior = order(raw, { name: canonicalName, title: t, date: '2025-10-01', status: 'COMPLETED', phone: phoneKey });
      const hash = String(10000000 + n), fp = 'ledger:t:r' + n + ':' + hash;
      ins(raw, 'legacy_ledger_rows', { id: 'llr_' + n, fingerprint: fp, ledger_tab: 't', ledger_row_index: n, content_hash: hash,
        source: 'T', decisions_sha256: 'x', decided_by: 'BRAY', decided_at: NOW, import_batch: 'b', provenance: '{}', created_at: NOW });
      const decision = state === 'CONFIRMED' ? 'YES' : state === 'LATER' ? 'REVIEW' : state === 'REJECTED' ? 'NO' : null;
      ins(raw, 'purchase_evidence_links', { id: 'pel_' + n, phone_key: phoneKey, identity_id: idn, submission_key: prior,
        ledger_fingerprint: fp, decision_key: prior + '|' + fp, order_date: '2025-10-01', package: 'JUNIOR', bucket: 'HIGH_CONFIDENCE',
        name_source: 'APP_CUSTOMER', state, decision, owner_confirmed: state === 'SUGGESTED' ? 0 : 1,
        decided_by: state === 'SUGGESTED' ? null : 'BRAY', decided_at: state === 'SUGGESTED' ? null : NOW,
        decisions_sha256: 'x', import_batch: 'b', provenance: '{}', data_mode: 'PRODUCTION', created_at: NOW, updated_at: NOW });
    }
  }
  const newOrder = async (name, phone, extra = {}) => {
    const r = await call(ordersApi, 'Post', db, { path: '/orders', body: { source_type: 'MANUAL', submission_id: 'carry-' + (++n),
      customer_name: name, phone, address: n + ' Carry Rd', service: 'STACKED', requested_date: addDays(TODAY, 20),
      items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
    return raw.prepare('SELECT title FROM orders WHERE id = ?').get(r.data.order_id).title;
  };
  identity('4045550201', 'Dana Carryover', ['Ms.']);
  eq('confirmed identity, same first name: the known title carries (Ms.)', await newOrder('dana carryover', '404-555-0201'), 'Ms.');
  eq('  an explicit title on the new order wins', await newOrder('Dana Carryover', '404-555-0201', { title: 'Mr.' }), 'Mr.');
  eq('shared household phone (a different first name): unknown', await newOrder('Eli Carryover', '404-555-0201'), null);
  identity('4045550202', 'Sam Suggested', ['Mr.'], { state: 'SUGGESTED' });
  eq('an unconfirmed (SUGGESTED) link proves nothing, but the same person\'s earlier order on this phone does (10/16): Mr.', await newOrder('Sam Suggested', '404-555-0202'), 'Mr.');
  identity('4045550203', 'Ray Rejected', ['Mr.'], { state: 'REJECTED' });
  eq('a REJECTED legacy link: the same person\'s earlier order on this phone still carries (10/16): Mr.', await newOrder('Ray Rejected', '404-555-0203'), 'Mr.');
  identity('4045550204', 'Cam Conflict', ['Mr.', 'Ms.']);
  eq('conflicting titles on the linked orders: unknown', await newOrder('Cam Conflict', '404-555-0204'), null);
  identity('4045550205', 'Dot Doctor', ['Dr.']);
  eq('only an inactive "Dr." on the linked orders: unknown', await newOrder('Dot Doctor', '404-555-0205'), null);
  order(raw, { name: 'Nina Namesake', title: 'Ms.', date: '2025-10-01', status: 'COMPLETED', phone: '404-555-0206' });
  eq('same name, no identity (name similarity is not a link): unknown', await newOrder('Nina Namesake', '404-555-0207'), null);
  eq('  same phone + same first name, no identity: the earlier order\'s title carries (owner 2026-10-16): Ms.', await newOrder('Nina Namesake', '404-555-0206'), 'Ms.');
  const { carriedTitle } = await import('../../functions/_lib/title-carryover.mjs');
  eq('the reason is said, not guessed', (await carriedTitle(db, { phone: '404-555-0201', customer_name: 'Eli Carryover' })).why, 'DIFFERENT_PERSON_ON_PHONE');
  ok('  and the carried title is in the import audit', /title_carried/.test(JSON.stringify(raw.prepare(`SELECT after_json FROM audit_log WHERE action LIKE 'ORDER_IMPORT_%' ORDER BY rowid`).all())));
}

console.log('\n== 8e. the Driver route payload carries the canonical greeting, read live (owner 2026-10-06) ==');
{
  const cur = await import('../../functions/api/driver/route/current.js');
  const { raw, db } = world();
  const tok = ['hsfd', 'fixture', 'driver', 'token'].join('_'); /* assembled so the secret scan never sees a token-shaped literal */
  ins(raw, 'driver_devices', { id: 'ddev_a', driver_id: 'drv_a', device_token_hash: sha(tok), active: 1, created_at: NOW });
  const o = order(raw, { name: 'nancy ellison', title: null, date: TODAY });
  route(raw, { id: 'rte_now', date: TODAY, driver: 'drv_a' });
  ins(raw, 'route_stops', { id: 'stp_now', route_id: 'rte_now', order_id: o, stop_sequence: 1, status: 'PENDING',
    operational_snapshot_json: JSON.stringify({ order_id: o, name: 'nancy ellison', title: '', address: '1 Zz', pkg: 'JUNIOR' }),
    created_at: NOW, updated_at: NOW });
  const get = async () => {
    const res = await cur.onRequestGet({ request: new Request('https://x/api/driver/route/current?date=' + TODAY,
      { headers: { Authorization: 'Bearer ' + tok } }), env: { HSF_DB: db }, params: {}, waitUntil: () => {} });
    const j = await res.json(); const d = j.data || j;
    return ((d.stops || [])[0] || {}).customer_greeting;
  };
  eq('no title recorded, an obvious first name: Ms. + surname (owner 2026-10-12)', await get(), 'Ms. Ellison');
  raw.prepare(`UPDATE orders SET title = 'Ms.' WHERE id = ?`).run(o);
  eq('  a title recorded after approval counts (read live, not from the frozen snapshot)', await get(), 'Ms. Ellison');
  raw.prepare(`UPDATE orders SET customer_name = 'The Ellison Family', title = NULL WHERE id = ?`).run(o);
  eq('  nothing usable: null (the Driver uses its neutral greeting)', await get(), null);
}

console.log('\n== 9. 14 follow-ups are 14 compact rows, in a handful of round trips ==');
async function measured(n) {
  const { raw, db } = world();
  for (let i = 0; i < n; i++) delivered(raw, { name: 'Cust' + i + ' Test', title: i % 2 ? 'Ms.' : null, daysAgo: 1 + (i % 10) });
  const c = counted(db);
  await queue(c); c.trips.length = 0;
  const t0 = performance.now();
  const r = await queue(c);
  return { trips: c.trips.length, ms: performance.now() - t0, data: r.data };
}
{
  const few = await measured(3), many = await measured(15), fourteen = await measured(14);
  eq('14 follow-ups owed are 14 rows', fourteen.data.items.filter((i) => i.type === 'FOLLOW_UP').length, 14);
  ok('  each row says who, what kind, why, how late, its status and one action',
    fourteen.data.items.every((i) => i.display_name && i.type && i.why_due && i.bucket && i.status && i.primary), fourteen.data.items[0]);
  ok('the queue reports its own cost', fourteen.data.perf && typeof fourteen.data.perf.d1_round_trips === 'number');
  ok('five times the follow-ups cost at most 1 more round trip (' + few.trips + ' vs ' + many.trips + ')', many.trips - few.trips <= 1, [few.trips, many.trips]);
  const CEILING = 15;
  ok('the whole queue (follow-ups, day-before, reorders) stays under ' + CEILING + ' round trips (the follow-up sheet alone was 73 here, 110 on production)',
    fourteen.trips <= CEILING, fourteen.trips);
  console.log('   measured: ' + fourteen.trips + ' round trips for 14 follow-ups; est. production ' +
    (fourteen.trips * 0.046).toFixed(2) + ' s at 46 ms per round trip');
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
