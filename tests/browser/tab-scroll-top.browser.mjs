/* A NEW SCREEN OPENS AT ITS TOP (tab-scroll-top-1, Operator 5.0H.106.3).
 *
 * THE DEFECT (HSF_RT2_private/perf/SCROLL_CAPTURE_2026-10-07.md section 4, live 468173c at 320px):
 * switching screens while scrolled landed the NEXT screen part-way down, because every screen
 * paints into the same document and the window's offset carried over. Drivers & trucks -> Money
 * landed 3,602 px down, Money -> Orders 1,067 px, TODAY -> Drivers & trucks (via More) 627 px,
 * with the new screen's title above the top of the phone. TODAY itself always opened at 0.
 *
 * WHAT THIS PROVES, in a real browser at 320x568 and 390x844, on fake fixtures:
 *   scrolled far down on Drivers & trucks, Money, Orders and TODAY, a tab tap (or More -> a
 *     screen) opens the next screen at window.scrollY === 0, and it is still 0 once that screen's
 *     own answers have arrived (nothing async pushes it back down)
 *   the targets that deliberately place the page still win: the #reorders link (an alias of
 *     Customer messages' reorder rows since customer-messaging-2) lands on the first reorder row,
 *     and a TODAY card link (#card=<key>) still finds and focuses its card
 *   a sheet opened and closed on a scrolled screen leaves the page where it was, and neither a
 *     sheet nor a same-screen repaint (the reconnect re-render, the day view's quiet refresh)
 *     counts as a screen change
 *
 * It does NOT test "come back to where you left off" — that is an owner decision (Q4), not built.
 *
 *   node tests/browser/tab-scroll-top.browser.mjs        (API=http://127.0.0.1:8788) */

import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

/* The local D1 file, for backdating the one past-customer fixture (as repeat-revenue.browser does). */
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const stamp = Date.now();
const tail = String(stamp).slice(-5);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date().toISOString().slice(0, 10);
const shift = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

/* ---- fixtures: enough active orders that ORDERS is several screens long at both widths ---- */
let made = 0;
for (let i = 0; i < 18; i++) {
  const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'tst-' + i + '-' + stamp,
    customer_name: 'ZZ Tess Tscroll' + String.fromCharCode(97 + i) + tail,
    phone: '(9' + String(stamp + i).slice(-2) + ') 555-01' + String(10 + i),
    address: (30 + i) + ' Zscroll Way, Cumming', service: 'STACKED',
    requested_date: shift(today, 3 + (i % 5)), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  if (r.data && r.data.order_id) made++;
}
eq('fixture: 18 active orders exist', made, 18);

/* ---- fixture: one past customer from last season, so #reorders has a reorder row to land on ---- */
{
  const ordered = shift(today, -362), delivered = shift(today, -360);
  const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'tsr-' + stamp,
    customer_name: 'ZZ Rob Tsreorder' + tail, title: 'Mr.', phone: '(9' + String(stamp).slice(-2) + ') 555-0188',
    address: '88 Zscroll Way, Cumming', service: 'STACKED', requested_date: delivered,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const OID = r.data && r.data.order_id;
  ok('fixture: a past customer from last season', !!OID && !!DB_FILE, { OID, DB_FILE });
  if (OID && DB_FILE) {
    sql(`UPDATE orders SET created_at = ${lit(ordered + 'T15:00:00.000Z')} WHERE id = ${lit(OID)}`);
    sql(`UPDATE raw_order_sources SET source_timestamp = ${lit(ordered + 'T15:00:00.000Z')} WHERE canonical_order_id = ${lit(OID)}`);
    await api('/api/operator/past-delivery', { body: { order_id: OID, delivered_on: delivered, payment_state: 'PAID',
      payment_method: 'CASH', reason: 'browser fixture: tab-scroll-top reorder landing' } });
  }
}

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true;
    await wait(250);
  }
  return false;
}

