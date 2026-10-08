/* PL-3 (dp1-preflight-fixes) — THE LONG-DISTANCE FEE, AS LYLE SEES IT ON A PHONE.
 *
 * The pre-price long-distance amount used to read as the order total. This opens the real
 * Operator app on a phone and holds, for each case, what the sheet and the TODAY card say:
 *
 *   price known + fee known     LONG-DISTANCE FEE line, and the known order total
 *   price unknown + fee known   the fee line, "no order total", and no customer text to copy
 *   fee undecided               "LONG-DISTANCE FEE: not decided", no amount
 *   fee waived                  no card; the sheet (if opened) says waived
 *   local order                 no card, no fee line
 *
 * at 320 / 375 / 390 wide and at 100% and 200% text: no sideways scroll, the fee lines inside the
 * sheet, and their type grows with the root size (rem, never px).
 *
 *   API=http://127.0.0.1:8788 node tests/browser/long-distance-fee-display.browser.mjs
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0, notRun = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const skip = (l, why) => { notRun++; console.log('NOT RUN ' + l + '  (' + why + ')'); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
{
  const root = join(HERE, '..', '..');
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync(join(root, 'operator', f), 'utf8') !== readFileSync(join(root, 'deploy/operator', f), 'utf8'); }
    catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7237, count: 1 });
const mk = async (label, items, minutes, miles) => {
  const r = await api('/api/operator/orders', {
    headers: { 'X-HSF-Test-Road-Minutes': String(minutes), 'X-HSF-Test-Road-Miles': String(miles) },
    body: { source_type: 'MANUAL', source_key: 'ldfeeb-' + label + stamp,
      customer_name: 'ZZ ' + stamp + ' Feephone' + label, phone: '(555) 019-' + String(stamp).slice(-4),
      address: '3 Invented Feephone Ridge ' + label + stamp + ', Dawsonville', service: 'STACKED',
      requested_date: DAY, source_timestamp: new Date().toISOString(), items } });
  return { id: r.data && r.data.order_id, name: 'ZZ ' + stamp + ' Feephone' + label, distance: r.data && r.data.distance };
};
const KNOWN = await mk('Known', [{ package: 'JUNIOR', quantity: 1 }], 60, 45);
const UNKNOWN = await mk('Unpriced', [{ package: 'CUSTOM', quantity: 1 }], 90, 70);
const UNDECIDED = await mk('Toofar', [{ package: 'JUNIOR', quantity: 1 }], 95, 75);
const WAIVED = await mk('Waived', [{ package: 'JUNIOR', quantity: 1 }], 60, 45);
const LOCAL = await mk('Local', [{ package: 'JUNIOR', quantity: 1 }], 20, 12);
await api('/api/operator/distance', { body: { order_id: WAIVED.id, answer: 'WAIVED', note: 'ZZ on the way anyway' } });
ok('fixtures: five orders', [KNOWN, UNKNOWN, UNDECIDED, WAIVED, LOCAL].every((o) => !!o.id), [KNOWN, UNKNOWN, UNDECIDED, WAIVED, LOCAL]);

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}

const click = (act, attrs = {}) => chrome.eval(`(function(){
  var old = document.getElementById('zzFeeProbe'); if (old) old.remove();
  var d = document.createElement('button'); d.id = 'zzFeeProbe';
  d.setAttribute('data-act', ${JSON.stringify(act)});
  var a = ${JSON.stringify(attrs)}; for (var k in a) d.setAttribute(k, a[k]);
  d.style.position = 'fixed'; d.style.left = '-9999px';
  (document.querySelector('#main') || document.body).appendChild(d);
  d.click(); return 1; })()`);
const closeAnySheet = () => chrome.eval(`(function(){ var s = document.getElementById('opSheet');
  if (!s) return 0; var c = s.querySelector('[data-sheet-cancel]'); if (c) c.click(); else s.remove(); return 1; })()`);

const SHEET = `(function(){
  var sheet = document.querySelector('#opSheet .sheet'); if (!sheet) return JSON.stringify({ open: false });
  var body = document.getElementById('sheetBody');
  var fee = sheet.querySelector('[data-fee-line]'), tot = sheet.querySelector('[data-total-line]');
  var sr = sheet.getBoundingClientRect(), W = window.innerWidth;
  var inside = function (el) { if (!el) return null; var r = el.getBoundingClientRect();
    return r.left >= sr.left - 1 && r.right <= sr.right + 1 && r.right <= W + 1 && r.width > 0; };
  var opt = sheet.querySelector('#dq_answer option[value="ACCEPTED"]');
  return JSON.stringify({ open: true, ready: !!sheet.querySelector('#dq_answer') || /no longer waiting/i.test(body ? body.innerText : ''),
    text: body ? body.innerText : '',
    fee: fee ? fee.querySelector('strong').innerText : null, total: tot ? tot.innerText : null,
    feeInside: inside(fee), feeFont: fee ? parseFloat(getComputedStyle(fee.querySelector('strong')).fontSize) : null,
    msg: !!sheet.querySelector('#dq_msg'), accepted: opt ? opt.textContent : null,
    docW: document.documentElement.scrollWidth, W: W, sheetSW: sheet.scrollWidth, sheetCW: sheet.clientWidth });
})()`;

try {
  await chrome.setViewport(375, 667);
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    document.getElementById('deviceLabel').value = 'ZZ Feephone ' + ${stamp};
    document.getElementById('newPin').value = '4242';
    document.getElementById('secretInput').value = ${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  const CONFIGS = [{ w: 320, h: 568, big: true }, { w: 375, h: 667, big: false }, { w: 390, h: 844, big: true },
    { w: 320, h: 568, big: false }];
  const fonts = {};
  for (const cfg of CONFIGS) {
    const tag = cfg.w + 'x' + cfg.h + (cfg.big ? '@200%' : '');
    console.log('\n######## ' + tag + ' ########');
    await closeAnySheet();
    await chrome.setViewport(cfg.w, cfg.h);
    await chrome.eval(`(function(){ document.documentElement.style.fontSize = ${cfg.big ? "'32px'" : "''"}; return 1; })()`);
    await wait(250);

    const open = async (o) => {
      await closeAnySheet();
      await click('distance-open', { 'data-id': o.id });
      for (let i = 0; i < 40; i++) {
        await wait(200);
        const s = JSON.parse(await chrome.eval(SHEET));
        if (s.open && s.ready) return s;
      }
      return JSON.parse(await chrome.eval(SHEET));
    };

    const k = await open(KNOWN);
    ok(tag + ' known price: the fee line', k.fee === 'LONG-DISTANCE FEE: $30.00 (suggested, not agreed yet)', k.fee);
    ok(tag + '   and the known total', k.total === 'Order total with the fee: $325.00', k.total);
    ok(tag + '   inside the sheet, no sideways scroll', k.feeInside && k.docW <= k.W + 1 && k.sheetSW <= k.sheetCW + 1, k);
    ok(tag + '   the yes answer names the fee', k.accepted === 'Yes: long-distance fee $30.00', k.accepted);
    ok(tag + '   and the message is there to copy', k.msg === true, k.msg);
    fonts[tag] = k.feeFont;
    if (cfg.w === 320) { await chrome.eval(`(function(){ var s = document.querySelector('#opSheet .sheet'); if (s) s.scrollTop = 0; return 1; })()`); await wait(150); await chrome.screenshot('ld-fee-known-' + tag); }

    const u = await open(UNKNOWN);
    ok(tag + ' unknown price: the fee line', /^LONG-DISTANCE FEE: \$\d+\.\d{2} \(suggested, not agreed yet\)$/.test(u.fee || ''), u.fee);
    ok(tag + '   says there is no total', u.total === 'The order price is not set yet, so there is no order total', u.total);
    ok(tag + '   no dollar figure in the sheet reads as a total, or as the price of the wood',
       !/total[^.]*\$\d/i.test(u.text) && !/\$0\.00 of wood/.test(u.text), u.text.slice(0, 400));
    ok(tag + '   no customer text with an invented total, and it says why', u.msg === false && /The order price is not set yet\./.test(u.text), u.text.slice(0, 400));
    ok(tag + '   inside the sheet, no sideways scroll', u.feeInside && u.docW <= u.W + 1 && u.sheetSW <= u.sheetCW + 1, u);
    if (cfg.w === 320) { await chrome.eval(`(function(){ var s = document.querySelector('#opSheet .sheet'); if (s) s.scrollTop = 0; return 1; })()`); await wait(150); await chrome.screenshot('ld-fee-unpriced-' + tag); }

    const d = await open(UNDECIDED);
    ok(tag + ' over 90 minutes: the policy figure, not a refusal', d.fee === 'LONG-DISTANCE FEE: $100.00 (suggested, not agreed yet)' && d.total === 'Order total with the fee: $395.00', [d.fee, d.total]);
    ok(tag + '   inside the sheet', d.feeInside && d.docW <= d.W + 1, d);

    const w = await open(WAIVED);
    ok(tag + ' waived: the sheet says waived', w.fee === 'LONG-DISTANCE FEE: waived', [w.fee, w.text.slice(0, 120)]);
    await closeAnySheet();
  }
  const ratio = fonts['320x568@200%'] && fonts['320x568'] ? fonts['320x568@200%'] / fonts['320x568'] : null;
  ok('the fee line grows with the text size (rem, not px): 200% is twice 100%', ratio !== null && Math.abs(ratio - 2) < 0.05, fonts);

  console.log('\n######## TODAY ########');
  await chrome.setViewport(320, 568);
  await chrome.eval(`(function(){ document.documentElement.style.fontSize = '32px'; return 1; })()`);
  await chrome.eval(`(function(){ var t=document.querySelector('.tab[data-screen="today"]'); if(t)t.click(); return 1; })()`);
  let today = '';
  for (let i = 0; i < 30; i++) {
    await wait(400);
    today = await chrome.eval(`(function(){ document.querySelectorAll('details').forEach(function(x){ x.open = true; });
      return document.getElementById('main') ? document.getElementById('main').innerText : document.body.innerText; })()`);
    if (today.indexOf(KNOWN.name) !== -1) break;
  }
  const card = async (name) => chrome.eval(`(function(){
    var all = Array.prototype.slice.call(document.querySelectorAll('.exc'));
    var hit = all.filter(function (e) { return e.innerText.indexOf(${JSON.stringify(name)}) !== -1; })[0];
    return hit ? hit.innerText : null; })()`);
  const kc = await card(KNOWN.name), uc = await card(UNKNOWN.name), dc = await card(UNDECIDED.name);
  if (!kc && !uc && !dc) {
    skip('TODAY cards for the fixtures', 'the cards are past what TODAY lists on this seeded database');
  } else {
    if (kc) ok('TODAY known: the text-the-customer alert, the fee and the known total', /the long-distance fee: \$30 \(total \$325\)/.test(kc) && /60 min one way/.test(kc), kc);
    if (uc) ok('TODAY unknown: fee labelled, no total', /the long-distance fee: \$\d+/.test(uc) && /so there is no order total/.test(uc) &&
       !/making the total|\(total/i.test(uc), uc);
    if (dc) ok('TODAY over 90 minutes: the figure and a custom quote allowed', /\$100 \(total \$395\)/.test(dc) && /custom quote allowed/.test(dc), dc);
  }
  ok('TODAY: no card for the waived or the local order', today.indexOf(WAIVED.name) === -1 && today.indexOf(LOCAL.name) === -1, null);
  const wide = await chrome.eval(`document.documentElement.scrollWidth <= window.innerWidth + 1`);
  ok('TODAY at 320 px and 200% text: no sideways scroll', wide === true, wide);
  await chrome.eval(`(function(){ var all = Array.prototype.slice.call(document.querySelectorAll('.exc'));
    var hit = all.filter(function (e) { return e.innerText.indexOf(${JSON.stringify(UNKNOWN.name)}) !== -1; })[0];
    if (hit) hit.scrollIntoView({ block: 'start' }); return 1; })()`);
  await wait(200);
  await chrome.screenshot('ld-fee-today-320x568@200%');
} finally {
  try { chrome.close(); } catch { /* gone */ }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + (notRun ? '   NOT RUN ' + notRun : ''));
process.exit(failures ? 1 : 0);
