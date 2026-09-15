/* PRACTICE DAY LAB (5.0H.85) — the engineering rehearsal harness.
 *
 * NOT the drivers' Practice Mode. This rehearses whole Saturdays on synthetic
 * data through the real components and state transitions, in a throwaway local
 * world, with zero production side effects. It does not build a simulator: each
 * scenario is carried by the suite that already proves it end to end, and the lab
 * runs them in a fixed order, one at a time, and writes one report.
 *
 *   node scripts/practice-day-lab.mjs                 all ten scenarios
 *   node scripts/practice-day-lab.mjs --scenarios 1,5,7
 *   node scripts/practice-day-lab.mjs --screens        also the lab's screenshots
 *
 * Each invocation owns its server (via scripts/run-targeted.mjs) and returns with
 * nothing running. The report is merged by scenario, so a long lab can be run in
 * several foreground invocations: release/practice-day-lab/report.json.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'release', 'practice-day-lab');
mkdirSync(OUT, { recursive: true });
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };

/* The scenario list is the owner's, in the owner's order. Each names what it must
   show: the business state at the end and the numbers that decide it. */
export const SCENARIOS = [
  { id: 1, name: 'SIMPLE DAY', suites: ['backend/saturday-acceptance'],
    proves: '4+ deliveries, one approved day, loads and a reload, COUNT / NO COUNT, every stop completed, FINISH DAY once, one charge per order' },
  { id: 2, name: 'CUSTOMER CANCELS BEFORE FIRST LOAD', suites: ['backend/cancellation', 'backend/active-day-changes'],
    proves: 'the cancelled stop leaves the plan; loads, COUNT status and arrival windows are recomputed; nothing is charged' },
  { id: 3, name: 'NEW ORDER BEFORE DEPARTURE', suites: ['backend/late-order-saturday'],
    proves: 'a late order is inserted, the day is replanned, and the consequence is stated before anything moves' },
  { id: 4, name: 'DRIVER BECOMES UNAVAILABLE', suites: ['backend/saturday-disruption', 'backend/reassignment'],
    proves: 'staffing fallback names who could take the work; stops are reassigned without losing a customer' },
  { id: 5, name: 'SERVER COMMITS, RESPONSE FAILS', suites: ['backend/event-atomicity', 'browser/api-contract'],
    proves: 'a mutation whose reply is lost converges on re-check; no duplicate stop, charge or completion' },
  { id: 6, name: 'ROUTE OFFLINE', suites: ['browser/one-driver-truth'],
    proves: 'an approved route is on the phone, survives a force quit and a cold open offline, and the cached work executes' },
  { id: 7, name: 'APP NOT USED', suites: ['backend/app-not-used-rehearsal'],
    proves: 'the day is recorded afterwards, orders close once, money charged once, payment unknown stays unknown, nothing learned' },
  { id: 8, name: 'MAKE-GOOD', suites: ['backend/no-payment-due', 'backend/four-delivery-saturday'],
    proves: 'a make-good is physical work on the route, $0 charged, NO PAYMENT DUE on the phone and on paper' },
  { id: 9, name: 'MANUAL ROUTE EDIT', suites: ['backend/route-pins', 'browser/operator-route-pins'],
    proves: 'MAKE FIRST and reorder recalculate times, loads and promises, and the driver receives the edited order' },
  { id: 10, name: '15-DELIVERY STRESS DAY', suites: ['backend/peak-day'],
    proves: 'a fifteen-delivery day plans, fits, and stays inside the time budget (complexity, not training)' }
];

const pick = String(arg('scenarios', SCENARIOS.map((s) => s.id).join(','))).split(',').map(Number);
const chosen = SCENARIOS.filter((s) => pick.includes(s.id));
const reportPath = join(OUT, 'report.json');
const report = existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, 'utf8')) : { scenarios: {} };

