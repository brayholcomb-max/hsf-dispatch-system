/* LYLE'S SCREEN AND BRAY'S SCREEN, FROM ONE DATABASE (5.0H.72, Phase 2 & 22).
 *
 * The owner drew a line: Lyle runs the customer and delivery side, Bray owns
 * the back office and HSF itself. This proves the line is real — that the same
 * business database, asked by two authenticated identities, answers with two
 * different lists of work.
 *
 * AND IT PROVES THE LINE IS NOT A WALL. Lyle can still read every number in
 * MONEY. What changes is whose TODAY a chore lands on, not who is allowed to
 * look, and there is an assertion below for exactly that.
 *
 * The most important assertion in the file is the one about the badge: hiding a
 * card in the browser would leave Lyle told that nine things needed him while
 * six were on his screen, and a count that disagrees with the list is how a
 * person learns to stop trusting the screen.
 */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b, x) => ok(l + '  got=' + JSON.stringify(a), a === b, x !== undefined ? x : { expected: b });

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const runStamp = 7222 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
/* A DAY THIS RUN OWNS, PROVED EMPTY (rc-opsint-2). The `3800 + 16 * block` Saturday kept two runs
   of this suite apart and nothing else: on the gate's shared database it could be a Saturday
   another suite had already filled. It is now asked of the server first (tests/fixture-day.mjs). */
const [DAY] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10520 });
const stamp = String(runStamp).slice(-6);

console.log('\n== two people, one database ==');
const lyle = await req('/api/operator/enroll', { body: {
  identity: 'OPERATOR', label: 'Lyle test ' + stamp } });
const bray = await req('/api/operator/enroll', { body: {
  identity: 'BRAY', label: 'Bray test ' + stamp } });
eq('Lyle is signed in', lyle.status, 200, lyle.data);
eq('Bray is signed in', bray.status, 200, bray.data);
const LYLE = lyle.data.device_token, BRAY = bray.data.device_token;
ok('and they are different sessions', LYLE && BRAY && LYLE !== BRAY);

console.log('\n== work that only exists for one of them ==');
/* A person to pay, cash in a pocket, and a customer owed a text. One database,
   three different owners. */
const drv = await req('/api/operator/drivers', { body: {
  display_name: 'ZZ Owner Split ' + stamp,
  phone: '(555) 075-' + String(runStamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id;
const w = await req('/api/operator/back-office', { body: { work: {
  driver_id: DRIVER, work_date: DAY, hours: 5 } } });
const c = await req('/api/operator/back-office', { body: { calculate: w.data.work_id } });
eq('somebody is owed money', c.data.owed_display, '80.00', c.data);
const cash = await req('/api/operator/back-office', { body: { custody: {
  amount: '150.00', held_by_kind: 'DRIVER', driver_id: DRIVER } } });
eq('and cash is with a driver', cash.status, 200, cash.data);

const o = await req('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'own-' + stamp,
  customer_name: 'ZZ Owner Customer ' + stamp,
  phone: '(555) 076-' + String(runStamp).slice(-4),
  address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
  requested_date: DAY, expected_home: 'YES',
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 1 }] } });
eq('and a customer is owed an acknowledgement', o.status, 200, o.data);

console.log('\n== what Lyle is asked to do ==');
const jt = await req('/api/operator/today', { token: LYLE });
eq('his screen loads', jt.status, 200);
eq('  and knows who is looking at it', jt.data.viewer_identity, 'OPERATOR');
const jTypes = new Set((jt.data.needs_you || []).map((n) => n.type));
const jAreas = new Set((jt.data.needs_you || []).map((n) => n.area));
/* lyle-texts-1: an unpaid reminder (FINANCIAL_BACK_OFFICE) is shared with Lyle, so a shared item may carry
   another area; everything Lyle owns alone is operations. */
const jOwnAreas = new Set((jt.data.needs_you || []).filter((n) => !n.shared_owners).map((n) => n.area));
ok('  every item on it is operations (or shared with Bray)', [...jOwnAreas].every((a) => a === 'OPERATIONS'),
   [...jAreas]);
