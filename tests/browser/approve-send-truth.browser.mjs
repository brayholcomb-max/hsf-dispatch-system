/* APPROVE & SEND TRUTH, IN A REAL BROWSER (Q3, approve-send-truth-1, Operator 5.0H.107)
 *
 * The owner, Saturday 10/3: "all good" then a refusal; a refusal with no button; the old refusal
 * replayed after the fix; two success messages; SAVE AND REPLAN that did not visibly replan; and
 * nothing to say a plan's times had already passed. This drives every one of those in Chrome, and
 * reads the server after each step (the plan envelope), never only the screen.
 *
 *   Day M  a far delivery whose long-distance price is not settled (the 10/3 case):
 *          blocked before the tap (2) · the tap refused with the same blocker (3) · FIX PRICE opens
 *          the long-distance fee sheet (4) · fixed (5) · READY, and the refusal never returns after
 *          a tab change, a refresh or a reopened app (7) · the retry sends (6) · one success (9) ·
 *          SENT with version, time and driver (10) · and after reopening (8).
 *   Day P  the plan's own day at 11:00 AM with an 8:00 AM plan (test clock): flagged (14), PLAN FROM
 *          NOW, then it sends (15).
 *   Day R  two drivers: SAVE & RE-PLAN with nothing changed says "No change to the plan" (13); USE ALL
 *          COMMITTED changes the plan and says "Replanned at … · plan N" (12), still there on refresh.
 *   Phone sizes: the blocker and its FIX at 390, 320 and 320 with 200% text (16); the send and the
 *          FIX are never under the tab bar (17).
 *
 * Screenshots for the design review go to Q3_SHOTS (default tests/browser/artifacts).
 *
 *   node tests/browser/approve-send-truth.browser.mjs        (API=http://127.0.0.1:8788)
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.Q3_SHOTS || 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const note = (l, x) => console.log('NOTE ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 900) : ''));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(API)) {
  console.log('\nNOT RUN — local dev server only'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

/* ---------------------------------------------------------------- fixtures */
const stamp = String(Date.now()).slice(-6);
let seq = 0;
const phone = () => '(555) 01' + String((++seq) % 10) + '-' + String(5000 + Number(stamp.slice(-3)) + seq).slice(-4);
const [DAY_M, DAY_P, DAY_R, DAY_X] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 7319, count: 4 });
const ROAD_60 = { 'X-HSF-Test-Road-Minutes': '60', 'X-HSF-Test-Road-Miles': '45' };
async function driver(day, tag) {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ ASB ' + tag + ' Driver ' + stamp,
    phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data && d.data.driver_id;
  const t = await giveTruck(call, id, { capacity_juniors: 8 });
  const y = await call('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00' } });
  return { id, ok: !!id && t && t.status === 200 && y.status === 200 };
}
const order = (day, tag, name, address) => call('/api/operator/orders', { body: { source_type: 'MANUAL',
  submission_id: 'asb-' + tag + name + stamp, customer_name: 'ZZ ASB ' + tag + ' ' + name + ' ' + stamp, phone: phone(),
  address, service: 'STACKED', requested_date: day, items: [{ package: 'JUNIOR', quantity: 1 }] } }).then((r) => r.data && r.data.order_id);
/* 11:00 AM in Georgia on a date, as an instant. */
const elevenOn = (date) => {
  const h = Number(new Date(date + 'T12:00:00Z').toLocaleString('en-US', { timeZone: 'America/New_York', hour12: false, hour: '2-digit' }));
  return date + 'T' + String(11 + (12 - h)).padStart(2, '0') + ':00:00Z';
};

const M = { drv: await driver(DAY_M, 'M') };
M.far = await order(DAY_M, 'M', 'Far', '400 Far Ridge Rd M, Blairsville, GA 30512');
M.near = await order(DAY_M, 'M', 'Near', '12 Barn Lane M, Ball Ground, GA 30107');
M.q = await call('/api/operator/distance', { body: { order_id: M.far }, headers: ROAD_60 });
const P = { drv: await driver(DAY_P, 'P') };
P.o = await order(DAY_P, 'P', 'Near', '12 Barn Lane P, Ball Ground, GA 30107');
P.now = elevenOn(DAY_P);
const R = { a: await driver(DAY_R, 'RA'), b: await driver(DAY_R, 'RB') };
R.o1 = await order(DAY_R, 'R', 'One', '12 Barn Lane R1, Ball Ground, GA 30107');
R.o2 = await order(DAY_R, 'R', 'Two', '14 Barn Lane R2, Ball Ground, GA 30107');
/* Day X: two things to fix at once, a far delivery waiting on its price and a fill-my-space order with
   no planning count (no price yet), so the list and "See all 2" can be seen and judged. */
