/* HELP'S ORDER CALCULATOR AND PRACTICE ON TODAY'S LIST, SECONDARY UNTIL SWITCHED (price-calc-1, Driver 4.41.0 / v118).
 *
 * Owner (Bray), Fri 2026-11-13: "In practice mode on the new app I hit the help button, then the order calculator, and
 * I'm seeing the OLD pricing when a custom order is put together. I type in an amount and I'm not able to select
 * primary or secondary ... it should default to SECONDARY." Reproduced on 4.40.0: a phone holding last weekend's route
 * (every stop stamped rev 8, $39 / $109 / $295) showed "Standards rev 8", a Junior $295, and no total until a wood was
 * tapped. This suite holds, at 390 px:
 *
 *   1. A stale rev-8 route on the phone, no word from HSF yet: the calculator is on the shipped 11/9 list (rev 9:
 *      $49 / $145 / $345), Secondary lit, a typed count priced at once (160 secondary = $345), the per-piece rate of
 *      the chosen wood; switching to Normal prices the same count on the normal curve (210 normal = $345).
 *   2. HSF's active revision (as the route check hands it over) wins: a later list reaches the calculator with no route.
 *   3. Practice: a session left open on the old list takes today's at start-up (secondary, today's prices); a new
 *      custom practice stop is on today's list, secondary; Help's calculator inside Practice is the same.
 *   4. Nothing sideways at 390, never "Mexican", and the package photos / standards line say secondary counts first.
 *
 * Screenshots (made-up names) go to tests/browser/artifacts/: pricecalc-01-stale-route-390, pricecalc-02-normal-390,
 * pricecalc-03-practice-390.
 *
 *   node tests/browser/price-calc.browser.mjs */
import { Chrome } from './_chrome.mjs';
import Pricing from '../../pricing.js';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const NEW = { FRESHMAN: { label: 'Freshman', count: 20, price: 49, exact: true }, SOPHOMORE: { label: 'Sophomore', count: 70, price: 145 },
  JUNIOR: { label: 'Junior', count: 210, price: 345 } };
const OLD = { FRESHMAN: { label: 'Freshman', count: 20, price: 39, exact: true }, SOPHOMORE: { label: 'Sophomore', count: 70, price: 109 },
  JUNIOR: { label: 'Junior', count: 210, price: 295 } };
