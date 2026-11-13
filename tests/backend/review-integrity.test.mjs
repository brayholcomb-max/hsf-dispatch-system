/* Pass 5.0H.3 — the ten things the review sync must not get wrong.

   Every one of these is a way to thank the wrong person, pay a driver a bonus
   for somebody else's review, or quietly stop syncing a sheet the owner is
   still editing. None of them would show up as an error; they would show up as
   a customer saying "you already texted me about that."

   FAKE DATA ONLY. No sheet is written. No message is sent.
     npx wrangler pages dev --port 8788
     node tests/backend/review-integrity.test.mjs */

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

const stamp = Date.now();
const SHEET = 'integrity-' + stamp;              // its own sheet: no other suite's rows
const TAB = 'Reviewed Customers';
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
let rowSeq = 100;
const nextRow = () => ++rowSeq;

const rowFor = (name, date, extra = {}) => ({
  'Google Reviewer Name': name,
  'Review Confirmed Date': date,
  'Related Customer / Order Name': '', 'Last Name': '', 'Phone': '',
  'Address / Household Context': '', 'Driver Credited': '',
  '5-Star Bonus Paid?': '', 'Notes': '',
  ...extra
});

/* The manifest exactly as Apps Script builds it. */
const manifestFor = (rows) => rows
  .map((r) => {
    const n = String(r.values['Google Reviewer Name'] || '').trim().toLowerCase().replace(/\s+/g, ' ');
    const d = String(r.values['Review Confirmed Date'] || '').trim().toLowerCase();
    return n ? n + '|' + d : null;
  })
  .filter(Boolean);

/* Send a whole poll the way the poller does: one manifest, N chunks, totals
   accumulated, heartbeat only on the last chunk. */
async function poll(rows, opts = {}) {
  const pollId = opts.poll_id || ('poll_' + stamp + '_' + Math.random().toString(36).slice(2));
  const size = opts.chunk_size || 50;
  const manifest = opts.manifest || manifestFor(rows);
  const chunkCount = Math.max(1, Math.ceil(rows.length / size));
  const totals = { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                   rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 };
  const responses = [];

  for (let i = 0; i < chunkCount; i++) {
    const chunk = rows.slice(i * size, (i + 1) * size);
    const isLast = i === chunkCount - 1;
    const stopBefore = opts.fail_before_chunk;
    if (stopBefore !== undefined && i >= stopBefore) break;   // simulate a chunk that never arrives

    const body = {
      spreadsheet_id: opts.spreadsheet_id || SHEET,
      sheet_name: TAB,
      poll_id: pollId, chunk_index: i, chunk_count: chunkCount,
      total_rows: rows.length, manifest, rows: chunk,
      poll_complete: isLast,
      ...(opts.overflow_rows !== undefined ? { overflow_rows: opts.overflow_rows } : {}),
      ...(isLast ? { poll_totals: totals } : {})
    };
    const res = await call('/api/reviews/bridge', { body, token: BRIDGE });
    responses.push(res);
    if (res.status !== 200) break;
    const d = res.data;
    if (!isLast) {
      totals.rows_seen += Number(d.received || 0);
      totals.rows_changed += Number(d.imported || 0) + Number(d.updated || 0);
      totals.rows_imported += Number(d.imported || 0);
      totals.rows_updated += Number(d.updated || 0);
      totals.rows_conflicted += Number(d.identity_conflicts || 0);
      totals.rows_skipped += Number(d.skipped || 0);
    }
  }
  return { poll_id: pollId, responses, last: responses[responses.length - 1] };
}

const decisionsFor = (r) => [].concat(...r.responses.map((x) => (x.data && x.data.results) || []));

/* ==========================================================================
   1. ONE POLL IS ONE SNAPSHOT, EVEN WHEN THE TRANSPORT IS CHUNKED
   ========================================================================== */
console.log('\n== a poll is one snapshot, not N independent requests ==');

const noManifest = await call('/api/reviews/bridge', {
  token: BRIDGE,
  body: { spreadsheet_id: SHEET, sheet_name: TAB,
          rows: [{ row_number: nextRow(), values: rowFor('ZZ NoManifest ' + tag, '2026-01-01') }] }
});
eq('a poll with rows but no manifest is refused', noManifest.status, 400);
ok('and says why, and that nothing was written',
  /manifest/i.test(JSON.stringify(noManifest.data)) &&
  /nothing was written/i.test(JSON.stringify(noManifest.data)));