const X = { drv: await driver(DAY_X, 'X') };
X.far = await order(DAY_X, 'X', 'Far', '400 Far Ridge Rd X, Blairsville, GA 30512');
X.q = await call('/api/operator/distance', { body: { order_id: X.far }, headers: ROAD_60 });
X.custom = await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'asb-Xcustom' + stamp,
  customer_name: 'ZZ ASB X Fill ' + stamp, phone: phone(), address: '16 Barn Lane X, Ball Ground, GA 30107', service: 'STACKED',
  requested_date: DAY_X, items: [{ package: 'CUSTOM', quantity: 1 }] } }).then((r) => r.data && r.data.order_id);
ok('fixtures: three empty Saturdays, ready drivers, a far delivery waiting on its price',
   M.drv.ok && P.drv.ok && R.a.ok && R.b.ok && !!M.far && !!M.near && !!P.o && !!R.o1 && !!R.o2 &&
   M.q.status === 200 && M.q.data && M.q.data.state === 'AWAITING_DISTANCE_FEE_APPROVAL', { M, P, R });
const plan = async (date, headers = {}) => (await call('/api/operator/plan?date=' + date, { headers })).data || {};

/* ---------------------------------------------------------------- browser */
mkdirSync(SHOTS, { recursive: true });
const chrome = await Chrome.launch(SHOTS);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true;
    await wait(250);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);
const text = (sel) => js(`(function(){var n=document.querySelector(${JSON.stringify(sel)});return n?(n.textContent||'').replace(/\\s+/g,' ').trim():null;})()`);
const taps = {};
let flow = 'setup';
const tap = async (sel) => { taps[flow] = (taps[flow] || 0) + 1; return click(sel); };

async function openApp(testNow = null) {
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 'PIN';}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Q3 send truth '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();return 'ENROLL';}
    return 'OPEN';})()`);
  await wait(3200);
  /* THE INSTRUMENTS: every approval the page sends and its answer; every distinct thing the owner
     was told about it (toast, status line, the bar's head); and, for Day P only, the test clock on
     every request the page makes (honoured only by a local server with HSF_TEST_CONTROLS). */
  await js(`(function(){
    window.__ast = window.__ast || { posts: [], timeline: [] };
    window.__testNow = ${JSON.stringify(testNow)};
    if (window.__astWrapped) return 1;
    window.__astWrapped = 1;
    var f0 = window.fetch;
    window.fetch = function (url, opt) {
      opt = opt || {};
      if (window.__testNow && /\\/api\\//.test(String(url))) {
        var h = Object.assign({}, opt.headers || {}); h['X-HSF-Test-Now'] = window.__testNow; opt = Object.assign({}, opt, { headers: h });
      }
      var isApprove = /\\/api\\/operator\\/plan(\\?|$)/.test(String(url)) && opt.method === 'POST';
      var body = null; try { body = isApprove ? JSON.parse(opt.body) : null; } catch (e) {}
      var p = f0.call(this, url, opt);
      if (isApprove && body && body.action === 'APPROVE_ALL') {
        p.then(function (res) { return res.clone().json().then(function (d) {
          window.__ast.posts.push({ key: body.idempotency_key, date: body.date, status: res.status,
            refusal: d && d.error ? d.error.refusal : null, blockers: d && d.error && d.error.blockers ? d.error.blockers.map(function (b) { return b.code; }) : null,
            version: d && d.plan_version || null });
        }); }).catch(function () {});
      }
      return p;
    };
    var last = '';
    function snap() {
      var t = document.getElementById('toast');
      var as = document.getElementById('approveState');
      var rb = document.getElementById('reviewBar');
      var head = rb && rb.querySelector('[data-send-head]');
      var s = { toast: t && !t.hidden ? t.textContent : '', status: as && !as.hidden ? as.textContent : '',
        head: head ? head.textContent : '', state: rb ? (rb.getAttribute('data-send-state') || '') : '' };
      var k = JSON.stringify(s);
      if (k !== last) { last = k; s.at = Date.now(); window.__ast.timeline.push(s); }
    }
    new MutationObserver(snap).observe(document.body, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'class', 'data-send-state'] });
    return 1; })()`);
  return waitFor(`document.querySelector('.tab')`, 20000);
}
async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await js(`(function(){var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 1;})()`);
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await tap('[data-act="stage-go"]');
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  return waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`, 60000);
}
async function openReview() {
  await tap('[data-act="open-review"]');
  return waitFor(`document.querySelector('#reviewRoutes .route') && document.getElementById('reviewBar').getAttribute('data-send-state')`, 30000);
}
async function confirmSend(sel) {
  await js(`(function(){var c=document.getElementById('orderChecked');if(c&&!c.checked)c.click();return 1;})()`);
  await tap(sel || '#reviewBar [data-act="approve-all"]');
  const asked = await waitFor(`document.querySelector('[data-yes]')`, 10000);
  await tap('[data-yes]');
  return asked;
}
const barState = () => js(`(document.getElementById('reviewBar')||{getAttribute:function(){return null}}).getAttribute('data-send-state')`);
const posts = () => js(`JSON.stringify(window.__ast ? window.__ast.posts : [])`).then((s) => JSON.parse(s || '[]'));
const timeline = () => js(`JSON.stringify(window.__ast ? window.__ast.timeline : [])`).then((s) => JSON.parse(s || '[]'));

