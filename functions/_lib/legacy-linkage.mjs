/* LEGACY LINKAGE 1 — the owner's review decisions, turned into proposed purchase-evidence links.
 *
 * Design: docs/LEGACY_LINKAGE_1_DESIGN.md. NON-PRODUCTION. Nothing in this file touches a
 * database: it parses, plans and prints SQL text. scripts/legacy-linkage-import.mjs runs it, and
 * the one endpoint that writes the tables (functions/api/operator/legacy-links.js, migration 0082)
 * re-checks every rule in validateLegacyLinkRows() before anything is written.
 *
 * THE MODEL: one IDENTITY per phone (customer_identities), any number of PURCHASE-EVIDENCE links on
 * it (purchase_evidence_links, one per paid purchase, across seasons), each pointing at one
 * read-only Revenue Track row (legacy_ledger_rows). "This 10-digit phone is the person who paid
 * this ledger row, for this form submission, on this order date." Nothing more.
 *
 * WHAT A LINK IS NOT: consent, revenue, an order, a payment or a reorder. This module writes only
 * the WRITES tables. App payment history is READ (to choose a name and to report it) and never
 * created or duplicated. Marketing eligibility, complaint suppression, open-order suppression,
 * opt-out and timing all stay in repeat-revenue.mjs, which applies every one of them after a link
 * exists. tests/backend/legacy-linkage-import.test.mjs holds that line.
 *
 * THE RULES (planImport), owner answers of 2026-09-28:
 *   - UNDECIDED, or any decision without owner_confirmed, is rejected with the reason
 *   - every decided ledger_ref must resolve to exactly one row of the saved Revenue Track snapshot
 *     with its content hash unchanged, or it is stale (LEDGER_REF_STALE)
 *   - it must find its review-queue evidence row, and agree with its bucket
 *   - YES  -> a CONFIRMED link on the phone's identity (created if the phone has none). Needs a
 *            positive paid amount and a real order date
 *   - REVIEW -> a LATER row: parked, unresolved, never linked
 *   - NO   -> a REJECTED row with provenance, so this exact evidence (phone, submission, ledger row)
 *            is never suggested again automatically. Different evidence for the phone still may be
 *   - the same answer again on the same evidence is a no-op; a later YES or NO resolves a parked
 *     LATER row; any other change of answer is a conflict for Bray
 *   - several seasons for one phone are several evidence rows on one identity, never a conflict.
 *     Conflicts are: two different phones YES-claiming one ledger row, one payment claimed by two
 *     submissions, or surnames that disagree for one phone
 *   - the identity's name: the existing app customer name when present and trustworthy, then the
 *     historical (archived) paid order name, then the order-form name for an order that never
 *     entered the app. A missing surname is never guessed: NULL and flagged. The source is stored
 *     on the identity and on every link (name_source)
 * Every row carries provenance (export sha256, decision key, evidence fingerprint, bucket, why)
 * and its import batch, so undoing an import is one batch-scoped rollback (rollbackSql). */

export const WRITES = Object.freeze(['legacy_ledger_rows', 'customer_identities', 'purchase_evidence_links']);
export const PROTECTED_TABLES = Object.freeze(['contact_consent_events', 'reorder_opportunities', 'orders', 'revenue_entries']);

export const DECISIONS = Object.freeze(['YES', 'REVIEW', 'NO', 'UNDECIDED']);
export const CONFIDENCES = Object.freeze(['HIGH', 'REVIEW']);
export const NAME_SOURCES = Object.freeze(['APP_CUSTOMER', 'HISTORICAL_ORDER', 'ORDER_FORM', 'NONE']);
const BUCKET_OF = { HIGH: 'HIGH_CONFIDENCE', REVIEW: 'REVIEW_NEEDED' };

export const REASONS = Object.freeze({
  DECISION_UNDECIDED: 'owner has not decided',
  NOT_OWNER_CONFIRMED: 'a decision without owner confirmation',
  EVIDENCE_NOT_FOUND: 'no evidence row has this order ref and ledger row',
  EVIDENCE_AMBIGUOUS: 'more than one evidence row has this order ref and ledger row',
  EVIDENCE_DO_NOT_LINK: 'the evidence says do not link',
  CONFIDENCE_MISMATCH: 'the decision confidence disagrees with the evidence bucket',
  NO_PAID_AMOUNT: 'the ledger row has no positive paid amount',
  NO_ORDER_DATE: 'the form row has no real order date',
  LEDGER_REF_STALE: 'the ledger reference no longer resolves to exactly one unchanged snapshot row',
  CONFLICT_LEDGER_ROW_TWO_PEOPLE: 'two different phones claim the same paid ledger row',
  CONFLICT_SAME_PAYMENT_TWO_SUBMISSIONS: 'one paid ledger row is claimed by two form submissions',
  CONFLICT_SURNAME: 'surnames disagree for one phone',
  CONFLICT_PREVIOUSLY_REJECTED: 'this exact evidence was rejected before (NOT SAME PERSON)',
  CONFLICT_EXISTING_DECISION: 'the owner answered this exact evidence differently before'
});

/* The import date archived rows carry in source_timestamp. Never an order date. */
const IMPORT_DATE = '2026-08-29';
const LEDGER_REF = /^ledger:(\d{4}):r(\d+):([0-9a-f]{8})$/;
/* An archived order id (newId('ord'): 'ord_' + 20 hex) or an order-form row that was never imported.
   Exact formats, so no free text (a name, a phone) can ride in an order_ref or a key. */
const ORDER_REF = /^(ord_[0-9a-f]{20}|form row FORM-ROW-\d{1,6})$/;
const ISO_TS = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/* ---------------------------------------------------------------- decision export ---------- */

/* The export format is the one the private review page writes (its exportJson()), exactly:
     { exported_at, counts: { total, HIGH: {YES, REVIEW, NO, UNDECIDED}, REVIEW: {...}, owner_confirmed },
       decisions: [ { key, order_ref, ledger_ref, decision, confidence, owner_confirmed } ] }
   decisions sorted by key in plain code-unit order, every HIGH and REVIEW row present, no other
   fields, no names or phones. key = order_ref + '|' + ledger_ref, and both refs have exact formats. */
const TOP_FIELDS = ['exported_at', 'counts', 'decisions'];
const RECORD_FIELDS = ['key', 'order_ref', 'ledger_ref', 'decision', 'confidence', 'owner_confirmed'];

/* Strict. Takes the export's exact TEXT so the sha256 is of the bytes the owner produced.
   Throws one Error listing every problem (by record index, never by value). */
