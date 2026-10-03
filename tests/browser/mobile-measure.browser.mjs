/* Pass 5.0H.5 — measured mobile geometry for the screens that changed.

   OPERATOR_MOBILE_AUDIT.md carried numbers measured at 5.0H.3. This pass added
   an acknowledgment block to every ORDERS row card — a pill, a button and an
   evidence line that were not on that screen when it was measured. Bumping the
   version on a document full of stale measurements would be exactly the kind of
   claim this project keeps getting caught making, so the numbers are taken
   again, from the real page, at real iPhone sizes.

   What it checks, per viewport:
     * every control's rect, and whether any is under 44pt in either dimension
     * whether the bottom nav covers anything
     * whether the page scrolls sideways

     npx wrangler pages dev --port 8788
     node tests/browser/mobile-measure.browser.mjs

   Writes tests/browser/artifacts/mobile-measurements.json and a screenshot per
   viewport. Exits non-zero if a control is under the thumb minimum. */

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { seedProductionDay } from '../fixtures/production-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
const ok = (label, cond, extra) => {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
};

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* The dev server serves deploy/, so measuring the source tree would measure the
   previous build. Same guard as the flow suite, same reason. */
{
  const { readFileSync } = await import('node:fs');
  const root = join(HERE, '..', '..');
  const stale = ['index.html', 'operator.js', 'operator.css'].filter(
    (f) => readFileSync(join(root, 'operator', f), 'utf8')
        !== readFileSync(join(root, 'deploy/operator', f), 'utf8'));
  if (stale.length) {
    console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', '));
    process.exit(1);
  }
}

/* NOT `const` (LC1.1). This suite drives eight viewports through four screens in one browser and
   takes the best part of half an hour. On a machine under memory pressure that browser eventually
   cannot answer a CDP evaluate inside its thirty-second budget, and the whole suite dies with
   `Runtime.evaluate timed out` partway through the fourth viewport — forty-four assertions in,
   twice running, in the LC1.1 gate. The gate reclaims memory before this suite and it was still
   not enough, because the problem is not what is around the browser, it is how long this one
   browser has been alive.
   So it is replaced between viewports. Each block already navigates to /operator/ from scratch,
   so the only added cost is a browser start, and nothing measured changes. */
let chrome = await Chrome.launch(ART);
if (!chrome) { console.log('SKIPPED: no Chrome found'); process.exit(0); }

const stamp = Date.now();
/* The full 5.0H.6 matrix. `insets` overrides the --safe-* custom properties the
   way the OS would set env(safe-area-inset-*); `standalone` emulates the
   display-mode media the installed app runs under; 390 × 430 is roughly what an
   iPhone 14 Pro leaves above the software keyboard.

   NONE OF THIS IS A PHYSICAL-IPHONE TEST, and the audit that consumes these
   numbers says so: emulation proves the layout math, not the device. */
const VIEWPORTS = [
  { label: '320 × 568 (SE, narrowest supported)', w: 320, h: 568 },
  { label: '375 × 812 (iPhone X–13 mini)', w: 375, h: 812 },
  { label: '390 × 844 (iPhone 14 Pro)', w: 390, h: 844 },
  { label: '430 × 932 (iPhone 15 Pro Max)', w: 430, h: 932 },
  { label: '844 × 390 (landscape)', w: 844, h: 390 },
  { label: '390 × 844 + notch/home insets (59/34)', w: 390, h: 844, insets: { top: 59, bottom: 34 } },
  { label: '390 × 844 standalone (installed app)', w: 390, h: 844, standalone: true },
  { label: '390 × 430 (software keyboard up)', w: 390, h: 430, keyboard: true }
];

