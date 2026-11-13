/* PRACTICE WALKS THE REAL STOP, TEXTS INCLUDED (practice-eta-1, Driver 4.24.2 / v86, owner 2026-10-21).
 *
 * The owner, in Practice on 4.24.1: he never saw the on-my-way text (SOP.MESSAGES.preArrival, "Good <part of day>
 * ... I am headed your way now and expect to arrive around <eta>. I am looking forward to completing your
 * delivery!"). The ETA page showed the text only once a map time was typed, Practice's Text button copied nothing,
 * and "I'm parked" let Practice past the text.
 *
 * This suite walks the typical practice stop at 390 x 844 through the real controls, screenshots every page
 * (practice-walk-NN), and holds:
 *   - the on-my-way text is on screen at once (a sample map time is filled in), in full and editable, with the old
 *     buffer lines (navigation arrival, +5 min, the time the text says), Copy, and Reset after an edit;
 *   - in Practice, Text copies the words and opens nothing;
 *   - "I'm parked" is refused until "I sent it. Start driving", in Practice too;
 *   - then "Which wood are you stacking?" as on a route (wood-practice-1, owner 2026-10-30): both choices, the piece
 *     words, the Call hint; Secondary makes the stacking target about 53 for the Sophomore (price-calc-1; 60 before);
 *   - every customer text the real flow has is on the way (the on-my-way text, the referral note, the thank-you),
 *     and the score counts each one; finishing shows the result, all steps done.
 *
 *   node tests/browser/practice-walk.browser.mjs */
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const screen = async () => JSON.parse(await js(`JSON.stringify((function(){
  var bar = document.getElementById('actionbar');
  var mains = Array.prototype.filter.call(document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary'), function (b) { return b.offsetParent !== null; });
  return { hash: location.hash, h1: ((document.querySelector('#main h1') || {}).textContent || '').trim(),
    main: mains.map(function (b) { return { label: b.innerText.replace(/\\s+/g, ' ').trim(), off: !!b.disabled, act: b.getAttribute('data-act') }; }),
    text: ((document.getElementById('main') || {}).innerText || '') + '\\n' + ((bar && !bar.hidden && bar.innerText) || ''),
    toast: ((document.getElementById('toast') || {}).textContent || '') }; })())`));