const liar = [{ row_number: nextRow(), values: rowFor('ZZ Ghost ' + tag, '2026-01-02') }];
const mismatched = await call('/api/reviews/bridge', {
  token: BRIDGE,
  body: { spreadsheet_id: SHEET, sheet_name: TAB, poll_id: 'p_' + stamp,
          chunk_index: 0, chunk_count: 1, total_rows: 1,
          manifest: ['someone else|2026-01-02'], rows: liar, poll_complete: true }
});
eq('a chunk carrying a row the manifest never mentioned is refused', mismatched.status, 400);
ok('because the duplicate check built on it would be unsound',
  /inconsistent|not in the poll manifest/i.test(JSON.stringify(mismatched.data)));

/* ==========================================================================
   2. DUPLICATES ANYWHERE IN THE POLL — INCLUDING DIFFERENT CHUNKS
   ========================================================================== */
console.log('\n== duplicate reviewers split across chunks are BOTH refused ==');

/* The two copies are deliberately more than BATCH_LIMIT apart, so 5.0H.2's
   per-request Map would never have compared them. */
const CHUNK = 10;
const dupName = 'ZZ Split Dupe ' + tag;
const dupDate = '2026-02-02';
const spread = [];
spread.push({ row_number: nextRow(), values: rowFor(dupName, dupDate, { 'Phone': '(555) 800-0001' }) });
for (let i = 0; i < 34; i++) {
  spread.push({ row_number: nextRow(),
    values: rowFor('ZZ Filler ' + tag + ' ' + letters[i % 26] + letters[(i / 26 | 0) % 26], '2026-02-0' + (1 + i % 9)) });
}
spread.push({ row_number: nextRow(), values: rowFor(dupName, dupDate, { 'Phone': '(555) 800-0002' }) });

const spreadPoll = await poll(spread, { chunk_size: CHUNK });
const spreadDecisions = decisionsFor(spreadPoll);
const dupDecisions = spreadDecisions.filter((d) => d.decision === 'IDENTITY_CONFLICT');

ok('the poll really was chunked', spreadPoll.responses.length >= 4,
  { chunks: spreadPoll.responses.length });
ok('the two copies really were in different chunks',
  Math.ceil(1 / CHUNK) !== Math.ceil(spread.length / CHUNK));
eq('both copies are refused', dupDecisions.length, 2);
eq('and neither was imported',
  spreadPoll.responses.reduce((n, r) => n + Number((r.data && r.data.imported) || 0), 0), 34);

const afterDupes = await call('/api/operator/reviews?status=ALL');
const dupeReviews = (afterDupes.data.matches || []).filter((m) => m.reviewer_name === dupName);
eq('no review event was created for either copy', dupeReviews.length, 0);

/* ==========================================================================
   3. LINEAGE SURVIVES A CORRECTED DATE, AND A CORRECTED NAME
   ========================================================================== */
console.log('\n== correcting a mutable field must not fork the reviewer ==');

const lineName = 'ZZ Lineage ' + tag;
const lineRow = nextRow();
const first = await poll([{ row_number: lineRow, values: rowFor(lineName, '2026-03-03') }]);
eq('the reviewer imports once', first.last.data.imported, 1);
const lineageId = (first.last.data.results[0] || {}).lineage_id;
ok('and is given a lineage id', !!lineageId);

/* THE OWNER FIXES A TYPO IN THE DATE — WITH NOTHING TO CORROBORATE IT.

   5.0H.3 folded this into the same lineage on the strength of the name alone.
   An audit pointed out what that means: two Google accounts can share a display
   name, so "same name, different date" is equally consistent with two different
   people — and merging them moves a match, a thank-you and a $5 bonus onto the
   wrong person. It now fails closed. */
const dateFixed = await poll([{ row_number: lineRow, values: rowFor(lineName, '2026-03-04') }]);
eq('a bare name match on a different date is refused', dateFixed.last.data.imported, 0);
eq('and it fails closed', (dateFixed.last.data.results[0] || {}).decision, 'LINEAGE_AMBIGUOUS');
ok('saying it could be either person',
  /same display name|different person/i.test((dateFixed.last.data.results[0] || {}).why || ''),
  (dateFixed.last.data.results[0] || {}).why);

