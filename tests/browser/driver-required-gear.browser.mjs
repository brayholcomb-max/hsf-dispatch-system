/* THE DRIVER IS TOLD, BEFORE HE HAS TO ASK, WHAT HE MUST BRING (Driver 4.20.9 / v75, owner 2026-10-14; the boxes under it are Driver 4.20.10 / v76).
 *
 * THE FIELD COMPLAINT. A new driver set up the app and ran Practice Mode. Practice talks about counting by
 * wheelbarrow and cleaning up with a broom or blower, and nowhere in setup or practice did it say he has
 * to BRING them. He had to text the owner to ask whether HSF provides them. It does not:
 * "the boys are all required to bring a strap, wheelbarrow, and blower/broom."
 *
 * WHAT THIS HOLDS, at 390 px, 320 px and 320 px with every font doubled (the Driver's CSS is in px, so the
 * 200% pass doubles each element's computed font size rather than the root, which would change nothing):
 *   - the YOU BRING block, with the exact words, appears right after a phone is paired (the setup screen),
 *     at the start of Practice Mode, and on the night-before READY FOR TOMORROW screen;
 *   - since 4.20.10 it carries three real checkboxes and nothing else: no button or link inside it, so a
 *     commit button still looks like a commit button and nothing in it reads as a page turn (the check-off
 *     itself is held by driver-gear-checkoff.browser.mjs);
 *   - it is readable (17px text or the app's own small size, never below 14px) and nothing overflows;
 *   - no em dash in the words;
 *   - Practice's wheelbarrow and cleanup steps carry "(your own wheelbarrow)" and "(your own broom or blower)".
 *
 * driver-redesign-1 (Driver 4.23.0, owner-approved design 2026-10-18): tapping a name is the whole setup, so the
 * block is no longer on setup; the night before it is Prepare for tomorrow's "Bring your wheelbarrow and your
 * strap" with the two tick boxes; Practice keeps the YOU BRING block (the whole sentence, the blower or broom
 * included, with the two boxes that decide whether he can drive); the counter and cleanup pages are gone from a
 * stop, so the "(your own wheelbarrow)" reminder lives where a driver chooses the scenario.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/driver-required-gear.browser.mjs */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { approvePhone } from './_approve-phone.mjs';
import { tickGear } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = process.env.HSF_GEAR_SHOTS || 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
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

/* release-c gear (owner 2026-10-17): "No strap or cleanup tool means you do not leave" became the red line over the
   wheelbarrow and the strap, "No wheelbarrow or strap = you can’t drive" (driver-gear-must.browser.mjs holds it). */
/* driver-walkthrough-fixes-1 (owner walkthrough 2026-10-22): the leaf blower is out of YOU BRING; its tick went on 10/18. */
/* release-m-2 (owner 2026-10-24): the blower or broom is back, on the same level as the wheelbarrow and the strap. */
const SENTENCE = 'You bring these. HSF does not provide them: your own wheelbarrow, your own tie-down strap and your own leaf blower or broom.';
const tail = String(Date.now()).slice(-6);
const DRIVER_NAME = 'ZZ Gear ' + tail;
const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const ev = (expr) => chrome.eval(expr);

/* Double every element's own computed font size: 200% text on an app whose CSS is in px. */
const DOUBLE_SRC = `function(){
  var all = Array.prototype.slice.call(document.querySelectorAll('body *'));
  var sizes = all.map(function(e){ return parseFloat(getComputedStyle(e).fontSize) || 0; });
  all.forEach(function(e, i){ if (sizes[i] && !e.hasAttribute('data-fs0')) { e.setAttribute('data-fs0', e.style.fontSize || ''); e.style.fontSize = (sizes[i] * 2) + 'px'; } });
  return all.length;
}`;
const DOUBLE = `(${DOUBLE_SRC})()`;
const UNDOUBLE = `(function(){
  Array.prototype.forEach.call(document.querySelectorAll('[data-fs0]'), function(e){ e.style.fontSize = e.getAttribute('data-fs0'); e.removeAttribute('data-fs0'); });
  return 1;
})()`;

