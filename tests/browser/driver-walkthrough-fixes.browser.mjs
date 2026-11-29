/* THE DRIVER APP, FIXED FROM THE OWNER'S WALKTHROUGH (driver-walkthrough-fixes-1, Driver 4.26.0 / v88, 2026-10-22).
 *
 * The screen-by-screen walkthrough of production (4ec728cc) found, on the Driver app:
 *   1  Finish the day was the old 3,400 px screen: 19 buttons, "Completion photos uploaded" nobody could do, the
 *      Outbox nag. Now one task per page (owner 2026-10-22): where are you; the cash (exact amounts, the total, the
 *      Venmo/Zelle list, "Text Mr. Ashcroft to drop off the cash"); the gear (returned / kept / missing); the official end time
 *      (from his last event, editable with a reason); done. The summary and timing log are folded away.
 *   2  Three load counters; LOAD READY took 5,251 of 221; load 1 named customer 2 by address only. Now one counter
 *      design, every customer by name, and "Are you sure? Target is N" over about 120%, never COUNT REACHED.
 *   3  Cash could be recorded with no amount and practice still scored it. Now "I have the $X" (or the amount) is
 *      required, and practice counts a missing amount as a miss.
 *   8  No first run: a dead "Get today's route", "Run today without a route" on day one, the leaf blower in YOU BRING,
 *      "CORE PRACTICE (REQUIRED)". Now Start here (Add to Home Screen, then PRACTICE), "No route yet. It'll be here
 *      the night before.", neutral practice words, no training gate.
 *   9  The referral text opened Messages at the door. Now the door records Yes/No (and who), and the text is offered
 *      after pulling away, with the thank-you.
 *   10 What a step needs is visible without scrolling; a grey button says why under it; the step total never moves.
 *   small: GO at the barn opens the next stop; My truck has its title first and every truck; Home keeps the next
 *      route after Finish the day.
 *
 * Every check runs at 390 x 844, and the screens a driver reads under pressure again at 200% (page zoom 2).
 * Screenshots go to HSF_SHOTS (the owner's folder) as after-NN-*.png.
 *
 *   API=http://127.0.0.1:8818 HSF_CHROME_PREFIX=hsf-drvfix- node tests/browser/driver-walkthrough-fixes.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { approvePhone } from './_approve-phone.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { mkdirSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch(SHOTS);
const js = (src) => chrome.eval(src);
/* barn-checkin-1 (Driver 4.46.0) asks "I'm at the barn" first on the route's own morning. This suite is about what comes
   after it, so the phone holds his check-in for that day, as it does once he has tapped it (barn-checkin.browser covers
   the tap itself). move-stop-1 gate: this suite still expected Start today first. */
const checkedIn = (day) => chrome.eval(`(function(){ var st = null; try { st = HSF.shared.status(); } catch (e) { st = null; }
  var id = (st && st.driver && st.driver.id) || (JSON.parse(localStorage.getItem('hsfDriverIdentity_v1') || 'null') || {}).id || null;
  var d = ${JSON.stringify(day || '')} || (window.HSFApp && HSFApp.routeShape && (HSFApp.routeShape().routeDate || HSFApp.routeShape().route_date)) || '';
  if (!d) return 'NO_DAY';
  var s = JSON.parse(localStorage.getItem('hsfBarnCheckin_v1') || 'null') || { days: {}, outbox: [] }; s.days = s.days || {};
  s.days[d] = { driver: id, route_id: null, at: new Date().toISOString(), verdict: 'ON_SITE', synced: true };
  localStorage.setItem('hsfBarnCheckin_v1', JSON.stringify(s)); if (window.HSFApp) HSFApp.render(); return 1; })()`);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: false })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
/* What a driver sees: the h1, the visible red buttons (enabled or not), the grey-button reasons, and every word. */
const screen = async () => JSON.parse(await js(`JSON.stringify((function(){
  var bar = document.getElementById('actionbar');
  var vis = function (b) { return b.offsetParent !== null && !b.closest('details:not([open])'); };
  var mains = Array.prototype.filter.call(document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary'), vis);
  return { hash: location.hash, h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
    main: mains.map(function (b) { return { label: b.innerText.replace(/\\s+/g, ' ').trim(), off: !!b.disabled, act: b.getAttribute('data-act') }; }),
    why: Array.prototype.map.call(document.querySelectorAll('#actionbar .rd-why'), function (p) { return p.textContent.trim(); }),
    buttons: Array.prototype.filter.call(document.querySelectorAll('#main button, #main a.btn, #actionbar button, #actionbar a.btn'), vis).length,
    text: ((document.getElementById('main') || {}).innerText || '') + '\\n' + ((bar && !bar.hidden && bar.innerText) || ''),
    height: document.documentElement.scrollHeight }; })())`));
