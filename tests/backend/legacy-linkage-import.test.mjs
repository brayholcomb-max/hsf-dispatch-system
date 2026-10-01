/* LEGACY LINKAGE 1 — the dry-run import of the owner's link decisions (NON-PRODUCTION).
 *
 * Pure planner + validator + an in-memory database (every migration, 0083 included) + the script
 * in its dry-run mode. The endpoint itself is proven in legacy-links-endpoint.test.mjs. Invented ZZ fixtures and 555-01xx phones only.
 *
 * What this suite holds (owner answers of 2026-09-28):
 *   - YES + owner_confirmed -> a CONFIRMED link on the phone's one identity, with provenance
 *   - REVIEW -> a LATER row (parked, never linked); NO -> a REJECTED row, so that exact evidence
 *     never comes back, while different evidence for the same phone still can
 *   - UNDECIDED / unconfirmed are rejected; a stale ledger_ref is counted as stale
 *   - decided_by BRAY, decided_at = the export's exported_at, on every decided row
 *   - several seasons for one phone are several links on one identity, not a conflict; conflicts
 *     are two phones on one ledger row, one payment on two submissions, or disagreeing surnames
 *   - the identity's name: trustworthy app name, then archived paid order, then order form; a
 *     missing surname stays NULL and is flagged; name_source on the identity and every link
 *   - app payment history is read, reported ("linked, app history already present"), never written
 *   - re-running is a no-op; a later YES/NO resolves a parked row; rollback undoes one batch
 *   - SEPARATION: linking never writes contact_consent_events, reorder_opportunities, orders or
 *     revenue_entries. It is identity plus paid-history evidence only.
 *   - the script prints exactly the nine aggregate lines, writes SQL privately, and a half-specified
 *     --apply refuses before anything is sent
 *   - 0083 follows 0082 exactly once, every later migration is numbered after it, and it adds tables only */

import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import * as LL from '../../functions/_lib/legacy-linkage.mjs';
/* A namespace import, so a function that does not exist yet fails its own assertions, not the file. */
const {
  parseDecisions, planImport, planToSql, rollbackSql, ledgerContentHash, snapshotRowHash, indexSnapshot, resolveLedgerRef,
  sha256Hex, centsFromText, purchaseDate, parseCsv, WRITES, PROTECTED_TABLES, importBody, validateLegacyLinkRows, readBackMismatches
} = LL;
const appHistoryFrom = LL.appHistoryFrom || (() => ({}));
const surnameOf = LL.surnameOf || (() => undefined);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DRAFT = join(ROOT, 'migrations', '0083_legacy_linkage.sql');
const NOW = '2099-01-02T03:04:05.000Z';
const EXPORTED_AT = '2099-01-01T00:00:00.000Z';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b }); }
/* Run a check that may throw on older code; a throw is a FAIL, not a crash. */
function tryOk(label, f) { let r; try { r = f(); } catch (e) { r = 'threw: ' + e.message; } ok(label, r === true, r === true ? undefined : r); }

/* ---------------------------------------------------------------- fixtures ------------------ */

/* The same chain as the private pipeline: a SNAPSHOT row (what parseLedger returns), the review
   QUEUE row written from it, and the EXPORT record whose ledger_ref the review page built from
   the queue row plus the snapshot position. */
const COLS = ['bucket', 'why', 'notes', 'order_ref', 'ledger_tab', 'delta_days', 'ledger_due', 'already_in_app', 'name', 'last4',
  'phone_key', 'prior_package', 'order_date', 'ledger_name', 'ledger_date', 'ledger_paid', 'evidence'];
const WHY_HIGH = 'paid ledger row and order form agree on surname, date and package';
let idxNo = 10, ordNo = 1;
const ord = () => 'ord_fedcbafedcbafedcb' + (ordNo++).toString(16).padStart(3, '0');
function snap(o = {}) {
  return { tab: o.tab || '2025', idx: o.idx ?? idxNo++, name_raw: o.ledger_name, date: o.date || '2025-10-04', date_text: o.date_text || '10/4 zz paid cash',
    due: o.due ?? 295, paid: o.paid ?? 295, canceled: false, freeish: false, no_contact: false, line: 'zz fixture line' };
}
function evRow(o) {
  const L = o.L || snap({ ledger_name: o.name, ...o.snap });
  const phone = o.phone;
  return { bucket: 'HIGH_CONFIDENCE', why: WHY_HIGH, notes: '', order_ref: o.ref || ord(), ledger_tab: L.tab, delta_days: '3',
    ledger_due: String(L.due ?? ''), already_in_app: 'no', name: o.name, last4: phone.slice(-4), phone_key: phone, prior_package: 'JUNIOR',
    order_date: '2025-10-01', ledger_name: L.name_raw, ledger_date: (L.date || '') + ' | ' + L.date_text.slice(0, 40),
    ledger_paid: String(L.paid ?? ''), evidence: 'zz fixture', _L: L, ...o.over };
}
/* The review page's ledgerRef(): tab, the snapshot idx, and the hash of the QUEUE row's columns. */
const refOf = (r) => 'ledger:' + r.ledger_tab + ':r' + r._L.idx + ':' + ledgerContentHash(r);
function rec(r, decision, confidence = r.bucket === 'REVIEW_NEEDED' ? 'REVIEW' : 'HIGH', owner_confirmed = decision !== 'UNDECIDED') {
  const ledger_ref = refOf(r);
  return { key: r.order_ref + '|' + ledger_ref, order_ref: r.order_ref, ledger_ref, decision, confidence, owner_confirmed };
}
/* Byte for byte the review page's exportJson(). */
function exportText(records, exportedAt = EXPORTED_AT) {
  records = [...records].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const counts = { total: records.length, HIGH: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, REVIEW: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, owner_confirmed: 0 };
  for (const x of records) { counts[x.confidence][x.decision]++; if (x.owner_confirmed) counts.owner_confirmed++; }
  return JSON.stringify({ exported_at: exportedAt, counts, decisions: records }, null, 1) + '\n';
}
const form = (n) => 'form row FORM-ROW-' + n;
const REVIEW_OVER = { bucket: 'REVIEW_NEEDED', why: 'package differs or unknown' };

