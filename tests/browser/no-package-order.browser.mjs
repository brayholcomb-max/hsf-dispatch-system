/* NO PACKAGE CHOSEN, AT 390px (intake-no-package-1, 2026-10-12)
 *
 * A website order arrived with a date, a window and a payment preference and no package. On the phone:
 *   - TODAY carries ONE card, "Raymond's order has no package. Ask what he wants.", with the ready text and
 *     TEXT / COPY TEXT / OPEN THIS ORDER, readable and not scrolling sideways;
 *   - ORDERS draws the order as NO PACKAGE CHOSEN, with no thank-you button;
 *   - the order sheet opens with the NO PACKAGE CHOSEN banner;
 *   - after the ordinary order edit gives it a package, the card and the pill are gone and the normal
 *     acknowledgment is owed.
 *
 *     node tests/browser/no-package-order.browser.mjs */

import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200 || !DB) {
  console.log('\nNOT RUN - no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9583, count: 1 });
let row = (1800 + (Number(stamp) % 1000)) * 10000 + 5500 + Number(stamp.slice(-3));
const NAME = 'Raymond Zzbrowser';
const bare = await api('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: 'zz-nopkgui-' + stamp,
  sheet_name: 'Orders', rows: [{ row_number: ++row, values: {
    'Submitted At': '2026-10-12 08:05:10', 'Status': 'New', 'Customer Name': NAME,
    'Phone': '(555) 014-' + String(3000 + (Number(stamp) % 900)), 'Delivery Address': '9' + stamp.slice(-2) + ' Zzbrowser Hollow Rd, Cumming 30040',
    'Preferred Date': DAY, 'Time Window': '08:00–18:00', 'Stacking': 'no',
    'Stack Location': 'Please fill up the fireplace storage bins; anything left over goes under the deck.',
    'Line Items': '', 'Subtotal': '', 'Discount': '', 'Total': '', 'Has Custom': '', 'Payment Pref': 'cash' } }] } });
const OID = bare.data && bare.data.results && bare.data.results[0] && bare.data.results[0].order_id;
ok('a website order with blank Line Items arrived', !!OID, bare.data);
/* Old enough that its complete twin is not coming (the app waits a few minutes for it). */
sql("UPDATE orders SET created_at = '" + new Date(Date.now() - 30 * 60000).toISOString() + "' WHERE id = '" + OID + "'");

