/* REPEAT REVENUE 1 — the REORDER OPPORTUNITIES card, in a real browser, at phone width.

   A past customer who ordered around this time last season appears on the Orders screen with the
   text already written ("Hi Mr. <last name>"), COPY TEXT and I SENT IT. HSF sends nothing; the
   card only records what a person did. I SENT IT records one send and takes them off the card.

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
const name = 'ZZ Rob Rrbrowser' + String(stamp).slice(-5);
const phone = '(9' + String(stamp).slice(-2) + ') 555-0177';
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];

try {
  const made = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'rrb-' + stamp,
    customer_name: name, phone, address: '77 Zrrb Way, Cumming', service: 'STACKED', requested_date: delivered,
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

  const card = JSON.parse(await chrome.eval(`(function(){
    var c = document.getElementById('reorderCard'); var t = c ? c.textContent : '';
    var row = c ? Array.prototype.find.call(c.querySelectorAll('[data-rr]'), function (r) { return r.textContent.indexOf(${JSON.stringify(name)}) !== -1; }) : null;
    return JSON.stringify({ card: !!c, title: /Reorder opportunities/.test(t), row: !!row,
      text: row ? (row.querySelector('.rr-draft') || {}).textContent || '' : '',
      copy: !!(row && row.querySelector('[data-act="rr-copy"]')), sent: !!(row && row.querySelector('[data-act="rr-sent"]')),
      skip: !!(row && row.querySelector('[data-act="rr-skip"]')), stop: !!(row && row.querySelector('[data-act="rr-stop"]')),
      id: row ? row.getAttribute('data-rr') : null,
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }); })()`));
  ok('the Orders screen has a REORDER OPPORTUNITIES card', card.card && card.title, card);
  ok('  with last season customer on it', card.row, card);
  ok('  and the words already written: "Hi Mr." and the last name', /^Hi Mr\. Rrbrowser\d*, this is/.test(card.text), card.text);
  ok('  COPY TEXT, I SENT IT, NOT THIS YEAR and STOP TEXTING are there', card.copy && card.sent && card.skip && card.stop, card);
  ok('  and nothing runs off a phone screen', !card.overflow, card);
  artifacts.push(await chrome.screenshot('repeat-revenue-card'));
  eq('opening the card sent nothing', sql(`SELECT COUNT(*) FROM communication_events WHERE idempotency_key = 'repeat:${card.id}'`), '0');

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