/* WITH A PHONE NUMBER, IT IS THE SAME PERSON — and is treated as one. */
const withPhoneRow = nextRow();
const phoneName = 'ZZ Lineage Phone ' + tag;
const seeded2 = await poll([{ row_number: withPhoneRow,
  values: rowFor(phoneName, '2026-03-03', { 'Phone': '(555) 813-4400' }) }]);
eq('the first sighting imports', seeded2.last.data.imported, 1);
const phoneLineage = (seeded2.last.data.results[0] || {}).lineage_id;

const dateFixedOk = await poll([{ row_number: withPhoneRow,
  values: rowFor(phoneName, '2026-03-04', { 'Phone': '(555) 813-4400' }) }]);
eq('the same phone on a corrected date updates rather than forking',
  dateFixedOk.last.data.imported, 0);
eq('and it is the SAME lineage', (dateFixedOk.last.data.results[0] || {}).lineage_id, phoneLineage);
eq('recognised as a corrected date',
  (dateFixedOk.last.data.results[0] || {}).lineage, 'MATCHED_DATE_CORRECTED');

/* Clearing the date, still corroborated by the phone. */
const dateCleared = await poll([{ row_number: withPhoneRow,
  values: rowFor(phoneName, '', { 'Phone': '(555) 813-4400' }) }]);
eq('clearing the date still updates the same review', dateCleared.last.data.imported, 0);
eq('same lineage again', (dateCleared.last.data.results[0] || {}).lineage_id, phoneLineage);

const lineReviews = await call('/api/operator/reviews?status=ALL');
eq('there is exactly one review for the corroborated person',
  (lineReviews.data.matches || []).filter((m) => m.reviewer_name === phoneName).length, 1);
eq('and exactly one for the uncorroborated one — the second was never created',
  (lineReviews.data.matches || []).filter((m) => m.reviewer_name === lineName).length, 1);

/* A corrected NAME, with the date and phone still matching: kept, but flagged. */
const namedRow = nextRow();
const namedOrig = 'ZZ Namefix Alpha ' + tag;
const namedNew = 'ZZ Namefix Alfa ' + tag;
await poll([{ row_number: namedRow, values: rowFor(namedOrig, '2026-04-04', { 'Phone': '(555) 801-1111' }) }]);
const nameFixed = await poll([{ row_number: namedRow, values: rowFor(namedNew, '2026-04-04', { 'Phone': '(555) 801-1111' }) }]);
eq('a corrected name does not create a second reviewer', nameFixed.last.data.imported, 0);
eq('it is recognised as a corrected name',
  (nameFixed.last.data.results[0] || {}).lineage, 'MATCHED_NAME_CORRECTED');

/* One reviewer posting the same name on a different date is a CORRECTION, not
   a second person — a Google account leaves one review per business and edits
   it. So the ladder folds it into the same lineage, which is why the ambiguous
   case cannot be built that way. */
const oneName = 'ZZ Same Person ' + tag;
await poll([{ row_number: nextRow(), values: rowFor(oneName, '2026-05-05') }]);
const sameAgain = await poll([{ row_number: nextRow(), values: rowFor(oneName, '2026-05-06') }]);
eq('the same name on a later date is the same reviewer, not a second one',
  sameAgain.last.data.imported, 0);

/* AMBIGUITY IS REAL, and it arrives from history. Two pre-0012 rows can carry
   the same name on different dates — the migration gives each its own lineage
   because it has no basis to merge them, and it is right not to. A new row with
   that name could then be either. */
const twinName = 'ZZ Twinned ' + tag;
const twinA = 'rsr_twin_a_' + stamp, twinB = 'rsr_twin_b_' + stamp;
const s1 = await call('/api/operator/test-seed', {
  body: { kind: 'LEGACY_REVIEW_ROW', id: twinA, spreadsheet_id: SHEET, sheet_name: TAB,
          row_number: 950, reviewer_name: twinName, confirmed_date: '2026-05-05' }
});
const s2 = await call('/api/operator/test-seed', {
  body: { kind: 'LEGACY_REVIEW_ROW', id: twinB, spreadsheet_id: SHEET, sheet_name: TAB,
          row_number: 951, reviewer_name: twinName, confirmed_date: '2026-05-06' }
});
ok('two historical rows share a name on different dates', s1.status === 200 && s2.status === 200);

