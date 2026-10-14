/* APPROVE & SEND: A REFUSAL SAYS WHY, AND THE NEXT TAP IS CHECKED AGAIN (send-proof, 2026-10-03)
 *
 * Two production changes from the Saturday 10/3 send-out were only syntax-checked and API-proven
 * overnight. This drives them through the real Operator screens in Chrome.
 *
 *   2229939  "approve: show every refusal reason and its fix, not just the headline"
 *            The owner saw "NOT approved: This plan cannot be approved as it stands" and nothing
 *            else. The server sends the reasons under payload.error.problems.
 *
 *   126280c  "approve: a refused approval is checked again on the next tap"
 *            The idempotency key was date + input hash, and the server replays whatever a key got
 *            the first time, so after one refusal every later tap replayed PREFLIGHT_FAILED even
 *            after the owner fixed the problem.
 *
 * THE REAL REFUSAL, THE REAL FIX. A far delivery whose long-distance price has not been settled is
 * exactly what stopped Saturday 10/3 (Rusty Mollingham's $50 fee). Its fix, the fee text and SAID YES on
 * TODAY (formerly PRICE THIS DELIVERY), does not change the day's input hash, so the plan, and therefore the approval key's base,
 * is the same before and after: the one case where replaying a key's first answer lies.
 *
 * Day A: refuse, fix through TODAY, tap again on the same open app.
 * Day B: refuse, fix, then the app is reopened (a PWA the phone closed while the owner texted the
 *        customer about the fee) before the next tap.
 *
 * Every assertion reads the server too (plan envelope, export API), never only the screen.
 *
 * Q3 (approve-send-truth-1, 5.0H.107) moved the contract this reads: the blocker is shown BEFORE the
 * tap (asserted now, it was a NOTE), a refusal is the send bar's NOT SENT with the blocker list and a
 * FIX button beside each reason (not "FIX:" text in #approveState), APPROVE & SEND stays demoted under
 * the list while blocked, and the success is one message (asserted now, it was defect A34).
 *
 *   node tests/browser/approve-refusal-retry.browser.mjs        (API=http://127.0.0.1:8788)
 */
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const note = (l, x) => console.log('NOTE ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : ''));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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
const phone = () => '(555) 02' + String((++seq) % 10) + '-' + String(4000 + Number(stamp.slice(-3)) + seq).slice(-4);
const [DAY_A, DAY_B] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6141, count: 2 });
/* The road, stated outright through the test control every long-distance suite uses: the local
   planner's synthetic matrix cannot produce a 60-minute drive, and the map is off locally. */
const ROAD_60 = { 'X-HSF-Test-Road-Minutes': '60', 'X-HSF-Test-Road-Miles': '45' };