/* Taps, the way a thumb does them: no scrollTo of our own anywhere on the way. */
const tapTab = (s) => js(`(function(){ var t = document.querySelector('#tabs [data-screen="${s}"]'); if (!t) return 0; t.click(); return 1; })()`);
const tapMoreThen = (id) => js(`(function(){
  document.getElementById('moreBtn').click();
  var b = document.querySelector('[data-act="more-open"][data-id="${id}"]');
  if (!b) return 0; b.click(); return 1; })()`);
const resets = () => js(`window.__hsfScreenTopResets ? window.__hsfScreenTopResets() : -1`);
const SETTLED = `!/Loading…|Loading…/.test(document.getElementById('main').textContent)`;
/* What each screen looks like once it is drawn. */
const IS = {
  today: `document.querySelector('.tab--on') && document.querySelector('.tab--on').getAttribute('data-screen')==='today' && document.getElementById('cycleBody')`,
  orders: `document.getElementById('orderList') && document.querySelectorAll('#orderList .rowcard').length > 0`,
  money: `document.getElementById('dmCard') && document.getElementById('moneyHead')`,
  drivers: `document.getElementById('rosterBody') && !/Loading/.test(document.getElementById('rosterBody').textContent)`
};
const GO = {
  today: () => tapTab('today'),
  orders: () => tapTab('orders'),
  money: () => tapTab('money'),
  drivers: () => tapMoreThen('drivers')
};
async function arrive(name) {
  /* Already there (the previous switch landed on it): tapping More again would mean Done. */
  const here = await js(`(function(){try{return !!(${IS[name]})}catch(e){return false}})()`);
  if (!here) await GO[name]();
  const drawn = await waitFor(IS[name], 30000);
  await waitFor(SETTLED, 15000);
  await wait(500);
  return drawn;
}
/* Down to the bottom of whatever is on screen, the way a person would get there. */
const scrollToBottom = () => js(`(function(){
  var h = document.documentElement.scrollHeight; window.scrollTo(0, h);
  return new Promise(function (r) { setTimeout(function () { r(Math.round(window.scrollY)); }, 250); }); })()`);
