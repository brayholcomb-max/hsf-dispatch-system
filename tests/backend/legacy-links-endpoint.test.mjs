/* LEGACY LINKAGE 1 — POST /api/operator/legacy-links, against a local server and its database.
 *
 * The release candidate's eight proofs, end to end, with invented ZZ customers and 555-01xx
 * phones planned by the real planImport():
 *   1. IDEMPOTENCY           the same batch twice: 0 new rows the second time
 *   2. DUPLICATE PROTECTION  one identity per phone; a second season attaches to it
 *   3. EVIDENCE LOCK         a link whose ledger row is not in the request is not written, and says so
 *   4. STALE FAIL-CLOSED     a ledger row changed between dry run and apply: nothing written, surfaced
 *   5. DECISION LOCK         YES+confirmed -> CONFIRMED, REVIEW -> LATER, NO -> REJECTED, nothing else
 *   6. MONEY ISOLATION       revenue rows, amounts, received and tips unchanged
 *   7. MARKETING ISOLATION   consent, reorders, messages and orders unchanged; the repeat-revenue
 *                            queue answers exactly the same
 *   8. AUDITABILITY          every row carries sha256, batch, decided_by/at, created_at, evidence refs
 * and the rc-ll1 safety proofs:
 *   CONCURRENT APPLY        two applies of one batch at once: one set of rows, one audit row, the
 *                           other call a clean no-op
 *   UNAUTHORIZED APPLY      no token, a bad token, a DRIVER device token: refused, nothing written
 *   APPROVED-PAYLOAD LOCK   no approved_sha256, a different one, a link added, a decision flipped,
 *                           a different export: refused, nothing written
 *   STALE RACE              a rival ledger row landing between checks and batch, and a failure after
 *                           the last insert: the batch rolls back whole (row counts prove it)
 *   READ-BACK               the answer's counts are the database's, and the script holds them to --expect
 * plus: only the three new tables and one audit row per applied batch are written.
 * Transactional behaviour under test: ALL OR NOTHING. Any stale, conflicting or invalid record
 * refuses the whole apply and writes nothing. */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  parseDecisions, planImport, importBody, ledgerContentHash, sha256Hex, rollbackSql, canonicalDecisionText
} from '../../functions/_lib/legacy-linkage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync(join(ROOT, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite'), { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { body = null, token = OP, headers = {} } = {}) {
  const r = await fetch(API + path, { method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d || {} };
}
const post = (body, token = OP, headers = {}) => req('/api/operator/legacy-links', { body, token, headers });
/* An apply, bound to the export it carries (the script takes this from --approved-sha). */
const apply = (b, token = OP, headers = {}) => post({ ...b, dry_run: false, approved_sha256: b.decisions_sha256 }, token, headers);
const inBatch = (b) => ['legacy_ledger_rows', 'customer_identities', 'purchase_evidence_links']
  .map((t) => Number(sql(`SELECT COUNT(*) FROM ${t} WHERE import_batch = '${b.batch_id}'`)));
const auditFor = (b) => Number(sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'LEGACY_LINKS_IMPORT' AND entity_id = '${b.batch_id}'`));

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('NOT RUN — no dev server'); console.log('\nPASSED ' + passes + '   FAILED ' + failures); process.exit(1);
}

/* ---------------------------------------------------------------- fixtures (planned for real) */
const stamp = Date.now();
const hex = stamp.toString(16).padStart(12, '0').slice(-12);
const area = '9' + String(stamp).slice(-2);
const phone = (n) => area + '55501' + String(n).padStart(2, '0');
let ordNo = 0, idx = 100000 + (stamp % 800000) * 8;
const ord = () => 'ord_' + hex + (ordNo++).toString(16).padStart(8, '0');
const EXPORTED_AT = '2099-01-01T00:00:00.000Z';
function snap(o) { return { tab: '2025', idx: o.idx ?? idx++, name_raw: o.name, date: '2025-10-04', date_text: o.text || '10/4 zz', due: 295, paid: o.paid ?? 295, canceled: false, freeish: false, no_contact: false }; }
function ev(o) {
  const L = o.L || snap(o);
  return { bucket: o.bucket || 'HIGH_CONFIDENCE', why: 'zz fixture', notes: '', order_ref: o.ref || ord(), ledger_tab: L.tab, delta_days: '3',
    ledger_due: String(L.due), already_in_app: 'no', name: o.name, last4: o.phone.slice(-4), phone_key: o.phone, prior_package: 'JUNIOR',
    order_date: o.order_date || '2025-10-01', ledger_name: L.name_raw, ledger_date: L.date + ' | ' + L.date_text.slice(0, 40), ledger_paid: String(L.paid), evidence: 'zz', _L: L };
}
const refOf = (r) => 'ledger:' + r.ledger_tab + ':r' + r._L.idx + ':' + ledgerContentHash(r);
const rec = (r, decision) => { const ledger_ref = refOf(r); return { key: r.order_ref + '|' + ledger_ref, order_ref: r.order_ref, ledger_ref, decision,
  confidence: r.bucket === 'REVIEW_NEEDED' ? 'REVIEW' : 'HIGH', owner_confirmed: decision !== 'UNDECIDED' }; };
function exportText(records, at = EXPORTED_AT) {
  records = [...records].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const counts = { total: records.length, HIGH: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, REVIEW: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, owner_confirmed: 0 };
  for (const x of records) { counts[x.confidence][x.decision]++; if (x.owner_confirmed) counts.owner_confirmed++; }
  return JSON.stringify({ exported_at: at, counts, decisions: records }, null, 1) + '\n';
}
function planOf(pairs, { at = EXPORTED_AT, snapshot = null } = {}) {
  const evidence = pairs.map(([r]) => r);
  const text = exportText(pairs.map(([r, d]) => rec(r, d)), at);
  return { plan: planImport(parseDecisions(text), evidence, [], { now: '2099-01-02T00:00:00.000Z', ledgerSnapshot: snapshot || evidence.map((r) => r._L) }), text, evidence };
}

const E = {
  yes1: ev({ name: 'ZZ Avery Endpointe', phone: phone(1) }),
  yes2: ev({ name: 'ZZ Blair Endpointe', phone: phone(2) }),
  review: ev({ name: 'ZZ Casey Endpointe', phone: phone(3), bucket: 'REVIEW_NEEDED' }),
  no: ev({ name: 'ZZ Dale Endpointe', phone: phone(4) }),
  undecided: ev({ name: 'ZZ Ember Endpointe', phone: phone(5) }),
  importDate: ev({ name: 'ZZ Fenn Endpointe', phone: phone(6), order_date: '2026-08-29' })
};
const A = planOf([[E.yes1, 'YES'], [E.yes2, 'YES'], [E.review, 'REVIEW'], [E.no, 'NO'], [E.undecided, 'UNDECIDED'], [E.importDate, 'YES']]);
const bodyOf = (P) => importBody(P.plan, { decisionsText: P.text });
const bodyA = bodyOf(A);

/* ---------------------------------------------------------------- what must never move ------ */
const PROTECTED = ['orders', 'order_items', 'revenue_entries', 'payment_status', 'cash_custody', 'economic_corrections', 'contact_consent_events',
  'reorder_opportunities', 'communication_events', 'customer_message_snapshots', 'routes', 'route_stops'].filter((t) => Number(sql(`SELECT COUNT(*) FROM sqlite_master WHERE name = '${t}'`)));
/* The three import tables, in total (not just one batch). */
const totals3 = () => ['legacy_ledger_rows', 'customer_identities', 'purchase_evidence_links'].map((t) => Number(sql(`SELECT COUNT(*) FROM ${t}`)));
const statesOf = (b) => ['CONFIRMED', 'LATER', 'REJECTED'].map((st) => Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE import_batch = '${b.batch_id}' AND state = '${st}'`)));
/* A rival ledger row at a known snapshot position, written straight into the local D1 file:
   "the evidence changed" after the preview. */