async function buildDay(day, tag, { local = false } = {}) {
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ ARR ' + tag + ' Driver ' + stamp,
    phone: phone(), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = d.data && d.data.driver_id;
  const truck = await giveTruck(call, driverId, { capacity_juniors: 8 });
  const yes = await call('/api/operator/availability', { body: { date: day, driver_id: driverId, response: 'YES',
    requested_start: '08:00', estimated_end: '17:00' } });
  const mk = (name, address) => call('/api/operator/orders', { body: { source_type: 'MANUAL',
    submission_id: 'arr-' + tag + name.replace(/\W/g, '') + stamp, customer_name: 'ZZ ARR ' + tag + ' ' + name + ' ' + stamp,
    phone: phone(), address, service: 'STACKED', requested_date: day, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const far = await mk('Far', '400 Far Ridge Rd ' + tag + ', Blairsville, GA 30512');
  const farId = far.data && far.data.order_id;
  let nearId = null;
  if (local) { const near = await mk('Near', '12 Barn Lane ' + tag + ', Ball Ground, GA 30107'); nearId = near.data && near.data.order_id; }
  const q = await call('/api/operator/distance', { body: { order_id: farId }, headers: ROAD_60 });
  /* operator-release-b-3 (owner 2026-10-12): while a far order's CONFIRMATION is unsent, the confirmation carries the fee and the
     separate fee text is folded into it. This suite is about the SEPARATE fee text (TEXT <FIRST>), the path for an order confirmed
     before its drive was known, so the far order is confirmed by phone first (ALREADY HANDLED), as delivery-fee-texts does. */
  const ack = await call('/api/operator/messages-due', { body: { order_id: farId, type: 'ACK_SENT', action: 'ALREADY_HANDLED', channel: 'CALL',
    note: 'phoned the customer', idempotency_key: 'arr-ack-' + farId } });
  if (ack.status !== 200) console.log('   (could not mark ' + tag + ' far order confirmed: ' + JSON.stringify(ack.data).slice(0, 200) + ')');
  return { day, driverId, farId, nearId, farName: 'ZZ ARR ' + tag + ' Far ' + stamp,
    ok: !!driverId && truck && truck.status === 200 && yes.status === 200 && !!farId && (!local || !!nearId) &&
      q.status === 200 && q.data && q.data.state === 'AWAITING_DISTANCE_FEE_APPROVAL' };
}
const A = await buildDay(DAY_A, 'A', { local: true });
const B = await buildDay(DAY_B, 'B');
ok('two fixture Saturdays, each with a ready driver and a far delivery waiting on its long-distance price', A.ok && B.ok, { A, B });

const plan = async (date) => (await call('/api/operator/plan?date=' + date)).data || {};
const routesOn = async (date) => (((await call('/api/operator/export?entity=routes')).data || {}).rows || [])
  .filter((r) => r.route_date === date);
const commitCount = async () => {
  const c = (await call('/api/operator/export?entity=COUNTS')).data || {};
  return (c.counts || {}).plan_commits;
};
const order = async (id) => { const r = await call('/api/operator/orders/' + id); return (r.data && (r.data.order || r.data)) || {}; };

/* ---------------------------------------------------------------- browser */
const chrome = await Chrome.launch('tests/browser/artifacts');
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

async function openApp() {
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 'PIN';}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Send proof '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();return 'ENROLL';}
    return 'OPEN';})()`);
  await wait(3200);
  /* THE INSTRUMENTS. Every approval the page sends (its key and the answer), and every distinct
     thing the owner was shown about it: the toast, the status line, the review bar. */
  await js(`(function(){
    if (window.__arr) return 1;
    window.__arr = { posts: [], timeline: [] };
    var f0 = window.fetch;
    window.fetch = function (url, opt) {
      var isApprove = /\\/api\\/operator\\/plan(\\?|$)/.test(String(url)) && opt && opt.method === 'POST';
      var body = null; try { body = isApprove ? JSON.parse(opt.body) : null; } catch (e) {}
      var p = f0.apply(this, arguments);
      if (isApprove && body && body.action === 'APPROVE_ALL') {
        p.then(function (res) { return res.clone().json().then(function (d) {
          window.__arr.posts.push({ key: body.idempotency_key, date: body.date, status: res.status,
            replayed: !!(d && (d.replayed || (d.error && d.error.replayed))),
            message: d && d.error ? d.error.message : null, version: d && d.plan_version || null });
        }); }).catch(function () {});
      }
      return p;
    };
    var last = '';
    function snap() {
      var t = document.getElementById('toast');
      var as = document.getElementById('approveState');
      var rb = document.getElementById('reviewBar');
      var s = { toast: t && !t.hidden ? t.textContent : '',
        status: as && !as.hidden ? (as.className + '|' + as.textContent) : '',
        sentLine: rb && rb.querySelector('.rvbar-line.okline') ? rb.querySelector('.rvbar-line.okline').textContent : '' };
      var k = JSON.stringify(s);
      if (k !== last) { last = k; s.at = Date.now(); window.__arr.timeline.push(s); }
    }
    new MutationObserver(snap).observe(document.body, { subtree: true, childList: true, characterData: true,
      attributes: true, attributeFilter: ['hidden', 'class'] });
    return 1; })()`);
  return waitFor(`document.querySelector('.tab')`, 20000);
}
async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await js(`(function(){var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 1;})()`);
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  return waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`, 60000);
}
/* Q3 (5.0H.107): a blocked day keeps APPROVE & SEND, demoted, under the blocker list at the top of
   the review (#sendPanel); a ready day has it in the send bar. Either way it is on the review. */