const where = () => js(`JSON.stringify({ y: Math.round(window.scrollY), h: document.documentElement.scrollHeight, vh: window.innerHeight,
  title: (function(){ var t = document.querySelector('#main h1, #main h2'); return t ? Math.round(t.getBoundingClientRect().top) : null; })() })`).then(JSON.parse);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'today' })); return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    /* The new-order confirmations (the cards that carry a link key) are Bray's since release B (ASKS_AND_TEXTS), so the device enrols as Bray. */
    var who = document.getElementById('identitySel'); if (who) who.value = 'BRAY';
    document.getElementById('deviceLabel').value = 'Tab Scroll ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });
  ok('the screen-change hook is there', (await resets()) >= 0);

  /* ------------------------------------------------- tab switches while scrolled, both widths */
  const PAIRS = [
    ['drivers', 'money'],   /* capture: 3,602 px at 320 */
    ['money', 'orders'],    /* capture: 1,067 px at 320 */
    ['orders', 'money'],    /* capture:   650 px at 320 */
    ['today', 'drivers'],   /* capture:   627 px at 320, via More */
    ['money', 'drivers'],
    ['drivers', 'orders'],
    ['orders', 'today']     /* TODAY always landed at 0; it must still */
  ];
  for (const [w, h] of [[320, 568], [390, 844]]) {
    await chrome.setViewport(w, h);
    const at = ' at ' + w + 'x' + h;
    for (const [from, to] of PAIRS) {
      ok('  ' + from + ' is drawn' + at, await arrive(from));
      /* owner-review-train-3: TODAY is one item and one line, so it is short by design. The page behind
         "N more things" is where TODAY has length; scroll that one (a screen shorter than the phone cannot
         carry an offset, and TODAY is allowed to be that short). */
      if (from === 'today') await js(`(function(){ var b=document.querySelector('#main [data-act="today-more"]'); if(b) b.click(); return !!b; })()`);
      if (from === 'today') await wait(400);
      /* the money screen is one summary with its details behind a tap (owner-review-train-3): open them, as a person would to read them */
      if (from === 'money') { await js(`(function(){ var d=document.getElementById('moneyDetails'); if(d) d.open=true; return !!d; })()`); await wait(300); }
      const fromY = await scrollToBottom();
      const shortByDesign = from === 'today' && await js(`document.documentElement.scrollHeight - window.innerHeight < 300`);
      /* A screen shorter than the phone cannot carry an offset; the fixtures make every one long. */
      ok(from + ' scrolled far down before the switch' + at + ' (scrollY ' + fromY + ')', fromY >= 300 || shortByDesign, { fromY, shortByDesign });
      const before = await resets();
      await GO[to]();
      /* The very next frame: the new screen is in the document and the window is at its top. */
      const first = await js(`new Promise(function (r) { requestAnimationFrame(function () { r(Math.round(window.scrollY)); }); })`);
      const drawn = await waitFor(IS[to], 30000);
      await waitFor(SETTLED, 15000);
      await wait(700);
      const land = await where();
      ok(from + ' -> ' + to + at + ': opens at the top (first frame scrollY ' + first + ')', first === 0, { first, fromY });
      ok('  and is still at the top once its answers arrived' + at, drawn && land.y === 0, land);
      ok('  its title is on screen' + at, land.title !== null && land.title >= 0 && land.title < land.vh, land);
      ok('  the switch counted as one screen change' + at, (await resets()) > before);
      console.log('     ' + from + ' -> ' + to + at + ': from scrollY ' + fromY + ', new page height ' + land.h);
    }
  }

  /* ------------------------------------------------- deep links that target a card still land on it */
  await chrome.setViewport(320, 568);
  ok('money is drawn for the #reorders link', await arrive('money'));
  await js(`(function(){ var d=document.getElementById('moneyDetails'); if(d) d.open=true; return !!d; })()`); await wait(300);   /* owner-review-train-3: the details are behind one tap */
  ok('  money scrolled far down', (await scrollToBottom()) >= 300);
  await js(`(function(){ location.hash = 'reorders'; return 1; })()`);
  /* customer-messaging-2: #reorders opens Customer messages at its reorder rows, and the first reorder
     row is marked data-landed after the list's own load, which runs after the screen-top reset. */
  const LANDED = `document.querySelector('.msgq-head') && document.querySelector('#msgqList [data-msgq^="REORDER"][data-landed="1"]')`;
  ok('#reorders from a scrolled MONEY lands on the first reorder row of Customer messages (data-landed)',
    await waitFor(LANDED, 30000));
  await wait(400);
  const rr = await js(`JSON.stringify((function(){ var n = document.querySelector('#msgqList [data-msgq^="REORDER"][data-landed="1"]');
    if (!n) return null; var b = n.getBoundingClientRect();
    return { top: Math.round(b.top), vh: window.innerHeight, y: Math.round(window.scrollY) }; })())`).then(JSON.parse);
  ok('  and the row is on screen (its top inside the phone)', !!rr && rr.top >= -2 && rr.top < rr.vh, rr);

  /* A TODAY card link (#card=<key>): TODAY opens, finds the card and focuses it. */
  ok('today is drawn to pick a card', await arrive('today'));
  /* owner-review-train-3: TODAY shows one item; the cards are behind "N more things", opened as a person would to pick one. */
  await js(`(function(){ var b=document.querySelector('#main [data-act="today-more"]'); if(b) b.click(); return !!b; })()`);
  await waitFor(`document.querySelector('#main [data-card]')`, 30000);
  const card = await js(`(function(){
    var FOCUS = ${JSON.stringify(['go-routes', 'fix-truck', 'order-edit', 'more-open', 'outreach-open', 'go-reorders', 'go-now', 'go-activity'])};
    var cards = Array.prototype.slice.call(document.querySelectorAll('#main [data-card]'));
    /* Prefer a card whose main tap does not leave TODAY, so we can see where it landed. */
    var pick = null;
    cards.forEach(function (n) {
      var key = (n.getAttribute('data-card') || '').split(' ')[0];
      if (!/^[a-z]+:[A-Za-z0-9_:\\-.]+$/.test(key)) return;
      var main = n.querySelector('[data-main="1"]') || n.querySelector('.rowcard-actions button[data-act]');
      var act = main ? main.getAttribute('data-act') : '';
      if (!pick || (FOCUS.indexOf(act) === -1 && pick.leaves)) pick = { key: key, act: act, leaves: FOCUS.indexOf(act) !== -1 };
    });
    return JSON.stringify(pick); })()`).then(JSON.parse);
  ok('TODAY has a card with a key to link to', !!(card && card.key), card);
  console.log('     card link target: ' + JSON.stringify(card && { act: card.act, leaves_today: card.leaves }));
  if (card && card.key) {
    ok('orders is drawn for the #card link', await arrive('orders'));
    ok('  orders scrolled far down', (await scrollToBottom()) >= 300);
    await js(`(function(){ location.hash = 'card=' + encodeURIComponent(${JSON.stringify(card.key)}); return 1; })()`);
    ok('#card=<key> from a scrolled ORDERS still finds its card on TODAY',
      await waitFor(`window.__hsfLastFocus && window.__hsfLastFocus.key === ${JSON.stringify(card.key)} && window.__hsfLastFocus.found === true`, 40000),
      await js(`JSON.stringify(window.__hsfLastFocus || null)`));
    if (!card.leaves) {
      const fc = await js(`JSON.stringify((function(){ var n = document.querySelector('[data-focused="1"]'); if (!n) return null;
        var b = n.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), vh: window.innerHeight }; })())`).then(JSON.parse);
      ok('  and the focused card is on screen', !!fc && fc.bottom > 0 && fc.top < fc.vh, fc);
    }
    await js(`(function(){ var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); return 1; })()`);
  }

  /* ------------------------------------------------- sheets and same-screen repaints are not screen changes */
  ok('orders is drawn for the sheet check', await arrive('orders'));
  await js(`(function(){ var r = document.querySelectorAll('#orderList .rowcard'); r[r.length - 1].scrollIntoView({ block: 'center' }); return 1; })()`);
  await wait(300);
  const ySheet = Math.round(await js(`window.scrollY`));
  ok('  ORDERS scrolled down to its last order', ySheet >= 300, { ySheet });
  const beforeSheet = await resets();
  await js(`(function(){ var b = document.querySelectorAll('#orderList [data-act="order-edit"]'); b[b.length - 1].click(); return 1; })()`);
  const sheetOpen = await waitFor(`document.getElementById('opSheet')`, 20000);
  ok('an order sheet opens over the scrolled list', sheetOpen);
  await wait(500);
  eq('  the page behind did not move', Math.round(await js(`window.scrollY`)), ySheet);
  await js(`(function(){ var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); else document.getElementById('opSheet').remove(); return 1; })()`);
  await waitFor(`!document.getElementById('opSheet')`, 10000);
  await wait(400);
  eq('  closing it leaves the list where it was', Math.round(await js(`window.scrollY`)), ySheet);
  eq('  a sheet is not a screen change', await resets(), beforeSheet);

  const beforeOnline = await resets();
  await js(`(function(){ window.dispatchEvent(new Event('online')); return 1; })()`);
  await wait(800);
  eq('the reconnect repaint of the SAME screen is not a screen change', await resets(), beforeOnline);

  /* The day view's own quiet refresh keeps its position logic; it is never a screen change. */
  await js(`(function(){ location.hash = 'day:' + ${JSON.stringify(shift(today, 3))}; return 1; })()`);
  const dayDrawn = await waitFor(`document.getElementById('dayTitle')`, 30000);
  ok('the day view opens', dayDrawn);
  if (dayDrawn) {
    await waitFor(SETTLED, 15000);
    const beforeDay = await resets();
    await js(`(function(){ return window.__hsfAutoRefresh ? window.__hsfAutoRefresh('tab-scroll-top') : null; })()`);
    await wait(2200);
    eq('  its quiet refresh is not a screen change', await resets(), beforeDay);
  }
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
