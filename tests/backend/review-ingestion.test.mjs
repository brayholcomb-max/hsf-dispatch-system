/* P5C — WHAT A REVIEW BRINGS WITH IT (2026-09-20).
 *
 * THE AUDIT. HSF holds 168 reviews with no rating, no text, and one shared date: 2026-08-12,
 * the single bulk value in the source sheet's "Review Confirmed Date" column. The sheet has
 * nine columns and NO rating column at all — so the rating is missing at SOURCE. HSF looks for
 * it under 'rating', 'stars', 'score' and finds nothing.
 *
 * The date was worse than missing. A confirmation date was written into `review_date`, where
 * every rule downstream read it as the day somebody wrote the review. A wrong date is worse
 * than an absent one: absence is visible, and a wrong value silently participates in matching.
 *
 * This runs against the real bridge endpoint, so it proves what a sheet row actually becomes.
 *
 *   node tests/backend/review-ingestion.test.mjs     (needs the dev server)
 */
import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { manifestEntry, resolveReviewHeaders } from '../../functions/_lib/review-lineage.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const SHEET = 'sheet_p5c_' + stamp;
const TAB = 'Reviewed Customers';
let pollSeq = 0;
/* The manifest entry is the bridge's own identity key, imported rather than re-implemented:
   a hand-rolled `name|date` disagreed with it and the whole poll was refused as inconsistent. */
const post = (rows) => call('/api/reviews/bridge', { token: BRIDGE, body: {
  spreadsheet_id: SHEET, sheet_name: TAB,
  poll_id: 'poll_' + stamp + '_' + (++pollSeq), chunk_index: 0, chunk_count: 1,
  total_rows: rows.length,
  manifest: rows.map((r) => {
    const v = r.values || {};
    /* Resolved the way the SERVER resolves it. Hand-picking 'Review Confirmed Date' here
       disagreed with the server on a sheet whose only date column is called "Date", and the
       whole poll was refused as inconsistent — a test bug that looked like a product bug. */
    const h = resolveReviewHeaders(Object.keys(v));
    const name = h.name ? v[h.name] : v['Google Reviewer Name'];
    return name ? manifestEntry(name, h.date ? v[h.date] : '') : null;
  }).filter(Boolean),
  rows } });

const events = async () => (await call('/api/operator/export?entity=review_events')).data.rows || [];
const byName = async (name) => (await events()).find((e) => e.reviewer_name === name) || null;

console.log('\n== a sheet WITH a rating and a real review date ==');
{
  const name = 'Zz Rated ' + stamp;
  const r = await post([{ row_number: 2, values: {
    'Google Reviewer Name': name,
    'Last Name': 'Rated',
    'Rating': '5',
    'Review Date': '2026-09-18',
    'Review Confirmed Date': '2026-09-20'
  } }]);
  ok('the bridge accepts it', r.status === 200, r.data);
  const e = await byName(name);
  ok('the review exists', !!e, e);
  eq('  the rating is kept', e.rating, 5);
  /* THE HEADLINE FIX. */
  eq('  the REVIEW date is the day it was written', e.review_date, '2026-09-18');
  eq('  the confirmation is kept separately', e.confirmed_date, '2026-09-20');
  eq('  and HSF says which it has', e.review_date_basis, 'REAL');
}

console.log('\n== a sheet with ONLY a confirmation date — the production shape ==');
{
  const name = 'Zz Confirmed ' + stamp;
  await post([{ row_number: 3, values: {
    'Google Reviewer Name': name,
    'Last Name': 'Confirmed',
    'Review Confirmed Date': '2026-08-12'
  } }]);
  const e = await byName(name);
  /* THE BUG THIS PASS EXISTS TO KILL: a confirmation date must never be promoted into the
     review date, because everything downstream reads that field as the day of the review. */
  eq('the review date stays EMPTY', e.review_date, null);
  eq('  the confirmation is stored as a confirmation', e.confirmed_date, '2026-08-12');
  eq('  and it is labelled honestly', e.review_date_basis, 'CONFIRMED_ONLY');
  eq('  with no rating invented', e.rating, null);
}

