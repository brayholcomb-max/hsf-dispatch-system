/* PASS 5.0H.26, Part 7 — connecting an old sheet must not create old work.

   This runs the REAL apps-script/Code.gs, not a description of it. Google's
   services are stubbed, so the thing under test is the file that is actually
   deployed; a change to Code.gs that breaks the baseline breaks this.

   The bug it exists to prevent already happened once, in production: intake was
   switched on, both sheets were read from row 2, and 239 finished orders from
   last winter became NEW work with Harlan's name on them.

   NO NETWORK, NO GOOGLE, NO PRODUCTION DATA.
     node tests/apps-script/first-poll-baseline.test.mjs */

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

/* A sheet is just its grid. Row 1 is headers, exactly like the real thing. */
function makeWorld(grid) {
  const props = new Map([['HSF_BRIDGE_SECRET', 'fake-local-secret']]);
  const posts = [];
  const world = {
    props, posts, grid,
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (props.has(k) ? props.get(k) : null),
        setProperty: (k, v) => { props.set(k, String(v)); },
        deleteProperty: (k) => { props.delete(k); }
      })
    },
    Sheets: {
      Spreadsheets: {
        get: () => ({ properties: { title: 'Fake' }, sheets: [{ properties: { title: 'Orders' } }] }),
        Values: {
          /* Mirrors the real API: trailing empty rows and cells are trimmed. */
          get: () => {
            const rows = world.grid.map((r) => r.slice());
            while (rows.length && rows[rows.length - 1].every((c) => c === '' || c == null)) rows.pop();
            return { values: rows.map((r) => { const c = r.slice();
              while (c.length && (c[c.length - 1] === '' || c[c.length - 1] == null)) c.pop(); return c; }) };
          }
        }
      }
    },
    UrlFetchApp: {
      fetch: (url, opts) => {
        posts.push({ url, body: JSON.parse(opts.payload) });
        return { getResponseCode: () => 200, getContentText: () => '{"ok":true}' };
      }
    },
    ScriptApp: {
      getOAuthToken: () => 'fake-token',
      getProjectTriggers: () => [],
      deleteTrigger: () => {},
      newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create: () => {} }) }) })
    },
    Logger: { log: () => {} },
    Utilities: { getUuid: () => 'uuid-fake', formatDate: (d) => String(d) },
    Session: { getScriptTimeZone: () => 'America/New_York' },
    console
  };
  vm.createContext(world);
  vm.runInContext(SRC, world);
  return world;
}

const SOURCE = { id: 'TEST_SRC', label: 'TEST SHEET',
                 spreadsheetId: 'sheet-id', sheetName: 'Orders' };
const header = ['Customer Name', 'Phone Number', 'Delivery Address', 'Package'];
const dataRow = (n) => ['Old Customer ' + n, '(555) 000-' + String(1000 + n), n + ' Old Rd', 'Sophomore'];

console.log('== a sheet with 500 rows of history, connected for the first time ==');
const grid = [header].concat(Array.from({ length: 500 }, (_, i) => dataRow(i + 1)));
const w = makeWorld(grid);
w.pollSource(SOURCE);

eq('it contacted HSF exactly once', w.posts.length, 1);
eq('and sent ZERO rows', w.posts[0].body.rows.length, 0);
ok('so no historical order was created', w.posts.every((p) => p.body.rows.length === 0));
eq('it recorded the history line at the end of the sheet',
   w.props.get('HISTORY_BASELINE_TEST_SRC'), '501');
eq('and starts reading after it', w.props.get('LAST_ROW_TEST_SRC'), '501');

console.log('\n== a real order arrives the next minute ==');
w.grid.push(['Brand New Person', '(555) 999-0001', '1 New Ave', 'Junior']);
w.posts.length = 0;
w.pollSource(SOURCE);
eq('one post', w.posts.length, 1);
eq('carrying exactly one row', w.posts[0].body.rows.length, 1);
eq('which is the new row, by number', w.posts[0].body.rows[0].row_number, 502);
eq('and it is the right customer',
   w.posts[0].body.rows[0].values['Customer Name'], 'Brand New Person');
eq('the position advanced', w.props.get('LAST_ROW_TEST_SRC'), '502');
eq('the history line never moves again', w.props.get('HISTORY_BASELINE_TEST_SRC'), '501');

console.log('\n== a quiet minute still proves the poller is alive ==');
w.posts.length = 0;
w.pollSource(SOURCE);
eq('it still contacted HSF', w.posts.length, 1);
eq('with nothing to report', w.posts[0].body.rows.length, 0);

console.log('\n== a header-only sheet is a normal state, not a fault ==');
const empty = makeWorld([header]);
empty.pollSource(SOURCE);
eq('it heartbeats', empty.posts.length, 1);
eq('sending no rows', empty.posts[0].body.rows.length, 0);
empty.grid.push(['First Ever Customer', '(555) 111-2222', '2 First St', 'Freshman']);
empty.posts.length = 0;
empty.pollSource(SOURCE);
eq('and the first real order after that IS imported', empty.posts[0].body.rows.length, 1);
eq('as row 2', empty.posts[0].body.rows[0].row_number, 2);

console.log('\n== blank spacer rows are skipped but do not stall the sheet ==');
const spacer = makeWorld([header, dataRow(1)]);
spacer.pollSource(SOURCE);                       // draws the line at row 2
spacer.grid.push(['', '', '', '']);              // a blank spacer
spacer.grid.push(['After The Gap', '(555) 333-4444', '3 Gap Ln', 'Junior']);
spacer.posts.length = 0;
spacer.pollSource(SOURCE);
const sent = spacer.posts.flatMap((p) => p.body.rows);
eq('only the real row is sent', sent.length, 1);
eq('and it is the one after the gap', sent[0].values['Customer Name'], 'After The Gap');
eq('the position moved past the blank too', spacer.props.get('LAST_ROW_TEST_SRC'), '4');

console.log('\n== a restart does not re-import the history ==');
/* Script Properties survive a restart; that is the whole point of them. A new
   execution reads the same state and must draw no new conclusions. */
const restarted = makeWorld(w.grid);
for (const [k, v] of w.props) restarted.props.set(k, v);
restarted.posts.length = 0;
restarted.pollSource(SOURCE);
eq('it heartbeats after the restart', restarted.posts.length, 1);
eq('and re-imports nothing', restarted.posts[0].body.rows.length, 0);
eq('the history line is unchanged', restarted.props.get('HISTORY_BASELINE_TEST_SRC'), '501');

console.log('\n== a failed poll does not silently move the position ==');
const failing = makeWorld([header, dataRow(1)]);
failing.pollSource(SOURCE);
failing.grid.push(['Warrick Fail', '(555) 555-5555', '5 Fail Rd', 'Junior']);
failing.UrlFetchApp.fetch = () => ({ getResponseCode: () => 500, getContentText: () => 'boom' });
let threw = false;
try { failing.pollSource(SOURCE); } catch (e) { threw = true; }
ok('the run throws so the source shows unhealthy', threw);
eq('and the position did NOT advance past the unsent row',
   failing.props.get('LAST_ROW_TEST_SRC'), '2');

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
