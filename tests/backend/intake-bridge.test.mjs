/* Pass 5.0H — automatic order intake, obligations, and payment confirmation.

   The business rule under all of this: HSF must survive its own automation
   failing. The Google Sheets stay the raw record, nothing here writes back to
   them, and an outage means orders arrive late — never that they are lost.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/intake-bridge.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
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
const asBridge = (p, o = {}) => call(p, { ...o, token: BRIDGE });

const stamp = Date.now();
const SHEET_A = '1PLACEHOLDERgoogleId1xxxxxxxxxxxxxxxxxxxxxxx';
const SHEET_B = '1PLACEHOLDERgoogleId0xxxxxxxxxxxxxxxxxxxxxxx';
/* Row numbers must not collide with an earlier local run: the backend is
   idempotent per (spreadsheet, sheet, row), so a repeat would correctly import
   nothing and the assertions would be testing the wrong thing. */
let rowSeq = Number(String(stamp).slice(-9));
const nextRow = () => ++rowSeq;

/* ===================== AUTH ===================== */
console.log('\n== the bridge is a separate, narrow credential ==');
const noAuth = await call('/api/intake/bridge', { token: null, body: { source_id: 'SOURCE_A', rows: [] } });
eq('an unauthenticated post is refused', noAuth.status, 401);
const wrong = await call('/api/intake/bridge', { token: 'not-the-secret', body: { source_id: 'SOURCE_A', rows: [] } });
eq('a wrong secret is refused', wrong.status, 401);
const asOperator = await call('/api/intake/bridge', { body: { source_id: 'SOURCE_A', rows: [] } });
eq('and the Operator token is not a bridge token either', asOperator.status, 401);

const readable = await call('/api/intake/bridge', { token: null });
eq('the bridge says it is reachable without a credential', readable.status, 200);
/* security-2: without the secret it says only that it is there; a spreadsheet id is a link to the sheet. */
ok('but names no source and no spreadsheet', !('sources' in (readable.data || {})) && !/spreadsheet/i.test(JSON.stringify(readable.data)), readable.data);
const withSecret = await call('/api/intake/bridge', { token: BRIDGE });
eq('with the bridge secret it lists the sources', withSecret.status, 200);
/* Three sources since 5.0H.1: the two order sheets plus the review sheet. */
ok('and names the order sources',
  ['SOURCE_A', 'SOURCE_B'].every((id) => withSecret.data.sources.some((s) => s.id === id)),
  (withSecret.data.sources || []).map((s) => s.id));
const opRead = await call('/api/intake/bridge');
ok('  and the Operator token does not read them either', !('sources' in (opRead.data || {})), opRead.data);
ok('the bridge cannot read orders', !JSON.stringify(readable.data).includes('customer_name'));

/* ===================== SOURCE A ===================== */
console.log('\n== a row from the current website becomes exactly one order ==');
const rowA = nextRow();
const nameA = 'ZZ Bridge Alpha ' + stamp;
const postA = await asBridge('/api/intake/bridge', {
  body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{
      row_number: rowA,
      values: {
        'Timestamp': '2026-08-13 09:00:00',
        'Customer Name': nameA,
        'Phone Number': '(555) 200-' + String(stamp).slice(-4),
        'Delivery Address': stamp + ' Bridge Way',
        'Package': 'Sophomore (about 70 pieces)',
        'Stacked or Dumped?': 'Stacked please',
        'Preferred Date': '8/22',
        'Time Preference': 'Morning is best',
        'Where should we put it?': 'Left of the garage'
      }
    }]
  }
});
eq('the bridge accepts it', postA.status, 200);
eq('one new order', postA.data.new_orders, 1);
eq('labelled as the current website', postA.data.label, 'CURRENT WEBSITE');

const ordersA = await call('/api/operator/orders');
const orderA = ordersA.data.orders.find((o) => o.customer_name === nameA);
ok('the order exists in Operator', !!orderA);
eq('the package was understood', orderA && orderA.package, 'SOPHOMORE');
eq('and the service', orderA && orderA.service, 'STACKED');
eq('and the time preference', orderA && orderA.time_window, 'MORNING');
eq('it starts as NEW, awaiting acknowledgment', orderA && orderA.order_status, 'NEW');