export function parseDecisions(text) {
  if (typeof text !== 'string') throw new Error('parseDecisions takes the export file text');
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new Error('decision export is not JSON: ' + e.message); }
  const bad = [];
  const fail = (m) => { if (bad.length < 25) bad.push(m); };
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('decision export must be an object with exported_at, counts, decisions');
  for (const k of Object.keys(doc)) if (!TOP_FIELDS.includes(k)) fail('unknown top-level field "' + k + '"');
  for (const k of TOP_FIELDS) if (!(k in doc)) fail('missing top-level field "' + k + '"');
  if ('exported_at' in doc && !(typeof doc.exported_at === 'string' && ISO_TS.test(doc.exported_at) && !isNaN(Date.parse(doc.exported_at)))) {
    fail('exported_at must be an ISO timestamp');
  }
  const records = Array.isArray(doc.decisions) ? doc.decisions : (fail('decisions must be an array'), []);
  records.forEach((r, i) => {
    const at = 'decision ' + i + ': ';
    if (!r || typeof r !== 'object' || Array.isArray(r)) { fail(at + 'must be an object'); return; }
    for (const k of Object.keys(r)) if (!RECORD_FIELDS.includes(k)) fail(at + 'unknown field "' + k + '"');
    for (const k of RECORD_FIELDS) if (!(k in r)) fail(at + 'missing "' + k + '"');
    for (const k of ['key', 'order_ref', 'ledger_ref']) if (k in r && !(typeof r[k] === 'string' && r[k].trim() === r[k] && r[k])) fail(at + k + ' must be a non-empty trimmed string');
    if (typeof r.ledger_ref === 'string' && !LEDGER_REF.test(r.ledger_ref)) fail(at + 'ledger_ref is not ledger:<tab>:r<row>:<8 hex>');
    if (typeof r.order_ref === 'string' && !ORDER_REF.test(r.order_ref)) fail(at + 'order_ref is neither ord_<20 hex> nor form row FORM-ROW-<n>');
    if (typeof r.key === 'string' && typeof r.order_ref === 'string' && typeof r.ledger_ref === 'string' && r.key !== r.order_ref + '|' + r.ledger_ref) {
      fail(at + 'key is not order_ref + "|" + ledger_ref');
    }
    if ('decision' in r && !DECISIONS.includes(r.decision)) fail(at + 'decision must be one of ' + DECISIONS.join(' | '));
    if ('confidence' in r && !CONFIDENCES.includes(r.confidence)) fail(at + 'confidence must be one of ' + CONFIDENCES.join(' | '));
    if ('owner_confirmed' in r && typeof r.owner_confirmed !== 'boolean') fail(at + 'owner_confirmed must be a boolean');
  });
  for (let i = 1; i < records.length; i++) {
    const a = records[i - 1] && records[i - 1].key, b = records[i] && records[i].key;
    if (typeof a === 'string' && typeof b === 'string') {
      if (a === b) fail('decision ' + i + ': duplicate key');
      else if (!(a < b)) fail('decision ' + i + ': decisions are not sorted by key');
    }
  }
  if ('counts' in doc) checkCounts(doc.counts, records, fail);
  if (bad.length) throw new Error('decision export rejected:\n  ' + bad.join('\n  '));
  const canonical = canonicalDecisionText(doc);
  /* THE APPROVED-PAYLOAD FINGERPRINT is the sha256 of the CANONICAL payload, so formatting can
     never change it and any change of substance always does. The review page writes canonical
     text, so for its own file this is also the sha256 of the bytes (the owner-approved export:
     11979095b8813a55c529fab096feb2e7a99a664adff05001fafda890c4c1658c). */
  return { exported_at: doc.exported_at, counts: doc.counts, decisions: records, sha256: sha256Hex(canonical),
           canonical_bytes: canonical === text };
}

/* The canonical decision payload: records sorted by key (code-unit order), every record's fields
   in one fixed order, counts in one fixed shape, JSON with one-space indent and a final newline,
   exactly as the review page's exportJson() writes it. */
export function canonicalDecisionText(doc) {
  const box = (b) => ({ YES: b.YES, REVIEW: b.REVIEW, NO: b.NO, UNDECIDED: b.UNDECIDED });
  const recs = [...doc.decisions].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((r) => ({ key: r.key, order_ref: r.order_ref, ledger_ref: r.ledger_ref, decision: r.decision, confidence: r.confidence, owner_confirmed: r.owner_confirmed }));
  const c = doc.counts;
  return JSON.stringify({ exported_at: doc.exported_at,
    counts: { total: c.total, HIGH: box(c.HIGH), REVIEW: box(c.REVIEW), owner_confirmed: c.owner_confirmed }, decisions: recs }, null, 1) + '\n';
}

/* counts must be exactly the review page's shape and agree with the decisions. */
function checkCounts(counts, records, fail) {
  if (!counts || typeof counts !== 'object' || Array.isArray(counts)) { fail('counts must be an object'); return; }
  const want = ['total', 'owner_confirmed', ...CONFIDENCES];
  for (const k of Object.keys(counts)) if (!want.includes(k)) fail('counts has unknown field "' + k + '"');
  const int = (v) => Number.isInteger(v) && v >= 0;
  if (!int(counts.total) || counts.total !== records.length) fail('counts.total disagrees with the decisions');
  if (!int(counts.owner_confirmed) || counts.owner_confirmed !== records.filter((r) => r && r.owner_confirmed === true).length) {
    fail('counts.owner_confirmed disagrees with the decisions');
  }
  for (const c of CONFIDENCES) {
    const box = counts[c];
    if (!box || typeof box !== 'object' || Array.isArray(box)) { fail('counts.' + c + ' must be an object'); continue; }
    for (const k of Object.keys(box)) if (!DECISIONS.includes(k)) fail('counts.' + c + ' has unknown field "' + k + '"');
    for (const d of DECISIONS) {
      const n = records.filter((r) => r && r.confidence === c && r.decision === d).length;
      if (!int(box[d]) || box[d] !== n) fail('counts.' + c + '.' + d + ' disagrees with the decisions');
    }
  }
}

/* ---------------------------------------------------------------- evidence ----------------- */

/* The review queue's content hash of a ledger row: sha256(tab|ledger name|ledger date text|due|paid),
   first 8 hex. The same hash the review page puts in ledger_ref. The name goes into the hash and
   nowhere else. */
export function ledgerContentHash(row) {
  return sha256Hex([row.ledger_tab, row.ledger_name, row.ledger_date, row.ledger_due, row.ledger_paid].join('|')).slice(0, 8);
}

export function parseLedgerRef(ref) {
  const m = String(ref || '').match(LEDGER_REF);
  return m ? { tab: m[1], row: Number(m[2]), hash: m[3], identity: m[1] + ':' + m[3] } : null;
}

/* THE SAVED REVENUE TRACK SNAPSHOT. ledger_ref's r<row> is the row's position in that snapshot's
   tab (the private parser's `idx`), NOT the live sheet row. A snapshot row is
   { tab, idx, name_raw, date, date_text, due, paid, canceled, freeish, no_contact }, as the
   private parseLedger() returns it. The review queue wrote a ledger row as
     ledger_name = name_raw, ledger_date = (date || '') + ' | ' + date_text.slice(0, 40),
     ledger_due = due ?? '', ledger_paid = paid ?? ''
   and the review page hashed those, so the same hash recomputed from the snapshot row says
   whether the row the owner decided about is still the row at that position. */
export function snapshotRowHash(L) {
  return ledgerContentHash({
    ledger_tab: L.tab, ledger_name: L.name_raw,
    ledger_date: (L.date || '') + ' | ' + String(L.date_text == null ? '' : L.date_text).slice(0, 40),
    ledger_due: L.due == null ? '' : L.due, ledger_paid: L.paid == null ? '' : L.paid
  });
}