async function openReview() {
  await click('[data-act="open-review"]');
  return waitFor(`document.querySelector('#reviewRoutes .route') && document.querySelector('#main [data-act="approve-all"]')`, 30000);
}
async function tapApproveAndConfirm() {
  await js(`(function(){var c=document.getElementById('orderChecked');if(c&&!c.checked)c.click();return 1;})()`);
  /* A person scrolls to the button before tapping it; the refusal is judged where they are looking. */
  await js(`(function(){var b=document.querySelector('#main [data-act="approve-all"]');if(b)b.scrollIntoView({block:'center'});return 1;})()`);
  await wait(300);
  await click('#main [data-act="approve-all"]');
  const asked = await waitFor(`document.querySelector('[data-yes]')`, 10000);
  await click('[data-yes]');
  return asked;
}
async function priceThroughToday(orderId) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await js(`(function(){var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 1;})()`);
  /* delivery-fee-economics-1: the fee is the policy's, so the owner is not asked to price anything. The
     card says TEXT <FIRST>; he sends the text, presses I SENT IT, and when the customer says yes, SAID YES. */
  const card = await waitFor(`document.querySelector('[data-act="fee-text-open"][data-id=${JSON.stringify(orderId)}]')`, 30000);
  await click(`[data-act="fee-text-open"][data-id="${orderId}"]`);
  const sheet = await waitFor(`document.getElementById('fee_msg') && document.querySelector('[data-sheet-ok]')`, 15000);
  const choice = await js(`(document.querySelector('[data-sheet-ok]')||{}).innerText||null`);
  await click('[data-sheet-ok]');
  /* owner-review-train-3: the waiting card has ONE main action that opens the sheet (WHAT DID <NAME> SAY);
     the five answers are in that sheet, never on the card. */
  await waitFor(`/WHAT DID/.test((document.querySelector('#main [data-act="fee-text-open"][data-id=${JSON.stringify(orderId)}]')||{}).innerText||'')`, 20000);
  await click(`#main [data-act="fee-text-open"][data-id="${orderId}"]`);
  const waiting = await waitFor(`document.querySelector('#opSheet [data-act="fee-outcome"][data-id=${JSON.stringify(orderId)}][data-outcome="ACCEPTED"]')`, 20000);
  /* A HIDDEN TOAST KEEPS ITS TEXT (operator.js toast() only sets `hidden`). Day A records the same
     answer, so on Day B the wait below matched Day A's leftover words before Day B's POST had
     answered, and the server was read too early. The toast is written only in the POST's .then, after
     the server committed, so clearing it first makes the wait mean "this answer was recorded". */
  const leftover = await js(`(function(){var t=document.getElementById('toast');var s=t?t.textContent:'';if(t)t.textContent='';return s;})()`);
  if (leftover) note('toast text left over from an earlier action, cleared before SAID YES', leftover);
  await click(`#opSheet [data-act="fee-outcome"][data-id="${orderId}"][data-outcome="ACCEPTED"]`);
  const toasted = await waitFor(`/Recorded: they said yes/.test((document.getElementById('toast')||{}).textContent||'')`, 15000);
  return { card, sheet, choice, waiting, toasted };
}
const posts = () => js(`JSON.stringify(window.__arr ? window.__arr.posts : [])`).then((s) => JSON.parse(s || '[]'));
const timeline = () => js(`JSON.stringify(window.__arr ? window.__arr.timeline : [])`).then((s) => JSON.parse(s || '[]'));

/* What the refusal says, blocker by blocker, and whether a person can actually see it (Q3: the send
   bar says NOT SENT with the next blocker and its FIX; the list at the top says every blocker, who
   acts and its FIX). */
const refusalOnScreen = () => js(`(function(){
  var bar = document.getElementById('reviewBar');
  var vis = function (n) { var r = n.getBoundingClientRect(); return n.offsetParent !== null && r.width > 2 && r.height > 2; };
  var seen = function (n) { var r = n.getBoundingClientRect(); if (!vis(n)) return false;
    var x = r.left + Math.min(r.width / 2, 40), y = r.top + r.height / 2;
    if (y < 0 || y > window.innerHeight) return false;
    var top = document.elementFromPoint(x, y); return !!top && (top === n || n.contains(top)); };
  var rows = [].slice.call(document.querySelectorAll('#sendPanel [data-send-blocker]')).map(function (r) {
    var f = r.querySelector('[data-send-fix]');
    return { kind: r.getAttribute('data-send-blocker'), text: (r.querySelector('.sendfix-what') || r).textContent,
      fix: f ? { label: f.textContent, act: f.getAttribute('data-act'), id: f.getAttribute('data-id') } : null }; });
  var barFix = bar && bar.querySelector('[data-send-fix]');
  var btn = document.querySelector('#main [data-act="approve-all"]');
  return { state: bar ? bar.getAttribute('data-send-state') : null,
    head: ((bar && bar.querySelector('[data-send-head]')) || {}).textContent || '',
    rows: rows, barFix: barFix ? { label: barFix.textContent, act: barFix.getAttribute('data-act'), id: barFix.getAttribute('data-id'),
      onScreen: seen(barFix), primary: /btn--primary/.test(barFix.className) } : null,
    approveBtn: btn ? { text: btn.textContent, disabled: btn.disabled, primary: /btn--primary/.test(btn.className) } : null,
    barText: (bar || {}).textContent || '',
    allGood: /all good/i.test((document.getElementById('main') || document.body).textContent) };
})()`);

