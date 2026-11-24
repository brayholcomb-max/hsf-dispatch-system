/* ONE CUSTOMER, ONE STACK (stack-count-fix-1, owner Bray Sun 2026-11-22).
 *
 * PRODUCTION, Sun 2026-11-22 (Ansel at Mr. Chilcott's): a 1 Junior + 1 Sophomore stop in secondary wood. The
 * "Stack and count" page said "This trip: 1 Junior + 1 Sophomore · Secondary wood · about 2 × 213 pieces", then
 * "Section 1 of 2" (he counted 30+30+30+30+30+30+32 = "213 of 213") and "Section 2 of 2" "0 of 213" while the button
 * said "213 stacked" and would not go until section 2 had a count. Owner: "it was 213, and then ask for it again when
 * it was just a junior and a sophomore. That's a problem that needs to be fixed."
 *
 * Root cause: sectionCount gave every package LINE its own section (5.0H.15), but every section's target was the
 * WHOLE stop's (stopTargetCount = 213); the page printed "sections × total"; and rdFinishCount compared the count with
 * total × sections (426), so the right 213 was reported to HSF as a miscount, and a second 213 typed into section 2
 * would have sent pieces 426 on DELIVERED / COMPLETE.
 *
 *   1  the shape: Junior + Sophomore is ONE section, target 213; 2 Juniors one section 320; a Freshman 20 exact
 *   2  the page the driver sees: "about 213 pieces", no "×", no "Section 1 of 2", one counter "0 of 213" -> "213 of 213",
 *      the button "213 stacked" enabled at 213
 *   3  the finish: 213 is not a miscount; DELIVERED's pieces is 213
 *   4  the genuine multi-section stop (a Senior: three Junior-sized sections) still works, each section its own target,
 *      the targets summing to the stop; a Senior beside a Sophomore sums the same way
 *   5  the server: a mixed stop's pieces never feed the per-package readout; one line of 2 Juniors averages per Junior
 *
 * No server, no browser: the real app.js functions, lifted out and run with the real sop-data.js and pricing.js.
 *   node tests/backend/stack-count-one-stack.test.mjs */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import Pricing from '../../pricing.js';
import { stackedUnit } from '../../functions/_lib/load-wood.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const app = readFileSync(join(ROOT, 'app.js'), 'utf8');
const grab = (name) => {
  const m = new RegExp('\\n  function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n  \\}').exec(app);
  if (!m) throw new Error('app.js has no top-level function ' + name);
  return m[0];
};

/* The real functions on the count path; the page chrome and the network are stubbed. */
const REAL = ['esc', 'stopLines', 'isFillStop', 'lineLabel', 'itemsLabel', 'pkgLabel', 'pkgTargetCount', 'seniorPiecesOf', 'stopTargetCount',
  'sectionTargets', 'sectionCount', 'sectionTargetsWords', 'sumLoads', 'stopSectionTotal', 'stopTotalPieces',
  'rdTargetFor', 'rdCountValue', 'oneCounterHtml', 'rdCounterHtml', 'rdCountTotal', 'rdCountPage', 'rdMain', 'rdPage',
  'materiallyOff', 'rdFinishCount', 'woodPiecesWords'];
const ctx = {}; ctx.window = ctx; vm.createContext(ctx);
vm.runInContext(readFileSync(join(ROOT, 'sop-data.js'), 'utf8'), ctx, { filename: 'sop-data.js' });
const SOP = ctx.window.HSF;
const MX = Pricing.packagesForWood(SOP.PACKAGE_DEFAULTS, SOP.WOOD_COUNT_DEFAULTS, 'MEXICAN');
ctx.MX = MX;
vm.runInContext(`
  var SOP = window.HSF;
  var settings = { packages: MX };
  var RECHECK_TOLERANCE = 0.15;
  var WOOD_WORDS = { MEXICAN: 'Secondary wood', NORMAL: 'Normal wood' };
  var DEFAULT_WOOD = 'MEXICAN';
  var mirrored = [];
  function stdPk() { return MX; }
  function pkForWood() { return MX; }
  function stopWood() { return 'MEXICAN'; }
  function stopWoodMatters() { return true; }
  function woodAskDue() { return false; }
  function woodDoorDue() { return false; }
  function stepLabelHtml() { return ''; }
  function fillTargetHtml() { return ''; }
  function rdWoodLineHtml() { return ''; }
  function rdBetterValueHtml() { return ''; }
  function btn(label, act, cls, data, disabled) {
    return '<button data-act="' + act + '"' + (disabled ? ' disabled' : '') + '>' + label + '</button>';
  }
  function sharedMirror(type, s, payload) { mirrored.push({ type: type, payload: payload }); return { durable: true }; }
  function maybeRecordDelivered(s) {
    mirrored.push({ type: 'DELIVERED', payload: { pieces: stopTotalPieces(s), pkg: pkgLabel(s) } });
  }
  function milestoneEventId(s, k) { return s.id + ':' + k; }
  function nowHHMM() { return '10:00'; }
  function rdAdvance() {}
` + REAL.map(grab).join('\n'), ctx, { filename: 'app.js (lifted)' });
const A = (src) => vm.runInContext(src, ctx);
const stop = (id, pkg, items) => {
  ctx.__s = { id, pkg, items, service: 'STACKED', flow: { loads: {}, adj: {}, countDraft: {}, rdLoads: {}, checks: {}, visual: {} } };
  return A('__s');
};
const page = (s) => { ctx.__s = s; return A('rdCountPage(__s)'); };
const plain = (h) => h.replace(/<[^>]+>/g, '');

