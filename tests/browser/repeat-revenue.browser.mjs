/* REPEAT REVENUE 1 and 2 — the REORDER OPPORTUNITIES card, in a real browser, at phone width.

   A past customer who ordered around this time last season appears on the reorder screen (opened from
   the line at the bottom of ORDERS since orders-hotfix-1) as
   "Mr. <last name>", with the last purchase month, package, suggested package, the reason in words
   and the text already written, and the owner's three choices: APPROVE, SKIP, HOLD. HSF sends
   nothing. Only after APPROVE do COPY TEXT and I SENT IT appear; I SENT IT records one send and
   takes them off the card.

     node tests/browser/repeat-revenue.browser.mjs */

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

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 500) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const stamp = Date.now();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const today = new Date().toISOString().slice(0, 10);
const shift = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const ordered = shift(today, -362), delivered = shift(today, -360);
const first = 'Rob', last = 'Rrbrowser' + String(stamp).slice(-5);
const name = 'ZZ ' + first + ' ' + last;
const phone = '(9' + String(stamp).slice(-2) + ') 555-0177';
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];

try {
  const made = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rrb-' + stamp,
    customer_name: name, title: 'Mr.', phone, address: '77 Zrrb Way, Cumming', service: 'STACKED', requested_date: delivered,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const OID = made.data.order_id;
  sql(`UPDATE orders SET created_at = ${lit(ordered + 'T15:00:00.000Z')} WHERE id = ${lit(OID)}`);
  sql(`UPDATE raw_order_sources SET source_timestamp = ${lit(ordered + 'T15:00:00.000Z')} WHERE canonical_order_id = ${lit(OID)}`);
  await api('/api/operator/past-delivery', { body: { order_id: OID, delivered_on: delivered, payment_state: 'PAID',
    payment_method: 'CASH', reason: 'browser fixture: a customer from last season' } });

  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.eval(`(function(){ localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'orders' })); return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Reorder Test ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });
  await chrome.eval(`(function(){ var t = document.querySelector('#tabs [data-screen="orders"]'); if (t) t.click(); return 1; })()`);
  await wait(4500);
  /* ORDERS LISTS ORDERS (orders-hotfix-1, 5.0H.106.1): the queue is not on ORDERS any more; one line
     at the bottom of ORDERS opens it on its own screen. */
  const onOrders = await chrome.eval(`JSON.stringify({ card: !!document.getElementById('reorderCard'),
    line: !!document.getElementById('reorderEntry'), list: !!document.getElementById('orderList') })`).then(JSON.parse);
  ok('ORDERS lists orders only: no reorder card on it, one line that opens the queue', !onOrders.card && onOrders.line && onOrders.list, onOrders);
  await chrome.eval(`(function(){ var l = document.getElementById('reorderEntry'); if (l) l.click(); return 1; })()`);
  await wait(3500);

  const read = () => chrome.eval(`(function(){
    var c = document.getElementById('reorderCard'); var t = c ? c.textContent : '';
    var row = c ? Array.prototype.find.call(c.querySelectorAll('[data-rr]'), function (r) { return r.textContent.indexOf('Mr. ' + ${JSON.stringify(last)}) !== -1; }) : null;
    var has = function (a) { return !!(row && row.querySelector('[data-act="' + a + '"]')); };
    return JSON.stringify({ card: !!c, title: /Reorder opportunities/.test(t), row: !!row,
      who: row ? (row.querySelector('.rowcard-top strong') || {}).textContent || '' : '',
      meta: row ? Array.prototype.map.call(row.querySelectorAll('.rowcard-meta'), function (m) { return m.textContent; }).join(' | ') : '',
      text: row ? (row.querySelector('.rr-draft') || {}).textContent || '' : '',
      wrap: row && row.querySelector('.rr-draft') ? getComputedStyle(row.querySelector('.rr-draft')).whiteSpace : null,
      approve: has('rr-approve'), copyApprove: has('rr-copy-approve'), copySite: has('rr-copy-site'), skip: has('rr-skip'), hold: has('rr-hold'), copy: has('rr-copy'), sent: has('rr-sent'),
      state: row ? row.getAttribute('data-rrstate') : null, id: row ? row.getAttribute('data-rr') : null,
      firstName: row ? row.textContent.indexOf(${JSON.stringify(first)}) !== -1 : null,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }); })()`).then(JSON.parse);
  const show = (id) => chrome.eval(`(function(){ var r = document.querySelector('[data-rr="${id}"]'); if (r) r.scrollIntoView({ block: 'start' }); return 1; })()`);
  const card = await read();
  if (card.id) { await show(card.id); await wait(300); }
  ok('the reorder screen has the REORDER OPPORTUNITIES card', card.card && card.title, card);
  ok('  with last season customer on it, as Mr. + last name', card.row && card.who === 'Mr. ' + last, card);
  ok('  never by the first name', card.firstName === false, card);
  ok('  last purchase month and package, suggested package, and why, in words',
    /Last purchase: [A-Z][a-z]{2} \d{4} \u00b7 Junior/.test(card.meta) && /Suggest: Junior \(same as last time\)/.test(card.meta) &&
    /Why: Paid for a Junior in [A-Z][a-z]{2} \d{4}, in the app\. /.test(card.meta), card.meta);
  ok('  and the words already written: "Hi Mr." and the last name', /^Hi Mr\. Rrbrowser\d*, this is/.test(card.text), card.text);
  ok('  the text ends with the website on its own last line, and the card keeps that line break', /\n\nOrder anytime at highschoolfirewood\.com$/.test(card.text) && card.wrap === 'pre-wrap', { text: card.text, wrap: card.wrap });
  ok('  the owner chooses: COPY TEXT (one tap), SKIP, HOLD; nothing marked sent yet', card.copyApprove && card.approve && card.skip && card.hold && !card.copy && !card.sent, card);
  ok('  and a COPY WEBSITE button', card.copySite, card);
  ok('  and nothing runs off a phone screen', !card.overflow, card);
  artifacts.push(await chrome.screenshot('repeat-revenue-card'));
  eq('opening the card sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${card.id}'`), '0');

  /* Capture what the buttons put on the clipboard (headless Chrome has no clipboard permission). */
  await chrome.eval(`(function(){ window.__clip = []; try { Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: function (t) { window.__clip.push(t); return Promise.resolve(); } } }); } catch (e) {} return 1; })()`);
  await chrome.eval(`(function(){ document.querySelector('[data-rr="${card.id}"] [data-act="rr-copy-site"]').click(); return 1; })()`);
  await wait(300);
  eq('COPY WEBSITE copies just the website', await chrome.eval(`window.__clip[window.__clip.length - 1] || ''`), 'highschoolfirewood.com');
  await chrome.eval(`(function(){ document.querySelector('[data-rr="${card.id}"] [data-act="rr-copy-approve"]').click(); return 1; })()`);
  await wait(300);
  ok('COPY TEXT copies the whole message, ending with the website', /^Hi Mr\. Rrbrowser\d*, this is[\s\S]*\n\nOrder anytime at highschoolfirewood\.com$/.test(String(await chrome.eval(`window.__clip[window.__clip.length - 1] || ''`))), await chrome.eval(`window.__clip[window.__clip.length - 1] || ''`));
  await wait(2500);
  await show(card.id); await wait(300);
  const approved = await read();
  eq('  and approves it in the same tap', sql(`SELECT state || '|' || (approved_at IS NOT NULL) FROM reorder_opportunities WHERE id = ${lit(card.id)}`), 'APPROVED|1');
  ok('  and the row now offers COPY TEXT and I SENT IT', approved.state === 'APPROVED' && approved.copy && approved.sent && !approved.approve, approved);
  eq('  approving sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${card.id}'`), '0');
  ok('  still nothing runs off a phone screen', !approved.overflow, approved);
  artifacts.push(await chrome.screenshot('repeat-revenue-approved'));

  await chrome.eval(`(function(){ document.querySelector('[data-rr="${card.id}"] [data-act="rr-sent"]').click(); return 1; })()`);
  await wait(2500);
  eq('I SENT IT records the send once', sql(`SELECT state || '|' || (sent_at IS NOT NULL) FROM reorder_opportunities WHERE id = ${lit(card.id)}`), 'SENT_MANUALLY|1');
  eq('  with one send in the message log', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${card.id}'`), '1');
  const gone = await chrome.eval(`!document.querySelector('[data-rr="${card.id}"]')`);
  ok('  and they leave the card', gone === true);
  artifacts.push(await chrome.screenshot('repeat-revenue-after-sent'));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
