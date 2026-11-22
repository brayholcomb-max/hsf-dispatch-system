/* PRACTICE, AS THE CREW RUNS IT, AND WHAT HSF GIVES YOU (practice-gear-1, owner Bray, Sun 2026-11-22 ~3:50 PM).
 *
 * "remember we provide HSF shirt, and moisture meter, and envelope for payment, add this to the app correctly" and "I'm
 * also doing the practice mode with the guys, and it's remarkable that this app is still not figured out."
 *
 * The real Driver app (this worktree, served by a tiny static server this suite runs: no dev server, no database), an
 * unpaired phone in Practice Mode at 390 px (and the menu at 320 px):
 *   1  the menu: YOU BRING is still only his three tick boxes; HSF GIVES YOU (shirt, moisture meter, payment envelope,
 *      each with what it is for) sits under it, outside it; "How a route day goes" lists the barn on this branch
 *      (I'm at the barn, the gear, LOAD READY and "Not ready yet? Fix the count", GO) and the envelope at the end
 *   2  the Junior count scenario no longer names a "THIS LOAD" field that is gone
 *   3  the contact strip in Practice: Text says no text was opened (it said "no call made"); Call still says no call
 *   4  "I already sent it" then "Send the arrival text": back on the text page WITH the sample map time Practice
 *      promises, and Text works (it was greyed: "Tap the minutes your map shows first")
 *   5  the moisture page names the HSF moisture meter; cash and check name the payment envelope
 *   6  the thank-you page in Practice has no "The after photo is not sent yet" (Practice said it saves by itself)
 *   7  the Senior practice customer is a person ("Tom"), not "The"
 * Screenshots: practice-gear-01-menu-390, practice-gear-02-menu-320, practice-gear-03-moisture-390,
 * practice-gear-04-cash-390, practice-gear-05-thankyou-390.
 *
 *   node tests/browser/practice-gear.browser.mjs */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join, dirname, extname, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Chrome } from './_chrome.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;

