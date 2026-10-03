/* MONEY → NEEDS ATTENTION, driven in a real browser (5.0H.82).
 *
 * Nothing here calls the money-truth endpoint to check the screen against
 * itself. It builds two completed deliveries through the real API, opens the
 * real MONEY screen, reads what is on it, opens REVIEW, types a partial payment
 * into the real sheet, and reads the ledger back from the database.
 *
 * What it holds closed:
 *   - Bray's money work is one line of counts and one REVIEW, not a dashboard;
 *   - a verified partial payment keeps Due and received apart ($295 / $200);
 *   - the sheet is ONE scroll container, nothing inside it scrolls, nothing
 *     scrolls sideways, and no control overlaps another;
 *   - saving does not make the sheet jump (the scroll position holds);
 *   - 320 / 375 / 390 / 430 px and large text.
 *
 * FAKE DATA ONLY.
 *
 *   node tests/browser/money-truth.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try {
    return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  const d = await res.json().catch(() => null);
  return { status: res.status, data: d && d.data !== undefined && d.ok !== undefined ? d.data : d };
};

const health = await api('/api/health');
if (health.status !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — ' + (health.status !== 200 ? 'no dev server on ' + API : 'no local D1 file'));
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 8212, count: 1 });
const stamp = String(Date.now()).slice(-6);
const drv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Money UI ' + stamp,
  phone: '(555) 084-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id, TOKEN = drv.data && drv.data.device_token;
await api('/api/operator/trucks', { body: { driver_id: DRIVER, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4,
  evidence_note: 'Money UI fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const orders = [];
for (let i = 0; i < 2; i++) {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'money-ui-' + stamp + '-' + i,
    customer_name: 'ZZ Money UI Cust' + i + ' ' + stamp, phone: '(555) 085-' + i + stamp.slice(-3),
    address: (i + 1) + ' Screen Way, Cumming', service: 'STACKED', requested_date: DAY,
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  orders.push(o.data && o.data.order_id);
  await api('/api/operator/assign', { body: { order_id: o.data && o.data.order_id, driver_id: DRIVER, date: DAY } });
}
const plan = await api('/api/operator/plan?date=' + DAY);
const ap = await api('/api/operator/plan', { body: { date: DAY, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
  server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
  plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'money-ui-' + stamp,
  assignments: plan.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the fixture day is approved', ap.status, 200);
const cur = await api('/api/driver/route/current?date=' + DAY, { token: TOKEN });
for (const s of ((cur.data && cur.data.stops) || [])) {
  await api('/api/driver/events', { token: TOKEN, body: { event_id: randomUUID(), route_stop_id: s.stop_id,
    event_type: 'COMPLETE', payload: {}, client_created_at: new Date().toISOString() } });
}
const O = orders[0];
eq('both deliveries are completed and charged once, unpaid',
  sql(`SELECT COUNT(*) || '/' || SUM(amount_cents) || '/' || SUM(received_cents) FROM revenue_entries WHERE order_id IN (${orders.map(lit).join(',')}) AND status <> 'VOID'`),
  '2/59000/0');

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`);
    if (v === true || v === 'true') return true;
    await wait(300);
  }
  return false;
}
const artifacts = [];

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Money UI '+Date.now();
      document.getElementById('newPin').value='3131';document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  await wait(800);
  await js(`(function(){var t=document.querySelector('.tab[data-screen="money"]');if(t)t.click();return 1;})()`);
  const cardShown = await waitFor(`document.getElementById('truthCard')`, 30000);
  ok('MONEY opens with a NEEDS ATTENTION card', cardShown);

  const truth = (await api('/api/operator/money-truth')).data;
  const card = JSON.parse(await js(`JSON.stringify({ text: (document.getElementById('truthCard')||{}).innerText || '',
    buttons: document.querySelectorAll('#truthCard button').length })`));
  ok('  it states the payments to verify, as the server counts them',
    new RegExp('\\b' + truth.counts.payments_to_verify + ' payments? to verify').test(card.text), { card: card.text, counts: truth.counts });
  eq('  with one action: REVIEW', card.buttons, 1);
  ok('  and no database words', !/source_key|revenue_entries|UNPAID|AWAITING_CONFIRMATION|PAYMENT_UNKNOWN/.test(card.text), card.text);
  artifacts.push(await chrome.screenshot('m82-money-needs-attention-390'));

  await js(`(function(){var b=document.querySelector('[data-act="truth-review"]');if(b)b.click();return 1;})()`);
  const sheetOpen = await waitFor(`document.querySelector('#opSheet .sheet') && document.querySelector('[data-truth-pay="${O}"]')`, 10000);
  ok('REVIEW opens a sheet listing this delivery', sheetOpen);

  const layout = async () => JSON.parse(await js(`(function(){
    var sheet = document.querySelector('#opSheet .sheet');
    if (!sheet) return JSON.stringify({ missing: true });
    var all = [sheet].concat([].slice.call(sheet.querySelectorAll('*')));
    var scrollers = all.filter(function (n) {
      var cs = getComputedStyle(n);
      return /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1;
    }).length;
    var nested = [].slice.call(sheet.querySelectorAll('*')).filter(function (n) {
      var cs = getComputedStyle(n);
      return /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1);
    }).length;
    var vis = function (n) { var r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
    var els = [].slice.call(sheet.querySelectorAll('button, input, select')).filter(vis);
    var ctrls = els.map(function (n) { return n.getBoundingClientRect(); });
    var name = function (n) {
      var sticky = null, p = n;
      while (p && p !== sheet) { var pos = getComputedStyle(p).position; if (pos === 'sticky' || pos === 'fixed') { sticky = pos + ':' + (p.className || p.tagName); break; } p = p.parentNode; }
      return n.tagName.toLowerCase() + '.' + String(n.className || '').split(' ')[0] + '[' +
        String(n.getAttribute('data-act') || n.textContent || '').trim().slice(0, 18) + ']' + (sticky ? ' in ' + sticky : '');
    };
    var overlaps = 0, pairs = [];
    for (var i = 0; i < ctrls.length; i++) for (var j = i + 1; j < ctrls.length; j++) {
      var a = ctrls[i], b = ctrls[j];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) {
        overlaps++;
        if (pairs.length < 3) pairs.push(name(els[i]) + ' × ' + name(els[j]));
      }
    }
    return JSON.stringify({ scrollers: scrollers, nested: nested, overlaps: overlaps, pairs: pairs,
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1 || sheet.scrollWidth > sheet.clientWidth + 1 });
  })()`));

  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, w === 320 ? 640 : 800);
    await wait(500);
    const l = await layout();
    ok('at ' + w + 'px the sheet is one scroll container with nothing scrolling inside it', l.scrollers <= 1 && l.nested === 0, l);
    ok('  nothing scrolls sideways and no control overlaps another', !l.sideways && l.overlaps === 0, l);
    artifacts.push(await chrome.screenshot('m82-money-review-' + w));
  }
  await chrome.setViewport(320, 640);
  await js(`(function(){ document.documentElement.style.fontSize = '32px'; return 1; })()`);
  await wait(600);
  const big = await layout();
  ok('with large text at 320px: one scroll container, nothing sideways, no overlap',
    big.scrollers <= 1 && big.nested === 0 && !big.sideways && big.overlaps === 0, big);
  artifacts.push(await chrome.screenshot('m82-money-review-320-large'));

  /* Scroll the sheet to this delivery, save a partial payment, and hold the
     position: an async answer must not repaint the sheet under the thumb. */
  const before = JSON.parse(await js(`(function(){
    var sheet = document.querySelector('#opSheet .sheet');
    var row = document.querySelector('[data-truth-pay="${O}"]');
    row.scrollIntoView({ block: 'center' });
    var input = row.querySelector('.tv-paid'); input.value = '200';
    var m = row.querySelector('.tv-method'); m.value = 'CASH';
    var s = row.querySelector('.tv-source'); s.value = 'CASH_COUNTED';
    return JSON.stringify({ top: sheet.scrollTop });
  })()`));
  await js(`(function(){ var b = document.querySelector('[data-act="truth-verify"][data-id="${O}"]'); if (b) b.click(); return 1; })()`);
  const saved = await waitFor(`/Saved|Already recorded/.test((document.querySelector('[data-truth-pay="${O}"] .tv-says')||{}).textContent||'')`, 15000);
  ok('SAVE answers in the row', saved);
  await wait(1500);
  const after = JSON.parse(await js(`(function(){
    var sheet = document.querySelector('#opSheet .sheet');
    return JSON.stringify({ top: sheet ? sheet.scrollTop : null,
      says: (document.querySelector('[data-truth-pay="${O}"] .tv-says')||{}).textContent || '' });
  })()`));
  ok('  the sheet did not jump while the answer arrived', Math.abs((after.top || 0) - before.top) <= 2, { before, after });
  ok('  and says what was received and what is still owed', /\$200\.00 received, \$95\.00 still owed/.test(after.says), after.says);
  artifacts.push(await chrome.screenshot('m82-money-review-saved-320-large'));
  await js(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);

  eq('the ledger keeps Due and received apart: $295 charged, $200 received, PARTIAL',
    sql(`SELECT amount_cents || '/' || received_cents || '/' || status || '/' || payment_verification_source FROM revenue_entries WHERE source_key = ${lit('HSF-ORDER-' + O)}`),
    '29500/20000/PARTIAL/CASH_COUNTED');
  eq('  with the change in its history', sql(`SELECT old_value || '>' || new_value FROM economic_corrections WHERE source_key = ${lit('HSF-ORDER-' + O)} AND field = 'received_cents'`), '0>20000');
  eq('the other delivery is untouched', sql(`SELECT received_cents || '/' || status FROM revenue_entries WHERE source_key = ${lit('HSF-ORDER-' + orders[1])}`), '0/UNPAID');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

if (artifacts.length) console.log('screenshots: ' + artifacts.join(', '));
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