export function indexSnapshot(rows) {
  const index = new Map();
  for (const L of rows || []) {
    if (!L || L.tab == null || !Number.isInteger(L.idx)) continue;
    const id = String(L.tab) + ':' + L.idx;
    index.set(id, [...(index.get(id) || []), L]);
  }
  return index;
}

/* Exactly one snapshot row at (tab, idx), and its content hash still the one in the ref. */
export function resolveLedgerRef(ref, snapshotIndex) {
  const p = parseLedgerRef(ref);
  if (!p) return null;
  const at = snapshotIndex.get(p.tab + ':' + p.row) || [];
  if (at.length !== 1 || snapshotRowHash(at[0]) !== p.hash) return null;
  return at[0];
}

/* '150' -> 15000, '152.5' -> 15250, '$1,234.56' -> 123456. Blank or unreadable -> null. No floats. */
export function centsFromText(t) {
  const s = String(t == null ? '' : t).replace(/[$,\s]/g, '');
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const cents = Number(m[2]) * 100 + Number((m[3] || '').padEnd(2, '0') || 0);
  return m[1] ? -cents : cents;
}

/* The order date this ledger row pays for. Merged forms list several dates; the review took the
   one delta_days points at, else the latest on or before the payment. */
export function purchaseDate(row) {
  const dates = String(row.order_date || '').split(/\s+/).filter((d) => ISO_DATE.test(d));
  const iso = String(row.ledger_date || '').split(' | ')[0].trim();
  const d = Number(row.delta_days);
  if (ISO_DATE.test(iso) && row.delta_days !== '' && row.delta_days != null && Number.isFinite(d)) {
    const want = addDays(iso, -d);
    if (dates.includes(want)) return want;
  }
  const before = dates.filter((t) => !ISO_DATE.test(iso) || t <= iso).sort();
  return before[before.length - 1] || dates[0] || null;
}

function addDays(iso, n) {
  const t = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}

/* Review-queue rows -> evidence keyed by order_ref|tab:hash. Names are used only for the hash. */
export function indexEvidence(rows) {
  const index = new Map();
  for (const r of rows || []) {
    if (!r || !r.order_ref || !r.ledger_tab) continue;
    const hash = ledgerContentHash(r);
    const id = r.order_ref + '|' + r.ledger_tab + ':' + hash;
    const ev = {
      order_ref: r.order_ref, ledger_tab: r.ledger_tab, content_hash: hash,
      phone_key: /^\d{10}$/.test(String(r.phone_key || '')) ? String(r.phone_key) : null,
      bucket: r.bucket, why: r.why || null, package: r.prior_package || null,
      order_date: purchaseDate(r),
      /* PRIVATE: the name on the order, for the identity and the surname check only. */
      name: String(r.name || '').trim() || null, surname: surnameOf(r.name),
      name_kind: String(r.order_ref).startsWith('ord_') ? 'HISTORICAL_ORDER' : 'ORDER_FORM',
      already_in_app: String(r.already_in_app || '').toLowerCase() === 'yes'
    };
    index.set(id, index.has(id) ? { ambiguous: true } : ev);
  }
  return index;
}

/* ---------------------------------------------------------------- names ------------------ */

/* The surname of a person's name, or null. Never guessed: one word, an email, or nothing left
   after titles is null. Lower case, for comparison only. */
const TITLE = /^(mr|mrs|ms|miss|dr|jr|sr|ii|iii|iv)$/i;
export function surnameOf(name) {
  const s = String(name == null ? '' : name);
  if (!s.trim() || s.includes('@')) return null;
  const words = s.replace(/\([^)]*\)/g, ' ').replace(/[^A-Za-z\s'-]/g, ' ').split(/\s+/)
    .map((w) => w.replace(/^['-]+|['-]+$/g, '')).filter((w) => w && !TITLE.test(w));
  if (words.length < 2) return null;
  const last = words[words.length - 1].toLowerCase();
  return last.length >= 2 ? last : null;
}

export function phoneKeyOf(v) {
  const d = String(v == null ? '' : v).replace(/\D/g, '');
  const p = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  return p.length === 10 ? p : null;
}

/* App payment history per phone, READ from the app's own orders and revenue entries (never
   written). Paid = a RECEIVED production revenue entry with money received, on a production order
   that is not an archived import. The app name is TRUSTWORTHY when every paid app order for the
   phone gives the same, present surname; the name used is the latest such order's.
   -> { [phone_key]: { paid: true, trustworthy, name, surname } } */
export function appHistoryFrom(orders, revenueEntries) {
  const byId = new Map((orders || []).map((o) => [o.id, o]));
  const paidIds = new Set((revenueEntries || []).filter((r) => r && r.order_id && r.status === 'RECEIVED'
    && Number(r.received_cents) > 0 && (r.data_mode || 'PRODUCTION') === 'PRODUCTION').map((r) => r.order_id));
  const seen = {};
  for (const id of paidIds) {
    const o = byId.get(id);
    if (!o || o.archived_at || (o.data_mode || 'PRODUCTION') !== 'PRODUCTION') continue;
    const pk = phoneKeyOf(o.phone);
    if (pk) (seen[pk] = seen[pk] || []).push(o);
  }
  const out = {};
  for (const [pk, list] of Object.entries(seen)) {
    const surnames = new Set(list.map((o) => surnameOf(o.customer_name)));
    const trustworthy = surnames.size === 1 && !surnames.has(null);
    const latest = [...list].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))[0];
    out[pk] = { paid: true, trustworthy, name: trustworthy ? String(latest.customer_name).trim() : null,
                surname: trustworthy ? [...surnames][0] : null };
  }
  return out;
}

/* ---------------------------------------------------------------- the plan ----------------- */

/* planImport(exported, evidenceRows, existing, opts)
     exported      parseDecisions() output
     evidenceRows  the review queue's rows
     existing      purchase_evidence_links rows, or { links, identities }
     opts.ledgerSnapshot  REQUIRED: the saved Revenue Track snapshot rows
     opts.appHistory      appHistoryFrom(...) (default: none)
     opts.now             ISO time stamped on created rows (default: the export time)
     opts.importBatch     default 'll1-' + the first 12 hex of the export sha256
   -> { create, parked, stored, noop, rejected, stale, conflicts, identities, meta }
   Every decision lands in exactly one of create / parked / stored / noop / rejected / stale /
   conflicts. Pure: the same inputs give the same plan. Owner decisions are decided_by BRAY at the
   export's exported_at. */