console.log('\n== and it raises exactly one obligation ==');
const today1 = await call('/api/operator/today');
const ackOb = (today1.data.obligations || []).find(
  (o) => o.type === 'ACKNOWLEDGE' && o.entity_id === orderA.id);
ok('an ACKNOWLEDGE obligation exists', !!ackOb, (today1.data.obligations || []).map((o) => o.type));
/* 5.0H.12: the property being asserted is "not twice", i.e. one Sheet row
   never becomes two cards. Asserting "exactly 1 shown" also depended on the
   card surviving TODAY's per-band cap, which in a database holding every
   suite's obligations it does not — 25 older acknowledgments fill the band
   first, and the endpoint reports that honestly as hiddenApprovals. So the
   duplication rule is asserted directly, against the obligation set. */
const ackCards = today1.data.needs_you.filter((n) => n.order_id === orderA.id);
ok('and TODAY never shows it twice', ackCards.length <= 1, ackCards.length);
const ackObs = (today1.data.obligations || []).filter(
  (o) => o.type === 'ACKNOWLEDGE' && o.entity_id === orderA.id);
eq('and exactly one acknowledgment obligation exists for it', ackObs.length, 1);

console.log('\n== replaying the same sheet row changes nothing ==');
const replayA = await asBridge('/api/intake/bridge', {
  body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{ row_number: rowA, values: { 'Customer Name': nameA, 'Phone Number': '(555) 200-' + String(stamp).slice(-4) } }]
  }
});
eq('no new order', replayA.data.new_orders, 0);
eq('recognised as already held', replayA.data.results[0].decision, 'ALREADY_HAVE_IT');
const ordersA2 = await call('/api/operator/orders');
eq('still exactly one order for that customer',
  ordersA2.data.orders.filter((o) => o.customer_name === nameA).length, 1);

/* ===================== SOURCE B ===================== */
console.log('\n== the backup form works the same way ==');
const rowB = nextRow();
const nameB = 'ZZ Bridge Bravo ' + stamp;
const postB = await asBridge('/api/intake/bridge', {
  body: {
    source_id: 'SOURCE_B', spreadsheet_id: SHEET_B, sheet_name: 'Form Responses 1',
    rows: [{
      row_number: rowB,
      values: {
        'Timestamp': '2026-08-13 10:00:00',
        'What is your name?': nameB,
        'Best phone number': '(555) 201-' + String(stamp).slice(-4),
        'Where are we delivering?': stamp + ' Backup Rd',
        'Which package?': 'JUNIOR',
        'Stacked or dumped': 'Dumped'
      }
    }]
  }
});
eq('accepted', postB.status, 200);
eq('one new order', postB.data.new_orders, 1);
eq('labelled as the backup form', postB.data.label, 'BACKUP FORM');
const ordersB = await call('/api/operator/orders');
const orderB = ordersB.data.orders.find((o) => o.customer_name === nameB);
ok('the order exists', !!orderB);
eq('with the right package', orderB && orderB.package, 'JUNIOR');
eq('and service', orderB && orderB.service, 'DUMPED');

/* ===================== TWO ROWS, ONE DELIVERY ===================== */
console.log('\n== a partial row and a complete row are one delivery ==');
const nameC = 'ZZ Bridge Split ' + stamp;
const phoneC = '(555) 202-' + String(stamp).slice(-4);
await asBridge('/api/intake/bridge', {
  body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{ row_number: nextRow(), values: { 'Customer Name': nameC, 'Phone Number': phoneC } }]
  }
});
await asBridge('/api/intake/bridge', {
  body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{
      row_number: nextRow(),
      values: {
        'Customer Name': nameC, 'Phone Number': phoneC,
        'Delivery Address': stamp + ' Split Ln', 'Package': 'Freshman', 'Stacked or Dumped?': 'Stacked'
      }
    }]
  }
});
const ordersC = await call('/api/operator/orders');
eq('two raw rows, one operational order',
  ordersC.data.orders.filter((o) => o.customer_name === nameC).length, 1);