try {
  /* An order with a phone, so the ACKNOWLEDGE button is on screen, and one
     without, so the PHONE NEEDED pill is too. Both are new to this screen. */
  const day = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
  await api('/api/operator/orders', {
    body: { source_key: 'mob-a-' + stamp, customer_name: 'ZZ Mobile WithPhone ' + stamp,
            phone: '(555) 970-0001', address: '10 Measure St', package: 'SOPHOMORE',
            service: 'STACKED', requested_date: day, source_timestamp: new Date().toISOString() }
  });
  await api('/api/operator/orders', {
    body: { source_key: 'mob-b-' + stamp, customer_name: 'ZZ Mobile NoPhone ' + stamp,
            address: '12 Measure St', package: 'JUNIOR', service: 'DUMPED',
            requested_date: day, source_timestamp: new Date().toISOString() }
  });

  /* 5.0H.81D: a production-shaped day with a plan (one driver, four deliveries,
     a reload), so the workspace, REVIEW and EDIT ROUTE controls all exist to be
     measured. On a day proved empty, not one assumed empty. */
  const [MEASURE_DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 4413, count: 1 });
  const measureDay = await seedProductionDay(api, { date: MEASURE_DAY, scenario: 'four',
    stamp: String(stamp).slice(-5) });
  ok('a production-shaped day exists to measure', measureDay.orders.every(Boolean) &&
    measureDay.drivers.every(Boolean), { orders: measureDay.orders.length });

  /* A device this run owns, enrolled through the real form. Re-run after every browser swap: a
     fresh profile has no enrolled device, so the viewport loop's PIN-only step would find an
     enrolment card and measure a locked screen. */
  async function enrolThisBrowser() {
    await chrome.goto(API + '/operator/');
    await chrome.eval(`(function(){ try { localStorage.clear(); } catch (e) {} return 1; })()`);
    await chrome.goto(API + '/operator/');
    await new Promise((r) => setTimeout(r, 1500));
    return chrome.eval(`(function(){
      var e = document.getElementById('enrollCard');
      if (!e || e.hidden) return 'NO_ENROLL_CARD';
      var t = document.getElementById('bootstrapToggle'); if (t) t.click();
      document.getElementById('deviceLabel').value = 'Mobile Measure ${stamp} ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){
        r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3000); });
    })()`);
  }

  /* Close this browser and start a clean one, then get back to where we were. */
  async function freshBrowser() {
    try { chrome.close(); } catch { /* already gone */ }
    chrome = await Chrome.launch(ART);
    if (!chrome) throw new Error('could not start a replacement browser');
    const again = await enrolThisBrowser();
    if (again !== 'UNLOCKED') throw new Error('replacement browser did not unlock: ' + again);
  }

  const entry = await enrolThisBrowser();
  ok('the Operator app opens for measurement', entry === 'UNLOCKED', { entry });

  /* All four phone-first functions, every viewport. Screens are measured at
     rest (scroll 0), then scrolled to the end for the trapped-under-nav check
     — coverage means unreachable, not merely below the fold. */
  /* The tab bar is three since 5.0H.36. The delivery day is measured too, but
     it is reached the way a person reaches it — through TODAY's stage card —
     so 'day' is a pseudo-screen here rather than a tab that no longer exists. */
  const SCREENS = ['today', 'orders', 'money', 'day'];
  const measureScreen = (screen) => `(function(){
    if ('` + screen + `' === 'day') {
      var tries = 0;
      (function step(){
        if (document.getElementById('routeDate')) return;
        var s = document.querySelector('[data-act="stage-go"]');
        if (s) s.click();
        else { var h = document.querySelector('.tab[data-screen="today"]'); if (h) h.click(); }
        if (++tries < 10) setTimeout(step, 600);
      })();
    } else {
      var tab = document.querySelector('.tab[data-screen="` + screen + `"]');
      if (tab) tab.click();
    }
    return new Promise(function(r){ setTimeout(function(){
      function rect(n){ var b = n.getBoundingClientRect();
        return { x: Math.round(b.x), y: Math.round(b.y),
                 w: Math.round(b.width), h: Math.round(b.height) }; }

      window.scrollTo(0, 0);
      /* checkVisibility() filters closed-<details> content: Chrome lays those
         boxes out (hidden=until-found semantics) without rendering them, and
         the first four-function run flagged a button inside a CLOSED details
         as "trapped under the nav". Not visible means not a tap target. */
      var controls = Array.prototype.slice.call(
        document.querySelectorAll('#main button, #main a, #main input, #main select, .tab'))
        .filter(function(c){ return !c.checkVisibility || c.checkVisibility(); });
      /* 44pt, minus a twentieth of a point of measurement noise.

         WHAT WAS ESTABLISHED: two ROUTES controls measured 43.98 at
         390 x 844 with insets, intermittently. The CSS for them declares
         min-height 44px in two places, so the declared size is not the problem.
         Only this one viewport of the five is affected, and only sometimes.
         It is emulated at deviceScaleFactor 3 with an injected stylesheet
         overriding the safe-area properties.

         WHAT WAS NOT ESTABLISHED: exactly which of those produces the 0.02.
         Rather than guess, the tolerance is stated for what it is — noise below
         one twentieth of a point, which no thumb can perceive and no design
         decision would ever land on.

         The standard is unchanged. A control genuinely built at 40 still fails,
         which is what caught the small-button rule that used to allow it. */
      var MIN = 43.95;
      var small = controls.filter(function(c){
        var b = c.getBoundingClientRect();
        if (b.width === 0 && b.height === 0) return false;
        return b.width < MIN || b.height < MIN;
      }).map(function(c){ var b = c.getBoundingClientRect();
        /* The MEASURED value, to two decimals — not the rounded one. Reporting
           a rounded 44 for a control that failed a "< 44" test made the failure
           unreadable and sent the first investigation after a phantom
           sub-pixel bug. */
        return { text: (c.textContent || c.id || c.tagName).trim().slice(0, 34),
                 w: Math.round(b.width * 100) / 100,
                 h: Math.round(b.height * 100) / 100 }; });

      var nav = document.getElementById('tabs');
      var navBox = nav ? nav.getBoundingClientRect() : null;
      var ackBtn0 = document.querySelector('#main [data-act="ack"]');
      var geo = {
        header: rect(document.querySelector('header')),
        nav: navBox ? rect(nav) : null,
        ackButton: ackBtn0 ? rect(ackBtn0) : null
      };

      window.scrollTo(0, document.documentElement.scrollHeight);
      var covered = 0, trapped = [];
      if (navBox) {
        controls.forEach(function(c){
          var b = c.getBoundingClientRect();
          if (b.height === 0) return;
          if (nav.contains(c)) return;
          if (b.top >= navBox.bottom) return;
          if (b.bottom > navBox.top && b.top < navBox.bottom) {
            covered++;
            trapped.push((c.textContent || c.id || c.tagName).trim().slice(0, 34));
          }
        });
      }

      r(JSON.stringify({
        screen: '` + screen + `',
        header: geo.header, nav: geo.nav, ackButton: geo.ackButton,
        controls: controls.length, under44: small, covered: covered, trapped: trapped,
        horizontalOverflow: document.documentElement.scrollWidth >
                            document.documentElement.clientWidth
      }));
    }, 2600); });
  })()`;

  const measurements = [];
  let viewportIndex = 0;
  for (const v of VIEWPORTS) {
    /* One browser per viewport block. The first one is the browser we enrolled above. */
    if (viewportIndex++ > 0) await freshBrowser();
    await chrome.send('Emulation.setDeviceMetricsOverride', {
      width: v.w, height: v.h, deviceScaleFactor: 3, mobile: true
    });
    await chrome.send('Emulation.setEmulatedMedia', {
      features: [{ name: 'display-mode', value: v.standalone ? 'standalone' : 'browser' }]
    });
    await chrome.goto(API + '/operator/');
    if (v.insets) {
      /* A headless page has no notch; the same values are forced through the
         custom properties the layout actually consumes. */
      await chrome.eval(`(function(){
        var st = document.createElement('style');
        st.textContent = ':root{--safe-top:${v.insets.top}px;--safe-right:0px;' +
          '--safe-bottom:${v.insets.bottom}px;--safe-left:0px;}';
        document.head.appendChild(st);
        return 1;
      })()`);
    }
    await new Promise((r) => setTimeout(r, 800));
    await chrome.eval(`(function(){
      var p = document.getElementById('pinCard');
      if (p && !p.hidden) { document.getElementById('pinInput').value = '3131';
        document.getElementById('pinBtn').click(); }
      return 1;
    })()`);
    await new Promise((r) => setTimeout(r, 1600));

    console.log('\n== ' + v.label + ' ==');
    for (const screen of SCREENS) {
      const m = JSON.parse(await chrome.eval(measureScreen(screen)));
      m.viewport = v.label;
      measurements.push(m);
      ok('[' + screen + '] no control under 44pt at ' + v.label,
        m.under44.length === 0, m.under44);
      ok('[' + screen + '] nothing trapped under the nav at ' + v.label,
        m.covered === 0, m.trapped);
      ok('[' + screen + '] no sideways scroll at ' + v.label,
        m.horizontalOverflow === false);
      if (screen === 'orders') {
        ok('[orders] the ACKNOWLEDGE button is present at ' + v.label, !!m.ackButton);
        ok('[orders] and clears the thumb minimum',
          !!(m.ackButton && m.ackButton.h >= 44), m.ackButton);
      }
    }
    await chrome.screenshot('mobile-4fn-' + v.w + 'x' + v.h + (v.standalone ? '-standalone' : '') +
      (v.insets ? '-insets' : '') + (v.keyboard ? '-kbd' : ''));
  }

  writeFileSync(join(ART, 'mobile-measurements.json'),
    JSON.stringify({ measured_at: new Date().toISOString(), build: 'Operator 5.0H.13',
                     screens: SCREENS,
                     emulation_notice: 'Chrome emulation. NOT a physical-iPhone test.',
                     measurements }, null, 2));
  /* THE 5.0H.11 AND 5.0H.12 SCREENS (finding E).

     The mobile total sat at 113 across two releases that added four new
     screens, which means none of their geometry was ever measured. These are
     the controls a person actually taps on a phone: the package-line editor,
     the eligibility board's repair buttons, and the truck sheet. */
  for (const w of VIEWPORTS) {
    await chrome.send('Emulation.setDeviceMetricsOverride', {
      width: w.w, height: w.h, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 250));

    /* ORDERS → open the first order → the package-line editor. */
    const lines = JSON.parse(await chrome.eval(`(function(){
      document.querySelector('.tab[data-screen="orders"]').click();
      return new Promise(function(res){setTimeout(function(){
        var btn = document.querySelector('[data-act="order-edit"]');
        if (!btn) return res(JSON.stringify({ skipped: true }));
        btn.click();
        setTimeout(function(){
          function box(sel){ var e=document.querySelector(sel); if(!e) return null;
            var b=e.getBoundingClientRect();
            return { w: Math.round(b.width), h: Math.round(b.height), right: Math.round(b.right) }; }
          res(JSON.stringify({
            skipped: !document.getElementById('o_lines'),
            doc: document.documentElement.scrollWidth,
            view: window.innerWidth,
            add: box('#o_lines [data-line-add]'),
            remove: box('#o_lines .pkgline-x'),
            pkg: box('#o_lines [data-line-field="package"]'),
            qty: box('#o_lines [data-line-field="quantity"]')
          }));
        }, 2200);
      }, 1400);});
    })()`));
    if (lines.skipped) {
      console.log('SKIP package lines at ' + w.w + ' — no order to open');
    } else {
      ok(w.w + ' package lines: the page does not scroll sideways',
        lines.doc <= lines.view + 1, lines);
      for (const [name, b] of Object.entries({ 'ADD ANOTHER PACKAGE': lines.add,
        REMOVE: lines.remove, 'package select': lines.pkg, 'quantity': lines.qty })) {
        if (!b) continue;
        ok(w.w + ' ' + name + ' is at least 44pt tall', b.h >= 44, b);
        ok(w.w + ' ' + name + ' fits the viewport', b.right <= lines.view + 1, b);
      }
      measurements.push({ viewport: w.w, screen: 'order-package-lines', rects: lines });
    }
    await chrome.eval(`(function(){
      var c = document.querySelector('[data-sheet-cancel], .sheet [data-act="sheet-cancel"]');
      if (c) c.click();
      else { var b = document.querySelector('.tab[data-screen="today"]'); if (b) b.click(); }
      return 1; })()`);

    /* 5.0H.81D: SUGGEST PLAN, MOVE TO THIS DATE, #eligBody OPEN and fix-truck were measured on the
       seventeen-card day screen, which is gone. Their replacements are the controls a person taps on
       the WORKSPACE and the REVIEW (and EDIT ROUTE mode), on a production-shaped day that has a plan,
       so every one of them is REQUIRED to be present — no silent skip. */
    const day = JSON.parse(await chrome.eval(`(function(){
      function wait(ms){ return new Promise(function(r){ setTimeout(r, ms); }); }
      function until(fn, ms){ var t0 = Date.now(); return new Promise(function(res){
        (function poll(){ var v = false; try { v = fn(); } catch (e) {}
          if (v || Date.now() - t0 > ms) return res(!!v); setTimeout(poll, 300); })(); }); }
      function click(sel){ var b = document.querySelector(sel); if (!b) return false; b.click(); return true; }
      function box(sel){ var e = document.querySelector(sel); if (!e) return null;
        if (e.checkVisibility && !e.checkVisibility()) return { hidden: true };
        e.scrollIntoView({ block: 'center' });
        var b = e.getBoundingClientRect();
        return { w: Math.round(b.width), h: Math.round(b.height),
                 left: Math.round(b.left), right: Math.round(b.right) }; }
      function sideways(){ return document.documentElement.scrollWidth > window.innerWidth + 1; }
      var out = { view: window.innerWidth };
      return (async function(){
        /* Into the day the way Harlan goes: TODAY, then the stage card. */
        click('[data-act="close-review"]'); await wait(300);
        var tab = document.querySelector('.tab[data-screen="today"]'); if (tab) tab.click();
        await until(function(){ return document.querySelector('[data-act="stage-go"]'); }, 8000);
        click('[data-act="stage-go"]');
        await until(function(){ return document.getElementById('routeDate') || document.querySelector('[data-act="close-review"]'); }, 10000);
        if (!document.getElementById('routeDate')) {
          click('[data-act="close-review"]');
          await until(function(){ return document.getElementById('routeDate'); }, 10000);
        }
        var d = document.getElementById('routeDate');
        if (!d) return JSON.stringify(out);
        d.value = ${JSON.stringify(MEASURE_DAY)}; d.dispatchEvent(new Event('change'));
        out.workspaceReady = await until(function(){
          return document.querySelector('#wsPlan [data-act="open-review"]') && document.querySelector('#wsAvail .avl-counts'); }, 30000);
        window.scrollTo(0, 0);
        /* 5.0H.83: THE DAY HEADER. The owner reported the Route Date and Refresh
           controls overlapping on the phone. Every control in the header, and
           the sticky app header above it, must not overlap one another and must
           sit inside the viewport. Measured at the top of the page, where a
           person first taps them. */
        var headCtl = [].slice.call(document.querySelectorAll('.dayhead input, .dayhead button, .dayhead a, .dayhead select'))
          .filter(function (n) { var r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1; });
        var stickyTop = [].slice.call(document.querySelectorAll('body *')).filter(function (n) {
          var cs = getComputedStyle(n); return cs.position === 'sticky' && cs.top === '0px' && !n.closest('.dayhead'); })
          .map(function (n) { return n.getBoundingClientRect(); }).filter(function (r) { return r.height > 1 && r.top <= 1; });
        var headOverlaps = [];
        for (var i = 0; i < headCtl.length; i++) {
          var a = headCtl[i].getBoundingClientRect();
          for (var j = i + 1; j < headCtl.length; j++) {
            var b = headCtl[j].getBoundingClientRect();
            if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
              headOverlaps.push((headCtl[i].id || headCtl[i].textContent.trim().slice(0, 12)) + ' x ' + (headCtl[j].id || headCtl[j].textContent.trim().slice(0, 12)));
          }
          for (var k = 0; k < stickyTop.length; k++) {
            var s = stickyTop[k];
            if (a.top < s.bottom - 1 && s.top < a.bottom - 1) headOverlaps.push((headCtl[i].id || 'control') + ' under the sticky header');
          }
        }
        out.dayhead = { controls: headCtl.length, overlaps: headOverlaps,
          outside: headCtl.filter(function (n) { var r = n.getBoundingClientRect(); return r.left < -1 || r.right > window.innerWidth + 1; }).length,
          date: box('#routeDate'), refresh: box('#reload') };
        window.scrollTo(0, 0);
        out.workspace = { sideways: sideways(),
          open_availability: box('#main [data-act="open-availability"]'),
          open_review: box('#main [data-act="open-review"]') };
        window.scrollTo(0, 0);
        click('[data-act="open-review"]');
        out.reviewReady = await until(function(){ return document.querySelector('#reviewRoutes .route [data-act="stop-open"]'); }, 30000);
        window.scrollTo(0, 0);
        out.review = { sideways: sideways(),
          edit_route: box('[data-act="edit-route"]'),
          stop_open: box('[data-act="stop-open"]'),
          approve_all: box('[data-act="approve-all"]') };
        window.scrollTo(0, 0);
        click('[data-act="edit-route"]');
        out.editReady = await until(function(){ return document.querySelector('[data-drag-handle]') && document.querySelector('[data-act="stop-up"]'); }, 10000);
        window.scrollTo(0, 0);
        out.edit = { sideways: sideways(),
          drag_handle: box('[data-drag-handle]'),
          stop_up: box('[data-act="stop-up"]') };
        click('[data-act="edit-route"]'); await wait(200);
        click('[data-act="close-review"]'); await wait(300);
        return JSON.stringify(out);
      })();
    })()`));
    ok(w.w + ' day workspace opened with a plan to review', !!day.workspaceReady, day);
    ok(w.w + ' review opened with stops', !!day.reviewReady, day);
    ok(w.w + ' EDIT ROUTE mode opened', !!day.editReady, day);
    const dh = day.dayhead || {};
    ok(w.w + ' day header: Route Date and Refresh are both there', dh.controls >= 2 && !!dh.date && !!dh.refresh, dh);
    ok(w.w + ' day header: no control overlaps another or the sticky header', Array.isArray(dh.overlaps) && dh.overlaps.length === 0, dh);
    ok(w.w + ' day header: every control is inside the viewport', dh.outside === 0, dh);
    ok(w.w + ' day header: Refresh is at least 44pt tall', !!dh.refresh && dh.refresh.h >= 44, dh.refresh);
    for (const [view, controls] of [['workspace', ['open_availability', 'open_review']],
                                    ['review', ['edit_route', 'stop_open', 'approve_all']],
                                    ['edit', ['drag_handle', 'stop_up']]]) {
      const v = day[view];
      ok(w.w + ' ' + view + ': the page does not scroll sideways', !!v && v.sideways === false, v);
      for (const name of controls) {
        const b = v && v[name];
        ok(w.w + ' ' + view + ' ' + name + ' is on screen', !!b && !b.hidden, b);
        ok(w.w + ' ' + view + ' ' + name + ' is at least 44pt tall', !!b && b.h >= 44, b);
        ok(w.w + ' ' + view + ' ' + name + ' is at least 44pt wide', !!b && b.w >= 44, b);
        ok(w.w + ' ' + view + ' ' + name + ' fits the viewport',
          !!b && !b.hidden && b.left >= -1 && b.right <= day.view + 1, b);
      }
    }
    measurements.push({ viewport: w.w, screen: 'day-workspace-review', rects: day });
  }

  console.log('\nWrote artifacts/mobile-measurements.json and one screenshot per viewport.');
} finally {
  chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
