/* THE OPERATOR APP AT 200% TEXT (5.0H.58, Phase 5).
 *
 * THE ANSWER THIS REPLACES was "make your text smaller". The owner reads this
 * screen on a Saturday morning at whatever size his phone is set to, and the
 * app has to work there.
 *
 * WHY IT DID NOT. Every font size in operator.css was in px — a hundred and
 * two of them — so the phone's own text setting changed nothing at all, and
 * the only way to get bigger type was page zoom, which drags the layout with
 * it and pushes the page sideways. They are rem now, which is what makes this
 * suite possible: setting the ROOT size is exactly what an iPhone's text
 * setting does, and the layout has to reflow around it.
 *
 * HOW THE SCALING IS DONE, said plainly. `document.documentElement.style
 * .fontSize = '32px'` — double the 16px default. That is the same dial iOS
 * Dynamic Type and Android font scale turn. It is NOT page zoom and it is NOT
 * a physical-device test: Chrome emulation cannot prove Safari, and the
 * `display info` screen exists so a person on a real iPhone can report the
 * same numbers this suite measures.
 *
 * WHAT IS MEASURED, in geometry rather than in DOM text:
 *   the page never scrolls sideways        scrollWidth vs clientWidth
 *   no text is clipped                     scrollWidth vs clientWidth, per node
 *   nothing overlaps                       pairwise rect intersection
 *   no control is hidden                   every tab and button has a rect
 *   controls stay thumb-sized              >= 44 css px tall
 *   the bottom bar covers nothing          last card's bottom vs the bar's top
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/operator-large-text.browser.mjs
 */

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
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('No dev server on ' + API + ' — this suite needs one.');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const chrome = await Chrome.launch(ART);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = Date.now();

/* THE MEASUREMENT, run inside the page. Everything it reports is a number a
   ruler could confirm — no reading of DOM text, no trusting a class name. */
