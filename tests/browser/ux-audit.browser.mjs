/* THE MECHANICAL UX DEFECTS, MEASURED RATHER THAN EYEBALLED (5.0H.70).

   Screenshots have repeatedly caught things the DOM tests missed — a textarea
   that hid its own last line, a card headed "DAY-BEFORE UPDATE" for a first
   message, two red cards competing to be the one next action. But a person
   reviewing forty images misses the mechanical faults precisely because they
   are boring: four pixels of horizontal overflow, a 38-point touch target, a
   button hidden behind the bottom nav at 320.

   So this measures the boring ones across every width HSF actually meets, and
   leaves the judgement calls to a human looking at the pictures.

   WHAT IT CHECKS, on every screen it visits:
     - no horizontal overflow at any width
     - no text clipped by its own container
     - no textarea hiding its last line
     - every touch target at least 44x44 (Apple's own floor)
     - nothing interactive hidden behind the fixed bottom nav
     - no two competing dominant actions on one screen
     - no shouted paragraph (a sentence in all caps is a label, not prose)

     node tests/browser/ux-audit.browser.mjs */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

/* The widths HSF actually meets: the smallest iPhone still in use, the common
   ones, and the largest. */
const WIDTHS = [320, 375, 390, 430];

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* One measurement pass over whatever is currently on screen. Returns findings
   rather than throwing, so one bad screen does not hide the rest. */
const AUDIT = `(function(){
  var out = { overflow: null, clipped: [], smallTargets: [], underNav: [],
              dominant: [], shouted: [], textareas: [] };

  out.overflow = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);

  /* The fixed bottom bar, if this app has one. */
  var nav = document.getElementById('tabs') || document.querySelector('.tabbar, .bottomnav');
  var navTop = null;
  if (nav) {
    var nr = nav.getBoundingClientRect();
    if (nr.height > 0 && (window.innerHeight - nr.bottom) < 4) navTop = nr.top;
  }

  var vis = function(e){
    if (!e) return false;
    var s = getComputedStyle(e);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    var r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  Array.prototype.forEach.call(document.querySelectorAll('button, a[href], [role="button"]'), function(b){
    if (!vis(b)) return;
    var r = b.getBoundingClientRect();
    var label = (b.textContent||'').trim().slice(0,34);
    if (!label) return;
    /* APPLE'S OWN FLOOR IS 44x44. A control smaller than that is a control a
       thumb misses, and every one of these is pressed in a driveway. */
    if (r.width < 44 || r.height < 44) out.smallTargets.push({ label: label, w: Math.round(r.width), h: Math.round(r.height) });
    if (navTop !== null && r.top < navTop && r.bottom > navTop) out.underNav.push({ label: label });
  });

  /* TEXT CLIPPED BY ITS OWN BOX. scrollHeight beyond clientHeight on an element
     that does not scroll means a person cannot read all of it. */
  Array.prototype.forEach.call(document.querySelectorAll('p, h1, h2, h3, div, span, li, button'), function(e){
    if (!vis(e)) return;
    if (e.children.length) return;                    // leaf text only
    var s = getComputedStyle(e);
    if (s.overflow === 'auto' || s.overflow === 'scroll' || s.overflowY === 'auto') return;
    var t = (e.textContent||'').trim();
    if (!t) return;
    if (e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2) {
      out.clipped.push({ text: t.slice(0,40), sh: e.scrollHeight, ch: e.clientHeight });
    }
    /* A SHOUTED PARAGRAPH. A short label may be uppercase; a sentence should
       not be. Measured on length so a pill is never flagged. */
    if (t.length > 45 && t === t.toUpperCase() && /[A-Z]{6}/.test(t)) {
      out.shouted.push(t.slice(0,60));
    }
  });

  Array.prototype.forEach.call(document.querySelectorAll('textarea'), function(ta){
    if (!vis(ta)) return;
    out.textareas.push({ clipped: ta.scrollHeight > ta.clientHeight + 2,
                         rows: ta.getAttribute('rows') });
  });

  /* TWO COMPETING DOMINANT ACTIONS. The one-next-action rule: at most one
     primary call to action visible at a time. */
  Array.prototype.forEach.call(document.querySelectorAll('.btn--primary, .btn--big'), function(b){
    if (vis(b) && !b.disabled) out.dominant.push((b.textContent||'').trim().slice(0,30));
  });

  return out;
})()`;

