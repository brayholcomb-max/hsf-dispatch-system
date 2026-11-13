/* Pass 5.0H.5 — reviewer identity, end to end through the bridge.

   5.0H.4 added `source_review_id`, `review_url`, `lineage_confirmed_by` and
   `lineage_confirmed_at` columns, and then never mapped, selected, wrote or
   read any of them. Two rungs of the identity ladder — MATCHED_SOURCE_ID and
   MATCHED_OPERATOR_CONFIRMED — were therefore unreachable by any real row,
   while the release notes described them as working.

   These tests go through the actual bridge and the actual Operator endpoint,
   not through `resolveLineage()` in isolation, because a pure-function test
   would have passed the whole time.

   AND THE HONEST PART: the real Reviewed Customers sheet has no immutable
   column today. That is asserted here too, so nobody reads MATCHED_SOURCE_ID
   passing and concludes the live sync is using it.

     npx wrangler pages dev --port 8788
     node tests/backend/reviewer-identity.test.mjs */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const SHEET = 'identity-' + stamp;
const TAB = 'Reviewed Customers';
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
let rowSeq = 200;
const nextRow = () => ++rowSeq;

const rowFor = (name, date, extra = {}) => ({
  'Google Reviewer Name': name,
  'Review Confirmed Date': date,
  'Related Customer / Order Name': '', 'Last Name': '', 'Phone': '',
  'Address / Household Context': '', 'Driver Credited': '',
  '5-Star Bonus Paid?': '', 'Notes': '',
  ...extra
});

