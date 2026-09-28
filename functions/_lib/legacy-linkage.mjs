/* LEGACY LINKAGE 1 — the owner's review decisions, turned into proposed purchase-evidence links.
 *
 * Design: docs/LEGACY_LINKAGE_1_DESIGN.md. NON-PRODUCTION. Nothing in this file touches a
 * database: it parses, plans and prints SQL text. scripts/legacy-linkage-import.mjs runs it as a
 * DRY RUN only, and the tables it targets exist only in migrations-draft/0082_legacy_linkage.sql.
 *
 * WHAT A LINK IS: identity plus paid-history evidence. "This 10-digit phone is the person who
 * paid this Revenue Track row, for this form submission, on this order date." Nothing more.
 *
 * WHAT A LINK IS NOT: consent, revenue, an order or a reorder. This module writes only
 * legacy_ledger_rows and purchase_evidence_links (see WRITES). Marketing eligibility, complaint
 * suppression, open-order suppression, opt-out and timing all stay in repeat-revenue.mjs, which
 * applies every one of them after a link exists. tests/backend/legacy-linkage-import.test.mjs
 * holds that line.
 *
 * THE RULES (planImport):
 *   - only decision YES with owner_confirmed === true is ever created (state CONFIRMED)
 *   - REVIEW, NO, UNDECIDED and an unconfirmed YES are rejected, with the reason
 *   - its ledger_ref must resolve to exactly one row of the saved Revenue Track snapshot, and that
 *     row's content hash must still match, or it is LEDGER_REF_STALE
 *   - the decision must find its evidence row (same order ref, same ledger tab, same ledger content
 *     hash) and that row must be HIGH_CONFIDENCE or REVIEW_NEEDED, agree on confidence, and have a
 *     real order date, and the snapshot row a positive paid amount
 *   - an existing identical CONFIRMED link is a no-op, so a re-run changes nothing
 *   - an existing different link for the same ledger row or the same phone is a conflict
 *   - a ledger row or a phone claimed twice in one export is a conflict, and every claimant is
 *     rejected. Nothing is guessed.
 * Link rows carry no names: phone_key and references only. Every created row carries provenance
 * (the decision export's sha256, the decision key, the bucket and the why) and the import batch
 * id, so one DELETE by batch undoes an import. */

export const WRITES = Object.freeze(['legacy_ledger_rows', 'purchase_evidence_links']);
export const PROTECTED_TABLES = Object.freeze(['contact_consent_events', 'reorder_opportunities', 'orders', 'revenue_entries']);

export const DECISIONS = Object.freeze(['YES', 'REVIEW', 'NO', 'UNDECIDED']);
export const CONFIDENCES = Object.freeze(['HIGH', 'REVIEW']);
const BUCKET_OF = { HIGH: 'HIGH_CONFIDENCE', REVIEW: 'REVIEW_NEEDED' };

export const REASONS = Object.freeze({
  DECISION_REVIEW: 'owner set it aside to review later',
  DECISION_NO: 'owner said not the same person',
  DECISION_UNDECIDED: 'owner has not decided',
  NOT_OWNER_CONFIRMED: 'YES without owner confirmation',
  EVIDENCE_NOT_FOUND: 'no evidence row has this order ref and ledger row',
  EVIDENCE_AMBIGUOUS: 'more than one evidence row has this order ref and ledger row',
  EVIDENCE_DO_NOT_LINK: 'the evidence says do not link',
  CONFIDENCE_MISMATCH: 'the decision confidence disagrees with the evidence bucket',
  LEDGER_REF_STALE: 'the ledger reference no longer resolves to exactly one unchanged snapshot row',
  NO_PAID_AMOUNT: 'the ledger row has no positive paid amount',
  NO_ORDER_DATE: 'the form row has no real order date',
  CONFLICT_DUPLICATE_PHONE: 'the same phone is claimed by another approved decision',
  CONFLICT_DUPLICATE_LEDGER_ROW: 'the same ledger row is claimed by another approved decision',
  CONFLICT_EXISTING_LEDGER_ROW: 'the ledger row is already linked differently',
  CONFLICT_EXISTING_PHONE: 'the phone is already linked to a different purchase',
  CONFLICT_EXISTING_LINK_STATE: 'the same link already exists in another state'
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
  return { exported_at: doc.exported_at, counts: doc.counts, decisions: records, sha256: sha256Hex(text) };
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
      already_in_app: String(r.already_in_app || '').toLowerCase() === 'yes'
    };
    index.set(id, index.has(id) ? { ambiguous: true } : ev);
  }
  return index;
}