await chrome.setViewport(390, 844);
ok('the Operator opens', await openApp());

/* ======================================================================== DAY A */
console.log('\n== 2229939: a refused APPROVE & SEND shows every reason and its fix ==');
let hashA0 = null, keyA0 = null, envRetryA = null;
{
  const env0 = await plan(DAY_A);
  hashA0 = env0.input_hash;
  ok('HSF plans the far delivery (it is not held off the plan)', (env0.plan && env0.plan.assignments || [])
    .some((a) => a.stops.some((s) => s.order_id === A.farId)), env0.plan && env0.plan.assignments);
  ok('the day opens', await openDay(DAY_A));
  ok('review opens with APPROVE & SEND on offer', await openReview());
  const pre = await refusalOnScreen();
  /* Q3 S4 (HSF_CHANGES_NEEDED item 8): readiness IS checked before the button now. */
  ok('before the tap the review already says what blocks the send, with its FIX',
     pre && pre.state === 'BLOCKED' && pre.head === '1 THING TO FIX' && pre.barFix && pre.barFix.label === 'FIX PRICE' &&
     pre.barFix.act === 'distance-open' && pre.barFix.id === A.farId && pre.barFix.primary, pre);
  ok('  and nothing says "all good" while the server would refuse', pre && pre.allGood === false, pre);
  await chrome.screenshot('arr-a-before-tap');
  const commitsBefore = await commitCount();

  ok('APPROVE & SEND (demoted, still there) asks once', await tapApproveAndConfirm());
  ok('the refusal arrives on screen: NOT SENT', await waitFor(`(function(){var b=document.getElementById('reviewBar');return b&&b.getAttribute('data-send-state')==='NOT_SENT'&&document.querySelector('#sendPanel [data-send-blocker]');})()`, 60000),
     await text('#reviewBar'));
  const r = await refusalOnScreen();
  await chrome.screenshot('arr-a-refused');
  console.log('   on screen: ' + JSON.stringify({ head: r && r.head, rows: r && r.rows.map((x) => x.text) }));
  eq('the head says NOT SENT and how many things to fix', r && r.head, 'NOT SENT · 1 THING TO FIX');
  const ld = r && r.rows.find((x) => x.kind === 'LONG_DISTANCE_PRICE_REQUIRED');
  ok('the real reason is its own line: the far delivery, by name, with the price not settled',
     !!ld && ld.text.indexOf(A.farName + ' is outside the normal delivery area and the price of getting there has not been settled.') !== -1, r && r.rows);
  ok('  and the line carries its FIX as a button: FIX PRICE on that order (owner rule A30)',
     !!ld && ld.fix && ld.fix.label === 'FIX PRICE' && ld.fix.act === 'distance-open' && ld.fix.id === A.farId, ld);
  ok('  and the FIX is on screen where the owner tapped: the send bar, above the tab bar', r && r.barFix && r.barFix.onScreen && r.barFix.primary, r && r.barFix);
  eq('  only that reason is listed (the server sent one problem)', r && r.rows.map((x) => x.kind), ['LONG_DISTANCE_PRICE_REQUIRED']);
  ok('the screen claims no success: no Sent line, no "Approved"',
     r && !/Sent —|Approved —|ALREADY APPROVED/.test(r.barText), r && r.barText);
  ok('  and APPROVE & SEND is still there, enabled, demoted under the list', r && r.approveBtn &&
     /APPROVE\s*&\s*SEND/.test(r.approveBtn.text) && !r.approveBtn.disabled && !r.approveBtn.primary, r && r.approveBtn);
  await wait(6000);
  const later = await refusalOnScreen();
  ok('six seconds later the reasons are still there (the plan is no longer repainted over them)',
     !!later && later.state === 'NOT_SENT' && later.rows.some((x) => x.kind === 'LONG_DISTANCE_PRICE_REQUIRED') && later.barFix && later.barFix.onScreen, later);

  const p = await posts();
  const first = p.filter((x) => x.date === DAY_A)[0] || {};
  keyA0 = first.key;
  ok('the approval went out once, with attempt 0 of this plan\'s key, and was answered 400',
     p.filter((x) => x.date === DAY_A).length === 1 && /^approve:\d{4}-\d{2}-\d{2}:[0-9a-f]{32}:r2:0$/.test(first.key || '') && first.status === 400 && !first.replayed, p);
  const env1 = await plan(DAY_A);
  eq('nothing was committed: the day is not approved', env1.day_approved, false);
  eq('  no COMMITTED plan_commit exists for the day', env1.last_commit, null);
  eq('  exactly one plan_commit was written (the REJECTED evidence row)', (await commitCount()) - commitsBefore, 1);
  const rts = await routesOn(DAY_A);
  ok('  and the export shows no route for the day approved', rts.every((x) => x.status !== 'APPROVED'), rts.map((x) => x.status));
}

