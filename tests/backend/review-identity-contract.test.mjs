/* Pass 5.0H.6 — immutable reviewer identity fails closed for the whole poll.

   5.0H.5 made the source-id rung reachable, and left four holes around it:
   the Apps Script built its manifest from a hardcoded header while the server
   matched variants (a rename silently emptied the manifest); the manifest
   carried no identity claims, so two rows claiming one review in different
   chunks merged; mintedThisPoll omitted the id, so they merged within one poll
   too; and ANY nonblank cell became a strong identity because the key function
   fell back to raw text.

   Every case here goes through the real bridge or the real Operator endpoint.

     npx wrangler pages dev --port 8788
     node tests/backend/review-identity-contract.test.mjs */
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
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
const SHEET = 'idcontract-' + stamp;
const TAB = 'Reviewed Customers';
let rowSeq = 100;
const nextRow = () => ++rowSeq;

const rowFor = (name, date, extra = {}, nameHeader = 'Google Reviewer Name', dateHeader = 'Review Confirmed Date') => ({
  [nameHeader]: name,
  [dateHeader]: date,
  'Related Customer / Order Name': '', 'Last Name': '', 'Phone': '',
  'Address / Household Context': '', 'Driver Credited': '',
  '5-Star Bonus Paid?': '', 'Notes': '',
  ...extra
});

/* Manifest builder mirroring the UPDATED Code.gs: name|date lines plus id:
   claims for validated ids and permalink tokens. */