const mainLabel = (s) => (s.main[s.main.length - 1] || {}).label || '';
const stop = () => js(`JSON.stringify(HSFApp.getShift().stops[0])`).then((x) => JSON.parse(x));
let shot = 0;
const snap = async (name) => { shot++; await chrome.screenshot('practice-walk-' + String(shot).padStart(2, '0') + '-' + name); };

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 3, driverName: 'ZZ Practice Driver' }));
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true, blower: true }, on: '', 'for': '', setup: true }));
    return 1; })()`);
  await chrome.goto(API + '/?pw=' + Date.now() + '#/home'); await wait(1600);
  await js(`(function(){ window.__clip = []; window.__sms = [];
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__clip.push(t); return Promise.resolve(); } } }); } catch (e) {}
    var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
    try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); },
      set: function (v) { var s = String(v); if (s.indexOf('sms:') === 0) { window.__sms.push(s); return; } hs.set.call(loc, s); } }); } catch (e) {}
    return 1; })()`);
  await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(700);
  await snap('menu');
  eq('Practice starts the typical delivery', await click('[data-act="practice-start"][data-scenario="typical"]'), 'OK'); await wait(800);

  console.log('\n== the on-my-way text ==');
  let s = await screen();
  eq('  it opens on Text <name> your arrival time', s.h1, 'Text Sam your arrival time');
  ok('  Practice fills in a sample map time, and says so', /Practice: a sample map time is filled in/.test(s.text), s.text.slice(0, 500));
  const ta = await js(`(function(){ var t = document.querySelector('textarea[data-bind$=".flow.prearrivalText"]'); return t ? JSON.stringify({ v: t.value, vis: t.offsetParent !== null, ro: t.readOnly || t.disabled }) : 'null'; })()`).then((x) => JSON.parse(x));
  const taTop = await js(`Math.round(document.querySelector('textarea[data-bind$=".flow.prearrivalText"]').getBoundingClientRect().bottom)`);
  const barTop = await js(`Math.round(document.getElementById('actionbar').getBoundingClientRect().top)`);
  ok('  the text leads the page: all of it is on the first screen, above the buttons (' + taTop + ' <= ' + barTop + ')', taTop <= barTop, { taTop, barTop });
  ok('  the on-my-way text is on screen at once, in full and editable', !!ta && ta.vis && !ta.ro &&
    /^Good (morning|afternoon|evening), Mr\. Carter\. This is ZZ Practice Driver with High School Firewood\. I am headed your way now and expect to arrive around \d{1,2}:\d{2} (AM|PM)\.\n\nI am looking forward to completing your delivery!\n\nWe prefer cash, paid to me once it's delivered\.$/.test(ta.v), ta);
  ok('  the old lines: navigation arrival, the +5 minute buffer, the time the text says', /Navigation arrival:/.test(s.text) && /HSF customer buffer: \+5 min/.test(s.text) && /Sam will be told/.test(s.text), s.text.slice(0, 600));
  ok('  "Check the name and the arrival time." and Copy the text', /Check the name and the arrival time\./.test(s.text) && /Copy the text/.test(s.text));
  eq('  the red button: Text Sam', mainLabel(s), 'Text Sam');
  await snap('eta-text');
  /* Edited, then reset: the standard wording comes back. */
  await js(`(function(){ var t = document.querySelector('textarea[data-bind$=".flow.prearrivalText"]'); t.value = t.value.replace('looking forward', 'very much looking forward'); t.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await js(`HSFApp.render()`); await wait(300);
  ok('  after an edit: Reset to standard wording', /Reset to standard wording/.test((await screen()).text));
  await click('[data-act="prearrival-reset"]'); await wait(300);
  ok('  and reset brings the standard text back', await js(`(document.querySelector('textarea[data-bind$=".flow.prearrivalText"]') || {}).value === ${J(ta.v)}`));
  /* "I'm parked" before the text: refused, in Practice too. */
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'rd-parked'); b.setAttribute('data-id', HSFApp.getShift().stops[0].id); b.id = '__parkTry'; document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  await wait(400);
  let st = await stop();
  ok('  "I\'m parked" before the text is refused in Practice (no bypass)', !st.flow.parked && /Text Sam your arrival time first/.test((await screen()).toast), { parked: st.flow.parked, toast: (await screen()).toast });
  await click('[data-act="prearrival-copy"]'); await wait(300);
  ok('  Copy the text copies it', (await js(`(window.__clip || []).slice(-1)[0] || ''`)) === ta.v);
  await click('#actionbar [data-act="rd-eta-text"]'); await wait(600);
  ok('  in Practice, Text copies the words and opens nothing', (await js(`(window.__sms || []).length`)) === 0 && (await js(`(window.__clip || []).slice(-1)[0] || ''`)) === ta.v &&
    /PRACTICE: the text is copied, nothing was sent/.test((await screen()).toast));
  s = await screen();
  eq('  then: I sent it. Start driving', mainLabel(s), 'I sent it. Start driving');
  await snap('eta-copied');
  await click('#actionbar [data-act="start-driving"]'); await wait(600);
  st = await stop();
  ok('  sent and driving', st.flow.etaTextSent && st.flow.startedDriving);

  console.log('\n== the rest of the stop, page by page ==');
  s = await screen(); eq('  Drive to Sam', s.h1, 'Drive to Sam Carter'); await snap('drive');
  if (await js(`!!document.querySelector('[data-act="flow-check"][data-key="enoughWood"]')`)) { await click('[data-act="flow-check"][data-key="enoughWood"]'); await wait(300); }
  await click('#actionbar [data-act="rd-parked"]'); await wait(500);
  /* wood-practice-1 (owner 2026-10-30, training a new driver): Practice asks the wood like a real stop. */
  s = await screen(); eq('  then the wood, as on a route', s.h1, 'Which wood are you stacking?');
  const woodPage = JSON.parse(await js(`JSON.stringify({ choices: Array.prototype.map.call(document.querySelectorAll('[data-wood-choice="door"] [data-act="rd-wood-door"]'), function (b) { return b.getAttribute('data-v'); }),
    lit: (document.querySelector('[data-wood-choice="door"]') || { getAttribute: function () { return ''; } }).getAttribute('data-wood-lit'),
    pieces: Array.prototype.map.call(document.querySelectorAll('[data-wood-pieces]'), function (e) { return e.getAttribute('data-wood-pieces') + ':' + e.textContent; }),
    help: (document.querySelector('[data-wood-help]') || { getAttribute: function () { return ''; } }).getAttribute('data-wood-help') })`));
  /* price-calc-1 (owner 2026-11-08): a practice stop is secondary wood unless its scenario says normal; secondary
     Sophomore 53 (owner 11/6, production revs 8-9). */
  eq('  both choices, Secondary wood pre-selected', [woodPage.choices, woodPage.lit], [['NORMAL', 'MEXICAN'], 'MEXICAN']);
  eq('  each says its pieces (Sophomore about 70 normal / about 53 secondary)', woodPage.pieces, ['NORMAL:About 70 pieces', 'MEXICAN:About 53 pieces']);
  ok('  "Secondary wood (bigger pieces)", never "Mexican", and the Call hint', /Normal wood/.test(s.text) && /Secondary wood/.test(s.text) && /bigger pieces/.test(s.text) &&
    !/Mexican/i.test(s.text) && /Not sure which wood\? Call/.test(s.text) && woodPage.help !== '', { text: s.text.slice(0, 500), help: woodPage.help });
  await snap('wood');
  await click('[data-act="rd-wood-door"][data-v="MEXICAN"]'); await wait(500);
  ok('  the answer is kept on the practice stop', (await stop()).flow.woodDoor === 'MEXICAN');
  s = await screen(); eq('  the door', s.h1, 'Walk to the door'); await snap('door');
  await click('#actionbar [data-act="flow-present"][data-v="yes"]'); await wait(500);
  s = await screen(); eq('  the agenda: one question (owner round 2)', s.h1, 'Did you say it?'); await snap('agenda');
  await click('#actionbar [data-act="agenda-said"][data-v="yes"]'); await wait(400);
  s = await screen(); eq('  the moisture test', s.h1, 'Let them test the wood'); await snap('moisture');
  await click('#actionbar .btn--primary[data-act="rd-moisture"]'); await wait(400);
  s = await screen(); eq('  placement', s.h1, 'Put the wood where Sam showed you'); await snap('placement');
  await click('#actionbar [data-act="rd-placement"]'); await wait(400);
  s = await screen(); eq('  stack and count', s.h1, 'Stack and count');
  const target = Number(await js(`((document.querySelector('[data-of="0"]') || {}).textContent || '0 of 0').split(' of ')[1]`));
  ok('  the stacking target follows the wood: Secondary wood, about 53 pieces', /Secondary wood · about 53 pieces/.test(s.text) && target === 53, { target, text: s.text.slice(0, 300) });
  await js(`(function(){ var i = document.getElementById('rdload-' + HSFApp.getShift().stops[0].id + '-0'); i.value = '${target}'; return 1; })()`);
  await click('[data-act="rd-count-load"]'); await wait(300);
  await snap('count');
  await click('#actionbar [data-act="rd-count-done"]'); await wait(500);
  s = await screen(); eq('  the photo match', s.h1, 'Does it look like the photo?'); await snap('photo-match');
  await click('#actionbar [data-act="visual-set"][data-v="MATCHES"]'); await wait(400);
  /* price-photo-1: the same words as on a route ("Take stack photo"); practice saves nothing. */
  s = await screen(); eq('  clean up, then the stack photo', s.h1, 'Clean up, then take the stack photo');
  await click('[data-key="cleanup"]'); await wait(300);
  await js(`(function(){ var inp = document.querySelector('.rd-cam-input'); var c = document.createElement('canvas'); c.width = 4; c.height = 4;
    return new Promise(function (res) { c.toBlob(function (b) { var dt = new DataTransfer(); dt.items.add(new File([b], 'a.jpg', { type: 'image/jpeg' }));
      inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); res(1); }, 'image/jpeg'); }); })()`); await wait(500);
  await snap('after-photo');
  await click('#actionbar [data-act="step-next"]'); await wait(400);
  s = await screen(); eq('  show the result', s.h1, 'Show Sam the finished wood'); await snap('show-result');
  await click('#actionbar [data-act="rd-shown"]'); await wait(400);
  await click('.rd-choice[data-v="CASH"]'); await wait(300);
  /* driver-walkthrough-fixes-1: cash needs the amount he has, one tap. */
  ok('  cash: the one tap "I have the $..." is required before Paid in cash', (await screen()).main.slice(-1)[0].off);
  await click('[data-act="rd-pay-exact"]'); await wait(300);
  await snap('payment');
  await click('#actionbar [data-act="step-next"]'); await wait(400);
  s = await screen(); eq('  the review', s.h1, 'Ask for a review'); await snap('review');
  await click('#actionbar .btn--primary[data-act="rd-review"]'); await wait(300);
  await click('.rd-choice[data-act="review-agreed"][data-v="scanned"]'); await wait(400);
  s = await screen(); eq('  the referral question (they reviewed)', s.h1, 'Ask Sam to refer friends'); await snap('referral-ask');
  /* driver-walkthrough-fixes-1: only the answer at the door; the note is texted after pulling away, with the thank-you. */
  await click('#actionbar [data-act="rd-referral"][data-v="yes"]'); await wait(300);
  s = await screen(); eq('  pull away first', s.h1, 'Pull away first'); await snap('pull-away');
  await click('#actionbar [data-act="flow-pulledaway"]'); await wait(300);
  s = await screen(); eq('  the thank-you text', s.h1, 'Text Sam thank you');
  /* Owner round 2: Sam reviewed (scanned) and said yes, so our contact note goes with the thank-you, after pulling away. */
  await click('[data-act="rd-referral-text"]'); await wait(400);
  ok('  the referral note, on the same last page, is copied in Practice, nothing opens', /Here’s our contact information/.test(await js(`(window.__clip || []).slice(-1)[0] || ''`)) && (await js(`(window.__sms || []).length`)) === 0);
  await snap('referral-note');
  await click('[data-key="referralSent"]'); await wait(400);
  await click('#actionbar [data-act="rd-thanks-text"]'); await wait(400);
  ok('  the thank-you is copied in Practice, nothing opens', /^Thank you, Mr\. Carter/.test(await js(`(window.__clip || []).slice(-1)[0] || ''`)) && (await js(`(window.__sms || []).length`)) === 0);
  await click('[data-key="thankYouSent"]'); await wait(300);
  await snap('thank-you');
  await click('#actionbar [data-act="finish-stop"]'); await wait(900);

  console.log('\n== the score ==');
  s = await screen();
  eq('  the result comes first', s.hash, '#/presult');
  const res = JSON.parse(await js(`JSON.stringify({ score: (document.querySelector('[data-practice-score]') || {}).getAttribute ? document.querySelector('[data-practice-score]').getAttribute('data-practice-score') : '',
    missed: Array.prototype.map.call(document.querySelectorAll('[data-result="miss"]'), function (r) { return r.textContent.trim(); }),
    passed: Array.prototype.map.call(document.querySelectorAll('[data-result="pass"]'), function (r) { return r.textContent.trim(); }) })`));
  ok('  every step done: ' + res.score, res.missed.length === 0 && /^(\d+)\/\1$/.test(res.score), res);
  ok('  each text step is scored: the on-my-way text made and sent, the referral, the thank-you made and sent',
    ['Made the on-my-way text', 'sent the ETA text BEFORE driving', 'Asked for referrals', 'Made the thank-you text', 'Thank-you marked sent']
      .every((w) => res.passed.some((p) => p.indexOf(w) !== -1)), res.passed);
  await snap('result');

  /* referral-any-1 (owner 2026-10-31): Practice has the same "I asked for a referral" and the same thank-you option, and
     still never opens a thread. The door work is already practised above, so this run jumps to the review page. */
  console.log('\n== Practice: a referral instead of a review (referral-any-1) ==');
  await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(600);
  eq('Practice starts the typical delivery again', await click('[data-act="practice-start"][data-scenario="typical"]'), 'OK'); await wait(800);
  await js(`(function(){ var s = HSFApp.getShift().stops[0]; var f = s.flow; f.present = true; f.mapsArrival = '10:00'; f.etaTextSent = true; f.startedDriving = true; f.parked = true;
    s.result.payMethod = 'CASH'; s.result.amountCollected = '295.00'; f.step = 'review'; f.far = 'review'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`);
  await wait(500);
  s = await screen(); eq('  the review page', s.h1, 'Ask for a review');
  eq('  I asked for a referral', await click('[data-act="rd-referral-asked"][data-v="on"]'), 'OK'); await wait(400);
  s = await screen(); eq('  what did they say', s.h1, 'Did Sam say yes to referring friends?');
  await click('#actionbar [data-act="rd-referral"][data-v="yes"]'); await wait(400);
  s = await screen(); ok('  back to the review answer, the yes shown', s.h1 === 'Ask for a review' && /Referral: Sam said yes\./.test(s.text), s.text.slice(0, 400));
  await click('#actionbar [data-act="rd-review"][data-v="not"]'); await wait(300);
  await js(`(function(){ var i = document.querySelector('textarea[data-bind$=".result.issue"]'); i.value = 'Practice: owner said ask for a referral.'; i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
  await click('#actionbar [data-act="step-next"]'); await wait(400);
  await click('#actionbar [data-act="flow-pulledaway"]'); await wait(400);
  const pty = await js(`(document.querySelector('textarea[data-bind$=".flow.thankYouText"]') || {}).value || ''`);
  ok('  the thank-you carries our info, on, the website alone on the last line', /\(404\) 698-1463\n\nhighschoolfirewood\.com$/.test(pty) &&
    !!(await js(`!!document.querySelector('[data-referral-include="on"]')`)), pty);
  const smsBefore = await js(`(window.__sms || []).length`);
  await click('#actionbar [data-act="rd-thanks-text"]'); await wait(400);
  ok('  Text thank you copies it in Practice, nothing opens', /highschoolfirewood\.com$/.test(await js(`(window.__clip || []).slice(-1)[0] || ''`)) &&
    (await js(`(window.__sms || []).length`)) === smsBefore);
  await snap('referral-instead-thank-you');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