const MEASURE = `(function(){
  var doc = document.documentElement;
  var main = document.getElementById('main');
  var tabs = document.getElementById('tabs');
  /* THE HEADER IS PART OF THE APP (5.0H.58, Phase 5).

     A first run of this suite measured only #main and passed everything, while
     the screenshot beside it showed "Operator / Harlan Ashcroft" running
     underneath the More and Lock buttons at 320px. A measurement that does not
     include the bar the identity and both header controls live in is not a
     measurement of the screen. */
  var bar = document.querySelector('.bar');
  var scope = [main, bar].filter(Boolean);
  function queryAll(sel) {
    var out = [];
    scope.forEach(function (root) {
      Array.prototype.forEach.call(root.querySelectorAll(sel), function (n) { out.push(n); });
    });
    return out;
  }

  function visible(el) {
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0.05;
  }

  /* CLIPPED TEXT. A leaf node whose content is wider or taller than the box
     drawn around it is text somebody cannot read. Deliberately leaf-only:
     a scrolling container legitimately holds more than it shows. */
  var clipped = [];
  var textNodes = queryAll('h1,h2,h3,h4,p,li,dd,dt,td,th,label,span,strong,button,summary,option');
  Array.prototype.forEach.call(textNodes, function (el) {
    if (el.children.length) return;
    if (!visible(el)) return;
    var cs = getComputedStyle(el);
    if (cs.overflow === 'auto' || cs.overflow === 'scroll' ||
        cs.overflowX === 'auto' || cs.overflowX === 'scroll') return;
    var wide = el.scrollWidth - el.clientWidth > 2;
    var tall = el.scrollHeight - el.clientHeight > 2 && cs.overflowY === 'hidden';
    if (wide || tall) {
      clipped.push({ tag: el.tagName, cls: el.className,
        text: (el.textContent || '').trim().slice(0, 42),
        scrollW: el.scrollWidth, clientW: el.clientWidth,
        scrollH: el.scrollHeight, clientH: el.clientHeight });
    }
  });

  /* OVERLAP. Siblings in normal flow must not be drawn on top of each other.
     Only siblings, and only non-positioned ones — a badge deliberately sitting
     on a tab is not a defect. */
  var overlaps = [];
  var containers = queryAll('.card, .drow, .satfigs, .figures, .rowcard')
    .concat(bar ? [bar] : []);
  Array.prototype.forEach.call(containers, function (box) {
    var kids = Array.prototype.filter.call(box.children, function (k) {
      if (!visible(k)) return false;
      var cs = getComputedStyle(k);
      return cs.position === 'static' && cs.float === 'none';
    });
    for (var i = 0; i < kids.length; i++) {
      for (var j = i + 1; j < kids.length; j++) {
        var a = kids[i].getBoundingClientRect(), b = kids[j].getBoundingClientRect();
        var ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        var oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (ox > 3 && oy > 3) {
          overlaps.push({ a: kids[i].className || kids[i].tagName,
            b: kids[j].className || kids[j].tagName, ox: Math.round(ox), oy: Math.round(oy) });
        }
      }
    }
  });

  /* CONTROLS. Thumb-sized, and actually on the screen. */
  var small = [], offscreen = [];
  var controls = queryAll('button, a, select, input, summary');
  Array.prototype.forEach.call(controls, function (el) {
    if (el.type === 'hidden') return;
    if (!visible(el)) return;
    var r = el.getBoundingClientRect();
    if (r.height < 43.5) {
      small.push({ cls: el.className, text: (el.textContent || el.value || '').trim().slice(0, 30),
        h: Math.round(r.height) });
    }
    if (r.right > doc.clientWidth + 2 || r.left < -2) {
      offscreen.push({ cls: el.className, text: (el.textContent || '').trim().slice(0, 30),
        left: Math.round(r.left), right: Math.round(r.right) });
    }
  });

  /* THE BOTTOM BAR MUST NOT SIT ON THE LAST CARD. */
  var barTop = tabs && !tabs.hidden ? tabs.getBoundingClientRect().top : null;
  var covered = [];
  if (barTop !== null && main) {
    /* A card inside a closed disclosure is not on the screen, though Chrome still lays it out
       (today-focus-1 put TODAY's history behind one); the last card a person can see is measured. */
    var lastCards = [].slice.call(main.querySelectorAll('.card, .today-recent > summary')).filter(function (c) {
      var d = c.closest('details'); return !(d && !d.open && !c.matches('summary')); });
    var last = lastCards[lastCards.length - 1];
    if (last) {
      /* Only meaningful once the page is scrolled to the bottom. */
      var atBottom = (window.scrollY + window.innerHeight) >= (doc.scrollHeight - 4);
      var r = last.getBoundingClientRect();
      if (atBottom && r.bottom > barTop + 2) {
        covered.push({ cls: last.className, bottom: Math.round(r.bottom), barTop: Math.round(barTop) });
      }
    }
  }

  /* EVERY TAB REACHABLE. */
  var tabRects = tabs ? Array.prototype.map.call(tabs.querySelectorAll('.tab'), function (t) {
    var r = t.getBoundingClientRect();
    /* THE LABEL, NOT JUST THE TAB (ops-lane-1): with four tabs at 320px and 200% text a label could
       be wider than its tab and draw over the next one while every tab box looked fine. */
    var l = t.querySelector('.tab-l'), lr = l ? l.getBoundingClientRect() : r;
    return { screen: t.getAttribute('data-screen'), left: Math.round(r.left),
      right: Math.round(r.right), h: Math.round(r.height), top: Math.round(r.top),
      inside: r.left >= -2 && r.right <= doc.clientWidth + 2,
      label: { left: Math.round(lr.left), right: Math.round(lr.right), top: Math.round(lr.top), bottom: Math.round(lr.bottom) },
      labelInTab: lr.left >= r.left - 1 && lr.right <= r.right + 1 && lr.top >= r.top - 1 && lr.bottom <= r.bottom + 1,
      labelClipped: !!l && (l.scrollWidth > l.clientWidth + 1),
      labelText: l ? l.innerText.replace(/\\n/g, '|') : '' };
  }) : [];
  var labelOverlaps = [];
  for (var ti = 0; ti < tabRects.length; ti++) for (var tj = ti + 1; tj < tabRects.length; tj++) {
    var A = tabRects[ti].label, B = tabRects[tj].label;
    if (A.left < B.right - 1 && B.left < A.right - 1 && A.top < B.bottom - 1 && B.top < A.bottom - 1) {
      labelOverlaps.push(tabRects[ti].screen + '/' + tabRects[tj].screen);
    }
  }

  return JSON.stringify({
    rootFont: getComputedStyle(doc).fontSize,
    pageScrollsSideways: doc.scrollWidth - doc.clientWidth > 1,
    scrollW: doc.scrollWidth, clientW: doc.clientWidth,
    clipped: clipped.slice(0, 8), clippedCount: clipped.length,
    overlaps: overlaps.slice(0, 8), overlapCount: overlaps.length,
    small: small.slice(0, 8), smallCount: small.length,
    offscreen: offscreen.slice(0, 6), offscreenCount: offscreen.length,
    covered: covered,
    tabs: tabRects,
    labelOverlaps: labelOverlaps,
    navHeight: tabs ? Math.round(tabs.getBoundingClientRect().height) : 0
  });
})()`;