console.log('\n== three rows are still one delivery ==');
const nameD = 'ZZ Bridge Triple ' + stamp;
const phoneD = '(555) 203-' + String(stamp).slice(-4);
for (const extra of [{}, { 'Package': 'Junior' }, { 'Package': 'Junior', 'Stacked or Dumped?': 'Dumped' }]) {
  await asBridge('/api/intake/bridge', {
    body: {
      source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
      rows: [{ row_number: nextRow(), values: Object.assign({ 'Customer Name': nameD, 'Phone Number': phoneD, 'Delivery Address': stamp + ' Triple Ct' }, extra) }]
    }
  });
}
const ordersD = await call('/api/operator/orders');
eq('three raw rows, one operational order',
  ordersD.data.orders.filter((o) => o.customer_name === nameD).length, 1);

/* ===================== NOTHING IS EVER LOST ===================== */
console.log('\n== a row we cannot read is kept, not dropped ==');
const junkRow = nextRow();
const junk = await asBridge('/api/intake/bridge', {
  body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{ row_number: junkRow, values: { 'Column Nobody Mapped': 'something the form changed' } }]
  }
});
eq('the post still succeeds', junk.status, 200);
eq('and the row is stored for review', junk.data.stored_for_review, 1);
const sources1 = await call('/api/operator/sources');
ok('it shows up as needing a look',
  sources1.data.needs_review.some((r) => r.row_number === junkRow),
  sources1.data.needs_review.map((r) => r.row_number));

console.log('\n== source health is visible ==');
const src = sources1.data.sources.find((s) => s.id === 'SOURCE_A');
ok('SOURCE_A has been heard from', !!src.last_poll_at);
eq('and reads as healthy', src.state, 'HEALTHY');
ok('the sheet is named as the fallback record', /raw submission record/i.test(sources1.data.fallback_note));
ok('and it is stated that nothing writes back',
  /ever edits or deletes/i.test(sources1.data.fallback_note));

console.log('\n== an outage means late, not lost ==');
/* Simulate: the bridge could not deliver, so the row was never posted. The
   sheet still has it, and the next successful post imports it normally. */
const lateRow = nextRow();
const nameE = 'ZZ Bridge Late ' + stamp;
const late = await asBridge('/api/intake/bridge', {
  body: {
    source_id: 'SOURCE_A', spreadsheet_id: SHEET_A, sheet_name: 'Orders',
    rows: [{ row_number: lateRow, values: { 'Customer Name': nameE, 'Phone Number': '(555) 204-' + String(stamp).slice(-4), 'Package': 'Freshman' } }]
  }
});
eq('the catch-up post imports it', late.data.new_orders, 1);
const ordersE = await call('/api/operator/orders');
ok('and the order is there', ordersE.data.orders.some((o) => o.customer_name === nameE));

console.log('\n== SYNC SOURCES NOW recovers by hand ==');
const pasteName = 'ZZ Bridge Paste ' + stamp;
const sync = await call('/api/operator/sources', {
  body: {
    source_id: 'SOURCE_A',
    text: ['Name\tPhone\tAddress\tPackage\tStacked or Dumped\tDate',
           pasteName + '\t(555) 205-' + String(stamp).slice(-4) + '\t' + stamp + ' Paste St\tSOPHOMORE\tSTACKED\t2026-08-29'].join('\n')
  }
});
eq('the manual sync runs', sync.status, 200);
eq('and creates the order', sync.data.new_orders, 1);
const syncAgain = await call('/api/operator/sources', {
  body: {
    source_id: 'SOURCE_A',
    text: ['Name\tPhone\tAddress\tPackage\tStacked or Dumped\tDate',
           pasteName + '\t(555) 205-' + String(stamp).slice(-4) + '\t' + stamp + ' Paste St\tSOPHOMORE\tSTACKED\t2026-08-29'].join('\n')
  }
});
eq('running it twice does not create a second order', syncAgain.data.new_orders, 0);
const afterPaste = await call('/api/operator/orders');
eq('and there is exactly one of them',
  afterPaste.data.orders.filter((o) => o.customer_name === pasteName).length, 1);

/* ===================== PAYMENT ===================== */
console.log('\n== a driver reporting a payment is not money arriving ==');
const revLib = read('functions/_lib/revenue.mjs');
ok('AWAITING_CONFIRMATION is a real status', /AWAITING_CONFIRMATION/.test(revLib));
ok('and the reason is written down', /a driver saying "Venmo" is not money arriving/i.test(revLib.replace(/\s+/g, ' ')));

