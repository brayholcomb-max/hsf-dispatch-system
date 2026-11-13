/* WHICH WOOD, IN PRACTICE AND ON THE HELP CUSTOM COUNTER (wood-practice-1, Driver 4.28.1 / hsf-driver-v102).
 *
 * Owner, Fri 2026-10-30, training a new driver: in Practice Mode and in Help's custom counter "there is no way to
 * choose the wood", Secondary wood (bigger pieces) or Normal wood. Both are built on the phone with no server
 * woodPricing, so the real stop's wood steps (wood-early-1, pay-wood-1) never applied. This suite holds, at 390 px:
 *
 *   1. Practice, custom order: after I'm parked, "Which wood are you stacking?" with both choices, "A Junior is about
 *      210 / 160 pieces", the Call hint; after the final count "Which wood did you stack?" pre-selected from the door
 *      answer; the total is the secondary curve (160 pieces = a Junior's price), "Priced at the secondary wood rate."
 *   2. Help, Order calculator: the same two buttons and the Call hint; Secondary lit from the start and the total at once
 *      (price-calc-1, owner 2026-11-13); Secondary makes 160 pieces a Junior's price, Normal prices the same count lower;
 *      the package list follows the wood.
 *   3. Nothing sideways at 390, and never "Mexican" on screen.
 *
 * Screenshots (made-up names) go to tests/browser/artifacts/: woodpractice-01-door-390, woodpractice-02-custom-ask-390,
 * woodpractice-03-calc-default-secondary-390, woodpractice-04-calc-secondary-390.
 *
 *   node tests/browser/wood-practice.browser.mjs */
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
/* The phone's own packages and the built-in secondary counts (sop-data.js), as phoneWoodPricing builds them. */
/* price-change-1 (owner 2026-11-09): $49 / $145 / $345. */
const PK = { FRESHMAN: { count: 20, price: 49 }, SOPHOMORE: { count: 70, price: 145 }, JUNIOR: { count: 210, price: 345 } };
/* wood-160-1 (owner 2026-11-01, rev 7): the secondary Junior is 160 (was 180). */
/* price-calc-1: the phone's built-in secondary Sophomore is 53 (owner 11/6, production revs 8-9). */
const WC = { MEXICAN: { FRESHMAN: { count: 20 }, SOPHOMORE: { count: 53 }, JUNIOR: { count: 160 } } };
const cents = (n, w) => Pricing.customTotalCents(n, Pricing.packagesForWood(PK, WC, w));
const dollars = (c) => '$' + (c / 100).toFixed(2);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const h1 = () => js(`((document.querySelector('#main h1') || {}).textContent || '').trim()`);
const text = async () => String(await js(`((document.getElementById('main') || document.body).innerText || '') + '\\n' + ((document.getElementById('actionbar') || {}).innerText || '')`));
const attr = (sel, a) => js(`(function(){ var e = document.querySelector(${J(sel)}); return e ? e.getAttribute(${J(a)}) : null; })()`);
const sideways = () => js(`document.documentElement.scrollWidth > innerWidth + 1`);
const stop = () => js(`JSON.stringify(HSFApp.getShift().stops[0])`).then((x) => JSON.parse(x));
const choiceOf = (kind) => js(`JSON.stringify((function(){ var c = document.querySelector('[data-wood-choice="${kind}"]'); if (!c) return null;
  return { lit: c.getAttribute('data-wood-lit'), v: Array.prototype.map.call(c.querySelectorAll('[data-v]'), function (b) { return b.getAttribute('data-v'); }),
    pieces: Array.prototype.map.call(c.querySelectorAll('[data-wood-pieces]'), function (e) { return e.textContent; }),
    help: !!document.querySelector('[data-wood-help]') }; })())`).then((x) => JSON.parse(x));

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 3, driverName: 'Ethan Brooks', welcomeSeenFor: 'x' }));
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true, blower: true }, on: '', 'for': '', setup: true }));
    return 1; })()`);
  await chrome.goto(API + '/?wp=' + Date.now() + '#/home'); await wait(1600);
  await js(`(function(){ try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function () { return Promise.resolve(); } } }); } catch (e) {} return 1; })()`);

  console.log('\n== 1. Practice, custom order: the wood at the door and before the total ==');
  await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(600);
  eq('Practice starts the custom order', await click('[data-act="practice-start"][data-scenario="customFormula"]'), 'OK'); await wait(800);
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.enoughWood = true;
    s.flow.step = 'navigate'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(500);
  eq('he taps I\'m parked', await click('#actionbar [data-act="rd-parked"]'), 'OK'); await wait(600);
  eq('  "Which wood are you stacking?" (the real stop\'s page)', await h1(), 'Which wood are you stacking?');
  let c = await choiceOf('door');
  /* price-calc-1 (owner 2026-11-08): a practice stop is secondary wood unless its scenario says normal. */
  eq('  both choices, Secondary pre-selected, what a Junior is in each, the Call hint', c,
    { lit: 'MEXICAN', v: ['NORMAL', 'MEXICAN'], pieces: ['A Junior is about 210 pieces', 'A Junior is about 160 pieces'], help: true });
  let t = await text();
  ok('  "Secondary wood (bigger pieces)", "Not sure which wood?", never "Mexican"', /Secondary wood/.test(t) && /bigger pieces/.test(t) &&
    /Not sure which wood\? Call/.test(t) && !/Mexican/i.test(t), t.slice(0, 500));
  ok('  nothing sideways at 390', !(await sideways()));
  await chrome.screenshot('woodpractice-01-door-390');
  eq('he taps Secondary wood', await click('[data-act="rd-wood-door"][data-v="MEXICAN"]'), 'OK'); await wait(500);
  eq('  then the door', await h1(), 'Walk to the door');
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; s.flow.present = true; ['placement','agenda','moisture'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.agendaSaid = 'YES'; s.flow.step = 'count'; s.flow.countDraft = { 0: '160' }; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(500);
  ok('  the door answer is kept on the practice stop', (await stop()).flow.woodDoor === 'MEXICAN');
  eq('he taps Customer said stop: 160 stacked', await click('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'), 'OK'); await wait(600);
  t = await text();
  ok('  "Which wood did you stack?" before any total, "At the door you said secondary wood."', /Which wood did you stack\?/.test(t) &&
    /At the door you said secondary wood\./.test(t) && !/\$\d/.test(t) && !/Mexican/i.test(t), t.slice(0, 500));
  eq('  the door answer is pre-selected', await attr('[data-act="rd-wood"].btn--primary', 'data-v'), 'MEXICAN');
  await chrome.screenshot('woodpractice-02-custom-ask-390');
  eq('he taps it', await click('[data-act="rd-wood"].btn--primary'), 'OK'); await wait(600);
  let st = await stop();
  eq('  the practice stop is final in secondary wood', [st.flow.customFinal, st.woodType], [true, 'MEXICAN']);
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; ['cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; }); s.flow.photoSent = true;
    s.flow.visual = { 0: 'MATCHES' }; s.flow.step = 'payment'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(600);
  eq('  the total is 160 pieces on the secondary curve (a Junior\'s price)', String(await js(`((document.querySelector('.rd-money') || {}).textContent || '').trim()`)), dollars(cents(160, 'MEXICAN')));
  eq('  "Priced at the secondary wood rate."', String(await js(`((document.querySelector('[data-pay-wood]') || {}).textContent || '')`)), '160 pieces. Priced at the secondary wood rate.');
  await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(400);
  await click('[data-act="practice-exit"]'); await wait(600);

  console.log('\n== 2. Help, Order calculator: Secondary until switched, the total at once (price-calc-1) ==');
  await js(`(function(){ location.hash = '#/help'; HSFApp.render(); return 1; })()`); await wait(500);
  eq('Help has the Order calculator', await click('[data-act="goto-calculator"]'), 'OK'); await wait(500);
  await js(`(function(){ var sh = HSFApp.getShift(); sh.calcLoads = [160]; sh.calcAdj = 0; sh.calcWood = ''; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  ok('  "Which wood are you stacking?" on the counter', /Which wood are you stacking\?/i.test(await text()));
  c = await choiceOf('calc');
  eq('  both choices, Secondary lit before he taps anything, what a Junior is in each, the Call hint', c,
    { lit: 'MEXICAN', v: ['NORMAL', 'MEXICAN'], pieces: ['A Junior is about 210 pieces', 'A Junior is about 160 pieces'], help: true });
  t = await text();
  ok('  the total is there at once, in secondary wood', !/Tap the wood you are stacking to see the total\./.test(t) && /Current total/i.test(t) &&
    t.indexOf(dollars(cents(160, 'MEXICAN'))) !== -1, t.slice(0, 800));
  ok('  nothing sideways at 390, never "Mexican"', !(await sideways()) && !/Mexican/i.test(t));
  await chrome.screenshot('woodpractice-03-calc-default-secondary-390');
  eq('he taps Secondary wood', await click('[data-act="calc-wood"][data-v="MEXICAN"]'), 'OK'); await wait(500);
  eq('  it is kept on the shift', await js(`HSFApp.getShift().calcWood`), 'MEXICAN');
  t = await text();
  ok('  160 secondary pieces = ' + dollars(cents(160, 'MEXICAN')) + ', "Secondary wood · 160 pieces is a Junior"',
    /Current total/i.test(t) && t.indexOf(dollars(cents(160, 'MEXICAN'))) !== -1 && /Secondary wood · 160 pieces is a Junior/i.test(t), t.slice(-1500));
  ok('  the package list follows the wood (Sophomore 53, Junior 160)', /Current package pricing · Secondary wood/i.test(t) && /53 pieces/.test(t) && /160 pieces/.test(t));
  eq('  Secondary is the lit choice now', await attr('[data-wood-choice="calc"]', 'data-wood-lit'), 'MEXICAN');
  await chrome.screenshot('woodpractice-04-calc-secondary-390');
  eq('he taps Normal wood', await click('[data-act="calc-wood"][data-v="NORMAL"]'), 'OK'); await wait(500);
  t = await text();
  ok('  the same 160 pieces in normal wood = ' + dollars(cents(160, 'NORMAL')) + ', less than a Junior', cents(160, 'NORMAL') < cents(160, 'MEXICAN') &&
    t.indexOf(dollars(cents(160, 'NORMAL'))) !== -1 && /Normal wood · 210 pieces is a Junior/i.test(t), t.slice(-1500));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
