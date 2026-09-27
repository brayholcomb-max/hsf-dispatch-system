/* REVENUE TRUTH 2 — RECORD PAST SALE and COMPLETED-means-recorded, in a real browser, at phone width.

   The owner's rule: a past sale needs what was ordered and the money that came in, nothing else.
   This opens the real MONEY screen, reads the year's figures, records a Sophomore for $109 with no
   address and no phone, and checks the order sheet no longer offers COMPLETED as a bare word on an
   open order while an order marked COMPLETED with no money says so and offers RECORD THE DELIVERY.

     node tests/browser/past-sale.browser.mjs */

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
/* 2019, so the sale never moves the current year's figures another suite reads. */
const SALE_DATE = '2019-0' + (1 + (stamp % 8)) + '-1' + (stamp % 9);
const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.eval(`(function(){ localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'money' })); return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Past Sale Test ' + ${stamp};
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });
  await chrome.eval(`(function(){ var t = document.querySelector('#tabs [data-screen="money"]'); if (t) t.click(); return 1; })()`);
  await wait(4500);

  const card = JSON.parse(await chrome.eval(`(function(){
    var h = document.getElementById('revBody'); var t = h ? h.textContent : '';
    return JSON.stringify({ collected: /Collected/.test(t), owed: /Still owed/.test(t),
      captured: /revenue captured/i.test(t),
      button: !!document.querySelector('#revBody [data-act="past-sale"]') }); })()`));
  ok('the year reads COLLECTED and STILL OWED', card.collected && card.owed, card);
  ok('  and no longer says "captured"', !card.captured, card);
  ok('  with a RECORD PAST SALE button', card.button, card);
  artifacts.push(await chrome.screenshot('past-sale-money-card'));

  await chrome.eval(`(function(){ document.querySelector('#revBody [data-act="past-sale"]').click(); return 1; })()`);
  await wait(900);
  const sheet = JSON.parse(await chrome.eval(`(function(){
    var s = document.getElementById('sheetBody');
    var visible = function (id) { var e = document.getElementById(id); if (!e) return false;
      var d = e.closest('details'); return !d || d.open; };
    return JSON.stringify({ open: !!s, pkg: visible('ps_pkg'), money: visible('ps_money'),
      nameHidden: !visible('ps_name'), address: !!document.querySelector('#sheetBody [id*="addr"]'),
      phone: !!document.querySelector('#sheetBody [id*="phone"]'),
      overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth }); })()`));
  ok('the sheet opens with ORDER and MONEY RECEIVED showing', sheet.open && sheet.pkg && sheet.money, sheet);
  ok('  the optional details start folded away', sheet.nameHidden, sheet);
  ok('  and it asks for no address and no phone', !sheet.address && !sheet.phone, sheet);
  ok('  and nothing runs off a phone screen', !sheet.overflow, sheet);
  artifacts.push(await chrome.screenshot('past-sale-sheet'));

  const name = 'ZZ Browser Sale ' + stamp;
  await chrome.eval(`(function(){
    var set = function (id, v) { var e = document.getElementById(id); e.value = v;
      e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); };
    set('ps_pkg', 'SOPHOMORE'); set('ps_money', '109');
    set('ps_name', ${JSON.stringify(name)}); set('ps_date', ${JSON.stringify(SALE_DATE)}); set('ps_method', 'VENMO');
    document.querySelector('[data-sheet-ok]').click();
    return new Promise(function(r){ setTimeout(function(){ r(1); }, 3500); }); })()`);
  const row = sql(`SELECT source_type || '|' || description || '|' || received_cents || '|' || COALESCE(order_id,'-') || '|' || payment_method
                     FROM revenue_entries WHERE customer_name = ${lit(name)}`);
  eq('SAVE records one past sale: a Sophomore, $109, no order behind it', row, 'PAST_SALE|1× Sophomore|10900|-|VENMO');

  /* The order sheet: an open order is not COMPLETED by a word; a COMPLETED one with no money says so. */
  const mk = async (label) => (await api('/api/operator/orders', { body: { source_type: 'MANUAL',
    submission_id: 'psb-' + label + '-' + stamp, customer_name: 'ZZ PSB ' + label + ' ' + stamp,
    phone: '(555) 019-2' + String(stamp).slice(-3), address: '20 Zpsb Way, Cumming', service: 'STACKED',
    requested_date: '2026-12-1' + (stamp % 9), items: [{ package: 'SOPHOMORE', quantity: 1 }] } })).data.order_id;
  const OPEN = await mk('open'), DONE = await mk('done');
  sql(`UPDATE orders SET order_status = 'COMPLETED' WHERE id = ${lit(DONE)}`);
  const openSheetFor = async (id) => {
    await chrome.eval(`(function(){ var c = document.querySelector('[data-sheet-cancel],[data-sheet-close]'); if (c) c.click(); return 1; })()`);
    await wait(500);
    await chrome.eval(`(function(){ var d = document.createElement('button'); d.setAttribute('data-act', 'order-edit');
      d.setAttribute('data-id', ${JSON.stringify(id)}); d.style.position = 'fixed'; d.style.left = '-9999px';
      (document.querySelector('#main') || document.body).appendChild(d); d.click(); return 1; })()`);
    await wait(2500);
    return JSON.parse(await chrome.eval(`(function(){ var sel = document.querySelector('#o_status');
      var t = (document.getElementById('sheetBody') || {}).textContent || '';
      return JSON.stringify({ options: sel ? Array.prototype.map.call(sel.options, function(o){ return o.value; }) : null,
        warn: /NO MONEY RECORDED/.test(t),
        record: !!document.querySelector('#sheetBody [data-act="past-delivery"]') }); })()`));
  };
  const o1 = await openSheetFor(OPEN);
  ok('an open order does not offer COMPLETED as a status', o1.options && o1.options.indexOf('COMPLETED') === -1, o1);
  ok('  it still offers CANCELED', o1.options && o1.options.indexOf('CANCELED') !== -1, o1);
  const o2 = await openSheetFor(DONE);
  ok('an order marked COMPLETED with no money says NO MONEY RECORDED', o2.warn, o2);
  ok('  and offers RECORD THE DELIVERY', o2.record, o2);
  artifacts.push(await chrome.screenshot('past-sale-completed-unrecorded'));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