export function planImport(exported, evidenceRows, existing = [], opts = {}) {
  if (!exported || !Array.isArray(exported.decisions) || !exported.sha256) throw new Error('planImport needs parseDecisions() output');
  if (!Array.isArray(opts.ledgerSnapshot)) throw new Error('planImport needs opts.ledgerSnapshot (the saved Revenue Track snapshot rows)');
  const ex = Array.isArray(existing) ? { links: existing, identities: [] } : { links: (existing && existing.links) || [], identities: (existing && existing.identities) || [] };
  const app = opts.appHistory || {};
  const exportSha = exported.sha256;
  const batch = opts.importBatch || ('ll1-' + exportSha.slice(0, 12));
  const ctx = { batch, exportSha, decidedBy: 'BRAY', decidedAt: exported.exported_at, now: opts.now || exported.exported_at };
  const evidence = indexEvidence(evidenceRows);
  const snapshot = indexSnapshot(opts.ledgerSnapshot);
  const links = ex.links.map((x) => ({ ...x, _ledger: (parseLedgerRef(x.ledger_fingerprint) || {}).identity || x.ledger_fingerprint }));
  const identityOf = new Map(ex.identities.map((i) => [i.phone_key, i]));

  const out = { create: [], parked: [], stored: [], noop: [], rejected: [], stale: [], conflicts: [], identities: [] };
  const yes = [];
  const say = (list, key, reason) => out[list].push({ key, reason });

  for (const d of exported.decisions) {
    if (d.decision === 'UNDECIDED') { say('rejected', d.key, 'DECISION_UNDECIDED'); continue; }
    if (d.owner_confirmed !== true) { say('rejected', d.key, 'NOT_OWNER_CONFIRMED'); continue; }
    const L = resolveLedgerRef(d.ledger_ref, snapshot);
    if (!L) { say('stale', d.key, 'LEDGER_REF_STALE'); continue; }
    const ref = parseLedgerRef(d.ledger_ref);
    const ev = evidence.get(d.order_ref + '|' + ref.tab + ':' + ref.hash);
    if (!ev || !ev.phone_key) { say('rejected', d.key, 'EVIDENCE_NOT_FOUND'); continue; }
    if (ev.ambiguous) { say('rejected', d.key, 'EVIDENCE_AMBIGUOUS'); continue; }
    if (ev.bucket !== 'HIGH_CONFIDENCE' && ev.bucket !== 'REVIEW_NEEDED') { say('rejected', d.key, 'EVIDENCE_DO_NOT_LINK'); continue; }
    if (BUCKET_OF[d.confidence] !== ev.bucket) { say('rejected', d.key, 'CONFIDENCE_MISMATCH'); continue; }
    if (d.decision === 'YES') {
      if (!(centsFromText(L.paid) > 0)) { say('rejected', d.key, 'NO_PAID_AMOUNT'); continue; }
      if (!ev.order_date || ev.order_date === IMPORT_DATE) { say('rejected', d.key, 'NO_ORDER_DATE'); continue; }
    }
    const item = { d, ev, ref, L };
    /* The same exact evidence (phone, submission, ledger row) already decided. */
    const prior = links.find((x) => x.phone_key === ev.phone_key && x.submission_key === d.order_ref && x.ledger_fingerprint === d.ledger_ref);
    if (prior) {
      const was = prior.state, now = { YES: 'CONFIRMED', REVIEW: 'LATER', NO: 'REJECTED' }[d.decision];
      if (was === now) { out.noop.push({ key: d.key, link_id: prior.id }); continue; }
      if (was === 'LATER' && d.decision === 'YES') { yes.push({ ...item, prior }); continue; }
      if (was === 'LATER' && d.decision === 'NO') { out.stored.push(resolveRow(item, prior, 'REJECTED', null, ctx)); continue; }
      say('conflicts', d.key, was === 'REJECTED' ? 'CONFLICT_PREVIOUSLY_REJECTED' : 'CONFLICT_EXISTING_DECISION');
      continue;
    }
    if (d.decision === 'YES') yes.push(item);
    else if (d.decision === 'REVIEW') out.parked.push(newRow(item, 'LATER', null, ctx));
    else out.stored.push(newRow(item, 'REJECTED', null, ctx));
  }

  /* One paid ledger row is one purchase by one person. Two phones claiming it, or two submissions,
     go back to Bray. A LATER or REJECTED row claims nothing. */
  const confirmedOn = (ledger) => links.filter((x) => x.state === 'CONFIRMED' && x._ledger === ledger);
  let alive = [];
  for (const c of yes) {
    const rivals = [...yes.filter((y) => y.ref.identity === c.ref.identity).map((y) => ({ phone: y.ev.phone_key, sub: y.d.order_ref })),
                    ...confirmedOn(c.ref.identity).map((x) => ({ phone: x.phone_key, sub: x.submission_key }))];
    if (new Set(rivals.map((r) => r.phone)).size > 1) say('conflicts', c.d.key, 'CONFLICT_LEDGER_ROW_TWO_PEOPLE');
    else if (new Set(rivals.map((r) => r.sub)).size > 1) say('conflicts', c.d.key, 'CONFLICT_SAME_PAYMENT_TWO_SUBMISSIONS');
    else alive.push(c);
  }
  /* One phone, one person: every surname it carries must agree (its evidence, its identity, its
     trustworthy app name). Several seasons with one surname are fine. */
  const byPhone = new Map();
  for (const c of alive) byPhone.set(c.ev.phone_key, [...(byPhone.get(c.ev.phone_key) || []), c]);
  for (const [phone, list] of byPhone) {
    const known = identityOf.get(phone), a = app[phone];
    const surnames = new Set([...list.map((c) => c.ev.surname), known && known.surname, a && a.trustworthy && a.surname].filter(Boolean));
    if (surnames.size > 1) { for (const c of list) say('conflicts', c.d.key, 'CONFLICT_SURNAME'); byPhone.delete(phone); continue; }
    const identity = known || newIdentity(phone, list, a, ctx);
    if (!known) out.identities.push(identity);
    for (const c of list) {
      const row = c.prior ? resolveRow(c, c.prior, 'CONFIRMED', identity, ctx) : newRow(c, 'CONFIRMED', identity, ctx);
      row.on_existing_identity = !!known;
      row.app_history_present = !!((a && a.paid) || c.ev.already_in_app);
      out.create.push(row);
    }
  }

  const tally = (list) => list.reduce((m, x) => (m[x.reason] = (m[x.reason] || 0) + 1, m), {});
  const decided = out.create.length + out.parked.length + out.stored.length + out.noop.length
    + out.rejected.length + out.stale.length + out.conflicts.length;
  if (decided !== exported.decisions.length) throw new Error('planImport lost a decision: ' + decided + ' of ' + exported.decisions.length);
  const count = (list, f) => list.filter(f).length;
  out.meta = {
    import_batch: batch, export_sha256: exportSha, decided_by: ctx.decidedBy, decided_at: ctx.decidedAt, now: ctx.now,
    counts: {
      decisions: exported.decisions.length,
      approved_yes: count(exported.decisions, (d) => d.decision === 'YES' && d.owner_confirmed === true),
      create: out.create.length,
      create_new: count(out.create, (r) => r.kind === 'CREATE'),
      create_resolved_parked: count(out.create, (r) => r.kind === 'RESOLVE'),
      create_on_existing_identity: count(out.create, (r) => r.on_existing_identity),
      create_app_history_present: count(out.create, (r) => r.app_history_present),
      create_ledger_flagged: count(out.create, (r) => r.ledger && (r.ledger.canceled || r.ledger.free || r.ledger.no_contact)),
      identities: out.identities.length,
      identities_surname_missing: count(out.identities, (i) => i.surname_missing === 1),
      identities_by_name_source: out.identities.reduce((m, i) => (m[i.name_source] = (m[i.name_source] || 0) + 1, m), {}),
      noop: out.noop.length,
      rejected: out.rejected.length, rejected_by_reason: tally(out.rejected),
      parked: out.parked.length,
      stored: out.stored.length, stored_resolved_parked: count(out.stored, (r) => r.kind === 'RESOLVE'),
      stale: out.stale.length,
      conflicts: out.conflicts.length, conflicts_by_reason: tally(out.conflicts),
      production_writes: 0
    }
  };
  return out;
}

