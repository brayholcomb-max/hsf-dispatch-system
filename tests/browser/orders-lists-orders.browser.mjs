/* ORDERS LISTS ORDERS (orders-hotfix-1, Operator 5.0H.106.1; owner 2026-10-06).
 *
 * THE DEFECT. Live ORDERS put a "Reorder opportunities" card (23 past customers, each with a last
 * purchase month and a package) ABOVE the two real active orders. Lyle: "I do not know which order
 * it is, there's many many many orders on that page." Bray reported the same.
 *
 * WHAT THIS PROVES, in a real browser at phone widths, on fake fixtures:
 *   ORDERS at 390 and 320 shows the first real order without scrolling, and nothing from the
 *     reorder queue is in the list, its heading or its filters
 *   the heading reads "Active orders · N" and N is the number of orders listed under Active
 *   one compact line at the very bottom of ORDERS, "Past customers to text about reordering · N",
 *     opens the reorder queue on its own screen, with every action it had: APPROVE, SKIP, HOLD,
 *     COPY TEXT, I SENT IT, RELEASE, and the follow-up (I SENT THE FOLLOW-UP, THEY REPLIED,
 *     STOP TEXTING)
 *   TODAY's REORDERS_DUE card and the evening reminder's link (#reorders) open that screen directly
 *   at 320px and 200% text nothing scrolls sideways and the line is a 44px target
 *
 *   node tests/browser/orders-lists-orders.browser.mjs        (API=http://127.0.0.1:8788)
 *   HSF_SHOT_TAG=before  names the screenshots for a run against the previous build. */