/* ---------------------------------------------------------------- the plan ----------------- */

/* planImport(exported, evidenceRows, existingLinks, opts) -> { create, noop, rejected, meta }
   Pure: same inputs, same plan. `exported` is parseDecisions() output. `evidenceRows` are the
   review queue's rows. `existingLinks` are purchase_evidence_links rows. opts:
     ledgerSnapshot  REQUIRED: the saved Revenue Track snapshot rows every ledger_ref resolves against
     now             ISO time stamped on created rows (default: the export time)
     decidedBy       who decided (default 'BRAY', the review page is his)
     importBatch     default 'll1-' + the first 12 hex of the export sha256 */
export function planImport(exported, evidenceRows, existingLinks = [], opts = {}) {
  if (!exported || !Array.isArray(exported.decisions) || !exported.sha256) throw new Error('planImport needs parseDecisions() output');
  if (!Array.isArray(opts.ledgerSnapshot)) throw new Error('planImport needs opts.ledgerSnapshot (the saved Revenue Track snapshot rows)');
  const decisions = exported;
  const snapshot = indexSnapshot(opts.ledgerSnapshot);
  const now = opts.now || decisions.exported_at;
  const decidedBy = opts.decidedBy || 'BRAY';
  const exportSha = decisions.sha256;
  const batch = opts.importBatch || ('ll1-' + exportSha.slice(0, 12));
  const evidence = indexEvidence(evidenceRows);
  const existing = (existingLinks || []).map((x) => ({ ...x, _identity: (parseLedgerRef(x.ledger_fingerprint) || {}).identity || x.ledger_fingerprint }));

  const rejected = [], noop = [], candidates = [];
  const reject = (key, reason) => rejected.push({ key, reason });

  for (const d of decisions.decisions) {
    if (d.decision !== 'YES') { reject(d.key, 'DECISION_' + d.decision); continue; }
    if (d.owner_confirmed !== true) { reject(d.key, 'NOT_OWNER_CONFIRMED'); continue; }
    const L = resolveLedgerRef(d.ledger_ref, snapshot);
    if (!L) { reject(d.key, 'LEDGER_REF_STALE'); continue; }
    const ref = parseLedgerRef(d.ledger_ref);
    const ev = evidence.get(d.order_ref + '|' + ref.tab + ':' + ref.hash);
    if (!ev) { reject(d.key, 'EVIDENCE_NOT_FOUND'); continue; }
    if (ev.ambiguous) { reject(d.key, 'EVIDENCE_AMBIGUOUS'); continue; }
    if (ev.bucket !== 'HIGH_CONFIDENCE' && ev.bucket !== 'REVIEW_NEEDED') { reject(d.key, 'EVIDENCE_DO_NOT_LINK'); continue; }
    if (BUCKET_OF[d.confidence] !== ev.bucket) { reject(d.key, 'CONFIDENCE_MISMATCH'); continue; }
    if (!ev.phone_key) { reject(d.key, 'EVIDENCE_NOT_FOUND'); continue; }
    const paid = centsFromText(L.paid);
    if (!(paid > 0)) { reject(d.key, 'NO_PAID_AMOUNT'); continue; }
    if (!ev.order_date || ev.order_date === IMPORT_DATE) { reject(d.key, 'NO_ORDER_DATE'); continue; }

    const sameLedger = existing.filter((x) => x._identity === ref.identity || x.ledger_fingerprint === d.ledger_ref);
    const samePhone = existing.filter((x) => x.phone_key === ev.phone_key);
    if (sameLedger.length || samePhone.length) {
      const one = sameLedger.length === 1 && samePhone.length === 1 && sameLedger[0] === samePhone[0] ? sameLedger[0] : null;
      const identical = one && one.submission_key === d.order_ref && one.ledger_fingerprint === d.ledger_ref;
      if (identical && one.state === 'CONFIRMED') { noop.push({ key: d.key, link_id: one.id }); continue; }
      if (identical) { reject(d.key, 'CONFLICT_EXISTING_LINK_STATE'); continue; }
      reject(d.key, sameLedger.some((x) => x.phone_key !== ev.phone_key || x.ledger_fingerprint !== d.ledger_ref || x.submission_key !== d.order_ref)
        ? 'CONFLICT_EXISTING_LEDGER_ROW' : 'CONFLICT_EXISTING_PHONE');
      continue;
    }
    candidates.push({ d, ev, ref, L });
  }

  /* A phone or a ledger row claimed twice: every claimant goes back to the owner. */
  const tally = (f) => candidates.reduce((m, c) => m.set(f(c), (m.get(f(c)) || 0) + 1), new Map());
  const byPhone = tally((c) => c.ev.phone_key), byLedger = tally((c) => c.ref.identity);
  const create = [];
  for (const c of candidates) {
    if (byPhone.get(c.ev.phone_key) > 1) { reject(c.d.key, 'CONFLICT_DUPLICATE_PHONE'); continue; }
    if (byLedger.get(c.ref.identity) > 1) { reject(c.d.key, 'CONFLICT_DUPLICATE_LEDGER_ROW'); continue; }
    create.push(buildRows(c, { now, decidedBy, exportSha, batch, exportedAt: decisions.exported_at }));
  }

  const byReason = {};
  for (const r of rejected) byReason[r.reason] = (byReason[r.reason] || 0) + 1;
  return {
    create, noop, rejected,
    meta: { import_batch: batch, export_sha256: exportSha, decided_by: decidedBy, now,
            counts: { create: create.length, noop: noop.length, rejected: rejected.length, rejected_by_reason: byReason,
                      create_by_bucket: create.reduce((m, c) => (m[c.link.bucket] = (m[c.link.bucket] || 0) + 1, m), {}),
                      create_already_app_paid: create.filter((c) => c.already_in_app).length,
                      create_ledger_flagged: create.filter((c) => c.ledger.canceled || c.ledger.free || c.ledger.no_contact).length } }
  };
}

