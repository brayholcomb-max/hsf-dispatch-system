/* TEXTING FROM THE OPERATOR IS TWO SMALL STEPS (owner-review-train-3 C3, 2026-10-09).
 *
 *   Step 1  the customer's name and number, LARGE, with COPY NUMBER.
 *   Step 2  the message, with COPY MESSAGE & OPEN GOOGLE VOICE.
 *   After   the sheet stays up with the number still on it until it is dismissed (DONE); opening Google Voice records
 *           NOTHING and never marks the text sent. The caller asks its own explicit "I SENT IT".
 *
 * Google documents no URL that opens a conversation or compose box for a number, so none is used: the app (googlevoice://)
 * and the web messages page are opened plainly, as before, and the number is always shown and copied.
 *
 * Measured at 390 and 320, and at 200% text (the root font size doubled, as the phone's own setting does; operator.css is rem).
 *
 *   node tests/browser/google-voice-sheet.browser.mjs */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = join(dirname(fileURLToPath(import.meta.url)), 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('NOT RUN — no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
const waitFor = async (expr, ms = 8000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr)) return true; await sleep(150); } return false; };

const MESSAGE = 'Hi Mr. Webb, this is Lyle with High School Firewood. We\'re looking forward to delivering your 3 Juniors tomorrow, for a total of $885. Lowell will be your driver, arriving between 8:00 AM and 2:00 PM, and he\'ll text you an updated arrival time when he leaves the barn with your order. This could change, and we\'ll let you know if it does. Thank you!';
const NAME = 'Mark Webb-Hendricks';
const PHONE = '(770) 555-0142';

/* Everything about the open sheet that a person on a phone would trip over. */
const MEASURE = `(function(){
  var s = document.getElementById('gvSheet'); if (!s) return JSON.stringify({ none: true });
  var vw = window.innerWidth, vh = window.innerHeight, root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  var box = s.getBoundingClientRect();
  var q = function (sel) { return s.querySelector(sel); };
  var rect = function (n) { if (!n) return null; var b = n.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, h: b.height, w: b.width }; };
  var num = q('#gvNumber');
  var buttons = Array.prototype.map.call(s.querySelectorAll('button'), function (b) { var r = b.getBoundingClientRect();
    return { id: b.id, l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height, clipped: b.scrollWidth > b.clientWidth + 1 }; });
  var overlap = [];
  for (var i = 0; i < buttons.length; i++) for (var j = i + 1; j < buttons.length; j++) {
    var a = buttons[i], c = buttons[j];
    if (a.l < c.r - 1 && c.l < a.r - 1 && a.t < c.b - 1 && c.t < a.b - 1) overlap.push([a.id, c.id]); }
  var clip = [];
  Array.prototype.forEach.call(s.querySelectorAll('h2, p, .gv-number'), function (n) { if (n.hidden) return; if (n.scrollWidth > n.clientWidth + 1) clip.push(n.className || n.tagName); });
  return JSON.stringify({ vw: vw, vh: vh, root: root, step: s.getAttribute('data-gv-step'),
    sheet: { l: box.left, r: box.right, t: box.top, b: box.bottom },
    pageSideways: document.documentElement.scrollWidth > vw + 1,
    number: num ? { text: num.textContent, px: parseFloat(getComputedStyle(num).fontSize), r: rect(num), clipped: num.scrollWidth > num.clientWidth + 1 } : null,
    who: q('.gv-who') ? q('.gv-who').textContent : null,
    msg: q('#gvMsg') ? { value: q('#gvMsg').value, r: rect(q('#gvMsg')) } : null,
    buttons: buttons, overlap: overlap, clip: clip,
    scrolls: s.scrollHeight > s.clientHeight + 1, text: s.innerText.replace(/\\s+/g, ' ') });
})()`;
const measure = async () => JSON.parse(await js(MEASURE));
const GEOMETRY = (m, at) => {
  ok(at + ': the sheet is inside the screen sideways and the page does not scroll sideways',
    m.sheet.l >= -0.5 && m.sheet.r <= m.vw + 0.5 && !m.pageSideways, { sheet: m.sheet, vw: m.vw, sideways: m.pageSideways });
  ok(at + ': no text or button is clipped, nothing overlaps', m.clip.length === 0 && m.buttons.every((b) => !b.clipped) && m.overlap.length === 0, { clip: m.clip, overlap: m.overlap });
  ok(at + ': every button is thumb-sized (44px) and inside the sheet', m.buttons.every((b) => b.h >= 43.5 && b.l >= m.sheet.l - 0.5 && b.r <= m.sheet.r + 0.5), m.buttons);
};