ok('  he IS asked to confirm the new order (the confirmation is Lyle’s, owner 2026-10-12; Release B had moved it to Bray)', jTypes.has('CUSTOMER_MESSAGE_ACK'),
   [...jTypes].slice(0, 12));
ok('  he is NOT asked who is owed wages', !jTypes.has('EMPLOYEE_OWED'), [...jTypes]);
ok('  he is NOT asked to chase cash out of a pocket', !jTypes.has('CASH_WITH_DRIVER'),
   [...jTypes]);
ok('  he is NOT asked to verify a Venmo payment',
   !jTypes.has('OBLIGATION_VERIFY_PAYMENT') && !jTypes.has('PROBLEM_PAYMENT_UNVERIFIED'),
   [...jTypes]);
ok('  and he is NOT asked to fix the order sync',
   !jTypes.has('OBLIGATION_SOURCE_STALLED'), [...jTypes]);

console.log('\n== what Bray is asked to do ==');
const bt = await req('/api/operator/today', { token: BRAY });
eq('his screen loads', bt.status, 200);
eq('  and knows who is looking at it', bt.data.viewer_identity, 'BRAY');
const bTypes = new Set((bt.data.needs_you || []).map((n) => n.type));
const bAreas = new Set((bt.data.needs_you || []).map((n) => n.area));
/* A SHARED CARD (a customer who has an issue, day-after-1; reorders) is on both screens by design and is filed under
   one area for the feed; it is not "the other owner's work on this screen". */
const bShared = (bt.data.needs_you || []).filter((n) => (n.shared_owners || []).length);
ok('  everything on it is back office or maintenance (or a card shared with Lyle by design)',
   (bt.data.needs_you || []).every((n) => (n.shared_owners || []).length || n.area === 'FINANCIAL_BACK_OFFICE' || n.area === 'SYSTEM_MAINTENANCE' || n.area === 'ASKS_AND_TEXTS'),
   [...bAreas]);
ok('  he is told somebody is owed wages', bTypes.has('EMPLOYEE_OWED'),
   [...bTypes].slice(0, 12));
ok('  he is told cash is still with a driver', bTypes.has('CASH_WITH_DRIVER'), [...bTypes]);
ok('  and he is NOT asked to confirm the new order (that is Lyle’s)',
   !bTypes.has('CUSTOMER_MESSAGE_ACK'),
   [...bTypes]);
ok('  and no customer text is on Bray’s list (lyle-texts-1: every customer text is Lyle’s)',
   !bTypes.has('CUSTOMER_MESSAGE_DAY_BEFORE') && !bTypes.has('CUSTOMER_MESSAGE_UPDATE'), [...bTypes]);

console.log('\n== nothing disappears; it is reassigned ==');
{
  ok("Lyle is told how much is Bray's", Number(jt.data.other_owner_count) > 0,
     { other: jt.data.other_owner_count, who: jt.data.other_owner });
  eq('  and who that is', jt.data.other_owner, 'BRAY');
  ok("Bray is told how much is Lyle's", Number(bt.data.other_owner_count) > 0,
     { other: bt.data.other_owner_count, who: bt.data.other_owner });
  eq('  and who that is', bt.data.other_owner, 'OPERATOR');
}

console.log('\n== the badge counts the list under it ==');
{
  /* THE ASSERTION THAT MAKES THIS REAL. Hiding cards in a browser leaves the
     count computed over the unfiltered list, so a person is told nine things
     need them and shown six. */
  for (const [name, t] of [['Lyle', jt], ['Bray', bt]]) {
    const shown = (t.data.needs_you || []).length;
    const counted = Number(t.data.action_count);
    ok(name + "'s badge never exceeds what is on his screen plus what is hidden",
       counted <= shown + Number(t.data.needs_more || 0) +
                 Number(t.data.needs_more_approvals || 0) +
                 Number(t.data.needs_more_reminders || 0),
       { shown, counted, hidden: t.data.needs_more });
    const foreign = (t.data.needs_you || []).filter((n) =>
      n.owner && n.owner !== (name === 'Lyle' ? 'OPERATOR' : 'BRAY') && !(n.shared_owners || []).length);
    eq('  and nothing on ' + name + "'s screen belongs to the other one",
       foreign.length, 0, foreign.map((f) => f.type));
  }
}

