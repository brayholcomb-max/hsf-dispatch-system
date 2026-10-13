/* ORDERS CARDS SHOW WHAT STILL NEEDS SENDING, NOT WHAT WAS SENT (orders-condensed-1, Operator 5.0H.106.14).
 *
 * THE OWNER (Bray, 2026-10-12): "take out the text that have been previously sent when people look through
 * orders, takes up too much space and it doesnt matter once it is sent. it needs to be condensed. the main
 * things that matters is what needs to be sent (if there is anything)".
 *
 * Every ORDERS card with a recorded acknowledgment carried a green quoted block, "SENT Oct 12, 10:17 AM BY
 * OPERATOR · SMS" and the whole text body. It made every card huge.
 *
 * WHAT THIS PROVES, in a real browser at 390 and 320px, on fake fixtures:
 *   an order whose acknowledgment was SENT shows no SENT block and no sent words on ORDERS (Active, Completed,
 *     and search results), and its card is no taller than an order with nothing owed
 *   an order that still owes its confirmation shows ONE compact line, "Confirmation text to send", with the
 *     existing ACKNOWLEDGE button, and not the draft's body
 *   an order with nothing owed has no message area at all
 *   the sent history is still one tap away: OPEN shows it, collapsed, inside the order sheet
 *   nothing runs off the screen
 *
 *   node tests/browser/orders-condensed.browser.mjs        (API=http://127.0.0.1:8788)
 *   HSF_SHOT_TAG=before  names the screenshots for a run against the previous build.
 *   HSF_SHOT_DIR=<dir>   puts the screenshots somewhere other than tests/browser/artifacts. */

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
const SHOT_DIR = process.env.HSF_SHOT_DIR || 'tests/browser/artifacts';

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

/* ---- fixtures: same package, service, date and address length, so card heights are comparable ---- */
const SENT_BODY = 'Hi Mr. Zcondsent, thank you for your order. ZZSENTWORDS' + tail + ' we will be in touch about the day.';
const DAYBEFORE_BODY = 'Hi Mr. Zcondsent, ZZDAYBEFOREWORDS' + tail + ' we are coming tomorrow.';
const FX = {
  sent:  { name: 'ZZ Cond Sentone' + tail,  phone: '(9' + String(stamp).slice(-2) + ') 555-0171', street: '31 Zcond Way, Cumming' },
  owed:  { name: 'ZZ Cond Owedtwo' + tail,  phone: '(9' + String(stamp + 1).slice(-2) + ') 555-0172', street: '32 Zcond Way, Cumming' },
  quiet: { name: 'ZZ Cond Quietth' + tail,  phone: '(9' + String(stamp + 2).slice(-2) + ') 555-0173', street: '33 Zcond Way, Cumming' },
  done:  { name: 'ZZ Cond Donefou' + tail,  phone: '(9' + String(stamp + 3).slice(-2) + ') 555-0174', street: '34 Zcond Way, Cumming' }
};
const date = shift(today, 5);
for (const [k, f] of Object.entries(FX)) {
  const made = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'ocd-' + k + '-' + stamp,
    customer_name: f.name, title: 'Mr.', phone: f.phone, address: f.street, service: 'STACKED',
    requested_date: date, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  f.id = made.data && made.data.order_id;
}
ok('fixture: four orders exist', Object.values(FX).every((f) => f.id), Object.values(FX).map((f) => !!f.id));

/* SENT: the real acknowledgment record, written by the same endpoint the app uses. */
const ackSent = await api('/api/operator/messages-due', { body: { order_id: FX.sent.id, type: 'ACK_SENT',
  body_text: SENT_BODY, idempotency_key: 'ocd-ack-' + stamp } });
ok('fixture: the acknowledgment was recorded as SENT', ackSent.status === 200 && ackSent.data && ackSent.data.recorded, ackSent);
/* and a second sent text on the same order, so the history in the sheet has more than the acknowledgment */
sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
     VALUES (${lit('ocd-db-' + stamp)}, ${lit(FX.sent.id)}, 'DAY_BEFORE_SENT', 'SMS', ${lit(DAYBEFORE_BODY)}, 'OPERATOR', 'BRAY', 'SENT',
             ${lit(new Date().toISOString())}, ${lit(new Date().toISOString())})`);
/* OWED: status NEW with no acknowledgment record (left as created). QUIET: past NEW, nothing recorded, nothing owed. */
sql(`UPDATE orders SET order_status = 'ACKNOWLEDGED' WHERE id = ${lit(FX.quiet.id)}`);
/* DONE: delivered/completed, with a sent acknowledgment, for the Completed tab. */
await api('/api/operator/messages-due', { body: { order_id: FX.done.id, type: 'ACK_SENT',
  body_text: 'ZZDONEWORDS' + tail + ' thanks for ordering.', idempotency_key: 'ocd-ackd-' + stamp } });
sql(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ${lit(FX.done.id)}`);

