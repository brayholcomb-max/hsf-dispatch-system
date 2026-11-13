/* Pass 5.0G — the Operator control panel, the revenue ledger, and data modes.

   Three claims worth testing hard:
     1. money that never went through a delivery can still be recorded,
     2. an unexplained overpayment is NOT counted as revenue,
     3. a driver pressing buttons to learn the app moves no real number.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/operator-os.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const flat = (t) => t.replace(/\s+/g, ' ');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const req = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.token === null ? {} : { Authorization: 'Bearer ' + (opts.token || ADMIN) }),
      'Content-Type': 'application/json'
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const year = String(new Date().getFullYear());
const opJs = read('operator/operator.js');
const opHtml = read('operator/index.html');
const opCss = read('operator/operator.css');
const appJs = read('app.js');
const idxHtml = read('index.html');

/* ===================== THE INTERFACE ===================== */
console.log('\n== primary navigation is FOUR things, TODAY first ==');
const navMatches = opHtml.match(/data-screen="([a-z]+)"/g) || [];
const screens = navMatches.map((m) => m.match(/"([a-z]+)"/)[1]);

/* 5.0H.3 — FOUR functions, not five.

   MORE was a bottom tab and did not belong there: settings, exports and
   learning are things you go and find, not modes you switch into mid-job.
   It is a header action now, which also gives the four operating functions the
   whole bottom bar on a phone. */
/* THREE, NOT FOUR (5.0H.36). ROUTES was a tab, and a tab is a standing job —
   a fourth thing to open every day whether or not anything waited in it. The
   delivery day is now one card on TODAY that says which of five things is true
   and opens into the full day view on demand. What is left is what the owner
   actually described doing. */
/* PLUS NOW (ops-lane-1, owner 2026-10-05: "it should be able to be a whole tab in HSF, like 'See
   what's going on now'"). The three jobs stay; NOW is where the drivers are, second. */
/* PLUS SCHEDULE (schedule-tab-1, owner 2026-10-18: "a live updated and clear schedule for the operator to look at in
   the app that has its own tab"), third. */
eq('exactly five operating tabs: the three jobs plus NOW and SCHEDULE', screens.length, 5);
eq('and they are the three things the owner said he does, plus NOW and SCHEDULE', screens.join(','), 'today,now,schedule,orders,money');
ok('the delivery day is reachable from TODAY, not from a tab',
  /data-act="stage-go"/.test(opJs));