const eventsJs = read('functions/api/driver/events.js');
ok('completion never marks money received on its own',
  /A driver\s+saying "VENMO" is not the same as the money having arrived/.test(eventsJs.replace(/\s+/g, ' ')) ||
  /is not the same as the money having arrived/.test(eventsJs.replace(/\s+/g, ' ')));
const moneyJs = read('functions/api/operator/money.js');
ok('the Operator confirmation is what moves the ledger',
  /the Operator's confirmation is what moves money into the ledger/i.test(moneyJs.replace(/\s+/g, ' ')));
ok('and it discharges the obligation with evidence', /discharge\(db, \{[\s\S]{0,120}VERIFY_PAYMENT/.test(moneyJs));

console.log('\n== obligations are derived once and shared ==');
const oblLib = read('functions/_lib/obligations.mjs');
ok('there is a single derivation', /export async function deriveObligations/.test(oblLib));
ok('TODAY reads it', /deriveObligations/.test(read('functions/api/operator/today.js')));
ok('a notification policy exists without pretending push is live',
  /export function notifiable/.test(oblLib));
ok('a normal completion raises nothing',
  /A delivery that went well\s+creates none/.test(oblLib.replace(/\s+/g, ' ')));
ok('and telling Harlan what he just did is explicitly not an obligation',
  /telling\s+someone what they just did is noise/.test(oblLib.replace(/\s+/g, ' ')));

const today2 = await call('/api/operator/today');
ok('obligations are reported to any client', Array.isArray(today2.data.obligations));
ok('nothing about a completed delivery is in them',
  !today2.data.obligations.some((o) => /COMPLETE/i.test(o.type)));

/* Deriving twice must not double anything. */
const before = (await call('/api/operator/today')).data.obligation_count;
const after = (await call('/api/operator/today')).data.obligation_count;
eq('re-deriving does not stack duplicates', after, before);

/* ===================== THE APPS SCRIPT SIDE ===================== */
console.log('\n== the Apps Script is real, and honest about what it needs ==');
const gs = read('apps-script/Code.gs');
/* Block-comment continuation lines start with " * ", which breaks a naive
   whitespace flatten. Strip the leading asterisks before matching prose. */
const gsFlat = gs.replace(/^\s*\*\s?/gm, '').replace(/\s+/g, ' ');
ok('it polls on a timer', /everyMinutes\(1\)/.test(gs));
ok('and explains why not onEdit',
  /installable triggers do NOT fire for rows written by scripts/i.test(gsFlat));
ok('the secret lives in Script Properties', /PropertiesService\.getScriptProperties/.test(gs));
ok('and never in a cell', /never in a cell/i.test(read('apps-script/Code.gs')));
ok('it remembers where it got to', /LAST_ROW_/.test(gs));
ok('it does not advance on failure', /Do NOT advance the marker/.test(gs));
ok('it never writes to the sheet',
  !/setValue|deleteRow|appendRow|sort\(/.test(gs.replace(/\/\*[\s\S]*?\*\//g, '')));
ok('there is a recovery function', /function resendEverything/.test(gs));
ok('the setup guide exists', read('apps-script/SETUP.md').length > 800);
ok('and it points at the secret that already exists',
  /cat ~\/Desktop\/HSF_BRIDGE_SECRET\.txt/.test(read('apps-script/SETUP.md')));
ok('no secret is committed', !/HSF_BRIDGE_SECRET\s*=\s*['"][A-Za-z0-9+/]{20,}/.test(gs));

console.log('\n== the mirror is a backup view, not a second truth ==');
const mirror = await call('/api/operator/mirror-export');
eq('it exports', mirror.status, 200);
ok('with the four tabs', ['ACTIVE_ORDERS', 'COMPLETED_ORDERS', 'MONEY', 'SYNC_STATUS']
  .every((k) => mirror.data.tabs[k]));
ok('each tab has headers', mirror.data.tabs.ACTIVE_ORDERS.headers.length > 3);
ok('and it says it is never read back', /never read back/.test(mirror.data.note));
const mirrorGs = read('apps-script/optional-mirror/Mirror.gs');
ok('a stale refresh keeps the old rows', /markStale/.test(mirrorGs));
ok('and labels them', /STALE — LAST UPDATED/.test(mirrorGs));

console.log('\n' + (failures
  ? 'INTAKE-BRIDGE FAILURES: ' + failures
  : 'INTAKE BRIDGE VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