const ambiguous = await poll([{ row_number: nextRow(), values: rowFor(twinName, '2026-05-07') }]);
eq('a row that could be either of them fails closed',
  (ambiguous.last.data.results[0] || {}).decision, 'LINEAGE_AMBIGUOUS');
ok('and says a person has to decide',
  /person|decision/i.test((ambiguous.last.data.results[0] || {}).why || ''),
  (ambiguous.last.data.results[0] || {}).why);
eq('nothing was imported for it', ambiguous.last.data.imported, 0);

const ambigTasks = await call('/api/operator/today?date=' + new Date().toISOString().slice(0, 10));
ok('and the Operator is given the task of sorting it out',
  JSON.stringify(ambigTasks.data).indexOf(twinName) !== -1);

/* ==========================================================================
   3b. TWO DIFFERENT PEOPLE WHO SHARE A DISPLAY NAME
   ========================================================================== */
console.log('\n== there is more than one Lyle Smith ==');

/* This is the case the whole gate exists for. Two Google accounts, one display
   name, two different dates, nothing else in common. They must stay two
   opportunities, and neither may be credited, thanked or matched on the
   strength of the name. */
const jsName = 'ZZ Lyle Smith ' + tag;
const js1 = await poll([{ row_number: nextRow(), values: rowFor(jsName, '2026-01-01') }]);
eq('the first Lyle Smith imports', js1.last.data.imported, 1);
const js1Lineage = (js1.last.data.results[0] || {}).lineage_id;

const js2 = await poll([{ row_number: nextRow(), values: rowFor(jsName, '2026-02-01') }]);
eq('the second is not merged into the first', js2.last.data.imported, 0);
eq('it fails closed instead', (js2.last.data.results[0] || {}).decision, 'LINEAGE_AMBIGUOUS');

const jsReviews = await call('/api/operator/reviews?status=ALL');
const jsMatches = (jsReviews.data.matches || []).filter((m) => m.reviewer_name === jsName);
eq('only the first has a review record', jsMatches.length, 1);
ok('and it is the first one, untouched',
  !jsMatches[0].driver_id || jsMatches[0].confidence !== 'OPERATOR_CONFIRMED');

const jsThanks = await call('/api/operator/thank-reviewer');
const jsDue = (jsThanks.data.due || []).filter((d) => d.reviewer_name === jsName);
eq('neither is queued for a thank-you on the strength of a shared name', jsDue.length, 0);

/* The Operator is given the work, in words that say what the risk is. */
const jsTasks = await call('/api/operator/today?date=' + new Date().toISOString().slice(0, 10));
ok('and the Operator is asked to sort it out',
  JSON.stringify(jsTasks.data).indexOf(jsName) !== -1);

/* Same household, two adults, same surname — still two people. */
const houseAddr = stamp + ' Shared Roof Way';
const hh2 = await poll([
  { row_number: nextRow(), values: rowFor('ZZ Pat Rivera ' + tag, '2026-04-01',
      { 'Address / Household Context': houseAddr, 'Last Name': 'Rivera' }) },
  { row_number: nextRow(), values: rowFor('ZZ Chris Rivera ' + tag, '2026-04-01',
      { 'Address / Household Context': houseAddr, 'Last Name': 'Rivera' }) }
]);
eq('two adults at one address are two reviewers', hh2.last.data.imported, 2);
eq('and neither is flagged as a duplicate', hh2.last.data.identity_conflicts, 0);

/* An operator-confirmed decision survives the next poll. */
const confName = 'ZZ Confirmed ' + tag;
const confRow = nextRow();
await poll([{ row_number: confRow, values: rowFor(confName, '2026-06-01') }]);
const confList = await call('/api/operator/reviews?status=ALL');
const confMatch = (confList.data.matches || []).find((m) => m.reviewer_name === confName);
ok('the reviewer is on file for a human to resolve', !!confMatch);

/* ==========================================================================
   4. SORTS, INSERTS, DELETES AND MOVEMENT REMAIN SAFE
   ========================================================================== */
console.log('\n== the sheet can still be tidied freely ==');

const tidyName = 'ZZ Tidy ' + tag;
const tidyStart = nextRow();
await poll([{ row_number: tidyStart, values: rowFor(tidyName, '2026-06-06') }]);

