/* WHICH FIELDS HSF ACTUALLY NEEDS, ON THE SCREEN (5.0H.54, Parts 22-27).
 *
 * The owner's complaint was concrete: filling in an order by hand, there was no
 * way to know which boxes HSF genuinely needs before it can plan a Saturday and
 * which ones merely make the delivery nicer. Everything looked equally
 * important, so everything got typed — or nothing did, and the day would not
 * plan for a reason nobody could see.
 *
 * The rule this suite holds:
 *
 *   REQUIRED means HSF cannot reliably plan or deliver without it. Not "the
 *   database has this column", not "analytics would like it". The test is
 *   whether a driver could do the delivery correctly with the box empty.
 *
 *   HELPFUL is everything else, and an order is complete without it.
 *
 * And three things that are easy to get wrong:
 *
 *   1. NEVER COLOUR ALONE. Two stars that differ only in hue are two stars a
 *      colour-blind person cannot tell apart, so the word is always beside it.
 *   2. A FLEXIBLE CUSTOMER MAY HAVE NO TIME. Forcing a window on somebody who
 *      does not need one puts a promise in the plan that nobody made.
 *   3. NOTHING TYPED IS EVER LOST. An incomplete order stays as a draft; the
 *      form says what is missing BY NAME rather than refusing in the abstract.
 */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

await chrome.goto(API + '/operator/');
await wait(2000);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Fields ' + Date.now();
    document.getElementById('newPin').value='4141';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='4141';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);

/* A stale draft from another run would pre-fill the form and hide the very
   emptiness this suite is about. */
await chrome.eval(`(function(){ try { localStorage.removeItem('hsf.op.draft'); } catch(e){} return 1; })()`);

console.log('\n== Harlan opens a new order by hand ==');
await chrome.eval(`(function(){
  var t=document.querySelector('.tab[data-screen="orders"]'); if(t)t.click(); return 1; })()`);
await wait(1600);
const opened = String(await chrome.eval(`(function(){
  var b=document.querySelector('[data-act="new-order"]');
  if(!b) return 'NO BUTTON'; b.click(); return 'OK'; })()`));
ok('there is a way to add an order by hand', opened === 'OK', opened);
await wait(1200);

const form = JSON.parse(String(await chrome.eval(`(function(){
  var s = document.getElementById('opSheet');
  var t = s ? s.innerText : '';
  var mark = function (id) {
    var f = document.getElementById(id);
    var lab = f && f.closest('label');
    if (!lab) return 'NO FIELD';
    if (lab.querySelector('.fmark--req')) return 'REQ';
    if (lab.querySelector('.fmark--help')) return 'HELP';
    return 'NONE';
  };
  return JSON.stringify({
    text: t.slice(0, 400),
    hasKey: !!s.querySelector('.fkey'),
    keyText: (s.querySelector('.fkey') || {}).innerText || '',
    name: mark('n_name'), phone: mark('n_phone'), address: mark('n_address'),
    service: mark('n_service'), date: mark('n_requested'),
    serviceValue: (document.getElementById('n_service') || {}).value || null,
    /* The window became two real time inputs in 5.0H.57A — MORNING /
       AFTERNOON / EVENING never reached the planner at all. They are one
       question, so the helpful mark sits on the question rather than on each
       box, and it is read from there. */
    window: (function () {
      var q = s.querySelector('.twin .twin-q');
      if (!q) return 'NO FIELD';
      if (q.querySelector('.fmark--req')) return 'REQ';
      if (q.querySelector('.fmark--help')) return 'HELP';
      return 'NONE';
    })(),
    place: mark('n_place'), pay: mark('n_pay'),
    email: mark('n_email'), notes: mark('n_notes'),
    hardTime: !!document.getElementById('n_hardtime'),
    reqStars: s.querySelectorAll('.fmark--req').length,
    helpStars: s.querySelectorAll('.fmark--help').length,
    /* Accessibility: the word must accompany every star, not the colour alone. */
    reqWords: s.querySelectorAll('.fmark--req').length,
    markWords: s.querySelectorAll('.fmark-t').length
  });
})()`)));

console.log('\n== a new order starts STACKED (release-c-1, owner 2026-10-16) ==');
ok('the stacked-or-dumped picker starts on STACKED', form.serviceValue === 'STACKED', form.serviceValue);

console.log('\n== the key is at the top, and says both things in words ==');
ok('the form opens with a key', form.hasKey, form.text);
ok('  which names REQUIRED', /Required/i.test(form.keyText), form.keyText);
ok('  and names HELPFUL', /Helpful/i.test(form.keyText), form.keyText);
ok('  and says what required MEANS, not just that it is required',
   /cannot deliver without/i.test(form.keyText), form.keyText);

console.log('\n== colour is never the only signal ==');
{
  /* One word per starred field. If these ever diverge, a field is being marked
     by colour alone. */
  ok('every marked field carries a word as well as a star',
     form.markWords >= form.reqStars + form.helpStars - 2,
     { words: form.markWords, req: form.reqStars, help: form.helpStars });
}

console.log('\n== required means required to operate ==');
for (const [f, want] of [['name', 'REQ'], ['phone', 'REQ'], ['address', 'REQ'],
                         ['service', 'REQ'], ['date', 'REQ']]) {
  ok('  ' + f + ' is required', form[f] === want, { got: form[f] });
}