const chrome = await Chrome.launch(SHOT_DIR);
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
const shot = async (n) => { shots.push(await chrome.screenshot('orders-condensed-' + TAG + '-' + n)); };
const openTab = (s) => js(`(function(){ var t = document.querySelector('#tabs [data-screen="${s}"]'); if (t) t.click(); window.scrollTo(0,0); return 1; })()`);
const WORDS = ['ZZSENTWORDS' + tail, 'ZZDAYBEFOREWORDS' + tail];

/* wait for a card, then click something inside it */
async function clickIn(name, sel) {
  await waitFor(`(function(){ var cs = document.querySelectorAll('#orderList .rowcard'); for (var i = 0; i < cs.length; i++) { var s = cs[i].querySelector('.rowcard-top strong'); if (s && s.textContent.indexOf(${JSON.stringify(name)}) !== -1) return true; } return false; })()`, 20000);
  return js(`(function(){
    var cards = Array.prototype.slice.call(document.querySelectorAll('#orderList .rowcard'));
    var c = cards.filter(function (x) { var s = x.querySelector('.rowcard-top strong'); return s && s.textContent.indexOf(${JSON.stringify(name)}) !== -1; })[0];
    var b = c && c.querySelector(${JSON.stringify(sel)}); if (b) b.click(); return !!b; })()`);
}