try {
  /* ------------------------------------------------------------------ enrol */
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js('(function(){ try { localStorage.clear(); } catch(e){} return 1; })()');
  await chrome.goto(API + '/operator/');
  await sleep(1500);
  const entry = await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle'); if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'GvSheet ${String(Date.now()).slice(-6)}';
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){ r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3000); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', entry);
  ok('the text helper is exposed to the page', await js(`typeof window.__hsfTextInGoogleVoice === 'function'`));

  /* A clipboard that records, a page that stays on a laptop, and a recorder for every request that changes anything. */
  await js(`(function(){
    window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = []; window.__writes = [];
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied.push(t); return Promise.resolve(); } } }); } catch (e) {}
    var f = window.fetch; window.fetch = function (u, o) { var m = String((o && o.method) || 'GET').toUpperCase(); if (m !== 'GET') window.__writes.push(m + ' ' + String(u)); return f.apply(this, arguments); };
    return 1; })()`);
  const start = async () => {
    await js(`(function(){ window.__gvResult = 'pending'; window.__copied = []; window.__hsfGvLog = []; window.__writes = [];
      window.__hsfTextInGoogleVoice(${JSON.stringify(MESSAGE)}, ${JSON.stringify(PHONE)}, ${JSON.stringify(NAME)}).then(function (v) { window.__gvResult = v; }); return 1; })()`);
    return waitFor(`!!document.getElementById('gvSheet')`);
  };
  const click = (id) => js(`(function(){ var b = document.getElementById('${id}'); if (b) b.click(); return !!b; })()`);

  /* ------------------------------------------------ the flow, step by step */
  console.log('\n== the two steps ==');
  ok('TEXT opens the sheet', await start());
  let m = await measure();
  ok('step 1 first: the customer\'s name and the number, written out', m.step === '1' && m.who === NAME && m.number && m.number.text === '770-555-0142', m);
  ok('  the number is LARGE (at least 28px at the normal text size)', m.number.px >= 28, m.number.px);
  ok('  the only things to tap are COPY NUMBER, NEXT and Cancel', m.buttons.map((b) => b.id).join() === 'gvCopyNumber,gvNext,gvCancel', m.buttons.map((b) => b.id));
  ok('  the message is not on this step', !m.msg && !/This could change, and we/.test(m.text), m.text);
  ok('  nothing has been copied or opened yet', (await js('window.__copied.length')) === 0 && (await js('window.__hsfGvLog.length')) === 0);
  await chrome.screenshot('gv-step1-390');
  await click('gvCopyNumber');
  ok('COPY NUMBER copies the ten digits', await waitFor(`window.__copied[0] === '7705550142'`), await js('window.__copied'));
  ok('  and says so on the sheet, with the number still there', await waitFor(`/Number copied/.test(document.getElementById('gvSheet').innerText)`) && /770-555-0142/.test((await measure()).text));
  await click('gvNext');
  m = await measure();
  ok('step 2: the message preview, whole', m.step === '2' && m.msg && m.msg.value === MESSAGE, m.step);
  ok('  with COPY MESSAGE & OPEN GOOGLE VOICE as the big button', m.buttons.some((b) => b.id === 'gvCopyOpen'), m.buttons.map((b) => b.id));
  ok('  and the number still on the sheet', m.number && m.number.text === '770-555-0142', m.number);
  ok('  the message box is read-only and shows every word (no scrolling inside it)', await js(`(function(){ var t = document.getElementById('gvMsg'); return t.readOnly && t.scrollHeight <= t.clientHeight + 2; })()`));
  await chrome.screenshot('gv-step2-390');
  await click('gvBack');
  ok('Back returns to the number', (await measure()).step === '1');
  await click('gvNext');
  await click('gvCopyOpen');
  ok('COPY MESSAGE & OPEN GOOGLE VOICE copies exactly the message', await waitFor(`window.__copied.indexOf(${JSON.stringify(MESSAGE)}) !== -1`), await js('window.__copied'));
  ok('  and opens the Google Voice app (googlevoice://), never sms:', await waitFor(`window.__hsfGvLog[0] === 'googlevoice://'`) && !(await js(`window.__hsfGvLog.some(function (u) { return /^sms:/.test(u); })`)), await js('window.__hsfGvLog'));
  ok('  with the web messages page as the fallback and no number or message put in any link', await waitFor(`window.__hsfGvLog.indexOf('https://voice.google.com/u/0/messages') !== -1`) &&
    (await js('window.__hsfGvLog')).every((u) => u === 'googlevoice://' || u === 'https://voice.google.com/u/0/messages'), await js('window.__hsfGvLog'));
  m = await measure();
  ok('  the sheet STAYS UP with the number on it (not only in a toast)', m.step === 'done' && m.number && m.number.text === '770-555-0142' && m.who === NAME, m);
  ok('  and the number is large here too', m.number.px >= 28, m.number.px);
  ok('  it is not resolved: nothing is marked sent by opening Google Voice', (await js('window.__gvResult')) === 'pending');
  ok('  and no request that changes anything was made', (await js('window.__writes.length')) === 0, await js('window.__writes'));
  ok('  it says nothing is marked sent until he says so', /Nothing is marked sent until you say so/.test(m.text), m.text);
  await chrome.screenshot('gv-done-390');
  await click('gvDone');
  ok('DONE dismisses it and hands back to the caller\'s own "I SENT IT" question (true)', await waitFor(`window.__gvResult === true && !document.getElementById('gvSheet')`), await js('window.__gvResult'));
  ok('  still no request that changes anything', (await js('window.__writes.length')) === 0, await js('window.__writes'));

  console.log('\n== cancelling does nothing at all ==');
  ok('open it again', await start());
  await click('gvCancel');
  ok('Cancel closes it with false, nothing copied, nothing opened', await waitFor(`window.__gvResult === false && !document.getElementById('gvSheet')`) &&
    (await js('window.__copied.length')) === 0 && (await js('window.__hsfGvLog.length')) === 0 && (await js('window.__writes.length')) === 0);

  console.log('\n== a copy that fails does not open Google Voice ==');
  ok('open it', await start());
  await js(`(function(){ Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function () { return Promise.reject(new Error('no')); } } }); return 1; })()`);
  await click('gvNext'); await click('gvCopyOpen');
  ok('it says the copy failed and stays on the message', await waitFor(`/Could not copy the message/.test(document.getElementById('gvSheet').innerText)`), (await measure()).text);
  ok('  and Google Voice was not opened', (await js('window.__hsfGvLog.length')) === 0);
  await click('gvCancel');
  await js(`(function(){ Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied.push(t); return Promise.resolve(); } } }); return 1; })()`);

  console.log('\n== no number on file: one step, the message ==');
  await js(`(function(){ window.__gvResult = 'pending'; window.__copied = []; window.__hsfGvLog = [];
    window.__hsfTextInGoogleVoice('Short message', '', 'No Phone').then(function (v) { window.__gvResult = v; }); return 1; })()`);
  ok('the sheet opens on the message', await waitFor(`!!document.getElementById('gvSheet')`) && (await measure()).step === '2' && !(await measure()).number);
  await click('gvCancel');

  /* ------------------------------------------------ geometry, every width and size */
  for (const [w, px, label] of [[390, 16, '390px'], [320, 16, '320px'], [390, 32, '390px at 200% text'], [320, 32, '320px at 200% text']]) {
    console.log('\n== ' + label + ' ==');
    await chrome.setViewport(w, 844);
    await js(`(function(){ document.documentElement.style.fontSize = '${px}px'; window.dispatchEvent(new Event('resize')); return 1; })()`);
    await sleep(400);
    ok('open', await start());
    m = await measure();
    ok(label + ': the root text size is ' + px + 'px', m.root === px, m.root);
    GEOMETRY(m, label + ' step 1');
    ok(label + ' step 1: the number scales with the text (rem) and is whole on screen', m.number.px >= 1.75 * px && !m.number.clipped && m.number.r.l >= m.sheet.l - 0.5 && m.number.r.r <= m.sheet.r + 0.5, m.number);
    ok(label + ' step 1: COPY NUMBER and NEXT can both be reached', await js(`(function(){ var s = document.getElementById('gvSheet'); s.scrollTop = s.scrollHeight;
      var b = document.getElementById('gvNext').getBoundingClientRect(); var c = document.getElementById('gvCopyNumber').getBoundingClientRect();
      return b.bottom <= window.innerHeight + 1 && b.top >= 0 && c.top >= -1; })()`), await measure());
    await js(`document.getElementById('gvSheet').scrollTop = 0; 1`);
    await chrome.screenshot('gv-step1-' + w + '-' + px);
    await click('gvNext');
    m = await measure();
    GEOMETRY(m, label + ' step 2');
    ok(label + ' step 2: the whole message is readable (the box shows every word)', await js(`(function(){ var t = document.getElementById('gvMsg'); return t.scrollHeight <= t.clientHeight + 2; })()`), m.msg);
    ok(label + ' step 2: COPY MESSAGE & OPEN GOOGLE VOICE can be reached by scrolling the sheet', await js(`(function(){ var s = document.getElementById('gvSheet'); s.scrollTop = s.scrollHeight;
      var b = document.getElementById('gvCopyOpen').getBoundingClientRect(); return b.bottom <= window.innerHeight + 1 && b.top >= 0; })()`));
    await js(`document.getElementById('gvSheet').scrollTop = 0; 1`);
    await chrome.screenshot('gv-step2-' + w + '-' + px);
    await click('gvCopyOpen');
    ok(label + ': after opening, the sheet is still up', await waitFor(`document.getElementById('gvSheet') && document.getElementById('gvSheet').getAttribute('data-gv-step') === 'done'`));
    m = await measure();
    GEOMETRY(m, label + ' after opening');
    ok(label + ' after opening: the number is whole on screen', m.number && !m.number.clipped && m.number.r.l >= m.sheet.l - 0.5 && m.number.r.r <= m.sheet.r + 0.5 && m.number.r.t >= 0, m.number);
    await chrome.screenshot('gv-done-' + w + '-' + px);
    await click('gvDone');
    await waitFor(`!document.getElementById('gvSheet')`);
  }
} finally {
  chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
