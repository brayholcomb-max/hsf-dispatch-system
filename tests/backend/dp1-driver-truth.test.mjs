/* DP1 (2026-09-30) — THE DRIVER'S DUPLICATE CONFIRMATIONS AND THE PAIRING STORM, HELD IN NODE.
 *
 * No dev server needed. What this holds, and why each one matters:
 *
 *   the phone's copies of the departure and return lists are the server's lists, item for item —
 *     they are what the one start checklist and the one closeout draw with no signal, and a drift
 *     would ask a driver something the server cannot record (or skip something it requires);
 *   every SOP start item marked as the same fact as a server item names a real server item;
 *   the phone never draws a second departure button (LEAVE THE BARN) next to GO, and GO calls the
 *     same departure write the old button did;
 *   FINISH DAY reads the return list, not a phone-only checklist;
 *   an unpaired phone whose every fetch fails asks for the name list ONCE, not in a tight loop,
 *     however often the screen re-renders, and waits longer each time; a phone that says it is
 *     offline asks nothing at all.
 *
 *   node tests/backend/dp1-driver-truth.test.mjs */
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { DEPARTURE_ITEMS, RETURN_ITEMS } from '../../functions/_lib/readiness.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---- a phone in node: storage, a network that fails, a navigator that can say offline ---- */
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
  clear: () => store.clear(),
  key: (i) => [...store.keys()][i] ?? null,
  get length() { return store.size; }
};
let fetches = [];
globalThis.fetch = async (url) => { fetches.push({ url: String(url), at: Date.now() }); throw new TypeError('fetch failed'); };
let online = true;
try {
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get onLine() { return online; }, userAgent: 'node' } });
} catch { /* an older node without a navigator global */ }
let gen = 0;
const freshPhone = async () => (await import(pathToFileURL(join(ROOT, 'driver-shared.mjs')).href + '?p=' + (++gen)));

console.log('\n== the phone draws the server\'s lists, not its own ==');
{
  const mod = await freshPhone();
  const strip = (list) => list.map((i) => ({ key: i.key, label: i.label, ownership: i.ownership,
    optional: !!i.optional, system: !!i.system }));
  eq('the departure list on the phone is the server departure list', strip(mod.DEPARTURE_ITEMS_LOCAL), strip(DEPARTURE_ITEMS));
  eq('the return list on the phone is the server return list', strip(mod.RETURN_ITEMS_LOCAL), strip(RETURN_ITEMS));
  const sk = mod.readinessSkeleton('2031-05-03');
  ok('with no signal and no copy, the list is drawable, answered by nobody',
     sk.items.length === DEPARTURE_ITEMS.length && sk.items.every((i) => i.state === 'PENDING') && sk.ready === false && sk.local_only === true, sk);
  eq('  and it never claims the truck has left', sk.departed, false);
}