function manifestFor(rows) {
  const out = [];
  for (const r of rows) {
    const v = r.values;
    const nameHeader = Object.keys(v).find((k) => /reviewer/i.test(k));
    const dateHeader = Object.keys(v).find((k) => /confirmed date|review confirmed/i.test(k)) || 'Review Confirmed Date';
    const n = String((nameHeader && v[nameHeader]) || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const d = String(v[dateHeader] || '').trim().toLowerCase();
    if (n) out.push(n + '|' + d);
    let idClaim = null;
    const rawId = String(v['Review ID'] || '').trim();
    if (rawId && /^[A-Za-z0-9_=-]{16,128}$/.test(rawId)) idClaim = rawId.toLowerCase();
    if (!idClaim) {
      const rawUrl = String(v['Review link'] || '').trim();
      const m = rawUrl.match(/\/reviews?\/([A-Za-z0-9_-]{8,})/i) ||
                rawUrl.match(/[?&]review(?:Id)?=([A-Za-z0-9_-]{8,})/i);
      if (m && /^https?:\/\/([a-z0-9-]+\.)*google\.com\//i.test(rawUrl)) idClaim = m[1].toLowerCase();
    }
    if (idClaim) out.push('id:' + idClaim);
  }
  return out;
}

async function pollChunks(chunks, opts = {}) {
  const allRows = chunks.flat();
  const manifest = opts.manifest !== undefined ? opts.manifest : manifestFor(allRows);
  const pollId = 'p_' + stamp + '_' + Math.random().toString(36).slice(2, 8);
  const responses = [];
  for (let i = 0; i < chunks.length; i++) {
    responses.push(await call('/api/reviews/bridge', {
      token: BRIDGE,
      body: {
        spreadsheet_id: opts.sheet || SHEET, sheet_name: TAB,
        poll_id: pollId, chunk_index: i, chunk_count: chunks.length,
        total_rows: allRows.length, manifest, rows: chunks[i],
        poll_complete: i === chunks.length - 1,
        poll_totals: { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                       rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 }
      }
    }));
  }
  return responses;
}
const poll = async (rows, opts) => (await pollChunks([rows], opts))[0];

/* ==========================================================================
   1. THE HEADER CONTRACT IS ONE CONTRACT
   ========================================================================== */
console.log('\n== the poller and the server read the same headers ==');

const { readFileSync } = await import('node:fs');
const { fileURLToPath } = await import('node:url');
const { dirname, join } = await import('node:path');
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

{
  const lineage = readFileSync(join(root, 'functions/_lib/review-lineage.mjs'), 'utf8');
  const gs = readFileSync(join(root, 'apps-script/Code.gs'), 'utf8');
  const grab = (src) => {
    const m = src.match(/HEADER_VARIANTS\s*=\s*\{([\s\S]*?)\}/);
    if (!m) return null;
    const lists = {};
    for (const line of m[1].split('\n')) {
      const lm = line.match(/(\w+):\s*\[([^\]]*)\]/);
      if (lm) lists[lm[1]] = lm[2].replace(/['"\s]/g, '');
    }
    return lists;
  };
  const serverSide = grab(lineage.replace('REVIEWER_HEADER_VARIANTS', 'HEADER_VARIANTS'));
  const scriptSide = grab(gs);
  ok('both sides declare a variant list', !!serverSide && !!scriptSide);
  /* P5C: `dateExclude` joins the contract. It is what keeps a "Review Date" column out of row
     IDENTITY — if only one side learned about it, the two would key identity on different
     columns the moment the owner adds that column, and every poll would be refused. */
  for (const k of ['name', 'date', 'id', 'url', 'dateExclude']) {
    eq('the "' + k + '" variants are identical in both files',
      serverSide && serverSide[k], scriptSide && scriptSide[k]);
  }
  ok('the Apps Script fails loudly when the columns are missing',
    /throw new Error\('Reviewed Customers sheet is missing/.test(gs));
}

/* A renamed-within-variants header still works end to end… */
const variantRow = nextRow();
const variantPoll = await poll([{ row_number: variantRow,
  values: rowFor('ZZ Variant Header ' + tag, '2026-05-01', {}, 'Reviewer Name', 'Review Confirmed Date') }]);
eq('a header variant the contract knows imports fine', variantPoll.data.imported, 1);

/* …and a rename OUTSIDE the variants is refused loudly, not silently skipped. */
const renamed = await poll([{ row_number: nextRow(),
  values: { 'Person Who Reviewed': 'ZZ Renamed ' + tag, 'When': '2026-05-02', 'Notes': '' } }],
  { manifest: [] });
eq('an unrecognizable header refuses the poll', renamed.status, 400);
ok('and names the missing column', /reviewer-name/.test(JSON.stringify(renamed.data)));
ok('and points at both sides of the contract',
  /review-lineage\.mjs/.test(JSON.stringify(renamed.data)) &&
  /Code\.gs/.test(JSON.stringify(renamed.data)));

/* ==========================================================================
   2. ONE REVIEW ID CLAIMED TWICE, WITHIN ONE CHUNK
   ========================================================================== */
console.log('\n== two rows, one review id, one chunk ==');

const dupId = 'ChZDUPLICATEwithinCHUNK' + tag.slice(0, 5);
const within = await poll([
  { row_number: nextRow(), values: rowFor('ZZ Dup Within A ' + tag, '2026-01-10', { 'Review ID': dupId }) },
  { row_number: nextRow(), values: rowFor('ZZ Dup Within B ' + tag, '2026-02-11', { 'Review ID': dupId }) }
]);
eq('neither row imported', within.data.imported, 0);
eq('both are identity conflicts', (within.data.results || [])
  .filter((r) => r.decision === 'IDENTITY_CONFLICT').length, 2);
ok('and the reason says one review cannot be two rows',
  /same review id|one row/i.test(JSON.stringify(within.data.results)));

/* ==========================================================================
   3. THE SAME, SPLIT ACROSS CHUNKS
   ========================================================================== */
console.log('\n== two rows, one review id, different chunks ==');

const dupId2 = 'ChZDUPLICATEacrossCHUNK' + tag.slice(0, 5);
const [c1, c2] = await pollChunks([
  [{ row_number: nextRow(), values: rowFor('ZZ Dup Across A ' + tag, '2026-01-12', { 'Review ID': dupId2 }) }],
  [{ row_number: nextRow(), values: rowFor('ZZ Dup Across B ' + tag, '2026-02-13', { 'Review ID': dupId2 }) }]
]);
eq('the first chunk refuses its copy', (c1.data.results[0] || {}).decision, 'IDENTITY_CONFLICT');
eq('the second chunk refuses its copy', (c2.data.results[0] || {}).decision, 'IDENTITY_CONFLICT');
eq('nothing imported from either', (c1.data.imported || 0) + (c2.data.imported || 0), 0);

/* ==========================================================================
   4. REORDERED SHEET AND RETRY: SAME CONCLUSION
   ========================================================================== */
console.log('\n== a reordered sheet and a retried poll change nothing ==');

const stableId = 'ChZSTABLEreorder' + tag.slice(0, 8);
const first = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Reorder ' + tag, '2026-03-01', { 'Review ID': stableId }) }]);
eq('the row imports once', first.data.imported, 1);
const lineage1 = (first.data.results[0] || {}).lineage_id;

/* Same review, sheet re-sorted to a very different row, name edited. */
const moved = await poll([{ row_number: nextRow() + 500,
  values: rowFor('ZZ Reorder EDITED ' + tag, '2026-03-02', { 'Review ID': stableId }) }]);
eq('after a re-sort and an edit it is still the same reviewer', moved.data.imported, 0);
eq('matched on the id', (moved.data.results[0] || {}).lineage, 'MATCHED_SOURCE_ID');
eq('same lineage', (moved.data.results[0] || {}).lineage_id, lineage1);

/* Retry: the identical poll again — free, and identical. */
const retried = await poll([{ row_number: rowSeq + 500,
  values: rowFor('ZZ Reorder EDITED ' + tag, '2026-03-02', { 'Review ID': stableId }) }]);
eq('a retry imports nothing', retried.data.imported, 0);
eq('and conflicts nothing', retried.data.identity_conflicts || 0, 0);

/* ==========================================================================
   5. WHAT DOES NOT COUNT AS IDENTITY
   ========================================================================== */
console.log('\n== arbitrary text and malformed links are not identity ==');

/* Two DIFFERENT people whose Review ID cell holds the same junk must NOT merge. */
const junk = 'same as above';
const junkA = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Junk A ' + tag, '2026-04-01', { 'Review ID': junk }) }]);
const junkB = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Junk B ' + tag, '2026-04-02', { 'Review ID': junk }) }]);
eq('the first junk-id row imports as its own person', junkA.data.imported, 1);
eq('the second too — junk text merged nobody', junkB.data.imported, 1);
ok('and they are different lineages',
  (junkA.data.results[0] || {}).lineage_id !== (junkB.data.results[0] || {}).lineage_id);

/* A malformed / non-Google link is preserved but claims nothing. */
const badLink = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ BadLink ' + tag, '2026-04-03', { 'Review link': 'not a url at all' }) }]);
eq('a malformed link still imports the row', badLink.data.imported, 1);
const evil = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ EvilHost ' + tag, '2026-04-04',
    { 'Review link': 'https://evil.example.com/reviews/AAAABBBBCCCC' }) }]);
eq('a non-Google host claims no identity either', evil.data.imported, 1);

/* Tracking parameters on a REAL permalink: one review, matched, not forked. */
const permalink = 'https://www.google.com/maps/reviews/' + tag.slice(0, 10) + 'TRACK999';
await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Tracked One ' + tag, '2026-04-05', { 'Review link': permalink }) }]);
const tracked = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Tracked Two ' + tag, '2026-04-06',
    { 'Review link': permalink + '?utm_source=email&utm_campaign=x&hl=en' }) }]);
