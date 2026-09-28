/* LEGACY LINKAGE 1 — the dry-run import of the owner's link decisions (NON-PRODUCTION).
 *
 * Pure planner + an in-memory database (every migration, then the DRAFT 0082 from
 * migrations-draft/) + the script itself. Invented ZZ fixtures and 555-01xx phones only.
 *
 * What this suite holds:
 *   - only YES with owner_confirmed === true creates a link, and it carries provenance
 *   - REVIEW / NO / UNDECIDED / unconfirmed are rejected with the reason
 *   - a phone or a ledger row claimed twice is a conflict, and both claimants are rejected
 *   - re-running is a no-op, and a different existing link is a conflict
 *   - SEPARATION: linking never writes contact_consent_events, reorder_opportunities, orders or
 *     revenue_entries. It is identity plus paid-history evidence only.
 *   - the script prints aggregate counts only, writes SQL privately, and --apply refuses
 *   - the draft stays out of migrations/ so the gate and the deploy never apply it */

import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { freshDb, ins } from './_memory-db.mjs';
import {
  parseDecisions, planImport, planToSql, rollbackSql, ledgerContentHash, snapshotRowHash, indexSnapshot, resolveLedgerRef,
  sha256Hex, centsFromText, purchaseDate, parseCsv, WRITES, PROTECTED_TABLES
} from '../../functions/_lib/legacy-linkage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DRAFT = join(ROOT, 'migrations-draft', '0082_legacy_linkage.sql');
const NOW = '2099-01-02T03:04:05.000Z';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b }); }

/* ---------------------------------------------------------------- fixtures ------------------ */

/* The same chain as the private pipeline: a SNAPSHOT row (what parseLedger returns), the review
   QUEUE row written from it, and the EXPORT record whose ledger_ref the review page built from
   the queue row plus the snapshot position. */
const COLS = ['bucket', 'why', 'notes', 'order_ref', 'ledger_tab', 'delta_days', 'ledger_due', 'already_in_app', 'name', 'last4',
  'phone_key', 'prior_package', 'order_date', 'ledger_name', 'ledger_date', 'ledger_paid', 'evidence'];
const WHY_HIGH = 'paid ledger row and order form agree on surname, date and package';
let idxNo = 10;
function snap(o = {}) {
  return { tab: '2025', idx: o.idx ?? idxNo++, name_raw: o.ledger_name, date: o.date || '2025-10-04', date_text: o.date_text || '10/4 zz paid cash',
    due: o.due ?? 295, paid: o.paid ?? 295, canceled: false, freeish: false, no_contact: false, line: 'zz fixture line' };
}
function evRow(o) {
  const L = o.L || snap({ ledger_name: o.name, ...o.snap });
  const phone = o.phone;
  return { bucket: 'HIGH_CONFIDENCE', why: WHY_HIGH, notes: '', order_ref: o.ref, ledger_tab: L.tab, delta_days: '3',
    ledger_due: String(L.due ?? ''), already_in_app: 'no', name: o.name, last4: phone.slice(-4), phone_key: phone, prior_package: 'JUNIOR',
    order_date: '2025-10-01', ledger_name: L.name_raw, ledger_date: (L.date || '') + ' | ' + L.date_text.slice(0, 40),
    ledger_paid: String(L.paid ?? ''), evidence: 'zz fixture', _L: L, ...o.over };
}
/* The review page's ledgerRef(): tab, the snapshot idx, and the hash of the QUEUE row's columns. */
const refOf = (r) => 'ledger:' + r.ledger_tab + ':r' + r._L.idx + ':' + ledgerContentHash(r);
function rec(r, decision, confidence = 'HIGH', owner_confirmed = decision !== 'UNDECIDED') {
  const ledger_ref = refOf(r);
  return { key: r.order_ref + '|' + ledger_ref, order_ref: r.order_ref, ledger_ref, decision, confidence, owner_confirmed };
}
/* Byte for byte the review page's exportJson(). */
function exportText(records) {
  records = [...records].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const counts = { total: records.length, HIGH: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, REVIEW: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, owner_confirmed: 0 };
  for (const x of records) { counts[x.confidence][x.decision]++; if (x.owner_confirmed) counts.owner_confirmed++; }
  return JSON.stringify({ exported_at: '2099-01-01T00:00:00.000Z', counts, decisions: records }, null, 1) + '\n';
}