/* what one card looks like, by name */
const readCard = (name) => js(`(function(){
  var list = document.getElementById('orderList');
  var cards = list ? Array.prototype.slice.call(list.querySelectorAll('.rowcard')) : [];
  var c = cards.filter(function (x) { var s = x.querySelector('.rowcard-top strong'); return s && s.textContent.indexOf(${JSON.stringify(name)}) !== -1; })[0];
  if (!c) return JSON.stringify({ found: false, cards: cards.length });
  var line = c.querySelector('[data-owed]');
  var btn = c.querySelector('[data-act="ack"]');
  var lr = line ? line.getBoundingClientRect() : null;
  return JSON.stringify({ found: true, height: Math.round(c.getBoundingClientRect().height),
    text: c.textContent.replace(/\\s+/g, ' ').trim(),
    okline: !!c.querySelector('.statusline, .okline'),
    owedLine: line ? line.textContent.replace(/\\s+/g, ' ').trim() : null,
    owedKind: line ? line.getAttribute('data-owed') : null,
    owedH: lr ? Math.round(lr.height) : 0,
    btn: btn ? btn.textContent.trim() : null, btnH: btn ? Math.round(btn.getBoundingClientRect().height) : 0,
    openBtn: !!c.querySelector('[data-act="order-edit"]'),
    msgNodes: c.querySelectorAll('[data-owed], .statusline, .okline, blockquote').length });
})()`).then(JSON.parse);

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
    document.getElementById('deviceLabel').value = 'Orders Condensed ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  const heights = {};
  for (const w of [390, 320]) {
    const at = ' at ' + w + 'px';
    await chrome.setViewport(w, w === 320 ? 568 : 844);
    await openTab('orders');
    await waitFor(`document.getElementById('orderListTitle') && document.getElementById('orderListTitle').getAttribute('data-count') !== null`, 30000);
    await waitFor(`document.querySelectorAll('#orderList .rowcard').length > 0`, 30000);
    await js(`window.scrollTo(0,0)`); await wait(400);

    const sent = await readCard(FX.sent.name), owed = await readCard(FX.owed.name), quiet = await readCard(FX.quiet.name);
    ok('the three Active fixtures are listed' + at, sent.found && owed.found && quiet.found, { sent: sent.found, owed: owed.found, quiet: quiet.found });
    heights[w] = { sent: sent.height, owed: owed.height, quiet: quiet.height };
    console.log('   card heights' + at + ': sent-order=' + sent.height + ' owed-order=' + owed.height + ' nothing-owed=' + quiet.height);

    /* 1. SENT: no block, no words */
    ok('  a SENT acknowledgment shows no SENT block' + at, !/\bSENT\b.*\bBY\b/.test(sent.text) && !sent.okline, sent.text);
    ok('  and none of the sent words' + at, WORDS.every((x) => sent.text.indexOf(x) === -1) && sent.text.indexOf('thank you for your order') === -1, sent.text);
    eq('  and no message area at all on that card' + at, sent.msgNodes, 0);
    ok('  its card is no taller than a card with nothing owed' + at, sent.height <= quiet.height + 2, heights[w]);
    ok('  it still has OPEN' + at, sent.openBtn);

    /* 2. OWED: one compact line + the existing action */
    eq('  an order that owes its confirmation shows one line saying so' + at, owed.owedLine && owed.owedLine.replace(/\s*ACKNOWLEDGE.*$/i, '').trim(), 'Confirmation text to send');
    eq('  tagged as the acknowledgment' + at, owed.owedKind, 'ack');
    ok('  with the existing ACKNOWLEDGE button (data-act="ack"), a 44px target' + at, /^ACKNOWLEDGE/.test(owed.btn || '') && owed.btnH >= 44, owed);
    ok('  and no draft body, no SUGGESTED DRAFT, no explanation paragraph' + at,
      !/Hi |thank you|SUGGESTED DRAFT|Confirms you received/i.test(owed.text), owed.text);
    ok('  the line is compact: one row on a phone (label beside the button), at most two rows at 320px' + at,
      owed.owedH > 0 && owed.owedH <= (w === 390 ? 56 : 100), { h: owed.owedH });
    console.log('   owed row' + at + ': ' + owed.owedH + 'px tall; owed card is ' + (owed.height - quiet.height) + 'px taller than a card with nothing owed');

    /* 3. NOTHING OWED: no message area */
    eq('  a card with nothing owed has no message area' + at, quiet.msgNodes, 0);
    ok('  and no mention of confirmation or sent' + at, !(/confirmation text/i.test(quiet.text) || /ACKNOWLEDGE\b|\bSENT\b/.test(quiet.text)), quiet.text);

    /* the whole page: nothing sent is anywhere on the list */
    const listText = await js(`document.getElementById('orderList').textContent`);
    ok('  no sent history anywhere on the ORDERS list' + at,
      !/\bSENT\b|\bBY [A-Z]{3,}/.test(listText) && WORDS.every((x) => listText.indexOf(x) === -1), listText.slice(0, 300));
    ok('  nothing runs off the screen' + at, !(await js(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)));
    await shot('orders-' + w);
    await js(`(function(){ var cs = document.querySelectorAll('#orderList .rowcard'); for (var i = 0; i < cs.length; i++) { if (cs[i].textContent.indexOf(${JSON.stringify(FX.sent.name)}) !== -1) cs[i].scrollIntoView({ block: 'center' }); } return 1; })()`);
    await wait(300);
    await shot('sent-card-' + w);

    /* search results use the same card */
    await js(`(function(){ var b = document.getElementById('orderSearch'); b.value = ${JSON.stringify(FX.sent.name)};
      b.dispatchEvent(new Event('input')); b.dispatchEvent(new Event('change')); return 1; })()`);
    await waitFor(`document.querySelectorAll('#orderList .rowcard').length === 1`, 10000);
    const found = await readCard(FX.sent.name);
    ok('  search finds the order' + at, found.found, found);
    ok('  and the search result shows no sent block or words' + at, found.msgNodes === 0 && WORDS.every((x) => found.text.indexOf(x) === -1), found.text);
    await shot('search-' + w);
    await js(`(function(){ var b = document.getElementById('orderSearch'); b.value = '';
      b.dispatchEvent(new Event('input')); b.dispatchEvent(new Event('change')); return 1; })()`);
    await wait(500);

    /* Completed tab uses the same card */
    await js(`(function(){ var b = document.querySelector('[data-act="order-tab"][data-id="COMPLETED"]'); if (b) b.click(); return 1; })()`);
    await waitFor(`document.getElementById('orderListTitle') && document.getElementById('orderListTitle').textContent === 'Completed'`, 10000);
    await waitFor(`document.querySelectorAll('#orderList .rowcard').length > 0 && document.getElementById('orderList').textContent.indexOf(${JSON.stringify(FX.done.name)}) !== -1`, 10000);
    const done = await readCard(FX.done.name);
    ok('  the Completed tab lists the finished order' + at, done.found, done);
    ok('  and shows no sent block or words there either' + at, done.msgNodes === 0 && done.text.indexOf('ZZDONEWORDS') === -1 && !/\bSENT\b/.test(done.text), done.text);
    await js(`(function(){ var b = document.querySelector('[data-act="order-tab"][data-id="ACTIVE"]'); if (b) b.click(); return 1; })()`);
    await wait(500);
  }

  /* ------------------------------------------------------- the sheet keeps the history */
  await chrome.setViewport(390, 844);
  await openTab('orders');
  await waitFor(`document.querySelectorAll('#orderList .rowcard').length > 0`, 30000);
  ok('  the card has [data-act="order-edit"]', await clickIn(FX.sent.name, '[data-act="order-edit"]'));
  ok('OPEN shows the order sheet', await waitFor(`document.getElementById('sheetBody') && document.getElementById('o_name')`, 20000));
  const sheet = JSON.parse(await js(`(function(){
    var d = document.querySelector('#sheetBody details[data-sent-history]');
    var body = document.getElementById('sheetBody');
    return JSON.stringify({ has: !!d, open: !!(d && d.open), summary: d ? (d.querySelector('summary') || {}).textContent : null,
      text: d ? d.textContent : '', bodyHasWords: ${JSON.stringify(WORDS)}.map(function (w) { return body.textContent.indexOf(w) !== -1; }),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth });
  })()`));
  ok('  the sheet has a sent-texts history', sheet.has, sheet);
  ok('  collapsed until asked for', sheet.has && sheet.open === false, sheet);
  ok('  its summary counts the texts (2)', /2/.test(sheet.summary || ''), sheet.summary);
  ok('  and holds the acknowledgment and the day-before text, with who sent them',
    sheet.bodyHasWords.every(Boolean) && /SENT/.test(sheet.text) && /BY/.test(sheet.text), sheet);
  ok('  nothing runs off the screen', !sheet.overflow);
  await js(`(function(){ var s = document.querySelector('#sheetBody details[data-sent-history] summary'); if (s) s.click(); return 1; })()`);
  await js(`(function(){ var d = document.querySelector('#sheetBody details[data-sent-history]'); if (d) d.scrollIntoView({ block: 'center' }); return 1; })()`);
  await wait(300);
  await shot('sheet-history-390');
  await js(`(function(){ var b = document.querySelector('[data-sheet-cancel]'); if (b) b.click(); return 1; })()`);
  /* an order with no sent text has no history section */
  await wait(500);
  ok('  the card has [data-act="order-edit"]', await clickIn(FX.owed.name, '[data-act="order-edit"]'));
  ok('OPEN on the order that owes a text shows the sheet', await waitFor(`document.getElementById('o_name') && document.getElementById('o_name').value.indexOf(${JSON.stringify(FX.owed.name)}) !== -1`, 20000));
  ok('  with no sent-texts history (nothing was sent)', await js(`!document.querySelector('#sheetBody details[data-sent-history]')`));
  await js(`(function(){ var b = document.querySelector('[data-sheet-cancel]'); if (b) b.click(); return 1; })()`);

  /* ------------------------------------------------------- the owed action still works */
  await wait(500);
  ok('  the card has [data-act="ack"]', await clickIn(FX.owed.name, '[data-act="ack"]'));
  ok('the compact line\'s button still opens the confirmation draft', await waitFor(`document.getElementById('msgSheet')`, 20000));
  await shot('owed-draft-390');
  await js(`(function(){ var b = document.querySelector('#msgSheet [data-sheet-cancel], #msgSheet .btn--quiet'); if (b) b.click(); return 1; })()`);

  /* ------------------------------------------------------- 320px, 200% text */
  await chrome.setViewport(320, 568);
  await js(`(function(){ document.documentElement.style.fontSize = '32px'; return 1; })()`);
  await openTab('today'); await wait(600); await openTab('orders');
  await waitFor(`document.querySelectorAll('#orderList .rowcard').length > 0`, 30000);
  const big = await readCard(FX.owed.name);
  ok('at 320px, 200% text: the owed line and its button are there', big.found && big.owedKind === 'ack' && big.btnH >= 44, big);
  ok('  nothing scrolls sideways', !(await js(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)));
  await shot('orders-320-200pct');
  await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (shots.length) console.log('screenshots: ' + shots.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