eq('the secondary counts the stop was priced with: Junior 160, Sophomore 53, Freshman 20',
  [MX.JUNIOR.count, MX.SOPHOMORE.count, MX.FRESHMAN.count], [160, 53, 20]);

console.log('\n== 1. the shape ==');
const chr = stop('chr', 'MIXED', [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }]);
ctx.__s = chr;
eq('1 Junior + 1 Sophomore is ONE section', A('sectionCount(__s)'), 1);
eq('  its target is the sum, 160 + 53 = 213', A('sectionTargets(__s, MX)'), [213]);
eq('  the stop target agrees', A('stopTargetCount(__s, MX)'), 213);
const twoJ = stop('twoj', 'JUNIOR', [{ package: 'JUNIOR', quantity: 2 }]);
ctx.__s = twoJ;
eq('2 Juniors: one stack, target 320', [A('sectionCount(__s)'), A('sectionTargets(__s, MX)')], [1, [320]]);
const three = stop('three', 'MIXED', [{ package: 'JUNIOR', quantity: 2 }, { package: 'SOPHOMORE', quantity: 1 }]);
ctx.__s = three;
eq('2 Juniors + 1 Sophomore: one stack, target 373', [A('sectionCount(__s)'), A('sectionTargets(__s, MX)')], [1, [373]]);
const fr = stop('fr', 'FRESHMAN', [{ package: 'FRESHMAN', quantity: 1 }]);
ctx.__s = fr;
eq('a Freshman: one section of 20', A('sectionTargets(__s, MX)'), [20]);
const legacy = stop('leg', 'JUNIOR', undefined);
ctx.__s = legacy;
eq('a legacy stop (no item lines) is one Junior section of 160', A('sectionTargets(__s, MX)'), [160]);

console.log('\n== 2. the page the driver sees (Mr. Chilcott\'s) ==');
{
  let p = page(chr);
  const what = plain(p.html);
  ok('"This trip: 1 Junior + 1 Sophomore · Secondary wood · about 213 pieces."',
    what.includes('This trip: 1 Junior + 1 Sophomore · Secondary wood · about 213 pieces.'), what.slice(0, 300));
  ok('  no "2 × 213"', !/×|×/.test(p.html), what.slice(0, 300));
  ok('  no "Section 1 of 2" / "Section 2 of 2"', !/Section \d of/.test(p.html));
  ok('  one counter: "0 of 213"', /data-of="0">0 of 213</.test(p.html) && !/data-of="1"/.test(p.html), p.html.match(/data-of="\d+">[^<]*/g));
  ok('  the button waits for a count', /<button data-act="rd-count-done" disabled>0 stacked<\/button>/.test(p.actionbar), p.actionbar);
  chr.flow.rdLoads = { 0: [30, 30, 30, 30, 30, 30, 32] };
  chr.flow.countDraft = { 0: '213' };
  p = page(chr);
  ok('his seven wheelbarrows: "213 of 213"', /data-of="0">213 of 213</.test(p.html), p.html.match(/data-of="\d+">[^<]*/g));
  ok('  "213 stacked" and the button GOES (nothing asks for 213 again)',
    /<button data-act="rd-count-done">213 stacked<\/button>/.test(p.actionbar), p.actionbar);
  ctx.__s = chr;
  eq('the door page\'s wood button says the same', A('woodPiecesWords(__s, "MEXICAN")'), 'About 213 pieces');
}

console.log('\n== 3. the finish: what HSF is told ==');
{
  /* What "213 stacked" stores (rd-count-done): the wheelbarrows when they add up to the number, else the number. His
     seven listed loads add to 212 and the number said 213 (one more tapped on +), so the stop holds [213]. */
  chr.flow.loads = { 0: [213] };
  chr.flow.countDraft = {};
  A('mirrored.length = 0');
  ctx.__s = chr;
  A('rdFinishCount(__s, "CUSTOMER_SAID_STOP")');
  const sent = JSON.parse(A('JSON.stringify(mirrored)'));
  ok('213 is NOT reported as "Count far from the package" (it said "about 426 expected")',
    !sent.some((e) => e.type === 'EXCEPTION'), sent);
  eq('DELIVERED pieces = 213, counted once', (sent.find((e) => e.type === 'DELIVERED') || {}).payload, { pieces: 213, pkg: '1 Junior + 1 Sophomore' });
  eq('stopTotalPieces = 213', A('stopTotalPieces(__s)'), 213);

  const short = stop('short', 'MIXED', [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }]);
  short.flow.loads = { 0: [100] };
  A('mirrored.length = 0'); ctx.__s = short; A('rdFinishCount(__s, "CUSTOMER_SAID_STOP")');
  const warn = JSON.parse(A('JSON.stringify(mirrored)')).find((e) => e.type === 'EXCEPTION');
  ok('a real short count (100 of 213) is still told to HSF, against 213', !!warn && /100 stacked, about 213 expected/.test(warn.payload.message), warn);
}

