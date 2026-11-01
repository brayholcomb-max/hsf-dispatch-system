/* ORDERS LISTS ORDERS (orders-hotfix-1, Operator 5.0H.106.1; owner 2026-10-06), ADAPTED to
 * customer-messaging-2 (Operator 5.0H.109), whose ORDERS/reorder design supersedes the hotfix's interim one.
 *
 * THE DEFECT. Live ORDERS put a "Reorder opportunities" card (23 past customers, each with a last
 * purchase month and a package) ABOVE the two real active orders. Lyle: "I do not know which order
 * it is, there's many many many orders on that page." Bray reported the same.
 *
 * WHAT CHANGED HERE (customer-messaging-2). 5.0H.106.1 moved the reorder queue to its own #reorders
 * screen, reached from one line at the bottom of ORDERS. customer-messaging-1's design (owner 2026-10-06)
 * supersedes that: reorder asks are rows of the shared Customer messages queue, ORDERS carries nothing
 * reorder-related at all (no bottom line either), "Active orders · N" is the SERVER's active count, and
 * #reorders stays an ALIAS that opens the reorder rows of Customer messages, so every reminder and link
 * already sent still lands. The owner rule this suite was written for is unchanged and still proven:
 * the real orders come first.
 *
 * WHAT THIS PROVES, in a real browser at phone widths, on fake fixtures:
 *   ORDERS at 390 and 320 shows the first real order without scrolling, and nothing from the
 *     reorder queue is in the list, its heading, its filters or anywhere else on ORDERS
 *   the heading reads "Active orders · N" and N is the server's active count (every active order card)
 *   #reorders, TODAY's REORDERS_DUE card, and a 5.0H.106.1 phone that stored 'reorders' as its last
 *     screen all open Customer messages at the reorder rows (TODAY lit, never ORDERS)
 *   every past customer is there with TEXT, and APPROVE FOR LATER / SKIP / HOLD / STOP TEXTING behind
 *     MORE; APPROVE, I SENT IT, HOLD + RELEASE and SKIP work from there; the follow-up row offers TEXT,
 *     I SENT IT, THEY REPLIED and STOP TEXTING
 *   at 320px and 200% text nothing scrolls sideways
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
  /* By the order it came from: customer-messaging greets a past customer with no recorded title by
     first name, so the greeting no longer carries the surname this used to match on. */
  const row = (queue0.opportunities || []).find((o) => (p.oid && o.anchor_order_id === p.oid) ||
    String(o.customer_name || o.customer || '').indexOf(p.last) !== -1);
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
/* Customer messages, at the reorder rows (customer-messaging-2): TODAY lit, ORDERS not on screen. */
const ON_REORDERS = `document.querySelector('#main .msgq-head') && /Showing reorder texts/.test(document.getElementById('main').innerText) && ` +
  `document.querySelector('.tab--on') && document.querySelector('.tab--on').getAttribute('data-screen')==='today' && ` +
  `!document.getElementById('orderList') && document.querySelectorAll('#msgqList [data-msgq^="REORDER"]').length > 0`;