/* The geometry a phone owner lives with: is the thing to tap on screen, above the tab bar, not
   covered, at least 44px; how many primaries; any "all good" text. */
const geometry = (sel) => js(`(function(){
  var b = document.querySelector(${JSON.stringify(sel)});
  var tabs = document.querySelector('.tabs');
  var tabsTop = tabs && getComputedStyle(tabs).position === 'fixed' ? tabs.getBoundingClientRect().top : window.innerHeight;
  var vis = function (n) { if (!n) return false; if (n.closest('details:not([open])') && !n.closest('summary')) return false;
    var r = n.getBoundingClientRect(); return n.offsetParent !== null && r.width > 2 && r.height > 2; };
  var prim = [].slice.call(document.querySelectorAll('#main .btn--primary')).filter(vis).length;
  var main = document.getElementById('main');
  var out = { primaries: prim, allGood: /all good/i.test(main ? main.textContent : ''),
    sideways: document.documentElement.scrollWidth > window.innerWidth + 1, tabsTop: Math.round(tabsTop),
    rootFont: getComputedStyle(document.documentElement).fontSize, vw: window.innerWidth, vh: window.innerHeight,
    barTop: document.getElementById('reviewBar') ? Math.round(document.getElementById('reviewBar').getBoundingClientRect().top) : null };
  if (!b) return Object.assign(out, { found: false });
  var r = b.getBoundingClientRect();
  var top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return Object.assign(out, { found: true, text: b.textContent.trim(), top: Math.round(r.top), bottom: Math.round(r.bottom),
    height: Math.round(r.height), width: Math.round(r.width), inView: r.top >= 0 && r.bottom <= window.innerHeight,
    aboveTabs: r.bottom <= tabsTop + 0.5, uncovered: !!top && (top === b || b.contains(top)), primary: /btn--primary/.test(b.className) });
})()`);
const setText = async (pct) => { await js(`(function(){document.documentElement.style.fontSize=${JSON.stringify(pct === 200 ? '32px' : '')};window.dispatchEvent(new Event('resize'));return 1;})()`); await wait(500); };
const repaintReview = async () => { await click('[data-act="close-review"]'); await wait(400); await click('[data-act="open-review"]');
  await waitFor(`document.getElementById('reviewBar') && document.getElementById('reviewBar').getAttribute('data-send-state')`, 30000); await wait(400); };
const record = {};
const shot320 = async (name) => { await chrome.setViewport(320, 640); await wait(500);
  await js(`(function(){window.dispatchEvent(new Event('resize'));return 1;})()`); await wait(300);
  await chrome.screenshot(name); await chrome.setViewport(390, 844); await wait(400);
  await js(`(function(){window.dispatchEvent(new Event('resize'));return 1;})()`); await wait(200); };