console.log('\n== 4. a genuine multi-section stop still works ==');
{
  const sen = stop('sen', 'SENIOR', [{ package: 'SENIOR', quantity: 1 }]);
  ctx.__s = sen;
  eq('a Senior is three Junior-sized sections, each its own target', A('sectionTargets(__s, MX)'), [160, 160, 160]);
  let p = page(sen);
  ok('  "about 3 × 160 pieces"', plain(p.html).includes('about 3 × 160 pieces'), plain(p.html).slice(0, 200));
  ok('  three counters, "Section 1 of 3" .. "Section 3 of 3", each "0 of 160"',
    /Section 1 of 3/.test(p.html) && /Section 3 of 3/.test(p.html) &&
    [0, 1, 2].every((i) => new RegExp('data-of="' + i + '">0 of 160<').test(p.html)), p.html.match(/data-of="\d+">[^<]*/g));
  sen.flow.countDraft = { 0: '160', 1: '160', 2: '160' };
  p = page(sen);
  ok('  the button says the sum: "480 stacked"', />480 stacked</.test(p.actionbar), p.actionbar);
  sen.flow.loads = { 0: [160], 1: [160], 2: [160] }; sen.flow.countDraft = {};
  A('mirrored.length = 0'); ctx.__s = sen; A('rdFinishCount(__s, "CUSTOMER_SAID_STOP")');
  let sent = JSON.parse(A('JSON.stringify(mirrored)'));
  ok('  480 is no miscount (480 expected)', !sent.some((e) => e.type === 'EXCEPTION'), sent);
  eq('  DELIVERED pieces 480', (sent.find((e) => e.type === 'DELIVERED') || {}).payload.pieces, 480);
  ctx.__s = sen;
  eq('  the door page says "About 3 × 160 pieces"', A('woodPiecesWords(__s, "MEXICAN")'), 'About 3 × 160 pieces');

  const senSoph = stop('ss', 'MIXED', [{ package: 'SENIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }]);
  ctx.__s = senSoph;
  const t = A('sectionTargets(__s, MX)');
  eq('a Senior beside a Sophomore: the Senior\'s three sections, then the Sophomore\'s own', t, [160, 160, 160, 53]);
  eq('  the section targets sum to the stop (533)', t.reduce((a, b) => a + b, 0), 533);
  p = page(senSoph);
  ok('  unequal sections: the page says the sum, "about 533 pieces", and each counter its own target',
    plain(p.html).includes('about 533 pieces') && /data-of="3">0 of 53</.test(p.html) && /data-of="0">0 of 160</.test(p.html),
    [plain(p.html).slice(0, 200), p.html.match(/data-of="\d+">[^<]*/g)]);
  senSoph.flow.loads = { 0: [160], 1: [160], 2: [160], 3: [53] };
  A('mirrored.length = 0'); ctx.__s = senSoph; A('rdFinishCount(__s, "CUSTOMER_SAID_STOP")');
  sent = JSON.parse(A('JSON.stringify(mirrored)'));
  ok('  533 counted is no miscount', !sent.some((e) => e.type === 'EXCEPTION'), sent);
  eq('  DELIVERED pieces 533', (sent.find((e) => e.type === 'DELIVERED') || {}).payload.pieces, 533);
}

console.log('\n== 5. the source: nothing multiplies the whole stop by its sections any more ==');
ok('no "sections × total" words', !/sections > 1 \? sections \+ ' (×|\\u00d7) '/.test(app));
ok('no "stopTargetCount(...) * sections"', !/stopTargetCount\(s, stdPk\(s\)\) \* sections/.test(app));
ok('each counter takes its own section\'s target', /function rdCounterHtml\(s, sec\) \{[\s\S]{0,200}sectionTargets\(s, stdPk\(s\)\)\[sec\]/.test(app));

console.log('\n== 6. the server never double counts a stop\'s pieces ==');
eq('a mixed stop\'s pieces do not feed the per-package readout', stackedUnit({ items: [{ package: 'JUNIOR', quantity: 1 }, { package: 'SOPHOMORE', quantity: 1 }] }, 'MIXED', 213), null);
eq('one line of 2 Juniors, 320 stacked: 160 a Junior', stackedUnit({ items: [{ package: 'JUNIOR', quantity: 2 }] }, 'JUNIOR', 320),
  { package: 'JUNIOR', quantity: 2, pieces: 320, per_unit: 160 });

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