/* The identity for a phone that has none yet. Name precedence: trustworthy app customer name, then
   the archived paid order's name, then the order-form name. Surname never guessed. The name is
   private data: it goes into the private SQL and the database, never into a log. */
function newIdentity(phone, list, app, ctx) {
  const sorted = [...list].sort((a, b) => (a.d.key < b.d.key ? -1 : 1));
  const pick = (app && app.trustworthy && app.name) ? { name: app.name, source: 'APP_CUSTOMER' }
    : [['HISTORICAL_ORDER'], ['ORDER_FORM']].map(([k]) => sorted.find((c) => c.ev.name_kind === k && c.ev.name))
        .filter(Boolean).map((c) => ({ name: c.ev.name, source: c.ev.name_kind }))[0]
    || { name: null, source: 'NONE' };
  const surname = surnameOf(pick.name);
  return {
    id: 'cid_' + sha256Hex('identity|' + phone).slice(0, 20), phone_key: phone,
    canonical_name: pick.name, surname, surname_missing: surname ? 0 : 1, name_source: pick.source,
    evidence_keys: JSON.stringify(sorted.map((c) => c.d.key)),
    decisions_sha256: ctx.exportSha, decided_by: ctx.decidedBy, decided_at: ctx.decidedAt,
    import_batch: ctx.batch,
    provenance: JSON.stringify({ source: 'legacy_link_decisions.json', export_sha256: ctx.exportSha, import_batch: ctx.batch,
      name_source: pick.source, evidence_keys: sorted.map((c) => c.d.key) }),
    data_mode: 'PRODUCTION', created_at: ctx.now, updated_at: ctx.now
  };
}

function provenanceOf({ d, ev }, ctx) {
  return JSON.stringify({ source: 'legacy_link_decisions.json', export_sha256: ctx.exportSha, key: d.key,
    evidence_fingerprint: d.ledger_ref, submission_key: d.order_ref, decision: d.decision, owner_confirmed: d.owner_confirmed === true,
    confidence: d.confidence,
    bucket: ev.bucket, why: ev.why, import_batch: ctx.batch });
}

function ledgerRowOf({ d, ref, L }, provenance, ctx) {
  return {
    id: 'llr_' + sha256Hex(d.ledger_ref).slice(0, 20), fingerprint: d.ledger_ref,
    ledger_tab: ref.tab, ledger_row_index: ref.row, content_hash: ref.hash, name_text: null,
    ledger_date: ISO_DATE.test(String(L.date || '')) ? L.date : null, package_text: null,
    due_cents: centsFromText(L.due), paid_cents: centsFromText(L.paid),
    canceled: L.canceled ? 1 : 0, free: L.freeish ? 1 : 0, no_contact: L.no_contact ? 1 : 0,
    source: 'REVENUE_TRACK_SNAPSHOT', decisions_sha256: ctx.exportSha, decided_by: ctx.decidedBy, decided_at: ctx.decidedAt,
    import_batch: ctx.batch, provenance, data_mode: 'PRODUCTION', created_at: ctx.now
  };
}

function newRow(item, state, identity, ctx) {
  const { d, ev } = item;
  const provenance = provenanceOf(item, ctx);
  return {
    key: d.key, kind: 'CREATE', state,
    ledger: ledgerRowOf(item, provenance, ctx),
    link: {
      id: 'pel_' + sha256Hex(ev.phone_key + '|' + d.key).slice(0, 20), phone_key: ev.phone_key,
      identity_id: identity ? identity.id : null, submission_key: d.order_ref, ledger_fingerprint: d.ledger_ref,
      decision_key: d.key, order_date: ev.order_date, package: ev.package, bucket: ev.bucket, why: ev.why,
      name_source: identity ? identity.name_source : null, state, decision: d.decision, owner_confirmed: d.owner_confirmed === true ? 1 : 0,
      decisions_sha256: ctx.exportSha, decided_by: ctx.decidedBy, decided_at: ctx.decidedAt,
      resolved_by: null, resolved_at: null, resolved_batch: null, resolved_provenance: null,
      import_batch: ctx.batch, provenance, data_mode: 'PRODUCTION', created_at: ctx.now, updated_at: ctx.now
    }
  };
}

/* A parked (LATER) row answered by this export. decided_* stays the parking decision; resolved_*
   records this one, so rolling back this batch restores the parked row exactly. */
function resolveRow(item, prior, state, identity, ctx) {
  return {
    key: item.d.key, kind: 'RESOLVE', state, link_id: prior.id,
    set: { state, identity_id: identity ? identity.id : null, name_source: identity ? identity.name_source : null,
           order_date: item.ev.order_date, resolved_by: ctx.decidedBy, resolved_at: ctx.decidedAt,
           resolved_batch: ctx.batch, resolved_provenance: provenanceOf(item, ctx), updated_at: ctx.now }
  };
}

/* ---------------------------------------------------------------- the endpoint's locks ------ */

/* The exact columns of each table the endpoint accepts. A row with any other column, or missing
   one, is refused: the endpoint takes planned rows, never raw exports. */
export const LEDGER_COLUMNS = Object.freeze(['id', 'fingerprint', 'ledger_tab', 'ledger_row_index', 'content_hash', 'name_text',
  'ledger_date', 'package_text', 'due_cents', 'paid_cents', 'canceled', 'free', 'no_contact', 'source', 'decisions_sha256',
  'decided_by', 'decided_at', 'import_batch', 'provenance', 'data_mode', 'created_at']);
export const IDENTITY_COLUMNS = Object.freeze(['id', 'phone_key', 'canonical_name', 'surname', 'surname_missing', 'name_source',
  'evidence_keys', 'decisions_sha256', 'decided_by', 'decided_at', 'import_batch', 'provenance', 'data_mode', 'created_at', 'updated_at']);
export const LINK_COLUMNS = Object.freeze(['id', 'phone_key', 'identity_id', 'submission_key', 'ledger_fingerprint', 'decision_key',
  'order_date', 'package', 'bucket', 'why', 'name_source', 'state', 'decision', 'owner_confirmed', 'decisions_sha256',
  'decided_by', 'decided_at', 'resolved_by', 'resolved_at', 'resolved_batch', 'resolved_provenance', 'import_batch',
  'provenance', 'data_mode', 'created_at', 'updated_at']);
const STATE_FOR = { YES: 'CONFIRMED', REVIEW: 'LATER', NO: 'REJECTED' };
/* Columns that say when a row was planned, not what it is: a re-planned identical row is the same row. */
const WHEN = new Set(['created_at', 'updated_at']);
const sameRow = (a, b, cols) => cols.every((c) => WHEN.has(c) || String(a[c] ?? '') === String(b[c] ?? ''));