await chrome.setViewport(390, 844);
ok('the Operator opens', await openApp());

/* ======================================================================== DAY M */
console.log('\n== 2/16/17: the blocker is on screen before the tap, with its FIX, at phone sizes ==');
flow = 'blocked → fixed → sent';
{
  ok('day M opens', await openDay(DAY_M));
  const ws = await js(`(function(){var n=document.querySelector('#wsPlan [data-send-state]');return n?{state:n.getAttribute('data-send-state'),text:n.textContent}:null;})()`);
  ok('the day itself says it cannot be sent yet: 1 THING TO FIX, naming the price', ws && ws.state === 'BLOCKED' &&
     /1 THING TO FIX/.test(ws.text) && /long-distance|outside the normal delivery area/i.test(ws.text), ws);
  await chrome.screenshot('ast-workspace-blocked-390');
  ok('review opens', await openReview());
  const st = await barState();
  eq('2: before any tap the send bar says BLOCKED', st, 'BLOCKED');
  eq('  its head says how many', await text('#reviewBar [data-send-head]'), '1 THING TO FIX');
  ok('  the bar names the far customer and the price in a few words', /^ZZ ASB M Far \d+: long-distance price not settled$/.test(await text('#reviewBar [data-send-first]') || ''),
     await text('#reviewBar'));
  const g = await geometry('#reviewBar [data-send-fix]');
  ok('  FIX PRICE is the one primary action on the screen', g.found && g.primary && g.text === 'FIX PRICE' && g.primaries === 1, g);
  ok('  APPROVE & SEND stays, demoted (never removed), under the full list', await js(`(function(){var b=document.querySelector('#sendPanel [data-act="approve-all"]');return !!b && !/btn--primary/.test(b.className) && !document.querySelector('#reviewBar [data-act="approve-all"]');})()`));
  const list = await js(`(function(){var l=document.querySelector('#sendPanel [data-send-list]');return l?{head:l.querySelector('.sendlist-h').textContent,items:[].slice.call(l.querySelectorAll('[data-send-blocker]')).map(function(n){return {code:n.getAttribute('data-send-blocker'),what:n.querySelector('.sendfix-what').textContent,who:(n.querySelector('.sendfix-who')||{}).textContent||'',fix:(n.querySelector('[data-send-fix]')||{}).textContent||''};})}:null;})()`);
  ok('  the list at the top says what, who acts, and the FIX', list && list.items.length === 1 && list.items[0].code === 'LONG_DISTANCE_PRICE_REQUIRED' &&
     /ZZ ASB M Far .* is outside the normal delivery area/.test(list.items[0].what) && list.items[0].who === 'Who: You' && list.items[0].fix === 'FIX PRICE', list);
  ok('  nothing says "all good" while the server would refuse', g.allGood === false, g);
  ok('16/17 at 390: FIX PRICE is on screen, above the tab bar, uncovered, at least 44px, no sideways scroll',
     g.inView && g.aboveTabs && g.uncovered && g.height >= 44 && !g.sideways, g);
  await chrome.screenshot('ast-blocked-390');
  record.blocked390 = g;

  await chrome.setViewport(320, 640); await repaintReview();
  const g320 = await geometry('#reviewBar [data-send-fix]');
  ok('16/17 at 320: the same', g320.inView && g320.aboveTabs && g320.uncovered && g320.height >= 44 && !g320.sideways && g320.primaries === 1, g320);
  await chrome.screenshot('ast-blocked-320');
  record.blocked320 = g320;
  await setText(200); await repaintReview();
  const g200 = await geometry('#reviewBar [data-send-fix]');
  ok('16/17 at 320 with 200% text: still on screen, above the tabs, uncovered, 44px, no sideways scroll',
     g200.rootFont === '32px' && g200.inView && g200.aboveTabs && g200.uncovered && g200.height >= 44 && !g200.sideways, g200);
  ok('  and the fixed bar stays slim: under half the screen above the tabs', g200.barTop !== null && (g200.tabsTop - g200.barTop) <= g200.tabsTop / 2, g200);
  const head200 = await geometry('#reviewBar [data-send-head]');
  ok('  its head (how many things to fix) is not covered by the page header or the tab bar, at the top of the page',
     head200.found && head200.inView && head200.uncovered && head200.aboveTabs, head200);
  const tabs200 = await js(`(function(){var ls=[].slice.call(document.querySelectorAll('.tabs .tab-l')).map(function(n){return n.getBoundingClientRect();});
    var hit=false;for(var i=0;i<ls.length;i++)for(var j=i+1;j<ls.length;j++){var a=ls[i],b=ls[j];if(a.left<b.right-1&&b.left<a.right-1&&a.top<b.bottom-1&&b.top<a.bottom-1)hit=true;}
    var bar=document.getElementById('reviewBar').getBoundingClientRect(), t=document.querySelector('.tabs').getBoundingClientRect();
    return {labels:ls.length, overlap:hit, barBottom:Math.round(bar.bottom), tabsTop:Math.round(t.top)};})()`);
  ok('  the tab labels do not overlap each other, and the send bar ends where the tab bar begins', tabs200 && tabs200.labels === 4 &&
     !tabs200.overlap && tabs200.barBottom <= tabs200.tabsTop + 1, tabs200);
  ok('  the full sentence is still on the page, in the list at the top', /outside the normal delivery area/.test(await text('#sendPanel') || ''));
  await chrome.screenshot('ast-blocked-320-200pct');
  record.blocked320x200 = g200;
  await setText(100);
  await chrome.setViewport(390, 844); await repaintReview();
}

