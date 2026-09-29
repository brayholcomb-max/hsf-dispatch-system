/* THE ORDER / PACKAGE EDIT SHEET ON A PHONE (FIELD RELIABILITY SPRINT 1, job C1).
 *
 * THE FIELD REPORT. Editing an order's packages in the Operator app on a phone
 * "still moves horizontally, does not scroll naturally all the way up or down,
 * feels trapped, and the fixed buttons behave awkwardly". Earlier passes had
 * each fixed one symptom with a rule that hid it (overflow-x on the page, a
 * scroll-margin constant) and every one of them was measured on a desktop-width
 * window or at normal text size.
 *
 * WHAT THIS HOLDS, as geometry at four real phone widths and at 200% text:
 *
 *   the page never moves sideways          document scrollWidth vs innerWidth
 *   the sheet never moves sideways         sheet scrollWidth vs clientWidth
 *   nothing is clipped at the right edge   every control's box inside the sheet
 *   the sheet fits the screen              sheet rect inside the viewport
 *   every field can be brought into view   scrolled to, then not under the bar
 *   and it is the field that is on top     elementFromPoint at its centre
 *   the last action is reachable           a touch drag reaches SAVE and back
 *   the page behind stays put              wheel over the backdrop moves nothing
 *   the page lock is released              closing restores scroll and overflow
 *
 *   A short-screen case stands in for the phone keyboard: Chrome cannot open a
 *   software keyboard, so the viewport is cut to what is left above one.
 *
 *   API=http://127.0.0.1:8793 node tests/browser/fr1-package-edit-mobile.browser.mjs
 */

import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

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

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 6113, count: 1 });

/* A HARD ORDER, ON PURPOSE. Three package lines including a CUSTOM one (which
   adds a fourth box), a long unbroken word in the name, address and notes, and
   a real time window. Whatever widens a row on a real Saturday is in here. */
const created = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'fr1pkg-' + stamp,
  customer_name: 'ZZ Pkg Mobile Bartholomew-Featherstonehaugh ' + stamp,
  phone: '(555) 861-' + String(stamp).slice(-4),
  email: 'averyveryverylongemailaddressforwidthtesting' + stamp + '@example.com',
  address: '12345 Extraordinarilylongroadnamewithoutanyspaces Parkway, Cumming GA 30041',
  service: 'STACKED', requested_date: DAY,
  time_commitment: '09:00-16:00',
  notes: 'Gate code 4411. Stack beside the shed under the overhang, not against the fence. ' +
    'Pneumonoultramicroscopicsilicovolcanoconiosis-length-unbroken-token-to-test-wrapping.',
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 2 }, { package: 'CUSTOM', quantity: 1, custom_pieces: 45 },
          { package: 'SENIOR', quantity: 1 }] } });
const ORDER = created.data && created.data.order_id;
ok('the fixture order exists (three package lines, one CUSTOM)', !!ORDER, created);

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