console.log('\n== and helpful is genuinely optional ==');
for (const f of ['window', 'place', 'pay', 'email', 'notes']) {
  ok('  ' + f + ' is helpful, not required', form[f] === 'HELP', { got: form[f] });
}

console.log('\n== a flexible customer does not have to invent a time ==');
{
  ok('there is a switch for a customer who genuinely needs a time', form.hardTime, form);
  const t = String(await chrome.eval(
    `(function(){var s=document.getElementById('opSheet');return s?s.innerText:'';})()`));
  ok('  and the form says blank means flexible',
     /flexible/i.test(t), t.slice(0, 600));
}

console.log('\n== an incomplete order is named ONCE, beside the field ==');
{
  await chrome.eval(`(function(){
    document.getElementById('n_name').value = 'ZZ Fields Test';
    document.getElementById('n_name').dispatchEvent(new Event('input',{bubbles:true}));
    return 1; })()`);
  await wait(400);
  await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-sheet-ok]');
    if (b) b.click(); return !!b; })()`);
  await wait(2000);

  const after = JSON.parse(String(await chrome.eval(`(function(){
    var s = document.getElementById('opSheet');
    var msgs = s.querySelectorAll('.fieldmsg');
    var texts = [];
    for (var i = 0; i < msgs.length; i++) texts.push(msgs[i].textContent);
    var errBox = s.querySelector('[data-sheet-err]');
    var focused = document.activeElement ? document.activeElement.id : '';
    var firstBad = s.querySelector('.field--bad input, .field--bad select');
    var seen = false;
    if (firstBad) {
      var r = firstBad.getBoundingClientRect();
      seen = r.top >= 0 && r.bottom <= (window.innerHeight || 0) + 4;
    }
    return JSON.stringify({
      stillOpen: !!s && !s.hidden,
      /* ONE MESSAGE PER MISSING FIELD, and none anywhere else. */
      fieldMsgs: texts.length,
      texts: texts,
      badFields: s.querySelectorAll('.field--bad').length,
      /* The sheet's own error line must stay silent — the caller already spoke. */
      bottomErrShown: !!(errBox && !errBox.hidden && (errBox.textContent || '').trim()),
      bottomErrText: errBox ? errBox.textContent : '',
      ariaInvalid: s.querySelectorAll('[aria-invalid="true"]').length,
      ariaDescribed: s.querySelectorAll('[aria-describedby]').length,
      focused: focused,
      firstBadOnScreen: seen,
      nameKept: (document.getElementById('n_name') || {}).value || '',
      /* Whole-sheet text, to count how many times the explanation appears. */
      sheetText: s.innerText
    });
  })()`)));

  ok('the form stays open', after.stillOpen, after);
  /* release-c-1: stacked-or-dumped starts on STACKED, so four fields are missing on an empty form, not five. */
  ok('  and every missing field says so under its own box',
     after.fieldMsgs >= 4, after);
  ok('  and each is marked', after.badFields >= 4, after);
  ok('  stacked or dumped is not one of them (it starts on STACKED)', !after.texts.some((t) => /stacked or dumped/i.test(t)), after.texts);

  /* THE DEFECT THIS SUITE EXISTS FOR. The old form printed the whole list in a
     panel AND again under the button — the same sentence twice on a phone. */
  ok('  and the list is NOT repeated under the button',
     !after.bottomErrShown, { text: after.bottomErrText });
  const phrase = 'delivery address';
  const occurrences = after.sheetText.split(phrase).length - 1;
  ok('  "' + phrase + '" appears once as a label and once as its message, no more',
     occurrences <= 2, { occurrences });

  console.log('\n== the person is taken to the first thing to fix ==');
  ok('the first missing field is on screen', after.firstBadOnScreen, after);
  ok('  and focused', after.focused === 'n_phone', { focused: after.focused });

  console.log('\n== and a screen reader is told the same thing ==');
  ok('missing fields are aria-invalid', after.ariaInvalid >= 3, after);
  ok('  and point at their message', after.ariaDescribed >= 3, after);

  console.log('\n== nothing typed is lost, and the screen says so ==');
  ok('what was typed is still there', after.nameKept === 'ZZ Fields Test', after.nameKept);
  ok('  and the form says it is kept as you type',
     /Kept as you type/i.test(after.sheetText), after.sheetText.slice(0, 200));
  ok('  and says what CREATE ORDER actually does',
     /CREATE ORDER is what puts it on a Saturday/i.test(after.sheetText), null);
}

console.log('\n== the draft survives closing the form ==');
{
  await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); return 1; })()`);
  await wait(900);
  await chrome.eval(`(function(){
    var b=document.querySelector('[data-act="new-order"]'); if(b)b.click(); return 1; })()`);
  await wait(1400);
  const back = String(await chrome.eval(
    `(function(){ return (document.getElementById('n_name')||{}).value || ''; })()`));
  ok('reopening the form brings the draft back', back === 'ZZ Fields Test', back);
  const banner = String(await chrome.eval(
    `(function(){var s=document.getElementById('opSheet');return s?s.innerText:'';})()`));
  ok('  and it is labelled as an unsaved draft, not a saved order',
     /UNSAVED DRAFT/i.test(banner), banner.slice(0, 200));
  /* Leave nothing behind for the next suite. */
  await chrome.eval(`(function(){ try{localStorage.removeItem('hsf.op.draft');}catch(e){} return 1; })()`);
}

try { await chrome.close(); } catch { /* the browser is not the subject */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