console.log('\n== 3/11: the demoted send is refused with the same blocker; NOT SENT, never SENT ==');
{
  ok('the demoted APPROVE & SEND asks once', await confirmSend('#sendPanel [data-act="approve-all"]'));
  ok('the bar settles on NOT SENT', await waitFor(`document.getElementById('reviewBar').getAttribute('data-send-state') === 'NOT_SENT'`, 60000), await text('#reviewBar'));
  const p = (await posts()).filter((x) => x.date === DAY_M);
  ok('3: the server refused it: 400, PREFLIGHT_FAILED, with the long-distance blocker',
     p.length === 1 && p[0].status === 400 && p[0].refusal === 'PREFLIGHT_FAILED' && (p[0].blockers || []).includes('LONG_DISTANCE_PRICE_REQUIRED'), p);
  eq('  the head says NOT SENT and how many', await text('#reviewBar [data-send-head]'), 'NOT SENT · 1 THING TO FIX');
  ok('  FIX PRICE is still beside it', (await text('#reviewBar [data-send-fix]')) === 'FIX PRICE');
  const env = await plan(DAY_M);
  ok('11: the server agrees it did not send: NOT_SENT, not approved', env.send_outcome && env.send_outcome.state === 'NOT_SENT' && env.day_approved === false, env.send_outcome);
  ok('  and nowhere on screen says Sent', !/Sent —|SENT\b(?! ·)/.test((await js(`document.getElementById('main').textContent`)).replace(/NOT SENT/g, '')));
  await chrome.screenshot('ast-not-sent-390');
  await shot320('ast-not-sent-320');
}

console.log('\n== 4/5: FIX PRICE opens the long-distance fee sheet; recording it brings the day back READY ==');
{
  ok('4: FIX PRICE opens the long-distance price sheet for that order', await tap('#reviewBar [data-send-fix]') &&
     await waitFor(`document.getElementById('dq_answer') && document.querySelector('[data-sheet-ok]')`, 20000));
  ok('  the sheet is about the far customer', /ZZ ASB M Far/.test(await text('#opSheet') || ''), await text('#opSheet'));
  await chrome.screenshot('ast-fix-sheet-390');
  await tap('[data-sheet-ok]');
  ok('5: the sheet closes and the same day is read again: READY TO SEND',
     await waitFor(`!document.getElementById('opSheet') && document.getElementById('reviewBar') && document.getElementById('reviewBar').getAttribute('data-send-state') === 'READY'`, 30000),
     await text('#reviewBar'));
  eq('  the server has the price settled', ((await call('/api/operator/orders/' + M.far)).data.order || {}).distance_state, 'FEE_ACCEPTED');
  const g = await geometry('#reviewBar [data-act="approve-all"]');
  ok('  APPROVE & SEND is now the one primary, on screen above the tabs', g.found && g.primary && g.primaries === 1 && g.inView && g.aboveTabs && g.uncovered, g);
  eq('  the head is the quiet READY TO SEND', await text('#reviewBar [data-send-head]'), 'READY TO SEND');
  await chrome.screenshot('ast-post-fix-ready-390');
  await shot320('ast-post-fix-ready-320');
}

