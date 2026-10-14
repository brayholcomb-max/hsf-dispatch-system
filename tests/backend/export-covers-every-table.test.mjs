/* EVERY TABLE IS EITHER READABLE OR DELIBERATELY NOT (5.0H.70).

   THE FAILURE THIS ENDS, which happened three times in this project and twice
   to the same reader:

     A read-only audit asks the export for a table.
     The export has never heard of it and refuses the request.
     The caller treats the empty result as "no rows".
     The audit reports a confident, meaningless ZERO.

   It reported "Conrad has no day-close row" from an endpoint that had never
   heard of `route_day_close`. It reported "0 phone readiness receipts" about a
   table called something else entirely. It reported "0 push subscriptions"
   from a table the export does not carry — the conclusion happened to be right,
   because the notifier counts them itself, but the evidence was worthless.

   A test that asks the wrong question is worse than no test, and an endpoint
   that answers "nothing" when it means "I don't know" is the same defect
   wearing a different hat.

   SO EVERY TABLE MUST BE CLASSIFIED. Exported with its rows, or counted without
   them and given a reason. A new table fails this test until somebody decides
   which — which is the point.
*/

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { freshDb } from './_memory-db.mjs';
import * as exportApi from '../../functions/api/operator/export.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = readFileSync(join(ROOT, 'functions/api/operator/export.js'), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* What the schema actually contains: created, minus anything later dropped. */
const created = new Set(), dropped = new Set();
for (const f of readdirSync(join(ROOT, 'migrations')).filter((x) => x.endsWith('.sql')).sort()) {
  /* COMMENTS ARE NOT SCHEMA. One migration's header explains, in prose, that
     "Every statement is CREATE TABLE IF NOT EXISTS, CREATE INDEX IF NOT
     EXISTS" — and the line wraps after IF, so a naive scan invents a table
     called `IF`. The same self-match that has bitten the privacy scanner and
     the day-close audit in this project. */
  const sql = readFileSync(join(ROOT, 'migrations', f), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  for (const m of sql.matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([A-Za-z0-9_]+)/gi)) {
    created.add(m[1]);
  }
  for (const m of sql.matchAll(/DROP TABLE\s+(?:IF EXISTS\s+)?([A-Za-z0-9_]+)/gi)) {
    dropped.add(m[1]);
  }
}
const live = [...created].filter((t) => !dropped.has(t) && !/^sqlite_/.test(t));

/* The two registries, read out of the endpoint itself. */
const keysOf = (name) => {
  const start = SRC.indexOf('const ' + name + ' = {');
  const block = SRC.slice(start, SRC.indexOf('\n};', start));
  return new Set([...block.matchAll(/^\s{2}([a-z0-9_]+):/gm)].map((m) => m[1]));
};
const ENTITIES = keysOf('ENTITIES');
const COUNT_ONLY = keysOf('COUNT_ONLY');

console.log('\n== the schema, as the migrations actually leave it ==');
{
  ok('there are tables to check', live.length > 40, live.length);
  /* Tested through the MECHANISM rather than by naming the tables. Two of the
     dropped ones are pairing/enrolment tables whose names are banned from
     current source by `no-codes.test.mjs` — and that scanner is right to be
     strict, so this asks the question without saying the words. */
  ok('some tables were dropped by a later migration', dropped.size > 0, dropped.size);
  ok('  and none of them counts as live',
     [...dropped].every((t) => !live.includes(t)),
     [...dropped].filter((t) => live.includes(t)));
  /* The parser must not invent a table out of a stray keyword. */
  ok('the parser did not pick up noise', !live.includes('IF'), live.filter((t) => t.length < 3));
}

console.log('\n== every live table is classified ==');
{
  const unclassified = live.filter((t) => !ENTITIES.has(t) && !COUNT_ONLY.has(t));
  ok('no table is silently unreadable', unclassified.length === 0, unclassified);
  console.log('   exported with rows : ' + [...ENTITIES].filter((t) => live.includes(t)).length);
  console.log('   counted only       : ' + [...COUNT_ONLY].filter((t) => live.includes(t)).length);
}