console.log('\n== this is task ownership, not a locked door ==');
{
  const jm = await req('/api/operator/money', { token: LYLE });
  eq('Lyle can open MONEY', jm.status, 200, jm.data && jm.data.error);
  ok('  and read the numbers in it', !!jm.data.summary, Object.keys(jm.data || {}));
  const jb = await req('/api/operator/back-office', { token: LYLE });
  eq('Lyle can open the back office too', jb.status, 200, jb.data && jb.data.error);
  ok('  and see what is owed', jb.data.people_to_pay !== undefined, Object.keys(jb.data || {}));
  const je = await req('/api/operator/expenses', { token: LYLE });
  eq('and he can read the expenses', je.status, 200);
}

console.log('\n== the break-glass identity still sees everything ==');
{
  const admin = await req('/api/operator/today');
  const aAreas = new Set((admin.data.needs_you || []).map((n) => n.area));
  /* Areas rather than specific types: which individual cards fit above the
     display cap depends on how loaded the database is, and this assertion is
     about filtering, not about the cap. More than one area present means the
     list was never filtered to one owner. */
  ok('the admin token sees more than one owner’s work', aAreas.size > 1, [...aAreas]);
  eq('  and nothing is reported as belonging to somebody else',
     Number(admin.data.other_owner_count), 0);
}

console.log('\n== an unknown card is Lyle’s, not nobody’s ==');
{
  /* A type nobody classified must land on the operations side. The cost of
     that mistake is Lyle seeing one card he could have been spared; the cost of
     the opposite is money nobody is watching. */
  const m = await import('../../functions/_lib/task-ownership.mjs');
  eq('an unmapped type falls to operations', m.areaOf('SOMETHING_NOBODY_MAPPED'),
     'OPERATIONS');
  eq('  owned by Lyle', m.ownerOf({ type: 'SOMETHING_NOBODY_MAPPED' }).owner, 'OPERATOR');
}

