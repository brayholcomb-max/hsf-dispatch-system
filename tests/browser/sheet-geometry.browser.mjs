/* OS1 / F_TEST_MATRIX L1 — EVERY OPERATOR SHEET, MEASURED ON A PHONE (sheet-geometry).
 *
 * THE FIELD REPORT, AGAIN. Sheets on Lyle's phone "move sideways, do not scroll all the way,
 * feel trapped, and the fixed buttons sit on top of things", and every past fix was measured on
 * one sheet (FR1's package edit) or at a desktop width. This suite measures FIVE sheets Lyle
 * actually opens, with one clean world and one Chrome:
 *
 *   A  package edit            order-edit          (FR1's sheet: many fields, a sticky SAVE)
 *   B  who is driving          open-availability   (a long pick-one list, no SAVE)
 *   C  drivers to contact      outreach-open       (async body, static Done)
 *   D  add revenue             add-revenue         (money form, sticky SAVE)
 *   E  long-distance price     distance-open       (a message, a select, a note, sticky SAVE)
 *   F  fee text                 fee-text-open       (the drafted text, COPY, OPEN GOOGLE VOICE, I SENT IT)
 *
 * at 320 / 375 / 390 / 430 wide, at 100% and 200% text, and with the keyboard up (390x430: what
 * is left of a phone above a software keyboard; Chrome cannot open one). For each:
 *
 *   no sideways scroll          document and sheet scrollWidth vs their widths
 *   nothing past the edges      every control's box inside the sheet
 *   the sheet fits the screen   and it is the thing that scrolls; the page behind is locked
 *   the last control            with the sheet scrolled to the end, it is on screen, above a
 *                               sticky bar, and on top at its centre
 *   every control               brought into view the way focus does, it is inside the visible
 *                               sheet, clear of a sticky bar, and itself under a finger at its
 *                               centre: never the bar, the tabs or the app bar
 *   thumb-sized                 every control at least 44 css px tall
 *   Cancel reachable            and tappable at the end of the sheet
 *   no trap, no bleed           a finger drag inside the sheet moves the SHEET, not the page;
 *                               dragging past its end, or a wheel over the backdrop, moves nothing
 *   the lock is released        closing restores the page where it was
 *
 * THE FINGER, TWO WAYS (operator-field-ready / RI1): CDP's synthesized touch scroll does nothing
 * on CI's Linux headless Chrome. The gesture is tried as CDP synthesizes it and, only if nothing
 * moved, replayed as the raw touch stream a finger produces. The assertions still demand that the
 * sheet moved. A harness that cannot move anything reports NOT RUN for that check, never PASS.
 *
 * Not measured here, and why: the pay sheet needs a compensation row from a closed day (covered
 * by browser/money-back-office), and the operating-cycle spine is another lane's screen.
 *
 * Written by the OS1 field lane; run by the integrator (never run beside another lane's server).
 *   API=http://127.0.0.1:8788 node tests/browser/sheet-geometry.browser.mjs
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0, notRun = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 500) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const skip = (label, why) => { notRun++; console.log('NOT RUN ' + label + '  (' + why + ')'); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
{
  /* Browser suites read deploy/ (memory: hsf-browser-suites-read-deploy). */
  const root = join(HERE, '..', '..');
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync(join(root, 'operator', f), 'utf8') !== readFileSync(join(root, 'deploy/operator', f), 'utf8'); }
    catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* ---------------------------------------------------------------- fixtures (ZZ, 555-01xx) */
const stamp = Date.now();
const tail4 = String(stamp).slice(-4);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7219, count: 1 });

/* A HARD ORDER for the package sheet: three lines including CUSTOM, long unbroken words. */
const hard = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'sheetgeo-pkg-' + stamp,
  customer_name: 'ZZ Sheetgeo Bartholomew-Featherstonehaugh ' + stamp, phone: '(555) 071-' + tail4,
  address: '12345 Extraordinarilylongroadnamewithoutanyspaces Parkway, Cumming GA 30041',
  service: 'STACKED', requested_date: DAY, time_commitment: '09:00-16:00',
  notes: 'Pneumonoultramicroscopicsilicovolcanoconiosis-length-unbroken-token-to-test-wrapping.',
  source_timestamp: new Date().toISOString(),
  items: [{ package: 'JUNIOR', quantity: 2 }, { package: 'CUSTOM', quantity: 1, custom_pieces: 45 },
          { package: 'SENIOR', quantity: 1 }] } });