import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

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
const TAG = process.env.HSF_SHOT_TAG || 'after';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 500) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
if (!DB_FILE) { console.log('\nNOT RUN — no local D1 file'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }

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

/* ---- fixtures: two real active orders, and four past customers due for a reorder text ---- */
const ACTIVE = [
  { name: 'ZZ Olive Qactivea' + tail, status: 'ACKNOWLEDGED', date: shift(today, 4), street: '11 Zolo Way, Cumming' },
  { name: 'ZZ Pearl Qactiveb' + tail, status: 'ACKNOWLEDGED', date: shift(today, 5), street: '12 Zolo Way, Cumming' },
  /* cancelled later in the run, to prove the Active view and its count follow (a cancel cannot be undone) */
  { name: 'ZZ Quinn Qactivec' + tail, status: 'NEW', date: shift(today, 6), street: '13 Zolo Way, Cumming' }
];
const PAST = ['Qpastone', 'Qpasttwo', 'Qpastthree', 'Qpastfour'].map((l, i) => ({
  last: l + tail, name: 'ZZ Rob ' + l + tail, phone: '(9' + String(stamp + i).slice(-2) + ') 555-01' + String(60 + i)
}));

for (const [i, a] of ACTIVE.entries()) {
  const made = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'olo-a' + i + '-' + stamp,
    customer_name: a.name, phone: '(9' + String(stamp + 7 + i).slice(-2) + ') 555-015' + i, address: a.street,
    service: 'STACKED', requested_date: a.date, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  a.id = made.data && made.data.order_id;
  if (a.id) sql(`UPDATE orders SET order_status = ${lit(a.status)} WHERE id = ${lit(a.id)}`);
}
ok('fixture: three active orders exist', ACTIVE.every((a) => a.id), ACTIVE);
const ordered = shift(today, -362), delivered = shift(today, -360);
for (const [i, p] of PAST.entries()) {
  const made = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'olo-p' + i + '-' + stamp,
    customer_name: p.name, title: 'Mr.', phone: p.phone, address: (20 + i) + ' Zpast Way, Cumming', service: 'STACKED',
    requested_date: delivered, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  p.oid = made.data && made.data.order_id;
  sql(`UPDATE orders SET created_at = ${lit(ordered + 'T15:00:00.000Z')} WHERE id = ${lit(p.oid)}`);
  sql(`UPDATE raw_order_sources SET source_timestamp = ${lit(ordered + 'T15:00:00.000Z')} WHERE canonical_order_id = ${lit(p.oid)}`);
  await api('/api/operator/past-delivery', { body: { order_id: p.oid, delivered_on: delivered, payment_state: 'PAID',
    payment_method: 'CASH', reason: 'browser fixture: a customer from last season' } });
}
const queue0 = (await api('/api/operator/repeat-revenue')).data || {};
for (const p of PAST) {
  const row = (queue0.opportunities || []).find((o) => String(o.customer || '').indexOf(p.last) !== -1);
  p.rr = row ? row.id : null;
}
ok('fixture: the four past customers are in the reorder queue', PAST.every((p) => p.rr), PAST.map((p) => p.rr));

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true;
    await wait(300);
  }
  return false;
}
const shots = [];
const shot = async (n) => { shots.push(await chrome.screenshot('orders-hotfix-' + TAG + '-' + n)); };
const openTab = (s) => js(`(function(){ var t = document.querySelector('#tabs [data-screen="${s}"]'); if (t) t.click(); window.scrollTo(0,0); return 1; })()`);
const ON_REORDERS = `document.querySelector('.tab--on') && document.querySelector('.tab--on').getAttribute('data-screen')==='orders' && ` +
  `document.getElementById('reorderCard') && document.getElementById('reorderCard').getAttribute('data-landed')==='1' && ` +
  `!document.getElementById('orderList') && document.querySelectorAll('#reorderCard [data-rr]').length > 0`;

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
    document.getElementById('deviceLabel').value = 'Orders Hotfix ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* ---------------------------------------------------------------- ORDERS at 390 and 320 */
  const readOrders = () => js(`(function(){
    var title = document.getElementById('orderListTitle');
    var list = document.getElementById('orderList');
    var rows = list ? list.querySelectorAll('.rowcard') : [];
    var first = rows[0] || null, top = first ? first.querySelector('.rowcard-top') : null;
    var tabs = document.getElementById('tabs');
    var tabsTop = tabs && !tabs.hidden ? tabs.getBoundingClientRect().top : window.innerHeight;
    var main = document.getElementById('main');
    var listCard = list ? list.closest('section') : null;
    var line = document.getElementById('reorderEntry');
    var lr = line ? line.getBoundingClientRect() : null;
    var names = Array.prototype.map.call(rows, function (r) { return (r.querySelector('.rowcard-top strong') || {}).textContent || ''; });
    return JSON.stringify({
      title: title ? title.textContent : null, titleCount: title ? title.getAttribute('data-count') : null,
      rows: rows.length, names: names,
      firstName: names[0] || null,
      firstTop: top ? Math.round(top.getBoundingClientRect().top) : null,
      firstCardTop: first ? Math.round(first.getBoundingClientRect().top) : null,
      rrMinTop: (function(){ var m = null;
        Array.prototype.forEach.call(document.querySelectorAll('#reorderEntryBox, #reorderEntry, #reorderCard, [data-rr], [data-rr-held], [data-rr-follow]'), function (e) {
          var t = e.getBoundingClientRect().top; if (m === null || t < m) m = t; });
        return m === null ? null : Math.round(m); })(),
      firstBottom: top ? Math.round(top.getBoundingClientRect().bottom) : null,
      tabsTop: Math.round(tabsTop), scrollY: Math.round(window.scrollY),
      rrInMain: main ? main.querySelectorAll('[data-rr], [data-rr-held], [data-rr-follow], #reorderCard').length : -1,
      reorderWordsAboveLine: main ? (function(){
        var t = ''; var kids = main.children;
        for (var i = 0; i < kids.length; i++) { if (kids[i].id === 'reorderEntryBox') break; t += ' ' + kids[i].textContent; }
        return /reorder|Last purchase|past customer/i.test(t); })() : null,
      listText: list ? list.textContent : '',
      line: line ? line.textContent : null, lineCount: line ? line.getAttribute('data-count') : null,
      lineAct: line ? line.getAttribute('data-act') : null,
      lineH: lr ? Math.round(lr.height) : 0,
      lineBelowList: !!(lr && listCard && lr.top >= listCard.getBoundingClientRect().bottom - 1),
      lineIsLast: !!(line && main && main.lastElementChild && main.lastElementChild.contains(line)),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      geo: ['header', '#main', '#orderSearch', '.segmented', '.addbyhand', '#orderListTitle', '#orderList .rowcard'].map(function (q) {
        var e = document.querySelector(q); if (!e) return q + ':-'; var r = e.getBoundingClientRect();
        return q + ':' + Math.round(r.top) + '-' + Math.round(r.bottom); }).join(' ')
    }); })()`).then(JSON.parse);

  const q = (await api('/api/operator/repeat-revenue')).data || {};
  const dueNow = (q.opportunities || []).length + (q.follow_ups || []).length;
  for (const w of [390, 320]) {
    await chrome.setViewport(w, w === 320 ? 568 : 844);
    await openTab('orders');
    const loaded = await waitFor(`document.getElementById('orderListTitle') && document.getElementById('orderListTitle').getAttribute('data-count') !== null && ` +
      `document.getElementById('reorderEntry') && document.getElementById('reorderEntry').getAttribute('data-count') !== null`, 30000);
    await js(`window.scrollTo(0,0)`); await wait(400);
    const o = await readOrders();
    const at = ' at ' + w + 'px';
    console.log('   geometry' + at + ': ' + o.geo + ' tabs:' + o.tabsTop);
    ok('ORDERS loads its list and its reorder line' + at, loaded, o);
    ok('  the first real order is on screen without scrolling' + at,
      o.rows > 0 && o.scrollY === 0 && o.firstTop >= 0 && o.firstBottom <= o.tabsTop, o);
    ok('  the first order card is above every reorder element and above the fold' + at,
      o.firstCardTop !== null && o.rrMinTop !== null && o.firstCardTop < o.rrMinTop && o.firstCardTop < o.tabsTop, o);
    eq('  nothing from the reorder queue is on ORDERS' + at, o.rrInMain, 0);
    ok('  and no reorder words above the one line at the bottom' + at, o.reorderWordsAboveLine === false, o);
    ok('  no past customer is listed as an order' + at, PAST.every((p) => o.listText.indexOf(p.last) === -1), o.names);
    ok('  both real active orders are listed' + at, ACTIVE.every((a) => o.names.indexOf(a.name) !== -1), o.names);
    ok('  the heading says "Active orders · N"' + at, /^Active orders · \d+$/.test(o.title || ''), o.title);
    eq('  and N is the number of cards listed under Active' + at, Number((/(\d+)$/.exec(o.title || '') || [])[1]), o.rows);
    ok('  the reorder line is the last thing on ORDERS, below the list' + at, o.lineIsLast && o.lineBelowList, o);
    ok('  it reads "Past customers to text about reordering · N"' + at,
      /^Past customers to text about reordering · \d+$/.test(String(o.line || '').trim()), o.line);
    eq('  and N is the queue plus follow-ups due' + at, Number(o.lineCount), dueNow);
    ok('  it is a 44px target' + at, o.lineH >= 44, o.lineH);
    ok('  nothing runs off the screen' + at, !o.overflow, o);
    await shot('orders-' + w);
    await js(`(function(){ var l = document.getElementById('reorderEntry'); if (l) l.scrollIntoView({ block: 'center' }); return 1; })()`);
    await wait(300);
    await shot('orders-bottom-' + w);
  }

  /* the Active view is only active orders: a cancelled one leaves it, and the count follows */
  sql(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ${lit(ACTIVE[2].id)}`);
  await chrome.setViewport(390, 844);
  await openTab('today'); await wait(800); await openTab('orders');
  await waitFor(`document.getElementById('orderListTitle') && document.getElementById('orderListTitle').getAttribute('data-count') !== null`, 30000);
  const afterCancel = await readOrders();
  ok('a cancelled order leaves the Active view', afterCancel.names.indexOf(ACTIVE[2].name) === -1 && afterCancel.names.indexOf(ACTIVE[0].name) !== -1, afterCancel.names);
  eq('  and the heading count follows the list', Number((/(\d+)$/.exec(afterCancel.title || '') || [])[1]), afterCancel.rows);

  /* ---------------------------------------------------------------- the line opens the queue */
  await openTab('orders');
  await waitFor(`document.getElementById('reorderEntry')`, 20000);
  await js(`document.getElementById('reorderEntry').click()`);
  ok('the reorder line opens the reorder queue on its own screen (ORDERS stays lit)', await waitFor(ON_REORDERS, 30000));
  const rowOf = (p) => `document.querySelector('[data-rr="${p.rr}"]')`;
  const has = (p, a) => js(`!!(${rowOf(p)} && ${rowOf(p)}.querySelector('[data-act="${a}"]'))`);
  ok('  every past customer is there with APPROVE, SKIP and HOLD',
    (await Promise.all(PAST.map(async (p) => (await has(p, 'rr-approve')) && (await has(p, 'rr-skip')) && (await has(p, 'rr-hold'))))).every(Boolean));
  ok('  with a way back to ORDERS', await js(`!!document.querySelector('[data-act="reorders-back"]')`));
  ok('  nothing runs off the screen at 390px', !(await js(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)));
  await shot('reorders-390');

  /* APPROVE -> COPY TEXT + I SENT IT */
  await js(`${rowOf(PAST[0])}.querySelector('[data-act="rr-approve"]').click()`);
  ok('APPROVE works from the new screen', await waitFor(`${rowOf(PAST[0])} && ${rowOf(PAST[0])}.getAttribute('data-rrstate')==='APPROVED'`, 20000));
  ok('  and offers COPY TEXT and I SENT IT', (await has(PAST[0], 'rr-copy')) && (await has(PAST[0], 'rr-sent')));
  eq('  approving sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${PAST[0].rr}'`), '0');
  await js(`${rowOf(PAST[0])}.querySelector('[data-act="rr-copy"]').click()`);
  await wait(500);
  ok('  COPY TEXT keeps the screen (no navigation)', await js(`!!document.getElementById('reorderCard') && !document.getElementById('orderList')`));
  await js(`${rowOf(PAST[0])}.querySelector('[data-act="rr-sent"]').click()`);
  ok('I SENT IT records the send and takes them off the queue', await waitFor(`!${rowOf(PAST[0])}`, 20000));
  eq('  stored once', sql(`SELECT state || '|' || (sent_at IS NOT NULL) FROM reorder_opportunities WHERE id = ${lit(PAST[0].rr)}`), 'SENT_MANUALLY|1');
  ok('  still on the reorder screen', await js(`!!document.getElementById('reorderCard') && !document.getElementById('orderList')`));

  /* HOLD -> ON HOLD with RELEASE; RELEASE puts them back */
  await js(`${rowOf(PAST[1])}.querySelector('[data-act="rr-hold"]').click()`);
  ok('HOLD moves a customer to ON HOLD with RELEASE', await waitFor(`document.querySelector('[data-rr-held="${PAST[1].rr}"] [data-act="rr-release"]')`, 20000));
  await js(`document.querySelector('[data-rr-held="${PAST[1].rr}"] [data-act="rr-release"]').click()`);
  ok('  RELEASE puts them back in the queue', await waitFor(`${rowOf(PAST[1])}`, 20000));

  /* SKIP */
  await js(`${rowOf(PAST[2])}.querySelector('[data-act="rr-skip"]').click()`);
  ok('SKIP takes a customer off for the season', await waitFor(`!${rowOf(PAST[2])}`, 20000));
  eq('  stored', sql(`SELECT state FROM reorder_opportunities WHERE id = ${lit(PAST[2].rr)}`), 'SKIPPED');

  /* the follow-up: asked 11 days ago, no reply, no order */
  sql(`UPDATE reorder_opportunities SET sent_at = ${lit(shift(today, -11) + 'T16:00:00.000Z')} WHERE id = ${lit(PAST[0].rr)}`);
  await js(`document.querySelector('[data-act="reorders-back"]').click()`);
  ok('the way back opens ORDERS', await waitFor(`document.getElementById('orderList') && !document.getElementById('reorderCard')`, 20000));
  await waitFor(`document.getElementById('reorderEntry') && document.getElementById('reorderEntry').getAttribute('data-count') !== null`, 20000);
  await js(`document.getElementById('reorderEntry').click()`);
  const fu = `document.querySelector('[data-rr-follow="${PAST[0].rr}"]')`;
  ok('a follow-up due shows on the reorder screen', await waitFor(fu, 30000));
  ok('  with COPY TEXT, I SENT THE FOLLOW-UP, THEY REPLIED and STOP TEXTING',
    await js(`!!(${fu}.querySelector('[data-act="rr-copy"]') && ${fu}.querySelector('[data-act="rr-follow-sent"]') && ` +
      `${fu}.querySelector('[data-act="rr-reply"]') && ${fu}.querySelector('[data-act="rr-stop"]'))`));
  await js(`${fu}.querySelector('[data-act="rr-reply"]').click()`);
  ok('  THEY REPLIED opens the reply sheet', await waitFor(`document.getElementById('rr_text')`, 15000));
  await js(`(function(){ var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); return 1; })()`);
  await js(`${fu}.querySelector('[data-act="rr-follow-sent"]').click()`);
  ok('  I SENT THE FOLLOW-UP records it', await waitFor(`!${fu}`, 20000));
  ok('  and the screen is still the reorder screen', await js(`!!document.getElementById('reorderCard') && !document.getElementById('orderList')`));
  await shot('reorders-after-actions-390');

  /* ---------------------------------------------------------------- TODAY's card opens it */
  await openTab('today');
  const cardThere = await waitFor(`document.querySelector('[data-act="go-reorders"]')`, 40000);
  ok('TODAY has the REORDERS_DUE card (PAST[1] and PAST[3] still due)', cardThere);
  if (cardThere) {
    await js(`(function(){ var b = document.querySelector('[data-act="go-reorders"]');
      for (var p = b.parentNode; p && p !== document.body; p = p.parentNode) if (p.tagName === 'DETAILS') p.open = true;
      b.click(); return 1; })()`);
    ok('  its button opens the reorder queue directly', await waitFor(ON_REORDERS, 30000));
  }

  /* ---------------------------------------------------------------- the reminder's link */
  await openTab('today'); await wait(1200);
  await js(`(function(){ location.hash = 'reorders'; return 1; })()`);
  ok('the evening reminder link (#reorders) opens the reorder queue directly', await waitFor(ON_REORDERS, 30000));

  /* ---------------------------------------------------------------- 320px, 200% text */
  await chrome.setViewport(320, 568);
  await js(`(function(){ document.documentElement.style.fontSize = '32px'; return 1; })()`);
  await openTab('orders');
  await waitFor(`document.getElementById('reorderEntry') && document.getElementById('reorderEntry').getAttribute('data-count') !== null`, 20000);
  const big = await readOrders();
  console.log('   geometry at 320px 200%: ' + big.geo + ' tabs:' + big.tabsTop);
  ok('ORDERS at 320px, 200% text: nothing scrolls sideways', !big.overflow, big);
  ok('  the reorder line is still a 44px target', big.lineH >= 44, big.lineH);
  /* At 200% the header alone is most of a 568px screen, so the fold is not the measure here: the
     order list still comes before anything from the reorder queue. */
  ok('  and the first order still comes before every reorder element', big.rows > 0 && big.firstCardTop < big.rrMinTop, big);
  await shot('orders-320-200pct');
  await js(`document.getElementById('reorderEntry').click()`);
  await waitFor(`document.getElementById('reorderCard') && document.querySelectorAll('#reorderCard [data-rr]').length > 0`, 20000);
  const bigRr = await js(`(function(){
    var small = Array.prototype.filter.call(document.querySelectorAll('#main button'), function (b) {
      var r = b.getBoundingClientRect(); return r.width > 0 && r.height < 44; }).length;
    return JSON.stringify({ overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, small: small }); })()`).then(JSON.parse);
  ok('the reorder screen at 320px, 200% text: nothing scrolls sideways', !bigRr.overflow, bigRr);
  eq('  every button is at least 44px tall', bigRr.small, 0);
  await shot('reorders-320-200pct');
  await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (shots.length) console.log('screenshots: ' + shots.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