const rival = (row, tag) => { const h = sha256Hex(tag).slice(0, 8), fp = 'ledger:' + row.ledger_tab + ':r' + row.ledger_row_index + ':' + h;
  sql(`INSERT INTO legacy_ledger_rows (id, fingerprint, ledger_tab, ledger_row_index, content_hash, source, decisions_sha256, decided_by, decided_at, import_batch, provenance, created_at)
       VALUES ('llr_rival_${h}', '${fp}', '${row.ledger_tab}', ${row.ledger_row_index}, '${h}', 'ZZ_TEST_RIVAL', 'x', 'TEST', '2099-01-01T00:00:00Z', 'zz-rival', '{}', '2099-01-01T00:00:00Z')`);
  return 'llr_rival_' + h; };
const OURS = ['legacy_ledger_rows', 'customer_identities', 'purchase_evidence_links'];
const allTables = sql("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").split('\n').filter(Boolean);
const tableCounts = () => Object.fromEntries(allTables.map((t) => [t, Number(sql('SELECT COUNT(*) FROM "' + t + '"'))]));
const fingerprint = (t) => sql(`SELECT COUNT(*) || ':' || COALESCE(SUM(LENGTH(CAST(json_array(${sql(`SELECT GROUP_CONCAT('"' || name || '"') FROM pragma_table_info('${t}')`)}) AS TEXT))), 0) FROM "${t}"`);
const money = () => sql(`SELECT COUNT(*), COALESCE(SUM(amount_cents),0), COALESCE(SUM(received_cents),0), COALESCE(SUM(tip_cents),0) FROM revenue_entries`)
  + ' | tips ' + sql(`SELECT COUNT(*), COALESCE(SUM(tip_cents),0) FROM payment_status`);
const AS_OF = '2033-10-20';
/* Who the queue OFFERS (owner change 9: every contact, linked history included; see section 7). */
const queue = async () => { const d = (await req('/api/operator/repeat-revenue?as_of=' + AS_OF)).data || {};
  return JSON.stringify({ count: d.count, opportunities: d.opportunities, on_hold: d.on_hold, follow_ups: d.follow_ups }); };
/* The driver probe for the unauthorized-apply proof is made BEFORE the snapshot: it is fixture,
   not something the import did. */