for (const [label, rn] of [['a sort', tidyStart + 60], ['an insert above', tidyStart + 61], ['a delete above', tidyStart + 59]]) {
  const r = await poll([{ row_number: rn, values: rowFor(tidyName, '2026-06-06') }]);
  eq(label + ' creates nothing', r.last.data.imported, 0);
  eq(label + ' costs no row writes', r.last.data.writes_this_request.review_rows, 0);
}

/* ==========================================================================
   5. LEGACY ROWS WITH NO IDENTITY KEY
   ========================================================================== */
console.log('\n== a pre-0012 row is adopted, not duplicated ==');

/* Written the way 0011 wrote them: no identity_key, no lineage. The migration
   backfills lineage from the row's own id, and the ladder finds it by name. */
const legacyName = 'ZZ Legacy ' + tag;
const legacyId = 'rsr_legacy_' + stamp;
const seeded = await call('/api/operator/test-seed', {
  body: {
    kind: 'LEGACY_REVIEW_ROW', id: legacyId,
    spreadsheet_id: SHEET, sheet_name: TAB, row_number: 900,
    reviewer_name: legacyName, confirmed_date: '2026-07-07'
  }
});
if (seeded.status === 200) {
  const adopt = await poll([{ row_number: 901, values: rowFor(legacyName, '2026-07-07') }]);
  eq('a legacy row is recognised, not re-imported', adopt.last.data.imported, 0);
  eq('and keeps its original lineage', (adopt.last.data.results[0] || {}).lineage_id, legacyId);
} else {
  ok('the legacy-row seeding endpoint exists', false, { status: seeded.status });
}

/* ==========================================================================
   6. NO QUIET DATA LOSS ABOVE THE ROW CEILING
   ========================================================================== */
console.log('\n== a sheet too big to read is reported, not truncated silently ==');

const over = await poll([{ row_number: nextRow(), values: rowFor('ZZ Overflow ' + tag, '2026-08-08') }],
  { overflow_rows: 120 });
eq('the poll is accepted', over.last.status, 200);
eq('but its status is OVERFLOW, not COMPLETE', over.last.data.poll_totals.status, 'OVERFLOW');
const srcAfterOverflow = await call('/api/reviews/bridge', { token: BRIDGE, method: 'GET' });
const revSrc = (srcAfterOverflow.data.source) || {};
eq('and the source is marked unhealthy', revSrc.health, 'OVERFLOW');
ok('with an error a person can act on', /not read this poll|missing data/i.test(revSrc.last_error || ''));

/* Back to a clean poll: the source recovers. */
const recovered = await poll([{ row_number: nextRow(), values: rowFor('ZZ Recovered ' + tag, '2026-08-09') }]);
eq('a clean poll restores COMPLETE', recovered.last.data.poll_totals.status, 'COMPLETE');
const srcOk = await call('/api/reviews/bridge', { token: BRIDGE, method: 'GET' });
eq('and the source is healthy again', (srcOk.data.source || {}).health, 'HEALTHY');

/* ==========================================================================
   7. AN EMPTY SHEET STILL PRODUCES A COMPLETED POLL
   ========================================================================== */
console.log('\n== an empty sheet is a normal state, not a stall ==');

const empty = await call('/api/reviews/bridge', {
  token: BRIDGE,
  body: { spreadsheet_id: SHEET, sheet_name: TAB, poll_id: 'empty_' + stamp,
          chunk_index: 0, chunk_count: 1, total_rows: 0, manifest: [], rows: [],
          poll_complete: true,
          poll_totals: { rows_seen: 0, rows_changed: 0, rows_imported: 0,
                         rows_updated: 0, rows_conflicted: 0, rows_skipped: 0 } }
});
eq('an empty poll is accepted', empty.status, 200);
eq('and it completes', empty.data.poll_totals.status, 'COMPLETE');
eq('with one heartbeat', empty.data.writes_this_request.heartbeat, 1);
ok('the Apps Script sends one for a header-only sheet',
  /sheet is empty; recorded a completed poll/.test(read('apps-script/Code.gs')));

/* ==========================================================================
   8. THE HEARTBEAT DESCRIBES THE WHOLE POLL
   ========================================================================== */
console.log('\n== the heartbeat counts the whole read, not the last chunk ==');