try {
  await chrome.setViewport(375, 667);
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    document.getElementById('deviceLabel').value = 'FR1 Pkg ' + ${stamp};
    document.getElementById('newPin').value = '4242';
    document.getElementById('secretInput').value = ${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* ORDERS, so there is a real page behind the sheet that COULD scroll. */
  await chrome.eval(`(function(){ var t=document.querySelector('.tab[data-screen="orders"]'); if(t)t.click(); return 1; })()`);
  await wait(1500);

  const openSheet = async () => {
    await chrome.eval(`(function(){
      var old = document.getElementById('opSheet'); if (old) old.remove();
      var d = document.getElementById('zzPkgProbe');
      if (!d) {
        d = document.createElement('button');
        d.id = 'zzPkgProbe'; d.setAttribute('data-act', 'order-edit');
        d.setAttribute('data-id', ${JSON.stringify(ORDER)});
        d.style.position = 'fixed'; d.style.left = '-9999px';
        (document.querySelector('#main') || document.body).appendChild(d);
      }
      d.click(); return 1; })()`);
    for (let i = 0; i < 30; i++) {
      await wait(200);
      const n = await chrome.eval(`document.querySelectorAll('#opSheet .pkgline').length`);
      if (n >= 3) break;
    }
    await wait(500);
  };
  const closeSheet = async () => {
    await chrome.eval(`(function(){ var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b) b.click(); return 1; })()`);
    await wait(300);
  };

  /* THE MEASUREMENT, in the page. Every number is one a ruler could confirm. */
  const MEASURE = `(function(){
    var W = window.innerWidth, H = window.innerHeight;
    var doc = document.documentElement;
    var sheet = document.querySelector('#opSheet .sheet');
    if (!sheet) return JSON.stringify({ noSheet: true });
    var sr = sheet.getBoundingClientRect();
    var bar = sheet.querySelector('.sheet-actions');
    var barSticky = bar && getComputedStyle(bar).position === 'sticky';
    var out = {
      W: W, H: H,
      docScrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth,
      sheetScrollW: sheet.scrollWidth, sheetClientW: sheet.clientWidth,
      sheetScrollH: sheet.scrollHeight, sheetClientH: sheet.clientHeight,
      sheetOverflowY: getComputedStyle(sheet).overflowY,
      sheetTop: Math.round(sr.top), sheetBottom: Math.round(sr.bottom),
      sheetLeft: Math.round(sr.left), sheetRight: Math.round(sr.right),
      htmlOverflowY: getComputedStyle(doc).overflowY,
      barSticky: barSticky,
      barH: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
      wide: [], lines: sheet.querySelectorAll('.pkgline').length
    };
    /* NOTHING PAST THE SHEET'S OWN EDGES. overflow-x on the page would hide
       this from a scrollWidth check; a box that ends past the sheet is text or
       a control somebody cannot see, however it is hidden. */
    var all = sheet.querySelectorAll('input, select, textarea, button, label, p, h2, strong, span, summary, .pkgline, .pkgtotal-row');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      if (r.left < sr.left - 1 || r.right > sr.right + 1 || r.left < -1 || r.right > W + 1) {
        out.wide.push({ tag: el.tagName, id: el.id, cls: String(el.className).slice(0, 40),
          l: Math.round(r.left), r: Math.round(r.right),
          text: (el.textContent || '').trim().slice(0, 30) });
      }
    }
    out.wide = out.wide.slice(0, 8);
    return JSON.stringify(out);
  })()`;

  /* EVERY FIELD, BROUGHT INTO VIEW THE WAY FOCUS BRINGS IT, is on screen, inside
     the sheet's visible part, clear of the action bar, and is itself the thing
     under a finger at its centre. */
  const REACH = `(function(){
    var sheet = document.querySelector('#opSheet .sheet');
    var bar = sheet.querySelector('.sheet-actions');
    var sticky = bar && getComputedStyle(bar).position === 'sticky';
    var ctrls = sheet.querySelectorAll('#sheetBody input, #sheetBody select, #sheetBody textarea');
    var bad = [], checked = 0;
    for (var i = 0; i < ctrls.length; i++) {
      var c = ctrls[i];
      if (c.closest('details:not([open])')) continue;
      var r0 = c.getBoundingClientRect();
      if (r0.width < 1 || r0.height < 1) continue;
      c.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      var sr = sheet.getBoundingClientRect();
      var r = c.getBoundingClientRect();
      var floor = Math.min(sr.bottom, window.innerHeight);
      if (sticky) floor = Math.min(floor, bar.getBoundingClientRect().top);
      var inside = r.top >= Math.max(sr.top, 0) - 1 && r.bottom <= floor + 1 &&
                   r.left >= sr.left - 1 && r.right <= sr.right + 1;
      var hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
      var onTop = !!hit && (hit === c || c.contains(hit) || (hit.closest && hit.closest('label') === c.closest('label')));
      checked++;
      if (!inside || !onTop) bad.push({ id: c.id || c.getAttribute('data-line-field'), inside: inside, onTop: onTop,
        top: Math.round(r.top), bottom: Math.round(r.bottom), floor: Math.round(floor),
        hit: hit ? (hit.tagName + '.' + String(hit.className).slice(0, 30)) : null });
    }
    sheet.scrollTop = 0;
    return JSON.stringify({ checked: checked, bad: bad.slice(0, 6) });
  })()`;

  const SIZES = [[320, 568], [375, 667], [390, 844], [430, 932]];
  for (const big of [false, true]) {
    for (const [w, h] of SIZES) {
      const tag = w + (big ? '-200' : '');
      console.log('\n== ' + w + 'x' + h + (big ? ' at 200% text' : '') + ' ==');
      await chrome.setViewport(w, h);
      await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; return 1; })()`);
      await wait(300);
      /* A page scrolled part-way down, so "the page behind did not move" means
         something. */
      await chrome.eval(`(function(){ window.scrollTo(0, 120); return window.scrollY; })()`);
      const pageYBefore = await chrome.eval('window.scrollY');
      await openSheet();
      const m = JSON.parse(await chrome.eval(MEASURE));
      ok(tag + ' the edit sheet opens with all three package lines', m.lines >= 3, m);
      ok(tag + ' the page never scrolls sideways (document ' + m.docScrollW + ' <= ' + (m.W + 1) + ')',
         m.docScrollW <= m.W + 1 && m.bodyScrollW <= m.W + 1, { doc: m.docScrollW, body: m.bodyScrollW, W: m.W });
      ok(tag + ' the sheet never scrolls sideways (' + m.sheetScrollW + ' <= ' + (m.sheetClientW + 1) + ')',
         m.sheetScrollW <= m.sheetClientW + 1, m);
      ok(tag + ' nothing in the sheet extends past its edges', m.wide.length === 0, m.wide);
      ok(tag + ' the sheet fits the screen', m.sheetTop >= 0 && m.sheetBottom <= m.H + 1 &&
         m.sheetLeft >= 0 && m.sheetRight <= m.W + 1, m);
      ok(tag + ' the sheet is the one thing that scrolls (overflow-y ' + m.sheetOverflowY + ')',
         /auto|scroll/.test(m.sheetOverflowY), m);
      ok(tag + ' the page behind is locked while the sheet is open', m.htmlOverflowY === 'hidden', m);
      if (m.noSheet) continue;
      if (m.barSticky) {
        ok(tag + ' a sticky action bar is small next to the sheet (' + m.barH + ' of ' + m.sheetClientH + ')',
           m.barH <= m.sheetClientH * 0.25, m);
      }

      const reach = JSON.parse(await chrome.eval(REACH));
      ok(tag + ' every field (' + reach.checked + ') can be brought fully into view, clear of the buttons',
         reach.checked >= 12 && reach.bad.length === 0, reach);

      /* SCREENSHOTS: top, the package lines, the bottom. */
      await chrome.eval(`(function(){ document.querySelector('#opSheet .sheet').scrollTop = 0; return 1; })()`);
      await wait(150);
      await chrome.screenshot('fr1-pkg-top-' + tag);
      await chrome.eval(`(function(){ var s=document.querySelector('#opSheet .sheet');
        var l=document.getElementById('o_lines'); s.scrollTop = l.offsetTop - 8; return s.scrollTop; })()`);
      await wait(150);
      await chrome.screenshot('fr1-pkg-middle-' + tag);

      /* A FINGER, NOT A PROPERTY. Drag the sheet up from the first field until
         SAVE is on screen, then all the way back. */
      await chrome.eval(`(function(){ document.querySelector('#opSheet .sheet').scrollTop = 0; return 1; })()`);
      const cx = Math.round(w / 2);
      /* A FINGER, TWO WAYS (as in operator-field-ready, RI1-DECISION): CDP's synthesized touch
         scroll does nothing on CI's Linux headless Chrome, which is how this suite passed 132/0 on
         a Mac and failed 115/17 in gate run 36235301341. The gesture is tried as CDP synthesizes
         it and, only if the sheet did not move, sent again as the raw touch stream a finger
         produces. The assertions still demand that the sheet moved. */
      const sheetFinger = async (x, y, dy) => {
        const pos = () => chrome.eval(`document.querySelector('#opSheet .sheet').scrollTop`);
        const before = await pos();
        await chrome.send('Input.synthesizeScrollGesture', { x, y, yDistance: dy, gestureSourceType: 'touch', speed: 2400 }, 20000);
        if ((await pos()) !== before) return 'synthesized';
        await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        for (let i = 1; i <= 12; i++) {
          await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + Math.round((dy * i) / 12) }] });
          await wait(16);
        }
        await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        return 'touch-events';
      };
      /* DRAG UNTIL THERE, WHILE IT KEEPS MOVING (rc-pins-3 round 2). A fixed 40 drags ran out on the
         tallest case (320 px at 200% text, about 5,800 px of sheet) on a slower CI runner, where each
         synthetic swipe travels less: the sheet had moved thousands of pixels and was still moving. So
         the loop now keeps going while the sheet moves and stops when it has not moved for STALL drags
         in a row, with a large backstop. A sheet that cannot scroll still fails, on the first stall. */
      const STALL = 4, BACKSTOP = 250;
      const dragUntil = async (done, y0, dy) => {
        const log = { n: 0, how: {}, first: [], stalledAt: null, still: 0 };
        let still = 0;
        for (let i = 0; i < BACKSTOP; i++) {
          if (await chrome.eval(done)) break;
          const from = await chrome.eval(`Math.round(document.querySelector('#opSheet .sheet').scrollTop)`);
          const how = await sheetFinger(cx, y0, dy);
          const to = await chrome.eval(`Math.round(document.querySelector('#opSheet .sheet').scrollTop)`);
          log.n += 1; log.how[how] = (log.how[how] || 0) + 1;
          if (log.first.length < 4) log.first.push(from + '>' + to);
          still = Math.abs(to - from) < 2 ? still + 1 : 0;
          if (still >= STALL) { log.stalledAt = to; break; }
        }
        log.still = still;
        return log;
      };
      const downLog = await dragUntil(`(function(){ var s=document.querySelector('#opSheet .sheet');
          return s.scrollTop + s.clientHeight >= s.scrollHeight - 2; })()`, Math.round(h * 0.75), -Math.round(h * 0.4));
      const bottom = JSON.parse(await chrome.eval(`(function(){
        var s = document.querySelector('#opSheet .sheet');
        var ok = s.querySelector('[data-sheet-ok]');
        var r = ok.getBoundingClientRect();
        var hit = document.elementFromPoint(r.left + r.width/2, r.top + r.height/2);
        var last = s.querySelector('#sheetBody details:last-of-type summary');
        var lr = last ? last.getBoundingClientRect() : null;
        return JSON.stringify({ atEnd: s.scrollTop + s.clientHeight >= s.scrollHeight - 2,
          scrollTop: Math.round(s.scrollTop), saveOnScreen: r.top >= 0 && r.bottom <= window.innerHeight + 1,
          saveTappable: !!hit && (hit === ok || ok.contains(hit)),
          lastVisible: !!lr && lr.top >= 0 && lr.bottom <= window.innerHeight + 1,
          lastTappable: !!lr && (function(){ var e=document.elementFromPoint(lr.left+10, lr.top+lr.height/2);
            return !!e && (e === last || last.contains(e)); })(),
          pageY: window.scrollY });
      })()`));
      ok(tag + ' a finger drag reaches the end of the sheet', bottom.atEnd && bottom.scrollTop > 0,
         bottom.atEnd ? bottom : { stalledAt: downLog.stalledAt, n: downLog.n, how: downLog.how, moves: downLog.first.join(','), ...bottom });
      ok(tag + ' and SAVE is on screen and tappable there', bottom.saveOnScreen && bottom.saveTappable, bottom);
      ok(tag + ' and the last control in the form is not under the buttons', bottom.lastVisible && bottom.lastTappable, bottom);
      await chrome.screenshot('fr1-pkg-bottom-' + tag);

      /* Past the end: the drag must not carry on into the page behind. */
      await sheetFinger(cx, Math.round(h * 0.75), -Math.round(h * 0.4));
      /* And a wheel on the dimmed page above the sheet, if any is showing. */
      const above = await chrome.eval(`Math.round(document.querySelector('#opSheet .sheet').getBoundingClientRect().top)`);
      if (above > 12) {
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: Math.round(above / 2), deltaX: 0, deltaY: 400 });
        await wait(250);
      }
      const pageYDuring = await chrome.eval('window.scrollY');
      ok(tag + ' the page behind did not move while the sheet was worked', pageYDuring === pageYBefore,
         { before: pageYBefore, during: pageYDuring });

      /* WHAT EACH DRAG BACK DID (rc-pins-2 round 2: 320-200 stayed at scrollTop 130 after 40 drags and
         nothing said why). Recorded only for the failure message: the method the finger used, where the
         sheet was before and after, what was under the finger, and what else could have scrolled. */
      const probe = (y) => chrome.eval(`(function(){ var s = document.querySelector('#opSheet .sheet');
        var e = document.elementFromPoint(${cx}, ${y});
        var b = document.querySelector('#opSheet');
        return JSON.stringify({ top: s ? Math.round(s.scrollTop) : null, sh: s ? s.scrollHeight : null,
          ch: s ? s.clientHeight : null, ov: s ? getComputedStyle(s).overflowY : null,
          under: e ? (e.tagName + (e.id ? '#' + e.id : '') + (e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\\s+/).slice(0, 2).join('.') : '')) : null,
          inSheet: !!(e && s && s.contains(e)), pageY: window.scrollY, backdropTop: b ? Math.round(b.scrollTop) : null,
          active: document.activeElement ? document.activeElement.tagName : null }); })()`);
      const dragLog = [];
      let upStill = 0, upStalledAt = null;
      for (let i = 0; i < BACKSTOP; i++) {
        const atTop = await chrome.eval(`document.querySelector('#opSheet .sheet').scrollTop <= 1`);
        if (atTop) break;
        const y0 = Math.round(h * 0.35);
        const before = JSON.parse(await probe(y0));
        const how = await sheetFinger(cx, y0, Math.round(h * 0.4));
        const afterTop = await chrome.eval(`Math.round(document.querySelector('#opSheet .sheet').scrollTop)`);
        dragLog.push({ i, how, from: before.top, to: afterTop, under: before.under, inSheet: before.inSheet });
        upStill = Math.abs(afterTop - before.top) < 2 ? upStill + 1 : 0;
        if (upStill >= STALL) { upStalledAt = afterTop; break; }
      }
      const stuck = await chrome.eval(`document.querySelector('#opSheet .sheet').scrollTop > 1`);
      if (stuck) await chrome.screenshot('fr1-pkg-dragback-stuck-' + tag);
      const stuckProbe = stuck ? JSON.parse(await probe(Math.round(h * 0.35))) : null;
      const top = JSON.parse(await chrome.eval(`(function(){
        var s = document.querySelector('#opSheet .sheet');
        var f = s.querySelector('h2').getBoundingClientRect();
        return JSON.stringify({ scrollTop: Math.round(s.scrollTop), titleTop: Math.round(f.top),
          titleVisible: f.top >= 0 && f.top < window.innerHeight }); })()`));
      ok(tag + ' and a drag back reaches the top of the sheet', top.scrollTop <= 1 && top.titleVisible,
         stuck ? {
           /* Most telling first: the gate's job log keeps the first 300 characters of a failure. */
           stalledAt: upStalledAt, under: stuckProbe && stuckProbe.under, inSheet: stuckProbe && stuckProbe.inSheet, ov: stuckProbe && stuckProbe.ov,
           how: dragLog.reduce((m, d) => (m[d.how] = (m[d.how] || 0) + 1, m), {}),
           moves: dragLog.slice(0, 4).map((d) => d.from + '>' + d.to).join(','), n: dragLog.length,
           top: top.scrollTop, titleTop: top.titleTop, pageY: stuckProbe && stuckProbe.pageY,
           backdropTop: stuckProbe && stuckProbe.backdropTop, sh: stuckProbe && stuckProbe.sh, ch: stuckProbe && stuckProbe.ch,
           active: stuckProbe && stuckProbe.active } : top);

      await closeSheet();
      const after = JSON.parse(await chrome.eval(`JSON.stringify({ y: window.scrollY,
        ov: getComputedStyle(document.documentElement).overflowY, open: !!document.getElementById('opSheet') })`));
      ok(tag + ' closing releases the page where it was', !after.open && after.ov !== 'hidden' && after.y === pageYBefore,
         { after, pageYBefore });
    }
  }

  /* THE KEYBOARD. What is left of a 375x667 phone above the keyboard is
     roughly 375x360; the sheet has to live inside that, with the field being
     typed in above the buttons and SAVE still reachable. */
  for (const big of [false, true]) {
    const tag = 'kbd-375' + (big ? '-200' : '');
    console.log('\n== keyboard open (375x360)' + (big ? ' at 200% text' : '') + ' ==');
    await chrome.setViewport(375, 360);
    await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; return 1; })()`);
    await openSheet();
    const m = JSON.parse(await chrome.eval(MEASURE));
    ok(tag + ' the sheet fits above the keyboard', m.sheetTop >= 0 && m.sheetBottom <= m.H + 1, m);
    ok(tag + ' no sideways movement', m.docScrollW <= m.W + 1 && m.sheetScrollW <= m.sheetClientW + 1, m);
    if (m.barSticky) ok(tag + ' the buttons take at most a quarter of what is left', m.barH <= m.sheetClientH * 0.25, m);
    /* Focus a package quantity the real way, then type. */
    await chrome.focus('#opSheet [data-line-field="quantity"][data-line="1"]');
    await wait(400);
    const f = JSON.parse(await chrome.eval(`(function(){
      var s = document.querySelector('#opSheet .sheet'), c = document.activeElement;
      var r = c.getBoundingClientRect(), sr = s.getBoundingClientRect();
      var bar = s.querySelector('.sheet-actions');
      var floor = Math.min(sr.bottom, window.innerHeight);
      if (getComputedStyle(bar).position === 'sticky') floor = Math.min(floor, bar.getBoundingClientRect().top);
      return JSON.stringify({ field: c.getAttribute('data-line-field'), top: Math.round(r.top),
        bottom: Math.round(r.bottom), floor: Math.round(floor), sheetTop: Math.round(sr.top) }); })()`));
    ok(tag + ' the focused package field sits above the buttons', f.field === 'quantity' &&
       f.top >= f.sheetTop - 1 && f.bottom <= f.floor + 1, f);
    const reach = JSON.parse(await chrome.eval(REACH));
    ok(tag + ' every field can still be brought into view', reach.bad.length === 0, reach);
    await chrome.eval(`(function(){ var s=document.querySelector('#opSheet .sheet'); s.scrollTop = s.scrollHeight; return 1; })()`);
    await wait(200);
    const save = await chrome.eval(`(function(){ var b=document.querySelector('#opSheet [data-sheet-ok]');
      var r=b.getBoundingClientRect(); var e=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
      return r.top >= 0 && r.bottom <= window.innerHeight + 1 && !!e && (e===b || b.contains(e)); })()`);
    ok(tag + ' SAVE is reachable at the end', save === true);
    await chrome.screenshot('fr1-pkg-bottom-' + tag);
    await closeSheet();
  }
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
} catch (err) {
  failures++;
  console.log('FAIL the suite crashed: ' + (err && err.stack || err));
} finally {
  chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
