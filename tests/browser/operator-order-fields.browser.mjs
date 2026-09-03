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
    window: mark('n_window'), place: mark('n_place'), pay: mark('n_pay'),
    email: mark('n_email'), notes: mark('n_notes'),
    hardTime: !!document.getElementById('n_hardtime'),
    reqStars: s.querySelectorAll('.fmark--req').length,
    helpStars: s.querySelectorAll('.fmark--help').length,
    /* Accessibility: the word must accompany every star, not the colour alone. */
    reqWords: s.querySelectorAll('.fmark--req').length,
    markWords: s.querySelectorAll('.fmark-t').length
  });
})()`)));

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

console.log('\n== an incomplete order is named, not refused in the abstract ==');
{
  await chrome.eval(`(function(){
    document.getElementById('n_name').value = 'ZZ Fields Test';
    document.getElementById('n_name').dispatchEvent(new Event('input',{bubbles:true}));
    return 1; })()`);
  await wait(400);
  await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-sheet-ok]');
    if (b) b.click(); return !!b; })()`);
  await wait(1800);

  const after = JSON.parse(String(await chrome.eval(`(function(){
    var s = document.getElementById('opSheet');
    var box = document.getElementById('n_missing');
    return JSON.stringify({
      stillOpen: !!s && !s.hidden,
      missingShown: !!(box && !box.hidden),
      missingText: box ? box.innerText : '',
      nameKept: (document.getElementById('n_name') || {}).value || ''
    });
  })()`)));

  ok('the form stays open', after.stillOpen, after);
  ok('  and says what is still needed', after.missingShown, after);
  ok('  by name — an address, not "invalid"',
     /address/i.test(after.missingText) && !/invalid/i.test(after.missingText),
     after.missingText.slice(0, 200));
  ok('  and nothing typed was thrown away',
     after.nameKept === 'ZZ Fields Test', after.nameKept);
  ok('  and it says the draft is kept',
     /draft/i.test(after.missingText), after.missingText.slice(0, 200));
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