/* The request body a planned import becomes. Only new rows; a parked row being resolved is not
   something this release writes. */
export function importBody(plan, { dryRun = true, bookmark = null, decisionsText, approvedSha = null } = {}) {
  const rows = [...plan.create, ...plan.parked, ...plan.stored];
  if (rows.some((r) => r.kind !== 'CREATE')) throw new Error('this release writes new rows only; the plan resolves a parked row');
  if (typeof decisionsText !== 'string') throw new Error('importBody needs the decision export text the plan was made from');
  const ledgers = new Map();
  for (const r of rows) if (!ledgers.has(r.ledger.fingerprint)) ledgers.set(r.ledger.fingerprint, r.ledger);
  return { batch_id: plan.meta.import_batch, decisions_sha256: plan.meta.export_sha256, dry_run: dryRun,
           /* The owner's decision export itself: keys, refs and decisions only (parseDecisions refuses
              any other field), so the server can hold every row to a decision the owner made. */
           decisions_export: decisionsText,
           ...(approvedSha ? { approved_sha256: approvedSha } : {}),
           ...(bookmark ? { bookmark } : {}),
           rows: { ledger_rows: [...ledgers.values()], identities: plan.identities, links: rows.map((r) => r.link) } };
}

/* The script's last word: what the database holds after the apply must be what was approved.
   readBack is the endpoint's SELECT-after-batch answer. -> [] when it matches, else the differences. */
export function readBackMismatches(readBack, expect, missing) {
  const out = [];
  const st = (readBack && readBack.links_by_state) || {};
  for (const [state, key] of [['CONFIRMED', 'create'], ['LATER', 'review'], ['REJECTED', 'no']]) {
    if (key in expect && (st[state] || 0) !== expect[key]) out.push(state + ' in the database ' + (st[state] || 0) + ', expected ' + expect[key]);
  }
  for (const t of ['ledger_rows', 'identities', 'links']) {
    const r = readBack && readBack[t];
    if (!r || r.in_database !== r.requested) out.push(t + ' in the database ' + (r ? r.in_database : '?') + ' of ' + (r ? r.requested : '?') + ' requested');
  }
  if (missing !== 0) out.push('missing ' + missing);
  return out;
}

/* validateLegacyLinkRows(body, existing) — every lock the endpoint holds, as a pure function.
     body      { batch_id, decisions_sha256, rows: { ledger_rows, identities, links } }
     existing  every row already in the three tables: { ledger_rows, identities, links }
   -> { fatal } for a body that is not an import at all, else
      { problems: [{ table, id, key?, reason }], status: { table: { id: NEW|PRESENT } }, counts }
   DECISION LOCK: a link's state is exactly its owner-confirmed decision (YES -> CONFIRMED,
     REVIEW -> LATER, NO -> REJECTED), all carried in the provenance of the same export.
   EVIDENCE LOCK: a link's ledger fingerprint must be a ledger row in the same request; a ledger row
     whose snapshot position already holds a different fingerprint is STALE, and so is every link
     on it; an existing link for the same phone and submission on a different ledger row is STALE.
   Identical rows already present are PRESENT (the import is idempotent). Names are never echoed. */