/* ======================================================================== the fix */
console.log('\n== the owner fixes it where the refusal says: text the fee on TODAY ==');
{
  const f = await priceThroughToday(A.farId);
  ok('TODAY carries the far delivery\'s card with TEXT <FIRST>', f.card, f);
  ok('  the sheet opens with the drafted text and I SENT IT', f.sheet && f.choice === 'I SENT IT', f);
  ok('  I SENT IT turns the card into "waiting", with SAID YES', f.waiting, f);
  ok('  SAID YES answers: Recorded: they said yes', f.toasted, await text('#toast'));
  const o = await order(A.farId);
  eq('the server has the price settled', o.distance_state, 'FEE_ACCEPTED');
  eq('  with the policy fee ($30 at 60 minutes) apart from the wood', o.distance_fee_cents, 3000);
  const env = await plan(DAY_A);
  eq('THE INPUT HASH DID NOT MOVE: the retry builds the same base key, so only the attempt number can tell it apart',
     env.input_hash === hashA0, true);
}

console.log('\n== 126280c: the next tap is a new attempt, checked again, and the day goes out ==');
{
  ok('the day reopens', await openDay(DAY_A));
  ok('review opens with APPROVE & SEND', await openReview());
  envRetryA = await plan(DAY_A);
  await js(`window.__arr.timeline = []`);
  ok('APPROVE & SEND asks once', await tapApproveAndConfirm());
  ok('the day is sent', await waitFor(`/Sent — the drivers have version/.test((document.getElementById('reviewBar')||{}).textContent||'')`, 60000),
     await text('#reviewBar'));
  await wait(4000);
  await chrome.screenshot('arr-a-sent');
  const p = (await posts()).filter((x) => x.date === DAY_A);
  console.log('   approvals sent for day A: ' + JSON.stringify(p.map((x) => ({ key: x.key && x.key.replace(/:[0-9a-f]{32}:/, ':<hash>:'), status: x.status, replayed: x.replayed, message: x.message, version: x.version }))));
  eq('two approvals in all for day A', p.length, 2);
  const second = p[1] || {};
  ok('the retry used the NEXT attempt of the SAME base key (…:r2:1), not the refused …:r2:0',
     !!keyA0 && second.key === keyA0.replace(/:0$/, ':1'), { first: keyA0, second: second.key });
  ok('  and the server evaluated it afresh: 200, not a replay of the refusal', second.status === 200 && !second.replayed && second.version === 1, second);
  const bar = await text('#reviewBar');
  ok('the final screen says Sent with the version, the time and the driver', /^Sent — the drivers have version 1\.\s*Sent at \d{1,2}:\d{2} (AM|PM)( on [^.]+)? to [A-Z]{2,4}\.$/.test(bar || ''), bar);
  ok('  and no refusal is left on screen', !/NOT approved|NOT SENT|PREFLIGHT_FAILED/.test(await js(`document.getElementById('main').textContent`)));
  const env = await plan(DAY_A);
  eq('the server: the day is approved', env.day_approved, true);
  ok('  its last COMMITTED commit is version 1 under the retry\'s key', env.last_commit && env.last_commit.status === 'COMMITTED' &&
     env.last_commit.plan_version === 1 && env.last_commit.idempotency_key === second.key, env.last_commit);
  const rts = await routesOn(DAY_A);
  ok('  and the export shows every route for the day APPROVED', rts.length >= 1 && rts.every((x) => x.status === 'APPROVED'), rts.map((x) => x.status));

  /* ONE OUTCOME (defect A34, HSF_CHANGES_NEEDED item 5): fixed in Q3, so asserted now. */
  const tl = await timeline();
  const shown = [];
  for (const s of tl) {
    if (s.toast && /sent|approved|version/i.test(s.toast)) shown.push('toast: ' + s.toast);
    if (/okline/.test(s.status)) shown.push('status: ' + s.status.split('|').slice(1).join('|'));
    if (s.sentLine) shown.push('bar: ' + s.sentLine);
  }
  const distinct = shown.filter((x, i) => shown.indexOf(x) === i);
  eq('exactly one success message, and it is the server\'s SENT', distinct, ['bar: Sent — the drivers have version 1.']);
}