/* One managed world for this invocation: every chosen scenario's suites, in order. */
const suites = [...new Set(chosen.flatMap((s) => s.suites))];
console.log('practice day lab — scenarios', chosen.map((s) => s.id).join(','), '— suites', suites.length);
const started = new Date().toISOString();
const r = spawnSync('node', ['scripts/run-targeted.mjs', ...suites],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 3000000 });
const out = (r.stdout || '') + (r.stderr || '');
const perSuite = {};
for (const line of out.split('\n')) {
  const m = /^(PASS|FAIL|NOT RUN|MISSING)\s+(\S+)\s+(\S+)\s+\((\d+)s\)/.exec(line);
  if (m) perSuite[m[2]] = { status: m[1], counts: m[3], seconds: Number(m[4]) };
}
const harnessFailed = /TARGETED RUN FAILED/.test(out) || !/server stopped: true/.test(out);

/* Key calculated outcomes: the sections each suite actually proved, read from its
   own log (every suite prints "== section ==" and PASS/FAIL lines). */
const sectionsOf = (suite) => {
  const log = '/tmp/hsf-targeted-' + suite.split('/')[1] + '.log';
  if (!existsSync(log)) return [];
  return readFileSync(log, 'utf8').split('\n').filter((l) => /^\s*== .* ==\s*$/.test(l))
    .map((l) => l.replace(/==/g, '').trim()).slice(0, 24);
};
const failLines = (suite) => {
  const log = '/tmp/hsf-targeted-' + suite.split('/')[1] + '.log';
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter((l) => /^FAIL /.test(l)).slice(0, 6) : [];
};

for (const s of chosen) {
  const results = s.suites.map((name) => ({ suite: name, ...(perSuite[name] || { status: harnessFailed ? 'HARNESS FAILURE' : 'NOT RUN' }),
    sections: sectionsOf(name), fails: failLines(name) }));
  const status = results.every((x) => x.status === 'PASS') ? 'PASS' : 'FAIL';
  report.scenarios[s.id] = { id: s.id, name: s.name, status, proves: s.proves, ran_at: started, suites: results };
  console.log(String(s.id).padStart(2), status.padEnd(5), s.name.padEnd(36), results.map((x) => x.suite + ' ' + x.status + ' ' + (x.counts || '')).join(' | '));
  for (const x of results) for (const f of x.fails) console.log('      ' + f.slice(0, 200));
}

/* The screenshots the lab reviews for UX, from the one instrument. */
if (process.argv.includes('--screens')) {
  for (const group of ['operator', 'driver']) {
    const a = spawnSync('node', ['scripts/field-ux-audit.mjs', '--label', 'lab', '--group', group, '--widths', '375', '--no-large',
      '--out', join(OUT, 'screens')], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 900000 });
    const tail = ((a.stdout || '') + (a.stderr || '')).split('\n').filter((l) => /wrote|AUDIT FAILED|server stopped/.test(l));
    console.log('screens', group, a.status === 0 ? 'OK' : 'FAILED', tail.join(' · '));
    report.screens = report.screens || {};
    report.screens[group] = { ok: a.status === 0, dir: 'release/practice-day-lab/screens', at: new Date().toISOString() };
  }
}

const all = SCENARIOS.map((s) => report.scenarios[s.id]).filter(Boolean);
report.summary = { recorded: all.length, of: SCENARIOS.length,
  pass: all.filter((x) => x.status === 'PASS').length, fail: all.filter((x) => x.status !== 'PASS').length,
  updated_at: new Date().toISOString() };
writeFileSync(reportPath, JSON.stringify(report, null, 2));
console.log('\nLAB', report.summary.pass + '/' + report.summary.of, 'scenarios PASS,', report.summary.fail, 'FAIL,',
  (report.summary.of - report.summary.recorded), 'not yet run —', reportPath.slice(ROOT.length + 1));
process.exit(chosen.every((s) => report.scenarios[s.id].status === 'PASS') && !harnessFailed ? 0 : 1);
