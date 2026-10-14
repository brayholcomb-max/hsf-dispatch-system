/* REFERRED BY <KID> — THE STICKER, AND THE BLOCK (owner, 10/8)

   "Referrals will ALWAYS go to the kids that get them. There needs to be some sticker. We can't forget
   that." A customer one of the kids referred carries a REFERRED BY <NAME> sticker wherever the order
   appears: the ORDERS row, the order sheet, the day's stop, a TODAY card. When the referrer is not
   driving that day APPROVE & SEND is replaced by the one thing that can unblock it, DELIVER WITHOUT
   <NAME>, which asks for a reason.

     node tests/browser/referral-sticker.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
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
const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DATE] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 8123, count: 1 });
let phoneSeq = 0;
const phone = () => '(555) 6' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;
const REFERRER_NAME = 'Quinn Refsticker' + tail, OTHER_NAME = 'Pat Refother' + tail;

async function driver(display, response) {
  const d = await api('/api/operator/drivers', { body: { display_name: display, phone: phone(), training_status: 'READY', driver_tier: 1 } });
  const id = d.data && d.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 8, evidence_note: 'Sticker UI fixture.' } });
  await api('/api/operator/availability', { body: { date: DATE, driver_id: id, response, requested_start: '08:00', estimated_end: '17:00' } });
  return id;
}
const REFERRER = await driver(REFERRER_NAME, 'YES');
const OTHER = await driver(OTHER_NAME, 'YES');
const ids = [];
for (const label of ['Plain', 'Referred', 'Third']) {
  const r = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'refui-' + stamp + '-' + label,
    customer_name: 'ZZ RefUI ' + label + ' ' + tail, phone: phone(), address: label + ' Sticker Way, Cumming', service: 'STACKED',
    requested_date: DATE, planned_date: DATE, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ids.push(r.data && r.data.order_id);
}
const RID = ids[1];
await api('/api/operator/orders/' + RID, { method: 'PATCH', body: { preferred_driver_id: REFERRER } });
/* A referral whose referrer has not said yes for a day this week: the TODAY card. */
const near = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(Date.now() + 2 * 86400000));
const AWAY_NAME = 'Sam Refaway' + tail;
const away = await api('/api/operator/drivers', { body: { display_name: AWAY_NAME, phone: phone(), training_status: 'READY', driver_tier: 1 } });
const nearOrder = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'refui-near-' + stamp,
  customer_name: 'ZZ RefUI Near ' + tail, phone: phone(), address: 'Near Sticker Way, Cumming', service: 'STACKED',
  requested_date: near, planned_date: near, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
await api('/api/operator/orders/' + nearOrder.data.order_id, { method: 'PATCH', body: { preferred_driver_id: away.data.driver_id } });
ok('a three-order day with one referred order was set up', !!REFERRER && !!OTHER && ids.every(Boolean), { REFERRER, OTHER, ids });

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
const stickerIn = (rootSel) => js(`(function(){ var r = document.querySelector(${JSON.stringify(rootSel)}); var s = r && r.querySelector('.ref-sticker');
  if (!s) return null; var b = s.getBoundingClientRect(); return { text: s.textContent, fontPx: parseFloat(getComputedStyle(s).fontSize), right: Math.round(b.right), w: window.innerWidth }; })()`);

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