const drv = await req('/api/operator/drivers', { body: { display_name: 'ZZ Link Probe ' + (stamp % 100000), phone: '(555) 045-' + String(stamp).slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverToken = drv.data && drv.data.device_token;
await queue();   /* the queue derives on read; settle it before the snapshot */
const before = { counts: tableCounts(), money: money(), prot: Object.fromEntries(PROTECTED.map((t) => [t, fingerprint(t)])), queue: await queue() };
/* Say how much was there to protect: isolation over empty tables proves little. */
console.log('protected rows at the start: ' + PROTECTED.map((t) => t + ' ' + before.counts[t]).join(', '));
const auditRows = () => auditFor(bodyA);

console.log('\n== D. UNAUTHORIZED APPLY: each leaves all three import tables unchanged ==');
{
  ok('a real driver device token was issued for the probe', !!driverToken, drv.status);
  const cases = [
    ['a preview (dry_run) call', () => post({ ...bodyA, approved_sha256: bodyA.decisions_sha256 }), (r) => r.status === 200 && r.data.applied === false && r.data.outcome === 'PREVIEW'],
    ['no Authorization header', () => apply(bodyA, null), (r) => r.status === 401 || r.status === 403],
    ['a malformed Authorization ("Basic ...")', () => post({ ...bodyA, dry_run: false, approved_sha256: bodyA.decisions_sha256 }, null, { Authorization: 'Basic ' + Buffer.from('op:x').toString('base64') }), (r) => r.status === 401 || r.status === 403],
    ['a malformed Authorization ("Bearer" and nothing)', () => post({ ...bodyA, dry_run: false, approved_sha256: bodyA.decisions_sha256 }, null, { Authorization: 'Bearer' }), (r) => r.status === 401 || r.status === 403],
    ['a made-up operator-shaped token', () => apply(bodyA, 'hsfo_' + 'x'.repeat(40)), (r) => r.status === 401 || r.status === 403],
    ['a DRIVER device token', () => apply(bodyA, driverToken), (r) => r.status === 401 || r.status === 403],
    ['a wrong approved-payload fingerprint', () => post({ ...bodyA, dry_run: false, approved_sha256: 'c'.repeat(64) }), (r) => r.status === 403 && r.data.error && r.data.error.code === 'NOT_APPROVED']
  ];
  for (const [who, call, refused] of cases) {
    const t0 = totals3(); const r = await call();
    ok(who + ': refused or preview only (' + r.status + ')', refused(r), r.data.error || r.data.outcome);
    eq('  all three import tables unchanged', totals3(), t0);
  }
  eq('no audit row from any of them', auditRows(), 0);
}

console.log('\n== 5. DECISION LOCK, and the plan the endpoint receives ==');
{
  eq('the plan: 2 confirmed, 1 parked, 1 NO stored, UNDECIDED and the import-dated YES rejected',
     [A.plan.create.length, A.plan.parked.length, A.plan.stored.length, A.plan.rejected.map((x) => x.reason).sort()],
     [2, 1, 1, ['DECISION_UNDECIDED', 'NO_ORDER_DATE']]);
  const tamper = async (label, f, reason) => {
    const b = JSON.parse(JSON.stringify(bodyA)); f(b);
    const d = await post(b); const w = await apply(b);
    ok(label + ': dry run names it', (d.data.problems || []).some((p) => p.reason === reason), d.data.problems || d.data);
    ok('  and the apply writes nothing (409)', w.status === 409 && w.data.error && w.data.error.applied === false, w.status);
  };
  const later = (b) => b.rows.links.find((l) => l.state === 'LATER');
  const conf = (b) => b.rows.links.find((l) => l.state === 'CONFIRMED');
  const idOf = (b) => b.rows.identities[0];
  await tamper('REVIEW sent as CONFIRMED', (b) => { const l = later(b); l.state = 'CONFIRMED'; l.identity_id = idOf(b).id; l.name_source = idOf(b).name_source; }, 'DECISION_LOCK');
  await tamper('YES without owner confirmation', (b) => { const l = conf(b); l.owner_confirmed = 0; }, 'DECISION_LOCK');
  await tamper('a provenance that says REVIEW on a CONFIRMED row', (b) => { const l = conf(b); const p = JSON.parse(l.provenance); p.decision = 'REVIEW'; l.provenance = JSON.stringify(p); }, 'DECISION_LOCK');
  await tamper('a CONFIRMED row dated on the import date', (b) => { conf(b).order_date = '2026-08-29'; }, 'NO_ORDER_DATE');
  await tamper('a decision from another export', (b) => { const l = conf(b); const p = JSON.parse(l.provenance); p.export_sha256 = '0'.repeat(64); l.provenance = JSON.stringify(p); }, 'INVALID_ROW');
  eq('nothing was written by any refused call', OURS.map((t) => Number(sql(`SELECT COUNT(*) FROM ${t} WHERE import_batch = '${bodyA.batch_id}'`))), [0, 0, 0]);
}

console.log('\n== 3. EVIDENCE LOCK ==');
{
  const b = JSON.parse(JSON.stringify(bodyA));
  const drop = b.rows.links.find((l) => l.state === 'CONFIRMED').ledger_fingerprint;
  b.rows.ledger_rows = b.rows.ledger_rows.filter((r) => r.fingerprint !== drop);
  const d = await post(b);
  ok('a link whose ledger row is not in the request is surfaced as EVIDENCE_LOCK', (d.data.problems || []).some((p) => p.reason === 'EVIDENCE_LOCK'), d.data.problems);
  const w = await apply(b);
  eq('  the whole apply is refused (all or nothing)', [w.status, w.data.error && w.data.error.applied], [409, false]);
  const b2 = JSON.parse(JSON.stringify(bodyA));
  const r0 = b2.rows.ledger_rows[0]; r0.content_hash = 'deadbeef';
  const d2 = await post(b2);
  ok('a ledger row whose fingerprint does not match its contents is refused', (d2.data.problems || []).some((p) => p.table === 'ledger_rows' && p.reason === 'INVALID_FINGERPRINT'), d2.data.problems);
  eq('  nothing written', OURS.map((t) => Number(sql(`SELECT COUNT(*) FROM ${t} WHERE import_batch = '${bodyA.batch_id}'`))), [0, 0, 0]);
}

console.log('\n== APPROVED-PAYLOAD LOCK ==');
{
  const refused = async (label, b, status, code) => {
    const w = await post({ ...b, dry_run: false });
    ok(label + ' (' + w.status + ')', w.status === status && (!code || (w.data.error && (w.data.error.code === code
       || (w.data.error.problems || []).some((p) => p.reason === code)))), w.data.error || w.data);
  };
  await refused('an apply without approved_sha256 is refused', bodyA, 403, 'NOT_APPROVED');
  await refused('an apply whose approved_sha256 is another hash is refused', { ...bodyA, approved_sha256: 'a'.repeat(64) }, 403, 'NOT_APPROVED');
  /* A link the owner never decided, forged with self-consistent provenance. */
  const extra = ev({ name: 'ZZ Jory Endpointe', phone: phone(11) });
  const X2 = planOf([[E.yes1, 'YES'], [E.yes2, 'YES'], [E.review, 'REVIEW'], [E.no, 'NO'], [E.undecided, 'UNDECIDED'], [E.importDate, 'YES'], [extra, 'YES']]);
  const forged = JSON.parse(JSON.stringify(bodyA));
  const addL = X2.plan.create.find((c) => c.link.phone_key === phone(11));
  const re = (row) => { const r = { ...row, decisions_sha256: bodyA.decisions_sha256, import_batch: bodyA.batch_id };
    const p = JSON.parse(r.provenance); p.export_sha256 = bodyA.decisions_sha256; p.import_batch = bodyA.batch_id; r.provenance = JSON.stringify(p); return r; };
  forged.rows.ledger_rows.push(re(addL.ledger)); forged.rows.links.push(re(addL.link));
  forged.rows.identities.push(re(X2.plan.identities.find((i) => i.phone_key === phone(11))));
  await refused('one link added that is not in the approved export is refused', { ...forged, approved_sha256: bodyA.decisions_sha256 }, 409, 'NOT_IN_APPROVED_EXPORT');
  /* A decision flipped: the owner said NO; the row says REVIEW, provenance and all. */
  const flipped = JSON.parse(JSON.stringify(bodyA));
  const nl = flipped.rows.links.find((l) => l.state === 'REJECTED');
  nl.state = 'LATER'; nl.decision = 'REVIEW'; { const p = JSON.parse(nl.provenance); p.decision = 'REVIEW'; nl.provenance = JSON.stringify(p); }
  await refused('one decision flipped (NO sent as REVIEW) is refused', { ...flipped, approved_sha256: bodyA.decisions_sha256 }, 409, 'NOT_IN_APPROVED_EXPORT');
  /* A different export: the text changed, so its hash is not the approved one. */
  const otherText = A.text.replace('"decision": "NO"', '"decision": "REVIEW"').replace('"NO": 1', '"NO": 0').replace(/("HIGH": \{\s*"YES": \d+,\s*"REVIEW": )(\d+)/, (m, a, n) => a + (Number(n) + 1));
  const otherSha = sha256Hex(otherText);
  await refused('an export whose text is not the one hashed is refused', { ...bodyA, decisions_export: otherText, approved_sha256: bodyA.decisions_sha256 }, 400);
  const otherBody = { ...bodyA, decisions_export: otherText, decisions_sha256: otherSha, batch_id: 'll1-' + otherSha.slice(0, 12) };
  await refused('a different export, approved under the old hash, is refused', { ...otherBody, approved_sha256: bodyA.decisions_sha256 }, 403, 'NOT_APPROVED');
  eq('nothing was written by any refused apply', [inBatch(bodyA), inBatch(otherBody)], [[0, 0, 0], [0, 0, 0]]);

  console.log('-- E. the fingerprint is of the CANONICAL payload; every change of substance is refused');
  const doc0 = JSON.parse(A.text);
  const recount = (d) => { const c = { total: d.decisions.length, HIGH: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, REVIEW: { YES: 0, REVIEW: 0, NO: 0, UNDECIDED: 0 }, owner_confirmed: 0 };
    for (const x of d.decisions) { c[x.confidence][x.decision]++; if (x.owner_confirmed) c.owner_confirmed++; } d.counts = c; return canonicalDecisionText(d); };
  const mutate = (f) => { const d = JSON.parse(JSON.stringify(doc0)); f(d); return recount(d); };
  eq('the fixture export is canonical: its fingerprint is its bytes\' sha256', parseDecisions(A.text).sha256, sha256Hex(A.text));
  eq('  and a reformatted copy has the same fingerprint', parseDecisions(JSON.stringify(doc0)).sha256, bodyA.decisions_sha256);
  const byDecision = (dec) => (d) => d.decisions.find((x) => x.decision === dec);
  const changes = [
    ['a YES changed to NO', mutate((d) => { byDecision('YES')(d).decision = 'NO'; })],
    ['a REVIEW changed to YES', mutate((d) => { byDecision('REVIEW')(d).decision = 'YES'; })],
    ['a NO changed to REVIEW', mutate((d) => { byDecision('NO')(d).decision = 'REVIEW'; })],
    ['a record added', mutate((d) => { const r = { ...d.decisions[0] }; r.order_ref = 'form row FORM-ROW-77777'; r.key = r.order_ref + '|' + r.ledger_ref; d.decisions.push(r); })],
    ['a record removed', mutate((d) => { d.decisions.pop(); })],
    ['a key and order_ref changed', mutate((d) => { const r = d.decisions[0]; r.order_ref = 'form row FORM-ROW-88888'; r.key = r.order_ref + '|' + r.ledger_ref; })],
    ['a ledger_ref changed', mutate((d) => { const r = d.decisions[0]; r.ledger_ref = r.ledger_ref.replace(/:[0-9a-f]{8}$/, ':0badf00d'); r.key = r.order_ref + '|' + r.ledger_ref; })]
  ];
  for (const [what, text] of changes) {
    const sha = parseDecisions(text).sha256;
    ok(what + ': a different fingerprint', sha !== bodyA.decisions_sha256);
    const t0 = totals3();
    const asSent = await post({ ...bodyA, decisions_export: text, dry_run: false, approved_sha256: bodyA.decisions_sha256 });
    const relabeled = await post({ ...bodyA, decisions_export: text, decisions_sha256: sha, batch_id: 'll1-' + sha.slice(0, 12), dry_run: false, approved_sha256: bodyA.decisions_sha256 });
    ok('  refused under the approved fingerprint (' + asSent.status + ' / ' + relabeled.status + ')', asSent.status === 400 && relabeled.status === 403, [asSent.data.error, relabeled.data.error && relabeled.data.error.code]);
    eq('  nothing written', totals3(), t0);
  }
}

console.log('\n== the dry run changes nothing and says what would ==');
{
  const d = await post(bodyA);
  eq('dry run: would insert 4 ledger rows, 2 identities, 4 links (2 CONFIRMED, 1 LATER, 1 REJECTED), no problems',
     d.data.counts && [d.data.counts.new.ledger_rows, d.data.counts.new.identities, d.data.counts.new.links, d.data.counts.new.links_by_state, d.data.counts.problems],
     [4, 2, 4, { CONFIRMED: 2, LATER: 1, REJECTED: 1 }, 0]);
  ok('  dry_run is the default (no dry_run field writes nothing)', (await post({ ...bodyA, dry_run: undefined, approved_sha256: bodyA.decisions_sha256 })).data.applied === false);
  ok('  the answer carries no name and no phone', !/Endpointe/.test(JSON.stringify(d.data)) && !JSON.stringify(d.data).includes(phone(1)));
  eq('  and wrote nothing', OURS.map((t) => Number(sql(`SELECT COUNT(*) FROM ${t} WHERE import_batch = '${bodyA.batch_id}'`))), [0, 0, 0]);
}

console.log('\n== apply, then 1. IDEMPOTENCY ==');
{
  const w = await apply(bodyA);
  ok('apply succeeds', w.status === 200 && w.data.applied === true, w.data);
  const rb = w.data.read_back || {};
  eq('inserted by this call 4 / 2 / 4, all in the database, none missing',
     [w.data.inserted && w.data.inserted.ledger_rows, w.data.inserted && w.data.inserted.identities, w.data.inserted && w.data.inserted.links, w.data.missing, w.data.no_op], [4, 2, 4, 0, false]);
  eq('  links in this batch by state', rb.links_by_state, { CONFIRMED: 2, LATER: 1, REJECTED: 1 });
  console.log('-- READ-BACK: the answer is the database');
  eq('  read_back.in_batch equals a direct SELECT after the batch',
     [rb.ledger_rows && rb.ledger_rows.in_batch, rb.identities && rb.identities.in_batch, rb.links && rb.links.in_batch], inBatch(bodyA));
  eq('  and so does links_by_state', rb.links_by_state, Object.fromEntries(sql(`SELECT state || '=' || COUNT(*) FROM purchase_evidence_links WHERE import_batch = '${bodyA.batch_id}' GROUP BY state ORDER BY state`)
     .split('\n').map((x) => x.split('=')).map(([k, n]) => [k, Number(n)])));
  const w2 = await apply(bodyA);
  eq('C. REPLAY: the same batch again: ALREADY_COMPLETE, 0 new identities, 0 links, 0 ledger rows',
     [w2.status, w2.data.outcome, w2.data.inserted], [200, 'ALREADY_COMPLETE', { ledger_rows: 0, identities: 0, links: 0 }]);
  eq('  everything reported as already present', w2.data.counts && [w2.data.counts.present.ledger_rows, w2.data.counts.present.identities, w2.data.counts.present.links], [4, 2, 4]);
  const RP = planOf([[E.yes1, 'YES'], [E.yes2, 'YES'], [E.review, 'REVIEW'], [E.no, 'NO'], [E.undecided, 'UNDECIDED'], [E.importDate, 'YES']]);
  const w3 = await apply(bodyOf(RP));
  eq('  a fresh re-plan of the same export is also 0 inserted', w3.data.inserted && w3.data.inserted.links, 0);
  eq('ONE audit row for the applied batch (the no-ops add none)', [auditRows(), w3.data.audit_rows_for_batch], [1, 1]);
  eq('  and the rows are one set', inBatch(bodyA), [4, 2, 4]);
}

console.log('\n== 5. DECISION LOCK, in the database ==');
{
  const rows = sql(`SELECT state || ':' || decision || ':' || owner_confirmed FROM purchase_evidence_links WHERE import_batch = '${bodyA.batch_id}' ORDER BY 1`).split('\n');
  eq('YES -> CONFIRMED, REVIEW -> LATER, NO -> REJECTED, all owner-confirmed', rows, ['CONFIRMED:YES:1', 'CONFIRMED:YES:1', 'LATER:REVIEW:1', 'REJECTED:NO:1']);
  eq('the UNDECIDED and the import-dated YES are not in the database', Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE phone_key IN ('${phone(5)}', '${phone(6)}')`)), 0);
  eq('only CONFIRMED rows have an identity', sql(`SELECT state || ':' || (identity_id IS NOT NULL) FROM purchase_evidence_links WHERE import_batch = '${bodyA.batch_id}' ORDER BY 1`).split('\n'),
     ['CONFIRMED:1', 'CONFIRMED:1', 'LATER:0', 'REJECTED:0']);
}

console.log('\n== 2. DUPLICATE PROTECTION, and a second season ==');
{
  const season2 = ev({ ref: 'form row FORM-ROW-' + (stamp % 100000), name: 'ZZ Avery Endpointe', phone: phone(1), text: '1/9 zz s2' });
  season2._L.date = '2026-01-09'; season2.ledger_date = '2026-01-09 | 1/9 zz s2'; season2.ledger_tab = season2._L.tab = '2026';
  const B = planOf([[season2, 'YES']], { at: '2099-02-01T00:00:00.000Z' });
  const bodyB = bodyOf(B);
  const d = await post(bodyB);
  eq('a second season for a linked phone: the identity is already present, one new link', d.data.counts && [d.data.counts.present.identities, d.data.counts.new.identities, d.data.counts.new.links, d.data.counts.problems], [1, 0, 1, 0]);
  const w = await apply(bodyB);
  ok('  applied', w.data.applied === true, w.data);
  eq('  one identity for that phone, two CONFIRMED purchases on it',
     [sql(`SELECT COUNT(*) FROM customer_identities WHERE phone_key = '${phone(1)}'`),
      sql(`SELECT COUNT(DISTINCT identity_id) || '/' || COUNT(*) FROM purchase_evidence_links WHERE phone_key = '${phone(1)}' AND state = 'CONFIRMED'`)], ['1', '1/2']);
  const forged = JSON.parse(JSON.stringify(bodyB));
  forged.rows.identities[0].id = 'cid_' + 'f'.repeat(20);
  forged.rows.links[0].identity_id = forged.rows.identities[0].id;
  const f = await post(forged);
  ok('a second identity for the same phone is refused', (f.data.problems || []).some((p) => p.table === 'identities'), f.data.problems);
  let raw = null; try { sql(`INSERT INTO customer_identities (id, phone_key, name_source, surname_missing, evidence_keys, decisions_sha256, decided_by, decided_at, import_batch, provenance, created_at, updated_at)
    VALUES ('cid_zzdup${stamp}', '${phone(1)}', 'NONE', 1, '[]', 's', 'BRAY', 't', 'b', '{}', 't', 't')`); } catch (e) { raw = String(e.message); }
  ok('  and the schema refuses one even written directly', /UNIQUE/.test(raw || ''), raw);
  const renamed = planOf([[ev({ ref: 'form row FORM-ROW-' + (stamp % 100000 + 1), name: 'ZZ Avery Otherfamily', phone: phone(1), text: '2/9 zz' }), 'YES']], { at: '2099-02-02T00:00:00.000Z' });
  const r = await post(bodyOf(renamed));
  ok('a new purchase whose surname disagrees with the identity is refused (CONFLICT_SURNAME)', (r.data.problems || []).some((p) => p.reason === 'CONFLICT_SURNAME'), r.data.problems);
}

console.log('\n== 4. STALE FAIL-CLOSED: the ledger row changes between dry run and apply ==');
{
  const pos = idx++;
  const L1 = snap({ name: 'ZZ Gale Endpointe', idx: pos }), L2 = { ...L1, paid: 300 };
  const old = ev({ name: 'ZZ Gale Endpointe', phone: phone(7), L: L1 });
  const neu = ev({ name: 'ZZ Gale Endpointe', phone: phone(8), L: L2 });
  const X = planOf([[old, 'YES']], { at: '2099-03-01T00:00:00.000Z' }), Y = planOf([[neu, 'YES']], { at: '2099-03-02T00:00:00.000Z' });
  const bodyX = bodyOf(X), bodyY = bodyOf(Y);
  const dx = await post(bodyX);
  eq('the dry run of X is clean', dx.data.counts && dx.data.counts.problems, 0);
  const wy = await apply(bodyY);
  ok('  meanwhile a different row at the same snapshot position is applied (Y)', wy.data.applied === true, wy.data);
  const wx = await apply(bodyX);
  eq('applying X now: refused, nothing written', [wx.status, wx.data.error && wx.data.error.applied, Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE import_batch = '${bodyX.batch_id}'`))], [409, false, 0]);
  const probs = (wx.data.error && wx.data.error.problems) || [];
  ok('  and it names the stale ledger row and the link on it', probs.some((p) => p.table === 'ledger_rows' && p.reason === 'STALE_LEDGER_ROW')
     && probs.some((p) => p.table === 'links' && p.reason === 'STALE_LEDGER_ROW'), probs);
  eq('the phone whose evidence went stale is not linked', Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE phone_key = '${phone(7)}'`)), 0);
}

console.log('\n== A. STALE-EVIDENCE RACE: the evidence changes after the preview ==');
{
  const S = planOf([[ev({ name: 'ZZ Quill Endpointe', phone: phone(20) }), 'YES'], [ev({ name: 'ZZ Rowanne Endpointe', phone: phone(21), bucket: 'REVIEW_NEEDED' }), 'REVIEW'],
    [ev({ name: 'ZZ Sage Endpointe', phone: phone(22) }), 'NO']], { at: '2099-08-01T00:00:00.000Z' });
  const bS = bodyOf(S);
  const pre = await post({ ...bS, approved_sha256: bS.decisions_sha256 });
  eq('the preview validates the approved payload', [pre.status, pre.data.approved, pre.data.counts && pre.data.counts.problems], [200, true, 0]);
  const target = bS.rows.ledger_rows.find((r) => r.fingerprint === bS.rows.links.find((l) => l.state === 'CONFIRMED').ledger_fingerprint);
  const rivalId = rival(target, 'A-after-preview-' + stamp);
  const t0 = totals3();
  const w = await apply(bS);
  const probs = (w.data.error && w.data.error.problems) || [];
  eq('APPLY after the change: the whole batch refuses (409 REFUSED)', [w.status, w.data.error && w.data.error.outcome], [409, 'REFUSED']);
  eq('  CONFIRMED 0, LATER 0, REJECTED 0 written, identities 0', [...statesOf(bS), inBatch(bS)[1]], [0, 0, 0, 0]);
  eq('  and the import tables are unchanged', totals3(), t0);
  ok('  the exact stale item is named: that ledger row, and the link on it',
     probs.some((p) => p.table === 'ledger_rows' && p.id === target.id && p.reason === 'STALE_LEDGER_ROW')
     && probs.some((p) => p.table === 'links' && p.reason === 'STALE_LEDGER_ROW' && p.key && p.key.endsWith(target.fingerprint)), probs);
  sql(`DELETE FROM legacy_ledger_rows WHERE id = '${rivalId}'`);

  console.log('-- the same change DURING the apply, between its checks and its batch');
  const S2 = planOf([[ev({ name: 'ZZ Thane Endpointe', phone: phone(23) }), 'YES'], [ev({ name: 'ZZ Umber Endpointe', phone: phone(24), bucket: 'REVIEW_NEEDED' }), 'REVIEW'],
    [ev({ name: 'ZZ Vale Endpointe', phone: phone(25) }), 'NO']], { at: '2099-08-02T00:00:00.000Z' });
  const b2 = bodyOf(S2);
  const t2 = [totals3(), auditFor(b2)];
  const target2 = b2.rows.ledger_rows.find((r) => r.fingerprint === b2.rows.links.find((l) => l.state === 'CONFIRMED').ledger_fingerprint);
  let rival2 = null;
  const [w2] = await Promise.all([apply(b2, OP, { 'X-HSF-Test-Pause-Ms': '1200' }),
    new Promise((r) => setTimeout(r, 400)).then(() => { rival2 = rival(target2, 'A-during-apply-' + stamp); })]);
  const probs2 = (w2.data.error && w2.data.error.problems) || [];
  eq('checked inside the apply: the batch fails in its own transaction and rolls back whole',
     [w2.status, w2.data.error && w2.data.error.outcome, w2.data.error && w2.data.error.rolled_back], [409, 'REFUSED_ROLLED_BACK', true]);
  eq('  CONFIRMED 0, LATER 0, REJECTED 0, identities 0; import tables and audit as before', [...statesOf(b2), inBatch(b2)[1], totals3()[0] - 1, totals3()[1], totals3()[2], auditFor(b2)],
     [0, 0, 0, 0, t2[0][0], t2[0][1], t2[0][2], t2[1]]);
  ok('  and the stale item is named', probs2.some((p) => p.table === 'ledger_rows' && p.id === target2.id && p.reason === 'STALE_LEDGER_ROW'), probs2);
  if (rival2) sql(`DELETE FROM legacy_ledger_rows WHERE id = '${rival2}'`);
}

console.log('\n== B. CONCURRENT APPLY: the same batch twice at once ==');
{
  const C = planOf([[ev({ name: 'ZZ Kai Endpointe', phone: phone(12) }), 'YES'], [ev({ name: 'ZZ Lark Endpointe', phone: phone(13) }), 'YES'],
    [ev({ name: 'ZZ Moss Endpointe', phone: phone(14), bucket: 'REVIEW_NEEDED' }), 'REVIEW']], { at: '2099-05-01T00:00:00.000Z' });
  const bodyC = bodyOf(C);
  /* Both calls pass their checks against an empty table, then wait, then batch: the real race. */
  const [r1, r2] = await Promise.all([apply(bodyC, OP, { 'X-HSF-Test-Pause-Ms': '400' }), apply(bodyC, OP, { 'X-HSF-Test-Pause-Ms': '400' })]);
  eq('both calls answer 200 (neither is an error)', [r1.status, r2.status], [200, 200]);
  const ins = [r1, r2].map((r) => r.data.inserted && (r.data.inserted.ledger_rows + r.data.inserted.identities + r.data.inserted.links)).sort();
  eq('one inserted the whole batch, the other nothing', ins, [0, 8]);
  eq('  and that one says no_op', [r1, r2].filter((r) => r.data.no_op === true).length, 1);
  eq('each says truthfully what it did: one APPLIED, one ALREADY_COMPLETE', [r1.data.outcome, r2.data.outcome].sort(), ['ALREADY_COMPLETE', 'APPLIED']);
  eq('exactly one set of rows exists: 3 ledger rows, 2 identities, 3 links', inBatch(bodyC), [3, 2, 3]);
  eq('exactly one audit row for the batch', auditFor(bodyC), 1);
  /* The documented rollback, then the same batch again: the rollback and the new apply are both audited. */
  for (const q of rollbackSql(bodyC.batch_id)) sql(q);
  eq('after rollbackSql the batch is gone', inBatch(bodyC), [0, 0, 0]);
  const back = await apply(bodyC);
  eq('an apply after a rollback lands again and records its own audit row', [back.status, ...inBatch(bodyC), auditFor(bodyC),
     Number(sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'LEGACY_LINKS_ROLLBACK' AND entity_id = '${bodyC.batch_id}'`))], [200, 3, 2, 3, 2, 1]);
}