console.log('\n== 7: the fixed refusal never comes back: tab change, refresh, reopened app ==');
{
  const notSentAnywhere = async () => /NOT SENT|THING TO FIX/.test(await js(`document.getElementById('main').textContent`));
  await js(`(function(){var h=document.querySelector('.tab[data-screen="orders"]');if(h)h.click();return 1;})()`);
  await wait(1200);
  ok('after a tab change and back, the day is READY', await openDay(DAY_M) && await openReview() && (await barState()) === 'READY', await text('#reviewBar'));
  ok('  and says nothing about the old refusal', !(await notSentAnywhere()));
  await click('[data-act="close-review"]'); await wait(400);
  await click('#reload');
  await waitFor(`document.querySelector('#wsPlan [data-send-state]')`, 30000); await wait(800);
  ok('after Refresh the day says READY TO SEND', (await js(`(document.querySelector('#wsPlan [data-send-state]')||{getAttribute:function(){return null}}).getAttribute('data-send-state')`)) === 'READY');
  ok('reopened app (a phone that closed the PWA)', await openApp());
  ok('  the day is READY there too', await openDay(DAY_M) && await openReview() && (await barState()) === 'READY', await text('#reviewBar'));
  ok('  and the old refusal is nowhere', !(await notSentAnywhere()));
}

console.log('\n== 6/9/10: the retry sends; one success; SENT with version, time and driver ==');
{
  await js(`window.__ast.timeline = []`);
  ok('APPROVE & SEND asks once', await confirmSend());
  ok('6: the day is sent', await waitFor(`document.getElementById('reviewBar').getAttribute('data-send-state') === 'SENT'`, 60000), await text('#reviewBar'));
  await wait(3000);
  const p = (await posts()).filter((x) => x.date === DAY_M);
  const last = p[p.length - 1] || {};
  ok('  the retry was the next attempt of the refused key (:1, kept on the phone) and the server sent version 1',
     /:r2:1$/.test(last.key || '') && last.status === 200 && last.version === 1, p);
  const tl = await timeline();
  const shown = [];
  for (const s of tl) {
    if (s.toast && /sent|approved|version/i.test(s.toast)) shown.push('toast: ' + s.toast);
    if (s.status && /approved|sent|version/i.test(s.status)) shown.push('status: ' + s.status);
    if (s.state === 'SENT') shown.push('bar: ' + s.head);
  }
  const distinct = shown.filter((x, i) => shown.indexOf(x) === i);
  eq('9: exactly one success indication, and it stays (no toast, no interim line, no revert)', distinct, ['bar: Sent — the drivers have version 1.']);
  ok('  it never went back to READY or SENDING after SENT', (() => { const i = tl.findIndex((s) => s.state === 'SENT'); return i >= 0 && tl.slice(i).every((s) => !s.state || s.state === 'SENT'); })(), tl.map((s) => s.state));
  const line = await text('#reviewBar [data-sent-line]');
  ok('10: SENT says when and to whom', /^Sent at \d{1,2}:\d{2} (AM|PM) to [A-Z]{2,4}\.$/.test(line || '') || /^Sent at \d{1,2}:\d{2} (AM|PM)( on [^.]+)? to [A-Z]{2,4}\.$/.test(line || ''), line);
  const env = await plan(DAY_M);
  ok('  and the server says the same: SENT, version 1, that driver', env.send_outcome && env.send_outcome.state === 'SENT' &&
     env.send_outcome.plan_version === 1 && (env.send_outcome.drivers || []).some((n) => /ZZ ASB M Driver/.test(n)), env.send_outcome);
  ok('  nothing on the review offers to send it again', (await js(`document.querySelectorAll('[data-act="approve-all"]').length`)) === 0);
  await chrome.screenshot('ast-sent-390');
  await chrome.setViewport(320, 640); await wait(600);
  await chrome.screenshot('ast-sent-320');
  await chrome.setViewport(390, 844); await wait(400);
  record.sentLine = line;
}