const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.mjs': 'application/javascript', '.css': 'text/css',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent(String(req.url || '/').split('?')[0].split('#')[0]);
  /* No API here: the phone is unpaired and offline-first, which is the point (the card is what is on the phone). */
  if (path.startsWith('/api/')) { res.statusCode = 503; res.end('{}'); return; }
  const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(ROOT, rel));
    res.setHeader('Content-Type', TYPES[extname(rel)] || 'application/octet-stream');
    res.end(body);
  } catch { res.statusCode = 404; res.end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port;

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { server.close(); console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
async function waitFor(cond, ms = 15000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; }
const tap = async (sel) => { const r = await js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`); await wait(450); return r; };
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const text = () => js(`(function(){ var m = document.getElementById('main'), b = document.getElementById('actionbar'); return (m ? m.innerText : '') + '\\n' + ((b && !b.hidden && b.innerText) || ''); })()`);
const toast = () => js(`((document.getElementById('toast') || {}).textContent || '')`);
const shot = async (name) => { await wait(300); await chrome.screenshot(name); };
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
const toMenu = async () => { await js(`(function(){ location.hash = '#/practice'; HSFApp.render(); return 1; })()`); await wait(600); };
/* Jump a practice stop to a page, the earlier pages done (the walk itself is practice-walk.browser.mjs). */
const jump = async (step, extra) => { await js(`(function(){ var s = HSFApp.getShift().stops[0], f = s.flow; f.present = true; f.etaTextSent = true; f.startedDriving = true;
  f.parked = true; f.cardReviewed = true; f.enoughWood = true; f.woodDoor = s.woodType || 'MEXICAN'; f.agendaSaid = 'yes';
  ['agenda', 'moisture', 'placement'].forEach(function (k) { f.checks[k] = true; }); ${extra || ''}
  f.step = ${J(step)}; f.far = ${J(step)}; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(500); };

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(BASE + '/index.html');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){}
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, settingsVersion: 3, driverName: 'ZZ Practice Driver' }));
    localStorage.setItem('hsf_driver_gear_v1', JSON.stringify({ driver: '', items: { barrow: true, strap: true, blower: true }, on: '', 'for': '', setup: true }));
    return 1; })()`);
  await chrome.goto(BASE + '/?pg=1#/home'); await wait(1500);
  ok('the Driver app boots from this worktree', await waitFor(`window.HSFApp && window.HSF && window.HSF.HSF_GIVES`, 20000));
  await toMenu();

  console.log('\n== 1. the Practice menu: YOU BRING, HSF GIVES YOU, the route day ==');
  const menu = JSON.parse(await js(`JSON.stringify((function(){
    var yb = document.querySelector('#main [data-gear="youbring"]'), g = document.querySelector('#main [data-gear="hsfgives"]');
    var day = document.querySelector('#main [data-practice-day]'), first = document.querySelector('#main [data-practice-start]');
    return { yb: !!yb, ybBoxes: yb ? yb.querySelectorAll('input[type="checkbox"]').length : -1, inside: !!(yb && g && yb.contains(g)),
      after: !!(yb && g && (yb.compareDocumentPosition(g) & Node.DOCUMENT_POSITION_FOLLOWING)),
      gText: g ? g.innerText.replace(/\\s+/g, ' ').trim() : '', gItems: g ? Array.prototype.map.call(g.querySelectorAll('[data-gives-item]'), function (l) { return l.getAttribute('data-gives-item'); }) : [],
      gControls: g ? g.querySelectorAll('input, button, a, [data-act]').length : -1,
      dayAbove: !!(day && first && (day.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING)),
      dayOpen: !!(day && day.open), dayText: day ? day.textContent.replace(/\\s+/g, ' ').trim() : '', dayItems: day ? day.querySelectorAll('li').length : 0 }; })())`));
  ok('YOU BRING is still only his three tick boxes', menu.yb && menu.ybBoxes === 3, menu);
  ok('HSF GIVES YOU is under it, outside it', !!menu.gText && !menu.inside && menu.after, menu);
  eq('  the shirt, the moisture meter, the payment envelope', menu.gItems, ['shirt', 'meter', 'envelope']);
  ok('  each with what it is for, and nothing to tap', /^HSF GIVES YOU/.test(menu.gText) && /HSF shirt: Wear it the whole route\./.test(menu.gText) &&
    /Moisture meter: At the door, the customer tests a piece with it\./.test(menu.gText) &&
    /Payment envelope: Cash and checks go in it\. Hand it in at the end of the day\./.test(menu.gText) && menu.gControls === 0, menu.gText);
  ok('"How a route day goes" is above the first practice stop, folded', menu.dayAbove && !menu.dayOpen && menu.dayItems === 6, menu);
  ok('  in the real buttons\' words: I’m at the barn, the three HSF things, LOAD READY, the way back, GO, Finish the day',
    /I’m at the barn/.test(menu.dayText) && /HSF shirt, moisture meter and payment envelope/.test(menu.dayText) && /LOAD READY/.test(menu.dayText) &&
    /Not ready yet\? Fix the count works until GO/.test(menu.dayText) && /Finish the day/.test(menu.dayText) && /Hand in the payment envelope/.test(menu.dayText), menu.dayText);
  await js(`(function(){ var d = document.querySelector('#main [data-practice-day]'); if (d) d.open = true; return 1; })()`);
  eq('  nothing scrolls sideways at 390 px', await sideways(), false);
  await shot('practice-gear-01-menu-390');
  await chrome.setViewport(320, 700); await js(`HSFApp.render()`); await wait(400);
  await js(`(function(){ var d = document.querySelector('#main [data-practice-day]'); if (d) d.open = true; return 1; })()`);
  eq('  nor at 320 px', await sideways(), false);
  await shot('practice-gear-02-menu-320');
  await chrome.setViewport(390, 844); await js(`HSFApp.render()`); await wait(300);

  console.log('\n== 2. the Junior count scenario ==');
  const t2 = await text();
  ok('it says add every wheelbarrow to the count, never the old "THIS LOAD" field', /Add every wheelbarrow \(your own wheelbarrow\) to the count as you stack/.test(t2) && !/THIS LOAD/.test(t2), t2.slice(0, 300));

  console.log('\n== 3. Call and Text on a practice stop ==');
  eq('the typical delivery starts', await tap('[data-act="practice-start"][data-scenario="typical"]'), 'OK'); await wait(400);
  /* driver-undo-1 (owner call 2026-11-22): the number at the top is the Call (simulated here); Call and Text are in the card. */
  ok('the number at the top is a (simulated) Call, and the card under the page has Call and Text', await has('#main [data-contact-strip] [data-contact-phone="1"][data-act="sim-call"]:not([data-kind])') &&
    await has('#main [data-contact-card] [data-act="sim-call"]:not([data-kind])') && await has('#main [data-contact-card] [data-act="sim-call"][data-kind="text"]'));
  await tap('#main [data-contact-card] [data-act="sim-call"][data-kind="text"]');
  const tt = await toast();
  ok('  Text: "no text opened", never "no call made"', /PRACTICE — no text opened\. On a route this opens Messages to \(555\) 010-0001\./.test(tt) && !/call/i.test(tt), tt);
  await wait(700);
  await tap('#main [data-contact-strip] [data-contact-phone="1"]');
  ok('  Call (tap the number): "no call made"', /PRACTICE — no call made\./.test(await toast()));

  console.log('\n== 4. "I already sent it", then the way back, in Practice ==');
  await tap('#actionbar [data-act="start-driving"]');
  ok('the drive page asks whether the text went', /Did Sam get your arrival text\?/.test(await text()));
  eq('  Send the arrival text', await tap('[data-act="rd-undo-eta"]'), 'OK'); await wait(300);
  const back = JSON.parse(await js(`JSON.stringify((function(){ var s = HSFApp.getShift().stops[0];
    var b = document.querySelector('#actionbar [data-act="rd-eta-text"]');
    return { step: s.flow.step, sent: !!s.flow.etaTextSent, maps: s.flow.mapsArrival || '', btn: !!b, off: b ? !!b.disabled : null,
      ta: !!document.querySelector('textarea[data-bind$=".flow.prearrivalText"]') }; })())`));
  ok('  back on the text page, not sent', back.step === 'navigate' && !back.sent, back);
  ok('  with the sample map time Practice promises', /^\d{2}:\d{2}$/.test(back.maps) && /Practice: a sample map time is filled in/.test(await text()), back);
  ok('  so the text is on screen and Text works', back.ta && back.btn && back.off === false, back);
  eq('  Text copies it', await tap('#actionbar [data-act="rd-eta-text"]'), 'OK');
  eq('  then I sent it. Start driving', await tap('#actionbar [data-act="start-driving"]'), 'OK');
  ok('  and the drive page has no question left', !/Did Sam get your arrival text\?/.test(await text()));

  console.log('\n== 5. the meter at the door, the envelope at payment ==');
  await jump('moisture');
  const t5 = await text();
  ok('the moisture page: hand Sam the HSF moisture meter', /Hand Sam the HSF moisture meter\. They pick any piece and take the reading themselves\./.test(t5), t5.slice(0, 400));
  await shot('practice-gear-03-moisture-390');
  await jump('payment', `s.result.payMethod = 'CASH';`);
  ok('cash: it goes in the HSF payment envelope', /Do not count the cash in front of them\. It goes in the HSF payment envelope\./.test(await text()));
  await shot('practice-gear-04-cash-390');
  await jump('payment', `s.result.payMethod = 'CHECK';`);
  ok('check: it goes in the HSF payment envelope', /Made out to High School Firewood\. It goes in the HSF payment envelope\./.test(await text()));

  console.log('\n== 6. the thank-you page in Practice ==');
  /* A fresh typical stop, walked from the count through the real controls (as practice-walk does). */
  await toMenu();
  await tap('[data-act="practice-start"][data-scenario="typical"]'); await wait(300);
  await jump('count');
  const target = Number(await js(`((document.querySelector('[data-of="0"]') || {}).textContent || '0 of 0').split(' of ')[1]`));
  await js(`(function(){ var i = document.getElementById('rdload-' + HSFApp.getShift().stops[0].id + '-0'); i.value = '${target}'; return 1; })()`);
  await tap('[data-act="rd-count-load"]');
  await tap('#actionbar [data-act="rd-count-done"]');
  await tap('#actionbar [data-act="visual-set"][data-v="MATCHES"]');
  await tap('[data-key="cleanup"]');
  await js(`(function(){ var inp = document.querySelector('.rd-cam-input'); var c = document.createElement('canvas'); c.width = 4; c.height = 4;
    return new Promise(function (res) { c.toBlob(function (b) { var dt = new DataTransfer(); dt.items.add(new File([b], 'a.jpg', { type: 'image/jpeg' }));
      inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true })); res(1); }, 'image/jpeg'); }); })()`); await wait(500);
  ok('the photo page says it saves by itself in Practice', /PRACTICE: on a route this photo saves to HSF by itself\. Nothing to send\./.test(await text()));
  await tap('#actionbar [data-act="step-next"]');
  await tap('#actionbar [data-act="rd-shown"]');
  await tap('.rd-choice[data-v="CASH"]');
  await tap('[data-act="rd-pay-exact"]');
  await tap('#actionbar [data-act="step-next"]');
  await tap('#actionbar .btn--primary[data-act="rd-review"]');
  await tap('.rd-choice[data-act="review-agreed"][data-v="scanned"]');
  await tap('#actionbar [data-act="rd-referral"][data-v="no"]');
  await tap('#actionbar [data-act="flow-pulledaway"]');
  const t6 = await text();
  ok('it is the thank-you page', /Text Sam thank you/.test(t6), t6.slice(0, 300));
  ok('  with no "The after photo is not sent yet" (Practice said it saves by itself)', !/after photo is not sent yet/i.test(t6) && !(await has('[data-act="rd-photo-sent"]')), t6.slice(0, 400));
  await shot('practice-gear-05-thankyou-390');

  console.log('\n== 7. the Senior practice customer ==');
  await toMenu();
  eq('the Senior delivery starts', await tap('[data-act="practice-start"][data-scenario="senior"]'), 'OK'); await wait(400);
  const strip = await js(`(function(){ var c = document.querySelector('#main [data-contact-strip] .rd-contact-name'); return c ? c.textContent : ''; })()`);
  eq('  the strip names a person', strip, 'Tom');
  ok('  and the page never says "Text The"', !/Text The\b/.test(await text()));
  await tap('[data-act="practice-exit"]');
} catch (e) {
  failures++; console.log('FAIL the suite threw: ' + (e && e.stack || e));
} finally {
  try { chrome.close(); } catch {}
  server.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