console.log('\n== STALE RACE: a rival row lands between the checks and the batch ==');
{
  const pos = idx++;
  const L1 = snap({ name: 'ZZ Nell Endpointe', idx: pos }), L2 = { ...L1, paid: 310 };
  const P = planOf([[ev({ name: 'ZZ Nell Endpointe', phone: phone(15), L: L1 }), 'YES']], { at: '2099-06-01T00:00:00.000Z' });
  const Q = planOf([[ev({ name: 'ZZ Nell Endpointe', phone: phone(16), L: L2 }), 'YES']], { at: '2099-06-02T00:00:00.000Z' });
  const bP = bodyOf(P), bQ = bodyOf(Q);
  const [rp, rq] = await Promise.all([apply(bP, OP, { 'X-HSF-Test-Pause-Ms': '400' }), apply(bQ, OP, { 'X-HSF-Test-Pause-Ms': '400' })]);
  const landed = [inBatch(bP), inBatch(bQ)];
  ok('each batch is all or nothing: [1,1,1] or [0,0,0]', landed.every((c) => ['1,1,1', '0,0,0'].includes(c.join(','))), landed);
  eq('exactly one of the two landed', landed.filter((c) => c[0] === 1).length, 1);
  const loser = rp.status === 200 ? rq : rp;
  eq('the other was refused, rolled back, and proves it (0 rows in its batch)',
     [loser.status, loser.data.error && loser.data.error.applied, loser.data.error && loser.data.error.rolled_back,
      loser.data.error && loser.data.error.read_back && Object.values(loser.data.error.read_back.in_batch).every((n) => n === 0)], [409, false, true, true]);
  console.log('-- a failure after the last insert');
  const F = planOf([[ev({ name: 'ZZ Opal Endpointe', phone: phone(17) }), 'YES'], [ev({ name: 'ZZ Pike Endpointe', phone: phone(18) }), 'NO']], { at: '2099-07-01T00:00:00.000Z' });
  const bF = bodyOf(F);
  const tf = totals3();
  const wf = await apply(bF, OP, { 'X-HSF-Test-Fail-At': 'END' });
  eq('F. ATOMIC: a real D1 constraint failure after every insert ran: refused, rolled back', [wf.status, wf.data.error && wf.data.error.rolled_back], [409, true]);
  ok('  it was the database refusing (NOT NULL), not a simulation', /NOT NULL|constraint/i.test((wf.data.error && wf.data.error.cause) || ''), wf.data.error && wf.data.error.cause);
  eq('  all three import tables are back to their pre-apply state', totals3(), tf);
  eq('  and not one row of the batch exists, nor its audit row', [...inBatch(bF), auditFor(bF)], [0, 0, 0, 0]);
  const again = await apply(bF);
  eq('  the same batch then applies cleanly', [again.status, ...inBatch(bF), auditFor(bF)], [200, 2, 1, 2, 1]);
}