const sharedL = snap({ ledger_name: 'ZZ Tamsinelle Winterbourne', idx: 77 });
const changedL = snap({ ledger_name: 'ZZ Lowell Ferncastle' });
const E = {
  yes:      evRow({ ref: 'ord_fedcbafedcbafedcb001', name: 'ZZ Avery Quillfeather', phone: '7705550101' }),
  unconf:   evRow({ ref: 'ord_fedcbafedcbafedcb002', name: 'ZZ Blake Marrowdale', phone: '7705550102' }),
  review:   evRow({ ref: 'ord_fedcbafedcbafedcb003', name: 'ZZ Casey Thornwick', phone: '7705550103' }),
  no:       evRow({ ref: 'ord_fedcbafedcbafedcb004', name: 'ZZ Zephyrine Pellingham', phone: '7705550104' }),
  undec:    evRow({ ref: 'ord_fedcbafedcbafedcb005', name: 'ZZ Emery Voss', phone: '7705550105' }),
  dupPhA:   evRow({ ref: 'ord_fedcbafedcbafedcb006', name: 'ZZ Finley Oakhurst', phone: '7705550106' }),
  dupPhB:   evRow({ ref: 'form row FORM-ROW-901', name: 'ZZ Finley Oakhurst', phone: '7705550106', snap: { date: '2025-11-09', date_text: '11/9 zz' } }),
  dupLgA:   evRow({ ref: 'ord_fedcbafedcbafedcb007', name: 'ZZ Tamsinelle Winterbourne', phone: '7705550107', L: sharedL }),
  dupLgB:   evRow({ ref: 'ord_fedcbafedcbafedcb008', name: 'ZZ Tamsinelle Winterbourne', phone: '7705550108', L: sharedL }),
  revYes:   evRow({ ref: 'form row FORM-ROW-902', name: 'ZZ Harper Linwood', phone: '7705550109',
                    over: { bucket: 'REVIEW_NEEDED', why: 'package differs or unknown', prior_package: 'SOPHOMORE' } }),
  mism:     evRow({ ref: 'ord_fedcbafedcbafedcb009', name: 'ZZ Indigo Fairweather', phone: '7705550110',
                    over: { bucket: 'REVIEW_NEEDED', why: 'surname is similar, not identical' } }),
  unpaid:   evRow({ ref: 'ord_fedcbafedcbafedcb00a', name: 'ZZ Jules Brightwater', phone: '7705550111', snap: { paid: 0 } }),
  merged:   evRow({ ref: 'ord_fedcbafedcbafedcb00b', name: 'ZZ Kendall Ashgrove', phone: '7705550112', snap: { paid: 152.5 },
                    over: { order_date: '2025-09-20 2025-10-01 2025-10-20', delta_days: '3' } }),
  moved:    evRow({ ref: 'ord_fedcbafedcbafedcb00c', name: 'ZZ Kit Harrowgate', phone: '7705550113', snap: { idx: 500 } }),
  changed:  evRow({ ref: 'ord_fedcbafedcbafedcb00d', name: 'ZZ Lowell Ferncastle', phone: '7705550114', L: changedL })
};
const gone = evRow({ ref: 'ord_fedcbafedcbafedcb194', name: 'ZZ Nobody Here', phone: '7705550198' });   /* in the snapshot, not in the queue */
const DNL = { bucket: 'DO_NOT_LINK', why: 'no paid ledger row matches', notes: '', order_ref: '', ledger_tab: '', delta_days: '',
  ledger_due: '', already_in_app: 'no', name: 'ZZ Quorra Nobody', last4: '0199', phone_key: '7705550199', prior_package: '',
  order_date: '2025-10-02', ledger_name: '', ledger_date: '', ledger_paid: '', evidence: '' };