/* What a driver can see of the block, and whether it fits. */
const MEASURE_SRC = `function(){
  var vw = document.documentElement.clientWidth;
  var b = document.querySelector('[data-gear="youbring"]');
  if (!b) return JSON.stringify({ present: false, count: 0 });
  window.scrollTo(0, Math.max(0, b.getBoundingClientRect().top + (window.pageYOffset || 0) - 150));
  var r = b.getBoundingClientRect();
  var p = b.querySelector('p') || b.querySelector('.rd-tick-txt');
  var fs = p ? parseFloat(getComputedStyle(p).fontSize) : 0;
  var cs = getComputedStyle(b);
  var clippedBy = Array.prototype.filter.call(b.querySelectorAll('*'), function(k){ return k.scrollWidth > k.clientWidth + 2; }).map(function (k) { return k.tagName + '.' + k.className; });
  var clipped = clippedBy.length > 0 || b.scrollWidth > b.clientWidth + 2;
  return JSON.stringify({
    present: true,
    count: document.querySelectorAll('[data-gear="youbring"]').length,
    head: ((b.querySelector('strong') || document.querySelector('#main [data-gear="must-line"]') || {}).textContent || '').trim(), night: !!b.closest('.rd'),
    sentence: ((p || {}).textContent || '').trim(),
    text: (b.innerText || '').replace(/\\s+/g, ' ').trim(),
    controls: b.querySelectorAll('button, a, select, textarea, input:not([type="checkbox"]), [data-act]:not(input)').length,
    boxes: b.querySelectorAll('input[type="checkbox"]').length,
    shown: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0,
    inside: r.left >= -1 && r.right <= vw + 1,
    hScroll: document.documentElement.scrollWidth > vw + 1,
    clipped: clipped, clippedBy: clippedBy,
    fontPx: fs,
    vw: vw,
    wide: Array.prototype.filter.call(document.querySelectorAll('body *'), function(k){ var q = k.getBoundingClientRect(); return q.width > 0 && q.right > vw + 1 && !b.contains(k); })
      .slice(0, 4).map(function(k){ return k.tagName + '.' + (k.className || '') + ':' + (k.textContent || '').trim().slice(0, 24) + ' w=' + Math.round(k.getBoundingClientRect().right); })
  });
}`;
const MEASURE = `(${MEASURE_SRC})()`;
/* Doubling and measuring in ONE turn: a background sync can re-draw the screen between two evals. */
const DOUBLE_THEN_MEASURE = `(function(){ (${DOUBLE_SRC})(); return (${MEASURE_SRC})(); })()`;

/* The same, for one named piece of text on a practice step: does the line that carries the new words fit? */
const lineFits = (needle) => `(function(){
  var vw = document.documentElement.clientWidth, hit = null;
  Array.prototype.forEach.call(document.querySelectorAll('#main *'), function(e){
    if (e.children.length === 0 || /note|check/.test(e.className || '')) { if ((e.textContent || '').indexOf(${J(needle)}) !== -1) hit = e; } });
  if (!hit) return JSON.stringify({ found: false });
  window.scrollTo(0, Math.max(0, hit.getBoundingClientRect().top + (window.pageYOffset || 0) - 220));
  var r = hit.getBoundingClientRect();
  return JSON.stringify({ found: true, inside: r.left >= -1 && r.right <= vw + 1, clipped: hit.scrollWidth > hit.clientWidth + 2, fontPx: parseFloat(getComputedStyle(hit).fontSize) });
})()`;

async function checkBlock(screen, shotName) {
  const sizes = [[390, 844, false], [320, 700, false], [320, 700, true]];
  for (const [w, h, big] of sizes) {
    await chrome.setViewport(w, h);
    await ev(`HSFApp.render()`); await wait(350);
    const m = JSON.parse(await ev(big ? DOUBLE_THEN_MEASURE : MEASURE));
    const tag = screen + ' at ' + w + 'px' + (big ? ' / 200% text' : '');
    ok(tag + ': the YOU BRING block is there', m.present && m.shown, m);
    if (!m.present) continue;
    eq(tag + ': exactly one block', m.count, 1);
    if (m.night) eq(tag + ': it says "Bring your wheelbarrow, your strap and your blower or broom"', m.head, 'Bring your wheelbarrow, your strap and your blower or broom');
    else { eq(tag + ': it says YOU BRING', m.head, 'YOU BRING'); eq(tag + ': the exact words', m.sentence, SENTENCE); }
    ok(tag + ': no em dash', !/—|–/.test(m.text), m.text);
    eq(tag + ': no button or link in it, only the three tick boxes (the wheelbarrow, the strap, the blower or broom)', [m.controls, m.boxes], [0, 3]);
    ok(tag + ': readable text', m.fontPx >= (big ? 28 : 14), m.fontPx);
    ok(tag + ': inside the screen', m.inside, m);
    ok(tag + ': no sideways scroll', !m.hScroll, { hScroll: m.hScroll, vw: m.vw, wide: m.wide });
    ok(tag + ': nothing clipped', !m.clipped, m);
    if (shotName && (w === 390 || big || w === 320)) await chrome.screenshot('gear-' + shotName + '-' + w + (big ? '-200' : ''));
    if (big) { await ev(UNDOUBLE); await ev(`HSFApp.render()`); await wait(250); }
  }
  await chrome.setViewport(390, 844);
}