console.log('\n== one start checklist: an SOP item that is a server fact is asked once, as the server item ==');
{
  const ctx = {}; ctx.window = ctx; vm.createContext(ctx);
  vm.runInContext(read('sop-data.js'), ctx, { filename: 'sop-data.js' });
  const sop = ctx.HSF;
  const keys = new Set(DEPARTURE_ITEMS.map((i) => i.key));
  const mapped = sop.START_CHECKLIST.filter((i) => i.departure);
  ok('the eight duplicated facts are marked (fuel, phone, water, gloves/boots, barrow, straps, blower, weather, shirt, meter, location)',
     mapped.length >= 11, mapped.map((i) => i.id));
  ok('  and every mark names a real server departure item', mapped.every((i) => keys.has(i.departure)), mapped.map((i) => i.departure));
  const covered = new Set(mapped.map((i) => i.departure));
  const humanRequired = DEPARTURE_ITEMS.filter((i) => !i.system && !i.optional).map((i) => i.key);
  ok('  every required server item a person answers is one of them', humanRequired.every((k) => covered.has(k)), humanRequired);
  const left = sop.START_CHECKLIST.filter((i) => !i.departure && ['photos', 'reviewqr', 'venmoqr', 'zelle'].indexOf(i.id) === -1).map((i) => i.id);
  eq('what the phone still asks on its own is only what the server has no item for', left, ['shaven', 'load']);
  const shaven = sop.START_CHECKLIST.filter((i) => i.id === 'shaven')[0] || {};
  ok('the grooming item says no piercings (owner 2026-10-13)', /clean-shaven/i.test(shaven.text || '') && /no piercings/i.test(shaven.text || ''), shaven.text);
  /* YOU BRING (owner 2026-10-14): HSF provides no wheelbarrow, strap or cleanup tool. One sentence, in the SOP data, shown word for word on three screens. */
  /* release-c gear (owner 2026-10-17): the "you do not leave" half is now the red must line over the wheelbarrow and strap. */
  /* driver-walkthrough-fixes-1 (owner walkthrough 2026-10-22): the leaf blower is out of YOU BRING (its tick went 10/18,
     the words still named it), and the red line says "means", not an equals sign. */
  /* release-m-2 (owner 2026-10-24: "Make sure bringing a blower/broom is on the same level as bringing a strap and
     wheelbarrow. Those are all three very important."): the blower or broom is back, as the third must item. */
  eq('the YOU BRING sentence is the owner\'s words', (sop.YOU_BRING || {}).text, 'You bring these. HSF does not provide them: your own wheelbarrow, your own tie-down strap and your own leaf blower or broom.');
  eq('  and the red line over the three is the owner\'s plain words', (sop.YOU_BRING || {}).must, 'No wheelbarrow, strap or blower/broom means you can\u2019t drive');
  eq('  the wheelbarrow, the strap and the blower or broom are all must items', ((sop.YOU_BRING || {}).items || []).map((i) => !!i.must), [true, true, true]);
  eq('  headed YOU BRING', (sop.YOU_BRING || {}).title, 'YOU BRING');
  ok('  no em dash', !/[\u2014\u2013]/.test((sop.YOU_BRING || {}).text || ''));
  const gear = ['barrow', 'strap', 'cleanup'].map((id) => sop.START_CHECKLIST.filter((i) => i.id === id)[0] || {});
  ok('  the three checklist items it matches are there, all three in my truck right now (asked today)',
    gear[0].text === 'Wheelbarrow is in my truck right now' && gear[1].text === 'Strap is in my truck right now' &&
    gear[2].text === 'Blower or broom is in my truck right now' && gear.every((g) => g.today === true && g.required === true && g.stage === 'barn') &&
    /leaf blower OR broom/.test(gear[2].hint || ''), gear.map((g) => g.text));
  /* Driver 4.20.10: the notice is a check-off. Three tick boxes, the owner's plain words, in the SOP data. */
  eq('the YOU BRING check-off has three tick boxes with the exact labels',
    ((sop.YOU_BRING || {}).items || []).map((i) => i.text),
    ['I have my own wheelbarrow', 'I have my own tie-down strap', 'I have my own leaf blower or broom']);
  ok('  no em dash in them', ((sop.YOU_BRING || {}).items || []).every((i) => !/[\u2014\u2013]/.test(i.text)));
  /* START TODAY is already the required check-off for the same three, on the server departure list. */
  const byKey = Object.fromEntries(DEPARTURE_ITEMS.map((i) => [i.key, i]));
  /* driver-redesign-1 (owner's decision 2026-10-18): the departure list requires exactly what START TODAY asks,
     plus the system LOAD CHECKED; the rest stay on the list, optional. Since 2026-10-24 the blower or broom is required. */
  ok('START TODAY\'s departure list requires the wheelbarrow, the strap, the blower or broom and the moisture meter (none optional)',
    ['WHEELBARROW', 'STRAPS', 'BLOWER_BROOM', 'MOISTURE_METER'].every((k) => byKey[k] && !byKey[k].optional));
  eq('  and asks all four fresh at the barn', [byKey.WHEELBARROW.label, byKey.STRAPS.label, byKey.BLOWER_BROOM.label,
    !!byKey.WHEELBARROW.today_only, !!byKey.STRAPS.today_only, !!byKey.BLOWER_BROOM.today_only, !!byKey.MOISTURE_METER.today_only],
    ['Wheelbarrow is in my truck right now', 'Strap is in my truck right now', 'Blower or broom is in my truck right now', true, true, true, true]);
}

console.log('\n== one departure ==');
{
  const app = read('app.js');
  ok('no screen draws LEAVE THE BARN any more', !/btn\([^)]*'LEAVE THE BARN'/.test(app) && !/'rdy-leave', 'btn--primary'/.test(app));
  const go = (app.match(/'load-left-barn': function[\s\S]*?\n    \},/) || [''])[0];
  ok('the first GO of the day records the departure', /departNow\(/.test(go), go.slice(0, 300));
  const dep = (app.match(/function departNow\(after\)[\s\S]*?\n  \}\n/) || [''])[0];
  ok('  through the same queued, idempotent server path LEAVE THE BARN used', /HSF\.shared\.leaveBarn\(\{ routeId: d\.routeId, date: d\.date \}\)/.test(dep), dep.slice(0, 200));
  ok('  navigating first, so a barn with no signal never waits', dep.indexOf('after();') > -1 && dep.indexOf('after();') < dep.indexOf('leaveBarn('));
  ok('  and LEAVE ANYWAY is offered, never taken by the phone', /leavingAnyway: true/.test(app.match(/function askBeforeLeaving[\s\S]*?\n  \}\n/)[0]) &&
     !/leavingAnyway: true/.test(dep));
  const start = (app.match(/'start-route-now': function[\s\S]*?\n    \},/) || [''])[0];
  /* driver-redesign-1 (owner's decision 2026-10-18): START TODAY (the wheelbarrow, the strap, the moisture meter,
     fresh) is the departure check, and the route cannot start without it. */
  ok('  START TODAY\'s gear check gates the route', /rdBarnGearOk\(\)/.test(start), start.slice(0, 300));
  ok('START THE ROUTE is the departure on a one-load day, and opens the load on a reload day',
     /departNow\(/.test(start) && /loadCount\(\) > 1[\s\S]{0,80}goto-load/.test(start), start.slice(0, 400));
  const shared = read('driver-shared.mjs');
  ok('the departure write key is still one per route and day', /writeKey: 'dep_' \+ routeId \+ '_' \+ \(date \|\| ''\)/.test(shared));
}

