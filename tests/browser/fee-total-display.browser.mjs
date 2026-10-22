/* THE TRIP CHARGE IS IN THE TOTAL, ON THE SCREEN (fee-total-display-1, Lyle 2026-10-22).
 *
 * Lyle opened Brandi's order (Sophomore $109 + an accepted $25 long-distance fee) and the header of the
 * "Edit and save" sheet said $109.00. This holds, on a phone (390 px) and at 200% text:
 *
 *   the header says $134.00 with "$109 Sophomore + $25 long-distance fee" under it
 *   it still says so after the sheet's live re-price has run (it used to repaint the wood)
 *   the totals box under the packages says the fee and "Customer pays $134.00"
 *   a fee not answered yet is never added: $109.00 and "+ $25 fee if they say yes"
 *   the ORDERS row says $134.00 and the same line
 *   nothing runs past the sheet's edge
 *
 *   API=http://127.0.0.1:8788 node tests/browser/fee-total-display.browser.mjs
 */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 8818, count: 1 });
const mk = async (label) => {
  const r = await api('/api/operator/orders', {
    headers: { 'X-HSF-Test-Road-Minutes': '57', 'X-HSF-Test-Road-Miles': '44' },
    body: { source_type: 'MANUAL', submission_id: 'feetotalb-' + label + stamp,
      customer_name: 'ZZ Brandi' + label + ' Feeshown' + stamp,
      phone: '(555) 018-' + String(Math.floor(Math.random() * 9000) + 1000),
      address: '4 Invented Feeshown Lane ' + label + stamp + ', Dawsonville', service: 'STACKED',
      requested_date: DAY, items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  return (r.data && r.data.order_id) || null;
};
const ACC = await mk('Acc');
const PEN = await mk('Pen');
const accepted = await api('/api/operator/distance', { body: { order_id: ACC, answer: 'ACCEPTED' } });
ok('fixtures: a Sophomore with an accepted $25 fee and one still waiting',
  !!ACC && !!PEN && accepted.data && accepted.data.fee_cents === 2500, { ACC, PEN, a: accepted.data });

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    document.getElementById('deviceLabel').value = 'Fee total ' + ${JSON.stringify(stamp)};
    document.getElementById('newPin').value = '4242';
    document.getElementById('secretInput').value = ${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  await chrome.eval(`(function(){ var t=document.querySelector('.tab[data-screen="orders"]'); if(t)t.click(); return 1; })()`);
  await wait(2000);

  const openSheet = async (id) => {
    await chrome.eval(`(function(){
      var old = document.getElementById('opSheet'); if (old) old.remove();
      var d = document.getElementById('zzFeeProbe');
      if (!d) {
        d = document.createElement('button');
        d.id = 'zzFeeProbe'; d.setAttribute('data-act', 'order-edit');
        d.style.position = 'fixed'; d.style.left = '-9999px';
        (document.querySelector('#main') || document.body).appendChild(d);
      }
      d.setAttribute('data-id', ${JSON.stringify(id)});
      d.click(); return 1; })()`);
    for (let i = 0; i < 40; i++) {
      await wait(200);
      if (await chrome.eval(`!!document.querySelector('#opSheet #priceNow')`)) break;
    }
    /* The live re-price runs 180 ms after the editor opens, then a round trip: wait it out, because the
       repaint is exactly where the wood used to come back. */
    for (let i = 0; i < 30; i++) {
      await wait(200);
      if (await chrome.eval(`!!document.querySelector('#opSheet [data-totals] .pkgtotal-row--due')`)) break;
    }
    await wait(400);
  };
  const closeSheet = async () => {
    await chrome.eval(`(function(){ var b=document.querySelector('#opSheet [data-sheet-cancel]'); if(b) b.click(); return 1; })()`);
    await wait(300);
  };
  const READ = `(function(){
    var sheet = document.querySelector('#opSheet .sheet');
    var now = document.getElementById('priceNow'), fee = document.getElementById('priceFee');
    var due = document.querySelector('#opSheet [data-totals] .pkgtotal-row--due strong');
    var feeRow = document.querySelector('#opSheet [data-totals] [data-fee-row]');
    var pend = document.querySelector('#opSheet [data-totals] [data-fee-pending]');
    var sr = sheet ? sheet.getBoundingClientRect() : null;
    var wide = [];
    if (sheet) {
      var box = document.getElementById('priceBox');
      var all = box ? box.querySelectorAll('*') : [];
      for (var i = 0; i < all.length; i++) {
        var r = all[i].getBoundingClientRect();
        if (r.width < 1) continue;
        if (r.left < sr.left - 1 || r.right > sr.right + 1 || r.right > window.innerWidth + 1) wide.push(all[i].id || all[i].tagName);
      }
    }
    var fr = fee ? fee.getBoundingClientRect() : null;
    return JSON.stringify({
      now: now ? now.textContent.trim() : null,
      fee: fee ? fee.textContent.trim() : null,
      feeShown: !!(fee && !fee.hidden && fr.width > 0 && fr.height > 0),
      feeState: fee ? fee.getAttribute('data-fee-state') : null,
      due: due ? due.textContent.trim() : null,
      feeRow: feeRow ? feeRow.textContent.replace(/\\s+/g, ' ').trim() : null,
      pending: pend ? pend.textContent.trim() : null,
      docW: document.documentElement.scrollWidth, W: window.innerWidth,
      sheetW: sheet ? sheet.scrollWidth : 0, sheetCW: sheet ? sheet.clientWidth : 0,
      wide: wide
    });
  })()`;

  for (const big of [false, true]) {
    const tag = '390px' + (big ? ' at 200% text' : '');
    console.log('\n== ' + tag + ' ==');
    await chrome.setViewport(390, 844);
    await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${big ? "'32px'" : "''"}; return 1; })()`);

    await openSheet(ACC);
    const a = JSON.parse(await chrome.eval(READ));
    ok(tag + ' accepted: the header says $134.00', a.now === '$134.00', a);
    ok(tag + '   with the breakdown line, visible', a.feeShown && a.fee === '$109 Sophomore + $25 long-distance fee' && a.feeState === 'ACCEPTED', a);
    ok(tag + '   the totals box names the fee and Customer pays $134.00', a.due === '$134.00' && /Long-distance fee \(agreed\)\s*\+\$25\.00/.test(a.feeRow || ''), a);
    ok(tag + '   nothing runs past the sheet or the screen', a.wide.length === 0 && a.docW <= a.W + 1 && a.sheetW <= a.sheetCW + 1, a);
    await chrome.screenshot('fee-total-accepted' + (big ? '-200' : ''));
    await closeSheet();

    await openSheet(PEN);
    const p = JSON.parse(await chrome.eval(READ));
    ok(tag + ' pending: the header says $109.00, nothing added', p.now === '$109.00' && p.due === '$109.00' && !p.feeRow, p);
    ok(tag + '   and says what happens if they say yes', p.feeShown && p.fee === '+ $25 fee if they say yes' && p.feeState === 'PENDING' &&
      p.pending === '+ $25 fee if they say yes', p);
    ok(tag + '   nothing runs past the sheet or the screen', p.wide.length === 0 && p.docW <= p.W + 1, p);
    await chrome.screenshot('fee-total-pending' + (big ? '-200' : ''));
    await closeSheet();
  }
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = ''; return 1; })()`);

  console.log('\n== the ORDERS row ==');
  await chrome.eval(`(function(){ var t=document.querySelector('.tab[data-screen="today"]'); if(t)t.click(); return 1; })()`);
  await wait(800);
  await chrome.eval(`(function(){ var t=document.querySelector('.tab[data-screen="orders"]'); if(t)t.click(); return 1; })()`);
  let row = null;
  for (let i = 0; i < 25 && !(row && row.found); i++) {
    await wait(300);
    row = JSON.parse(await chrome.eval(`(function(){
      var b = document.querySelector('[data-act="cc-open"][data-id="' + ${JSON.stringify(ACC)} + '"]');
      var card = b && b.closest('.rowcard');
      if (!card) return JSON.stringify({ found: false });
      var line = card.querySelector('[data-fee-line]');
      return JSON.stringify({ found: true, top: card.querySelector('.rowcard-top').textContent.replace(/\\s+/g, ' ').trim(),
        line: line ? line.textContent.trim() : null });
    })()`));
  }
  ok('the row says $134.00', row && row.found && /\$134\.00/.test(row.top) && !/\$109\.00/.test(row.top), row);
  ok('  with the same line', row && row.line === '$109 Sophomore + $25 long-distance fee', row);
} catch (err) {
  failures++;
  console.log('FAIL the suite crashed: ' + (err && err.stack || err));
} finally {
  chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
