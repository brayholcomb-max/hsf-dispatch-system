/* phone-plain-text-1 (2026-11-01): a cell the order sheet could not evaluate reaches HSF as what was typed.

   Runs the REAL apps-script/Code.gs with Google's services stubbed. The stub sheet answers like the Sheets API:
   UNFORMATTED_VALUE gives "#ERROR! (Formula parse error.)" for the cell the website script wrote from a phone
   typed "+1 (678) 5550107" (Anna, sheet rows 329/330 on 11/1), and FORMULA gives the typed text back.

   NO NETWORK, NO GOOGLE, NO PRODUCTION DATA.
     node tests/apps-script/formula-cell-recovery.test.mjs */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = readFileSync(join(root, 'apps-script', 'Code.gs'), 'utf8');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const ERR = '#ERROR! (Formula parse error.)';
/* Each cell is { v: what UNFORMATTED_VALUE returns, f: what FORMULA returns } or a plain value (both the same). */
function makeWorld(cells, { formulaThrows = false } = {}) {
  const props = new Map([['HSF_BRIDGE_SECRET', 'fake-local-secret']]);
  const posts = [], reads = [];
  const cell = (c, mode) => (c && typeof c === 'object' ? (mode === 'FORMULA' ? c.f : c.v) : c);
  const world = {
    props, posts, reads, cells,
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (k) => (props.has(k) ? props.get(k) : null),
      setProperty: (k, v) => { props.set(k, String(v)); }, deleteProperty: (k) => { props.delete(k); } }) },
    Sheets: { Spreadsheets: {
      get: () => ({ properties: { title: 'Fake' }, sheets: [{ properties: { title: 'Orders' } }] }),
      Values: {
        get: (id, range, opts) => {
          const mode = (opts && opts.valueRenderOption) || 'FORMATTED_VALUE';
          reads.push({ range, mode });
          if (mode === 'FORMULA' && formulaThrows) throw new Error('quota');
          let rows = world.cells;
          const m = /!(\d+):(\d+)$/.exec(range);
          if (m) rows = rows.slice(Number(m[1]) - 1, Number(m[2]));
          return { values: rows.map((r) => r.map((c) => cell(c, mode))) };
        }
      } } },
    UrlFetchApp: { fetch: (url, opts) => { posts.push({ url, body: JSON.parse(opts.payload) });
      return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' }; } },
    ScriptApp: { getProjectTriggers: () => [], deleteTrigger: () => {},
      newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => {} }) }) }) },
    Logger: { log: () => {} }, Utilities: { getUuid: () => 'uuid-fake' }, console
  };
  vm.createContext(world);
  vm.runInContext(SRC, world);
  return world;
}

const SOURCE = { id: 'SOURCE_A', label: 'CURRENT WEBSITE', spreadsheetId: 'sheet-id', sheetName: 'Orders' };
const H = ['Submitted At', 'Status', 'Customer Name', 'Phone', 'Email', 'Delivery Address'];
const ordinary = (n) => ['11/1/2026 8:42:43', 'New', 'Zz Ordinary ' + n, 7705550100 + n, 'zz' + n + '@example.com', n + ' Zzfixture Dr'];
const anna = () => ['11/1/2026 9:01:40', 'New', 'Zz Plus', { v: ERR, f: '+1 (678) 5550142' }, 'zzplus@example.com', '2 Zzfixture Ct'];

console.log('== the 11/1 shape: an ordinary twin pair, then a "+1 (...)" twin pair ==');
const w = makeWorld([H, ordinary(1)]);
w.pollSource(SOURCE);                                   // draws the history line under row 2
w.cells.push(ordinary(2), ordinary(2), anna(), anna());
w.posts.length = 0; w.reads.length = 0;
w.pollSource(SOURCE);
const rows = w.posts.flatMap((p) => p.body.rows);
eq('four rows sent', rows.length, 4);
eq('the ordinary phone is unchanged (a number cell, as before)', rows[0].values.Phone, '7705550102');
eq('row 5: the phone is what the customer typed, not #ERROR!', rows[2].values.Phone, '+1 (678) 5550142');
eq('row 6, the twin: the same', rows[3].values.Phone, '+1 (678) 5550142');
eq('every other column of that row is as first read', rows[2].values['Customer Name'], 'Zz Plus');
eq('one extra read, FORMULA, of exactly the new rows', JSON.stringify(w.reads.filter((r) => r.mode === 'FORMULA').map((r) => r.range)),
  JSON.stringify(["'Orders'!3:6"]));
eq('the position still advances over all four', w.props.get('LAST_ROW_SOURCE_A'), '6');

console.log('\n== a batch with no error cell costs nothing extra ==');
w.cells.push(ordinary(3));
w.posts.length = 0; w.reads.length = 0;
w.pollSource(SOURCE);
eq('one row sent', w.posts.flatMap((p) => p.body.rows).length, 1);
eq('no FORMULA read at all', w.reads.filter((r) => r.mode === 'FORMULA').length, 0);

console.log('\n== if the second read fails, the order still goes, as first read ==');
const f = makeWorld([H, ordinary(1)], { formulaThrows: true });
f.pollSource(SOURCE);
f.cells.push(anna());
f.posts.length = 0;
f.pollSource(SOURCE);
const sent = f.posts.flatMap((p) => p.body.rows);
eq('the row is sent', sent.length, 1);
eq('with the error text, which the server flags', sent[0].values.Phone, ERR);
eq('and the position advances (no retry loop)', f.props.get('LAST_ROW_SOURCE_A'), '3');

console.log('\n== an error with no typed text behind it stays an error ==');
const g = makeWorld([H, ordinary(1)]);
g.pollSource(SOURCE);
g.cells.push(['11/1/2026', 'New', 'Zz Ref', { v: '#REF!', f: '#REF!' }, '', '3 Zzfixture Ln']);
g.posts.length = 0;
g.pollSource(SOURCE);
eq('#REF! is sent as #REF!, never as a blank that looks fine', g.posts.flatMap((p) => p.body.rows)[0].values.Phone, '#REF!');

console.log('\n== still read-only ==');
ok('the recovery uses Values.get only', !/Values\.(update|append|batchUpdate|clear)/.test(SRC) && !/SpreadsheetApp/.test(SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')));

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