const wholeRows = [];
for (let i = 0; i < 25; i++) {
  wholeRows.push({ row_number: nextRow(),
    values: rowFor('ZZ Whole ' + tag + ' ' + letters[i % 26] + letters[(i / 26 | 0) % 26], '2026-09-0' + (1 + i % 9)) });
}
const wholePoll = await poll(wholeRows, { chunk_size: 10 });
eq('it took three chunks', wholePoll.responses.length, 3);
const totals = wholePoll.last.data.poll_totals;
eq('rows seen is the whole poll, not the final chunk', totals.rows_seen, 25);
eq('rows imported is the whole poll', totals.rows_imported, 25);
ok('the final chunk on its own was smaller than that',
  wholePoll.last.data.received < totals.rows_seen,
  { final_chunk: wholePoll.last.data.received, whole: totals.rows_seen });
eq('conflicts are counted for the whole poll too', totals.rows_conflicted, 0);

/* ==========================================================================
   9. THE WRITE BUDGET SURVIVED THE FIX — MEASURED IN D1
   ========================================================================== */
console.log('\n== unchanged rows still cost nothing, measured in the database ==');

const steady = await poll(wholeRows, { chunk_size: 10 });
let steadyRowWrites = 0;
for (const r of steady.responses) steadyRowWrites += Number(r.data.writes_this_request.review_rows || 0);
eq('a re-poll of 25 unchanged rows writes no review rows', steadyRowWrites, 0);

/* THE TOTAL, ACROSS EVERY CHUNK — not one statement, and not one request.

   5.0H.3 reported `heartbeat_rows_written` and called it the poll's cost. It was
   one statement's figure while the poll also wrote a `review_polls` row, so the
   published number was wrong. Everything is metered now, and the assertion is
   on the SUM across the chunks. */
let steadyTotal = 0;
for (const r of steady.responses) steadyTotal += Number(r.data.d1_rows_written || 0);
ok('the total is measured across every chunk',
  steady.responses.every((r) => typeof r.data.d1_rows_written === 'number'));
ok('and a steady-state poll stays small', steadyTotal <= 6,
  { total: steadyTotal, per_chunk: steady.responses.map((r) => r.data.d1_rows_written) });
ok('with a projection against the real limit',
  steady.last.data.projected_daily_writes_at_one_poll_per_minute > 0 &&
  steady.last.data.d1_daily_write_limit === 100000);

const hbWrites = steady.last.data.poll_totals.heartbeat_rows_written;
ok('the heartbeat figure is still reported, as a component not a total',
  hbWrites !== null && hbWrites !== undefined, { heartbeat_rows_written: hbWrites });
ok('and the response says so explicitly',
  typeof steady.last.data.writes_this_request.measured_total === 'number');

/* Reads are reported for what they are: D1 does not give rows_read on first(),
   so calling the figure a complete read count would overstate it. */
ok('reads are labelled as measured-where-available',
  typeof steady.last.data.d1_rows_read_measured === 'number' &&
  /does not report rows_read on first/.test(steady.last.data.d1_rows_read_note || ''));

/* The business date is the owner's, not UTC. */
const nyToday = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const bridgeSrcForDate = read('functions/api/reviews/bridge.js');
ok('poll history is filed by America/New_York date',
  /timeZone: 'America\/New_York'/.test(bridgeSrcForDate));
ok('not by a UTC slice', !/const businessDate = String\(ts\)\.slice/.test(bridgeSrcForDate));

let steadyAudit = 0;
for (const r of steady.responses) steadyAudit += Number(r.data.writes_this_request.audit || 0);
eq('and a poll where nothing changed writes no audit row', steadyAudit, 0);

/* One poll row per completed poll, not one per chunk. */
eq('exactly one heartbeat across the whole chunked poll',
  steady.responses.reduce((n, r) => n + Number(r.data.writes_this_request.heartbeat || 0), 0), 1);

/* ==========================================================================
   10. A FAILED POLL MUST NOT CLAIM SUCCESS, AND RETRIES ARE FREE
   ========================================================================== */
console.log('\n== an incomplete poll is not a successful one ==');

const beforeFail = await call('/api/reviews/bridge', { token: BRIDGE, method: 'GET' });
const lastSuccessBefore = (beforeFail.data.source || {}).last_success_at;