const EVIDENCE = [...Object.values(E), DNL];
/* The snapshot: every row once, except `moved` (its row is no longer at idx 500) and `changed`
   (the row at its position now says a different amount). */
const SNAPSHOT = [...new Set([...Object.values(E), gone].map((r) => r._L))]
  .filter((L) => L !== E.moved._L)
  .map((L) => (L === changedL ? { ...L, paid: 300 } : L));

const RECORDS = [
  rec(E.yes, 'YES'),
  rec(E.unconf, 'YES', 'HIGH', false),
  rec(E.review, 'REVIEW'),
  rec(E.no, 'NO'),
  rec(E.undec, 'UNDECIDED'),
  rec(E.dupPhA, 'YES'), rec(E.dupPhB, 'YES'),
  rec(E.dupLgA, 'YES'), rec(E.dupLgB, 'YES'),
  rec(E.revYes, 'YES', 'REVIEW'),
  rec(E.mism, 'YES', 'HIGH'),
  rec(E.unpaid, 'YES'),
  rec(E.merged, 'YES'),
  rec(gone, 'YES'),
  rec(E.moved, 'YES'),
  rec(E.changed, 'YES')
];
const TEXT = exportText(RECORDS);
const OPTS = { now: NOW, ledgerSnapshot: SNAPSHOT };
const reasonOf = (plan, r) => (plan.rejected.find((x) => x.key === r.key) || {}).reason;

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
  eq('  and its sha256 is of the exact bytes', d.sha256, createHash('sha256').update(TEXT).digest('hex'));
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
console.log('\n== planImport: only an owner-confirmed YES on an unchanged ledger row creates ==');
const decisions = parseDecisions(TEXT);
const plan = planImport(decisions, EVIDENCE, [], OPTS);
{
  const created = (r) => plan.create.find((c) => c.key === r.key);
  const [yes, unconf, review, no, undec, pA, pB, lA, lB, revYes, mism, unpaid, merged, missing, moved, changed] = RECORDS;
  let threw = null; try { planImport(decisions, EVIDENCE, [], { now: NOW }); } catch (e) { threw = e.message; }
  ok('planImport refuses to plan without the saved snapshot', /ledgerSnapshot/.test(threw || ''), threw);
  ok('YES + owner_confirmed creates a link', !!created(yes));
  eq('  state CONFIRMED, decided by the owner at the export time', [created(yes).link.state, created(yes).link.decided_by, created(yes).link.decided_at],
     ['CONFIRMED', 'BRAY', '2099-01-01T00:00:00.000Z']);
  eq('YES without owner confirmation is rejected', reasonOf(plan, unconf), 'NOT_OWNER_CONFIRMED');
  eq('REVIEW is rejected', reasonOf(plan, review), 'DECISION_REVIEW');
  eq('NO is rejected (even confirmed)', reasonOf(plan, no), 'DECISION_NO');
  eq('UNDECIDED is rejected', reasonOf(plan, undec), 'DECISION_UNDECIDED');
  eq('one phone claimed twice: both claimants rejected', [reasonOf(plan, pA), reasonOf(plan, pB)], ['CONFLICT_DUPLICATE_PHONE', 'CONFLICT_DUPLICATE_PHONE']);
  eq('one ledger row claimed twice: both claimants rejected', [reasonOf(plan, lA), reasonOf(plan, lB)], ['CONFLICT_DUPLICATE_LEDGER_ROW', 'CONFLICT_DUPLICATE_LEDGER_ROW']);
  ok('a REVIEW NEEDED row the owner confirmed YES is created', !!created(revYes));
  eq('  in its own bucket', created(revYes).link.bucket, 'REVIEW_NEEDED');
  eq('a confidence that disagrees with the evidence bucket is rejected', reasonOf(plan, mism), 'CONFIDENCE_MISMATCH');
  eq('a ledger row with no positive paid amount is rejected', reasonOf(plan, unpaid), 'NO_PAID_AMOUNT');
  eq('a decision whose queue evidence is gone is rejected', reasonOf(plan, missing), 'EVIDENCE_NOT_FOUND');
  eq('a ledger_ref whose snapshot row is gone is LEDGER_REF_STALE', reasonOf(plan, moved), 'LEDGER_REF_STALE');
  eq('a ledger_ref whose snapshot row changed is LEDGER_REF_STALE', reasonOf(plan, changed), 'LEDGER_REF_STALE');
  eq('a merged form links on the right order date, cents from the snapshot', [created(merged).link.order_date, created(merged).ledger.paid_cents], ['2025-10-01', 15250]);
  eq('every decision is accounted for exactly once', plan.create.length + plan.noop.length + plan.rejected.length, RECORDS.length);
  eq('counts', [plan.meta.counts.create, plan.meta.counts.noop, plan.meta.counts.rejected], [3, 0, 13]);

  const l = created(yes).link, p = JSON.parse(l.provenance);
  eq('provenance carries the export sha256', p.export_sha256, decisions.sha256);
  eq('  the decision key, bucket and why', [p.key, p.bucket, p.why], [yes.key, 'HIGH_CONFIDENCE', WHY_HIGH]);
  eq('  and the import batch, which is on the row too', [p.import_batch, l.import_batch], [plan.meta.import_batch, plan.meta.import_batch]);
  ok('the ledger evidence row carries the same provenance', created(yes).ledger.provenance === l.provenance);
  eq('the ledger fingerprint is the export\'s ledger_ref (snapshot tab, snapshot position, content hash)',
     [l.ledger_fingerprint, created(yes).ledger.fingerprint, created(yes).ledger.ledger_row_index], [yes.ledger_ref, yes.ledger_ref, E.yes._L.idx]);
  const names = Object.values(E).flatMap((r) => [r.name, r.ledger_name, ...r.name.split(' ').slice(1)]);
  const rowsText = JSON.stringify(plan.create.map((c) => [c.link, c.ledger]));
  ok('no name reaches a link or ledger row (phone_key and refs only)', !names.some((n) => rowsText.includes(n)));
  eq('planImport is pure: the same inputs give the same plan',
     JSON.stringify(planImport(parseDecisions(TEXT), EVIDENCE, [], OPTS)), JSON.stringify(plan));
  const dnlL = snap({ ledger_name: 'ZZ Quorra Nobody', paid: 100 });
  const dnlRow = { ...evRow({ ref: 'ord_fedcbafedcbafedcbd0d', name: 'ZZ Quorra Nobody', phone: '7705550199', L: dnlL }), bucket: 'DO_NOT_LINK' };
  const dnl = planImport(parseDecisions(exportText([rec(dnlRow, 'YES')])), [dnlRow], [], { now: NOW, ledgerSnapshot: [dnlL] });
  eq('evidence that says DO NOT LINK is never linked', dnl.rejected.map((x) => x.reason), ['EVIDENCE_DO_NOT_LINK']);
  const flagged = planImport(decisions, EVIDENCE, [], { now: NOW, ledgerSnapshot: SNAPSHOT.map((L) => (L === E.yes._L ? { ...L, no_contact: true } : L)) });
  eq('a snapshot no-contact flag is carried onto the evidence row and counted', [flagged.create.find((c) => c.key === yes.key).ledger.no_contact, flagged.meta.counts.create_ledger_flagged], [1, 1]);
}