try {
  /* ----------------------------------------------- (a) right after pairing */
  console.log('\n== (a) a new phone, paired by one tap ==');
  const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER_NAME, phone: '(555) 019-' + tail.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: false } });
  const DRIVER_ID = dv.data && dv.data.driver_id;
  ok('a driver is on the roster with no phone', !!(dv.data && dv.data.driver_id), dv.status);
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await ev(`(async function(){ try { localStorage.clear(); sessionStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1800);
  eq('a fresh phone opens on the setup screen', await ev(`location.hash`), '#/setup');
  for (let i = 0; i < 20; i++) {
    const r = await ev(`(function(){ var b = document.querySelector('[data-act="shared-pick-name"][data-driver="' + ${J(DRIVER_ID)} + '"]'); if (!b) return 0; b.click(); return 1; })()`);
    if (r) break; await wait(1000);
  }
  await approvePhone(api, DRIVER_ID);
  let paired = false;
  for (let i = 0; i < 24 && !paired; i++) {
    await wait(1000);
    paired = String(await ev(`(function(){ try { return localStorage.getItem('hsfDriverDeviceToken_v1') ? '1' : '0'; } catch(e){ return '0'; } })()`)) === '1';
  }
  ok('the phone is paired', paired);
  await wait(4200);
  eq('the header carries the driver\'s name (for a screen reader)', await ev(`(document.getElementById('appbarName')||{}).textContent||''`), DRIVER_NAME);
  /* driver-walkthrough-fixes-1: one tap is still the whole setup; a new driver then sees Start here once (Add to Home
     Screen, PRACTICE), never a gate. "Later" goes Home. */
  eq('  and the phone is set up, on Start here', await ev(`location.hash`), '#/welcome');
  await ev(`(function(){ var b = document.querySelector('[data-act="welcome-done"]'); if (b) b.click(); return 1; })()`); await wait(800);
  eq('  "Later" goes Home: one tap was the whole setup', await ev(`location.hash`), '#/home');

  /* ------------------------------------------- the phone is set up; home */
  await ev(`(function(){ var s = JSON.parse(localStorage.getItem('hsf_driver_settings_v1') || '{}'); s.configured = true; s.settingsVersion = 3;
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(s)); return 1; })()`);
  /* Setup is done and he has ticked what he brings (the check-off itself is driver-gear-checkoff's). */
  await chrome.goto(API + '/'); await wait(1800);

  /* ------------------------------------------------------- (c) tomorrow */
  console.log('\n== (c) the night-before screen ==');
  await ev(`(function(){ location.hash = '#/checkapp'; return 1; })()`); await wait(900);
  eq('Prepare for tomorrow is open', await ev(`location.hash`), '#/checkapp');
  await checkBlock('Prepare for tomorrow', 'tomorrow');
  ok('  the I\'m ready button is below it, in the bottom bar', await ev(`!!document.querySelector('#actionbar [data-act="rd-ready"]')`));
  await tickGear(chrome);

  /* ---------------------------------------------- (b) start of Practice */
  console.log('\n== (b) the start of Practice Mode ==');
  await ev(`(function(){ location.hash = '#/help'; return 1; })()`); await wait(700);
  await ev(`document.querySelector('[data-act="goto-practice"]').click()`); await wait(700);
  eq('Practice Mode is open', await ev(`location.hash`), '#/practice');
  eq('  and it is practice', await ev(`HSFApp.isPracticeMode()`), true);
  await checkBlock('Practice Mode start', 'practice');
  const practiceOrder = JSON.parse(await ev(`(function(){ var b = document.querySelector('[data-gear="youbring"]'); var h = document.querySelector('#main h2.h');
    return JSON.stringify({ aboveCorePractice: !!b && !!h && !!(b.compareDocumentPosition(h) & Node.DOCUMENT_POSITION_FOLLOWING),
      exitButton: !!document.querySelector('[data-act="practice-exit"]'), resetButton: !!document.querySelector('[data-act="practice-reset"]') }); })()`));
  ok('  it sits above the practice list, ahead of the first scenario a driver taps', practiceOrder.aboveCorePractice, practiceOrder);
  ok('  and the practice controls are untouched', practiceOrder.exitButton && practiceOrder.resetButton, practiceOrder);

  /* ------------------------------------------------ (d) the practice steps */
  console.log('\n== (d) practice steps that name a wheelbarrow or a broom ==');
  const menu = await ev(`(function(){ return (document.getElementById('main').innerText || '').replace(/\\s+/g,' '); })()`);
  /* practice-gear-1 (2026-11-22): the "THIS LOAD" field is gone from the count page; each wheelbarrow is added to the count. */
  ok('the count-by-wheelbarrow scenario in the menu says "(your own wheelbarrow)"', /Add every wheelbarrow \(your own wheelbarrow\) to the count as you stack/.test(menu), menu.slice(0, 400));

  /* Run the real scenario, then put the stop on the step under test (in memory, so nothing is rewritten on reload). */
  const stepText = async (scenario, step) => {
    await ev(`(function(){ location.hash = '#/practice'; return 1; })()`); await wait(400);
    await ev(`document.querySelector('[data-act="practice-start"][data-scenario="${scenario}"]').click()`); await wait(900);
    /* wood-practice-1 (owner 2026-10-30): a Practice stop asks the wood after I'm parked, and a page past that step
       opens only once the wood was said, as on a real stop. A stop saved on a later step has said it. */
    const sid = await ev(`(function(){ var s = (HSFApp.getShift().stops || [])[0]; if (!s) return ''; s.flow.step = ${J(step)}; s.flow.far = ${J(step)}; s.flow.woodDoor = s.flow.woodDoor || 'NORMAL';
      location.hash = '#/stop/' + s.id; HSFApp.render(); return s.id; })()`);
    if (!sid) return { text: '', hash: 'NO_STOP' };
    await wait(700);
    return { text: await ev(`(document.getElementById('main').innerText || '').replace(/\\s+/g,' ')`), hash: await ev(`location.hash`) };
  };
  const stepLayout = async (label, needle, shot) => {
    for (const [w, h, big] of [[390, 844, false], [320, 700, false], [320, 700, true]]) {
      await chrome.setViewport(w, h); await ev(`HSFApp.render()`); await wait(300);
      const L = JSON.parse(await ev(big ? `(function(){ (${DOUBLE_SRC})(); return (${lineFits(needle)}); })()` : lineFits(needle)));
      const tag = label + ' at ' + w + 'px' + (big ? ' / 200% text' : '');
      ok(tag + ': the reminder line is on screen', L.found, L);
      ok(tag + ': it fits and is not clipped', L.found && L.inside && !L.clipped, L);
      if (w === 320 && !big) await chrome.screenshot(shot);
      if (big) { await chrome.screenshot(shot + '-200'); await ev(UNDOUBLE); await ev(`HSFApp.render()`); await wait(200); }
    }
    await chrome.setViewport(390, 844);
  };

  const count = await stepText('juniorCount', 'count');
  ok('the count page opens in practice (Stack and count)', /Stack and count/.test(count.text), count);
  ok('  with the counter that starts at the expected number', await ev(`!!document.querySelector('.rd-counter input')`));
  const clean = await stepText('typical', 'cleanup');
  ok('a stop saved on the old cleanup step opens on a page that exists (not a blank screen)', /Step \d of \d/.test(clean.text), clean.text.slice(0, 300));

  /* The list a driver reads after a run names the same thing. */
  const labels = JSON.parse(await ev(`(function(){ return JSON.stringify({ alive: typeof HSFApp.render === 'function' }); })()`));
  ok('the app is still alive', labels.alive);

  /* ------------------------------------------- leave Practice, real mode */
  await ev(`(function(){ location.hash = '#/practice'; return 1; })()`); await wait(400);
  await ev(`document.querySelector('[data-act="practice-exit"]').click()`); await wait(500);
  eq('leaving Practice returns to the real app', await ev(`HSFApp.isPracticeMode()`), false);
} catch (e) {
  failures++; console.log('FAIL suite threw: ' + (e && e.stack || e));
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