export function validateLegacyLinkRows(body, existing = {}, exportDoc = null) {
  if (!body || typeof body !== 'object') return { fatal: 'body must be an object' };
  const sha = body.decisions_sha256, batch = body.batch_id;
  if (!/^[0-9a-f]{64}$/.test(String(sha || ''))) return { fatal: 'decisions_sha256 must be 64 hex' };
  if (batch !== 'll1-' + sha.slice(0, 12)) return { fatal: 'batch_id must be ll1- + the first 12 hex of decisions_sha256' };
  /* THE APPROVED EXPORT. Every row must answer to a decision in it, and it must be the export the
     hash names. */
  if (exportDoc && exportDoc.sha256 !== sha) return { fatal: 'decisions_export does not hash to decisions_sha256' };
  const record = exportDoc ? new Map(exportDoc.decisions.map((d) => [d.key, d])) : null;
  const rows = body.rows || {};
  for (const k of ['ledger_rows', 'identities', 'links']) if (!Array.isArray(rows[k])) return { fatal: 'rows.' + k + ' must be an array' };
  if (Object.keys(rows).some((k) => !['ledger_rows', 'identities', 'links'].includes(k))) return { fatal: 'rows has an unknown list' };
  if (rows.links.length === 0) return { fatal: 'no links to import' };
  if (rows.ledger_rows.length + rows.identities.length + rows.links.length > 3000) return { fatal: 'too many rows for one batch' };
  const ex = { ledger_rows: existing.ledger_rows || [], identities: existing.identities || [], links: existing.links || [] };

  const problems = [];
  const status = { ledger_rows: {}, identities: {}, links: {} };
  const bad = (table, row, reason) => { problems.push({ table, id: row && row.id, ...(row && row.decision_key ? { key: row.decision_key } : {}), reason }); };
  const exact = (row, cols) => row && typeof row === 'object' && !Array.isArray(row)
    && Object.keys(row).length === cols.length && cols.every((c) => Object.prototype.hasOwnProperty.call(row, c));
  const prov = (row) => { try { const p = JSON.parse(row.provenance); return p && typeof p === 'object' ? p : null; } catch { return null; } };
  const common = (row) => row.decisions_sha256 === sha && row.import_batch === batch && row.data_mode === 'PRODUCTION'
    && typeof row.decided_by === 'string' && row.decided_by && ISO_TS.test(String(row.decided_at || '')) && ISO_TS.test(String(row.created_at || ''))
    && (prov(row) || {}).export_sha256 === sha && (prov(row) || {}).import_batch === batch;
  const dupes = (list, f) => { const seen = new Map(); for (const r of list) { const k = f(r); seen.set(k, (seen.get(k) || 0) + 1); } return seen; };

  /* LEDGER ROWS: read-only evidence, one per snapshot position. */
  const ledgerDup = dupes(rows.ledger_rows, (r) => r && r.fingerprint), posDup = dupes(rows.ledger_rows, (r) => r && (r.ledger_tab + ':' + r.ledger_row_index));
  const ledgerOk = new Map();
  for (const r of rows.ledger_rows) {
    if (!exact(r, LEDGER_COLUMNS)) { bad('ledger_rows', r, 'INVALID_COLUMNS'); continue; }
    const p = parseLedgerRef(r.fingerprint);
    if (!p || p.tab !== String(r.ledger_tab) || p.row !== r.ledger_row_index || p.hash !== r.content_hash
        || r.id !== 'llr_' + sha256Hex(r.fingerprint).slice(0, 20)) { bad('ledger_rows', r, 'INVALID_FINGERPRINT'); continue; }
    if (!common(r) || r.name_text !== null || r.source !== 'REVENUE_TRACK_SNAPSHOT'
        || !(r.paid_cents === null || Number.isInteger(r.paid_cents))) { bad('ledger_rows', r, 'INVALID_ROW'); continue; }
    if (ledgerDup.get(r.fingerprint) > 1 || posDup.get(r.ledger_tab + ':' + r.ledger_row_index) > 1) { bad('ledger_rows', r, 'INVALID_DUPLICATE'); continue; }
    const same = ex.ledger_rows.find((x) => x.fingerprint === r.fingerprint);
    const atPos = ex.ledger_rows.find((x) => String(x.ledger_tab) === String(r.ledger_tab) && Number(x.ledger_row_index) === r.ledger_row_index);
    if (atPos && atPos.fingerprint !== r.fingerprint) { bad('ledger_rows', r, 'STALE_LEDGER_ROW'); continue; }
    if (same && !['ledger_date', 'due_cents', 'paid_cents', 'canceled', 'free', 'no_contact'].every((c) => String(same[c] ?? '') === String(r[c] ?? ''))) {
      bad('ledger_rows', r, 'STALE_LEDGER_ROW'); continue;
    }
    status.ledger_rows[r.id] = same ? 'PRESENT' : 'NEW';
    ledgerOk.set(r.fingerprint, r);
  }

  /* IDENTITIES: one per phone, with the id the phone determines. */
  const phoneDup = dupes(rows.identities, (r) => r && r.phone_key);
  const identityOk = new Map();
  for (const r of rows.identities) {
    if (!exact(r, IDENTITY_COLUMNS)) { bad('identities', r, 'INVALID_COLUMNS'); continue; }
    let keys = null; try { keys = JSON.parse(r.evidence_keys); } catch {}
    if (!/^\d{10}$/.test(String(r.phone_key)) || r.id !== 'cid_' + sha256Hex('identity|' + r.phone_key).slice(0, 20)
        || !NAME_SOURCES.includes(r.name_source) || !common(r) || !Array.isArray(keys) || !keys.length
        || (r.surname === null) !== (r.surname_missing === 1)) { bad('identities', r, 'INVALID_ROW'); continue; }
    if (record && !keys.every((k) => record.has(k) && record.get(k).decision === 'YES')) { bad('identities', r, 'NOT_IN_APPROVED_EXPORT'); continue; }
    if (phoneDup.get(r.phone_key) > 1) { bad('identities', r, 'INVALID_DUPLICATE'); continue; }
    const had = ex.identities.find((x) => x.phone_key === r.phone_key);
    if (had && had.id !== r.id) { bad('identities', r, 'CONFLICT_IDENTITY_EXISTS'); continue; }
    if (had && had.surname && r.surname && had.surname !== r.surname) { bad('identities', r, 'CONFLICT_SURNAME'); continue; }
    status.identities[r.id] = had ? 'PRESENT' : 'NEW';
    identityOk.set(r.id, r);
  }
  const identityById = new Map([...ex.identities.map((x) => [x.id, x]), ...identityOk]);

  /* LINKS: the decision lock and the evidence lock. */
  const idDup = dupes(rows.links, (r) => r && r.id), keyDup = dupes(rows.links, (r) => r && r.decision_key);
  const confirmedOnLedger = dupes(rows.links.filter((r) => r && r.state === 'CONFIRMED'), (r) => r.ledger_fingerprint);
  for (const r of rows.links) {
    if (!exact(r, LINK_COLUMNS)) { bad('links', r, 'INVALID_COLUMNS'); continue; }
    const p = prov(r) || {};
    if (!ORDER_REF.test(String(r.submission_key)) || !parseLedgerRef(r.ledger_fingerprint) || !/^\d{10}$/.test(String(r.phone_key))
        || r.decision_key !== r.submission_key + '|' + r.ledger_fingerprint
        || r.id !== 'pel_' + sha256Hex(r.phone_key + '|' + r.decision_key).slice(0, 20) || !common(r)) { bad('links', r, 'INVALID_ROW'); continue; }
    if (idDup.get(r.id) > 1) { bad('links', r, 'INVALID_DUPLICATE'); continue; }
    if (r.resolved_by !== null || r.resolved_at !== null || r.resolved_batch !== null || r.resolved_provenance !== null) {
      bad('links', r, 'INVALID_RESOLUTION'); continue;
    }
    /* DECISION LOCK */
    if (!(r.decision in STATE_FOR) || STATE_FOR[r.decision] !== r.state || r.owner_confirmed !== 1 || p.owner_confirmed !== true
        || p.decision !== r.decision || p.key !== r.decision_key || p.evidence_fingerprint !== r.ledger_fingerprint
        || p.submission_key !== r.submission_key || r.decided_by !== 'BRAY') { bad('links', r, 'DECISION_LOCK'); continue; }
    /* EXPORT LOCK: the owner made exactly this decision, once, in the approved export. */
    if (record) {
      const d = record.get(r.decision_key);
      if (!d || d.decision !== r.decision || d.owner_confirmed !== true || d.ledger_ref !== r.ledger_fingerprint || d.order_ref !== r.submission_key
          || ({ HIGH: 'HIGH_CONFIDENCE', REVIEW: 'REVIEW_NEEDED' })[d.confidence] !== r.bucket || keyDup.get(r.decision_key) > 1) {
        bad('links', r, 'NOT_IN_APPROVED_EXPORT'); continue;
      }
    }
    /* EVIDENCE LOCK */
    const L = ledgerOk.get(r.ledger_fingerprint);
    if (!L) {
      const staleLedger = rows.ledger_rows.some((x) => x && x.fingerprint === r.ledger_fingerprint);
      bad('links', r, staleLedger ? 'STALE_LEDGER_ROW' : 'EVIDENCE_LOCK'); continue;
    }
    if (r.state === 'CONFIRMED') {
      const idn = identityById.get(r.identity_id);
      if (!idn || idn.phone_key !== r.phone_key || r.name_source !== idn.name_source) { bad('links', r, 'IDENTITY_MISMATCH'); continue; }
      if (!ISO_DATE.test(String(r.order_date || '')) || r.order_date === IMPORT_DATE) { bad('links', r, 'NO_ORDER_DATE'); continue; }
      if (!(L.paid_cents > 0)) { bad('links', r, 'NO_PAID_AMOUNT'); continue; }
      if (confirmedOnLedger.get(r.ledger_fingerprint) > 1) { bad('links', r, 'CONFLICT_LEDGER_ROW_TWO_PEOPLE'); continue; }
    } else if (r.identity_id !== null || r.name_source !== null) { bad('links', r, 'DECISION_LOCK'); continue; }
    const had = ex.links.find((x) => x.id === r.id);
    if (had) {
      if (sameRow(had, r, LINK_COLUMNS)) { status.links[r.id] = 'PRESENT'; continue; }
      bad('links', r, 'CONFLICT_EXISTING_DECISION'); continue;
    }
    if (ex.links.some((x) => x.phone_key === r.phone_key && x.submission_key === r.submission_key && x.ledger_fingerprint !== r.ledger_fingerprint)) {
      bad('links', r, 'STALE_SUBMISSION'); continue;
    }
    if (ex.links.some((x) => x.phone_key === r.phone_key && x.submission_key === r.submission_key && x.ledger_fingerprint === r.ledger_fingerprint)) {
      bad('links', r, 'CONFLICT_EXISTING_DECISION'); continue;
    }
    if (r.state === 'CONFIRMED' && ex.links.some((x) => x.state === 'CONFIRMED' && x.ledger_fingerprint === r.ledger_fingerprint)) {
      bad('links', r, 'CONFLICT_LEDGER_ROW_TWO_PEOPLE'); continue;
    }
    status.links[r.id] = 'NEW';
  }
  /* Nothing rides along: every ledger row and identity in the request is used by a link in it. */
  const used = new Set(rows.links.map((r) => r && r.ledger_fingerprint));
  for (const r of rows.ledger_rows) if (r && status.ledger_rows[r.id] && !used.has(r.fingerprint)) { bad('ledger_rows', r, 'INVALID_UNUSED'); delete status.ledger_rows[r.id]; }
  const linked = new Set(rows.links.filter((r) => r && r.state === 'CONFIRMED').map((r) => r.identity_id));
  for (const r of rows.identities) if (r && status.identities[r.id] && !linked.has(r.id)) { bad('identities', r, 'INVALID_UNUSED'); delete status.identities[r.id]; }

  const n = (t, v) => Object.values(status[t]).filter((x) => x === v).length;
  const byState = (v) => rows.links.filter((r) => r && status.links[r.id] === v)
    .reduce((m, r) => (m[r.state] = (m[r.state] || 0) + 1, m), {});
  const byReason = problems.reduce((m, x) => (m[x.reason] = (m[x.reason] || 0) + 1, m), {});
  return { problems, status, counts: {
    ...(exportDoc ? { export: { decisions: exportDoc.decisions.length,
      with_a_row: new Set(rows.links.map((r) => r && r.decision_key)).size } } : {}),
    requested: { ledger_rows: rows.ledger_rows.length, identities: rows.identities.length, links: rows.links.length },
    new: { ledger_rows: n('ledger_rows', 'NEW'), identities: n('identities', 'NEW'), links: n('links', 'NEW'), links_by_state: byState('NEW') },
    present: { ledger_rows: n('ledger_rows', 'PRESENT'), identities: n('identities', 'PRESENT'), links: n('links', 'PRESENT'), links_by_state: byState('PRESENT') },
    problems: problems.length, problems_by_reason: byReason,
    stale: problems.filter((x) => /^STALE/.test(x.reason)).length
  } };
}