console.log('\n== customer texts are Lyle’s (lyle-texts-1), asking drivers is Bray’s; the day card reads the SAME map (operator-release-b-1) ==');
{
  const m = await import('../../functions/_lib/task-ownership.mjs');
  const fs = await import('node:fs');
  /* lyle-texts-1 (owner 2026-11-02): Lyle texts customers and prospects; these were Bray's from 2026-10-11. */
  for (const t of ['CUSTOMER_MESSAGE_UPDATE', 'CUSTOMER_MESSAGE_DAY_BEFORE', 'CUSTOMER_TIMES_WAITING', 'OBLIGATION_DAY_BEFORE',
    'OBLIGATION_CUSTOMER_FOLLOW_UP', 'OBLIGATION_THANK_REVIEWER', 'OBLIGATION_REVIEW_SERVICE_FOLLOW_UP']) {
    eq('  ' + t + ' (a customer text) is Lyle’s', m.ownerOf({ type: t }).owner, 'OPERATOR');
  }
  ok('  an unpaid reminder is on both lists (the text is Lyle’s, the money Bray’s)', m.SHARED_TYPES.has('OBLIGATION_FOLLOW_UP_UNPAID') &&
    m.isMine({ type: 'OBLIGATION_FOLLOW_UP_UNPAID' }, 'OPERATOR') && m.isMine({ type: 'OBLIGATION_FOLLOW_UP_UNPAID' }, 'BRAY'));
  eq('  matching a reviewer to an order stays Bray’s bookkeeping', m.ownerOf({ type: 'OBLIGATION_MATCH_REVIEWER' }).owner, 'BRAY');
  /* operator-release-b-3 (owner 2026-10-12): Lyle sends the order confirmation, which for a far order carries the long-distance fee. */
  for (const t of ['CUSTOMER_MESSAGE_ACK', 'OBLIGATION_ACKNOWLEDGE']) {
    eq('  ' + t + ' (the order confirmation) is Lyle’s', m.ownerOf({ type: t }).owner, 'OPERATOR');
  }
  for (const t of ['OBLIGATION_DAY_STAFFING', 'OBLIGATION_DRIVER_OUTREACH', 'AVAILABILITY_GAP', 'DRIVER_DROPPED_OUT']) {
    eq('  ' + t + ' (asking drivers) is Bray’s', m.ownerOf({ type: t }).owner, 'BRAY');
  }
  eq('  the barn, routes and exceptions stay Lyle’s', JSON.stringify(['OBLIGATION_APPROVE_ROUTE', 'ROUTE_NOT_STARTED', 'PROMISE_AT_RISK', 'OBLIGATION_ROUTE_REPAIR_NEEDS_APPROVAL'].map((t) => m.ownerOf({ type: t }).owner)),
     JSON.stringify(['OPERATOR', 'OPERATOR', 'OPERATOR', 'OPERATOR']));
  const dc = await import('../../functions/_lib/day-cycle.mjs');
  /* ONE MAP: every stage's owner is the owner of the card type that does its work. */
  for (const st of dc.STAGES) eq('  stage ' + st + ' is owned like its card (' + m.STAGE_CARD_TYPE[st] + ')', dc.STAGE_OWNER[st], m.stageOwner(st));
  eq('  the driver stages are Bray’s, the customer texts Lyle’s', JSON.stringify(['DRIVERS_NEEDED', 'DRIVERS_CONTACTED', 'DRIVERS_CONFIRMED', 'CUSTOMER_TEXTS_SENT'].map((x) => dc.STAGE_OWNER[x])), JSON.stringify(['BRAY', 'BRAY', 'BRAY', 'OPERATOR']));
  const src = fs.readFileSync(new URL('../../functions/_lib/day-cycle.mjs', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  ok('  day-cycle keeps no owner table of its own', !/STAGE_OWNER\s*=\s*\{/.test(src) && /stageOwner\(/.test(src));
}

console.log('\n== every card the screen can emit has an owner on purpose ==');
{
  /* THE GAP THIS CATCHES. `areaOf` falls back to OPERATIONS for a type nobody
     classified, which is the safe direction and also a silent one: three
     driver-reported money exceptions were landing on Lyle by default because
     they arrive through the same door as an access problem. A later pass adding
     a card type must decide about it rather than inherit that fallback. */
  const m = await import('../../functions/_lib/task-ownership.mjs');
  const src = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../../functions/api/operator/today.js', import.meta.url), 'utf8'));

  /* Literal types the endpoint emits, plus the two prefixed families it builds
     from database rows. */
  const literal = [...new Set((src.match(/add\([^,]+,\s*'([A-Z_]+)'/g) || [])
    .map((x) => x.replace(/.*'([A-Z_]+)'.*/, '$1')))];
  const obligations = await import('node:fs').then((fs) =>
    [...new Set((fs.readFileSync(new URL('../../functions/_lib/obligations.mjs', import.meta.url), 'utf8')
      .match(/type: '([A-Z_]+)'/g) || []).map((x) => 'OBLIGATION_' + x.replace(/type: '|'/g, '')))]);
  const exceptions = ['ACCESS', 'CANCELLATION', 'ORDER_CHANGED_AFTER_APPROVAL',
    'ORDER_CHANGE_AFFECTS_PLAN', 'PAYMENT_MISMATCH', 'PAYMENT_UNVERIFIED',
    'RELOAD', 'UNPAID'].map((t) => 'PROBLEM_' + t);

  /* The two bare prefixes are the string-concatenation sites themselves
     (`'OBLIGATION_' + o.type`), not card types; the families they build are
     enumerated above. Anything with a newline in it is the regex having caught
     a wrapped argument list rather than a literal. */
  const all = [...new Set(literal.concat(obligations).concat(exceptions))]
    .filter((t) => /^[A-Z][A-Z_]*[A-Z]$/.test(t))
    .filter((t) => t !== 'OBLIGATION' && t !== 'PROBLEM' &&
                   !/_$/.test(t) && t.length > 3);
  const unmapped = all.filter((t) => !m.isMapped(t));
  eq('every type the screen can show was deliberately assigned',
     JSON.stringify(unmapped), '[]', { checked: all.length });

  /* And the money ones are on the right side of the line. */
  for (const t of ['PROBLEM_UNPAID', 'PROBLEM_PAYMENT_MISMATCH',
                   'PROBLEM_PAYMENT_UNVERIFIED', 'OBLIGATION_VERIFY_PAYMENT']) {
    eq('  ' + t + ' is back office', m.areaOf(t), 'FINANCIAL_BACK_OFFICE');
  }
}

console.log('\n== back-office work escalates only when a delivery is at stake ==');
{
  const m = await import('../../functions/_lib/task-ownership.mjs');
  eq('stalled intake is normally Bray’s',
     m.ownerOf({ type: 'OBLIGATION_SOURCE_STALLED' }).owner, 'BRAY');
  eq('  and becomes Lyle’s when it is stopping today',
     m.ownerOf({ type: 'OBLIGATION_SOURCE_STALLED', blocks_today: true }).owner, 'OPERATOR');
  eq('unreconciled money never escalates, however old',
     m.ownerOf({ type: 'OBLIGATION_VERIFY_PAYMENT', severity: 'CRITICAL' }).owner, 'BRAY');
}

console.log('\n== a phone problem goes to whoever can actually fix it ==');
{
  /* 5.0H.72 put every phone problem on Lyle, reasoning that the action they ask
     for is a text message to a teenage driver. That is right about most of the
     list. It is wrong about the ones no text message fixes, and a card Lyle can
     only forward to Bray teaches him to stop reading his own screen. */
  const pr = await import('../../functions/_lib/phone-readiness.mjs');
  const m = await import('../../functions/_lib/task-ownership.mjs');

  eq('a phone that has not downloaded the route is a text Lyle sends',
     pr.ownerForReasons(['ROUTE_NOT_DOWNLOADED']), 'LYLE');
  eq('  so is a phone that cannot start without signal',
     pr.ownerForReasons(['CACHE_INCOMPLETE']), 'LYLE');
  eq('a phone that cannot save anything is nobody\u2019s text message',
     pr.ownerForReasons(['STORAGE_PROBE_FAILED']), 'BRAY');
  eq('  nor is work the server refused',
     pr.ownerForReasons(['DEAD_EVENTS']), 'BRAY');
  eq('  nor is a half-finished app update',
     pr.ownerForReasons(['MIXED_GENERATION']), 'BRAY');

  /* THE WORST COMPLAINT DECIDES, the same way it decides the headline — so the
     card's owner and the card's sentence can never describe different
     problems. DEAD_EVENTS outranks TRUCK_MISMATCH, so this phone is Bray's and
     the sentence is about the refused work. */
  eq('the worst complaint decides the owner, not the first one listed',
     pr.ownerForReasons(['TRUCK_MISMATCH', 'DEAD_EVENTS']), 'BRAY');
  eq('  and a driverish complaint outranking a technical one keeps it with Lyle',
     pr.ownerForReasons(['DEAD_EVENTS', 'ROUTE_NOT_DOWNLOADED']), 'LYLE');

  eq('an unrecognised reason does not silently become Bray\u2019s',
     pr.ownerForReasons(['SOMETHING_NEW']), 'LYLE');
  eq('  and neither does an empty list', pr.ownerForReasons([]), 'LYLE');

  /* The two card types the endpoint emits land where they should. */
  eq('the everyday phone card stays with Lyle',
     m.areaOf('DRIVER_PHONE_NOT_READY'), 'OPERATIONS');
  eq('the broken-machinery one is maintenance',
     m.areaOf('DRIVER_PHONE_BROKEN'), 'SYSTEM_MAINTENANCE');
  eq('  which means it is Bray\u2019s',
     m.ownerOf({ type: 'DRIVER_PHONE_BROKEN' }).owner, 'BRAY');

  /* AND IT ESCALATES LIKE ANYTHING ELSE. A phone that cannot record deliveries
     on a day HSF is running is a delivery at stake, not a maintenance ticket. */
  eq('  unless it is stopping a delivery today',
     m.ownerOf({ type: 'DRIVER_PHONE_BROKEN', severity: 'CRITICAL',
                 blocks_delivery: true }).owner, 'OPERATOR');
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