const WC = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } } };
const REV8 = { rev: 8, packages: OLD, woodCounts: WC, woodMatters: true };
const cents = (n, w, pk) => Pricing.customTotalCents(n, Pricing.packagesForWood(pk || NEW, WC, w));
const dollars = (c) => '$' + (c / 100).toFixed(2);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const text = async () => String(await js(`((document.getElementById('main') || document.body).innerText || '') + '\\n' + ((document.getElementById('actionbar') || {}).innerText || '')`));
const attr = (sel, a) => js(`(function(){ var e = document.querySelector(${J(sel)}); return e ? e.getAttribute(${J(a)}) : null; })()`);
const sideways = () => js(`document.documentElement.scrollWidth > innerWidth + 1`);
const calcAt = async (loads, wood) => {
  await js(`(function(){ location.hash = '#/calculator'; var sh = HSFApp.getShift(); sh.calcLoads = ${J(loads)}; sh.calcAdj = 0;
    sh.calcWood = ${J(wood || '')}; sh.calcOperatorTotal = ''; sh.calcDumped = false; HSFApp.saveShift(); HSFApp.render(); return 1; })()`);
  await wait(450);
};
const total = () => attr('[data-calc-total]', 'data-calc-total').then((v) => (v === null ? null : Number(v)));
const boot = async (extra) => {
  await chrome.goto(API + '/');
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 4, driverName: 'Ethan Brooks', welcomeSeenFor: 'x' }));
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true, blower: true }, on: '', 'for': '', setup: true }));
    ${extra || ''}
    return 1; })()`);
  await chrome.goto(API + '/?pc=' + Date.now() + '#/home'); await wait(1600);
};

try {
  await chrome.setViewport(390, 844);

  console.log('\n== 1. a stale rev-8 route on the phone: the calculator is on the 11/9 list, Secondary, the total at once ==');
  /* Last weekend's route, still on the phone: one finished stop stamped rev 8 ($295). */
  await boot(`localStorage.setItem('hsf_driver_shift_v1', JSON.stringify({ stops: [{ id: 'old1', name: 'Marla Whitfield', pkg: 'JUNIOR',
    status: 'COMPLETE', woodType: 'MEXICAN', woodPricing: ${J(REV8)} }] }));`);
  await js(`(function(){ location.hash = '#/help'; HSFApp.render(); return 1; })()`); await wait(500);
  eq('Help has the Order calculator', await click('[data-act="goto-calculator"]'), 'OK'); await wait(500);
  await calcAt([160]);
  let t = await text();
  eq('  the list is the shipped rev 9, not the route\'s rev 8', [await attr('[data-calc-rev]', 'data-calc-rev'), await attr('[data-calc-rev]', 'data-calc-source')], ['9', 'PHONE']);
  eq('  Secondary is lit before he taps anything', await attr('[data-wood-choice="calc"]', 'data-wood-lit'), 'MEXICAN');
  ok('  both choices are there to switch (Normal / Secondary)', /Normal wood/.test(t) && /Secondary wood/.test(t) &&
    (await js(`document.querySelectorAll('[data-act="calc-wood"]').length`)) === 2);
  eq('  160 pieces typed: ' + dollars(cents(160, 'MEXICAN')) + ' at once (a secondary Junior)', await total(), cents(160, 'MEXICAN'));
  ok('  "$345.00", never $295', t.indexOf('$345.00') !== -1 && !/\$295/.test(t) && !/\$109/.test(t) && !/\$39\.00/.test(t), t.slice(0, 1600));
  ok('  "Secondary wood · 160 pieces is a Junior"', /Secondary wood · 160 pieces is a Junior/.test(t));
  ok('  the package list: Freshman $49, Sophomore 53 pieces $145, Junior 160 pieces $345', /Current package pricing · Secondary wood/i.test(t) &&
    /\$49\.00/.test(t) && /53 pieces[\s\S]{0,20}\$145\.00/.test(t) && /160 pieces[\s\S]{0,20}\$345\.00/.test(t), t.slice(-900));
  ok('  dumped prices on the new list ($141.37 / $336.37)', /\$141\.37/.test(t) && /\$336\.37/.test(t));
  await calcAt([100]);
  t = await text();
  const pk = Pricing.packagesForWood(NEW, WC, 'MEXICAN');
  eq('  100 secondary pieces: the secondary curve (' + dollars(cents(100, 'MEXICAN')) + ')', await total(), cents(100, 'MEXICAN'));
  ok('  the per-piece rate is the secondary Sophomore-Junior rate ($' + (Pricing.customRateCents(100, pk) / 100).toFixed(2) + '/pc)',
    t.indexOf('$' + (Pricing.customRateCents(100, pk) / 100).toFixed(2) + '/pc') !== -1, t.slice(0, 1400));
  ok('  nothing sideways at 390, never "Mexican"', !(await sideways()) && !/Mexican/i.test(t));
  await calcAt([160]);
  await chrome.screenshot('pricecalc-01-stale-route-390');

  eq('he switches to Normal wood', await click('[data-act="calc-wood"][data-v="NORMAL"]'), 'OK'); await wait(450);
  eq('  kept on the shift', await js(`HSFApp.getShift().calcWood`), 'NORMAL');
  eq('  the same 160 pieces in normal wood: ' + dollars(cents(160, 'NORMAL')), await total(), cents(160, 'NORMAL'));
  ok('  "Normal wood · 210 pieces is a Junior"', /Normal wood · 210 pieces is a Junior/.test(await text()));
  await calcAt([210], 'NORMAL');
  eq('  210 normal pieces = $345', await total(), 34500);
  await chrome.screenshot('pricecalc-02-normal-390');
  eq('he switches back to Secondary', await click('[data-act="calc-wood"][data-v="MEXICAN"]'), 'OK'); await wait(450);
  eq('  210 secondary pieces = more than a Junior (the Junior rate)', await total(), cents(210, 'MEXICAN'));
  await calcAt([160], '');
  eq('  an override still replaces the formula', await js(`(function(){ var sh = HSFApp.getShift(); sh.calcOperatorTotal = '300'; HSFApp.saveShift(); HSFApp.render();
    return /Operator override[\\s\\S]{0,40}\\$300\\.00/i.test(document.getElementById('main').innerText); })()`), true);
  await js(`(function(){ HSFApp.getShift().calcOperatorTotal = ''; HSFApp.saveShift(); HSFApp.render(); return 1; })()`);

  console.log('\n== 2. HSF\'s active revision, from the route check, wins with no route ==');
  const REV10 = { rev: 10, packages: { ...NEW, JUNIOR: { ...NEW.JUNIOR, price: 355 } }, woodCounts: WC, woodMatters: true };
  eq('the sync hands the phone rev 10 ($355 Junior)', await js(`HSFApp.setLiveStandards(${J(REV10)})`), true);
  await calcAt([160]);
  eq('  the calculator is on rev 10 from HSF', [await attr('[data-calc-rev]', 'data-calc-rev'), await attr('[data-calc-rev]', 'data-calc-source')], ['10', 'HSF']);
  eq('  160 secondary = $355', await total(), 35500);
  eq('  kept across a reload (Settings)', await js(`JSON.parse(localStorage.getItem('hsf_driver_settings_v1')).liveStandards.rev`), 10);
  eq('  a broken answer is ignored', await js(`HSFApp.setLiveStandards({ rev: 'x', packages: null })`), false);
  eq('back to the 11/9 list (rev 9 from HSF)', await js(`HSFApp.setLiveStandards(${J({ rev: 9, packages: NEW, woodCounts: WC, woodMatters: true })})`), true);
  await calcAt([160]);
  eq('  160 secondary = $345 again', await total(), 34500);
  const st = await js(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`);
  void st;

  console.log('\n== 3. Practice: an old session moves to today\'s list; new practice stops are secondary on it ==');
  /* A practice session opened before 11/9 and never closed: a custom stop with no woodPricing (before wood-practice-1)
     and a Junior stop on the rev-8 list at $295. */
  await boot(`localStorage.setItem('hsf_driver_practice_v1', JSON.stringify({ active: true, scenario: 'customFormula', results: {},
      shift: { stops: [
        { id: 'p1', name: 'Iris Calloway', pkg: 'CUSTOM', status: 'PENDING', amountDue: '', service: 'STACKED',
          std: { rev: 1, packages: ${J(OLD)} } },
        { id: 'p2', name: 'Faye Holt', pkg: 'JUNIOR', status: 'PENDING', amountDue: '295.00', service: 'STACKED', woodType: 'NORMAL',
          woodPricing: ${J(REV8)} } ] } }));`);
  const ps = JSON.parse(await js(`JSON.stringify(HSFApp.getShift().stops.map(function (s) { return { id: s.id, rev: s.woodPricing && s.woodPricing.rev,
    jr: s.woodPricing && s.woodPricing.packages.JUNIOR.price, wood: s.woodType, due: s.amountDue }; }))`));
  eq('the open practice session took today\'s list at start-up; a stop with no wood is secondary, a NORMAL one stays',
    ps, [{ id: 'p1', rev: 9, jr: 345, wood: 'MEXICAN', due: '' }, { id: 'p2', rev: 9, jr: 345, wood: 'NORMAL', due: '345.00' }]);
  await js(`(function(){ location.hash = '#/help'; HSFApp.render(); return 1; })()`); await wait(400);
  eq('Help in Practice has the Order calculator', await click('[data-act="goto-calculator"]'), 'OK'); await wait(400);
  await calcAt([160]);
  eq('  Practice\'s calculator: rev 9, Secondary, $345', [await attr('[data-calc-rev]', 'data-calc-rev'), await attr('[data-wood-choice="calc"]', 'data-wood-lit'), await total()],
    ['9', 'MEXICAN', 34500]);
  ok('  never $295 in Practice', !/\$295/.test(await text()));
  await chrome.screenshot('pricecalc-03-practice-390');
  await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(400);
  await click('[data-act="practice-exit"]'); await wait(600);
  await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(400);
  eq('a new custom practice run starts', await click('[data-act="practice-start"][data-scenario="customFormula"]'), 'OK'); await wait(700);
  const np = JSON.parse(await js(`JSON.stringify((function(){ var s = HSFApp.getShift().stops[0]; return { rev: s.woodPricing.rev, jr: s.woodPricing.packages.JUNIOR.price,
    sec: s.woodPricing.woodCounts.MEXICAN.JUNIOR.count, soph: s.woodPricing.woodCounts.MEXICAN.SOPHOMORE.count, wood: s.woodType }; })())`));
  eq('  its stop: rev 9, Junior $345, secondary 160 / 53, wood SECONDARY', np, { rev: 9, jr: 345, sec: 160, soph: 53, wood: 'MEXICAN' });
  await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(400);
  await click('[data-act="practice-exit"]'); await wait(500);

  console.log('\n== 4. the standards line and the package photos say secondary counts first ==');
  await js(`(function(){ location.hash = '#/resources'; HSFApp.render(); return 1; })()`); await wait(500);
  t = await text();
  ok('package photos: "About 160 secondary (210 normal) pieces" for a Junior, 53 (70) for a Sophomore, exactly 20 for a Freshman',
    /About 160 secondary \(210 normal\) pieces/.test(t) && /About 53 secondary \(70 normal\) pieces/.test(t) && /Exactly 20 pieces/.test(t), t.slice(0, 900));
  ok('  nothing sideways at 390, never "Mexican"', !(await sideways()) && !/Mexican/i.test(t));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