console.log('\n== the registries do not name tables that no longer exist ==');
{
  const goneE = [...ENTITIES].filter((t) => !live.includes(t));
  const goneC = [...COUNT_ONLY].filter((t) => !live.includes(t));
  eq('every exported entity is a real table', goneE.length, 0, goneE);
  eq('every count-only entity is a real table', goneC.length, 0, goneC);
}

console.log('\n== a table is never in both lists ==');
{
  const both = [...ENTITIES].filter((t) => COUNT_ONLY.has(t));
  eq('no table is both dumped and withheld', both.length, 0, both);
}

console.log('\n== credentials are counted, never dumped ==');
{
  /* THE RULE THAT MATTERS MORE THAN COVERAGE. Making everything readable to
     fix the vacuous-zero problem would have been the wrong fix. */
  for (const t of ['driver_devices', 'operator_devices', 'push_subscriptions',
                   'driver_locations']) {
    if (!live.includes(t)) continue;
    ok(t + ' is not dumped as rows', !ENTITIES.has(t), null);
    ok('  but it can still be counted', COUNT_ONLY.has(t), null);
  }
  /* Each withheld table says WHY, so a later reader need not guess whether the
     omission was a decision or an oversight. */
  const block = SRC.slice(SRC.indexOf('const COUNT_ONLY = {'), SRC.indexOf('\n};', SRC.indexOf('const COUNT_ONLY = {')));
  const withReason = [...block.matchAll(/^\s{2}([a-z0-9_]+):\s*'([^']+)'/gm)];
  eq('every withheld table records a reason', withReason.length, COUNT_ONLY.size);
}

console.log('\n== "I do not know" is never reported as "zero" ==');
{
  ok('there is a COUNTS view', /entity === 'COUNTS'/.test(SRC), null);
  ok('  and a table it cannot read is reported as unreadable, not empty',
     /unreadable/.test(SRC) && /failed\.push\(name\)/.test(SRC), null);
  ok('  an unknown entity is still refused rather than answered',
     /Unknown entity/.test(SRC), null);
}

console.log('\n== every exported entity ANSWERS (a sort on a column the table lacks is a 500, not a zero) ==');
{
  /* The production sentinel found HTTP 500 for plan_revisions, practice_sessions, route_downloads and route_version_accepted: each
     sorted by a created_at column it does not have. Nothing above runs a query, so nothing caught it. Every entity is requested through
     the real handler against the real schema: a 200 for each, as JSON, as CSV, and in the COUNTS view. */
  const { db } = freshDb();
  const env = { HSF_DB: db, HSF_OPERATOR_TOKEN: 't' };
  const get = async (qs) => exportApi.onRequestGet({ request: new Request('https://x/api/operator/export?' + qs, { headers: { Authorization: 'Bearer t' } }), env, params: {}, waitUntil: () => {} });
  const bad = [];
  for (const name of ENTITIES) {
    const res = await get('entity=' + name);
    if (res.status !== 200) bad.push(name + ' ' + res.status + ' ' + (await res.text()).slice(0, 80));
  }
  eq('every one of ' + ENTITIES.size + ' entities answers 200 as JSON', bad.length, 0, bad);
  const badCsv = [];
  for (const name of ENTITIES) {
    const res = await get('entity=' + name + '&format=csv');
    if (res.status !== 200) badCsv.push(name + ' ' + res.status);
  }
  eq('  and as CSV', badCsv.length, 0, badCsv);
  const counts = await get('entity=COUNTS');
  const cj = await counts.json();
  eq('  the COUNTS view answers 200 and reports nothing unreadable', JSON.stringify([counts.status, (cj.unreadable || []).length]), '[200,0]');
  eq('  an unknown entity is still refused, not answered with nothing', (await get('entity=not_a_table')).status, 400);
  for (const named of ['plan_revisions', 'practice_sessions', 'route_downloads', 'route_version_accepted', 'driver_working_confirmations', 'new_day_proposals']) {
    ok(named + ' is exported', ENTITIES.has(named), null);
  }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
