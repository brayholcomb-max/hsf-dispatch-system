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

  /* THE REAL QUESTION ABOUT A FIXED BOTTOM BAR: can the last thing on the page
     be scrolled out from under it? That is the body's reserved bottom padding
     against the bar's real height — 58 points here, not the 56 the variable
     claims, because the safe-area inset is part of it. */
  out.navReserve = null;

  /* The fixed bottom bar, if this app has one. */
  var nav = document.getElementById('tabs') || document.querySelector('.tabbar, .bottomnav');
  var navTop = null;
  if (nav) {
    var nr = nav.getBoundingClientRect();
    if (nr.height > 0 && (window.innerHeight - nr.bottom) < 4) {
      navTop = nr.top;
      var padded = parseFloat(getComputedStyle(document.body).paddingBottom) || 0;
      out.navReserve = { navHeight: Math.round(nr.height), reserved: Math.round(padded),
                         enough: padded >= nr.height };
    }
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
    /* NOT A SCROLL-POSITION TEST. A control that happens to sit on the nav
       line right now is not hidden — the reader scrolls and it moves. What
       matters is whether the page reserves enough room BELOW its content for
       the last control to be scrolled clear of a fixed bar. Measured once,
       below, as a property of the layout rather than of where we happen to be
       looking. */
    void navTop;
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
    /* A screen-reader-only label (the header's name and title, driver-redesign-1) is clipped on purpose. */
    if (e.classList && e.classList.contains('sr-only')) return;
    if (e.scrollHeight > e.clientHeight + 2 || e.scrollWidth > e.clientWidth + 2) {
      out.clipped.push({ text: t.slice(0,40), sh: e.scrollHeight, ch: e.clientHeight });
    }
    /* A SHOUTED PARAGRAPH — PROSE ONLY.
       Card TITLES in this app are deliberately uppercase and are labels, not
       sentences; flagging one because a fixture driver's name made it long is
       measuring the fixture. Only prose counts. */
    /* HEADLINE OR PROSE — DECIDED BY ROLE, NOT BY TAG NAME.
       Card headlines in this design system are deliberately uppercase, and some
       are marked up as <p> with a bold weight rather than as an <h>. Keying on
       the tag flagged one of those because a fixture driver's name happened to
       be thirty characters long — measuring the fixture, not the product.
       Bold or larger-than-body text is a label here; normal-weight body text
       shouted in capitals is the thing worth catching. */
    var tag = e.tagName;
    var weight = Number(s.fontWeight) || 400;
    var isHeadline = /^H[1-6]$/.test(tag) || weight >= 600 ||
      /title|head|pill|badge|label|tab|stage-state/i.test(e.className || '');
    if (!isHeadline && (tag === 'P' || tag === 'LI' || tag === 'DIV') &&
        t.length > 45 && t === t.toUpperCase() && /[A-Z]{6}/.test(t)) {
      out.shouted.push(t.slice(0,60));
    }
  });

  Array.prototype.forEach.call(document.querySelectorAll('textarea'), function(ta){
    if (!vis(ta)) return;
    out.textareas.push({ clipped: ta.scrollHeight > ta.clientHeight + 2,
                         rows: ta.getAttribute('rows') });
  });

  /* TWO COMPETING DOMINANT ACTIONS, WITHIN ONE CARD.
     A list screen legitimately carries one action per item — that is the work
     queue doing its job. What confuses a person is two equally loud buttons in
     the SAME card, where they have to choose between them. That is exactly the
     shape the Orders filter had: + NEW ORDER and a filter styled identically,
     inside one section. Grouped by container, so the rule catches that and
     leaves per-item actions alone. */
  var groups = [];
  var keyOf = function(el){
    for (var i = 0; i < groups.length; i++) if (groups[i].el === el) return groups[i];
    var g = { el: el, labels: [] }; groups.push(g); return g;
  };
  Array.prototype.forEach.call(document.querySelectorAll('.btn--primary, .btn--big'), function(b){
    if (!vis(b) || b.disabled) return;
    var label = (b.textContent||'').trim().slice(0,30);
    out.dominant.push(label);
    /* THE ROW, THEN THE CARD. TODAY renders its whole obligation list inside a
       single .card, so grouping by the card collapsed every per-item action
       into one imaginary conflict; .exc is the actual per-obligation row.
       Grouped by ELEMENT IDENTITY, because two real cards share a class name. */
    var box = b.closest('.exc, .rowcard, .ordercard, .card, section') || document.body;
    keyOf(box).labels.push(label);
  });
  out.competingInOneCard = groups
    .map(function(g){
      return { card: (g.el.className || g.el.tagName || 'body').slice(0, 28),
               labels: g.labels.filter(function(v,i,a){ return a.indexOf(v)===i; }) };
    })
    .filter(function(g){ return g.labels.length > 1; });

  return out;
})()`;

const findings = [];
/* THE APP, OR CHROME'S ERROR PAGE? (5.0H.70)
 *
 * When the dev server is briefly down, `goto` lands on Chrome's own "This site
 * can't be reached" screen — and this suite dutifully measured ITS touch
 * targets and reported a UX defect about the words "Checking the proxy and the
 * firewall". A test that measures the browser's error page and calls the result
 * a product finding is asking the wrong question, which is exactly the class of
 * fault this pass went looking for.
 *
 * So every audit asserts it is looking at HSF first. */
async function onHsf() {
  return chrome.eval(`(function(){
    if (!document.querySelector('link[rel="manifest"], #tabs, #main, #app')) return false;
    return !/ERR_|site can.t be reached|proxy and the firewall/i.test(document.body.innerText || '');
  })()`);
}

async function audit(app, screen, width) {
  await chrome.setViewport(width, 844);
  await wait(700);
  if (!(await onHsf())) {
    failures++;
    console.log('FAIL ' + app + '/' + screen + '@' + width +
                ': this is not the HSF app — nothing was measured');
    return null;
  }
  const a = await chrome.eval(AUDIT);
  findings.push({ app, screen, width, ...a });
  return a;
}

try {
  /* ---------------------------------- OPERATOR ---------------------------- */
  /* WAIT FOR THE DOCUMENT BEFORE TOUCHING IT. Reading localStorage on
     about:blank is an opaque-origin SecurityError, and the enrol card does not
     exist until the page has actually loaded — which is how this suite passed
     alone and failed in a gate round, where it starts behind 150 other
     suites. */
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(2500);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e) return 'NO_ENROLL_CARD';
    if (e.hidden) return 'ALREADY_ENROLLED';
    var tg = document.getElementById('bootstrapToggle'); if (tg) tg.click();
    document.getElementById('deviceLabel').value = 'UX audit';
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3600); });
  })()`);
  ok('the Operator app is what loaded', await onHsf(), null);
  ok('  and it opens', entry === 'UNLOCKED' || entry === 'ALREADY_ENROLLED', { entry });

  for (const screen of ['today', 'orders', 'money']) {
    await chrome.eval(`(function(){
      var t = document.querySelector('#tabs [data-screen="${screen}"]');
      if (t) t.click(); return 1; })()`);
    await wait(3000);
    for (const wdt of WIDTHS) await audit('operator', screen, wdt);
    await chrome.setViewport(390, 844);
    await chrome.screenshot('ux-operator-' + screen);
  }

  /* THE SCREENS THIS PASS ADDED (5.0H.78).

     A pixel audit that only ever visits the three tabs proves the three tabs.
     Each of these is a new page of dense text — a printable packet, a list of
     phone calls with a sentence each — and dense text at 320 with large type
     is exactly where a layout breaks. Reached through MORE rather than by
     poking the router, so a broken route counts as a finding rather than
     silently auditing an empty screen. */
  for (const sub of ['packet']) {
    /* MORE IS A HEADER ACTION, NOT A TAB — deliberately, so the four operating
       tabs keep the whole bottom bar. Looking for it among the tabs is how a
       previous version of this walk found nothing. */
    const reached = await chrome.eval(`(function(){
      var m = document.getElementById('moreBtn');
      if (!m) return 'NO_MORE_BUTTON';
      m.click();
      var b = document.querySelector('[data-act="more-open"][data-id="${sub}"]');
      if (!b) return 'NO_ENTRY';
      b.click(); return 'OPENED';
    })()`);
    ok('MORE has a way into ' + sub, reached === 'OPENED', { reached });
    if (reached !== 'OPENED') continue;
    await wait(2000);
    for (const wdt of WIDTHS) await audit('operator', 'more:' + sub, wdt);
    await chrome.setViewport(390, 844);
    await chrome.screenshot('ux-operator-' + sub);
  }

  /* ---------------------------------- DRIVER ------------------------------ */
  await chrome.goto(API + '/');
  await wait(1200);
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2000);
  for (const wdt of WIDTHS) await audit('driver', 'setup', wdt);
  await chrome.setViewport(390, 844);
  await chrome.screenshot('ux-driver-setup');

  /* GUARDED, like every other storage touch in this file. An unguarded
     setItem is the one that threw in the gate. */
  await chrome.eval(`(function(){
    try {
      var st = { configured: true, driverName: 'ZZ UX', loadLocation: 'The barn' };
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify(st));
    } catch (e) { /* a phone that cannot store is its own test elsewhere */ }
    return 1; })()`);
  await chrome.goto(API + '/');
  await wait(2500);
  for (const wdt of WIDTHS) await audit('driver', 'home', wdt);
  await chrome.setViewport(390, 844);
  await chrome.screenshot('ux-driver-home');

  /* CHECK MY APP (5.0H.78) — a screen a driver reads at seven in the morning
     in a barn, which makes it exactly the kind of dense list that has to
     survive 320 and large type. */
  {
    /* CHECK MY APP sits on the start-shift checklist and on SET UP THIS PHONE,
       which is where a driver preparing for Saturday actually is — not on the
       home screen, whose job is the route. */
    /* driver-redesign-1: Home is the next thing only; Prepare for my next route is on Help. */
    await chrome.eval(`(function(){ location.hash = '#/help'; HSFApp.render(); return 1; })()`);
    await wait(600);
    const reached = await chrome.eval(`(function(){
      var direct = document.querySelector('[data-act="goto-checkapp"]');
      if (direct) { direct.click(); return 'OPENED'; }
      var s = document.querySelector('[data-act="goto-start"]');
      if (!s) return 'NO_WAY_TO_START';
      s.click();
      return 'WENT_TO_START';
    })()`);
    if (reached === 'WENT_TO_START') {
      await wait(1500);
      const second = await chrome.eval(`(function(){
        var b = document.querySelector('[data-act="goto-checkapp"]');
        if (!b) return 'NO_ENTRY';
        b.click(); return 'OPENED';
      })()`);
      ok('the start checklist offers CHECK MY APP', second === 'OPENED', { second });
      if (second === 'OPENED') {
        await wait(1500);
        for (const wdt of WIDTHS) await audit('driver', 'checkapp', wdt);
        await chrome.setViewport(390, 844);
        await chrome.screenshot('ux-driver-checkapp');
      }
    }
    /* TWO WAYS IN ARE BOTH FINE: straight from wherever the driver is, or via
       the start-shift checklist. What would not be fine is neither. */
    ok('the Driver app has a way into CHECK MY APP',
       reached === 'OPENED' || reached === 'WENT_TO_START', { reached });
    if (reached === 'OPENED') {
      await wait(1500);
      for (const wdt of WIDTHS) await audit('driver', 'checkapp', wdt);
      await chrome.setViewport(390, 844);
      await chrome.screenshot('ux-driver-checkapp');
    }
  }

  /* ------------------------------- THE VERDICT ---------------------------- */
  console.log('\n== every screen was actually measured ==');
  ok('the audit visited every screen it claims to have checked',
     findings.length >= WIDTHS.length * 5, findings.length);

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

  console.log('\n== the page reserves room to scroll clear of the bottom bar ==');
  {
    const withNav = findings.filter((f) => f.navReserve);
    ok('a fixed bar was found to measure against', withNav.length > 0, withNav.length);
    const bad = withNav.filter((f) => !f.navReserve.enough);
    ok('every screen reserves at least the bar\u2019s height', bad.length === 0,
       bad.slice(0, 4).map((f) => f.app + '/' + f.screen + '@' + f.width + ': ' +
         JSON.stringify(f.navReserve)));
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

  console.log('\n== one dominant action at a time, where that is the rule ==');
  {
    /* TODAY IS A WORK QUEUE AND IS SUPPOSED TO BE. One card per piece of work,
       each with its own action, is the product doing its job — the rule that
       matters there is that the most urgent thing sorts first, which
       `today-cap-invariant.test.mjs` owns.
       This rule is about SINGLE-PURPOSE screens, where two equally loud
       buttons make a person choose between them. That is what caught the
       Orders filter being styled as a second primary action. */
    const bad = findings.filter((f) => (f.competingInOneCard || []).length);
    ok('no card offers two competing primary actions', bad.length === 0,
       bad.slice(0, 4).map((f) => f.app + '/' + f.screen + '@' + f.width + ': ' +
         JSON.stringify(f.competingInOneCard)));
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