const PKG_ORDER = hard.data && hard.data.order_id;
ok('fixture: the hard order exists', !!PKG_ORDER, hard);

/* A LONG DRIVE for the distance sheet (the test road control states the minutes). */
const far = await api('/api/operator/orders', {
  headers: { 'X-HSF-Test-Road-Minutes': '58', 'X-HSF-Test-Road-Miles': '41' },
  body: { source_type: 'MANUAL', source_key: 'sheetgeo-far-' + stamp,
    customer_name: 'ZZ Sheetgeo Cedarbyfarthinghamsworth ' + stamp, phone: '(555) 072-' + tail4,
    address: '9 Invented Faraway Ridge ' + stamp + ', Dawsonville', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
const FAR_ORDER = far.data && far.data.order_id;
ok('fixture: an order waiting on a long-distance price exists',
   !!FAR_ORDER && far.data.distance && far.data.distance.needs_decision, far.data && far.data.distance);
/* operator-release-b-3 (owner 2026-10-12): while a far order's confirmation is unsent it carries the fee and the separate fee text is
   folded into it. The F-fee-text sheet below is the SEPARATE fee text (the path for an order confirmed before its drive was known), so
   this order is confirmed by phone first, as that happens in the field. */
await api('/api/operator/messages-due', { body: { order_id: FAR_ORDER, type: 'ACK_SENT', action: 'ALREADY_HANDLED', channel: 'CALL',
  note: 'phoned the customer', idempotency_key: 'sheetgeo-ack-' + stamp } });

/* Drivers, so the availability and outreach sheets have rows. */
for (const n of ['Quillfeather', 'Arlowhitcombe', 'Birchleyworth']) {
  const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ Sheetgeo ' + n + ' ' + stamp,
    phone: '(555) 07' + String(3 + ['Quillfeather', 'Arlowhitcombe', 'Birchleyworth'].indexOf(n)) + '-' + tail4,
    training_status: 'READY', driver_tier: 1 } });
  if (d.data && d.data.driver_id && n !== 'Birchleyworth') {
    await api('/api/operator/availability', { body: { date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
  }
}

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

/* ------------------------------------------------------------------- in-page probes */
const click = (act, attrs = {}) => chrome.eval(`(function(){
  var old = document.getElementById('zzSheetProbe'); if (old) old.remove();
  var d = document.createElement('button'); d.id = 'zzSheetProbe';
  d.setAttribute('data-act', ${JSON.stringify(act)});
  var a = ${JSON.stringify(attrs)}; for (var k in a) d.setAttribute(k, a[k]);
  d.style.position = 'fixed'; d.style.left = '-9999px';
  (document.querySelector('#main') || document.body).appendChild(d);
  d.click(); return 1; })()`);
const closeAnySheet = () => chrome.eval(`(function(){ var s = document.getElementById('opSheet');
  if (!s) return 0; var c = s.querySelector('[data-sheet-cancel]'); if (c) c.click(); else s.remove(); return 1; })()`);

/* How each sheet is opened, and when it counts as open (its own content, not "Loading…"). */
const SHEETS = [
  { key: 'A-package-edit', open: () => click('order-edit', { 'data-id': PKG_ORDER }),
    ready: `document.querySelectorAll('#opSheet .pkgline').length >= 3` },
  /* go-routes is a SCREEN change (Orders -> the day view), and since tab-scroll-top-1 (5.0H.106.3) a
     new screen opens at its top. So the day view is opened BEFORE the page is put at 120, and the
     no-bleed / release measurements are taken on the screen the sheet actually opens over. */
  { key: 'B-availability', before: async () => { await click('go-routes', { 'data-date': DAY }); await wait(1200); },
    open: async () => {
      await click('go-routes', { 'data-date': DAY });
      for (let i = 0; i < 30; i++) {
        await wait(400);
        await click('open-availability');
        await wait(250);
        if (await chrome.eval(`!!document.querySelector('#opSheet [data-act="avail-set"]')`)) return;
      }
    }, ready: `!!document.querySelector('#opSheet [data-act="avail-set"]')` },
  { key: 'C-outreach', open: () => click('outreach-open', { 'data-date': DAY }),
    ready: `!!document.querySelector('#opSheet #sheetBody') && !/^\\s*Loading/.test(document.querySelector('#opSheet #sheetBody').innerText)` },
  { key: 'D-add-revenue', open: () => click('add-revenue'),
    ready: `!!document.querySelector('#opSheet #r_amount') || document.querySelectorAll('#opSheet #sheetBody input').length >= 3` },
  { key: 'E-distance-price', open: () => click('distance-open', { 'data-id': FAR_ORDER }),
    ready: `!!document.querySelector('#opSheet #dq_answer')` },
  /* delivery-fee-economics-1: the sheet Lyle actually opens now: the drafted fee text, COPY, OPEN GOOGLE VOICE,
     I SENT IT, and the quiet "Different fee (Bray)" link. The old price sheet above stays reachable. */
  { key: 'F-fee-text', open: () => click('fee-text-open', { 'data-id': FAR_ORDER }),
    ready: `!!document.querySelector('#opSheet #fee_msg')` }
];

/* THE MEASUREMENT. Every number is one a ruler could confirm. */
const MEASURE = `(function(){
  var W = window.innerWidth, H = window.innerHeight, doc = document.documentElement;
  var sheet = document.querySelector('#opSheet .sheet');
  if (!sheet) return JSON.stringify({ noSheet: true });
  var sr = sheet.getBoundingClientRect();
  var bar = sheet.querySelector('.sheet-actions');
  var out = { W: W, H: H, docScrollW: doc.scrollWidth, bodyScrollW: document.body.scrollWidth,
    sheetScrollW: sheet.scrollWidth, sheetClientW: sheet.clientWidth,
    sheetScrollH: sheet.scrollHeight, sheetClientH: sheet.clientHeight,
    sheetOverflowY: getComputedStyle(sheet).overflowY,
    sheetTop: Math.round(sr.top), sheetBottom: Math.round(sr.bottom),
    sheetLeft: Math.round(sr.left), sheetRight: Math.round(sr.right),
    htmlOverflowY: getComputedStyle(doc).overflowY,
    barSticky: !!bar && getComputedStyle(bar).position === 'sticky',
    barH: bar ? Math.round(bar.getBoundingClientRect().height) : 0, wide: [] };
  var all = sheet.querySelectorAll('input, select, textarea, button, label, p, h2, strong, span, summary, li');
  for (var i = 0; i < all.length; i++) {
    var el = all[i];
    if (el.closest('details:not([open])') && el.tagName !== 'SUMMARY') continue;
    var r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (r.left < sr.left - 1 || r.right > sr.right + 1 || r.left < -1 || r.right > W + 1) {
      out.wide.push({ tag: el.tagName, id: el.id, cls: String(el.className).slice(0, 40),
        l: Math.round(r.left), r: Math.round(r.right), text: (el.textContent || '').trim().slice(0, 30) });
    }
  }
  out.wide = out.wide.slice(0, 8);
  return JSON.stringify(out);
})()`;

/* Every control, brought into view the way focus brings it. Closed <details> content is laid out
   and counts as "visible" to a box check (memory: headless-measurement-traps), so it is skipped;
   its <summary> is a control and is measured. */
const REACH = `(function(){
  var sheet = document.querySelector('#opSheet .sheet');
  var bar = sheet.querySelector('.sheet-actions');
  var sticky = !!bar && getComputedStyle(bar).position === 'sticky';
  var ctrls = sheet.querySelectorAll('input, select, textarea, button, summary');
  var bad = [], small = [], checked = 0, covering = {};
  for (var i = 0; i < ctrls.length; i++) {
    var c = ctrls[i];
    if (c.type === 'hidden') continue;
    if (c.tagName !== 'SUMMARY' && c.closest('details:not([open])')) continue;
    /* A <summary> is reachable when ITS details is closed, but not when that details sits inside another closed one
       (schedule-calendar-1: "Add a second window" lives inside the closed "Limited hours" fold; a person opens the
       outer fold first, and then it is measured like any other control). */
    if (c.tagName === 'SUMMARY' && c.parentElement && c.parentElement.parentElement &&
        c.parentElement.parentElement.closest('details:not([open])')) continue;
    var r0 = c.getBoundingClientRect();
    if (r0.width < 1 || r0.height < 1) continue;
    var inBar = !!bar && bar.contains(c);
    c.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    var sr = sheet.getBoundingClientRect(), r = c.getBoundingClientRect();
    var floor = Math.min(sr.bottom, window.innerHeight);
    if (sticky && !inBar) floor = Math.min(floor, bar.getBoundingClientRect().top);
    var inside = r.top >= Math.max(sr.top, 0) - 1 && r.bottom <= floor + 1 &&
                 r.left >= sr.left - 1 && r.right <= sr.right + 1;
    var hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(r.height / 2, 20));
    var label = c.closest('label');
    var onTop = !!hit && (hit === c || c.contains(hit) || (!!label && label.contains(hit)));
    if (hit && !onTop) {
      var cover = hit.closest('.sheet-actions, .tabs, #tabs, .appbar, header, .bar');
      if (cover) covering[cover.className || cover.id] = (covering[cover.className || cover.id] || 0) + 1;
    }
    checked++;
    if (!inside || !onTop) bad.push({ tag: c.tagName, id: c.id || c.getAttribute('data-act') || c.getAttribute('data-line-field'),
      inside: inside, onTop: onTop, top: Math.round(r.top), bottom: Math.round(r.bottom), floor: Math.round(floor),
      hit: hit ? (hit.tagName + '.' + String(hit.className).slice(0, 30)) : null });
    var isBox = c.type === 'checkbox' || c.type === 'radio';
    var target = isBox && label ? label.getBoundingClientRect() : r;
    if (target.height < 44 - 0.5) small.push({ tag: c.tagName, id: c.id || c.getAttribute('data-act'),
      h: Math.round(target.height * 10) / 10 });
  }
  sheet.scrollTop = 0;
  return JSON.stringify({ checked: checked, bad: bad.slice(0, 6), small: small.slice(0, 6), covering: covering });
})()`;

/* With the sheet scrolled to its end: the last control, and Cancel. */
const END = `(function(){
  var s = document.querySelector('#opSheet .sheet');
  s.scrollTop = s.scrollHeight;
  var bar = s.querySelector('.sheet-actions');
  var sticky = !!bar && getComputedStyle(bar).position === 'sticky';
  var ctrls = Array.prototype.filter.call(s.querySelectorAll('#sheetBody input, #sheetBody select, #sheetBody textarea, #sheetBody button, #sheetBody summary'),
    function (c) { if (c.type === 'hidden') return false;
      if (c.tagName !== 'SUMMARY' && c.closest('details:not([open])')) return false;
      var r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
  var last = ctrls[ctrls.length - 1] || null;
  var floor = window.innerHeight;
  if (sticky) floor = Math.min(floor, bar.getBoundingClientRect().top);
  var lr = last ? last.getBoundingClientRect() : null;
  var lastHit = lr ? document.elementFromPoint(lr.left + lr.width / 2, lr.top + Math.min(lr.height / 2, 20)) : null;
  var cancel = s.querySelector('[data-sheet-cancel]');
  var cr = cancel ? cancel.getBoundingClientRect() : null;
  var cHit = cr ? document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2) : null;
  return JSON.stringify({
    scrollTop: Math.round(s.scrollTop),
    atEnd: s.scrollTop + s.clientHeight >= s.scrollHeight - 2,
    hasLast: !!last, lastId: last ? (last.id || last.getAttribute('data-act') || last.tagName) : null,
    lastVisible: !!lr && lr.top >= 0 && lr.bottom <= floor + 1,
    lastOnTop: !!lastHit && (lastHit === last || last.contains(lastHit) || (!!last.closest('label') && last.closest('label').contains(lastHit))),
    cancelOnScreen: !!cr && cr.top >= 0 && cr.bottom <= window.innerHeight + 1,
    cancelTappable: !!cHit && (cHit === cancel || cancel.contains(cHit)) });
})()`;

/* A FINGER on the sheet: try CDP's synthesized touch; if the sheet did not move, send the raw
   touch stream. Returns how it moved, or null when neither could move it (harness, not product). */
const sheetFinger = async (x, y, dy) => {
  const pos = () => chrome.eval(`document.querySelector('#opSheet .sheet').scrollTop`);
  const before = await pos();
  try {
    await chrome.send('Input.synthesizeScrollGesture', { x, y, yDistance: dy, gestureSourceType: 'touch', speed: 2400 }, 20000);
  } catch { /* unsupported: fall through to raw touch */ }
  if ((await pos()) !== before) return 'synthesized';
  await chrome.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await chrome.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 12; i++) {
    await chrome.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + Math.round((dy * i) / 12) }] });
    await wait(16);
  }
  await chrome.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await wait(120);
  return (await pos()) !== before ? 'touch-events' : null;
};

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
    document.getElementById('deviceLabel').value = 'ZZ Sheetgeo ' + ${stamp};
    document.getElementById('secretInput').value = ${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* A real page behind the sheets that COULD scroll. */
  await chrome.eval(`(function(){ var t=document.querySelector('.tab[data-screen="orders"]'); if(t)t.click(); return 1; })()`);
  await wait(1500);

  const CONFIGS = [];
  for (const big of [false, true]) {
    for (const [w, h] of [[320, 568], [375, 667], [390, 844], [430, 932]]) CONFIGS.push({ w, h, big, kbd: false });
  }
  for (const big of [false, true]) CONFIGS.push({ w: 390, h: 430, big, kbd: true });

  for (const sheetDef of SHEETS) {
    console.log('\n######## ' + sheetDef.key + ' ########');
    for (const cfg of CONFIGS) {
      const tag = sheetDef.key + ' ' + (cfg.kbd ? 'kbd-' : '') + cfg.w + 'x' + cfg.h + (cfg.big ? '@200%' : '');
      await closeAnySheet();
      await chrome.setViewport(cfg.w, cfg.h);
      await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${cfg.big ? "'32px'" : "''"}; return 1; })()`);
      await wait(250);
      if (sheetDef.before) await sheetDef.before();
      await chrome.eval(`(function(){ window.scrollTo(0, 120); return window.scrollY; })()`);
      const pageYBefore = await chrome.eval('window.scrollY');

      await sheetDef.open();
      let opened = false;
      for (let i = 0; i < 40; i++) {
        if (await chrome.eval(`!!(${sheetDef.ready})`)) { opened = true; break; }
        await wait(250);
      }
      await wait(400);
      ok(tag + ': the sheet opens with its own content', opened);
      if (!opened) continue;

      const m = JSON.parse(String(await chrome.eval(MEASURE)));
      if (m.noSheet) { ok(tag + ': sheet present', false, m); continue; }
      ok(tag + ': the page never scrolls sideways', m.docScrollW <= m.W + 1 && m.bodyScrollW <= m.W + 1,
         { doc: m.docScrollW, body: m.bodyScrollW, W: m.W });
      ok(tag + ': the sheet never scrolls sideways', m.sheetScrollW <= m.sheetClientW + 1, m);
      ok(tag + ': nothing extends past the sheet\'s edges', m.wide.length === 0, m.wide);
      ok(tag + ': the sheet fits the screen', m.sheetTop >= 0 && m.sheetBottom <= m.H + 1 &&
         m.sheetLeft >= 0 && m.sheetRight <= m.W + 1, m);
      ok(tag + ': the page behind is locked while the sheet is open', m.htmlOverflowY === 'hidden', m);
      const scrollable = m.sheetScrollH > m.sheetClientH + 4;
      if (scrollable) ok(tag + ': when it is taller than the screen, the sheet is what scrolls', /auto|scroll/.test(m.sheetOverflowY), m);
      if (m.barSticky) ok(tag + ': a sticky action bar is small next to the sheet', m.barH <= m.sheetClientH * 0.25, m);

      const reach = JSON.parse(String(await chrome.eval(REACH)));
      ok(tag + ': every control (' + reach.checked + ') comes fully into view, on top, clear of fixed bars',
         reach.checked >= 1 && reach.bad.length === 0, reach);
      ok(tag + ': every control is thumb-sized (>= 44 px)', reach.small.length === 0, reach.small);

      const end = JSON.parse(String(await chrome.eval(END)));
      ok(tag + ': at the end of the sheet the last control is on screen and on top',
         end.hasLast && end.lastVisible && end.lastOnTop, end);
      ok(tag + ': Cancel is reachable and tappable', end.cancelOnScreen && end.cancelTappable, end);
      await chrome.screenshot('sheetgeo-' + sheetDef.key + '-' + (cfg.kbd ? 'kbd-' : '') + cfg.w + (cfg.big ? '-200' : ''));

      /* NO TRAP, NO BLEED. */
      const cx = Math.round(cfg.w / 2);
      const sheetBox = JSON.parse(String(await chrome.eval(`(function(){ var r = document.querySelector('#opSheet .sheet').getBoundingClientRect();
        return JSON.stringify({ top: Math.round(r.top), bottom: Math.round(r.bottom) }); })()`)));
      await chrome.eval(`(function(){ document.querySelector('#opSheet .sheet').scrollTop = 0; return 1; })()`);
      if (scrollable) {
        const yIn = Math.round(Math.min(sheetBox.bottom - 20, sheetBox.top + (sheetBox.bottom - sheetBox.top) * 0.7));
        const how = await sheetFinger(cx, yIn, -Math.round((sheetBox.bottom - sheetBox.top) * 0.4));
        if (how === null) {
          skip(tag + ': a finger drag inside the sheet moves the sheet', 'neither CDP touch path moved anything on this Chrome');
        } else {
          const moved = await chrome.eval(`document.querySelector('#opSheet .sheet').scrollTop`);
          ok(tag + ': a finger drag inside the sheet moves the sheet (' + how + ')', Number(moved) > 0, moved);
        }
        await chrome.eval(`(function(){ var s=document.querySelector('#opSheet .sheet'); s.scrollTop = s.scrollHeight; return 1; })()`);
        await sheetFinger(cx, yIn, -Math.round((sheetBox.bottom - sheetBox.top) * 0.4));
      } else {
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx,
          y: Math.round((sheetBox.top + sheetBox.bottom) / 2), deltaX: 0, deltaY: 400 });
        await wait(200);
      }
      if (sheetBox.top > 12) {
        await chrome.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: Math.round(sheetBox.top / 2), deltaX: 0, deltaY: 400 });
        await wait(200);
      }
      const pageYDuring = await chrome.eval('window.scrollY');
      ok(tag + ': the page behind never moved while the sheet was worked (no bleed)', pageYDuring === pageYBefore,
         { before: pageYBefore, during: pageYDuring });

      /* THE KEYBOARD: the first text field, focused the real way, sits above the buttons. */
      if (cfg.kbd) {
        const focusSel = await chrome.eval(`(function(){
          var f = Array.prototype.find.call(document.querySelectorAll('#opSheet #sheetBody input:not([type=hidden]):not([type=checkbox]):not([type=radio]), #opSheet #sheetBody textarea'),
            function (c) { var r = c.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !c.closest('details:not([open])'); });
          if (!f) return '';
          if (!f.id) f.id = 'zzSheetgeoFocus';
          return '#' + f.id; })()`);
        if (!focusSel) {
          skip(tag + ': the focused field sits above the buttons', 'this sheet has no text field');
        } else {
          /* A REAL FOCUS, NOT A NO-OP. Sheets that open on a field (the order sheet focuses the
             customer name) already have it as activeElement, and the steps above then scrolled
             the sheet to its end. focus() on the element that already has focus does nothing:
             no scroll, no focusin, so the check measured a field nobody had just focused, left
             wherever the test's own scrolling put it. Moving focus away first makes this the
             focus a tap produces, which is what "the keyboard comes up on this field" means. */
          await chrome.eval(`(function(){ var a = document.activeElement; if (a && a !== document.body && a.blur) a.blur(); return 1; })()`);
          await chrome.focus('#opSheet ' + focusSel);
          await wait(450);
          const f = JSON.parse(String(await chrome.eval(`(function(){
            var s = document.querySelector('#opSheet .sheet'), c = document.activeElement;
            var r = c.getBoundingClientRect(), sr = s.getBoundingClientRect();
            var bar = s.querySelector('.sheet-actions');
            var floor = Math.min(sr.bottom, window.innerHeight);
            if (bar && getComputedStyle(bar).position === 'sticky') floor = Math.min(floor, bar.getBoundingClientRect().top);
            return JSON.stringify({ tag: c.tagName, top: Math.round(r.top), bottom: Math.round(r.bottom),
              floor: Math.round(floor), sheetTop: Math.round(sr.top) }); })()`)));
          ok(tag + ': the focused field sits above the buttons, inside the sheet',
             f.top >= f.sheetTop - 1 && f.bottom <= f.floor + 1, f);
        }
      }

      await closeAnySheet();
      await wait(250);
      const after = JSON.parse(String(await chrome.eval(`JSON.stringify({ y: window.scrollY,
        ov: getComputedStyle(document.documentElement).overflowY, open: !!document.getElementById('opSheet') })`)));
      ok(tag + ': closing releases the page where it was', !after.open && after.ov !== 'hidden' && after.y === pageYBefore,
         { after, pageYBefore });
    }
  }
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN ' + notRun);
process.exit(failures ? 1 : 0);