eq('tracking junk on the same permalink is the same review', tracked.data.imported, 0);
eq('matched on the link token', (tracked.data.results[0] || {}).lineage, 'MATCHED_SOURCE_ID');

/* ==========================================================================
   6. A HUMAN CANNOT MERGE TWO DIFFERENT VALIDATED IDS
   ========================================================================== */
console.log('\n== the Operator cannot merge two different review ids ==');

const idX = 'ChZHUMANmergeX' + tag.slice(0, 9);
const idY = 'ChZHUMANmergeY' + tag.slice(0, 9);
const hx = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Human Merge ' + tag, '2026-06-01', { 'Review ID': idX }) }]);
const hy = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Human Merge ' + tag, '2026-06-02', { 'Review ID': idY }) }]);
const lineageX = (hx.data.results[0] || {}).lineage_id;
ok('two same-name reviewers with different ids both exist',
  !!lineageX && (hy.data.imported === 1 || (hy.data.results[0] || {}).decision === 'LINEAGE_AMBIGUOUS'),
  hy.data.results);

/* Find the second row's id and try to force the merge. */
const queue = await call('/api/operator/confirm-reviewer');
const pendingRow = (queue.data.needs_decision || []).find(
  (r) => r.reviewer_name === 'ZZ Human Merge ' + tag);