console.log('\n== 8: reopening preserves SENT (server truth) ==');
{
  const before = await text('#reviewBar');
  ok('reopened app', await openApp());
  await js(`(function(){try{Object.keys(localStorage).filter(function(k){return /^hsf\\.op\\.(approval|approveAttempt)\\./.test(k)}).forEach(function(k){localStorage.removeItem(k)})}catch(e){}return 1;})()`);
  ok('day M opens (with the phone\'s own approval records wiped: the answer must come from HSF)', await openDay(DAY_M));
  const ws = await text('#wsPlan .plan-sent');
  ok('the workspace says the drivers have version 1, with when and to whom', /The drivers have version 1\. Sent at .* to [A-Z]{2,4}\./.test(ws || ''), ws);
  ok('review opens', await openReview());
  eq('the bar says exactly what it said before', await text('#reviewBar'), before);
}
const tapsBlocked = taps[flow];

/* ======================================================================== DAY P */
console.log('\n== 14/15: a same-day plan with times already passed is flagged; PLAN FROM NOW; it sends ==');
flow = 'past time → plan from now → sent';
{
  ok('the app opens on the test clock (11:00 AM on day P, local server only)', await openApp(P.now));
  ok('day P opens', await openDay(DAY_P));
  ok('review opens', await openReview());
  eq('14: BLOCKED before the tap', await barState(), 'BLOCKED');
  const first = await text('#reviewBar [data-send-first]');
  ok('  the bar line: what the plan was made for and the clock, in a few words', /^Made for this morning\. It\u2019s 11:00 AM now\.$/.test(first || ''), first);
  eq('  the bar head names the problem, not "1 THING TO FIX"', await text('#reviewBar [data-send-head]'), 'The times on this plan have passed');
  const full = await text('#sendPanel [data-send-blocker="PAST_TIMES"] .sendfix-what');
  ok('  the list: the plan, its first time, the clock, and the exact fix in words', /^This plan was made for this morning \(the first time on it is 8:00 AM\)\. It\u2019s 11:00 AM now, so those times have passed\. Tap PLAN FROM NOW to make a new plan that starts now\.$/.test(full || ''), full);
  eq('  with PLAN FROM NOW as the one fix', await text('#reviewBar [data-send-fix]'), 'PLAN FROM NOW');
  await chrome.screenshot('ast-past-time-390');
  await shot320('ast-past-time-320');
  await tap('#reviewBar [data-send-fix]');
  ok('15: PLAN FROM NOW replans the day from 11:10 and it is READY', await waitFor(`document.getElementById('reviewBar').getAttribute('data-send-state') === 'READY'`, 60000), await text('#reviewBar'));
  const led = await text('[data-replan]');
  ok('  the review says it replanned, and from when', /^Replanned at \d{1,2}:\d{2} (AM|PM).* · plan \d+ · planned from 11:10 AM$/.test(led || ''), led);
  const env = await plan(DAY_P, { 'X-HSF-Test-Now': P.now });
  ok('  the server: the route starts at 11:10 AM and nothing is in the past', env.send_check && env.send_check.ready &&
     (env.plan.assignments || []).every((a) => a.starts_at_barn === '11:10 AM'), env.plan && env.plan.assignments.map((a) => a.starts_at_barn));
  await chrome.screenshot('ast-past-time-replanned-390');
  ok('APPROVE & SEND asks once', await confirmSend());
  ok('  and the day is sent', await waitFor(`document.getElementById('reviewBar').getAttribute('data-send-state') === 'SENT'`, 60000), await text('#reviewBar'));
  eq('  the server agrees', (await plan(DAY_P, { 'X-HSF-Test-Now': P.now })).send_outcome.state, 'SENT');
}
const tapsPast = taps[flow];