const sharedL = snap({ ledger_name: 'ZZ Tamsinelle Winterbourne', idx: 77 });
const changedL = snap({ ledger_name: 'ZZ Lowell Ferncastle' });
const samePayL = snap({ ledger_name: 'ZZ Odalys Brackenridge' });
const E = {
  yes:      evRow({ name: 'ZZ Avery Quillfeather', phone: '7705550101' }),
  unconf:   evRow({ name: 'ZZ Blake Marrowdale', phone: '7705550102' }),
  review:   evRow({ name: 'ZZ Casey Thornwick', phone: '7705550103', over: REVIEW_OVER }),
  no:       evRow({ name: 'ZZ Zephyrine Pellingham', phone: '7705550104' }),
  undec:    evRow({ name: 'ZZ Emery Voss', phone: '7705550105' }),
  /* one person, two seasons: two submissions, two paid ledger rows, one phone, one surname */
  seasonA:  evRow({ name: 'ZZ Finley Oakhurst', phone: '7705550106', snap: { tab: '2024', date: '2024-11-02', date_text: '11/2 zz' } }),
  seasonB:  evRow({ ref: form(901), name: 'ZZ Finley Oakhurst', phone: '7705550106', snap: { date: '2025-11-09', date_text: '11/9 zz' } }),
  /* two different phones on one paid ledger row */
  dupLgA:   evRow({ name: 'ZZ Tamsinelle Winterbourne', phone: '7705550107', L: sharedL }),
  dupLgB:   evRow({ name: 'ZZ Tamsinelle Winterbourne', phone: '7705550108', L: sharedL }),
  revYes:   evRow({ ref: form(902), name: 'ZZ Harper Linwood', phone: '7705550109', over: { ...REVIEW_OVER, prior_package: 'SOPHOMORE' } }),
  mism:     evRow({ name: 'ZZ Indigo Fairweather', phone: '7705550110', over: REVIEW_OVER }),
  unpaid:   evRow({ name: 'ZZ Jules Brightwater', phone: '7705550111', snap: { paid: 0 } }),
  merged:   evRow({ name: 'ZZ Kendall Ashgrove', phone: '7705550112', snap: { paid: 152.5 },
                    over: { order_date: '2025-09-20 2025-10-01 2025-10-20', delta_days: '3' } }),
  moved:    evRow({ name: 'ZZ Kit Harrowgate', phone: '7705550113', snap: { idx: 500 } }),
  changed:  evRow({ name: 'ZZ Lowell Ferncastle', phone: '7705550114', L: changedL }),
  /* one phone, two surnames */
  surA:     evRow({ name: 'ZZ Quincy Ravensholt', phone: '7705550120' }),
  surB:     evRow({ ref: form(903), name: 'ZZ Quincy Dunmorrow', phone: '7705550120' }),
  /* one payment, one phone, two submissions */
  payA:     evRow({ name: 'ZZ Odalys Brackenridge', phone: '7705550121', L: samePayL }),
  payB:     evRow({ ref: form(904), name: 'ZZ Odalys Brackenridge', phone: '7705550121', L: samePayL }),
  /* no surname on the only name there is */
  noSur:    evRow({ name: 'Wrenlowe', phone: '7705550122' }),
  /* app history: a trustworthy app name with the same surname, and one with another surname */
  appOk:    evRow({ name: 'ZZ Tobiah Carrowmoor', phone: '7705550123' }),
  appBad:   evRow({ name: 'ZZ Ula Penhallow', phone: '7705550124' })
};
const gone = evRow({ name: 'ZZ Nobody Here', phone: '7705550198' });   /* in the snapshot, not in the queue */
const DNL = { bucket: 'DO_NOT_LINK', why: 'no paid ledger row matches', notes: '', order_ref: '', ledger_tab: '', delta_days: '',
  ledger_due: '', already_in_app: 'no', name: 'ZZ Quorra Nobody', last4: '0199', phone_key: '7705550199', prior_package: '',
  order_date: '2025-10-02', ledger_name: '', ledger_date: '', ledger_paid: '', evidence: '' };
const EVIDENCE = [...Object.values(E), DNL];
/* The snapshot: every row once, except `moved` (its row is no longer at idx 500) and `changed`
   (the row at its position now says a different amount). */
const SNAPSHOT = [...new Set([...Object.values(E), gone].map((r) => r._L))]
  .filter((L) => L !== E.moved._L)
  .map((L) => (L === changedL ? { ...L, paid: 300 } : L));

/* The app's own paid history (read only): two paid orders for appOk (same surname), one for appBad. */
const APP_ORDERS = [
  { id: 'ord_app1', customer_name: 'ZZ Tobias Carrowmoor', phone: '(770) 555-0123', data_mode: 'PRODUCTION', archived_at: null, created_at: '2099-01-01T00:00:00Z' },
  { id: 'ord_app2', customer_name: 'ZZ T. Carrowmoor', phone: '770-555-0123', data_mode: 'PRODUCTION', archived_at: null, created_at: '2098-01-01T00:00:00Z' },
  { id: 'ord_app3', customer_name: 'ZZ Ula Stravinsk', phone: '7705550124', data_mode: 'PRODUCTION', archived_at: null, created_at: '2099-01-01T00:00:00Z' }
];
const APP_REVENUE = APP_ORDERS.map((o, i) => ({ id: 'rev_app' + i, order_id: o.id, status: 'RECEIVED', received_cents: 29500, data_mode: 'PRODUCTION' }));
const APP = appHistoryFrom(APP_ORDERS, APP_REVENUE);

const RECORDS = [
  rec(E.yes, 'YES'), rec(E.unconf, 'YES', 'HIGH', false), rec(E.review, 'REVIEW'), rec(E.no, 'NO'), rec(E.undec, 'UNDECIDED'),
  rec(E.seasonA, 'YES'), rec(E.seasonB, 'YES'), rec(E.dupLgA, 'YES'), rec(E.dupLgB, 'YES'), rec(E.revYes, 'YES'),
  rec(E.mism, 'YES', 'HIGH'), rec(E.unpaid, 'YES'), rec(E.merged, 'YES'), rec(gone, 'YES'), rec(E.moved, 'YES'), rec(E.changed, 'YES'),
  rec(E.surA, 'YES'), rec(E.surB, 'YES'), rec(E.payA, 'YES'), rec(E.payB, 'YES'), rec(E.noSur, 'YES'), rec(E.appOk, 'YES'), rec(E.appBad, 'YES')
];
const R = Object.fromEntries(Object.entries(E).map(([k, r]) => [k, RECORDS.find((x) => x.order_ref === r.order_ref && x.ledger_ref === refOf(r))]));
R.gone = RECORDS.find((x) => x.order_ref === gone.order_ref);
const TEXT = exportText(RECORDS);
const OPTS = { now: NOW, ledgerSnapshot: SNAPSHOT, appHistory: APP };
const reasonIn = (plan, r) => { for (const k of ['rejected', 'stale', 'conflicts']) { const f = (plan[k] || []).find((x) => x.key === r.key); if (f) return f.reason; } return undefined; };
const rowIn = (plan, list, r) => ((plan[list] || []).find((x) => x.key === r.key));

/* ---------------------------------------------------------------- sha256 -------------------- */
console.log('\n== the planner\'s own sha256 is SHA-256 ==');
{
  const inputs = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'a'.repeat(1000), 'ZZ Ávery | 2025 | ünïcode ☃', TEXT];
  ok('matches node:crypto on ' + inputs.length + ' inputs incl. block boundaries and UTF-8',
     inputs.every((s) => sha256Hex(s) === createHash('sha256').update(s, 'utf8').digest('hex')));
  eq('money is integer cents, never floats', [centsFromText('295'), centsFromText(152.5), centsFromText('$1,234.56'), centsFromText(''), centsFromText('n/a'), centsFromText(0)],
     [29500, 15250, 123456, null, null, 0]);
  eq('a merged form uses the date delta_days points at', purchaseDate(E.merged), '2025-10-01');
}

/* ---------------------------------------------------------------- the snapshot ---------------- */
console.log('\n== ledger_ref resolves against the saved snapshot, the way the review page built it ==');
{
  ok('the hash recomputed from a snapshot row equals the review page\'s hash of the queue row',
     Object.values(E).every((r) => snapshotRowHash(r._L) === ledgerContentHash(r)));
  const idx = indexSnapshot(SNAPSHOT);
  ok('an unchanged row resolves', resolveLedgerRef(refOf(E.yes), idx) === E.yes._L);
  ok('a position with no row does not resolve', resolveLedgerRef(refOf(E.moved), idx) === null);
  ok('a row whose contents changed does not resolve', resolveLedgerRef(refOf(E.changed), idx) === null);
  ok('the right position in another tab does not resolve', resolveLedgerRef(refOf(E.yes).replace(':2025:', ':2024:'), idx) === null);
  ok('two rows at one position do not resolve', resolveLedgerRef(refOf(E.yes), indexSnapshot([...SNAPSHOT, { ...E.yes._L }])) === null);
  ok('the position is the snapshot idx, not the live sheet row', resolveLedgerRef(refOf(E.yes).replace(':r' + E.yes._L.idx + ':', ':r' + (E.yes._L.idx + 1000) + ':'), idx) === null);
}