async function openDay(date) {
  const tab = await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]');
    if (s) { s.click(); return 'OK'; }
    var home = document.querySelector('.tab[data-screen="today"]');
    if (!home) return 'NO_TAB';
    home.click(); return 'WENT_HOME'; })()`);
  if (tab === 'WENT_HOME') {
    await wait(2600);
    const second = await chrome.eval(`(function(){
      var s = document.querySelector('[data-act="stage-go"]');
      if (!s) return 'NO_STAGE_CARD';
      s.click(); return 'OK'; })()`);
    if (second !== 'OK') return second;
  } else if (tab !== 'OK') return tab;
  await waitFor(`document.getElementById('routeDate')`, 10000);
  const set = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE';
    d.value = ${JSON.stringify(date)};
    d.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  if (set !== 'OK') return set;
  return (await waitFor(`document.querySelector('#wsPlan [data-act="open-review"]')`, 40000)) ? 'OK' : 'NO_PLAN_ON_WORKSPACE';
}

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'orders', routeDate: ${JSON.stringify(DATE)} })); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle'); if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Sticker ' + Date.now();
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){ r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app opens', entry === 'UNLOCKED', { entry });

  console.log('\n== the ORDERS row ==');
  await click('#tabs [data-screen="orders"]');
  ok('the referred order is on ORDERS', await waitFor(`document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(RID)}]')`, 30000));
  const WANT = 'Referred by Quinn';
  ok('it carries the sticker with the first name', await waitFor(`(function(){ var b = document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(RID)}]'); var row = b && b.closest('.rowcard'); return row && row.querySelector('.ref-sticker') && row.querySelector('.ref-sticker').textContent === ${JSON.stringify(WANT)}; })()`, 15000));
  ok('an order nobody referred has none', await js(`(function(){ var b = document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(ids[0])}]'); var row = b && b.closest('.rowcard'); return !!row && !row.querySelector('.ref-sticker'); })()`));
  const rowSticker = await js(`(function(){ var b = document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(RID)}]'); var s = b.closest('.rowcard').querySelector('.ref-sticker'); var cs = getComputedStyle(s);
    return { fontPx: parseFloat(cs.fontSize), rem: parseFloat(getComputedStyle(document.documentElement).fontSize), bg: cs.backgroundColor, color: cs.color, border: cs.borderTopColor, transform: cs.textTransform, weight: cs.fontWeight }; })()`);
  ok('  readable (at least 12px), quiet: no purple, no fill, no capitals', rowSticker.fontPx >= 12 && rowSticker.bg === 'rgba(0, 0, 0, 0)' && rowSticker.transform === 'none' && Number(rowSticker.weight) < 700 && !/109, 40, 217|76, 29, 149/.test(rowSticker.bg + rowSticker.border + rowSticker.color), rowSticker);

  console.log('\n== the order sheet ==');
  await click('[data-act="order-edit"][data-id="' + RID + '"]');
  ok('the sheet opens with the sticker at the top', await waitFor(`document.querySelector('#opSheet .ref-banner .ref-sticker')`, 15000));
  ok('  and the field is labelled for what it does', await js(`document.getElementById('opSheet').textContent.indexOf('Referred by / goes with (driver)') !== -1`));
  await click('#opSheet [data-sheet-cancel]');

  console.log('\n== the day: the stop, with the referrer driving ==');
  eq('the day opens with a plan', await openDay(DATE), 'OK');
  await click('#wsPlan [data-act="open-review"]');
  ok('REVIEW opens with the route', await waitFor(`document.querySelector('#reviewRoutes .ev--stop[data-stop=${JSON.stringify(RID)}]')`, 40000));
  ok('the referred stop carries the sticker', await waitFor(`document.querySelector('#reviewRoutes .ev--stop[data-stop=${JSON.stringify(RID)}] .ref-sticker')`, 15000));
  ok('  and it rides with the referrer', await js(`(function(){ var st = document.querySelector('#reviewRoutes .ev--stop[data-stop=${JSON.stringify(RID)}]'); var route = st && st.closest('.route'); return !!route && route.getAttribute('data-route') === ${JSON.stringify(REFERRER)}; })()`));
  ok('  APPROVE & SEND is offered', await js(`!!document.querySelector('[data-act="approve-all"]')`));
  eq('nothing scrolls sideways', (await overflow()) <= 1, true);

  console.log('\n== the referrer withdraws: the day is blocked ==');
  await api('/api/operator/availability', { body: { date: DATE, driver_id: REFERRER, response: 'NO', requested_start: '08:00', estimated_end: '17:00' } });
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await unlock();
  eq('the day reopens', await openDay(DATE), 'OK');
  await click('#wsPlan [data-act="open-review"]');
  /* The review train keeps APPROVE & SEND on the screen, demoted (one primary action is styling): blocked, quiet,
     under the list of what to fix, and the one primary FIX is DELIVER WITHOUT. */
  ok('REVIEW says what is wrong and offers DELIVER WITHOUT instead of a primary APPROVE & SEND', await waitFor(`document.querySelector('[data-act="ref-override"]') && (function(){ var a = document.querySelector('[data-act="approve-all"]'); return !a || (a.classList.contains('planbtn--blocked') && !a.classList.contains('btn--primary')); })()`, 40000));
  const barText = await js(`((document.querySelector('[data-act="ref-override"]') || { parentElement: document.body }).parentElement.textContent || '').replace(/\\s+/g, ' ')`);
  ok('  naming the customer and the referrer', barText.indexOf('ZZ RefUI Referred') !== -1 && barText.indexOf('Quinn') !== -1 && /does not put the delivery with Quinn/.test(barText) && /driving/.test(barText), barText);
  eq('  the button names him', await js(`document.querySelector('[data-act="ref-override"]').textContent`), 'DELIVER WITHOUT QUINN');
  await chrome.screenshot('referral-sticker-blocked-390');
  await chrome.setViewport(320, 640);
  await wait(500);
  eq('nothing scrolls sideways at 320', (await overflow()) <= 1, true);
  await chrome.screenshot('referral-sticker-blocked-320');
  await chrome.setViewport(390, 844);

  console.log('\n== DELIVER WITHOUT asks for a reason ==');
  await click('[data-act="ref-override"]');
  ok('a sheet asks why, with words already in it', await waitFor(`document.getElementById('ref_why') && /Deliver without Quinn/.test(document.getElementById('ref_why').value)`, 10000));
  await js(`(function(){ var i = document.getElementById('ref_why'); i.value = ''; i.dispatchEvent(new Event('input')); return 1; })()`);
  await click('#opSheet [data-sheet-ok]');
  ok('an empty reason is refused', await waitFor(`document.querySelector('#opSheet [data-sheet-err]') && !document.querySelector('#opSheet [data-sheet-err]').hidden`, 10000));
  await js(`(function(){ var i = document.getElementById('ref_why'); i.value = 'Quinn is at camp, customer agreed to another driver'; return 1; })()`);
  await click('#opSheet [data-sheet-ok]');
  ok('with a reason the day can be sent again', await waitFor(`document.querySelector('[data-act="approve-all"]') && !document.querySelector('[data-act="ref-override"]') && !document.querySelector('[data-act="approve-all"].planbtn--blocked')`, 40000));
  const rec = (await api('/api/operator/referral-override?date=' + DATE)).data;
  ok('  and the reason was recorded', rec && rec.overrides && rec.overrides[RID] && /at camp/.test(rec.overrides[RID].reason), rec);

  console.log('\n== a TODAY card about a referred order carries the sticker ==');
  await js(`(function(){ localStorage.setItem('hsfOperatorUi_v1', JSON.stringify({ screen: 'today' })); return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await unlock();
  /* In the review train the focus day's cards fold under the day card ("N more for this day"); a day further out
     keeps its card on the list. Either way it is one card, with the sticker and one action. */
  ok('the card for a referrer who is not driving appears, with the sticker and one action',
    await waitFor(`(function(){ var cs = [].slice.call(document.querySelectorAll('#main .exc')).filter(function (c) { return c.textContent.indexOf('Refaway') !== -1 || c.textContent.indexOf('Referred by Sam') !== -1 && /not driving|isn.t driving/.test(c.textContent); });
      return cs.length === 1 && cs[0].querySelector('.ref-sticker') && cs[0].querySelectorAll('button:not([data-act^="task-"])').length === 1 && cs[0].textContent.indexOf('Referred by Sam') !== -1; })()`, 40000));
  ok('and the day card itself, when the referral is what blocks the day, carries the sticker on its head',
    await js(`(function(){ var c = document.querySelector('.card--cycle'); if (!c) return true; var h = c.querySelector('.cycle-head');
      return !/NOT DRIVING/i.test(h ? h.textContent : '') || !!c.querySelector('.ref-line .ref-sticker'); })()`));
  eq('nothing scrolls sideways on TODAY', (await overflow()) <= 1, true);
  await chrome.screenshot('referral-sticker-today-390');

} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