/* ---------------------------------------------------------------- SQL text ----------------- */

export function sqlLiteral(v) {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number') { if (!Number.isInteger(v)) throw new Error('non-integer number in SQL'); return String(v); }
  if (typeof v === 'boolean') return v ? '1' : '0';
  const s = String(v);
  if (/\u0000/.test(s)) throw new Error('NUL in SQL text');
  return "'" + s.replace(/'/g, "''") + "'";
}

const insertSql = (verb, table, row) => {
  const cols = Object.keys(row);
  return verb + ' INTO ' + table + ' (' + cols.join(', ') + ') VALUES (' + cols.map((c) => sqlLiteral(row[c])).join(', ') + ');';
};

/* The exact mutations the plan proposes, in dependency order: ledger evidence, identities, new
   links, then the parked rows this export resolves. Only the WRITES tables ever appear. */
export function planToSql(plan) {
  const rows = [...(plan.create || []), ...(plan.parked || []), ...(plan.stored || [])];
  const ledgers = new Map();
  for (const r of rows) if (r.ledger && !ledgers.has(r.ledger.fingerprint)) ledgers.set(r.ledger.fingerprint, r.ledger);
  return [
    ...[...ledgers.values()].map((l) => insertSql('INSERT OR IGNORE', 'legacy_ledger_rows', l)),
    ...(plan.identities || []).map((i) => insertSql('INSERT', 'customer_identities', i)),
    ...rows.filter((r) => r.kind === 'CREATE').map((r) => insertSql('INSERT', 'purchase_evidence_links', r.link)),
    ...rows.filter((r) => r.kind === 'RESOLVE').map((r) => 'UPDATE purchase_evidence_links SET '
      + Object.keys(r.set).map((c) => c + ' = ' + sqlLiteral(r.set[c])).join(', ')
      + ' WHERE id = ' + sqlLiteral(r.link_id) + " AND state = 'LATER';")
  ];
}

/* Undo one import batch, and only it: parked rows it resolved go back to LATER exactly as they
   were (a parked row is only ever changed by a resolution, so updated_at returns to created_at),
   then its links, then identities and ledger rows no remaining link uses. */
export function rollbackSql(batch) {
  const b = sqlLiteral(batch);
  return [
    /* The rollback is audited, and it moves the batch to a new audit generation, so an apply after
       it records its own audit row (an apply's audit id is per batch AND generation). */
    "INSERT INTO audit_log (id, actor_type, actor_id, action, entity_type, entity_id, before_json, after_json, created_at) " +
      "SELECT 'aud_' || " + b + " || '_rollback_' || (SELECT COUNT(*) FROM audit_log WHERE action = 'LEGACY_LINKS_ROLLBACK' AND entity_id = " + b + "), " +
      "'OPERATOR', 'ROLLBACK', 'LEGACY_LINKS_ROLLBACK', 'legacy_link_batch', " + b + ", NULL, NULL, strftime('%Y-%m-%dT%H:%M:%fZ', 'now');",
    "UPDATE purchase_evidence_links SET state = 'LATER', identity_id = NULL, name_source = NULL, resolved_by = NULL, resolved_at = NULL, resolved_batch = NULL, resolved_provenance = NULL, updated_at = created_at WHERE resolved_batch = " + b + ';',
    'DELETE FROM purchase_evidence_links WHERE import_batch = ' + b + ';',
    'DELETE FROM customer_identities WHERE import_batch = ' + b + ' AND id NOT IN (SELECT identity_id FROM purchase_evidence_links WHERE identity_id IS NOT NULL);',
    'DELETE FROM legacy_ledger_rows WHERE import_batch = ' + b + ' AND fingerprint NOT IN (SELECT ledger_fingerprint FROM purchase_evidence_links);'
  ];
}

/* ---------------------------------------------------------------- CSV ---------------------- */

export function parseCsv(text) {
  const t = String(text).replace(/\r/g, '');
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"' && t[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [h, ...b] = rows.filter((r) => r.length > 1);
  return h ? b.map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] ?? '']))) : [];
}

/* ---------------------------------------------------------------- sha256 ------------------- */

/* Synchronous SHA-256 of a UTF-8 string, so the plan stays a pure function that also runs in a
   Worker (crypto.subtle is async). The suite checks it against node:crypto. */
const K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];
const rotr = (x, n) => (x >>> n) | (x << (32 - n));

export function sha256Hex(str) {
  const bytes = new TextEncoder().encode(String(str));
  const len = bytes.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(bytes); padded[len] = 0x80;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(len / 0x20000000));
  dv.setUint32(padded.length - 4, (len << 3) >>> 0);
  const H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const W = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let t = 0; t < 16; t++) W[t] = dv.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
      const s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
      W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let t = 0; t < 64; t++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t] + W[t]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return H.map((x) => x.toString(16).padStart(8, '0')).join('');
}