const mainLabel = (s) => (s.main[s.main.length - 1] || {}).label || '';
/* The element is on the first screen: its bottom above the bottom bar's top, no scrolling. */
const inSight = (sel) => js(`(function(){ window.scrollTo(0, 0); var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING';
  var r = e.getBoundingClientRect(), bar = document.getElementById('actionbar');
  var limit = bar && !bar.hidden ? bar.getBoundingClientRect().top : window.innerHeight;
  return r.top >= 0 && r.bottom <= limit + 1 ? 'YES' : 'NO ' + Math.round(r.bottom) + ' > ' + Math.round(limit); })()`);
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 2`);
const zoom = (z) => js(`(function(){ document.documentElement.style.zoom = ${J(z ? String(z) : '')}; return 1; })()`);
/* At 200% (page zoom 2, the same 390 px phone): no sideways scroll, and the main button is whole and on screen. */
const at200 = async (label) => {
  /* A toast is fixed and sized in vw, which page zoom doubles; it is gone in a few seconds, so it is not measured. */
  await js(`(function(){ var t = document.getElementById('toast'); if (t) t.hidden = true; return 1; })()`);
  await zoom(2); await wait(500);
  const r = JSON.parse(await js(`JSON.stringify((function(){
    var d = document.documentElement, b = document.querySelector('#actionbar .rd-main, #actionbar .btn--primary');
    var rb = b ? b.getBoundingClientRect() : null;
    var wide = Array.prototype.filter.call(document.querySelectorAll('body *'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > window.innerWidth + 2; })
      .slice(0, 4).map(function (e) { return (e.className || e.tagName) + ':' + Math.round(e.getBoundingClientRect().right); });
    var texts = [];
    var tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (tw.nextNode() && texts.length < 4) { var rg = document.createRange(); rg.selectNodeContents(tw.currentNode); var rr = rg.getBoundingClientRect();
      if (rr.width > 0 && rr.right > window.innerWidth + 2) texts.push(tw.currentNode.textContent.trim().slice(0, 30) + ':' + Math.round(rr.right) + '<' + (tw.currentNode.parentNode.className || tw.currentNode.parentNode.tagName)); }
    return { side: d.scrollWidth > d.clientWidth + 2, wide: wide, texts: texts, sw: d.scrollWidth, cw: d.clientWidth, main: !!b, whole: !!rb && rb.left >= -1 && rb.right <= window.innerWidth + 1 && rb.bottom <= window.innerHeight + 1,
      why: Array.prototype.map.call(document.querySelectorAll('#actionbar .rd-why'), function (p) { var x = p.getBoundingClientRect(); return x.bottom <= window.innerHeight + 1 && x.height > 0; }) }; })())`));
  /* The Driver's CSS is in px (dp1-driver-taps notes it), so 200% is page zoom here: 390 px behaves like 195. The main
     button and the reason under it must be whole and on screen; a sideways scroll at that width is reported, and
     asserted at the real 390 px width. */
  ok(label + ' at 200%: the main button is whole and on screen', !r.main || r.whole, r);
  if (r.side) console.log('INFO ' + label + ' at 200% page zoom scrolls sideways (' + r.sw + ' > ' + r.cw + '): ' + JSON.stringify(r.texts.concat(r.wide)));
  if (r.why.length) ok(label + ' at 200%: the reason under the grey button is on screen', r.why.every(Boolean), r);
  await zoom(''); await wait(300);
  ok(label + ' at 390 px: nothing scrolls sideways', !(await sideways()));
};
let shot = 0;
const snap = async (name) => { shot++; await chrome.screenshot('after-' + String(shot).padStart(2, '0') + '-' + name); };
const SPY = `(function(){
  window.__sms = []; window.__clip = [];
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__clip.push(t); return Promise.resolve(); } } }); } catch (e) {}
  var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
  try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); },
    set: function (v) { var s = String(v); if (s.indexOf('sms:') === 0) { window.__sms.push(s); return; } hs.set.call(loc, s); } }); } catch (e) {}
  return 1; })()`;

try {
  await chrome.setViewport(390, 844);
  const [DAY1, DAY2] = (await emptyDays(async (p) => (await api(p)).data, { seed: 22101, count: 2 })).sort();

  /* ======================================================================================================
     8. FIRST RUN: Start here, then a Home with no dead button
     ====================================================================================================== */
  console.log('\n== 8. a new driver: Start here ==');
  const NEW = 'Owen Zzfirstrun ' + tail;
  const nd = await api('/api/operator/drivers', { body: { display_name: NEW, phone: '(555) 044-' + tail, training_status: 'READY', driver_tier: 1 } });
  const newId = nd.data && nd.data.driver_id;
  ok('a new driver is on the roster', !!newId, nd.data);
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(3500);
  eq('  he taps his name', await click('[data-act="shared-pick-name"][data-driver="' + newId + '"]'), 'OK');
  ok('  and the Operator approves the phone (security-1)', await approvePhone(api, newId));
  let s = null;
  for (let i = 0; i < 40; i++) { await wait(500); s = await screen(); if (s.hash === '#/welcome') break; }
  eq('  and lands on Start here, not an empty Home', s.hash, '#/welcome');
  eq('  welcomed by his first name', s.h1, 'Welcome, Owen.');
  ok('  first: put HSF on the Home Screen, the iPhone steps (Share, Add to Home Screen, Add)',
    /Put HSF on your Home Screen/.test(s.text) && /Share/.test(s.text) && /Add to Home Screen/.test(s.text) && /Alerts only work from there/.test(s.text), s.text.slice(0, 600));
  eq('  then ONE big red button: PRACTICE', s.main.map((m) => m.label + (m.off ? ' (off)' : '')), ['PRACTICE']);
  eq('  the steps and PRACTICE are on the first screen', await inSight('[data-install-steps]'), 'YES');
  ok('  no sideways scroll', !(await sideways()));
  await snap('08-start-here');
  await at200('Start here');
  eq('  "Later"', await click('#actionbar [data-act="welcome-done"]'), 'OK'); await wait(900);
  s = await screen();
  eq('  Home with no route says so plainly', s.h1, 'No route yet.');
  ok('  "It’ll be here the night before."', /It’ll be here the night before\./.test(s.text), s.text.slice(0, 300));
  eq('  no red button on it (nothing dead to tap)', s.main.length, 0);
  ok('  never "Get today’s route" as a dead button', !/Get today’s route/.test(s.text));
  ok('  and no "Run today without a route" on a new driver\'s first screen', !(await js(`!!document.querySelector('[data-act="manual-mode"]')`)) && !/Run today without a route/.test(s.text));
  ok('  what he can do meanwhile: Practice a stop, Days I can work', !!(await js(`document.querySelector('#actionbar [data-act="goto-practice"]') && document.querySelector('#actionbar [data-act="goto-availability"]')`)));
  await snap('03-home-no-route');
  await at200('Home, no route');
  await chrome.goto(API + '/?again=' + stamp + '#/home'); await wait(2200);
  ok('  Start here is shown once: a reopen goes Home', (await screen()).hash === '#/home');
  await render('#/help'); await wait(500);
  ok('  "Run today without a route" lives on Help, as an owner path', /Run today without a route/.test((await screen()).text));

  console.log('\n== 8. Practice: no training gate, no leaf blower ==');
  await render('#/practice'); await wait(800);
  s = await screen();
  ok('  never "CORE PRACTICE (REQUIRED)", never "required"', !/CORE PRACTICE/i.test(s.text) && !/required/i.test(s.text), s.text.slice(0, 900));
  ok('  neutral words instead: Start with these', /Start with these/i.test(s.text));
  /* release-m-2 (owner 2026-10-24): the blower or broom is back in YOU BRING, on the same level. */
  ok('  YOU BRING says the wheelbarrow, the strap and the blower or broom', /your own wheelbarrow, your own tie-down strap and your own leaf blower or broom\./.test(s.text), s.text.slice(0, 500));
  ok('  and no equals sign as a word', !/strap = you/.test(s.text));
  ok('  the practice banner has no em dash', !/—/.test(await js(`document.getElementById('practicebar').textContent`)));
  await snap('05-practice-menu');

  /* ======================================================================================================
     3, 9, 10. A practice stop, walked through the real controls
     ====================================================================================================== */
  console.log('\n== 10. a practice stop: the step total never moves ==');
  await js(`(function(){ localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true, blower: true }, on: '', 'for': '', setup: true })); return 1; })()`);
  await render('#/practice'); await wait(500);
  await js(SPY);
  eq('  the typical delivery starts', await click('[data-act="practice-start"][data-scenario="typical"]'), 'OK'); await wait(800);
  const labels = [];
  const label = async () => { const l = await js(`(document.querySelector('[data-step-label]') || {}).getAttribute ? document.querySelector('[data-step-label]').getAttribute('data-step-label') : ''`); if (l) labels.push(l); return l; };
  await label();
  await click('#actionbar [data-act="rd-eta-text"]'); await wait(500);
  await click('#actionbar [data-act="start-driving"]'); await wait(800);
  await label();
  s = await screen();
  ok('  Drive there: "I’m parked" is grey', s.main.some((m) => m.act === 'rd-parked' && m.off), s.main);
  eq('  and says why, in one line under it', s.why, ['Tick “I have enough wood for Sam” first.']);
  eq('  the tick it waits for is on the first screen', await inSight('[data-key="enoughWood"]'), 'YES');
  await snap('15-drive-there-why');
  await at200('Drive there');
  await click('[data-key="enoughWood"]'); await wait(400);
  eq('  ticked: I’m parked', await click('#actionbar [data-act="rd-parked"]'), 'OK'); await wait(700);
  await label();
  /* wood-practice-1 (owner 2026-10-30): Practice asks the wood after I'm parked, like a real stop. */
  eq('  then: Which wood are you stacking?', (await screen()).h1, 'Which wood are you stacking?');
  await click('[data-act="rd-wood-door"].btn--primary'); await wait(600);
  await label();
  await click('#actionbar [data-act="flow-present"][data-v="yes"]'); await wait(600);
  await label();
  s = await screen();
  /* Owner round 2: the agenda is one question, "Did you say it?" (the statement was on the door page). */
  ok('  the agenda: one question, Yes / No', s.h1 === 'Did you say it?' && mainLabel(s) === 'Yes', s);
  await click('#actionbar [data-act="agenda-said"][data-v="yes"]'); await wait(600); await label();
  await click('#actionbar [data-act="rd-moisture"][data-v="tested"]'); await wait(600); await label();
  await click('#actionbar [data-act="rd-placement"]'); await wait(600); await label();
  s = await screen();
  ok('  the count: "0 stacked" grey with "Count what you stack first."', mainLabel(s) === '0 stacked' && s.why[0] === 'Count what you stack first.', s);
  ok('  the counter is the one design: minus, the number, plus, and This wheelbarrow / Add', !!(await js(`!!document.querySelector('.rd-counter [data-act="rd-count-adj"][data-n="-1"]') && !!document.querySelector('.rd-counter input') && !!document.querySelector('.rd-load [data-act="rd-count-load"]')`)));
  await js(`(function(){ var i = document.querySelector('.rd-load input'); i.value = '35'; return 1; })()`);
  await click('.rd-load [data-act="rd-count-load"]'); await wait(400);
  /* price-calc-1: the pre-selected wood is SECONDARY now (owner 11/8), and a secondary Sophomore is 53 pieces. */
  await js(`(function(){ var i = document.querySelector('.rd-load input'); i.value = '18'; return 1; })()`);
  await click('.rd-load [data-act="rd-count-load"]'); await wait(400);
  await click('#actionbar [data-act="rd-count-done"]'); await wait(600); await label();
  await click('#actionbar [data-act="visual-set"][data-v="MATCHES"]'); await wait(600); await label();
  s = await screen();
  ok('  the photo page: grey with "Tick “I cleaned up” first."', s.why[0] === 'Tick “I cleaned up” first.', s.why);
  await click('[data-key="cleanup"]'); await wait(400);
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; s.flow.checks.photo = true; s.flow.photoSent = true; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  await click('#actionbar [data-act="step-next"]'); await wait(600); await label();
  await click('#actionbar [data-act="rd-shown"]'); await wait(600); await label();

  console.log('\n== 3. cash needs the amount ==');
  s = await screen();
  ok('  payment: grey "Next" with "Pick how Sam paid."', mainLabel(s) === 'Next' && s.why[0] === 'Pick how Sam paid.', s);
  /* Zelle first: its code is up at once (owner round 2); after "Paid, continue" the page shows one line with Change. */
  await click('[data-act="pay-method"][data-v="ZELLE"]'); await wait(500);
  ok('  Zelle picked: the code is up at once, full screen', await js(`!!document.querySelector('[data-pay-code="ZELLE"]')`));
  await click('[data-act="pay-code-paid"]'); await wait(500);
  s = await screen();
  ok('  Paid, continue: the five choices fold to one line with Change', !!(await js(`!!document.querySelector('[data-pay-chosen="ZELLE"] [data-act="pay-method-change"]')`)) &&
    (await js(`document.querySelectorAll('[data-act="pay-method"]').length`)) === 0);
  eq('  the recipient tick is on the first screen, ticked by Paid, continue', [await inSight('[data-act="zelle-confirm"]'), await js(`HSFApp.getShift().stops[0].result.zelleNameConfirmed`)], ['YES', true]);
  await snap('29-zelle-needs-in-sight');
  await click('[data-act="pay-method-change"]'); await wait(400);
  eq('  Change takes back what Paid, continue filled in (the amount, the recipient tick)',
    await js(`(function(){ var r = HSFApp.getShift().stops[0].result; return [r.amountCollected || '', !!r.zelleNameConfirmed]; })()`), ['', false]);
  await click('[data-act="pay-method"][data-v="CASH"]'); await wait(500);
  s = await screen();
  const due = await js(`HSFApp.getShift().stops[0].amountDue`);
  ok('  cash with no amount: "Paid in cash" is grey', mainLabel(s) === 'Paid in cash' && s.main[s.main.length - 1].off, s.main);
  eq('  and says why', s.why, ['Tap “I have the $' + due + '” first, or type the amount.']);
  eq('  "I have the $' + due + '" is on the first screen', await inSight('[data-pay-exact] [data-act="rd-pay-exact"]'), 'YES');
  eq('  a forced tap does not get past it', await js(`(function(){ var b = document.querySelector('#actionbar [data-act="step-next"]'); b.removeAttribute('disabled'); b.click(); return HSFApp.getShift().stops[0].flow.step; })()`), 'payment');
  await snap('30-cash-needs-amount');
  await at200('Cash payment');
  await click('[data-act="rd-pay-exact"]'); await wait(500);
  s = await screen();
  ok('  "I have the $' + due + '": Paid in cash is red', mainLabel(s) === 'Paid in cash' && !s.main[s.main.length - 1].off, s.main);
  eq('  the amount is recorded', await js(`HSFApp.getShift().stops[0].result.amountCollected`), due);
  await click('#actionbar [data-act="step-next"]'); await wait(600); await label();

  console.log('\n== 9. the referral: the answer at the door, the text after pulling away ==');
  await click('#actionbar [data-act="rd-review"][data-v="asked"]'); await wait(500);
  const reviewLabel = await label();
  /* They scanned the code: a reviewer, so the referral question comes (owner round 2: only reviewers). */
  await click('[data-act="review-agreed"][data-v="scanned"]'); await wait(500);
  s = await screen();
  eq('  after the review, the referral question', s.h1, 'Ask Sam to refer friends');
  eq('  inside the review step (the same step number)', await label(), reviewLabel);
  ok('  Yes / No, and who they named (optional)', /Yes/.test(mainLabel(s)) && !!(await js(`!!document.querySelector('input[data-bind$=".flow.referralWho"]') && !!document.querySelector('#actionbar [data-act="rd-referral"][data-v="no"]')`)));
  ok('  no referral text and no Text button at the door', !(await js(`!!document.querySelector('[data-act="rd-referral-text"], textarea[data-bind$=".flow.referralText"]')`)));
  await snap('33-referral-at-door');
  await js(`(function(){ var i = document.querySelector('input[data-bind$=".flow.referralWho"]'); i.value = 'His neighbor Pat'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  const smsBefore = await js(`window.__sms.length`), clipBefore = await js(`window.__clip.length`);
  eq('  Yes', await click('#actionbar [data-act="rd-referral"][data-v="yes"]'), 'OK'); await wait(600);
  ok('  saying yes opens and copies nothing at the door', (await js(`window.__sms.length`)) === smsBefore && (await js(`window.__clip.length`)) === clipBefore);
  const st1 = JSON.parse(await js(`JSON.stringify(HSFApp.getShift().stops[0].flow)`));
  eq('  the answer and who are kept', [st1.referralAnswer, st1.referralWho], ['YES', 'His neighbor Pat']);
  s = await screen();
  eq('  the next page is Pull away first', s.h1, 'Pull away first');
  await label();
  await click('#actionbar [data-act="flow-pulledaway"]'); await wait(600); await label();
  s = await screen();
  ok('  after pulling away: the thank-you AND our contact information to text', /Text Sam thank you/.test(s.h1) && !!(await js(`!!document.querySelector('[data-referral-text] textarea[data-bind$=".flow.referralText"]')`)), s.text.slice(0, 700));
  ok('  the note is HSF\'s contact information, nothing about the driver', /Here’s our contact information|Here's our contact information/.test(await js(`document.querySelector('textarea[data-bind$=".flow.referralText"]').value`)));
  await snap('34-referral-after-pull-away');
  /* Owner round 2: no review, no referral text. */
  const reviewedNoText = await js(`(function(){ var s = HSFApp.getShift().stops[0]; var d = s.result.reviewDetail; s.result.reviewDetail = 'NEEDS_LINK'; HSFApp.render();
    var none = !document.querySelector('[data-referral-text]'); s.result.reviewDetail = d; HSFApp.saveShift(); HSFApp.render(); return none; })()`);
  ok('  a customer who has not reviewed gets no referral text, even after a yes', reviewedNoText === true);
  await click('[data-act="rd-referral-text"]'); await wait(400);
  await click('[data-key="referralSent"]'); await wait(400);
  eq('  "I sent our information" records it', await js(`HSFApp.getShift().stops[0].flow.referralAnswer`), 'SENT');
  await click('#actionbar [data-act="rd-thanks-text"]'); await wait(300);
  await click('[data-key="thankYouSent"]'); await wait(300);
  eq('  Finish the stop', await click('#actionbar [data-act="finish-stop"]'), 'OK'); await wait(900);
  const totals = [...new Set(labels.map((l) => l.split('/')[1]))];
  eq('  every page said the same total (' + labels.join(' ') + ')', totals.length, 1);
  s = await screen();
  ok('  the score: every step done', /^(\d+) of \1$/.test(s.h1), s.h1);
  ok('  and it counts the cash amount', /Payment recorded as CASH, with the amount you have/.test(s.text), s.text.slice(0, 900));

  console.log('\n== 3. practice: a cash payment with no amount cannot finish, and would be a miss ==');
  await click('#actionbar [data-act="practice-again"]'); await wait(800);
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; var f = s.flow;
    f.mapsArrival = '10:00'; f.etaTextSent = true; f.etaTextOpenedAt = Date.now(); f.startedDriving = true; f.parked = true; f.cardReviewed = true; f.enoughWood = true;
    f.present = true; ['agenda','moisture','placement','delivered','neat','cleanup','photo','shown'].forEach(function (k) { f.checks[k] = true; });
    f.loads[0] = [70]; f.visual = ['MATCHES']; f.photoSent = true; f.pulledAway = true; f.thankYouSent = true;
    s.result.payMethod = 'CASH'; s.result.amountCollected = ''; s.result.reviewOutcome = 'NOT ASKED'; s.result.issue = 'practice';
    f.step = 'complete'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(500);
  await click('#actionbar [data-act="finish-stop"]'); await wait(700);
  const after = JSON.parse(await js(`JSON.stringify({ hash: location.hash, step: HSFApp.getShift().stops[0].flow.step, status: HSFApp.getShift().stops[0].status })`));
  eq('  FINISH THE STOP refuses cash with no amount and goes back to the payment', [after.step, after.status], ['payment', 'PENDING']);
  /* Leave Practice the driver's way (the menu's Exit), so the real day below is not a practice shift. */
  await render('#/practice'); await wait(500);
  eq('  Exit Practice Mode', await click('[data-act="practice-exit"]'), 'OK'); await wait(600);

  /* ======================================================================================================
     2, small, 1. A real two-load day, then Finish the day, then the next route
     ====================================================================================================== */
  console.log('\n== a real two-load day ==');
  const DRIVER = 'Jake Zzwalk ' + tail;
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 045-' + tail, training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2, year: '2016', make: 'Nissan', model: 'Frontier', evidence_note: 'Walkthrough fixture. Not a real measurement.' } });
  const sendDay = async (date, n, key) => {
    await api('/api/operator/availability', { body: { date, driver_id: driverId, response: 'YES', requested_start: '09:00' } });
    const names = [];
    for (let i = 0; i < n; i++) {
      const name = ['Rebecca', 'Dan', 'Margaret'][i] + ' Zzwalk' + key + tail;
      const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'wkf-' + key + i + stamp, customer_name: name,
        phone: '(555) 04' + (6 + i) + '-' + tail, address: (7 + i) + ' Invented Walk Ct, Ball Ground, GA 30107', service: 'STACKED', requested_date: date,
        expected_home: 'YES', payment_preference: 'CASH', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
      await api('/api/operator/assign', { body: { order_id: r.data && r.data.order_id, driver_id: driverId, date } });
      names.push(name);
    }
    const offered = await api('/api/operator/plan?date=' + date);
    const sent = await api('/api/operator/plan', { body: { date, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'wkf-' + key + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
    ok('  the ' + key + ' day (' + date + ') is sent', sent.status === 200, sent.data);
    return names;
  };
  const names1 = await sendDay(DAY1, 3, 'a');
  await sendDay(DAY2, 1, 'b');

  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(driverId)}, name: ${J(DRIVER)} })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2500);
  await setToday(DAY1);
  await syncNow(); await checkedIn(DAY1);
  eq('  the phone holds the three stops of ' + DAY1, await js(`HSFApp.getShift().stops.length`), 3);
  eq('  in two loads', await js(`HSFApp.routeShape().loadCount`), 2);
  await render('#/start'); await wait(1000);
  const startTicks = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main [data-gear="barn"] .rd-tick'), function (b) { return b.getAttribute('data-key'); }))`));
  s = await screen();
  ok('  Start today: the grey button names its action and says why under it', mainLabel(s) === 'Load the truck' && s.main[s.main.length - 1].off && /Tick all 4 first/.test(s.why[0] || ''), s);
  for (const k of startTicks) { await click('#main [data-gear="barn"] .rd-tick[data-key="' + k + '"]'); await wait(900); }
  eq('  Load the truck', await click('#actionbar [data-act="start-route-now"]'), 'OK'); await wait(1500);
  /* wood-at-barn-1: every load first asks which wood is on the truck (the approved wood lit). */
  eq('  which wood is on the truck: the approved one', await click('[data-act="load-wood"].btn--primary'), 'OK'); await wait(1000);

  console.log('\n== 2. load 1: every customer by name, one instruction ==');
  s = await screen();
  ok('  the load 1 screen', /#\/load\/1/.test(s.hash), s.hash);
  const load1Names = JSON.parse(await js(`JSON.stringify(HSFApp.getShift().stops.filter(function (x) { return (x.loadIndex || x.load || 1) === 1 || true; }).map(function (x) { return x.name; }))`));
  const load1 = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main ul.list > li.card h3'), function (h) { return h.textContent.trim(); }))`));
  ok('  every customer on load 1 is named (' + load1.join(' | ') + ')', load1.length >= 1 && load1.every((h) => names1.some((n) => h.indexOf(n) !== -1)), { load1, load1Names });
  ok('  NO COUNT. FILL THE TRUCK., with the pieces as what the customers need', /NO COUNT\. FILL THE TRUCK\./.test(s.text) && /need about \d+ pieces, so a full truck is enough/.test(s.text), s.text.slice(0, 600));
  ok('  no separate "Pieces to load" beside it, no "NOT ROAD ORDER"', !/Pieces to load/.test(s.text) && !/NOT ROAD ORDER/.test(s.text));
  ok('  no "customer(s)"', !/customer\(s\)/.test(s.text));
  await snap('47-load-1-names');
  eq('  LOAD READY', await click('#actionbar [data-act="load-confirm"]'), 'OK'); await wait(900);
  s = await screen();
  eq('  then one way on: GO (no "Back to the route" beside it)', [mainLabel(s), await js(`!!document.querySelector('#main [data-act="goto-stops"]')`)], ['GO', false]);
  ok('  "Anything spare" has no em dash', !/—/.test(s.text));

  console.log('\n== small: GO at the barn opens the next stop ==');
  const first = await js(`(function(){ var n = HSFApp.getShift().stops.filter(function (x) { return x.status === 'PENDING'; })[0]; return n ? n.id : ''; })()`);
  eq('  GO', await click('#actionbar [data-act="load-left-barn"]'), 'OK');
  for (let i = 0; i < 12; i++) { await wait(500); if ((await js(`location.hash`)) !== '#/load/1') break; }
  s = await screen();
  eq('  lands on the next stop, not the stop list', s.hash, '#/stop/' + first);
  ok('  on its arrival-time text', /your arrival time$/.test(s.h1), s.h1);
  await snap('49-go-lands-on-next-stop');

  /* FIXTURE: a stop's pages are other suites' subject. Each is settled through the real FINISH THE STOP (so the server
     records the payment and COMPLETE, and counts the stop as done), from its last page. */
  const settle = async (id, method) => {
    await js(`(function(){ var x = HSFApp.stopById(${J(id)}); var f = x.flow; f.mapsArrival = '10:00'; f.etaTextSent = true; f.startedDriving = true;
      f.parked = true; f.cardReviewed = true; f.enoughWood = true; f.present = true; f.serviceStartedAt = f.serviceStartedAt || Date.now() - 1800000;
      ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { f.checks[k] = true; });
      f.loads[0] = f.loads[0] && f.loads[0].length ? f.loads[0] : [210]; f.visual = ['MATCHES']; f.photoSent = true; f.pulledAway = true; f.thankYouSent = true;
      x.result.payMethod = ${J(method)}; x.result.amountCollected = x.amountDue; if (${J(method)} === 'VENMO') x.result.payerName = 'D Zzwalk';
      x.result.reviewOutcome = 'ALREADY REVIEWED'; f.step = 'complete'; HSFApp.saveShift(); location.hash = '#/stop/' + x.id; HSFApp.render(); return 1; })()`);
    await wait(500);
    eq('  fixture: the stop is finished the real way', await click('#actionbar [data-act="finish-stop"]'), 'OK');
    await wait(1200);
  };
  const load1Ids = JSON.parse(await js(`JSON.stringify(HSFApp.getShift().stops.filter(function (x) { return (x.loadIndex || 1) === 1; }).map(function (x) { return x.id; }))`));
  const ids = JSON.parse(await js(`JSON.stringify(HSFApp.getShift().stops.map(function (x) { return x.id; }))`));
  await settle(ids[0], 'CASH');
  await settle(ids[1], 'VENMO');
  await render('#/home'); await wait(700);
  s = await screen();
  ok('  Home between loads: "Load the truck" (it opens the load screen, it does not claim loaded)', mainLabel(s) === 'Load the truck', s.main);
  await click('#actionbar [data-act="goto-load"]'); await wait(1000);
  eq('  load 2 asks the wood too', await click('[data-act="load-wood"].btn--primary'), 'OK'); await wait(1000);

  console.log('\n== 2. load 2: the one counter, and a count far over the target ==');
  s = await screen();
  ok('  the load 2 screen', /#\/load\/2/.test(s.hash), s.hash);
  const counter = JSON.parse(await js(`JSON.stringify({
    one: !!document.querySelector('.rd-counter[data-counter-scope="barn"] [data-act="load-adj"][data-n="-1"]') && !!document.querySelector('.rd-counter[data-counter-scope="barn"] [data-act="load-adj"][data-n="1"]'),
    input: !!document.querySelector('.rd-counter[data-counter-scope="barn"] input[data-countset]'),
    barrow: !!document.querySelector('.rd-load [data-act="load-add"][data-scope="barn"]'),
    old: /ADD TO TOTAL|SET TOTAL|\\+10|\\+5/.test(document.getElementById('main').innerText) })`));
  ok('  the barn count is the same design as a stop count: minus, the number, plus, This wheelbarrow / Add', counter.one && counter.input && counter.barrow, counter);
  ok('  no +1 / +5 / +10, no ADD TO TOTAL, no SET TOTAL', !counter.old, counter);
  const target = Number(await js(`(function(){ var m = document.querySelector('[data-of]'); return m ? m.textContent.replace(/^.* of /, '') : 0; })()`));
  ok('  "0 of <target>" under it', target > 0, target);
  await snap('63-load-2-one-counter');
  await js(`(function(){ var i = document.querySelector('.rd-counter[data-counter-scope="barn"] input'); i.value = '5251'; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await wait(700);
  s = await screen();
  ok('  5251 of ' + target + ' is never COUNT REACHED', !/COUNT REACHED/.test(s.text) && (await js(`(document.querySelector('[data-count-state]') || {}).getAttribute ? document.querySelector('[data-count-state]').getAttribute('data-count-state') : ''`)) === 'over', s.text.slice(0, 600));
  ok('  it says to check the count', /far over the target\. Check the count\./.test(s.text));
  eq('  LOAD READY says the count', mainLabel(s), 'LOAD READY (5251 of ' + target + ')');
  await click('#actionbar [data-act="load-confirm"]'); await wait(600);
  const modal = await js(`(function(){ var b = document.getElementById('modalBackdrop'); return b && !b.hidden ? document.getElementById('modalTitle').textContent : ''; })()`);
  eq('  LOAD READY asks first', modal, 'Are you sure? Target is ' + target);
  await snap('64-are-you-sure');
  await click('[data-modal="cancel"]'); await wait(500);
  eq('  "Fix the count": the load is not ready', await js(`!!(HSFApp.getShift().loads['2'] || {}).confirmedAt`), false);
  await js(`(function(){ var i = document.querySelector('.rd-counter[data-counter-scope="barn"] input'); i.value = '${target + 9}'; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await wait(700);
  s = await screen();
  ok('  a true count just over the target: COUNT REACHED', /COUNT REACHED\. LOAD READY\./.test(s.text));
  await at200('Load 2');
  await click('#actionbar [data-act="load-confirm"]'); await wait(800);
  eq('  LOAD READY without a question', await js(`(function(){ var b = document.getElementById('modalBackdrop'); return !!(b && !b.hidden); })()`), false);
  eq('  the count is what he counted', await js(`(HSFApp.getShift().loads['2'] || {}).countedPieces`), target + 9);
  await click('#actionbar [data-act="load-left-barn"]'); await wait(1500);
  const lastId = await js(`HSFApp.getShift().stops[HSFApp.getShift().stops.length - 1].id`);
  eq('  GO on load 2 opens its stop too', await js(`location.hash`), '#/stop/' + lastId);
  await settle(lastId, 'CASH');
  await wait(2500);
  const cashSum = await js(`(function(){ var c = 0; HSFApp.getShift().stops.forEach(function (x) { if (x.result.payMethod === 'CASH') c += Math.round(parseFloat(x.result.amountCollected) * 100); }); return (c / 100).toFixed(2); })()`);

  console.log('\n== 1. Finish the day: one task per page (owner 2026-10-22) ==');
  await js(SPY);
  await render('#/endroute'); await wait(1500);
  s = await screen();
  eq('  page 1 of 4: Where are you?', [await js(`(document.querySelector('[data-finish-step]') || {}).textContent`), s.h1], ['Step 1 of 4', 'Where are you?']);
  eq('  one red button: I’m back at the barn', s.main.map((m) => m.label), ['I’m back at the barn']);
  ok('  a short page (' + s.buttons + ' buttons, ' + s.height + ' px)', s.buttons <= 4 && s.height <= 1100, { buttons: s.buttons, height: s.height });
  ok('  never "Completion photos uploaded", no Outbox nag', !/Completion photos|PENDING SEND|PHOTO PENDING|TAP WHEN HANDED OVER/.test(s.text));
  await snap('68-finish-1-where');
  await at200('Finish page 1');
  await click('#actionbar [data-act="confirm-return-barn"]'); await wait(1500);
  for (let i = 0; i < 10 && !/Cash to hand in/.test((await screen()).h1); i++) await wait(500);
  s = await screen();
  eq('  page 2 of 4: the cash', [await js(`(document.querySelector('[data-finish-step]') || {}).textContent`), s.h1], ['Step 2 of 4', 'Cash to hand in']);
  eq('  the exact total to hand in', await js(`(document.querySelector('[data-cash-total]') || {}).getAttribute ? document.querySelector('[data-cash-total]').getAttribute('data-cash-total') : ''`), cashSum);
  ok('  each cash customer with the amount', (await js(`document.querySelectorAll('[data-handover="cash"] [data-handover-row]').length`)) === 2);
  ok('  the Venmo and Zelle list, with who paid', /Venmo and Zelle \(already in HSF’s account\)/.test(s.text) && /Venmo from D Zzwalk/.test(s.text), s.text.slice(0, 800));
  ok('  it stays with him until Mr. Ashcroft marks it received', /until Mr\. Ashcroft marks it received/.test(s.text));
  ok('  never "Lyle" on the driver\'s screen (owner 2026-10-30: Mr. Ashcroft)', !/\bLyle\b/.test(s.text + ' ' + s.main.map((m) => m.label).join(' ')), s.text.slice(0, 400));
  ok('  no em dash, no Outbox nag', !/\u2014|PENDING SEND/.test(s.text));
  eq('  one red button: Text Mr. Ashcroft to drop off the cash', s.main.map((m) => m.label), ['Text Mr. Ashcroft to drop off the cash']);
  await snap('69-finish-2-cash');
  await at200('Finish page 2');
  await click('#actionbar [data-act="cash-text-lyle"]'); await wait(800);
  const lyle = await js(`(window.__sms || []).slice(-1)[0] || (HSFApp.lastSmsUrl ? HSFApp.lastSmsUrl() : '') || ''`);
  if (!lyle) console.log('DEBUG sms', await js(`JSON.stringify({ phone: JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}').operatorPhone, app: JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}').textingApp, toast: (document.getElementById('toast') || {}).textContent })`));
  ok('  the text opens Messages to the owner, with the amount filled in', /^sms:4045550188[?&]body=/.test(lyle) && decodeURIComponent(lyle.split('body=')[1] || '').indexOf('$' + cashSum + ' in cash') !== -1, lyle.slice(0, 200));
  s = await screen();
  eq('  then: I texted him. Next', mainLabel(s), 'I texted him. Next');
  await click('#actionbar [data-act="finish-cash"][data-v="texted"]'); await wait(1800);
  s = await screen();
  eq('  page 3 of 4: HSF gear', [await js(`(document.querySelector('[data-finish-step]') || {}).textContent`), s.h1], ['Step 3 of 4', 'HSF gear']);
  eq('  the shirt, the meter, the extra wood: returned, kept for next time, or missing',
    JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-gear-row]'), function (r) { return r.getAttribute('data-gear-row') + ':' + r.querySelectorAll('[data-act="finish-gear"]').length; }))`)),
    ['HSF_SHIRT:3', 'MOISTURE_METER:3', 'EXTRA_WOOD:3']);
  ok('  Next waits for every answer, and says so', s.main[s.main.length - 1].off && s.why[0] === 'Answer each one.', s);
  await click('[data-act="finish-gear"][data-key="HSF_SHIRT"][data-v="RETURNED"]'); await wait(600);
  await click('[data-act="finish-gear"][data-key="MOISTURE_METER"][data-v="KEPT"]'); await wait(600);
  await click('[data-act="finish-gear"][data-key="EXTRA_WOOD"][data-v="RETURNED"]'); await wait(900);
  await snap('69b-finish-3-gear');
  await at200('Finish page 3');
  eq('  Next', await click('#actionbar [data-act="finish-gear-next"]'), 'OK'); await wait(900);
  s = await screen();
  eq('  page 4 of 4: the time', [await js(`(document.querySelector('[data-finish-step]') || {}).textContent`), s.h1], ['Step 4 of 4', 'When did your day end?']);
  const proposed = await js(`(document.querySelector('input[data-bind="shift.endClock"]') || {}).value || ''`);
  ok('  the end is filled in from his last event (' + proposed + ')', /^\d\d:\d\d$/.test(proposed));
  ok('  pay runs from the told start to it, said', /Your pay runs from the start time you were told to this time/.test(s.text));
  eq('  FINISH: Finish the day', s.main.map((m) => m.label + (m.off ? ' (off)' : '')), ['Finish the day']);
  const [hh, mm] = proposed.split(':').map(Number);
  const earlier = String(mm >= 10 ? hh : (hh + 23) % 24).padStart(2, '0') + ':' + String((mm + 50) % 60).padStart(2, '0');
  await js(`(function(){ var i = document.querySelector('input[data-bind="shift.endClock"]'); i.value = '${earlier}'; i.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`); await wait(700);
  s = await screen();
  ok('  a changed time needs a reason, said under the grey button', s.main[s.main.length - 1].off && s.why[0] === 'Say why the time is different.' &&
    !!(await js(`!!document.querySelector('input[data-bind="shift.endReason"]')`)), s);
  await js(`(function(){ var i = document.querySelector('input[data-bind="shift.endReason"]'); i.value = 'I forgot to tap when I got back'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`); await wait(500);
  s = await screen();
  ok('  with the reason: Finish the day is red', !s.main[s.main.length - 1].off, s.main);
  await snap('70-finish-4-time');
  await at200('Finish page 4');
  await click('#actionbar [data-act="finish-day"]'); await wait(3000);
  s = await screen();
  eq('  page 5: Day closed', s.h1, 'Day closed. Nice work.');
  ok('  "Your day ended at" his time, and the cash he still has', /Your day ended at/.test(s.text) && new RegExp('You still have \\$' + cashSum.replace('.', '\\.') + ' in cash').test(s.text), s.text.slice(0, 400));
  ok('  no jargon (PAY REVIEW PENDING, SYNCED)', !/PAY REVIEW PENDING|SYNCED/.test(s.text));
  await snap('71-day-closed');
  const close = JSON.parse(await js(`localStorage.getItem('hsfDayClose_v1') || 'null'`));
  const endH = new Date(close && close.closed_at);
  eq('  the close carries his end time', close && (String(endH.getHours()).padStart(2, '0') + ':' + String(endH.getMinutes()).padStart(2, '0')), earlier);
  ok('  and why he changed it', /I forgot to tap when I got back/.test((close && close.end_note) || ''), close);
  ok('  the cash did not change hands: an EXCEPTION with the amount', close && close.money_handoff === 'EXCEPTION' && new RegExp('Cash with the driver: \\$' + cashSum.replace('.', '\\.')).test(close.money_note || ''), close);
  ok('  the gear: done, the meter kept for next time', close && close.property_handoff === 'DONE' && /Kept for next time: Moisture meter/.test(close.property_note || ''), close);
  const server = await api('/api/driver/readiness?date=' + DAY1, { token });
  const ri = Object.fromEntries((server.data.return_items || []).map((i) => [i.key, i]));
  ok('  on the return list: cash with him (not handed over), shirt and wood back, meter kept, problems answered',
    ri.CASH_CHECKS && ri.CASH_CHECKS.state === 'NOT_APPLICABLE' && /With the driver/.test(ri.CASH_CHECKS.note || '') && ri.HSF_SHIRT.state === 'CONFIRMED' &&
    ri.EXTRA_WOOD.state === 'CONFIRMED' && ri.MOISTURE_METER.state === 'NOT_APPLICABLE' && ri.PROBLEMS.state === 'CONFIRMED' && ri.ELECTRONIC.state === 'CONFIRMED', ri);
  ok('  the photo upload is optional now', (ri.PHOTOS || {}).optional === true);

  console.log('\n== small: Home keeps the next route after Finish the day ==');
  await render('#/home'); await wait(800);
  s = await screen();
  eq('  "Your day is closed." and the next route', await js(`(document.querySelector('[data-next-route]') || {}).getAttribute ? document.querySelector('[data-next-route]').getAttribute('data-next-route') : ''`), DAY2);
  ok('  led by Prepare for it', /^Prepare for /.test(mainLabel(s)) && s.main.length === 1, s.main);
  await snap('72-home-next-route');
  await click('#actionbar [data-act="rd-next-route"]');
  for (let i = 0; i < 30; i++) { await wait(500); if ((await js(`location.hash`)) === '#/checkapp') break; }
  if ((await js(`location.hash`)) !== '#/checkapp') {
    console.log('DEBUG next route', await js(`(function(){ var r = HSFApp.routeShape(); return Promise.resolve(HSF.shared.sync({ manual: false, nextAfterClose: true })).then(function (res) {
      return JSON.stringify({ res: res, held: r.routeDate, id: r.routeId, closed: HSF.shared.dayCloseState(r.routeId), today: HSFBusinessDate.today(), pending: !!HSF.shared.status().pendingUpdate }); }); })()`));
  }
  eq('  the tap brings the next route onto the phone and opens Prepare', [await js(`location.hash`), await js(`HSFApp.routeShape().routeDate`)], ['#/checkapp', DAY2]);
  eq('  with nothing of the closed day carried over (no return, no loads)', await js(`JSON.stringify([HSFApp.getShift().returnConfirmedAt, Object.keys(HSFApp.getShift().loads || {}).length])`), '[null,0]');

  console.log('\n== small: My truck: the title first, every truck ==');
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, add: true, year: '2018', make: 'Chevrolet', model: 'Silverado 1500', evidence_note: 'Walkthrough fixture, second truck.' } });
  await render('#/mytruck'); await wait(1800); await render(); await wait(800);
  const mt = JSON.parse(await js(`JSON.stringify({ first: (function(){ var m = document.getElementById('main'); var h = m.querySelector('h1'); return !!h && h.getBoundingClientRect().top <= m.getBoundingClientRect().top + 60; })(),
    above: (document.getElementById('sharedPanel') || {}).innerHTML ? document.getElementById('sharedPanel').innerHTML.length : 0,
    h1: (document.querySelector('#main h1') || {}).textContent,
    rows: Array.prototype.map.call(document.querySelectorAll('[data-truck-row]'), function (r) { return r.innerText.replace(/\\s+/g, ' '); }) })`));
  ok('  the title is the first thing, nothing drawn above it', mt.first && mt.above === 0, mt);
  eq('  "My trucks"', mt.h1, 'My trucks');
  ok('  both trucks, each with what it carries', mt.rows.length === 2 && mt.rows.some((r) => /Frontier/.test(r) && /2 Juniors/.test(r)) && mt.rows.some((r) => /Silverado/.test(r) && /3 Juniors/.test(r)), mt.rows);
  ok('  no "junior-equivalents", no em dash', !/junior-equivalents|—/i.test((await screen()).text));
  await snap('76-my-truck');
  await at200('My truck');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