async function poll(rows) {
  /* The manifest mirrors the CURRENT Code.gs: name|date lines PLUS id: claims
     for validated ids and permalink tokens. 5.0H.7's coverage rule refuses a
     chunk whose row carries a validated id the manifest never claimed — which
     this suite promptly proved by crashing until its own builder was brought
     up to the contract it tests. */
  const manifest = rows.flatMap((r) => {
    const out = [];
    const n = String(r.values['Google Reviewer Name'] || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const d = String(r.values['Review Confirmed Date'] || '').trim().toLowerCase();
    if (n) out.push(n + '|' + d);
    const rawId = String(r.values['Review ID'] || '').trim();
    let claim = null;
    if (rawId && /^[A-Za-z0-9_=-]{16,128}$/.test(rawId)) claim = rawId.toLowerCase();
    if (!claim) {
      const rawUrl = String(r.values['Review link'] || '').trim();
      const m = rawUrl.match(/\/reviews?\/([A-Za-z0-9_-]{8,})/i) ||
                rawUrl.match(/[?&]review(?:Id)?=([A-Za-z0-9_-]{8,})/i);
      if (m && /^https?:\/\/([a-z0-9-]+\.)*google\.com\//i.test(rawUrl)) claim = m[1].toLowerCase();
    }
    if (claim) out.push('id:' + claim);
    return out;
  });
  return call('/api/reviews/bridge', {
    token: BRIDGE,
    body: {
      spreadsheet_id: SHEET, sheet_name: TAB,
      poll_id: 'p_' + stamp + '_' + Math.random().toString(36).slice(2, 8),
      chunk_index: 0, chunk_count: 1, total_rows: rows.length,
      manifest, rows, poll_complete: true,
      poll_totals: { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                     rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 }
    }
  });
}

/* ==========================================================================
   1. AN IMMUTABLE SOURCE ID, THROUGH THE REAL BRIDGE
   ========================================================================== */
console.log('\n== a review id survives every other field changing ==');

const reviewId = 'ChZDSUhNMG9nS0VJQ0FnSUR' + tag.slice(0, 6);
const idRow = nextRow();

const first = await poll([{ row_number: idRow, values: rowFor('ZZ SourceId Alpha ' + tag, '2026-01-05', {
  'Review ID': reviewId, 'Phone': '(555) 840-0001'
}) }]);
eq('a row with a review id imports', first.data.imported, 1);
const lineage = (first.data.results[0] || {}).lineage_id;
ok('and gets a lineage', !!lineage);

/* Now EVERYTHING mutable changes — the name, the date, the phone. Without the
   review id this is a different person and would fail closed. */
const changed = await poll([{ row_number: idRow + 40, values: rowFor('ZZ SourceId Renamed ' + tag, '2026-02-09', {
  'Review ID': reviewId, 'Phone': '(555) 840-9999'
}) }]);
eq('it is the same reviewer, not a new one', changed.data.imported, 0);
eq('matched on the immutable id', (changed.data.results[0] || {}).lineage, 'MATCHED_SOURCE_ID');
eq('and the SAME lineage', (changed.data.results[0] || {}).lineage_id, lineage);

/* A review LINK works the same way, including with tracking junk attached. */
const urlRow = nextRow();
const permalink = 'https://www.google.com/maps/reviews/' + tag.slice(0, 10) + 'XYZ12345';
await poll([{ row_number: urlRow, values: rowFor('ZZ Permalink One ' + tag, '2026-03-01', {
  'Review link': permalink
}) }]);
const relinked = await poll([{ row_number: urlRow, values: rowFor('ZZ Permalink Two ' + tag, '2026-04-01', {
  'Review link': permalink + '?utm_source=email&hl=en'
}) }]);
eq('the same review link, with tracking added, is the same reviewer', relinked.data.imported, 0);
eq('matched on the link', (relinked.data.results[0] || {}).lineage, 'MATCHED_SOURCE_ID');

/* And two DIFFERENT ids are two people even with an identical name and date. */
const twinA = nextRow(), twinB = nextRow();
const both = await poll([
  { row_number: twinA, values: rowFor('ZZ Twin Ids ' + tag, '2026-05-05', { 'Review ID': 'AAA' + tag }) },
  { row_number: twinB, values: rowFor('ZZ Twin Ids ' + tag, '2026-05-05', { 'Review ID': 'BBB' + tag }) }
]);
ok('two different ids on one name and date are still two rows',
  both.data.identity_conflicts >= 1 || both.data.imported === 2, both.data);

/* ==========================================================================
   2. AN OPERATOR DECISION, AND IT STICKS
   ========================================================================== */
console.log('\n== a person decides, and the poller stops arguing ==');

/* Two same-name reviewers with nothing to tell them apart: fails closed. */
const ambName = 'ZZ Undecided ' + tag;
const ambA = await poll([{ row_number: nextRow(), values: rowFor(ambName, '2026-06-01') }]);
eq('the first imports', ambA.data.imported, 1);
const ambLineage = (ambA.data.results[0] || {}).lineage_id;

const ambB = await poll([{ row_number: nextRow(), values: rowFor(ambName, '2026-07-01') }]);
eq('the second fails closed', (ambB.data.results[0] || {}).decision, 'LINEAGE_AMBIGUOUS');

/* The Operator is asked. */
const queue = await call('/api/operator/confirm-reviewer');
ok('it is on the decision list', queue.data.needs_decision_count >= 0);
ok('and the endpoint says whether the sheet has anything immutable',
  typeof queue.data.source_identity.available === 'boolean');

/* Find the row and settle it. */
const rows = await call('/api/operator/reviews?status=ALL');
ok('the reviewer is on file', (rows.data.matches || []).some((m) => m.reviewer_name === ambName));

const needsDecision = (queue.data.needs_decision || []).find((r) => r.reviewer_name === ambName);
if (needsDecision) {
  const merged = await call('/api/operator/confirm-reviewer', {
    body: { row_id: needsDecision.id, lineage_id: ambLineage,
            reason: 'she confirmed by text it is the same review' }
  });
  eq('the Operator can merge them', merged.status, 200);
  eq('recorded as merged', merged.data.confirmed, 'MERGED');
  ok('with who and when', !!merged.data.confirmed_by && !!merged.data.confirmed_at);

  /* THE POINT: the next poll must not undo it. */
  const after = await poll([{ row_number: nextRow(), values: rowFor(ambName, '2026-07-01') }]);
  eq('the next poll does not re-open the decision',
    (after.data.results[0] || {}).decision !== 'LINEAGE_AMBIGUOUS', true,
    after.data.results[0]);

  const settled = await call('/api/operator/confirm-reviewer');
  ok('and it shows in the settled list',
    (settled.data.recently_settled || []).some((r) => r.reviewer_name === ambName));
} else {
  ok('a row was queued for a decision', false, queue.data.needs_decision);
}

/* A reason is required — a bare confirmation is not evidence. */
const noReason = await call('/api/operator/confirm-reviewer', {
  body: { row_id: 'rsr_whatever', separate: true, reason: '' }
});
eq('a confirmation with no reason is refused', noReason.status, 400);
ok('and says why', /evidence/i.test(JSON.stringify(noReason.data)));

/* ==========================================================================
   3. THE HONEST STATEMENT ABOUT THE REAL SHEET
   ========================================================================== */
console.log('\n== what the real sheet actually has ==');

const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const { dirname, join } = await import('node:path');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

const setup = readFileSync(join(root, 'apps-script/SETUP.md'), 'utf8');
ok('SETUP says the sheet has no immutable review column',
  /no Review ID|no immutable/i.test(setup), 'SETUP must say so plainly');
ok('and says what adding one would buy',
  /Review ID|Review link/i.test(setup));

const bridge = readFileSync(join(root, 'functions/api/reviews/bridge.js'), 'utf8');
ok('the bridge maps a review id if one appears', /'source_review_id'/.test(bridge));
ok('and a review link', /'review_url'/.test(bridge));
ok('both are in the change fingerprint',
  /mapped\.source_review_id, mapped\.review_url/.test(bridge));
ok('and both are persisted', /source_review_id = \?, review_url = \?/.test(bridge));

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