/* ======================================================================== DAY B */
console.log('\n== 126280c after the app is reopened between the refusal and the retry ==');
{
  ok('day B opens', await openDay(DAY_B));
  ok('review opens', await openReview());
  ok('APPROVE & SEND asks once', await tapApproveAndConfirm());
  ok('refused, with its reason and FIX on screen', await waitFor(`document.getElementById('reviewBar').getAttribute('data-send-state') === 'NOT_SENT' && document.querySelector('#sendPanel [data-send-blocker="LONG_DISTANCE_PRICE_REQUIRED"] [data-send-fix]')`, 60000), await text('#reviewBar'));
  const keyB0 = ((await posts()).filter((x) => x.date === DAY_B)[0] || {}).key;
  /* REGRESSION (send-proof): the refusal's next attempt number is kept where a reopened app finds it. */
  eq('the refusal\'s next attempt is stored on the phone, not only in memory',
     await js(`localStorage.getItem(${JSON.stringify('hsf.op.approveAttempt.' + String(keyB0 || '').replace(/:0$/, ''))})`), '1');
  const f = await priceThroughToday(B.farId);
  ok('priced through TODAY', f.card && f.toasted, f);
  eq('  the server has it settled', (await order(B.farId)).distance_state, 'FEE_ACCEPTED');

  /* The phone closes the PWA while the owner texts the customer the fee; he opens it again. */
  ok('the app is reopened', await openApp());
  ok('day B reopens', await openDay(DAY_B));
  ok('review opens', await openReview());
  ok('APPROVE & SEND asks once', await tapApproveAndConfirm());
  const settled = await waitFor(`(function(){var b=document.getElementById('reviewBar');var t=(b||{}).textContent||'';
    return /Sent — the drivers have version/.test(t) || (b && b.getAttribute('data-send-state') === 'NOT_SENT');})()`, 60000);
  await wait(1500);
  const p = (await posts()).filter((x) => x.date === DAY_B);
  const after = p[0] || {};
  console.log('   first tap after reopening: ' + JSON.stringify({ key: after.key && after.key.replace(/:[0-9a-f]{32}:/, ':<hash>:'), status: after.status, replayed: after.replayed, message: after.message }));
  await chrome.screenshot('arr-b-after-reopen');
  ok('the first tap after reopening is answered', settled);
  ok('it is NOT the refused key replayed: a new attempt is evaluated',
     !!keyB0 && after.key !== keyB0 && !after.replayed && after.status === 200, { refused: keyB0, sent: after });
  ok('  and the day is sent on that one tap', /Sent — the drivers have version 1\./.test(await text('#reviewBar') || ''), await text('#reviewBar'));
  ok('  the screen never shows the old refusal as the answer',
     !/PREFLIGHT_FAILED|NOT SENT/.test(await js(`document.getElementById('main').textContent`)));
  const env = await plan(DAY_B);
  eq('the server: day B is approved', env.day_approved, true);
  const rts = await routesOn(DAY_B);
  ok('  and every route for day B is APPROVED in the export', rts.length >= 1 && rts.every((x) => x.status === 'APPROVED'), rts.map((x) => x.status));
}

console.log('\n== a lost answer still keeps its key: a double tap cannot approve twice ==');
{
  /* Day A is approved under attempt 1. Sending the very request the phone sent (the envelope it
     approved from, the same key) must replay, not write a second version: the property 126280c had
     to keep. */
  const env = envRetryA || {};
  const key = ((await plan(DAY_A)).last_commit || {}).idempotency_key;
  const again = await call('/api/operator/plan', { body: { date: DAY_A, action: 'APPROVE_ALL', plan_id: env.plan_id,
    server_plan_token: env.server_plan_token, input_hash: env.input_hash, plan_fingerprint: env.plan_fingerprint,
    idempotency_key: key, source: env.source || 'OPTIMIZER',
    assignments: ((env.plan && env.plan.assignments) || []).map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
  ok('the same key answers as a replay of version 1', again.status === 200 && again.data && again.data.replayed === true && again.data.plan_version === 1,
     again.data);
  eq('  and no second version was written', (await plan(DAY_A)).last_commit.plan_version, 1);
}

chrome.close();
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