/* ---------------------------------------------------------------- parseDecisions ------------ */
console.log('\n== parseDecisions is strict, and takes exactly the review page\'s export ==');
{
  const d = parseDecisions(TEXT);
  eq('a valid export parses', d.decisions.length, RECORDS.length);
  eq('  and its sha256 is of the canonical payload, which for the review page\'s own text is its bytes', [d.sha256, d.canonical_bytes],
     [createHash('sha256').update(TEXT).digest('hex'), true]);
  const re = JSON.stringify(JSON.parse(TEXT));
  eq('  reformatting (the same payload on one line) does not change the fingerprint', parseDecisions(re).sha256, d.sha256);
  const flip = TEXT.replace('"decision": "NO"', '"decision": "REVIEW"').replace(/("HIGH": \{\s*"YES": \d+,\s*"REVIEW": )(\d+)(,\s*"NO": )(\d+)/,
    (m, a, r, b2, n) => a + (Number(r) + 1) + b2 + (Number(n) - 1));
  ok('  any change of substance does', parseDecisions(flip).sha256 !== d.sha256);
  const bad = (label, text, re) => {
    let msg = null; try { parseDecisions(text); } catch (e) { msg = e.message; }
    ok(label, msg !== null && re.test(msg), msg);
  };
  const doc = () => JSON.parse(TEXT);
  const mut = (f) => { const x = doc(); f(x); return JSON.stringify(x); };
  bad('not JSON is refused', '{nope', /not JSON/);
  bad('a bare array (the older export shape) is refused', JSON.stringify(RECORDS), /must be an object/);
  bad('"records" instead of "decisions" is refused', mut((x) => { x.records = x.decisions; delete x.decisions; }), /unknown top-level field "records"/);
  bad('an unknown top-level field is refused', mut((x) => { x.extra = 1; }), /unknown top-level field/);
  bad('a missing exported_at is refused', mut((x) => { delete x.exported_at; }), /missing top-level field "exported_at"/);
  bad('an unknown record field is refused', mut((x) => { x.decisions[0].name = 'ZZ Someone'; }), /unknown field "name"/);
  bad('a per-record timestamp is refused (the export has none)', mut((x) => { x.decisions[0].decided_at = '2099-01-01T00:00:00Z'; }), /unknown field "decided_at"/);
  bad('a missing owner_confirmed is refused', mut((x) => { delete x.decisions[0].owner_confirmed; }), /missing "owner_confirmed"/);
  bad('owner_confirmed "true" (a string) is refused', mut((x) => { x.decisions[0].owner_confirmed = 'true'; }), /must be a boolean/);
  bad('a decision outside YES|REVIEW|NO|UNDECIDED is refused', mut((x) => { x.decisions[0].decision = 'MAYBE'; }), /decision must be one of/);
  bad('a confidence outside HIGH|REVIEW is refused', mut((x) => { x.decisions[0].confidence = 'MEDIUM'; }), /confidence must be one of/);
  bad('a key that is not order_ref|ledger_ref is refused', mut((x) => { x.decisions[0].key += 'x'; }), /key is not order_ref/);
  bad('a malformed ledger_ref is refused', mut((x) => { x.decisions[0].ledger_ref = 'ledger:2025:row3'; x.decisions[0].key = x.decisions[0].order_ref + '|ledger:2025:row3'; }), /ledger_ref is not/);
  bad('unsorted decisions are refused', mut((x) => { x.decisions.reverse(); }), /not sorted by key/);
  bad('a duplicate key is refused', mut((x) => { x.decisions.splice(1, 0, { ...x.decisions[0] }); }), /duplicate key/);
  const asRef = (v) => mut((x) => { x.decisions[0].order_ref = v; x.decisions[0].key = v + '|' + x.decisions[0].ledger_ref; });
  bad('a phone as an order_ref is refused', asRef('770-555-0101'), /order_ref is neither/);
  bad('a name as an order_ref is refused', asRef('ZZ Avery Quillfeather'), /order_ref is neither/);
  bad('a form row in another spelling is refused', asRef('form row 252'), /order_ref is neither/);
  ok('an archived id whose hex holds a 10-digit run is fine (real ids do)', (() => { try { parseDecisions(exportText([{ ...RECORDS[0],
    order_ref: 'ord_0123456789012abcdef0', key: 'ord_0123456789012abcdef0|' + RECORDS[0].ledger_ref }])); return true; } catch (e) { return e.message; } })() === true);
  bad('a ledger tab that is not a year is refused', mut((x) => { const r = x.decisions[0]; r.ledger_ref = r.ledger_ref.replace(':2025:', ':x25:'); r.key = r.order_ref + '|' + r.ledger_ref; }), /ledger_ref is not/);
  bad('counts that disagree with the decisions are refused', mut((x) => { x.counts.HIGH.YES += 1; }), /counts.HIGH.YES disagrees/);
  bad('counts.owner_confirmed that disagrees is refused', mut((x) => { x.counts.owner_confirmed -= 1; }), /counts.owner_confirmed disagrees/);
  bad('counts in another shape are refused', mut((x) => { x.counts = { total: x.decisions.length, YES: 3 }; }), /unknown field "YES"/);
  let err = null; try { parseDecisions(mut((x) => { x.decisions[0].name = 'ZZ Avery Quillfeather'; })); } catch (e) { err = e.message; }
  ok('an error names the record index, never the value', err && !/Quillfeather/.test(err), err);
}


/* ---------------------------------------------------------------- planImport ---------------- */
console.log('\n== planImport: the owner\'s answers, one rule at a time ==');
const decisions = parseDecisions(TEXT);
let plan = null;
try { plan = planImport(decisions, EVIDENCE, [], OPTS); } catch (e) { ok('planImport runs', false, e.message); }
/* Missing parts (an older planner) fail their own assertions instead of crashing the suite. */
plan = Object.assign({ create: [], parked: [], stored: [], noop: [], rejected: [], stale: [], conflicts: [], identities: [], meta: { counts: {} } }, plan || {});
{
  let threw = null; try { planImport(decisions, EVIDENCE, [], { now: NOW }); } catch (e) { threw = e.message; }
  ok('planImport refuses to plan without the saved snapshot', /ledgerSnapshot/.test(threw || ''), threw);
  const made = (r) => rowIn(plan, 'create', r);

  console.log('-- YES');
  ok('YES + owner_confirmed creates a CONFIRMED link', made(R.yes) && made(R.yes).link.state === 'CONFIRMED');
  eq('YES without owner confirmation is rejected', reasonIn(plan, R.unconf), 'NOT_OWNER_CONFIRMED');
  eq('UNDECIDED is rejected', reasonIn(plan, R.undec), 'DECISION_UNDECIDED');
  eq('a confidence that disagrees with the evidence bucket is rejected', reasonIn(plan, R.mism), 'CONFIDENCE_MISMATCH');
  eq('a ledger row with no positive paid amount is rejected', reasonIn(plan, R.unpaid), 'NO_PAID_AMOUNT');
  eq('a decision whose queue evidence is gone is rejected', reasonIn(plan, R.gone), 'EVIDENCE_NOT_FOUND');
  eq('a ledger_ref whose snapshot row is gone is stale', reasonIn(plan, R.moved), 'LEDGER_REF_STALE');
  eq('a ledger_ref whose snapshot row changed is stale', reasonIn(plan, R.changed), 'LEDGER_REF_STALE');
  ok('a REVIEW NEEDED row the owner confirmed YES is created', !!made(R.revYes));
  eq('a merged form links on the right order date, cents from the snapshot', made(R.merged) && [made(R.merged).link.order_date, made(R.merged).ledger.paid_cents], ['2025-10-01', 15250]);

  console.log('-- 1. NO is stored as REJECTED with provenance');
  const no = rowIn(plan, 'stored', R.no);
  ok('NO is stored, not dropped', !!no);
  eq('  as a REJECTED row for that phone, submission and ledger row', no && [no.link.state, no.link.phone_key, no.link.submission_key, no.link.ledger_fingerprint],
     ['REJECTED', E.no.phone_key, E.no.order_ref, R.no.ledger_ref]);
  const np = no ? JSON.parse(no.link.provenance) : {};
  eq('  its provenance carries the export sha256, the key and the evidence fingerprint', [np.export_sha256, np.key, np.evidence_fingerprint],
     [decisions.sha256, R.no.key, R.no.ledger_ref]);
  ok('  and it makes no identity (while YES phones do get one)', plan.identities.length > 0 && !plan.identities.some((i) => i.phone_key === E.no.phone_key));

  console.log('-- 2. REVIEW is parked as LATER');
  const parked = rowIn(plan, 'parked', R.review);
  eq('REVIEW is stored as LATER', parked && parked.link.state, 'LATER');
  ok('  never linked: no identity on the row, none for the phone', parked && parked.link.identity_id === null && !(plan.identities || []).some((i) => i.phone_key === E.review.phone_key));

  console.log('-- 3. decided_by BRAY, decided_at = exported_at');
  const decided = [...(plan.create || []), ...(plan.parked || []), ...(plan.stored || [])].map((r) => r.link);
  ok('every decided row (CONFIRMED, LATER and REJECTED) says BRAY at the export time',
     ['CONFIRMED', 'LATER', 'REJECTED'].every((st) => decided.some((l) => l.state === st)) && decided.every((l) => l.decided_by === 'BRAY' && l.decided_at === EXPORTED_AT),
     decided.map((l) => [l.decided_by, l.decided_at]));

  console.log('-- 4. app payment history is read, reported, never written');
  eq('appHistoryFrom: paid app orders by phone', Object.keys(APP).sort(), ['7705550123', '7705550124']);
  eq('  a consistent surname is trustworthy, with the latest name', APP['7705550123'] && [APP['7705550123'].trustworthy, APP['7705550123'].name], [true, 'ZZ Tobias Carrowmoor']);
  const twoNames = appHistoryFrom([...APP_ORDERS, { ...APP_ORDERS[0], id: 'ord_app4', customer_name: 'ZZ Tobias Elsewhere' }],
    [...APP_REVENUE, { id: 'rev_app4', order_id: 'ord_app4', status: 'RECEIVED', received_cents: 100, data_mode: 'PRODUCTION' }]);
  eq('  two surnames for one phone is not trustworthy', twoNames['7705550123'] && [twoNames['7705550123'].trustworthy, twoNames['7705550123'].name], [false, null]);
  const archivedOnly = appHistoryFrom([{ ...APP_ORDERS[0], archived_at: '2026-08-29T00:00:00Z' }], [APP_REVENUE[0]]);
  eq('  an archived import is not app history (the same order unarchived is)', [Object.keys(archivedOnly), Object.keys(appHistoryFrom([APP_ORDERS[0]], [APP_REVENUE[0]]))], [[], ['7705550123']]);
  const unpaidApp = appHistoryFrom(APP_ORDERS, APP_REVENUE.map((r) => ({ ...r, received_cents: 0 })));
  eq('  an order with nothing received is not app history (with money received it is)', [Object.keys(unpaidApp).length, Object.keys(APP).length], [0, 2]);
  ok('the app customer is linked (identity/history link only)', !!made(R.appOk));
  eq('  and reported as linked, app history already present', [made(R.appOk) && made(R.appOk).app_history_present, plan.meta && plan.meta.counts.create_app_history_present], [true, 1]);
  ok('the plan proposes no order, payment or revenue row', !JSON.stringify(planToSql(plan)).match(/INTO (orders|revenue_entries)\b/));

  console.log('-- 5. name precedence: app, then archived paid order, then order form; surname never guessed');
  const idOf = (phone) => (plan.identities || []).find((i) => i.phone_key === phone);
  eq('a trustworthy app name wins', idOf('7705550123') && [idOf('7705550123').name_source, idOf('7705550123').canonical_name], ['APP_CUSTOMER', 'ZZ Tobias Carrowmoor']);
  eq('then the archived paid order', idOf(E.yes.phone_key) && [idOf(E.yes.phone_key).name_source, idOf(E.yes.phone_key).canonical_name], ['HISTORICAL_ORDER', 'ZZ Avery Quillfeather']);
  eq('  also over an order form on the same phone', idOf(E.seasonA.phone_key) && idOf(E.seasonA.phone_key).name_source, 'HISTORICAL_ORDER');
  eq('then the order form, for an order that never entered the app', idOf(E.revYes.phone_key) && idOf(E.revYes.phone_key).name_source, 'ORDER_FORM');
  eq('a name with no surname: surname NULL and flagged, never guessed', idOf(E.noSur.phone_key) && [idOf(E.noSur.phone_key).surname, idOf(E.noSur.phone_key).surname_missing], [null, 1]);
  eq('surnameOf never guesses', [surnameOf('ZZ Avery Quillfeather'), surnameOf('Wrenlowe'), surnameOf('zz@example.test'), surnameOf('Mr. Quillfeather'), surnameOf('')],
     ['quillfeather', null, null, null, null]);
  ok('every link carries its identity\'s name_source', plan.create.length > 0 && plan.create.every((r) => ['APP_CUSTOMER', 'HISTORICAL_ORDER', 'ORDER_FORM', 'NONE'].includes(r.link.name_source)
     && r.link.name_source === (plan.identities.find((i) => i.id === r.link.identity_id) || {}).name_source));
  const names = [...Object.values(E), gone].flatMap((r) => [r.name, r.ledger_name, ...String(r.name).split(' ').slice(1)]).concat(APP_ORDERS.map((o) => o.customer_name));
  const linkText = JSON.stringify([...(plan.create || []), ...(plan.parked || []), ...(plan.stored || [])].map((c) => [c.link, c.ledger]));
  ok('no name reaches a link or ledger row (the identity holds it)', !names.some((n) => linkText.includes(n)));

  console.log('-- 6. several seasons, one identity; the conflicts that remain');
  ok('a second season for the same phone is NOT a conflict: both created', !!made(R.seasonA) && !!made(R.seasonB));
  ok('  one identity for the phone, both links on it', (plan.identities || []).filter((i) => i.phone_key === E.seasonA.phone_key).length === 1
     && made(R.seasonA) && made(R.seasonB) && made(R.seasonA).link.identity_id === made(R.seasonB).link.identity_id);
  eq('two different phones on one paid ledger row: both go to Bray', [reasonIn(plan, R.dupLgA), reasonIn(plan, R.dupLgB)], ['CONFLICT_LEDGER_ROW_TWO_PEOPLE', 'CONFLICT_LEDGER_ROW_TWO_PEOPLE']);
  eq('two surnames on one phone: both go to Bray', [reasonIn(plan, R.surA), reasonIn(plan, R.surB)], ['CONFLICT_SURNAME', 'CONFLICT_SURNAME']);
  eq('evidence surname against the trustworthy app surname: to Bray', reasonIn(plan, R.appBad), 'CONFLICT_SURNAME');
  eq('one payment claimed by two submissions: both go to Bray', [reasonIn(plan, R.payA), reasonIn(plan, R.payB)],
     ['CONFLICT_SAME_PAYMENT_TWO_SUBMISSIONS', 'CONFLICT_SAME_PAYMENT_TWO_SUBMISSIONS']);

  console.log('-- the report partitions every decision');
  const c = (plan.meta || {}).counts || {};
  eq('approved YES / create / no-op / rejected / parked / stored / stale / conflicts / production writes',
     [c.approved_yes, c.create, c.noop, c.rejected, c.parked, c.stored, c.stale, c.conflicts, c.production_writes], [19, 7, 0, 5, 1, 1, 2, 7, 0]);
  eq('  and they add up to every decision', c.create + c.noop + c.rejected + c.parked + c.stored + c.stale + c.conflicts, RECORDS.length);
  eq('identities: new, surname missing, by name source', [c.identities, c.identities_surname_missing, c.identities_by_name_source],
     [6, 1, { HISTORICAL_ORDER: 4, ORDER_FORM: 1, APP_CUSTOMER: 1 }]);
  tryOk('planImport is pure: the same inputs give the same plan', () => JSON.stringify(planImport(parseDecisions(TEXT), EVIDENCE, [], OPTS)) === JSON.stringify(plan));
  const dnlL = snap({ ledger_name: 'ZZ Quorra Nobody', paid: 100 });
  const dnlRow = { ...evRow({ name: 'ZZ Quorra Nobody', phone: '7705550199', L: dnlL }), bucket: 'DO_NOT_LINK' };
  tryOk('evidence that says DO NOT LINK is never linked', () => {
    const p = planImport(parseDecisions(exportText([rec(dnlRow, 'YES', 'HIGH')])), [dnlRow], [], { now: NOW, ledgerSnapshot: [dnlL] });
    return p.rejected.length === 1 && p.rejected[0].reason === 'EVIDENCE_DO_NOT_LINK';
  });
}

/* ---------------------------------------------------------------- the database -------------- */
console.log('\n== against the real schema, 0083 included, in memory ==');
const { raw } = freshDb();
raw.exec(readFileSync(DRAFT, 'utf8'));
{
  /* One real row in each protected table, and an audit trigger on every write to them. */
  ins(raw, 'orders', { id: 'ord_zz1', canonical_key: 'ord_zz1', customer_name: 'ZZ Avery Quillfeather', phone: '(770) 555-0101',
    address: '1 Invented Way, Ball Ground, GA', package: 'JUNIOR', order_status: 'COMPLETED', amount_due_cents: 29500, data_mode: 'PRODUCTION' });
  ins(raw, 'revenue_entries', { id: 'rev_zz1', order_id: 'ord_zz1', occurred_date: '2025-10-04', amount_cents: 29500, received_cents: 29500 });
  ins(raw, 'contact_consent_events', { id: 'cce_zz1', phone_key: '7705550101', scope: 'MARKETING_TEXT', action: 'OPT_OUT',
    method: 'ZZ', recorded_by: 'ZZ', occurred_at: NOW, recorded_at: NOW });
  ins(raw, 'reorder_opportunities', { id: 'rro_zz1', phone_key: '7705550101', season: '2099-00', evidence: 'APP_PAID', policy_json: '{}',
    created_at: NOW, updated_at: NOW });
  raw.exec('CREATE TEMP TABLE protected_writes (tbl TEXT, op TEXT)');
  for (const t of PROTECTED_TABLES) for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
    raw.exec(`CREATE TEMP TRIGGER zz_audit_${t}_${op} AFTER ${op} ON main.${t} BEGIN INSERT INTO protected_writes VALUES ('${t}', '${op}'); END`);
  }
  const snapshotOf = () => PROTECTED_TABLES.map((t) => JSON.stringify(raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
  const before = snapshotOf();
  const throws = (s) => { try { raw.exec(s); return null; } catch (e) { return e.message; } };
  const applyAll = (stmts) => { for (const s of stmts) { const e = throws(s); if (e) return e + ' in ' + s.slice(0, 60); } return true; };
  const links = () => raw.prepare('SELECT * FROM purchase_evidence_links ORDER BY id').all();
  const identities = () => { try { return raw.prepare('SELECT * FROM customer_identities ORDER BY id').all(); } catch (e) { return []; } };
  const existing = () => ({ links: links(), identities: identities() });
  const byState = () => Object.fromEntries(['CONFIRMED', 'LATER', 'REJECTED', 'SUGGESTED'].map((k) => [k, links().filter((l) => l.state === k).length]).filter(([, n]) => n));

  const sql = planToSql(plan);
  ok('every proposed statement writes only ' + WRITES.join(' / '),
     sql.length > 0 && sql.every((s) => new RegExp('^(INSERT (OR IGNORE )?INTO|UPDATE) (' + WRITES.join('|') + ') ').test(s)), sql.map((s) => s.slice(0, 40)));
  ok('no proposed statement names a protected table', !sql.some((s) => PROTECTED_TABLES.some((t) => new RegExp('\\b' + t + '\\b').test(s))));
  const applied = applyAll(sql);
  ok('the proposed SQL applies to the draft schema', applied === true, applied);
  eq('rows by state: 7 CONFIRMED, 1 LATER, 1 REJECTED', byState(), { CONFIRMED: 7, LATER: 1, REJECTED: 1 });
  eq('6 identities, one per phone', identities().length, 6);
  ok('identities are unique per phone', identities().length > 0 && new Set(identities().map((i) => i.phone_key)).size === identities().length);
  ok('every row has provenance with the export sha256', links().every((r) => JSON.parse(r.provenance).export_sha256 === decisions.sha256));

  /* Re-running is a no-op. */
  tryOk('re-running: nothing to create, park or store; the 9 decided rows are no-ops', () => {
    const again = planImport(decisions, EVIDENCE, existing(), { ...OPTS, now: '2099-02-02T00:00:00.000Z' });
    return again.create.length === 0 && again.parked.length === 0 && again.stored.length === 0 && again.noop.length === 9
      && planToSql(again).length === 0 && again.identities.length === 0;
  });

  /* A second export, days later: resolve the parked row, answer NO's evidence differently, add a season. */
  const noNewLedger = evRow({ ref: form(910), name: 'ZZ Zephyrine Pellingham', phone: E.no.phone_key, snap: { tab: '2026', date: '2026-01-20', date_text: '1/20 zz' } });
  const noOtherPhone = evRow({ ref: form(911), name: 'ZZ Zephyrine Pellingham', phone: '7705550130', L: E.no._L });
  const season3 = evRow({ ref: form(912), name: 'ZZ Avery Quillfeather', phone: E.yes.phone_key, snap: { tab: '2026', date: '2026-02-02', date_text: '2/2 zz' } });
  const season3Other = evRow({ ref: form(913), name: 'ZZ Avery Otherfield', phone: E.seasonA.phone_key, snap: { tab: '2026', date: '2026-02-03', date_text: '2/3 zz' } });
  const EV2 = [...EVIDENCE, noNewLedger, noOtherPhone, season3, season3Other];
  const SNAP2 = [...SNAPSHOT, noNewLedger._L, season3._L, season3Other._L];
  const second = (records) => planImport(parseDecisions(exportText(records, '2099-03-03T00:00:00.000Z')), EV2, existing(), { ...OPTS, ledgerSnapshot: SNAP2, now: '2099-03-03T00:00:00.000Z' });
  let p2 = null;
  try {
    p2 = second([rec(E.review, 'YES'), rec(E.no, 'YES'), rec(noNewLedger, 'YES'), rec(noOtherPhone, 'YES'), rec(season3, 'YES'),
      rec(season3Other, 'YES'), rec(E.yes, 'NO')]);
  } catch (e) { ok('the second export plans', false, e.message); }
  p2 = Object.assign({ create: [], parked: [], stored: [], noop: [], rejected: [], stale: [], conflicts: [], identities: [], meta: { counts: {} } }, p2 || {});
  const R2 = (r) => rec(r, 'YES');
  console.log('-- a later export');
  eq('a parked row answered YES is resolved to CONFIRMED (an UPDATE, not a new row)', rowIn(p2, 'create', R2(E.review)) && rowIn(p2, 'create', R2(E.review)).kind, 'RESOLVE');
  eq('the exact evidence the owner said NO to never comes back', reasonIn(p2, R2(E.no)), 'CONFLICT_PREVIOUSLY_REJECTED');
  ok('  but a different ledger row for that phone may be linked', !!rowIn(p2, 'create', R2(noNewLedger)));
  ok('  and a different phone and submission on that ledger row may be linked', !!rowIn(p2, 'create', R2(noOtherPhone)));
  const s3 = rowIn(p2, 'create', R2(season3));
  ok('a new season for a linked phone lands on the existing identity', s3 && s3.on_existing_identity === true && s3.link.identity_id === identities().find((i) => i.phone_key === E.yes.phone_key).id);
  ok('  and makes no second identity', !!s3 && !p2.identities.some((i) => i.phone_key === E.yes.phone_key));
  eq('a new season whose surname disagrees with the identity goes to Bray', reasonIn(p2, R2(season3Other)), 'CONFLICT_SURNAME');
  eq('NO on an already CONFIRMED link is a changed answer: to Bray', reasonIn(p2, rec(E.yes, 'NO')), 'CONFLICT_EXISTING_DECISION');
  const beforeSecond = JSON.stringify(links());
  const sql2 = planToSql(p2);
  const applied2 = applyAll(sql2);
  ok('the second export applies, and changes something', sql2.length > 0 && applied2 === true && JSON.stringify(links()) !== beforeSecond, applied2);
  const reviewRow = links().find((l) => l.submission_key === E.review.order_ref);
  eq('  the parked row is CONFIRMED, keeps its first decision, records the resolution', reviewRow && [reviewRow.state, reviewRow.decided_at, reviewRow.resolved_at, !!reviewRow.resolved_batch],
     ['CONFIRMED', EXPORTED_AT, '2099-03-03T00:00:00.000Z', true]);
  eq('  the Quillfeather identity now carries two paid purchases', links().filter((l) => l.phone_key === E.yes.phone_key && l.state === 'CONFIRMED').length, 2);
  for (const s of rollbackSql(p2.meta ? p2.meta.import_batch : 'none')) throws(s);
  eq('rolling back the second export restores the first exactly (parked row back to LATER)', !!(p2.meta && p2.meta.import_batch) && JSON.stringify(links()) === beforeSecond, true);

  /* NO on a parked row, then rolled back: the one way a REJECTED row returns to LATER. */
  let p3 = null; try { p3 = second([rec(E.review, 'NO')]); } catch (e) { ok('the NO export plans', false, e.message); }
  eq('NO on a parked row resolves it to REJECTED', p3 && rowIn(p3, 'stored', rec(E.review, 'NO')) && [rowIn(p3, 'stored', rec(E.review, 'NO')).kind, p3.meta.counts.stored_resolved_parked], ['RESOLVE', 1]);
  if (p3) applyAll(planToSql(p3));
  eq('  applied', (links().find((l) => l.submission_key === E.review.order_ref) || {}).state, 'REJECTED');
  if (p3) for (const s of rollbackSql(p3.meta.import_batch)) throws(s);
  eq('  and its rollback returns it to LATER', (links().find((l) => l.submission_key === E.review.order_ref) || {}).state, 'LATER');

  /* The schema holds the same lines. */
  const yesRow = rowIn(plan, 'create', R.yes) || { link: {}, ledger: {} };
  const ex = links().find((r) => r.decision_key === R.yes.key) || {};
  const linkSql = (link) => planToSql({ create: [{ kind: 'CREATE', ledger: yesRow.ledger, link }], identities: [] }).pop();
  ok('a ledger evidence row can never be edited', /LEGACY_LEDGER_READ_ONLY/.test(throws('UPDATE legacy_ledger_rows SET paid_cents = 1') || ''));
  ok('a link can never change phone', /EVIDENCE_LINK_IDENTITY/.test(throws(`UPDATE purchase_evidence_links SET phone_key = '7705550150' WHERE id = '${ex.id}'`) || ''));
  ok('a link can never change its first decision', /EVIDENCE_LINK_IDENTITY/.test(throws(`UPDATE purchase_evidence_links SET decided_at = '2000-01-01' WHERE id = '${ex.id}'`) || ''));
  ok('an identity can never change phone', /IDENTITY_PHONE_FIXED/.test(throws(`UPDATE customer_identities SET phone_key = '7705550150'`) || ''));
  const noRow = links().find((l) => l.state === 'REJECTED') || {};
  ok('a REJECTED row can never come back on its own', /EVIDENCE_LINK_REJECTED/.test(throws(`UPDATE purchase_evidence_links SET state = 'CONFIRMED' WHERE id = '${noRow.id}'`) || ''));
  const dupMsg = throws(linkSql({ ...yesRow.link, id: 'pel_zzdup', decision_key: form(990) + '|' + yesRow.link.ledger_fingerprint, submission_key: form(990), phone_key: '7705550150' }));
  ok('a second CONFIRMED link on one ledger row is refused by the schema', /UNIQUE/.test(dupMsg || ''), dupMsg);
  const parkedRival = throws(linkSql({ ...yesRow.link, id: 'pel_zzlater', decision_key: form(991) + '|' + yesRow.link.ledger_fingerprint, submission_key: form(991), phone_key: '7705550151',
    state: 'LATER', decision: 'REVIEW', identity_id: null, name_source: null }));
  ok('  but a parked rival on that ledger row is allowed (it claims nothing)', parkedRival === null, parkedRival);
  const rejLedger = (links().find((l) => l.state === 'REJECTED') || {}).ledger_fingerprint;
  const noIdentity = throws(linkSql({ ...yesRow.link, id: 'pel_zznoid', decision_key: form(992) + '|' + rejLedger, submission_key: form(992), phone_key: '7705550152',
    ledger_fingerprint: rejLedger, identity_id: null }));
  ok('a CONFIRMED link without an identity is refused', /CHECK|constraint/i.test(noIdentity || ''), noIdentity);
  const fkMsg = throws(linkSql({ ...yesRow.link, id: 'pel_zzfk', decision_key: form(993) + '|ledger:2025:r99999:0badf00d', submission_key: form(993), phone_key: '7705550153', ledger_fingerprint: 'ledger:2025:r99999:0badf00d' }));
  ok('a link to a ledger row that is not evidence is refused (foreign key)', /FOREIGN KEY/.test(fkMsg || ''), fkMsg);
  const importDated = throws(linkSql({ ...yesRow.link, id: 'pel_zzimp', decision_key: form(994) + '|' + rejLedger, submission_key: form(994), phone_key: '7705550154',
    ledger_fingerprint: rejLedger, order_date: '2026-08-29' }));
  ok('the schema refuses a CONFIRMED link dated on the import date', /CHECK|constraint/i.test(importDated || ''), importDated);
  const wrongState = throws(linkSql({ ...yesRow.link, id: 'pel_zzstate', decision_key: form(995) + '|' + rejLedger, submission_key: form(995), phone_key: '7705550155',
    ledger_fingerprint: rejLedger, decision: 'REVIEW' }));
  ok('the schema refuses a CONFIRMED link whose decision is not YES', /CHECK|constraint/i.test(wrongState || ''), wrongState);
  const moved = throws(`INSERT INTO legacy_ledger_rows SELECT 'llr_zzpos', 'ledger:' || ledger_tab || ':r' || ledger_row_index || ':0badf00d', ledger_tab, ledger_row_index, '0badf00d',
    name_text, ledger_date, package_text, due_cents, paid_cents, canceled, free, no_contact, source, decisions_sha256, decided_by, decided_at, import_batch, provenance, data_mode, created_at
    FROM legacy_ledger_rows LIMIT 1`);
  ok('a different ledger row at a taken snapshot position is refused (UNIQUE position)', /UNIQUE/.test(moved || ''), moved);
  throws("DELETE FROM purchase_evidence_links WHERE id = 'pel_zzlater'");

  /* Rollback the first batch. */
  for (const s of rollbackSql(plan.meta ? plan.meta.import_batch : 'none')) throws(s);
  const identityTable = throws('SELECT COUNT(*) FROM customer_identities') === null;
  eq('rollbackSql undoes the first import: no links, identities or ledger rows left',
     [identityTable, links().length, identities().length, raw.prepare('SELECT COUNT(*) n FROM legacy_ledger_rows').get().n], [true, 0, 0, 0]);

  eq('SEPARATION: nothing wrote to ' + PROTECTED_TABLES.join(', '), raw.prepare('SELECT COUNT(*) n FROM protected_writes').get().n, 0);
  ok('  and every protected row is exactly as it was', JSON.stringify(snapshotOf()) === JSON.stringify(before));
}

console.log('\n== SEPARATION in the source: the importer cannot write consent, reorders, orders or revenue ==');
{
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
  const lib = strip(readFileSync(join(ROOT, 'functions/_lib/legacy-linkage.mjs'), 'utf8'));
  const script = strip(readFileSync(join(ROOT, 'scripts/legacy-linkage-import.mjs'), 'utf8'));
  const draft = readFileSync(DRAFT, 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  for (const [name, src] of [['legacy-linkage.mjs', lib], ['legacy-linkage-import.mjs', script], ['draft 0083', draft]]) {
    const hits = PROTECTED_TABLES.filter((t) => new RegExp('(INSERT|UPDATE|DELETE|REPLACE|INTO|FROM|ON|TABLE)\\s+(OR\\s+\\w+\\s+)?(INTO\\s+)?' + t + '\\b', 'i').test(src));
    eq(name + ' has no statement touching a protected table', hits, []);
  }
  ok('the planner imports nothing and opens no database', !/^\s*import\s/m.test(lib) && !/\.prepare\(|\.batch\(|\bdb\./.test(lib));
  ok('the script opens no database or subprocess', !/child_process|node:sqlite|wrangler d1 execute/.test(script));
  ok('  and its only network call is the one endpoint, on --apply', (script.match(/fetch\(/g) || []).length === 1
     && /fetch\(api \+ '\/api\/operator\/legacy-links'/.test(script));
  const rr = readFileSync(join(ROOT, 'functions/_lib/repeat-revenue.mjs'), 'utf8');
  /* Repeat Revenue 2 reads CONFIRMED links as paid-purchase evidence (HISTORY_LINKED). It only
     reads them: no statement of it writes the evidence tables, and it never imports the planner. */
  ok('eligibility, opt-out, open-order and timing stay in repeat-revenue.mjs, which only READS CONFIRMED links',
     /l\.state = 'CONFIRMED'/.test(rr) && !/legacy-linkage/.test(rr) && /optOutFrom/.test(rr)
     && !/(INSERT\s+(OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM|REPLACE\s+INTO)\s+(purchase_evidence_links|customer_identities|legacy_ledger_rows)\b/i.test(rr));
}

/* ---------------------------------------------------------------- the draft ----------------- */
console.log('\n== 0083 follows 0082 exactly once, and it only adds ==');
{
  /* Composed with later releases (profit sensors adds 0084), 0083 is no longer the LAST migration;
     what must hold is that it exists once, right after the live 0082, and nothing later reuses or
     precedes its number. */
  const live = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const at = live.indexOf('0083_legacy_linkage.sql');
  ok('0083_legacy_linkage.sql is a migration', at >= 0);
  eq('  it is the only 0083', live.filter((f) => f.startsWith('0083_')), ['0083_legacy_linkage.sql']);
  eq('  numbered right after 0082 (0082_fill_my_space, live)', live[at - 1], '0082_fill_my_space.sql');
  ok('  every later migration is numbered after it', live.slice(at + 1).every((f) => Number(f.slice(0, 4)) > 83), live.slice(at + 1));
  ok('no draft directory is left behind', !existsSync(join(ROOT, 'migrations-draft')));
  const sql = readFileSync(DRAFT, 'utf8');
  ok('its header says it adds tables and drops or rewrites nothing', /ADDS THREE TABLES/.test(sql.slice(0, 400)) && /Drops nothing, rewrites nothing/.test(sql.slice(0, 400)));
  ok('it has an identity table: one per phone', /CREATE TABLE IF NOT EXISTS customer_identities[\s\S]*phone_key\s+TEXT NOT NULL UNIQUE/.test(sql));
  ok('no block comments at all (so no semicolon inside one)', !/\/\*/.test(sql));
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  ok('it drops no table and deletes or rewrites no data', !/DROP\s+TABLE|^\s*DELETE|^\s*UPDATE\s/im.test(stmts.replace(/BEGIN[\s\S]*?END;/g, '')));
  ok('every DROP TRIGGER is immediately re-created',
     [...stmts.matchAll(/DROP TRIGGER IF EXISTS (\w+)/g)].every((m) => new RegExp('CREATE TRIGGER ' + m[1]).test(stmts)));
  const again = freshDb(); let twice = true;
  try { again.raw.exec(sql); } catch (e) { twice = e.message; }
  ok('it is re-runnable (IF NOT EXISTS, trigger idiom)', twice === true, twice);
  const exp = readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8');
  ok('all three tables are exported with their rows', ['customer_identities', 'purchase_evidence_links', 'legacy_ledger_rows']
     .every((t) => new RegExp('^\\s{2}' + t + ": 'SELECT \\* FROM " + t, 'm').test(exp)));
}

console.log('\n== the endpoint\'s locks, offline (validateLegacyLinkRows) ==');
{
  const body = importBody(plan, { decisionsText: TEXT });
  const v = validateLegacyLinkRows(body, {}, decisions);
  eq('the planned body is clean against an empty database', [v.problems.length, v.counts.new.links, v.counts.new.identities], [0, 9, 6]);
  const applied = { ledger_rows: body.rows.ledger_rows, identities: body.rows.identities, links: body.rows.links };
  const again = validateLegacyLinkRows(body, applied);
  eq('against itself: everything PRESENT, nothing new (idempotent)', [again.problems.length, again.counts.new.links, again.counts.present.links], [0, 0, 9]);
  const t = (f) => { const b = JSON.parse(JSON.stringify(body)); f(b); return validateLegacyLinkRows(b, {}).problems.map((p) => p.reason); };
  ok('DECISION LOCK: a LATER row sent as CONFIRMED', t((b) => { const l = b.rows.links.find((x) => x.state === 'LATER'); l.state = 'CONFIRMED'; }).includes('DECISION_LOCK'));
  ok('DECISION LOCK: a NO sent as LATER', t((b) => { const l = b.rows.links.find((x) => x.state === 'REJECTED'); l.state = 'LATER'; }).includes('DECISION_LOCK'));
  ok('DECISION LOCK: owner_confirmed 0', t((b) => { b.rows.links[0].owner_confirmed = 0; }).includes('DECISION_LOCK'));
  ok('DECISION LOCK: a resolution is not accepted by this release', t((b) => { b.rows.links[0].resolved_batch = 'x'; }).includes('INVALID_RESOLUTION'));
  ok('EVIDENCE LOCK: a link whose ledger row is missing', t((b) => { b.rows.ledger_rows.shift(); }).includes('EVIDENCE_LOCK'));
  ok('the import-date guard holds at the endpoint too', t((b) => { b.rows.links.find((x) => x.state === 'CONFIRMED').order_date = '2026-08-29'; }).includes('NO_ORDER_DATE'));
  ok('an unknown column is refused', t((b) => { b.rows.links[0].customer_name = 'ZZ X'; }).includes('INVALID_COLUMNS'));
  const L0 = body.rows.ledger_rows[0];
  const stale = validateLegacyLinkRows(body, { ledger_rows: [{ ...L0, fingerprint: L0.fingerprint.replace(/:[0-9a-f]{8}$/, ':0badf00d') }] });
  ok('STALE: a different fingerprint already at that snapshot position', stale.problems.some((p) => p.table === 'ledger_rows' && p.reason === 'STALE_LEDGER_ROW')
     && stale.problems.some((p) => p.table === 'links' && p.reason === 'STALE_LEDGER_ROW'));
  ok('problems name records by id and key, never a name', !JSON.stringify(stale.problems).match(/Quillfeather|Oakhurst|Carrowmoor/));
  const x = (f) => { const b = JSON.parse(JSON.stringify(body)); f(b); return validateLegacyLinkRows(b, {}, decisions).problems.map((p) => p.reason); };
  ok('EXPORT LOCK: a decision flipped against the export (NO sent as REVIEW, provenance and all)', x((b) => {
    const l = b.rows.links.find((r) => r.state === 'REJECTED'); l.state = 'LATER'; l.decision = 'REVIEW';
    const p = JSON.parse(l.provenance); p.decision = 'REVIEW'; l.provenance = JSON.stringify(p); }).includes('NOT_IN_APPROVED_EXPORT'));
  ok('EXPORT LOCK: a link whose key the export does not have', x((b) => {
    const l = b.rows.links.find((r) => r.state === 'REJECTED'); const sub = 'form row FORM-ROW-999';
    l.submission_key = sub; l.decision_key = sub + '|' + l.ledger_fingerprint; l.id = 'pel_' + sha256Hex(l.phone_key + '|' + l.decision_key).slice(0, 20);
    const p = JSON.parse(l.provenance); p.key = l.decision_key; p.submission_key = sub; l.provenance = JSON.stringify(p); }).includes('NOT_IN_APPROVED_EXPORT'));
  ok('EXPORT LOCK: one decision sent as two links', x((b) => { b.rows.links.push({ ...b.rows.links[0] }); }).some((r) => r === 'NOT_IN_APPROVED_EXPORT' || r === 'INVALID_DUPLICATE'));
  eq('EXPORT LOCK: an export that does not hash to decisions_sha256 is fatal', validateLegacyLinkRows(body, {}, { ...decisions, sha256: '0'.repeat(64) }).fatal,
     'decisions_export does not hash to decisions_sha256');
  eq('importBody refuses to build a body without the export text', (() => { try { importBody(plan); return 'built'; } catch (e) { return 'refused'; } })(), 'refused');
  const rbOk = { links_by_state: { CONFIRMED: 7, LATER: 1, REJECTED: 1 }, ledger_rows: { requested: 9, in_database: 9 }, identities: { requested: 6, in_database: 6 }, links: { requested: 9, in_database: 9 } };
  eq('READ-BACK: a database that holds what was approved matches', readBackMismatches(rbOk, { create: 7, review: 1, no: 1 }, 0), []);
  eq('READ-BACK: one CONFIRMED short, one row missing: both named',
     readBackMismatches({ ...rbOk, links_by_state: { CONFIRMED: 6, LATER: 1, REJECTED: 1 }, links: { requested: 9, in_database: 8 } }, { create: 7, review: 1, no: 1 }, 1),
     ['CONFIRMED in the database 6, expected 7', 'links in the database 8 of 9 requested', 'missing 1']);
}

/* ---------------------------------------------------------------- the script ---------------- */
console.log('\n== scripts/legacy-linkage-import.mjs ==');
{
  const SCRIPT = join(ROOT, 'scripts/legacy-linkage-import.mjs');
  const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: ROOT });
  const tmp = mkdtempSync(join(tmpdir(), 'hsf-ll1-zz-'));
  try {
    const csv = [COLS.join(','), ...EVIDENCE.map((r) => COLS.map((c) => '"' + String(r[c] ?? '').replace(/"/g, '""') + '"').join(','))].join('\n') + '\n';
    eq('the fixture CSV round-trips through parseCsv', parseCsv(csv).length, EVIDENCE.length);
    writeFileSync(join(tmp, 'legacy_review_queue.csv'), csv);
    writeFileSync(join(tmp, 'legacy_link_decisions.json'), TEXT);
    /* Stand-ins for the private parser and the app export, at their default places. */
    mkdirSync(join(tmp, 'scripts'));
    writeFileSync(join(tmp, 'scripts', 'ledger.mjs'), 'export function parseLedger() { return ' + JSON.stringify(SNAPSHOT) + '; }\n');
    mkdirSync(join(tmp, 'exports'));
    writeFileSync(join(tmp, 'exports', 'orders.json'), JSON.stringify({ ok: true, rows: APP_ORDERS }));
    writeFileSync(join(tmp, 'exports', 'revenue_entries.json'), JSON.stringify({ ok: true, rows: APP_REVENUE }));
    const dec = join(tmp, 'legacy_link_decisions.json');

    const ap = run(['--decisions', dec, '--evidence', tmp, '--apply']);
    ok('--apply without --api, --token-file and --expect refuses', ap.status === 3 && ap.stderr.includes('apply needs --api, --token-file and --expect; nothing was sent'), ap.stderr);
    const ap2 = run(['--decisions', dec, '--evidence', tmp, '--dry-run', '--apply']);
    ok('--apply beside --dry-run refuses', ap2.status !== 0 && /opposites/.test(ap2.stderr));
    const ap3 = run(['--decisions', dec, '--evidence', tmp, '--apply', '--api', 'https://example.invalid', '--token-file', dec, '--approved-sha', decisions.sha256, '--expect', 'create=1,review=1,no=1,rejected=1,conflicts=0']);
    ok('an apply to another machine needs a Time Travel --bookmark', ap3.status === 3 && /needs --bookmark/.test(ap3.stderr), ap3.stderr);
    const ap4 = run(['--decisions', dec, '--evidence', tmp, '--apply', '--api', 'http://127.0.0.1:1', '--token-file', dec, '--expect', 'create=1,review=1,no=1,rejected=1,conflicts=0']);
    ok('an apply without --approved-sha refuses before anything is sent', ap4.status === 3 && /--approved-sha/.test(ap4.stderr), ap4.stderr);
    ok('  and a refused apply writes nothing', !readdirSync(tmp).some((f) => f.endsWith('.sql')));
    const nodry = run(['--decisions', dec, '--evidence', tmp, '--now', NOW]);
    ok('without --dry-run it is still a dry run (the default)', nodry.status === 0 && /Production writes: 0/.test(nodry.stdout) && /dry run only/.test(nodry.stderr), nodry.stderr);
    for (const f of readdirSync(tmp).filter((x) => x.endsWith('.sql'))) rmSync(join(tmp, f));
    const inRepo = run(['--decisions', dec, '--evidence', join(ROOT, 'tests'), '--dry-run']);
    ok('an evidence dir inside the repository is refused', inRepo.status !== 0 && /inside the repository/.test(inRepo.stderr));
    const noParser = run(['--decisions', dec, '--evidence', tmp, '--dry-run', '--ledger-parser', join(tmp, 'nope.mjs')]);
    ok('no snapshot parser, no plan', noParser.status !== 0 && /no ledger snapshot parser/.test(noParser.stderr));

    const r = run(['--decisions', dec, '--evidence', tmp, '--dry-run', '--now', NOW]);
    ok('the dry run succeeds', r.status === 0, r.stderr);
    const lines = r.stdout.trim().split('\n');
    eq('stdout is exactly the nine aggregate lines, in order', lines.map((l) => l.split(':')[0]),
       ['Approved owner-confirmed YES', 'Would create', 'Already linked / no-op', 'Rejected', 'REVIEW parked', 'NO stored',
        'Stale evidence', 'Conflicts requiring Bray', 'Production writes']);
    eq('  with the plan\'s numbers', lines.map((l) => Number((l.split(': ')[1] || '').split(' ')[0])), [19, 7, 0, 5, 1, 1, 2, 7, 0]);
    ok('  "linked, app history already present" is reported', /1 linked, app history already present/.test(r.stdout), r.stdout);
    ok('  surname-missing identities are flagged', /1 identities with no surname, flagged/.test(r.stdout), r.stdout);
    ok('  conflicts by reason', /CONFLICT_SURNAME 3/.test(r.stdout) && /CONFLICT_LEDGER_ROW_TWO_PEOPLE 2/.test(r.stdout), r.stdout);
    eq('  and the last line is literal', lines[lines.length - 1], 'Production writes: 0');
    const leaks = [...EVIDENCE.map((x) => x.phone_key), ...EVIDENCE.map((x) => x.last4), ...RECORDS.map((x) => x.order_ref),
      'Quillfeather', 'Oakhurst', 'Carrowmoor', 'Wrenlowe', 'form row', 'ledger:', 'ord_'];
    ok('stdout and stderr carry no phone, last-4, order ref, key or name',
       !leaks.some((s) => (r.stdout + r.stderr).includes(s)), leaks.filter((s) => (r.stdout + r.stderr).includes(s)));
    const out = readdirSync(tmp).filter((f) => f.endsWith('.sql'));
    eq('the proposed SQL is written privately inside the evidence dir', out.length, 1);
    const sqlText = readFileSync(join(tmp, out[0] || 'none'), 'utf8');
    eq('  mode 600', (statSync(join(tmp, out[0])).mode & 0o777).toString(8), '600');
    ok('  it holds the exact statements planToSql proposes', planToSql(plan).every((s) => sqlText.includes(s)));
    ok('  and the rollback for its batch', plan.meta && sqlText.includes(rollbackSql(plan.meta.import_batch)[1]));
    const r2 = run(['--decisions', dec, '--evidence', tmp, '--dry-run', '--now', NOW]);
    ok('a second dry run proposes the same file (deterministic)', r2.status === 0 && readFileSync(join(tmp, out[0]), 'utf8') === sqlText);
    writeFileSync(join(tmp, 'bad.json'), TEXT.replace('"decision": "YES"', '"decision": "MAYBE"'));
    const badRun = run(['--decisions', join(tmp, 'bad.json'), '--evidence', tmp, '--dry-run']);
    ok('an invalid export stops the dry run', badRun.status !== 0 && /decision export rejected/.test(badRun.stderr), badRun.stderr);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  ok('the temporary fixture dir is gone', !existsSync(tmp));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