/* ---------------------------------------------------------------- the database -------------- */
console.log('\n== against the real schema + the DRAFT 0082, in memory ==');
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
  const snapshot = () => PROTECTED_TABLES.map((t) => JSON.stringify(raw.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()));
  const before = snapshot();

  const sql = planToSql(plan);
  ok('every proposed statement writes only ' + WRITES.join(' / '),
     sql.every((s) => new RegExp('^INSERT (OR IGNORE )?INTO (' + WRITES.join('|') + ') ').test(s)), sql.map((s) => s.slice(0, 40)));
  ok('no proposed statement names a protected table', !sql.some((s) => PROTECTED_TABLES.some((t) => new RegExp('\\b' + t + '\\b').test(s))));
  let applied = true; try { for (const s of sql) raw.exec(s); } catch (e) { applied = e.message; }
  ok('the proposed SQL applies to the draft schema', applied === true, applied);
  const links = () => raw.prepare('SELECT * FROM purchase_evidence_links ORDER BY id').all();
  eq('links created', links().length, 3);
  eq('ledger evidence rows created', raw.prepare('SELECT COUNT(*) n FROM legacy_ledger_rows').get().n, 3);
  ok('every link has provenance with the export sha256',
     links().every((r) => JSON.parse(r.provenance).export_sha256 === decisions.sha256));

  /* Re-running is a no-op. */
  const again = planImport(decisions, EVIDENCE, links(), { ...OPTS, now: '2099-02-02T00:00:00.000Z' });
  eq('re-running: nothing to create, the 3 are no-ops', [again.create.length, again.noop.length], [0, 3]);
  eq('  and it proposes no SQL at all', planToSql(again).length, 0);
  eq('  and the rejections are the same', again.rejected.map((x) => x.reason), plan.rejected.map((x) => x.reason));

  /* A different existing link is a conflict, for the ledger row and for the phone. */
  const [yes] = RECORDS;
  const ex = links().find((r) => r.decision_key === yes.key);
  const otherPhone = planImport(decisions, EVIDENCE, [{ ...ex, phone_key: '7705550150' }], OPTS);
  eq('the ledger row is already linked to another phone: conflict', reasonOf(otherPhone, yes), 'CONFLICT_EXISTING_LEDGER_ROW');
  const otherLedger = planImport(decisions, EVIDENCE, [{ ...ex, ledger_fingerprint: 'ledger:2024:r3:0badf00d', submission_key: 'zz-other' }], OPTS);
  eq('the phone is already linked to another purchase: conflict', reasonOf(otherLedger, yes), 'CONFLICT_EXISTING_PHONE');
  const wasRejected = planImport(decisions, EVIDENCE, [{ ...ex, state: 'REJECTED' }], OPTS);
  eq('the same link, already REJECTED by the owner, never returns', reasonOf(wasRejected, yes), 'CONFLICT_EXISTING_LINK_STATE');

  /* The schema holds the same lines. */
  const throws = (s) => { try { raw.exec(s); return null; } catch (e) { return e.message; } };
  const yesRows = plan.create.find((c) => c.key === yes.key);
  const linkSql = (link) => planToSql({ create: [{ ledger: yesRows.ledger, link }] })[1];
  ok('a ledger evidence row can never be edited', /LEGACY_LEDGER_READ_ONLY/.test(throws('UPDATE legacy_ledger_rows SET paid_cents = 1')));
  ok('a link can never change phone', /EVIDENCE_LINK_IDENTITY/.test(throws(`UPDATE purchase_evidence_links SET phone_key = '7705550150' WHERE id = '${ex.id}'`)));
  ok('a link can move state', throws(`UPDATE purchase_evidence_links SET state = 'REJECTED', updated_at = '${NOW}' WHERE id = '${ex.id}'`) === null);
  ok('a REJECTED link can never come back', /EVIDENCE_LINK_REJECTED/.test(throws(`UPDATE purchase_evidence_links SET state = 'CONFIRMED' WHERE id = '${ex.id}'`)));
  const dupMsg = throws(linkSql({ ...yesRows.link, id: 'pel_zzdup', decision_key: 'zz-dup|' + yes.ledger_ref, phone_key: '7705550150' }));
  ok('a second link for the same ledger row is refused by the schema', /UNIQUE/.test(dupMsg || ''), dupMsg);
  const fkMsg = throws(linkSql({ ...yesRows.link, id: 'pel_zzfk', decision_key: 'zz-fk|x', phone_key: '7705550151', ledger_fingerprint: 'ledger:2025:r99999:0badf00d' }));
  ok('a link to a ledger row that is not evidence is refused (foreign key)', /FOREIGN KEY/.test(fkMsg || ''), fkMsg);

  /* Rollback by batch. */
  for (const s of rollbackSql(plan.meta.import_batch)) raw.exec(s);
  eq('DELETE ... WHERE import_batch = ? undoes the import', [links().length, raw.prepare('SELECT COUNT(*) n FROM legacy_ledger_rows').get().n], [0, 0]);

  eq('SEPARATION: nothing wrote to ' + PROTECTED_TABLES.join(', '), raw.prepare('SELECT COUNT(*) n FROM protected_writes').get().n, 0);
  ok('  and every protected row is exactly as it was', JSON.stringify(snapshot()) === JSON.stringify(before));
}

