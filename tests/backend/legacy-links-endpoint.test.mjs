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
 * plus: only the three new tables and one audit row per apply are written, anonymous and driver
 * callers are refused, and the script's --apply path refuses a count that is not the approved one.
 * Transactional behaviour under test: ALL OR NOTHING. Any stale, conflicting or invalid record
 * refuses the whole apply and writes nothing. */

import { execFileSync, spawnSync } from 'node:child_process';
import { globSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  parseDecisions, planImport, importBody, ledgerContentHash
} from '../../functions/_lib/legacy-linkage.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync(join(ROOT, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite'), { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
async function req(path, { body = null, token = OP } = {}) {
  const r = await fetch(API + path, { method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  let d = null; try { d = await r.json(); } catch {}
  return { status: r.status, data: d || {} };
}
const post = (body, token) => req('/api/operator/legacy-links', { body, token });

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
const bodyA = importBody(A.plan);

/* ---------------------------------------------------------------- what must never move ------ */
const PROTECTED = ['orders', 'revenue_entries', 'payment_status', 'contact_consent_events', 'reorder_opportunities', 'communication_events'];
const OURS = ['legacy_ledger_rows', 'customer_identities', 'purchase_evidence_links'];
const allTables = sql("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").split('\n').filter(Boolean);
const tableCounts = () => Object.fromEntries(allTables.map((t) => [t, Number(sql('SELECT COUNT(*) FROM "' + t + '"'))]));
const fingerprint = (t) => sql(`SELECT COUNT(*) || ':' || COALESCE(SUM(LENGTH(CAST(json_array(${sql(`SELECT GROUP_CONCAT('"' || name || '"') FROM pragma_table_info('${t}')`)}) AS TEXT))), 0) FROM "${t}"`);
const money = () => sql(`SELECT COUNT(*), COALESCE(SUM(amount_cents),0), COALESCE(SUM(received_cents),0), COALESCE(SUM(tip_cents),0) FROM revenue_entries`)
  + ' | tips ' + sql(`SELECT COUNT(*), COALESCE(SUM(tip_cents),0) FROM payment_status`);
const AS_OF = '2033-10-20';
const queue = async () => JSON.stringify((await req('/api/operator/repeat-revenue?as_of=' + AS_OF)).data);
await queue();   /* the queue derives on read; settle it before the snapshot */
const before = { counts: tableCounts(), money: money(), prot: Object.fromEntries(PROTECTED.map((t) => [t, fingerprint(t)])), queue: await queue() };
const auditRows = () => Number(sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'LEGACY_LINKS_IMPORT' AND entity_id = '${bodyA.batch_id}'`));

console.log('\n== who may call it ==');
{
  eq('an anonymous caller is refused', (await post(bodyA, null)).status, 401);
  eq('a made-up token is refused', (await post(bodyA, 'not-a-token')).status, 401);
}

console.log('\n== 5. DECISION LOCK, and the plan the endpoint receives ==');
{
  eq('the plan: 2 confirmed, 1 parked, 1 NO stored, UNDECIDED and the import-dated YES rejected',
     [A.plan.create.length, A.plan.parked.length, A.plan.stored.length, A.plan.rejected.map((x) => x.reason).sort()],
     [2, 1, 1, ['DECISION_UNDECIDED', 'NO_ORDER_DATE']]);
  const tamper = async (label, f, reason) => {
    const b = JSON.parse(JSON.stringify(bodyA)); f(b);
    const d = await post(b); const w = await post({ ...b, dry_run: false });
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
  const w = await post({ ...b, dry_run: false });
  eq('  the whole apply is refused (all or nothing)', [w.status, w.data.error && w.data.error.applied], [409, false]);
  const b2 = JSON.parse(JSON.stringify(bodyA));
  const r0 = b2.rows.ledger_rows[0]; r0.content_hash = 'deadbeef';
  const d2 = await post(b2);
  ok('a ledger row whose fingerprint does not match its contents is refused', (d2.data.problems || []).some((p) => p.table === 'ledger_rows' && p.reason === 'INVALID_FINGERPRINT'), d2.data.problems);
  eq('  nothing written', OURS.map((t) => Number(sql(`SELECT COUNT(*) FROM ${t} WHERE import_batch = '${bodyA.batch_id}'`))), [0, 0, 0]);
}

console.log('\n== the dry run changes nothing and says what would ==');
{
  const d = await post(bodyA);
  eq('dry run: would insert 4 ledger rows, 2 identities, 4 links (2 CONFIRMED, 1 LATER, 1 REJECTED), no problems',
     d.data.counts && [d.data.counts.new.ledger_rows, d.data.counts.new.identities, d.data.counts.new.links, d.data.counts.new.links_by_state, d.data.counts.problems],
     [4, 2, 4, { CONFIRMED: 2, LATER: 1, REJECTED: 1 }, 0]);
  ok('  dry_run is the default (no dry_run field writes nothing)', (await post({ ...bodyA, dry_run: undefined })).data.applied === false);
  ok('  the answer carries no name and no phone', !/Endpointe/.test(JSON.stringify(d.data)) && !JSON.stringify(d.data).includes(phone(1)));
  eq('  and wrote nothing', OURS.map((t) => Number(sql(`SELECT COUNT(*) FROM ${t} WHERE import_batch = '${bodyA.batch_id}'`))), [0, 0, 0]);
}

console.log('\n== apply, then 1. IDEMPOTENCY ==');
{
  const w = await post({ ...bodyA, dry_run: false });
  ok('apply succeeds', w.status === 200 && w.data.applied === true, w.data);
  const rb = w.data.read_back || {};
  eq('read back: new rows 4 / 2 / 4, all in the database, none missing',
     [rb.ledger_rows && rb.ledger_rows.new_rows, rb.identities && rb.identities.new_rows, rb.links && rb.links.new_rows, w.data.missing], [4, 2, 4, 0]);
  eq('  links in this batch by state', rb.links_by_state, { CONFIRMED: 2, LATER: 1, REJECTED: 1 });
  const w2 = await post({ ...bodyA, dry_run: false });
  const rb2 = w2.data.read_back || {};
  eq('the same batch again: 0 new rows in every table', [w2.status, rb2.ledger_rows && rb2.ledger_rows.new_rows, rb2.identities && rb2.identities.new_rows, rb2.links && rb2.links.new_rows], [200, 0, 0, 0]);
  eq('  everything reported as already present', w2.data.counts && [w2.data.counts.present.ledger_rows, w2.data.counts.present.identities, w2.data.counts.present.links], [4, 2, 4]);
  const replanned = importBody(planOf([[E.yes1, 'YES'], [E.yes2, 'YES'], [E.review, 'REVIEW'], [E.no, 'NO'], [E.undecided, 'UNDECIDED'], [E.importDate, 'YES']]).plan);
  const w3 = await post({ ...replanned, dry_run: false });
  eq('  a fresh re-plan of the same export is also 0 new rows', w3.data.read_back && w3.data.read_back.links.new_rows, 0);
  eq('one audit row per apply, none for dry runs or refusals', auditRows(), 3);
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
  const bodyB = importBody(B.plan);
  const d = await post(bodyB);
  eq('a second season for a linked phone: the identity is already present, one new link', d.data.counts && [d.data.counts.present.identities, d.data.counts.new.identities, d.data.counts.new.links, d.data.counts.problems], [1, 0, 1, 0]);
  const w = await post({ ...bodyB, dry_run: false });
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
  const r = await post(importBody(renamed.plan));
  ok('a new purchase whose surname disagrees with the identity is refused (CONFLICT_SURNAME)', (r.data.problems || []).some((p) => p.reason === 'CONFLICT_SURNAME'), r.data.problems);
}

console.log('\n== 4. STALE FAIL-CLOSED: the ledger row changes between dry run and apply ==');
{
  const pos = idx++;
  const L1 = snap({ name: 'ZZ Gale Endpointe', idx: pos }), L2 = { ...L1, paid: 300 };
  const old = ev({ name: 'ZZ Gale Endpointe', phone: phone(7), L: L1 });
  const neu = ev({ name: 'ZZ Gale Endpointe', phone: phone(8), L: L2 });
  const X = planOf([[old, 'YES']], { at: '2099-03-01T00:00:00.000Z' }), Y = planOf([[neu, 'YES']], { at: '2099-03-02T00:00:00.000Z' });
  const bodyX = importBody(X.plan), bodyY = importBody(Y.plan);
  const dx = await post(bodyX);
  eq('the dry run of X is clean', dx.data.counts && dx.data.counts.problems, 0);
  const wy = await post({ ...bodyY, dry_run: false });
  ok('  meanwhile a different row at the same snapshot position is applied (Y)', wy.data.applied === true, wy.data);
  const wx = await post({ ...bodyX, dry_run: false });
  eq('applying X now: refused, nothing written', [wx.status, wx.data.error && wx.data.error.applied, Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE import_batch = '${bodyX.batch_id}'`))], [409, false, 0]);
  const probs = (wx.data.error && wx.data.error.problems) || [];
  ok('  and it names the stale ledger row and the link on it', probs.some((p) => p.table === 'ledger_rows' && p.reason === 'STALE_LEDGER_ROW')
     && probs.some((p) => p.table === 'links' && p.reason === 'STALE_LEDGER_ROW'), probs);
  eq('the phone whose evidence went stale is not linked', Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE phone_key = '${phone(7)}'`)), 0);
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
  eq('revenue: rows, amount, received, tips; payment tips: unchanged', money(), before.money);
  for (const t of PROTECTED) eq(t + ' is exactly as it was', fingerprint(t), before.prot[t]);
  eq('the repeat-revenue queue answers exactly the same', await queue(), before.queue);
  const after = tableCounts();
  const moved = allTables.filter((t) => after[t] !== before.counts[t]);
  eq('the only tables that changed: the three new ones and audit_log', moved.sort(), ['audit_log', 'customer_identities', 'legacy_ledger_rows', 'purchase_evidence_links']);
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
    writeFileSync(join(tmp, 'decisions.json'), exportText([rec(s1, 'YES'), rec(s2, 'REVIEW')], '2099-04-01T00:00:00.000Z'));
    mkdirSync(join(tmp, 'scripts'));
    writeFileSync(join(tmp, 'scripts', 'ledger.mjs'), 'export function parseLedger() { return ' + JSON.stringify(EV.map((r) => r._L)) + '; }\n');
    writeFileSync(join(tmp, 'token'), OP + '\n');
    const run = (...extra) => spawnSync(process.execPath, [join(ROOT, 'scripts/legacy-linkage-import.mjs'), '--decisions', join(tmp, 'decisions.json'),
      '--evidence', tmp, ...extra], { encoding: 'utf8', cwd: ROOT });
    const wrong = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--expect', 'create=2,review=1,no=0,rejected=0,conflicts=0');
    ok('a wrong --expect refuses before anything is applied', wrong.status === 7 && /REFUSING TO APPLY/.test(wrong.stderr), wrong.stderr);
    eq('  nothing written for that phone', Number(sql(`SELECT COUNT(*) FROM purchase_evidence_links WHERE phone_key = '${phone(9)}'`)), 0);
    const noExpect = run('--apply', '--api', API, '--token-file', join(tmp, 'token'));
    ok('--apply without --expect refuses', noExpect.status === 3 && /needs --api, --token-file and --expect/.test(noExpect.stderr));
    const remote = run('--apply', '--api', 'https://example.invalid', '--token-file', join(tmp, 'token'), '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('a non-local --api without a Time Travel --bookmark refuses', remote.status === 3 && /needs --bookmark/.test(remote.stderr), remote.stderr);
    const good = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('the right --expect applies', good.status === 0 && /Expect: matches/.test(good.stdout) && /Applied: new rows ledger 2, identities 1, links 2/.test(good.stdout), good.stdout + good.stderr);
    const again = run('--apply', '--api', API, '--token-file', join(tmp, 'token'), '--expect', 'create=1,review=1,no=0,rejected=0,conflicts=0');
    ok('  and again: 0 new rows', again.status === 0 && /Applied: new rows ledger 0, identities 0, links 0/.test(again.stdout), again.stdout + again.stderr);
    const out = good.stdout + good.stderr + again.stdout + again.stderr;
    ok('the script never prints a name, a phone or the token', !/Endpointe/.test(out) && !out.includes(phone(9)) && !out.includes(OP), out);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