async function measure() {
  return JSON.parse(String(await chrome.eval(MEASURE)));
}

/* Double the root size — the same dial an iPhone's text setting turns. */
async function setTextScale(px) {
  await chrome.eval(`(function(){
    document.documentElement.style.fontSize = '${px}px';
    window.dispatchEvent(new Event('resize'));
    return 1;
  })()`);
  await sleep(500);
}

const WIDTHS = [320, 375, 390, 430];

try {
  /* ------------------------------------------------------------------ enrol */
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await chrome.eval('(function(){ try { localStorage.clear(); } catch(e){} return 1; })()');
  await chrome.goto(API + '/operator/');
  await sleep(1500);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'LargeText ${stamp}';
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3000); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* ------------------------------------------ the stylesheet can be scaled */
  {
    const before = await measure();
    await setTextScale(32);
    const after = await measure();
    eq('the root size really is doubled', after.rootFont, '32px');
    /* THE PROOF THAT THE REM CONVERSION MATTERS. If the sheet were still in
       px this measurement would be identical before and after. */
    const grew = await chrome.eval(`(function(){
      var h = document.querySelector('#main h2');
      return h ? String(Math.round(parseFloat(getComputedStyle(h).fontSize))) : '0';
    })()`);
    ok('and the app\'s own headings grew with it', Number(grew) >= 26,
       { headingPx: grew, note: 'a px stylesheet would not move at all' });
    ok('the page did not start scrolling sideways just from the text',
       !after.pageScrollsSideways, { scrollW: after.scrollW, clientW: after.clientW,
         wasBefore: before.pageScrollsSideways });
  }

  /* --------------------------------- every screen, every width, at 200% */
  const SCREENS = [
    { id: 'today', label: 'TODAY' },
    /* ops-lane-1: the NOW tab ("What's going on now"), measured like the others. */
    { id: 'now', label: 'NOW' },
    { id: 'orders', label: 'ORDERS' },
    { id: 'money', label: 'MONEY' }
  ];

  for (const w of WIDTHS) {
    await chrome.setViewport(w, 844);
    await sleep(300);
    for (const scr of SCREENS) {
      await chrome.eval(`(function(){
        var t = document.querySelector('[data-screen="${scr.id}"]');
        if (t) t.click();
        return 1;
      })()`);
      await sleep(1600);
      await setTextScale(32);
      /* Scroll to the bottom so the bottom-bar check is meaningful. */
      await chrome.eval('(function(){ window.scrollTo(0, document.documentElement.scrollHeight); return 1; })()');
      await sleep(300);
      const m = await measure();

      const at = '  ' + scr.label + ' at ' + w + 'px, 200% text';
      ok(at + ': the page does not scroll sideways', !m.pageScrollsSideways,
         { scrollW: m.scrollW, clientW: m.clientW });
      ok(at + ': no text is clipped', m.clippedCount === 0, m.clipped);
      ok(at + ': nothing overlaps', m.overlapCount === 0, m.overlaps);
      ok(at + ': no control is off the side', m.offscreenCount === 0, m.offscreen);
      ok(at + ': every control is thumb-sized', m.smallCount === 0, m.small);
      ok(at + ': the bottom bar covers nothing', m.covered.length === 0, m.covered);
      ok(at + ': all five tabs are reachable (NOW added, ops-lane-1; SCHEDULE, schedule-tab-1)',
         m.tabs.length === 5 && m.tabs.every((t) => t.inside && t.h >= 44), m.tabs);
      ok(at + ': no tab label overlaps another, is clipped, or spills out of its tab',
         m.labelOverlaps.length === 0 && m.tabs.every((t) => t.labelInTab && !t.labelClipped), { overlaps: m.labelOverlaps, tabs: m.tabs });
      ok(at + ': no tab label is broken mid-word', m.tabs.every((t) => t.labelText.indexOf('|') === -1), m.tabs.map((t) => t.labelText));
    }
    await chrome.eval(`(function(){
      var t = document.querySelector('[data-screen="today"]'); if (t) t.click(); return 1; })()`);
    await sleep(1400);
    await setTextScale(32);
    await chrome.screenshot('largetext-today-' + w);
  }

  /* ------------------------------ the tab bar on a FRESH RELOAD (ops-lane-1)
     A label overlap at 320px / 200% was seen in another agent's screenshots taken without a
     reload; the loop above changes widths in place. Here every width is a cold page load, with the
     text size applied before the first paint is measured. */
  for (const [w, px] of [[320, null], [320, 32], [390, 32]]) {
    await chrome.setViewport(w, 844);
    await chrome.goto(API + '/operator/?fresh=' + Date.now());
    await sleep(1600);
    await chrome.eval(`(function(){
      var p = document.getElementById('pinCard');
      if (p && !p.hidden) { document.getElementById('pinInput').value = '3131';
        document.getElementById('pinBtn').click(); }
      return 1;
    })()`);
    await sleep(1800);
    if (px) await setTextScale(px);
    await sleep(400);
    const m = await measure();
    const at = '  fresh reload at ' + w + 'px' + (px ? ', 200% text' : '');
    ok(at + ': five tabs, every one inside the screen and 44px tall',
       m.tabs.length === 5 && m.tabs.every((t) => t.inside && t.h >= 44), m.tabs);
    ok(at + ': no tab label overlaps another, is clipped, or spills out of its tab',
       m.labelOverlaps.length === 0 && m.tabs.every((t) => t.labelInTab && !t.labelClipped), { overlaps: m.labelOverlaps, tabs: m.tabs });
    ok(at + ': no tab label is broken mid-word', m.tabs.every((t) => t.labelText.indexOf('|') === -1), m.tabs.map((t) => t.labelText));
    ok(at + ': the bottom bar covers nothing', m.covered.length === 0, m.covered);
    await chrome.screenshot('largetext-tabs-fresh-' + w + (px ? '-200' : ''));
  }
  await setTextScale(16);

  /* --------------------------------------------- the keyboard-open state */
  {
    await chrome.setViewport(390, 844);
    await setTextScale(32);
    await chrome.eval(`(function(){
      var t = document.querySelector('[data-screen="orders"]'); if (t) t.click(); return 1; })()`);
    await sleep(1600);
    /* An on-screen keyboard is a shorter viewport, which is what this models. */
    await chrome.setViewport(390, 430);
    await setTextScale(32);
    await sleep(700);
    const m = await measure();
    ok('with the keyboard up, the page still does not scroll sideways',
       !m.pageScrollsSideways, { scrollW: m.scrollW, clientW: m.clientW });
    ok('  and no control is off the side', m.offscreenCount === 0, m.offscreen);
    await chrome.screenshot('largetext-keyboard-390x430');
    await chrome.setViewport(390, 844);
  }

  /* ------------------------------------------------ safe areas and standalone */
  {
    await chrome.send('Emulation.setEmulatedMedia',
      { features: [{ name: 'display-mode', value: 'standalone' }] });
    await chrome.goto(API + '/operator/');
    await sleep(1800);
    await chrome.eval(`(function(){
      var st = document.createElement('style');
      st.textContent = ':root{--safe-top:59px;--safe-right:0px;--safe-bottom:34px;--safe-left:0px;}';
      document.head.appendChild(st);
      var p = document.getElementById('pinCard');
      if (p && !p.hidden) { document.getElementById('pinInput').value = '3131';
        document.getElementById('pinBtn').click(); }
      return 1;
    })()`);
    await sleep(2000);
    await setTextScale(32);
    await chrome.eval('(function(){ window.scrollTo(0, document.documentElement.scrollHeight); return 1; })()');
    await sleep(400);
    const m = await measure();
    ok('installed to the home screen, with a notch, at 200%: no sideways scroll',
       !m.pageScrollsSideways, { scrollW: m.scrollW, clientW: m.clientW });
    ok('  the bottom bar still covers nothing', m.covered.length === 0, m.covered);
    ok('  and the bar grew to fit its own labels rather than staying at 56',
       m.navHeight >= 56, { navHeight: m.navHeight });
    await chrome.screenshot('largetext-standalone-notch');
    await chrome.send('Emulation.setEmulatedMedia', { features: [] });
  }

  /* --------------------------------------------------- COPY DISPLAY INFO */
  {
    await chrome.goto(API + '/operator/');
    await sleep(1600);
    await chrome.eval(`(function(){
      var p = document.getElementById('pinCard');
      if (p && !p.hidden) { document.getElementById('pinInput').value = '3131';
        document.getElementById('pinBtn').click(); }
      return 1;
    })()`);
    await sleep(1800);

    const info = JSON.parse(String(await chrome.eval(
      '(function(){ return JSON.stringify(window.__hsfDisplayInfo()); })()')));
    for (const key of ['window', 'visual_viewport', 'page_zoom', 'device_pixel_ratio',
                       'installed_to_home_screen', 'orientation', 'safe_area',
                       'root_text_size', 'body_text_size', 'page_scrolls_sideways']) {
      ok('  display info reports ' + key.replace(/_/g, ' '), info[key] !== undefined, info);
    }
    ok('  and nothing in it is about the business',
       !/token|hsfo_|customer|order|driver|address|\$\d/i.test(JSON.stringify(info)),
       JSON.stringify(info).slice(0, 200));

    /* IT IS NOT ON TODAY. A diagnostic is something you go and find. */
    await chrome.eval(`(function(){
      var t = document.querySelector('[data-screen="today"]'); if (t) t.click(); return 1; })()`);
    await sleep(1600);
    const onToday = String(await chrome.eval(
      `(function(){ return (document.getElementById('main').innerText || ''); })()`));
    ok('  and TODAY does not carry it',
       !/COPY DISPLAY INFO/i.test(onToday) && !/device pixel ratio/i.test(onToday), null);

    const reached = await chrome.eval(`(function(){
      var b = document.getElementById('moreBtn');
      if (b) b.click();
      return new Promise(function(r){ setTimeout(function(){
        var link = Array.prototype.filter.call(
          document.querySelectorAll('[data-act="more-open"]'), function (n) {
            return n.getAttribute('data-id') === 'display'; })[0];
        if (!link) { r('NO_LINK'); return; }
        link.click();
        setTimeout(function(){
          var box = document.getElementById('displayInfo');
          var btn = Array.prototype.filter.call(document.querySelectorAll('button'),
            function (n) { return /COPY DISPLAY INFO/i.test(n.textContent || ''); })[0];
          r(JSON.stringify({ hasBox: !!box, hasBtn: !!btn,
            text: box ? (box.textContent || '').slice(0, 400) : '' }));
        }, 900);
      }, 900); });
    })()`);
    const r = reached === 'NO_LINK' ? { hasBox: false } : JSON.parse(String(reached));
    ok('Display info is reachable under MORE', r.hasBox === true, reached);
    ok('  with a copy button', r.hasBtn === true, null);
    ok('  and it names the text size, which is the whole point',
       /text size/i.test(String(r.text)), String(r.text).slice(0, 200));
    await chrome.screenshot('largetext-display-info');
  }

} catch (err) {
  failures++;
  console.log('FAIL the suite threw  ' + (err && err.message));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('   Chrome emulation with the ROOT FONT SIZE doubled — the same dial an');
console.log('   iPhone text setting turns. NOT a physical-device test, and not Safari.');
console.log('');
console.log('   WHAT THIS SUITE COULD AND COULD NOT SEE BEFORE THE FIX, stated so the');
console.log('   pass count is not read as more than it is: run against the previous');
console.log('   stylesheet it failed 5 assertions — the headings did not grow at all,');
console.log('   and two MONEY controls were under 44px. The clipping, overlap and');
console.log('   sideways-scroll checks PASSED there, and that is the defect rather');
console.log('   than a gap in the test: with 102 font sizes in px, turning the text');
console.log('   dial to 200% moved nothing, so there was nothing to break. Those');
console.log('   checks only start meaning something once the text can actually grow.');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