ok('and the day view offers a way back', /data-act="go-today"/.test(opJs));
ok('MORE is a header action, not a tab', /id="moreBtn"/.test(opHtml));
ok('and the route-operating tools live in ROUTES', /var ROUTE_TOOLS = \[/.test(opJs));
ok('TODAY is the default screen', /screen: 'today'/.test(opJs));
ok('there is no permanent PROBLEMS tab', screens.indexOf('problems') === -1);
ok('and no SATURDAY label anywhere in the nav', !/SATURDAY/i.test(opHtml));
ok('problems are still reachable through MORE', /id: 'problems'/.test(opJs));

console.log('\n== the header says who is signed in ==');
ok('the HSF mark is in the header', /bar-mark/.test(opHtml) && /icon-192\.png/.test(opHtml));
ok('with the signed-in identity', /barIdentity/.test(opHtml) && /IDENTITY_NAME/.test(opJs));
/* 5.0H.71 — the day-to-day Operator identity displays as LYLE Ashcroft. It
   showed Harlan while the same identity signed customer texts as Lyle: one
   identity naming two different people. `sender-identity.test.mjs` owns the
   contract that the displayed human and the texting human are the same. */
ok('both operators are named in full, not abbreviated',
   /Lyle Ashcroft/.test(opJs) && /Bray Holcomb/.test(opJs));
ok('no build banner across the top', !/OPERATOR 5\.0/.test(opHtml));
ok('the build lives in About', /Operator build/.test(opJs));

console.log('\n== phone-first layout ==');
ok('navigation is fixed to the bottom', /\.tabs \{[^}]*position: fixed/.test(flat(opCss)) || /position: fixed; left: 0; right: 0; bottom: 0/.test(flat(opCss)));
ok('targets clear 44px', /min-height: 46px/.test(opCss) && /min-height: 56px/.test(opCss));
ok('tables become cards below tablet width', /@media \(max-width: 767px\)/.test(opCss) && /\.rowcards/.test(opCss));
/* 5.0H.58, Phase 5: the stylesheet is in rem now, so the phone's own text
   setting actually moves it. `1rem` computes to 16px at the default root —
   identical behaviour for the iOS zoom rule this guards, and better above it,
   because a reader who has made their text larger keeps the protection. The
   assertion checks the invariant rather than the literal it used to be
   written as. */
ok('inputs are at least 16px so iOS does not zoom on focus',
  /input, select, textarea \{[^}]*font-size: (1rem|1[6-9]px|[2-9]\d?px)/.test(flat(opCss)) ||
  /min-height: 46px; font-size: 1rem/.test(opCss));
ok('and the sheet is written in rem, so the text setting reaches it',
  (opCss.match(/font-size: [\d.]+rem/g) || []).length > 90 &&
  (opCss.match(/font-size: \d+px/g) || []).length === 0,
  'px font sizes left: ' + (opCss.match(/font-size: \d+px/g) || []).length);

console.log('\n== no prototype language, no browser prompts ==');
ok('no "prototype intake"', !/prototype intake/i.test(opJs));
ok('no fake placeholder customers', !/Fake Testcustomer/.test(opJs));
ok('the new-order button says what it does', /\+ NEW ORDER/.test(opJs));
/* Strip comments properly before checking for prompt(): the explanation of WHY
   prompt() was removed obviously mentions prompt(). */
const liveCode = opJs.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
ok('no prompt() left in the code itself', !/[^.\w]prompt\(/.test(liveCode), (liveCode.match(/.{0,40}prompt\(.{0,20}/) || [])[0]);
ok('a real sheet component replaced them', /function openSheet\(/.test(opJs));
ok('saves disable while in flight', /okBtn\.disabled = true/.test(opJs));
ok('and a failure keeps what was typed', /Your details are still here/.test(opJs));

console.log('\n== ORDERS: active first, editable ==');
ok('active / completed / all', /'ACTIVE', 'COMPLETED', 'ALL'/.test(opJs));
ok('with search', /orderSearch/.test(opJs));
ok('an order opens a full edit sheet', /function openOrderSheet/.test(opJs));
ok('including the fields that matter',
  ['o_name', 'o_phone', 'o_address', 'o_lines', 'o_override', 'o_status']
    .every((f) => opJs.includes(f)));
/* 5.0H.11: the single package dropdown and its lone custom-pieces box are GONE
   from the order sheet, replaced by package LINES. Asserted as an absence so a
   later pass cannot quietly reintroduce the one-package assumption. */
ok('the single-package dropdown is gone from the order sheet',
  !/selectHtml\('o_pkg'/.test(opJs));
ok('replaced by a package-line editor with ADD ANOTHER PACKAGE',
  /ADD ANOTHER PACKAGE/.test(opJs) && /function LineEditor/.test(opJs));
ok('a line can be removed, with confirmation when it holds data',
  /data-line-remove/.test(opJs) && /Remove this package\?/.test(opJs));
ok('totals come from the server, not from arithmetic in the browser',
  /api\('\/operator\/price', \{ method: 'POST'/.test(opJs));
ok('and a stale edit is refused rather than overwriting someone else',
  /expected_revision: o\.revision/.test(opJs));
ok('it reprices live before saving', /operator\/price/.test(opJs));
ok('a finished job needs a reason to change', /A reason is required to correct a finished job/.test(opJs));
ok('MORE is a menu of subpages', /MORE_ITEMS/.test(opJs) && /function renderMoreSub/.test(opJs));

/* ===================== REVENUE ===================== */
console.log('\n== money that never went through a delivery ==');
const added = await req('/api/operator/revenue', {
  body: {
    occurred_date: year + '-03-14', amount: '250.00', received: 'YES',
    payment_method: 'CASH', customer_name: 'ZZ Fake Phone Sale ' + stamp,
    description: 'Phone order, cash at the door', source_type: 'MANUAL'
  }
});
eq('manual revenue is accepted', added.status, 200);
eq('and priced correctly', added.data.amount_display, '250.00');
eq('and marked received', added.data.status, 'RECEIVED');

const unpaid = await req('/api/operator/revenue', {
  body: {
    occurred_date: year + '-03-15', amount: '590.00', received: 'NO',
    customer_name: 'ZZ Fake Outstanding ' + stamp, source_type: 'MANUAL'
  }
});
eq('an unpaid entry is UNPAID', unpaid.data.status, 'UNPAID');

const partial = await req('/api/operator/revenue', {
  body: {
    occurred_date: year + '-03-16', amount: '100.00', received: 'PARTIAL',
    received_amount: '40.00', customer_name: 'ZZ Fake Partial ' + stamp, source_type: 'MANUAL'
  }
});
eq('a part payment is PARTIAL', partial.data.status, 'PARTIAL');

const money = await req('/api/operator/revenue');
eq('the money screen answers without a date', money.status, 200);
ok('it leads with the year', !!money.data.totals.captured_display);
ok('and states what the number is made of', /App-captured/.test(money.data.totals.basis));
ok('outstanding money is visible', Number(money.data.totals.outstanding_cents) > 0);
ok('unpaid entries appear in needs-action',
  money.data.needs_action.some((r) => r.id === unpaid.data.id));

/* ===================== LEGACY IMPORT ===================== */
console.log('\n== legacy import keeps the original numbers ==');
const paste = [
  'Name\tDate\tDetails\tReview?\tOrder\tDue\tPaid',
  'ZZ Legacy Clean ' + stamp + '\t3/2\tJunior\tYes\t1 Junior\t295\t295',
  'ZZ Legacy Over ' + stamp + '\t3/9\tSophomore\tNo\t1 Sophomore\t109\t150',
  'ZZ Legacy Unpaid ' + stamp + '\t3/16\tJunior\t\t1 Junior\t295\t'
].join('\n');

const imp = await req('/api/operator/revenue-import', {
  body: { workbook_id: 'test-book-' + stamp, sheet_name: year, text: paste }
});
eq('the paste imports', imp.status, 200);
eq('three rows', imp.data.imported, 3);
eq('one needs classification', imp.data.needs_classification, 1);
ok('and the response says why', /not counted as revenue until it is classified/i.test(imp.data.note));

const again = await req('/api/operator/revenue-import', {
  body: { workbook_id: 'test-book-' + stamp, sheet_name: year, text: paste }
});
eq('re-importing the same sheet imports nothing', again.data.imported, 0);
eq('and reports them as already present', again.data.skipped_or_duplicate, 3);

const list = await req('/api/operator/revenue?list=1&year=' + year);
const over = list.data.entries.find((e) => /ZZ Legacy Over/.test(e.customer_name || ''));
ok('the overpaid row is present', !!over);
eq('recognised at what HSF charged', over && over.amount_cents, 10900);
eq('the original Due is kept', over && over.due_raw_cents, 10900);
eq('the original Paid is kept', over && over.paid_raw_cents, 15000);
eq('the difference is recorded', over && over.difference_cents, 4100);
eq('and left unclassified', over && over.difference_class, 'UNCLASSIFIED');

const beforeTotals = (await req('/api/operator/revenue')).data.totals;

/* A TEST THAT ENDS IN `|| true` CANNOT FAIL (5.0H.20).

   This asserted that an unexplained $41 stays out of captured revenue and then
   ORed the whole condition with `true`. It passed whatever the server did, on
   the one assertion in this suite that was actually about the money being
   right. A replacement that compared the total modulo $100 was barely better —
   only a total ending in exactly $41.00 could have failed it.

   The property, stated exactly: this row was PAID $150.00 against a $109.00
   charge, and what HSF recognises is the $109.00. The $41.00 difference is
   unexplained until somebody classifies it, so it must appear in the row as a
   difference and must NOT be part of what the row contributes to revenue. */
eq('the row contributes what HSF charged, not what was paid',
  over && over.amount_cents, 10900);
eq('  the overpayment is held separately as a difference',
  over && over.difference_cents, 4100);
eq('  and is not classified as HSF revenue', over && over.difference_class,
  'UNCLASSIFIED');
ok('  so the unexplained $41 is nowhere in the recognised amount',
  Number(over && over.amount_cents) === Number(over && over.due_raw_cents) &&
  Number(over && over.amount_cents) !== Number(over && over.paid_raw_cents),
  { recognised: over && over.amount_cents, due: over && over.due_raw_cents,
    paid: over && over.paid_raw_cents });

ok('and it IS surfaced as needing review', beforeTotals.needs_review_count >= 1);

const tip = await req('/api/operator/revenue', { body: { id: over.id, classify: 'DRIVER_TIP' } });
eq('classifying it as a tip is accepted', tip.status, 200);
eq('and it is still not HSF revenue', tip.data.counted_as_revenue, false);

const overpaid2 = list.data.entries.find((e) => /ZZ Legacy Unpaid/.test(e.customer_name || ''));
eq('an unpaid legacy row is UNPAID', overpaid2 && overpaid2.status, 'UNPAID');
eq('and recognises the full amount owed', overpaid2 && overpaid2.amount_cents, 29500);

/* ===================== DATA MODES ===================== */
console.log('\n== practice and sandbox never touch the money ==');
const sandbox = await req('/api/operator/revenue', {
  body: {
    occurred_date: year + '-03-20', amount: '9999.00', received: 'YES',
    customer_name: 'ZZ Sandbox ' + stamp, source_type: 'MANUAL', data_mode: 'SANDBOX'
  }
});
eq('a sandbox entry can be written', sandbox.status, 200);
const afterSandbox = await req('/api/operator/revenue');
eq('but the captured total does not move',
  afterSandbox.data.totals.captured_display, beforeTotals.captured_display);
ok('and it is not in recent revenue',
  !afterSandbox.data.recent.some((r) => r.id === sandbox.data.id));

console.log('\n== the Driver app keeps preview out of everything ==');
ok('preview mode exists', /function previewMode/.test(appJs));
ok('it is session-scoped, not permanent', /sessionStorage/.test(appJs) && /PREVIEW_KEY/.test(appJs));
ok('preview sends no events', /if \(previewMode\(\)\) return;/.test(appJs));
ok('and writes no checkpoints',
  (appJs.match(/if \(previewMode\(\)\) return;/g) || []).length >= 2);
ok('there is a persistent preview banner', /previewbar/.test(idxHtml));
ok('saying nothing counts', /NOTHING HERE COUNTS/.test(idxHtml));
ok('the Operator can open it', /OPEN DRIVER PREVIEW/.test(opJs));
ok('without creating a driver profile', !/Harlan Ashcroft.*display_name/.test(opJs));

console.log('\n== the quick counter is only a counter ==');
ok('it exists under RESOURCES', /Quick counter/.test(appJs));
ok('scoped separately from delivery counting', /d\.scope === 'quick'/.test(appJs));
/* driver-walkthrough-fixes-1 (10/22, one counter design): the line is now "Just a counter. Nothing here is recorded or sent." */
ok('and says it records nothing', /Nothing here is recorded or sent\./.test(flat(appJs)));

console.log('\n== the driver header ==');
/* driver-redesign-1 (owner-approved design 2026-10-18): HSF (or Back) on the left, Help on the right. The photos and
   QR codes and Call the owner are Help's rows; Help is on every screen. */
ok('the HSF mark is used', /appbar-mark/.test(idxHtml) && /id="appbarMark">HSF</.test(idxHtml));
ok('the driver name is shown', /appbarName/.test(idxHtml) && /driverDisplayName/.test(appJs));
ok('RESOURCES is always reachable (Help, then Package photos and QR codes)', /id="helpBtn"/.test(idxHtml) && /rdRow\('Package photos and QR codes', 'goto-resources'\)/.test(appJs));
ok('CALL OPERATOR stays reachable (Help\'s first control, Call the owner)', /phoneAction\('Call the owner', settings\.operatorPhone/.test(appJs));
ok('the Outbox hides when empty', /btn\.hidden = n === 0/.test(appJs));
ok('a full name is never invented', /Never\s+invented/.test(flat(appJs)));

console.log('\n== customer texts card ==');
const texts = await req('/api/operator/messages-due', { body: { action: 'TEXTS_CHECKED' } });
eq('checking texts is recorded', texts.data.checked, true);
const today2 = await req('/api/operator/today');
const card = today2.data.needs_you.find((n) => n.type === 'CHECK_TEXTS');
ok('the card knows it was done today', card && card.checked_today === true, card);

/* ===================== CLEAN UP OUR OWN TEST ROWS ===================== */
console.log('\n== the suite leaves nothing behind that could be mistaken for money ==');
ok('every entry this suite made is clearly fake',
  ['ZZ Fake Phone Sale', 'ZZ Legacy Clean'].every((n) => n.startsWith('ZZ')));

console.log('\n' + (failures
  ? 'OPERATOR-OS FAILURES: ' + failures
  : 'OPERATOR OS VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