/* ======================================================================== DAY R */
console.log('\n== 12/13: SAVE AND REPLAN says what it did, and it stays ==');
flow = 'save and replan';
{
  ok('the app opens on the real clock', await openApp(null));
  ok('day R opens', await openDay(DAY_R));
  const crewOpen = async () => { await js(`(function(){var d=document.getElementById('crewCtl');if(d&&!d.open){d.open=true;}return !!d;})()`); await wait(200); };
  await crewOpen();
  ok('the crew control is on the day', await js(`!!document.querySelector('[data-act="crew-save"]')`));
  const n0 = (await plan(DAY_R)).plan_ledger;
  await tap('[data-act="crew-save"]');
  ok('13: SAVE & RE-PLAN with nothing changed answers "No change to the plan"', await waitFor(`/^No change to the plan · checked/.test((document.querySelector('#wsPlan [data-replan]')||{}).textContent||'')`, 60000),
     await text('#wsPlan [data-replan]'));
  const nc = await text('#wsPlan [data-replan]');
  ok('  with the same plan number', nc && n0 && nc.indexOf('plan ' + n0.number) !== -1, { nc, n0 });
  await js(`(function(){var n=document.querySelector('#wsPlan [data-replan]');if(n)n.scrollIntoView({block:'center'});return 1;})()`); await wait(300);
  await chrome.screenshot('ast-replan-nochange-390');
  await crewOpen();
  await tap('[data-act="crew-mode"][data-mode="USE_ALL"]');
  ok('12: USE ALL COMMITTED replans: "Replanned at … · plan N"', await waitFor(`/^Replanned at \\d{1,2}:\\d{2} (AM|PM) · plan \\d+/.test((document.querySelector('#wsPlan [data-replan]')||{}).textContent||'')`, 60000),
     await text('#wsPlan [data-replan]'));
  const ch = await text('#wsPlan [data-replan]');
  const env = await plan(DAY_R);
  ok('  the number is the server\'s new plan number', env.plan_ledger && env.plan_ledger.last_replan && env.plan_ledger.last_replan.changed === true &&
     ch.indexOf('plan ' + env.plan_ledger.number) !== -1 && env.plan_ledger.number === n0.number + 1, { ch, l: env.plan_ledger, n0 });
  ok('  and it really changed: both committed drivers now have work', (env.plan.assignments || []).length === 2, env.plan.assignments.map((a) => a.driver_id));
  await js(`(function(){var n=document.querySelector('#wsPlan [data-replan]');if(n)n.scrollIntoView({block:'center'});return 1;})()`); await wait(300);
  await chrome.screenshot('ast-replan-changed-390');
  await shot320('ast-replan-changed-320');
  await click('#reload');
  await wait(2500);
  eq('  after Refresh it still says so (durable, from the server)', await text('#wsPlan [data-replan]'), ch);
}
const tapsReplan = taps[flow];

/* ======================================================================== DAY X */
console.log('\n== 2 THINGS TO FIX: the next one in the bar, all of them at the top ==');
{
  ok('day X fixtures: a far delivery waiting on its price and an unsized fill-my-space order',
     X.drv.ok && !!X.far && !!X.custom && X.q.status === 200, X);
  ok('day X opens', await openDay(DAY_X));
  ok('review opens', await openReview());
  eq('the bar says 2 THINGS TO FIX', await text('#reviewBar [data-send-head]'), '2 THINGS TO FIX');
  ok('  with "See all 2"', (await text('#reviewBar [data-act="send-see-all"]')) === 'See all 2');
  const codes = await js(`[].slice.call(document.querySelectorAll('#sendPanel [data-send-blocker]')).map(function(n){return n.getAttribute('data-send-blocker')})`);
  ok('  the list names both, each with its own FIX', (codes || []).length === 2 &&
     (await js(`document.querySelectorAll('#sendPanel [data-send-blocker] [data-send-fix]').length`)) === 2, codes);
  const env = await plan(DAY_X);
  eq('  and they are exactly the server\'s blockers, in its order', codes, (env.send_check.blockers || []).map((b) => b.code));
  const g = await geometry('#reviewBar [data-send-fix]');
  ok('  one primary on screen, the bar\'s FIX', g.primaries === 1 && g.primary && g.inView && g.aboveTabs, g);
  await chrome.screenshot('ast-blocked-two-390');
  await shot320('ast-blocked-two-320');
}

chrome.close();
const summary = { taps: { blocked_fixed_sent: tapsBlocked, past_time_plan_from_now_sent: tapsPast, save_and_replan: tapsReplan },
  geometry: record, days: { DAY_M, DAY_P, DAY_R } };
note('taps per flow and geometry (for the design packet)', summary);
try { writeFileSync(join(SHOTS, 'ast-flow-measures.json'), JSON.stringify(summary, null, 2)); } catch { /* the packet reads the log */ }
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
