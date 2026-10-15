/* SAVE AND START ADOPTS THE TRUCK HSF HAS ON FILE (livefix-3-store-3, Driver 4.20.13 / hsf-driver-v79).
 *
 * App Review stalled on Settings: a paired driver whose truck is on file was still told "Enter the truck
 * year, make, and model" by Save and start, because the 4.20 setup only looked at this phone's own draft.
 * Ported from appstore-web-1 (ae4436dc). THIS SUITE HOLDS, by running the real 'finish-setup' handler
 * from app.js against stubs (no server, no browser):
 *   - an empty phone draft + a truck on file -> the app starts (home) and the phone's truck is the one on file
 *   - a half-typed draft keeps what was typed and only fills the empty fields
 *   - no truck on file (or an incomplete one) -> the old refusal, unchanged
 *   - the gear check-off still has to be ticked (the port does not skip it)
 *   - driver-shared exposes serverTruck() from the profile it read, never a local draft
 *
 *   node tests/backend/setup-adopts-truck.test.mjs     (pure: no server) */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../..');
const read = (f) => readFileSync(join(ROOT, f), 'utf8');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

const app = read('app.js');
const start = app.indexOf("'finish-setup': function () {");
ok('app.js has the Save and start handler', start !== -1);
const bodyStart = app.indexOf('{', start);
/* The handler ends at the first "\n    }," at its own indentation. */
const bodyEnd = app.indexOf('\n    },', bodyStart);
const body = app.slice(bodyStart + 1, bodyEnd);

function run({ draft, server, gear = true, name = 'App D.' }) {
  const calls = { toast: [], go: [], saved: 0 };
  const settings = { truck: Object.assign({ year: '', make: '', model: '', trim: '', cab: '', bed: '', notes: '', maxWeight: '' }, draft || {}) };
  const HSF = { shared: { serverTruck: () => (server === undefined ? null : server) } };
  const ctx = {
    settings, shift: { driverName: '' }, HSF, window: { HSF }, String,
    canonicalDriverName: () => name,
    truckUsable: (t) => { t = t || settings.truck; return !!(String(t.year || '').trim() && String(t.make || '').trim() && String(t.model || '').trim()); },
    gearAll: () => gear,
    toast: (m) => calls.toast.push(m),
    saveSettings: () => { calls.saved++; },
    checkPkgRev: () => {}, saveShift: () => {},
    go: (r) => calls.go.push(r)
  };
  vm.runInNewContext('(function () {' + body + '\n})()', ctx);
  return { calls, settings };
}

console.log('\n== an empty draft takes the truck HSF has on file ==');
{
  const r = run({ draft: {}, server: { year: '2019', make: 'Ford', model: 'F-150' } });
  eq('Save and start goes home', r.calls.go, ['home']);
  eq('  with no "enter the truck" refusal', r.calls.toast, []);
  eq('  the phone\'s truck is the one on file', [r.settings.truck.year, r.settings.truck.make, r.settings.truck.model], ['2019', 'Ford', 'F-150']);
  ok('  and it is saved on the phone', r.calls.saved >= 1);
  eq('  setup is finished', r.settings.configured, true);
}

console.log('\n== anything typed here is kept as typed ==');
{
  const r = run({ draft: { year: '2021', make: '', model: '' }, server: { year: '2019', make: 'Ford', model: 'F-150' } });
  eq('the typed year stays; empty fields take the server\'s', [r.settings.truck.year, r.settings.truck.make, r.settings.truck.model], ['2021', 'Ford', 'F-150']);
  eq('  and it starts', r.calls.go, ['home']);
  const full = run({ draft: { year: '2005', make: 'Chevy', model: 'Silverado' }, server: { year: '2019', make: 'Ford', model: 'F-150' } });
  eq('a complete typed truck is never replaced', [full.settings.truck.year, full.settings.truck.make, full.settings.truck.model], ['2005', 'Chevy', 'Silverado']);
}

console.log('\n== no truck on file: the refusal is unchanged ==');
{
  const none = run({ draft: {}, server: null });
  eq('no profile -> "Enter the truck year, make, and model"', none.calls.toast, ['Enter the truck year, make, and model']);
  eq('  and it does not start', none.calls.go, []);
  const part = run({ draft: {}, server: { year: '', make: 'Ford', model: 'F-150' } });
  eq('an incomplete profile is not adopted', [part.calls.toast, part.settings.truck.make], [['Enter the truck year, make, and model'], '']);
  const threw = run({ draft: {}, server: undefined });
  eq('no shared layer answer at all -> refusal', threw.calls.toast, ['Enter the truck year, make, and model']);
}

console.log('\n== the gear check-off is still required ==');
{
  const r = run({ draft: {}, server: { year: '2019', make: 'Ford', model: 'F-150' }, gear: false });
  eq('unticked gear -> "Tick what you bring first"', r.calls.toast, ['Tick what you bring first']);
  eq('  and it does not start', r.calls.go, []);
}

console.log('\n== the shared layer exposes the truck it read from HSF ==');
{
  const shared = read('driver-shared.mjs');
  ok('driver-shared has serverTruck() from state.truck (the server profile)',
     /serverTruck: \(\) => \(state\.truck \? \{ year: state\.truck\.year \|\| '', make: state\.truck\.make \|\| '',/.test(shared));
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