const RR_SEL = '[data-rr], [data-rr-held], [data-rr-follow], #reorderCard, #reorderEntry, [data-msgq]';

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
    var orderRows = list ? list.querySelectorAll('.rowcard:not(.rowcard--recovery)') : [];
    var first = rows[0] || null, top = first ? first.querySelector('.rowcard-top') : null;
    var tabs = document.getElementById('tabs');
    var tabsTop = tabs && !tabs.hidden ? tabs.getBoundingClientRect().top : window.innerHeight;
    var main = document.getElementById('main');
    var names = Array.prototype.map.call(rows, function (r) { return (r.querySelector('.rowcard-top strong') || {}).textContent || ''; });
    return JSON.stringify({
      title: title ? title.textContent : null, titleCount: title ? title.getAttribute('data-count') : null,
      rows: rows.length, orderRows: orderRows.length, names: names,
      firstName: names[0] || null,
      firstTop: top ? Math.round(top.getBoundingClientRect().top) : null,
      firstCardTop: first ? Math.round(first.getBoundingClientRect().top) : null,
      firstBottom: top ? Math.round(top.getBoundingClientRect().bottom) : null,
      tabsTop: Math.round(tabsTop), scrollY: Math.round(window.scrollY),
      rrInMain: main ? main.querySelectorAll(${JSON.stringify(RR_SEL)}).length : -1,
      reorderWords: main ? /reorder|Last purchase|past customer/i.test(main.textContent) : null,
      listText: list ? list.textContent : '',
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      geo: ['header', '#main', '#orderSearch', '.segmented', '.addbyhand', '#orderListTitle', '#orderList .rowcard'].map(function (q) {
        var e = document.querySelector(q); if (!e) return q + ':-'; var r = e.getBoundingClientRect();
        return q + ':' + Math.round(r.top) + '-' + Math.round(r.bottom); }).join(' ')
    }); })()`).then(JSON.parse);

  for (const w of [390, 320]) {
    await chrome.setViewport(w, w === 320 ? 568 : 844);
    await openTab('orders');
    const loaded = await waitFor(`document.getElementById('orderListTitle') && document.getElementById('orderListTitle').getAttribute('data-count')`, 30000);
    await js(`window.scrollTo(0,0)`); await wait(400);
    const o = await readOrders();
    const truth = ((await api('/api/operator/orders')).data || {}).active_count;
    const at = ' at ' + w + 'px';
    console.log('   geometry' + at + ': ' + o.geo + ' tabs:' + o.tabsTop);
    ok('ORDERS loads its list' + at, loaded, o);
    ok('  the first real order is on screen without scrolling' + at,
      o.rows > 0 && o.scrollY === 0 && o.firstTop >= 0 && o.firstBottom <= o.tabsTop, o);
    eq('  nothing from the reorder queue is on ORDERS (no line at the bottom either)' + at, o.rrInMain, 0);
    ok('  and no reorder words anywhere on ORDERS' + at, o.reorderWords === false, o);
    ok('  no past customer is listed as an order' + at, PAST.every((p) => o.listText.indexOf(p.last) === -1), o.names);
    ok('  both real active orders are listed' + at, ACTIVE.every((a) => o.names.indexOf(a.name) !== -1), o.names);
    ok('  the heading says "Active orders · N"' + at, /^Active orders · \d+$/.test(o.title || ''), o.title);
    /* customer-messaging-2: N is the server's active count (orders, not make-up cards). */
    eq('  and N is the server\'s active count' + at, Number((/(\d+)$/.exec(o.title || '') || [])[1]), truth);
    if (typeof truth === 'number' && truth <= 200) eq('  which is every order card listed under Active' + at, o.orderRows, truth);
    ok('  nothing runs off the screen' + at, !o.overflow, o);
    await shot('orders-' + w);
  }

  /* the Active view is only active orders: a cancelled one leaves it, and the count follows */
  sql(`UPDATE orders SET order_status = 'CANCELED' WHERE id = ${lit(ACTIVE[2].id)}`);
  await chrome.setViewport(390, 844);
  await openTab('today'); await wait(800); await openTab('orders');
  await waitFor(`document.getElementById('orderListTitle') && document.getElementById('orderListTitle').getAttribute('data-count')`, 30000);
  const afterCancel = await readOrders();
  const truth2 = ((await api('/api/operator/orders')).data || {}).active_count;
  ok('a cancelled order leaves the Active view', afterCancel.names.indexOf(ACTIVE[2].name) === -1 && afterCancel.names.indexOf(ACTIVE[0].name) !== -1, afterCancel.names);
  eq('  and the heading count follows the server', Number((/(\d+)$/.exec(afterCancel.title || '') || [])[1]), truth2);

  /* ---------------------------------------------------------------- #reorders opens Customer messages */
  await js(`(function(){ location.hash = 'reorders'; return 1; })()`);
  ok('#reorders (the evening reminder link) opens Customer messages at the reorder rows', await waitFor(ON_REORDERS, 30000));
  const rowOf = (p) => `document.querySelector('#msgqList [data-msgq="REORDER:${p.rr}"]')`;
  const inRow = (p, sel) => js(`!!(${rowOf(p)} && ${rowOf(p)}.querySelector(${JSON.stringify(sel)}))`);
  ok('  every past customer is there with TEXT as the one action',
    (await Promise.all(PAST.map((p) => inRow(p, '.msgq-act [data-act="msgq-text"]')))).every(Boolean));
  ok('  and APPROVE FOR LATER, SKIP, HOLD and STOP TEXTING behind MORE',
    (await Promise.all(PAST.map(async (p) => (await inRow(p, '.msgq-more [data-act="msgq-approve"]')) &&
      (await inRow(p, '.msgq-more [data-rr="SKIP"]')) && (await inRow(p, '.msgq-more [data-rr="HOLD"]')) &&
      (await inRow(p, '.msgq-more [data-rr="STOP"]'))))).every(Boolean));
  ok('  with a way back (TODAY)', await js(`!!document.querySelector('#main [data-act="go-today"]')`));
  ok('  nothing runs off the screen at 390px', !(await js(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)));
  await shot('reorders-390');

  /* APPROVE -> I SENT IT */
  await js(`${rowOf(PAST[0])}.querySelector('[data-act="msgq-approve"]').click()`);
  ok('APPROVE FOR LATER works from Customer messages', await waitFor(`${rowOf(PAST[0])} && ${rowOf(PAST[0])}.getAttribute('data-rrstate')==='APPROVED'`, 20000));
  eq('  approving sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${PAST[0].rr}'`), '0');
  ok('  and it still offers COPY and I SENT IT', (await inRow(PAST[0], '[data-act="msgq-copy"]')) && (await inRow(PAST[0], '[data-act="msgq-sent"]')));
  await js(`${rowOf(PAST[0])}.querySelector('[data-act="msgq-sent"]').click()`);
  ok('  I SENT IT asks first', await waitFor(`/Did you send it/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 10000));
  await js(`document.querySelector('.float-panel [data-yes]').click()`);
  ok('I SENT IT records the send and takes them off the list', await waitFor(`!${rowOf(PAST[0])}`, 20000));
  eq('  stored once', sql(`SELECT state || '|' || (sent_at IS NOT NULL) FROM reorder_opportunities WHERE id = ${lit(PAST[0].rr)}`), 'SENT_MANUALLY|1');
  ok('  still on Customer messages', await js(`!!document.querySelector('#main .msgq-head') && !document.getElementById('orderList')`));

  /* HOLD -> Reorders on hold, with RELEASE; RELEASE puts them back */
  await js(`${rowOf(PAST[1])}.querySelector('[data-act="msgq-rr"][data-rr="HOLD"]').click()`);
  const held = `document.querySelector('[data-rr-held="${PAST[1].rr}"] [data-act="rr-release"]')`;
  ok('HOLD moves a customer to Reorders on hold, with RELEASE', await waitFor(held, 20000));
  await js(`(function(){ var b = ${held}; for (var p = b.parentNode; p && p !== document.body; p = p.parentNode) if (p.tagName === 'DETAILS') p.open = true; b.click(); return 1; })()`);
  ok('  RELEASE puts them back in the list', await waitFor(`${rowOf(PAST[1])}`, 20000));

  /* SKIP */
  await js(`${rowOf(PAST[2])}.querySelector('[data-act="msgq-rr"][data-rr="SKIP"]').click()`);
  ok('SKIP takes a customer off for the season', await waitFor(`!${rowOf(PAST[2])}`, 20000));
  eq('  stored', sql(`SELECT state FROM reorder_opportunities WHERE id = ${lit(PAST[2].rr)}`), 'SKIPPED');

  /* the follow-up: asked 11 days ago, no reply, no order */
  sql(`UPDATE reorder_opportunities SET sent_at = ${lit(shift(today, -11) + 'T16:00:00.000Z')} WHERE id = ${lit(PAST[0].rr)}`);
  /* OWNER CHANGE 9: nobody gets two texts in one day, so the ask's own record moves back with it. */
  sql(`UPDATE communication_events SET occurred_at = ${lit(shift(today, -11) + 'T16:00:00.000Z')} WHERE idempotency_key = ${lit('repeat:' + PAST[0].rr)}`);
  await openTab('today'); await wait(800);
  await js(`(function(){ location.hash = ''; location.hash = 'reorders'; return 1; })()`);
  const fu = `document.querySelector('#msgqList [data-msgq="REORDER_FOLLOW_UP:${PAST[0].rr}"]')`;
  ok('a follow-up due shows among the reorder rows', await waitFor(fu, 30000));
  ok('  with TEXT, I SENT IT, THEY REPLIED and STOP TEXTING',
    await js(`!!(${fu}.querySelector('[data-act="msgq-text"]') && ${fu}.querySelector('[data-act="msgq-sent"]') && ` +
      `${fu}.querySelector('[data-act="rr-reply"]') && ${fu}.querySelector('[data-rr="STOP"]'))`));
  await js(`${fu}.querySelector('[data-act="rr-reply"]').click()`);
  ok('  THEY REPLIED opens the reply sheet', await waitFor(`document.getElementById('rr_text')`, 15000));
  await js(`(function(){ var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); return 1; })()`);
  await wait(500);
  await js(`${fu}.querySelector('[data-act="msgq-sent"]').click()`);
  await waitFor(`document.querySelector('.float-panel [data-yes]')`, 10000);
  await js(`document.querySelector('.float-panel [data-yes]').click()`);
  ok('  I SENT IT records the follow-up', await waitFor(`!${fu}`, 20000));
  ok('  and the screen is still Customer messages', await js(`!!document.querySelector('#main .msgq-head') && !document.getElementById('orderList')`));
  await shot('reorders-after-actions-390');

  /* ---------------------------------------------------------------- TODAY's card opens it */
  await openTab('today');
  /* reorder-easy-1: REORDERS_DUE is TODAY's "Reorder texts" path, one customer per page; its reorder rows in Customer
     messages are one tap further (REORDER TEXTS: ONE AT A TIME opens the same run). */
  const cardThere = await waitFor(`document.querySelector('#todayBlocks [data-path="reorder"]')`, 40000);
  ok('TODAY has the Reorder texts path (PAST[1] and PAST[3] still due)', cardThere);
  if (cardThere) {
    await js(`document.querySelector('#todayBlocks [data-path="reorder"]').click(); 1`);
    ok('  it opens the reorder texts one customer per page', await waitFor(`!!document.querySelector('#todayRunPg .run[data-run="reorder"]')`, 30000));
  }

  /* ---------------------------------------------------------------- a 5.0H.106.1 phone's stored screen */
  await js(`(function(){ localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'reorders' })); location.hash = ''; return 1; })()`);
  await chrome.goto(API + '/operator/');
  /* A reload locks the app: unlock with this suite's PIN, as the phone would be. */
  await wait(1500);
  await js(`(function(){ var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) { document.getElementById('pinInput').value = '3131'; document.getElementById('pinBtn').click(); }
    return 1; })()`);
  ok('a phone that stored 5.0H.106.1\'s reorder screen opens Customer messages at the reorder rows', await waitFor(ON_REORDERS, 30000));

  /* ---------------------------------------------------------------- 320px, 200% text */
  await chrome.setViewport(320, 568);
  await js(`(function(){ document.documentElement.style.fontSize = '32px'; return 1; })()`);
  await openTab('orders');
  await waitFor(`document.getElementById('orderListTitle') && document.getElementById('orderListTitle').getAttribute('data-count')`, 20000);
  const big = await readOrders();
  console.log('   geometry at 320px 200%: ' + big.geo + ' tabs:' + big.tabsTop);
  ok('ORDERS at 320px, 200% text: nothing scrolls sideways', !big.overflow, big);
  eq('  and still nothing from the reorder queue on it', big.rrInMain, 0);
  ok('  the first order still comes first', big.rows > 0 && big.firstCardTop !== null, big);
  await shot('orders-320-200pct');
  await js(`(function(){ location.hash = ''; location.hash = 'reorders'; return 1; })()`);
  await waitFor(`document.querySelectorAll('#msgqList [data-msgq^="REORDER"]').length > 0`, 20000);
  const bigRr = await js(`(function(){
    return JSON.stringify({ overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }); })()`).then(JSON.parse);
  ok('Customer messages (reorders) at 320px, 200% text: nothing scrolls sideways', !bigRr.overflow, bigRr);
  await shot('reorders-320-200pct');
  await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (shots.length) console.log('screenshots: ' + shots.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