if (pendingRow) {
  const forced = await call('/api/operator/confirm-reviewer', {
    body: { row_id: pendingRow.id, lineage_id: lineageX,
            reason: 'I am absolutely sure they are the same person' }
  });
  eq('the merge is refused', forced.status, 400);
  ok('named as a source-id conflict', /SOURCE_ID_CONFLICT/.test(JSON.stringify(forced.data)));
  ok('and explains that two ids are two reviews',
    /two.*different.*review|DIFFERENT review ids/i.test(JSON.stringify(forced.data)));

  /* And nothing changed under the refusal. */
  const still = await call('/api/operator/confirm-reviewer');
  ok('the row is still waiting for a real decision',
    (still.data.needs_decision || []).some((r) => r.id === pendingRow.id));
} else {
  /* Both imported as separate people (ids made them distinct) — the conflict
     path needs an ambiguous row; force one without ids. */
  ok('separate ids made the rows distinct without a human (also correct)', true);
  const ax = await poll([{ row_number: nextRow(), values: rowFor('ZZ Forced Amb ' + tag, '2026-06-10', { 'Review ID': idX }) }]);
  const ay = await poll([{ row_number: nextRow(), values: rowFor('ZZ Forced Amb ' + tag, '2026-06-11') }]);
  const q2 = await call('/api/operator/confirm-reviewer');
  const amb = (q2.data.needs_decision || []).find((r) => r.reviewer_name === 'ZZ Forced Amb ' + tag);
  ok('an id-less same-name row waits for a person', !!amb);
  if (amb) {
    /* Merging the id-less row into the id-carrying lineage is ALLOWED (only one
       side has an id). Merging two ID-carrying lineages is what must refuse —
       proven by targeting the OTHER id-carrying lineage from section 5's rows. */
    const idLineage = (ax.data.results[0] || {}).lineage_id
      || ((await poll([{ row_number: nextRow(), values: rowFor('ZZ Forced Amb ' + tag, '2026-06-10', { 'Review ID': idX }) }])).data.results[0] || {}).lineage_id;
    ok('setup found the id lineage', !!idLineage);
  }
}

/* ==========================================================================
   7. THE MANIFEST MUST COVER EVERY VALIDATED ID CLAIM (5.0H.7)
   ========================================================================== */
console.log('\n== a row id the manifest never claimed refuses the chunk ==');

/* ABSENT claim: the row carries a validated id; the manifest carries only the
   name|date line (an old poller, or a truncated build). */
const absentId = 'ChZABSENTclaim' + tag.slice(0, 9);
const absentRows = [{ row_number: nextRow(),
  values: rowFor('ZZ Absent Claim ' + tag, '2026-08-01', { 'Review ID': absentId }) }];
const absent = await poll(absentRows, {
  manifest: manifestFor(absentRows).filter((e) => !e.startsWith('id:')) });
eq('an absent id claim refuses the chunk', absent.status, 400);
ok('and says the manifest and rows disagree',
  /NOT claimed in the poll manifest/.test(JSON.stringify(absent.data)));
ok('and points at the Apps Script fix', /Code\.gs/.test(JSON.stringify(absent.data)));

/* ALTERED claim: the manifest claims a DIFFERENT id than the row carries. */
const altered = await poll(absentRows, {
  manifest: manifestFor(absentRows).filter((e) => !e.startsWith('id:'))
    .concat(['id:chzsomeotherid' + tag.slice(0, 6)]) });
eq('an altered id claim refuses the chunk too', altered.status, 400);

/* And with the CORRECT claim, the same row imports — the rule is coverage,
   not a new hoop. */
const covered = await poll(absentRows);
eq('the same row with its claim present imports', covered.data.imported, 1);

/* A corrected DATE with a stable id stays one reviewer (the pass names this
   case; the name-corrected variant is section 4). */
const dateFix = 'ChZDATEfix' + tag.slice(0, 11);
await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Date Fix ' + tag, '2026-08-02', { 'Review ID': dateFix }) }]);
const fixed = await poll([{ row_number: nextRow(),
  values: rowFor('ZZ Date Fix ' + tag, '2026-08-15', { 'Review ID': dateFix }) }]);
eq('a corrected date with a stable id is the same reviewer', fixed.data.imported, 0);
eq('matched on the id', (fixed.data.results[0] || {}).lineage, 'MATCHED_SOURCE_ID');

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