const chrome = await Chrome.launch('tests/browser/artifacts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (expr) => chrome.eval(expr);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);
const overflow = () => js(`document.documentElement.scrollWidth - document.documentElement.clientWidth`);
async function unlock() {
  return chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) {
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('PIN'); }, 2200); });
    }
    return 'OPEN'; })()`);
}
const cardSel = `#needsBody .exc`;
const myCard = `(function(){ return [].slice.call(document.querySelectorAll(${JSON.stringify(cardSel)})).filter(function (c) { return c.textContent.indexOf('no package') !== -1 && c.textContent.indexOf('Raymond') !== -1; }); })()`;

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'today' })); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle'); if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'NoPkg ' + Date.now();
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){ r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app opens', entry === 'UNLOCKED', { entry });

  console.log('\n== TODAY: one card with the ready text ==');
  ok('the card appears', await waitFor(`${myCard}.length === 1`, 40000));
  /* operator-redesign-1: it is one of Other things, one card per page; open that page at this card. */
  await js(`(function(){ var b = document.querySelector('#main [data-act="today-more"]'); if (b) b.click(); return 1; })()`);
  await wait(400);
  for (let i = 0; i < 30; i++) {
    const here = await js(`(function(){ var c = ${myCard}[0]; return !!c && !c.classList.contains('today-off') && !c.closest('[hidden]'); })()`);
    if (here) break;
    await js(`(function(){ var n = document.querySelector('#todayMore [data-act="more-next"]'); if (n && !n.disabled) n.click(); return 1; })()`);
    await wait(400);
  }
  ok('  it is shown on its own page of Other things', await js(`(function(){ var c = ${myCard}[0]; return !!c && !c.classList.contains('today-off') && !c.closest('[hidden]'); })()`));
  const view = await js(`(function(){ var c = ${myCard}[0]; if (!c) return null;
    var q = c.querySelector('[data-no-package-text]'); var btns = [].slice.call(c.querySelectorAll('button'));
    return { text: c.textContent.replace(/\\s+/g, ' '), quote: q ? q.textContent : null,
      buttons: btns.map(function (b) { return { act: b.getAttribute('data-act'), label: b.textContent.trim(), h: Math.round(b.getBoundingClientRect().height), r: Math.round(b.getBoundingClientRect().right) }; }),
      quoteFont: q ? parseFloat(getComputedStyle(q).fontSize) : 0, w: window.innerWidth }; })()`);
  ok('  its line says what to do', view && view.text.indexOf('Raymond’s order has no package. Ask what he wants.') !== -1, view && view.text);
  ok('  the ready text is on the card, in the canonical salutation', view && /^Hi Mr\. Zzbrowser, this is /.test(view.quote || '') &&
     /came through without a package selected/.test(view.quote) && /specific size like a Junior/.test(view.quote), view && view.quote);
  ok('  no em dash, never "stacked"', view && !/—/.test(view.quote) && !/stack/i.test(view.quote));
  ok('  suggests Fill My Space (the note says bins) without setting it', view && /Fill My Space may be what they want/.test(view.text), view && view.text);
  ok('  TEXT, COPY TEXT and OPEN THIS ORDER, each tappable and inside the screen',
     view && ['nopkg-sms', 'nopkg-copy', 'order-edit'].every((a) => view.buttons.some((b) => b.act === a && b.h >= 32 && b.r <= view.w)), view && view.buttons);
  ok('  readable text (at least 14px)', view && view.quoteFont >= 14, view && view.quoteFont);
  eq('  nothing scrolls sideways', (await overflow()) <= 1, true);
  ok('  the plain thank-you card is NOT there', await js(`!document.querySelector('[data-act="msg-open"][data-id=${JSON.stringify(OID)}]')`));
  await chrome.screenshot('no-package-today-390');
  await click('[data-act="nopkg-copy"]');
  await wait(600);
  /* COPY TEXT now also records the question as asked (5.0H.120.8), and that toast follows the copy one. */
  ok('COPY TEXT answers (a toast, no crash)', await js(`document.body.textContent.indexOf('Copied') !== -1 || document.body.textContent.indexOf('Could not copy') !== -1 || document.body.textContent.indexOf('Recorded: asked') !== -1`));

  console.log('\n== ORDERS: not a normal order ==');
  await click('#tabs [data-screen="orders"]');
  ok('the order is on ORDERS', await waitFor(`document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]')`, 30000));
  const rowInfo = await js(`(function(){ var b = document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]'); var r = b && b.closest('.rowcard'); if (!r) return null;
    return { pill: !!r.querySelector('[data-no-package]'), pillText: (r.querySelector('[data-no-package]') || {}).textContent || '', ackNote: !!r.querySelector('[data-no-package-ack]'),
      ackButton: !!r.querySelector('[data-act="ack"]'), fontPx: r.querySelector('[data-no-package]') ? parseFloat(getComputedStyle(r.querySelector('[data-no-package]')).fontSize) : 0 }; })()`);
  ok('it carries the NO PACKAGE CHOSEN pill', rowInfo && rowInfo.pill && rowInfo.pillText === 'NO PACKAGE CHOSEN', rowInfo);
  ok('  readable (at least 11px)', rowInfo && rowInfo.fontPx >= 11, rowInfo);
  ok('  and offers no thank-you button, only the reason', rowInfo && rowInfo.ackNote && !rowInfo.ackButton, rowInfo);
  eq('  nothing scrolls sideways', (await overflow()) <= 1, true);
  await chrome.screenshot('no-package-orders-390');

  console.log('\n== the order sheet ==');
  await click('[data-act="order-edit"][data-id="' + OID + '"]');
  ok('the sheet opens with the NO PACKAGE CHOSEN banner', await waitFor(`document.querySelector('#opSheet [data-no-package-banner]')`, 15000));
  const banner = await js(`document.querySelector('#opSheet [data-no-package-banner]').textContent.replace(/\\s+/g, ' ')`);
  ok('  saying to ask, then pick the package or Custom', /NO PACKAGE CHOSEN/.test(banner) && /pick the package \(or Custom\)/.test(banner) && /Ask first: nothing has been set/.test(banner), banner);
  await chrome.screenshot('no-package-sheet-390');
  await click('#opSheet [data-sheet-cancel]');

  console.log('\n== the ordinary edit fixes it ==');
  const got = (await api('/api/operator/orders/' + OID)).data;
  const o = got.order;
  const fix = await api('/api/operator/orders/' + OID, { method: 'PATCH', body: {
    expected_revision: o.revision, items: [{ package: 'JUNIOR', quantity: 1 }],
    customer_name: o.customer_name, phone: o.phone, email: o.email || null, address: o.address,
    requested_date: o.requested_date, planned_date: o.planned_date || null, service: 'STACKED',
    time_window: o.time_commitment || o.time_window || null, time_commitment: o.time_commitment || o.time_window || null,
    expected_home: o.expected_home || null, placement_access: o.placement_access || null,
    review_status: o.review_status || null, payment_preference: o.payment_preference || null,
    preferred_driver_id: null, amount_override_cents: null, amount_override_reason: null,
    notes: o.notes || null, order_status: o.order_status || null } });
  eq('the edit is accepted', fix.status, 200);
  await js(`(function(){ localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'today' })); return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await unlock();
  ok('TODAY no longer carries the card', await waitFor(`document.querySelector('#needsBody') && ${myCard}.length === 0 && document.querySelector('#needsBody').textContent.length >= 0`, 40000));
  /* operator-redesign-1: the confirmation is a page of Orders to answer. */
  ok('  and the normal acknowledgment is now owed (on Orders to answer)', await waitFor(`!!document.querySelector('#todayBlocks [data-path="answer"]')`, 40000) &&
    await js(`window.__hsfOpenPath('answer', ${JSON.stringify(OID)})`) &&
    await waitFor(`(document.querySelector('#todayRunPg .run[data-run="answer"]')||{getAttribute:function(){return null;}}).getAttribute('data-order') === ${JSON.stringify(OID)}`, 20000));
  await click('#tabs [data-screen="orders"]');
  ok('ORDERS shows it as a normal order', await waitFor(`(function(){ var b = document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]'); var r = b && b.closest('.rowcard'); return !!r && !r.querySelector('[data-no-package]'); })()`, 30000));
  await chrome.screenshot('no-package-fixed-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