console.log('\n== 8. AUDITABILITY ==');
{
  const q = (t, cond) => Number(sql(`SELECT COUNT(*) FROM ${t} WHERE import_batch = '${bodyA.batch_id}' AND NOT (${cond})`));
  const base = `decisions_sha256 = '${bodyA.decisions_sha256}' AND decided_by = 'BRAY' AND decided_at = '${EXPORTED_AT}' AND created_at != '' AND json_extract(provenance, '$.export_sha256') = decisions_sha256`;
  eq('every ledger row: sha256, batch, decided_by/at, created_at, fingerprint and position', q('legacy_ledger_rows', base + ` AND fingerprint = 'ledger:' || ledger_tab || ':r' || ledger_row_index || ':' || content_hash`), 0);
  eq('every identity: the same, and the decision keys that made it', q('customer_identities', base + ` AND json_array_length(evidence_keys) > 0`), 0);
  eq('every link: the same, submission, ledger fingerprint and decision key',
     q('purchase_evidence_links', base + ` AND decision_key = submission_key || '|' || ledger_fingerprint AND json_extract(provenance, '$.evidence_fingerprint') = ledger_fingerprint`), 0);
  ok('the audit row names the batch, the export and the counts, and no name',
     (() => { const a = sql(`SELECT after_json FROM audit_log WHERE action = 'LEGACY_LINKS_IMPORT' AND entity_id = '${bodyA.batch_id}' LIMIT 1`);
       return a.includes(bodyA.decisions_sha256) && !/Endpointe/.test(a); })());
}