const findings = [];
async function audit(app, screen, width) {
  await chrome.setViewport(width, 844);
  await wait(700);
  const a = await chrome.eval(AUDIT);
  findings.push({ app, screen, width, ...a });
  return a;
}

try {
  /* ---------------------------------- OPERATOR ---------------------------- */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var tg = document.getElementById('bootstrapToggle'); if (tg) tg.click();
    document.getElementById('deviceLabel').value = 'UX audit';
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3600); });
  })()`);
  ok('the Operator app opens', entry === 'UNLOCKED', { entry });

  for (const screen of ['today', 'orders', 'money']) {
    await chrome.eval(`(function(){
      var t = document.querySelector('#tabs [data-screen="${screen}"]');
      if (t) t.click(); return 1; })()`);
    await wait(3000);
    for (const wdt of WIDTHS) await audit('operator', screen, wdt);
    await chrome.setViewport(390, 844);
    await chrome.screenshot('ux-operator-' + screen);
  }

  /* ---------------------------------- DRIVER ------------------------------ */
  await chrome.goto(API + '/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(1500);
  for (const wdt of WIDTHS) await audit('driver', 'setup', wdt);
  await chrome.setViewport(390, 844);
  await chrome.screenshot('ux-driver-setup');

  await chrome.eval(`(function(){
    var st = { configured: true, driverName: 'ZZ UX', loadLocation: 'The barn' };
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  for (const wdt of WIDTHS) await audit('driver', 'home', wdt);
  await chrome.setViewport(390, 844);
  await chrome.screenshot('ux-driver-home');

  /* ------------------------------- THE VERDICT ---------------------------- */
  console.log('\n== no screen overflows sideways at any width ==');
  {
    const bad = findings.filter((f) => f.overflow > 0);
    ok('nothing scrolls horizontally', bad.length === 0,
       bad.map((f) => f.app + '/' + f.screen + '@' + f.width + ' = ' + f.overflow + 'px'));
  }

  console.log('\n== every control is big enough for a thumb ==');
  {
    const bad = findings.filter((f) => f.smallTargets.length);
    ok('no touch target under 44x44', bad.length === 0,
       bad.slice(0, 3).map((f) => f.app + '/' + f.screen + '@' + f.width + ': ' +
         JSON.stringify(f.smallTargets.slice(0, 3))));
  }

  console.log('\n== nothing is hidden behind the bottom bar ==');
  {
    const bad = findings.filter((f) => f.underNav.length);
    ok('no control sits under the fixed nav', bad.length === 0,
       bad.slice(0, 3).map((f) => f.app + '/' + f.screen + '@' + f.width + ': ' +
         JSON.stringify(f.underNav.slice(0, 2))));
  }

  console.log('\n== no text is clipped by its own box ==');
  {
    const bad = findings.filter((f) => f.clipped.length);
    ok('no clipped text', bad.length === 0,
       bad.slice(0, 3).map((f) => f.app + '/' + f.screen + '@' + f.width + ': ' +
         JSON.stringify(f.clipped.slice(0, 2))));
  }

  console.log('\n== no textarea hides its last line ==');
  {
    const bad = findings.filter((f) => f.textareas.some((t) => t.clipped));
    ok('every message is fully readable before it is sent', bad.length === 0,
       bad.map((f) => f.app + '/' + f.screen + '@' + f.width));
  }

  console.log('\n== one dominant action at a time ==');
  {
    const bad = findings.filter((f) => f.dominant.length > 1);
    ok('no screen offers two competing primary actions', bad.length === 0,
       bad.slice(0, 4).map((f) => f.app + '/' + f.screen + '@' + f.width + ': ' +
         JSON.stringify(f.dominant)));
  }

  console.log('\n== nothing shouts a whole sentence ==');
  {
    const bad = findings.filter((f) => f.shouted.length);
    ok('no all-caps paragraphs', bad.length === 0,
       bad.slice(0, 3).map((f) => f.app + '/' + f.screen + '@' + f.width + ': ' +
         JSON.stringify(f.shouted.slice(0, 2))));
  }
} catch (e) {
  failures++;
  console.log('FAIL suite threw: ' + (e && e.message || e));
} finally {
  await chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
