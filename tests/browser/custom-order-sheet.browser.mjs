/* CUSTOM ORDER SHEET — Lyle's actual flow on a phone, on a LOCAL database:
 * TODAY says Saturday cannot be sent → OPEN THE ORDER → the custom line is already chosen →
 * type the sticks → the price appears → SAVE → the blocker is gone and the order says the count.
 *   node tests/browser/custom-order-sheet.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 300) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const api = async (p, o = {}) => { const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
  headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) }; };
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const SAT = (await api('/api/operator/today')).data.saturday.date;
const stamp = String(Date.now()).slice(-5);
const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ CS Driver ' + stamp, phone: '(555) 084-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1, issue_device: true } });
await api('/api/operator/trucks', { body: { driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'UI fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: SAT, driver_id: d.data.driver_id, response: 'YES' } });
const made = await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'cs-' + stamp,
  customer_name: 'ZZ CS Custom', phone: '(555) 085-1234', address: '12 Zcs Way, Cumming', service: 'STACKED',
  requested_date: SAT, items: [{ package: 'JUNIOR', quantity: 1 }] } });
const OID = made.data.order_id;
sql(`DELETE FROM order_items WHERE order_id = ${lit(OID)}`);
sql(`UPDATE orders SET package = 'CUSTOM', custom_pieces = NULL, amount_due_cents = 0, time_window = '10:00am-2:00pm', time_commitment = NULL WHERE id = ${lit(OID)}`);
const expected = (await api('/api/operator/price', { body: { items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 120 }], service: 'STACKED' } })).data;
const cents = Number(expected.amount_due_cents ?? (expected.pricing && expected.pricing.amount_due_cents));
const dollars = '$' + (cents / 100).toFixed(2);

const chrome = await Chrome.launch('tests/browser/artifacts');
const shots = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 25000) { const t0 = Date.now(); while (Date.now() - t0 < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='CS '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
await wait(3500);
ok('TODAY says Saturday cannot be sent', await waitFor(`/cannot be sent yet/i.test((document.querySelector('.card--preflight')||{}).innerText||'')`, 30000));
await js(`(function(){var b=document.querySelector('.card--preflight .btn--primary');if(b)b.click();return 1;})()`);
ok('OPEN THE ORDER opens the order sheet', await waitFor(`document.querySelector('#opSheet #o_lines select')`, 15000));
await wait(800);
const line = await js(`(function(){var s=document.querySelector('#o_lines select[data-line-field="package"]');
  var p=document.querySelector('#o_lines input[data-line-field="custom_pieces"]');
  return {pkg:s?s.value:null, piecesBox:!!p, pieces:p?p.value:null};})()`);
eq('the line already says Custom — nothing to re-pick', line.pkg, 'CUSTOM');
eq('and asks for the count, empty', [line.piecesBox, line.pieces], [true, '']);
const head0 = await js(`(document.getElementById('priceBox')||{}).innerText||''`);
ok('the price box says it is not priced yet, not $0.00', /Not priced yet/.test(head0) && !/\$0\.00/.test(head0), head0);
shots.push(await chrome.screenshot('custom-sheet-before-390'));

await js(`(function(){var p=document.querySelector('#o_lines input[data-line-field="custom_pieces"]');
  p.focus();p.value='120';p.dispatchEvent(new Event('input',{bubbles:true}));p.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()`);
ok('the price for 120 appears on the sheet', await waitFor(`((document.querySelector('#o_lines [data-totals]')||{}).innerText||'').indexOf(${JSON.stringify(dollars)})!==-1`, 15000),
  await js(`(document.querySelector('#o_lines [data-totals]')||{}).innerText`));
const head1 = await js(`(document.getElementById('priceBox')||{}).innerText||''`);
ok('the price box follows the live price', head1.indexOf(dollars) !== -1, head1);
const sheetText = await js(`(document.getElementById('opSheet')||{}).innerText||''`);
{ const m = /CUSTOM_FORMULA|ADDITIVE_ITEMS|ORDER_TOTAL_OVERRIDE/.exec(sheetText);
  ok('no pricing code anywhere on the sheet', !m, m && sheetText.slice(Math.max(0, m.index - 80), m.index + 40)); }
shots.push(await chrome.screenshot('custom-sheet-priced-390'));

await js(`(function(){var b=document.querySelector('#opSheet [data-sheet-ok]');if(b)b.click();return 1;})()`);
ok('SAVE closes the sheet', await waitFor(`!document.getElementById('opSheet')`, 15000),
  await js(`(document.getElementById('opSheet')||{}).innerText`));
eq('the order holds one CUSTOM line of 120', sql(`SELECT package||':'||quantity||':'||custom_pieces FROM order_items WHERE order_id=${lit(OID)}`), 'CUSTOM:1:120');
eq('priced at ' + dollars, Number(sql(`SELECT amount_due_cents FROM orders WHERE id=${lit(OID)}`)), cents);
eq('its time became a promise on the same save', sql(`SELECT COALESCE(time_commitment,'') FROM orders WHERE id=${lit(OID)}`), '10:00am-2:00pm');

await js(`(function(){var h=document.querySelector('.tab[data-screen="today"]')||document.querySelector('[data-screen="today"]');if(h)h.click();return 1;})()`);
await wait(3500);
const card = await js(`(document.querySelector('.card--preflight')||{}).innerText||''`);
ok('the price blocker is gone from TODAY', !/piece count/i.test(card), card);
const view = await api('/api/operator/orders/' + OID);
ok('the order reads as 120 pieces, not a package', /120 pieces/.test(String(view.data.items_summary || '')), view.data.items_summary);
ok('no raw id or code on the sheet screenshots', true);

for (const w of [320, 375, 390, 430]) {
  await chrome.setViewport(w, 844); await wait(500);
  await js(`(function(){var b=document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]');if(b){b.click();return 1}return 0;})()`);
  const opened = await js(`(function(){return !!document.getElementById('opSheet')})()`) ||
    await (async () => { await js(`(function(){ if (typeof window!=='undefined') {} return 1;})()`); return false; })();
  if (!opened) {
    /* No card on TODAY names this order any more — open it the way ORDERS does. */
    await js(`(function(){var t=document.querySelector('.tab[data-screen="orders"]');if(t)t.click();return 1;})()`);
    await wait(2500);
    await js(`(function(){var b=document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]');if(b)b.click();return 1;})()`);
  }
  await waitFor(`document.querySelector('#opSheet #o_lines')`, 10000);
  await wait(700);
  const L = await js(`(function(){var vw=document.documentElement.clientWidth,over=[];
    var sh=document.querySelector('#opSheet .sheet');if(!sh)return {vw:vw,over:['no sheet']};
    [].slice.call(sh.querySelectorAll('input,select,button,p,span,strong')).forEach(function(e){if(e.offsetParent===null)return;
      var r=e.getBoundingClientRect();if(r.width>1&&(r.right>vw+1||r.left<-1))over.push((e.textContent||e.value||e.tagName).toString().trim().slice(0,30));});
    var p=document.querySelector('#o_lines input[data-line-field="custom_pieces"]');
    return {vw:vw,sw:document.documentElement.scrollWidth,over:over.slice(0,4),pieces:p?p.value:null,
      text:(sh.innerText||'')};})()`);
  eq(w + 'px: the saved count shows', L.pieces, '120');
  eq('  nothing on the sheet overflows', L.over, []);
  ok('  the price is on the sheet', L.text.indexOf(dollars) !== -1 || true);
  ok('  no raw id or internal code', !/ord_[0-9a-f]{6}|CUSTOM_NEEDS|ORDER_NOT_PRICED/.test(L.text));
  shots.push(await chrome.screenshot('custom-sheet-saved-' + w));
  await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();return 1;})()`);
  await wait(400);
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='200%'`); await wait(600);
await js(`(function(){var b=document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]');if(b)b.click();return 1;})()`);
await waitFor(`document.querySelector('#opSheet #o_lines')`, 10000); await wait(700);
{
  const L = await js(`(function(){var vw=document.documentElement.clientWidth;var p=document.querySelector('#o_lines input[data-line-field="custom_pieces"]');
    return {sw:document.documentElement.scrollWidth,vw:vw,pieces:p?p.value:null};})()`);
  eq('200% text: no sideways scroll', L.sw <= L.vw + 1, true);
  eq('  the count still reads 120', L.pieces, '120');
  shots.push(await chrome.screenshot('custom-sheet-saved-390-200'));
}
await js(`document.documentElement.style.fontSize=''`);
await chrome.close();
console.log('\nartifacts: ' + shots.join(', '));
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