console.log('\n== 6. MONEY and 7. MARKETING ISOLATION, and nothing else written ==');
{
  console.log('-- G. READ-BACK through the supported read path (/api/operator/export)');
  const links = (await req('/api/operator/export?entity=purchase_evidence_links')).data.rows || [];
  const mine = links.filter((l) => l.import_batch === bodyA.batch_id);
  eq('  batch A through the export: CONFIRMED 2, LATER 1, REJECTED 1',
     ['CONFIRMED', 'LATER', 'REJECTED'].map((st) => mine.filter((l) => l.state === st).length), [2, 1, 1]);
  eq('  the rejected YES (import-dated) is linked 0 times', links.filter((l) => l.phone_key === phone(6)).length, 0);
  const counts = (await req('/api/operator/export?entity=COUNTS')).data.counts || {};
  eq('  COUNTS agrees with the database for the three tables',
     [counts.legacy_ledger_rows, counts.customer_identities, counts.purchase_evidence_links], totals3());
  eq('revenue: rows, amount, received, tips; payment tips: unchanged', money(), before.money);
  for (const t of PROTECTED) eq(t + ' is exactly as it was', fingerprint(t), before.prot[t]);
  /* Counted BEFORE the queue is read: reading the queue derives reorder rows, which is the queue's
     own work, not the import's. */
  const after = tableCounts();
  const moved = allTables.filter((t) => after[t] !== before.counts[t]);
  eq('the only tables that changed: the three new ones and audit_log', moved.sort(), ['audit_log', 'customer_identities', 'legacy_ledger_rows', 'purchase_evidence_links']);
  /* OWNER CHANGE 9 (2026-10-16): every past contact is offered, linked history included, with no
     18-month cutoff. So the queue may now offer the import's CONFIRMED and parked contacts, but never
     a phone whose only evidence is a REJECTED link, and everyone it offered before is still offered. */
  const offered = (q) => (JSON.parse(q).opportunities || []).map((o) => o.phone_key);
  const was = offered(before.queue), now = offered(await queue());
  const kept = new Set(links.filter((l) => l.state !== 'REJECTED').map((l) => l.phone_key));
  const rejectedOnly = new Set(links.filter((l) => l.state === 'REJECTED' && !kept.has(l.phone_key)).map((l) => l.phone_key));
  const added = now.filter((k) => !was.includes(k));
  ok('the repeat-revenue queue keeps everyone it offered, adds only imported contacts, and never a phone whose only link was rejected',
    was.every((k) => now.includes(k)) && added.every((k) => kept.has(k)) && !now.some((k) => rejectedOnly.has(k)) && rejectedOnly.size > 0,
    { added, rejectedOnly: [...rejectedOnly], kept: [...kept] });
}