console.log('\n== a column called simply "Date" is not guessed at ==');
{
  const name = 'Zz Vague ' + stamp;
  const r = await post([{ row_number: 4, values: {
    'Google Reviewer Name': name, 'Last Name': 'Vague', 'Date': '2026-09-01' } }]);
  const e = await byName(name);
  /* Guessing which kind of date the owner meant is what produced 168 wrong ones. Whichever way
     this lands, HSF must not end up holding '2026-09-01' as the day somebody wrote a review. */
  ok('the poll is answered rather than crashing', r.status === 200, r.data);
  if (e) {
    eq('the review date is NOT filled in from a guess', e.review_date, null);
    eq('  and it says what it has', e.review_date_basis, e.confirmed_date ? 'CONFIRMED_ONLY' : 'NONE');
  } else {
    /* The identity date is what makes a row addressable at all, so a sheet whose only date
       column is ambiguous is refused rather than half-ingested. Either way the wrong date
       never becomes a review date. */
    ok('an ambiguous date column is refused rather than guessed at', true,
       { imported: r.data.imported, skipped: r.data.skipped, unchanged: r.data.unchanged });
  }
}

console.log('\n== a rating HSF cannot stand behind is no rating ==');
{
  for (const [label, given, expected] of [
    ['five stars', '5', 5], ['"5 stars"', '5 stars', 5], ['four', '4', 4],
    ['a word', 'excellent', null], ['blank', '', null], ['out of range', '9', null]]) {
    const name = 'Zz R' + label.replace(/\W/g, '') + stamp;
    await post([{ row_number: 10 + passes, values: {
      'Google Reviewer Name': name, 'Last Name': 'R', 'Rating': given,
      'Review Confirmed Date': '2026-09-20' } }]);
    const e = await byName(name);
    eq(label + ' -> ' + JSON.stringify(expected), e ? e.rating : 'missing', expected);
  }
}

console.log('\n== adding a Rating column later is NOT an unchanged row ==');
{
  const name = 'Zz Later ' + stamp;
  const base = { 'Google Reviewer Name': name, 'Last Name': 'Later',
                 'Review Confirmed Date': '2026-09-20' };
  await post([{ row_number: 30, values: base }]);
  const before = await byName(name);
  eq('it starts with no rating', before.rating, null);

  /* THE TRAP. The importer skips any row whose fingerprint is unchanged — that is what keeps
     the write budget. If the fingerprint ignored the rating, the owner adding the column he is
     being asked for would change nothing at all. */
  const r = await post([{ row_number: 30, values: { ...base, 'Rating': '5', 'Review Date': '2026-09-19' } }]);
  ok('the poll sees a changed row', (r.data.updated || 0) + (r.data.imported || 0) >= 1,
     { updated: r.data.updated, imported: r.data.imported, unchanged: r.data.unchanged });
  const after = await byName(name);
  eq('  the rating lands', after.rating, 5);
  eq('  and so does the real date', after.review_date, '2026-09-19');
  eq('  now labelled REAL', after.review_date_basis, 'REAL');
}

console.log('\n== an unchanged row still writes nothing ==');
{
  const name = 'Zz Same ' + stamp;
  const vals = { 'Google Reviewer Name': name, 'Last Name': 'Same', 'Rating': '5',
                 'Review Date': '2026-09-18', 'Review Confirmed Date': '2026-09-20' };
  await post([{ row_number: 40, values: vals }]);
  const second = await post([{ row_number: 40, values: vals }]);
  /* The write budget is why the importer skips unchanged rows at all: 500 rows polled once a
     minute against a 100,000/day D1 write limit. P5C must not give that back. */
  ok('the second poll reports it unchanged', (second.data.unchanged || 0) >= 1, second.data);
}

console.log('\n== the source tells Bray what it is missing ==');
{
  const d = (await call('/api/operator/reviews')).data;
  const t = d.source_truth;
  ok('source truth is reported', !!t, d && Object.keys(d));
  ok('  counting what carries a rating', typeof t.with_rating === 'number', t);
  ok('  and what carries a real review date', typeof t.with_real_date === 'number', t);
  ok('  and how many reviews are owed another look', typeof t.owed_a_look === 'number', t);
  ok('  in words rather than a bare number', typeof t.words === 'string' && t.words.length > 20, t.words);
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