console.log('\n== SEPARATION in the source: the importer cannot write consent, reorders, orders or revenue ==');
{
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
  const lib = strip(readFileSync(join(ROOT, 'functions/_lib/legacy-linkage.mjs'), 'utf8'));
  const script = strip(readFileSync(join(ROOT, 'scripts/legacy-linkage-import.mjs'), 'utf8'));
  const draft = readFileSync(DRAFT, 'utf8').split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  for (const [name, src] of [['legacy-linkage.mjs', lib], ['legacy-linkage-import.mjs', script], ['draft 0082', draft]]) {
    const hits = PROTECTED_TABLES.filter((t) => new RegExp('(INSERT|UPDATE|DELETE|REPLACE|INTO|FROM|ON|TABLE)\\s+(OR\\s+\\w+\\s+)?(INTO\\s+)?' + t + '\\b', 'i').test(src));
    eq(name + ' has no statement touching a protected table', hits, []);
  }
  ok('the planner imports nothing and opens no database', !/^\s*import\s/m.test(lib) && !/\.prepare\(|\.batch\(|\bdb\./.test(lib));
  ok('the script opens no database, network or subprocess', !/child_process|node:sqlite|fetch\(|https?:\/\//.test(script));
  const rr = readFileSync(join(ROOT, 'functions/_lib/repeat-revenue.mjs'), 'utf8');
  ok('eligibility, opt-out, open-order and timing stay in repeat-revenue.mjs (it does not read links yet)',
     !/purchase_evidence_links|legacy-linkage/.test(rr) && /optOutFrom/.test(rr));
}

/* ---------------------------------------------------------------- the draft ----------------- */
console.log('\n== the draft stays out of migrations/ until release ==');
{
  const live = readdirSync(join(ROOT, 'migrations')).filter((f) => f.endsWith('.sql')).sort();
  const last = Number(live[live.length - 1].slice(0, 4));
  ok('no 0082 in migrations/ (the gate and the deploy apply everything there)', !live.some((f) => /legacy_linkage/.test(f) || f.startsWith('0082')));
  eq('the draft is numbered after the last real migration', 82, last + 1);
  const sql = readFileSync(DRAFT, 'utf8');
  ok('its header says DRAFT and NOT APPLIED', /DRAFT/.test(sql.slice(0, 400)) && /NOT APPLIED/.test(sql.slice(0, 400)));
  /* The same shape rules migrations-deployable holds for 0049 onward. */
  ok('no block comments at all (so no semicolon inside one)', !/\/\*/.test(sql));
  const stmts = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  ok('it drops no table and deletes or rewrites no data', !/DROP\s+TABLE|^\s*DELETE|^\s*UPDATE\s/im.test(stmts.replace(/BEGIN[\s\S]*?END;/g, '')));
  ok('every DROP TRIGGER is immediately re-created',
     [...stmts.matchAll(/DROP TRIGGER IF EXISTS (\w+)/g)].every((m) => new RegExp('CREATE TRIGGER ' + m[1]).test(stmts)));
  const again = freshDb(); again.raw.exec(sql); let twice = true;
  try { again.raw.exec(sql); } catch (e) { twice = e.message; }
  ok('it is re-runnable (IF NOT EXISTS, trigger idiom)', twice === true, twice);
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
    /* A stand-in for the private parser, at the default place, with the same export. */
    mkdirSync(join(tmp, 'scripts'));
    writeFileSync(join(tmp, 'scripts', 'ledger.mjs'), 'export function parseLedger() { return ' + JSON.stringify(SNAPSHOT) + '; }\n');
    const dec = join(tmp, 'legacy_link_decisions.json');

    const ap = run(['--decisions', dec, '--evidence', tmp, '--apply']);
    ok('--apply refuses', ap.status !== 0 && ap.stderr.includes('apply is not enabled; production import needs a release and owner approval'), ap.stderr);
    const ap2 = run(['--decisions', dec, '--evidence', tmp, '--dry-run', '--apply']);
    ok('--apply refuses even beside --dry-run', ap2.status !== 0 && /apply is not enabled/.test(ap2.stderr));
    ok('  and writes nothing', !readdirSync(tmp).some((f) => f.endsWith('.sql')));
    const nodry = run(['--decisions', dec, '--evidence', tmp]);
    ok('without --dry-run it refuses', nodry.status !== 0 && /only --dry-run/.test(nodry.stderr));
    const inRepo = run(['--decisions', dec, '--evidence', join(ROOT, 'tests'), '--dry-run']);
    ok('an evidence dir inside the repository is refused', inRepo.status !== 0 && /inside the repository/.test(inRepo.stderr));
    const noParser = run(['--decisions', dec, '--evidence', tmp, '--dry-run', '--ledger-parser', join(tmp, 'nope.mjs')]);
    ok('no snapshot parser, no plan', noParser.status !== 0 && /no ledger snapshot parser/.test(noParser.stderr));

    const r = run(['--decisions', dec, '--evidence', tmp, '--dry-run', '--now', NOW]);
    ok('the dry run succeeds', r.status === 0, r.stderr);
    ok('stdout: "3 approved links would be created, 0 already linked / no-op, 13 rejected (by reason: ...)"',
       /3 approved links would be created, 0 already linked \/ no-op, 13 rejected \(by reason: /.test(r.stdout), r.stdout);
    ok('  counting each reason', /CONFLICT_DUPLICATE_PHONE 2/.test(r.stdout) && /LEDGER_REF_STALE 2/.test(r.stdout) && /NOT_OWNER_CONFIRMED 1/.test(r.stdout));
    const leaks = [...EVIDENCE.map((x) => x.phone_key), ...EVIDENCE.map((x) => x.last4), ...RECORDS.map((x) => x.order_ref),
      'Quillfeather', 'Oakhurst', 'form row', 'ledger:'];
    ok('stdout carries no phone, last-4, order ref, key or name', !leaks.some((s) => r.stdout.includes(s)), leaks.filter((s) => r.stdout.includes(s)));
    const out = readdirSync(tmp).filter((f) => f.endsWith('.sql'));
    eq('the proposed SQL is written privately inside the evidence dir', out.length, 1);
    const sqlText = readFileSync(join(tmp, out[0]), 'utf8');
    eq('  mode 600', (statSync(join(tmp, out[0])).mode & 0o777).toString(8), '600');
    ok('  it holds the exact statements planToSql proposes', planToSql(plan).every((s) => sqlText.includes(s)));
    ok('  and the rollback for its batch', sqlText.includes(rollbackSql(plan.meta.import_batch)[0]));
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