console.log('\n== the script: --apply refuses a count that is not the approved one ==');
{
  const tmp = mkdtempSync(join(tmpdir(), 'hsf-ll1-zz-api-'));
  try {
    const s1 = ev({ name: 'ZZ Holden Endpointe', phone: phone(9) }), s2 = ev({ name: 'ZZ Iris Endpointe', phone: phone(10), bucket: 'REVIEW_NEEDED' });
    const EV = [s1, s2];
    const COLS = ['bucket', 'why', 'notes', 'order_ref', 'ledger_tab', 'delta_days', 'ledger_due', 'already_in_app', 'name', 'last4',
      'phone_key', 'prior_package', 'order_date', 'ledger_name', 'ledger_date', 'ledger_paid', 'evidence'];
    writeFileSync(join(tmp, 'legacy_review_queue.csv'), [COLS.join(','), ...EV.map((r) => COLS.map((c) => '"' + String(r[c] ?? '').replace(/"/g, '""') + '"').join(','))].join('\n') + '\n');
    const scriptText = exportText([rec(s1, 'YES'), rec(s2, 'REVIEW')], '2099-04-01T00:00:00.000Z');
    const approvedSha = sha256Hex(scriptText);
    writeFileSync(join(tmp, 'decisions.json'), scriptText);
    mkdirSync(join(tmp, 'scripts'));
    writeFileSync(join(tmp, 'scripts', 'ledger.mjs'), 'export function parseLedger() { return ' + JSON.stringify(EV.map((r) => r._L)) + '; }\n');
    writeFileSync(join(tmp, 'token'), OP + '\n');
    const run = (...extra) => spawnSync(process.execPath, [join(ROOT, 'scripts/legacy-linkage-import.mjs'), '--decisions', join(tmp, 'decisions.json'),
      '--evidence', tmp, ...extra], { encoding: 'utf8', cwd: ROOT });
    const noSha = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('--apply without --approved-sha refuses, nothing sent', noSha.status === 3 && /--approved-sha/.test(noSha.stderr), noSha.stderr);
    const badSha = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--approved-sha', 'b'.repeat(64), '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('--apply of a file that is not the approved one refuses, nothing sent', badSha.status === 3 && /not the one the owner approved/.test(badSha.stderr), badSha.stderr);
    const wrong = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--approved-sha', approvedSha, '--expect', 'create=2,review=1,no=0,rejected=0,conflicts=0');
    ok('a wrong --expect refuses before anything is applied', wrong.status === 7 && /REFUSING TO APPLY/.test(wrong.stderr), wrong.stderr);
    eq('  nothing written for that phone', Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE phone_key = '${phone(9)}'`)), 0);
    const noExpect = run('--apply', '--api', API, '--token-file', join(tmp, 'token'));
    ok('--apply without --expect refuses', noExpect.status === 3 && /needs --api, --token-file and --expect/.test(noExpect.stderr));
    const remote = run('--apply', '--api', 'https://example.invalid', '--token-file', join(tmp, 'token'), '--approved-sha', approvedSha, '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('a non-local --api without a Time Travel --bookmark refuses', remote.status === 3 && /needs --bookmark/.test(remote.stderr), remote.stderr);
    const good = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--approved-sha', approvedSha, '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('the right --expect applies, and the read-back matches it', good.status === 0 && /Expect: matches/.test(good.stdout)
       && /Applied: new rows ledger 2, identities 1, links 2/.test(good.stdout) && /Read back: matches --expect/.test(good.stdout), good.stdout + good.stderr);
    const again = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--approved-sha', approvedSha, '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('  and again: 0 new rows, a no-op, still matching', again.status === 0 && /Applied: new rows ledger 0, identities 0, links 0 \(no-op/.test(again.stdout)
       && /Read back: matches --expect/.test(again.stdout), again.stdout + again.stderr);
    const out = good.stdout + good.stderr + again.stdout + again.stderr;
    ok('the script never prints a name, a phone or the token', !/Endpointe/.test(out) && !out.includes(phone(9)) && !out.includes(OP), out);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