console.log('\n== one closeout ==');
{
  const app = read('app.js');
  const fin = (app.match(/'finish-day': function[\s\S]*?\n    \},/) || [''])[0];
  ok('FINISH DAY reads the same blockers the screen shows', /finishBlockers\(\)/.test(fin), fin.slice(0, 200));
  ok('  and no longer requires the phone-only SOP closeout list', !/END_CHECKLIST\.every/.test(fin));
  const blockers = (app.match(/function finishBlockers\([^)]*\)[\s\S]*?\n  \}\n/) || [''])[0];
  ok('  a blocker names the exact items still out', /Still to hand over: /.test(blockers) && /i\.label/.test(blockers));
  const screen = (app.match(/Screens\.endroute = function[\s\S]*?\n  \};\n/) || [''])[0];
  /* driver-walkthrough-fixes-1 (owner 2026-10-22): Finish the day is one task per page (where, cash, gear, time); the
     cash and gear pages answer the items still out, each through the same return-list write a row used to make. */
  ok('  and they are answered on the cash and gear pages', /'finish-cash'/.test(screen) && /'finish-gear'/.test(screen));
  const cash = (app.match(/'finish-cash': function[\s\S]*?\n    \},/) || [''])[0];
  const gear = (app.match(/'finish-gear': function[\s\S]*?\n    \},/) || [''])[0];
  ok('  cash: only what is still out, on the return list; cash he keeps stays NOT_APPLICABLE (with him), never handed over',
     /returnItemOut\('CASH_CHECKS'\)/.test(cash) && /state: 'NOT_APPLICABLE'/.test(cash) && /phase: 'RETURN'/.test(cash), cash.slice(0, 300));
  ok('  gear: returned, kept for next time or missing, each a return-list state', /'CONFIRMED' : \(d\.v === 'KEPT' \? 'NOT_APPLICABLE' : 'PROBLEM'\)/.test(gear), gear.slice(0, 300));
  ok('  the photo upload is not asked any more (production has none)', /key: 'PHOTOS'[^\n]*optional: true/.test(read('functions/_lib/readiness.mjs')));
  ok('a PROBLEM on the return list is sent as a return item', /phase: d\.phase === 'RETURN' \? 'RETURN' : 'DEPARTURE'/.test(app) &&
     /'rdy-problem', 'btn--ghost btn--sm',\s*\{ item: item\.key, date: date, route: routeId, phase: phase \}/.test(app));
}

console.log('\n== the name list, with no signal ==');
{
  store.clear(); fetches = []; online = true;
  const phone = (await freshPhone()).default;
  /* A screen re-rendering every 5 ms for a second, each render asking for the list, the way
     afterRender() did: the failure itself used to be the next render's reason to ask again. */
  const t0 = Date.now();
  while (Date.now() - t0 < 1000) { phone.loadRoster(); await pause(5); }
  const first = fetches.filter((f) => /names=1/.test(f.url)).length;
  eq('an unpaired phone whose fetch fails asks once in a second of re-renders (was: every render)', first, 1);
  await pause(2600);
  for (let i = 0; i < 20; i++) { phone.loadRoster(); await pause(5); }
  eq('  then once more after about three seconds, by itself', fetches.filter((f) => /names=1/.test(f.url)).length, 2);
  await pause(3200);
  eq('  and the next wait is longer (six seconds), so nothing new at 6 s', fetches.filter((f) => /names=1/.test(f.url)).length, 2);

  store.clear(); fetches = []; online = false;
  const quiet = (await freshPhone()).default;
  for (let i = 0; i < 100; i++) { quiet.loadRoster(); await pause(5); }
  eq('a phone that says it is offline asks nothing at all', fetches.length, 0);
  online = true;
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