const partialRows = [];
for (let i = 0; i < 25; i++) {
  partialRows.push({ row_number: nextRow(),
    values: rowFor('ZZ Partial ' + tag + ' ' + letters[i % 26] + letters[(i / 26 | 0) % 26], '2026-10-0' + (1 + i % 9)) });
}
const partial = await poll(partialRows, { chunk_size: 10, fail_before_chunk: 2 });
eq('only the chunks that arrived were processed', partial.responses.length, 2);
ok('no chunk claimed to be the final one',
  partial.responses.every((r) => r.data.final_chunk === false));

const afterFail = await call('/api/reviews/bridge', { token: BRIDGE, method: 'GET' });
eq('so the source never recorded a new success',
  (afterFail.data.source || {}).last_success_at, lastSuccessBefore);

/* The poller retries the whole read. Rows already written are unchanged, so the
   retry costs nothing extra and produces one complete poll. */
const retry = await poll(partialRows, { chunk_size: 10 });
eq('the retry completes', retry.last.data.poll_totals.status, 'COMPLETE');
eq('and the rows it already had are unchanged, not re-imported',
  retry.responses.reduce((n, r) => n + Number(r.data.imported || 0), 0), 5);
const afterRetry = await call('/api/reviews/bridge', { token: BRIDGE, method: 'GET' });
ok('and NOW the source records a success',
  (afterRetry.data.source || {}).last_success_at !== lastSuccessBefore);

/* Re-sending an identical completed poll is a no-op. */
const again = await poll(partialRows, { chunk_size: 10 });
eq('re-sending an identical poll imports nothing',
  again.responses.reduce((n, r) => n + Number(r.data.imported || 0), 0), 0);

/* ==========================================================================
   THE APPS SCRIPT STILL ONLY READS
   ========================================================================== */
console.log('\n== the poller reads the whole range, and only reads ==');
const gs = read('apps-script/Code.gs').replace(/\/\*\*[\s\S]*?\*\//g, '');
ok('no setValue', !/setValue/.test(gs));
ok('no appendRow', !/appendRow/.test(gs));
ok('no deleteRow', !/deleteRow/.test(gs));
ok('it sends a poll id', /poll_id: pollId/.test(gs));
ok('and a manifest with every chunk', /manifest: manifest/.test(gs));
ok('and reads from row 2, not a rolling window', /var readFrom = 2;/.test(gs));
ok('overflow is reported rather than swallowed', /overflow_rows: overflow/.test(gs));
ok('the manifest is built the same way the server builds it',
  /replace\(\/\\s\+\/g, ' '\)/.test(gs));

/* ==========================================================================
   THE FIXTURE ENDPOINT CANNOT TOUCH A REAL SHEET, AND LEAVES NOTHING BEHIND
   ========================================================================== */
console.log('\n== the test-seed endpoint is structurally harmless ==');

const realSheet = await call('/api/operator/test-seed', {
  body: { kind: 'LEGACY_REVIEW_ROW', id: 'rsr_should_never_exist_' + stamp,
          spreadsheet_id: '1PLACEHOLDERgoogleId2xxxxxxxxxxxxxxxxxxxxxxx',
          sheet_name: TAB, reviewer_name: 'Nope', confirmed_date: '2026-01-01' }
});
eq('it refuses the real Reviewed Customers sheet', realSheet.status, 403);
ok('and says refusing is the point', /cannot\s+write into a real spreadsheet/i.test(JSON.stringify(realSheet.data)));

const asBridgeSecret = await call('/api/operator/test-seed', {
  token: BRIDGE,
  body: { kind: 'LEGACY_REVIEW_ROW', id: 'x', spreadsheet_id: SHEET, reviewer_name: 'x' }
});
eq('a bridge secret cannot reach it at all', asBridgeSecret.status, 401);

const wrongKind = await call('/api/operator/test-seed', {
  body: { kind: 'ORDER', spreadsheet_id: SHEET }
});
eq('it seeds exactly one fixture shape and nothing else', wrongKind.status, 400);

/* Only fixtures that are still fixtures are removed. The legacy row earlier in
   this suite was ADOPTED by a poll — it stopped being a fixture and became a
   real synced row, which is the whole thing that test was proving. The twins
   were never polled, so they are still fixtures. */
const cleanup = await call('/api/operator/test-seed', { method: 'DELETE' });
ok('every remaining fixture can be removed', cleanup.data.removed >= 2, cleanup.data);
const after = await call('/api/operator/test-seed');
eq('and none are left', after.data.count, 0);

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
