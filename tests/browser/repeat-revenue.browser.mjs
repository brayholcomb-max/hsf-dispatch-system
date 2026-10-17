/* REPEAT REVENUE 1 and 2 — reorder asks, in a real browser, at phone width.

   customer-messaging-1 (owner bug 2026-10-06): reorder asks moved off ORDERS into the shared
   customer-message queue. The steps are the same (APPROVE, then send it yourself, then I SENT IT).


   A past customer who ordered around this time last season appears in Customer messages (#reorders,
   TODAY's REORDERS_DUE card; customer-messaging-2 supersedes 5.0H.106.1's own reorder screen) as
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
    /* owner rule 2026-10-06: Mr. is recorded, so the greeting is "Mr." + surname (no default). */
    customer_name: name, title: 'Mr.', phone, address: '77 Zrrb Way, Cumming', service: 'STACKED', requested_date: delivered,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const OID = made.data.order_id;
  /* OWNER CHANGE 9: every past contact is in the queue now, in daily batches. This suite's own
     customer must be in today's batch for the first part, so the batch is set wide first. */
  const wide = await api('/api/operator/settings', { body: { key: 'reorder', value: { daily_batch: 200 } } });
  eq('the daily batch is a setting the owner can change', wide.status, 200);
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
  /* ACTIVE ORDERS ONLY (owner bug 2026-10-06): nothing reorder-related on ORDERS any more. */
  await chrome.eval(`(function(){ var t = document.querySelector('#tabs [data-screen="orders"]'); if (t) t.click(); return 1; })()`);
  await wait(3500);
  ok('ORDERS carries no reorder element at all', await chrome.eval(`!document.getElementById('reorderCard') &&
    !document.querySelector('#main [data-rr], #main [data-msgq^="REORDER"]') && !/Reorder/i.test(document.getElementById('main').innerText)`));

  /* The reorder rows live in the shared customer-message queue (the evening reminder's link). */
  await chrome.eval(`(function(){ location.hash = 'reorders'; return 1; })()`);
  await wait(4500);
  const read = () => chrome.eval(`(function(){
    var rows = document.querySelectorAll('[data-msgq^="REORDER:"]');
    var row = Array.prototype.find.call(rows, function (r) { return r.textContent.indexOf(${JSON.stringify(last)}) !== -1; });
    var has = function (a) { return !!(row && row.querySelector('[data-act="' + a + '"]')); };
    var prim = row ? row.querySelector('.msgq-act .btn--primary') : null;
    var more = row ? row.querySelector('.msgq-more') : null;
    return JSON.stringify({ screen: !!document.querySelector('.msgq-head'), row: !!row,
      greet: more ? ((more.querySelector('.rowcard-meta strong') || {}).textContent || '') : '',
      why: row ? (row.querySelector('.msgq-why') || {}).textContent || '' : '',
      detail: more ? more.textContent : '',
      text: row ? ((row.querySelector('.msgq-text') || {}).value || '') : '',
      wrap: row && row.querySelector('.msgq-text') ? getComputedStyle(row.querySelector('.msgq-text')).whiteSpace : null,
      primary: prim ? prim.getAttribute('data-act') : null,
      skip: !!(row && row.querySelector('[data-act="msgq-rr"][data-rr="SKIP"]')), hold: !!(row && row.querySelector('[data-act="msgq-rr"][data-rr="HOLD"]')),
      copy: has('msgq-copy'), sent: has('msgq-sent'),
      phoneShown: row && row.querySelector('.msgq-num') ? row.querySelector('.msgq-num').textContent : null,
      phoneOutsideMore: !!(row && row.querySelector('.msgq-num') && !row.querySelector('.msgq-num').closest('.msgq-more')),
      copyNum: has('msgq-copynum'),
      copySite: has('rr-copy-site') || /COPY WEBSITE/i.test(row ? row.textContent : ''),
      state: row ? row.getAttribute('data-rrstate') : null, id: row ? row.getAttribute('data-rr') : null,
      landed: !!document.querySelector('[data-msgq^="REORDER"][data-landed="1"]'),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }); })()`).then(JSON.parse);
  const show = (id) => chrome.eval(`(function(){ var r = document.querySelector('[data-rr="${id}"]'); if (r) { r.scrollIntoView({ block: 'start' }); var m = r.querySelector('[data-act="msgq-expand"]'); if (m && r.querySelector('.msgq-more').hidden) m.click(); } return 1; })()`);
  let card = await read();
  if (card.id) { await show(card.id); await wait(300); card = await read(); }
  ok('the reminder link opens the customer messages at the reorder rows', card.screen && card.row && card.landed, card);
  ok('  greeted by the one name helper: "Mr." + last name because Mr. is recorded', card.greet === 'Mr. ' + last, card);
  /* release-c-1 (quiet cards): the card says what kind of text and when; why they are due is behind MORE. */
  ok('  the card says Reorder and when', /^Reorder · /.test(card.why.trim()), card.why);
  ok('  why they are due, in one short line, behind MORE', /Last bought in [A-Z][a-z]{2} \d{4}, around this time/.test(card.detail) && !/Junior|Sophomore|Freshman|Senior/.test(card.detail), card.detail);
  ok('  and the full reason behind MORE', /Paid for firewood in [A-Z][a-z]{2} \d{4}, in the app\./.test(card.detail) && !/Junior|Sophomore|Freshman|Senior/.test(card.detail), card.detail);
  ok('  and the words already written: "Hi Mr." and the last name', /^Hi Mr\. Rrbrowser\d*, this is/.test(card.text), card.text);
  /* owner 2026-10-06: TEXT is the one action (sending is the approval); APPROVE FOR LATER, SKIP, HOLD behind MORE. */
  ok('  TEXT is the one action; APPROVE FOR LATER, SKIP and HOLD behind MORE',
    card.primary === 'msgq-text' && card.skip && card.hold && card.sent &&
    !!(await chrome.eval(`!!document.querySelector('[data-rr="${card.id}"] .msgq-more [data-act="msgq-approve"]')`)), card);
  ok('  the text ends with the website on its own last line, and the card keeps that line break', /\n\nOrder anytime at highschoolfirewood\.com$/.test(card.text) && /pre/.test(card.wrap || ''), { text: card.text, wrap: card.wrap });
  ok('  and no separate COPY WEBSITE button (the website is in the text)', card.copySite === false, card);
  ok('  and nothing runs off a phone screen', !card.overflow, card);
  /* OWNER 10/16: Lyle could not see past customers' numbers. The number is on the card, not behind MORE or TEXT. */
  const digits = phone.replace(/[^0-9]/g, '');
  eq('  the customer\'s number is shown on the card', card.phoneShown, digits.slice(0, 3) + '-' + digits.slice(3, 6) + '-' + digits.slice(6));
  ok('  on the card itself, not behind MORE', card.phoneOutsideMore, card);
  ok('  and tapping the number copies it', card.copyNum, card);
  artifacts.push(await chrome.screenshot('repeat-revenue-card'));
  eq('opening it sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${card.id}'`), '0');

  await chrome.eval(`(function(){ document.querySelector('[data-rr="${card.id}"] [data-act="msgq-approve"]').click(); return 1; })()`);
  await wait(2500);
  await show(card.id); await wait(300);
  const approved = await read();
  eq('APPROVE is stored', sql(`SELECT state || '|' || (approved_at IS NOT NULL) FROM reorder_opportunities WHERE id = ${lit(card.id)}`), 'APPROVED|1');
  ok('  and the row now offers TEXT, with COPY and I SENT IT behind MORE', approved.state === 'APPROVED' && approved.primary === 'msgq-text' &&
    approved.copy && approved.sent, approved);
  eq('  approving sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${card.id}'`), '0');
  ok('  still nothing runs off a phone screen', !approved.overflow, approved);
  artifacts.push(await chrome.screenshot('repeat-revenue-approved'));

  await chrome.eval(`(function(){ document.querySelector('[data-rr="${card.id}"] [data-act="msgq-sent"]').click(); return 1; })()`);
  await wait(1200);
  ok('I SENT IT asks first', await chrome.eval(`/Did you send it/i.test((document.querySelector('.float-panel')||{}).innerText||'')`));
  await chrome.eval(`(function(){ document.querySelector('.float-panel [data-yes]').click(); return 1; })()`);
  await wait(2500);
  eq('I SENT IT records the send once', sql(`SELECT state || '|' || (sent_at IS NOT NULL) FROM reorder_opportunities WHERE id = ${lit(card.id)}`), 'SENT_MANUALLY|1');
  eq('  with one send in the message log', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${card.id}'`), '1');
  const gone = await chrome.eval(`!document.querySelector('[data-rr="${card.id}"]')`);
  ok('  and they leave the list', gone === true);
  artifacts.push(await chrome.screenshot('repeat-revenue-after-sent'));

  /* OWNER CHANGE 9: TODAY'S BATCH. Three more past customers, then the owner sets the number a day on
     the screen (CHANGE), and only that many reorder texts are in the list; the rest wait behind SHOW
     THE REST, drawn only when opened. Every reorder text already marked sent today counts. */
  for (const n of [1, 2, 3]) {
    const m = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rrb-batch-' + stamp + '-' + n,
      customer_name: 'ZZ Bea Rrbatch' + n + String(stamp).slice(-5), title: 'Ms.', phone: '(9' + String(stamp).slice(-2) + ') 555-016' + n,
      address: n + ' Zrrb Batch Way, Cumming', service: 'STACKED', requested_date: delivered, items: [{ package: 'JUNIOR', quantity: 1 }] } });
    sql(`UPDATE orders SET created_at = ${lit(ordered + 'T15:00:00.000Z')} WHERE id = ${lit(m.data.order_id)}`);
    await api('/api/operator/past-delivery', { body: { order_id: m.data.order_id, delivered_on: delivered, payment_state: 'PAID',
      payment_method: 'CASH', reason: 'browser fixture: batch' } });
  }
  const sendsBefore = sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key LIKE 'repeat:%'`);
  const before = (await api('/api/operator/repeat-revenue')).data;
  const sentNow = before.batch.sent_today;
  ok('the queue carries the batch: the number a day and the texts sent today (this suite sent one)', before.batch.size === 200 && sentNow >= 1, before.batch);
  await chrome.eval(`(function(){ location.hash = ''; location.hash = 'reorders'; return 1; })()`);
  await wait(4000);
  const line0 = await chrome.eval(`(function(){ var p = document.getElementById('msgqBatch'); return p ? p.textContent : null; })()`);
  ok('the screen says the number a day and how many went today', /Reorder texts: 200 a day\. \d+ sent today/.test(line0 || ''), line0);
  await chrome.eval(`(function(){ document.querySelector('[data-act="msgq-batch-size"]').click(); return 1; })()`);
  await wait(800);
  const want = sentNow + 2;
  const sheet = await chrome.eval(`(function(){ var i = document.getElementById('rr_batch'); if (!i) return null;
    var v = i.value; i.value = '${want}'; document.querySelector('#opSheet [data-sheet-ok]').click(); return v; })()`);
  eq('CHANGE opens a sheet with the current number', sheet, '200');
  await wait(3500);
  eq('  and saves the new number in operator_settings', sql(`SELECT json_extract(value_json, '$.daily_batch') FROM operator_settings WHERE key = 'reorder'`), String(want));
  const b = await chrome.eval(`JSON.stringify((function(){
    var listRows = Array.prototype.filter.call(document.querySelectorAll('#msgqList [data-msgq^="REORDER"]'), function (r) { return !r.closest('#msgqRest'); });
    var rest = document.getElementById('msgqRest');
    return { line: (document.getElementById('msgqBatch') || {}).textContent || '', inList: listRows.length,
      restSummary: rest ? rest.querySelector('summary').textContent : null, restOpen: rest ? rest.open : null,
      restRows: document.querySelectorAll('#msgqRestBody .msgq-row').length,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }; })())`).then(JSON.parse);
  eq('only today\'s batch is in the list: the number less the texts sent today', b.inList, 2);
  ok('  the rest wait behind SHOW THE REST, closed and not drawn yet', /^SHOW THE REST \u00b7 \d+ more reorder texts?$/.test(b.restSummary || '') && b.restOpen === false && b.restRows === 0, b);
  ok('  the line says the new number', new RegExp('Reorder texts: ' + want + ' a day\\. ' + sentNow + ' sent today, 2 in today').test(b.line), b.line);
  ok('  nothing runs off a phone screen', !b.overflow, b);
  artifacts.push(await chrome.screenshot('repeat-revenue-batch'));
  await chrome.eval(`(function(){ var d = document.getElementById('msgqRest'); d.open = true; d.scrollIntoView({ block: 'start' }); return 1; })()`);
  await wait(800);
  const r2 = await chrome.eval(`JSON.stringify((function(){ var rows = document.querySelectorAll('#msgqRestBody .msgq-row');
    return { n: rows.length, text: rows[0] && rows[0].querySelector('[data-act="msgq-text"]') ? 1 : 0,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }; })())`).then(JSON.parse);
  const restCount = Number(((b.restSummary || '').match(/(\d+) more/) || [])[1] || -1);
  ok('SHOW THE REST draws the rest, each with its TEXT action', r2.n === restCount && r2.n >= 1 && r2.text === 1, { r2, restCount });
  ok('  still nothing runs off a phone screen', !r2.overflow, r2);
  artifacts.push(await chrome.screenshot('repeat-revenue-rest'));
  eq('changing the batch and opening the rest sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key LIKE 'repeat:%'`), sendsBefore);
  await api('/api/operator/settings', { body: { key: 'reorder', value: { daily_batch: 25 } } });
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