function buildRows({ d, ev, ref, L }, { now, decidedBy, exportSha, batch, exportedAt }) {
  const provenance = JSON.stringify({
    source: 'legacy_link_decisions.json', export_sha256: exportSha, key: d.key,
    bucket: ev.bucket, why: ev.why, confidence: d.confidence, import_batch: batch
  });
  return {
    key: d.key,
    already_in_app: ev.already_in_app,
    ledger: {
      id: 'llr_' + sha256Hex(d.ledger_ref).slice(0, 20), fingerprint: d.ledger_ref,
      ledger_tab: ref.tab, ledger_row_index: ref.row, content_hash: ref.hash, name_text: null,
      ledger_date: ISO_DATE.test(String(L.date || '')) ? L.date : null, package_text: null,
      due_cents: centsFromText(L.due), paid_cents: centsFromText(L.paid),
      canceled: L.canceled ? 1 : 0, free: L.freeish ? 1 : 0, no_contact: L.no_contact ? 1 : 0,
      source: 'REVENUE_TRACK_SNAPSHOT',
      import_batch: batch, provenance, data_mode: 'PRODUCTION', created_at: now
    },
    link: {
      id: 'pel_' + sha256Hex(d.key).slice(0, 20), phone_key: ev.phone_key, submission_key: d.order_ref,
      ledger_fingerprint: d.ledger_ref, decision_key: d.key, order_date: ev.order_date, package: ev.package,
      bucket: ev.bucket, why: ev.why, state: 'CONFIRMED', decided_by: decidedBy,
      decided_at: exportedAt, import_batch: batch, provenance,
      data_mode: 'PRODUCTION', created_at: now, updated_at: now
    }
  };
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

const insert = (verb, table, row) => {
  const cols = Object.keys(row);
  return verb + ' INTO ' + table + ' (' + cols.join(', ') + ') VALUES (' + cols.map((c) => sqlLiteral(row[c])).join(', ') + ');';
};

/* The exact mutations the plan proposes. Ledger evidence first (a link references it). Only the
   two WRITES tables ever appear. */
export function planToSql(plan) {
  const out = [];
  for (const c of plan.create) out.push(insert('INSERT OR IGNORE', 'legacy_ledger_rows', c.ledger));
  for (const c of plan.create) out.push(insert('INSERT', 'purchase_evidence_links', c.link));
  return out;
}

/* Undo one import batch. Links first; a ledger row another batch still links to stays. */
export function rollbackSql(batch) {
  const b = sqlLiteral(batch);
  return [
    'DELETE FROM purchase_evidence_links WHERE import_batch = ' + b + ';',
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
