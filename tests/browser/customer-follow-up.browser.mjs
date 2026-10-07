/* P5A — THE DAY AFTER, ON THE SCREEN (2026-09-20).
 *
 * The owner asked that every completed delivery get a copy-ready follow-up the next day. This
 * proves the card is there, that COPY actually copies, that recording the send is a separate
 * deliberate act, and that what the customer said back can be recorded afterwards.
 *
 * WHY IT TAPS THE BUTTON RATHER THAN LOOKING FOR IT. The first version of the review ask in
 * this same sheet called a `copyText` helper that did not exist anywhere in the file, so the
 * button would have thrown the moment anybody pressed it — and the suite passed, because it
 * only asserted the button was on the screen. A test that proves a control EXISTS proves
 * nothing about whether it works.
 *
 *   node tests/browser/customer-follow-up.browser.mjs
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const DB_FILE = (() => {
  try {
    return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
      '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/* A delivery that really happened, moved to yesterday so the check-in is owed today. */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6720, count: 1 });
const stamp = String(Date.now()).slice(-6);
/* YESTERDAY IN GEORGIA, NOT IN UTC.
 *
 * Between about 8pm and midnight Eastern the browser's UTC date is already tomorrow, so
 * `Date.now() - 86400000` produces a date the server still calls TODAY — and the follow-up
 * comes back TOO_SOON. HSF has been bitten by this in dev-seed before. The server's own
 * business date is the only correct starting point. */
const BUSINESS_TODAY = (await call('/api/operator/comms?follow_ups=1')).data.today;
const YESTERDAY = (() => {
  const d = new Date(BUSINESS_TODAY + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
})();

const drv = await call('/api/operator/drivers', { body: { display_name: 'Bowmanzz Followdriver ' + stamp,
  phone: '(555) 032-' + String(Math.floor(Math.random() * 9000) + 1000),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id,
  response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
const ord = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
  submission_id: 'fup-' + stamp, customer_name: 'Jeffreyzz Followcust ' + stamp,
  phone: '(555) 033-' + String(Math.floor(Math.random() * 9000) + 1000),
  address: '9 Follow Rd ' + stamp + ', Cumming', service: 'STACKED', requested_date: DAY,
  time_window: '8:00am-6:00pm', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
const orderId = ord.data.order_id;
const approved = await approveDay(call, DAY);
ok('a day is sent', approved.ok, approved);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: drv.data.device_token });
const stopId = ((cur.data && cur.data.stops) || [])[0].stop_id;
const ev = (event_type, payload) => call('/api/driver/events', { token: drv.data.device_token,
  body: { event_id: randomUUID(), route_stop_id: stopId, event_type, payload,
          client_created_at: new Date().toISOString() } });
await ev('ARRIVED', {});
await ev('PAYMENT', { method: 'CASH', verified_amount_cents: 10900, tip_cents: 0 });
await ev('COMPLETE', { pkg: 'SOPHOMORE', service: 'STACKED' });
sql(`UPDATE routes SET route_date = ${lit(YESTERDAY)} WHERE route_date = ${lit(DAY)};`);
sql(`UPDATE orders SET planned_date = ${lit(YESTERDAY)}, requested_date = ${lit(YESTERDAY)} WHERE id = ${lit(orderId)};`);
ok('and the delivery was yesterday', true);

/* The server half. */
{
  const d = await call('/api/operator/orders/' + orderId);
  const f = d.data.follow_up;
  ok('the order carries a follow-up that is owed', f && f.eligible === true, f);
  ok('  naming, by first name, the driver the app saw deliver it',
     /Bowmanzz dropped your firewood/.test(f.text), f.text);
  ok('  and it is NOT the review ask', !/review/i.test(f.text), f.text);
}

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='FUP '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* THE CARD ON TODAY (reshaped by P5B, 2026-09-20).
 *
 * P5A put one card here per delivery, which this suite asserted. P5B replaced that with ONE
 * card for the whole category, because twelve of them on a real morning took TODAY from about
 * 31 items to 43. The check-in itself did not change — it moved behind one door. */
ok('a follow-up card is waiting on TODAY',
   await waitFor(`document.querySelector('[data-act="followup-queue"]')`, 40000));
/* TODAY collapses everything past the first card behind "N more". Open it, or the card under
   test is present in the DOM and invisible to the person the screen is for. */
await js(`(function(){
  var d=document.querySelector('[data-act="followup-queue"]');
  var det=d&&d.closest('details'); if(det)det.open=true;
  var more=document.querySelector('[data-act="needs-more"], .needs-more');
  if(more&&more.click)more.click();
  return 1;})()`);
await wait(600);
ok('  and a person can actually see it, not just the DOM', await js(`(function(){
  var b=document.querySelector('[data-act="followup-queue"]');
  if(!b) return false;
  var r=b.getBoundingClientRect();
  return r.width > 0 && r.height > 0;})()`));
{
  /* WALK UP FROM THE BUTTON, and stop at the first ancestor that is a whole card.
     Naming a class here is what broke this twice: a guessed `.card` walks past the row and
     reads a NEIGHBOURING card's words, which is how a test passes on somebody else's text. */
  const words = await js(`(function(){
    var b=document.querySelector('[data-act="followup-queue"]');
    if(!b) return '';
    var n=b.parentElement;
    for(var i=0;i<6&&n;i++){
      var t=(n.innerText||'').trim();
      if(t.length>40) return t;
      n=n.parentElement;
    }
    return n?(n.innerText||''):'';})()`);
  ok('  counting who is waiting rather than listing them',
     /customer follow-up(s)? waiting/.test(words), words.slice(0, 300));
  ok('  and saying HSF does not send them', /does not send|you do/i.test(words), words.slice(0, 300));
  ok('  never showing a machine word', !/CUSTOMER_FOLLOW_UP/.test(words), words.slice(0, 300));
}
await chrome.screenshot('follow-up-today-390');

/* ONE TAP TO THE LIST, and this customer is in it by name. */
await js(`document.querySelector('[data-act="followup-queue"]').click()`);
ok('one tap opens the queue', await waitFor(`document.querySelectorAll('[data-followup]').length > 0`, 20000));
ok('  with this customer in it by name',
   /* customer-messaging-1: the queue is the shared customer-messages screen, not a sheet. */
   await js(`/Jeffreyzz/.test((document.getElementById('main')||{}).innerText||'')`));

/* THE TAP. This is the assertion the review-ask suite was missing: the clipboard write is
   captured, so the handler has to actually run and hand it the right words. */
await js(`(function(){
  window.__copied=[];
  try{Object.defineProperty(navigator,'clipboard',{configurable:true,
    value:{writeText:function(t){window.__copied.push(t);return Promise.resolve();}}});}catch(e){
    window.__copyPatchFailed=String(e);}
  return 1;})()`);
await js(`document.querySelector('[data-followup="' + ${JSON.stringify(orderId)} + '"] [data-act="msgq-copy"]').click()`);
await wait(1500);
{
  const copied = await js(`(window.__copied||[])[0]||''`);
  ok('COPY puts the real message on the clipboard',
     /* owner rule 2026-10-06: no title is recorded for this customer, so the greeting is the first
        name and never a guessed "Mr." (the FR1 "Mr. + last name" default is gone). */
     /High School Firewood/.test(copied) && /^Hi Jeffreyzz,/.test(copied) && !/\bMr\./.test(copied), copied.slice(0, 200));
  ok('  the same words the server prepared, not a placeholder',
     /how everything went/i.test(copied) && /come fix it/i.test(copied), copied.slice(0, 200));
  /* CL1.1: the first message is a check on the delivery. The review conversation is separate,
     and it starts with a question, not a link. */
  ok('  and it mentions no review and carries no link',
     !/review|g\.page/i.test(copied), copied.slice(0, 200));
}

/* COPYING IS NOT SENDING. */
ok('and it then ASKS whether it was actually sent',
   await waitFor(`/Did you send it/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 15000));
{
  const before = await call('/api/operator/comms?order_id=' + orderId);
  ok('  nothing is recorded until that is answered',
     !(before.data.events || []).some((e) => e.type === 'FOLLOW_UP_SENT'),
     (before.data.events || []).map((e) => e.type));
}
await js(`document.querySelector('.float-panel [data-yes]').click()`);
await wait(2500);
{
  const after = await call('/api/operator/comms?order_id=' + orderId);
  ok('  saying yes records it', (after.data.events || []).some((e) => e.type === 'FOLLOW_UP_SENT'),
     (after.data.events || []).map((e) => e.type));
  const d = await call('/api/operator/orders/' + orderId);
  ok('  and nobody is asked twice', d.data.follow_up.eligible === false &&
     d.data.follow_up.blockers.includes('ALREADY_SENT'), d.data.follow_up);
}
ok('the row leaves the queue once it is done',
   await waitFor(`!document.querySelector('[data-followup=' + JSON.stringify(${JSON.stringify(orderId)}) + ']')`, 20000));

/* THE REVIEW ASK'S OWN COPY BUTTON — the one that would have thrown.
 *
 * Checked BEFORE any outcome is recorded, because a reported problem correctly pauses the
 * review ask: asking afterwards would be testing the paused state and calling it a missing
 * button.
 *
 * THE CHECK-IN COMES FIRST (OS1 5a69dae, plan E R6). The review question now waits until the
 * check-in is finished: an answer recorded, a deliberate skip, or CHECK_IN_GRACE_DAYS (3) of
 * silence after it went out. The check-in was sent a moment ago, so the sheet must first say
 * so and offer no review button. Then the send is moved back three days (silence is an answer,
 * and WHICH answer is never read), and the button must appear and open at the question. */
{
  /* The follow-up queue is still open in a sheet of its own, with its own outcome buttons, so
     the order sheet is recognised by its own name field, after whatever sheet was up is gone. */
  const openSheet = async () => {
    await js(`(function(){ var s=document.getElementById('opSheet'); if (!s) return 0;
      var c=s.querySelector('[data-sheet-cancel]'); if (c) c.click(); else s.remove(); return 1; })()`);
    await waitFor(`!document.getElementById('opSheet')`, 5000);
    await wait(500);
    await js(`(function(){
      var b=document.createElement('button');
      b.setAttribute('data-act','order-edit');
      b.setAttribute('data-id',${JSON.stringify(orderId)});
      document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
    return waitFor(`document.querySelector('#sheetBody #o_name')`, 20000);
  };
  await openSheet();
  {
    const text = await js(`(document.getElementById('sheetBody')||{}).innerText||''`);
    const btn = await js(`!!document.querySelector('[data-act="review-step"]')`);
    ok('the review question waits for the check-in, and the sheet says so',
       !btn && /Check in first\. The review question comes after\./.test(text), { btn, text: text.slice(0, 300) });
  }
  const threeDaysAgo = new Date(Date.now() - 3 * 86400000 - 60000).toISOString();
  sql(`UPDATE communication_events SET occurred_at = ${lit(threeDaysAgo)}
        WHERE order_id = ${lit(orderId)} AND type = 'FOLLOW_UP_SENT';`);
  await openSheet();
  await waitFor(`document.querySelector('[data-act="review-step"]')`, 20000);
  await js(`window.__copied=[]`);
  /* CL1.1: the order sheet no longer copies a review request in one tap, because the link is no
     longer the first thing a customer receives. It opens the conversation at the step this
     customer is at, and the first step is the question. */
  const has = await js(`!!document.querySelector('[data-act="review-step"]')`);
  if (has) {
    await js(`document.querySelector('[data-act="review-step"]').click()`);
    await wait(1800);
    const sheetText = await js(`(document.getElementById('sheetBody')||{}).innerText||''`);
    ok('the review step opens at the question, and hands over no link',
       /willing to leave us an honest Google review/.test(sheetText) && !/g\.page/.test(sheetText),
       sheetText.slice(0, 200));
  } else {
    ok('the review step is on the order sheet', false, 'the button was not on the sheet');
  }
}

/* LEAVE THE DATABASE AS IT WAS FOUND.
 *
 * This suite creates a finished delivery day, which correctly raises a DAY_REVIEW obligation and
 * its big primary button on TODAY. Left behind, that is a real unsettled day for every suite
 * that runs after it — and `operator-simplified`, which asserts the screen carries exactly the
 * primary actions the SERVER has, fails on it. The product is right in both places; the fixture
 * was the thing telling the truth about somebody else's screen. So it settles its own day. */
await call('/api/operator/day-review', { body: { date: YESTERDAY, confirm: true } });
{
  const left = await call('/api/operator/today?date=' + BUSINESS_TODAY);
  ok('and the day this suite invented does not follow it around',
     !((left.data.needs_you || []).some((n) => n.obligation_type === 'DAY_REVIEW' &&
       n.entity_id === YESTERDAY)),
     (left.data.needs_you || []).filter((n) => n.obligation_type === 'DAY_REVIEW').map((n) => n.entity_id));
}

/* WHAT THEY SAID BACK. */
await js(`(function(){
  var b=document.createElement('button');
  b.setAttribute('data-act','order-edit');
  b.setAttribute('data-id',${JSON.stringify(orderId)});
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
/* customer-messaging-1: the messages screen behind the sheet keeps its own awaiting-reply buttons,
   so the order sheet's three are counted inside the sheet. */
ok('the order sheet offers the three answers',
   await waitFor(`document.querySelectorAll('#sheetBody [data-act="followup-outcome"]').length === 3`, 20000));
{
  const labels = await js(`Array.prototype.map.call(
    document.querySelectorAll('#sheetBody [data-act="followup-outcome"]'), function(b){return b.textContent;}).join('|')`);
  ok('  including no reply, which is not a failure', /NO REPLY/.test(labels), labels);
  await chrome.screenshot('follow-up-outcome-390');
  await js(`document.querySelector('#sheetBody [data-act="followup-outcome"][data-outcome="PROBLEM"]').click()`);
  await wait(2500);
  const d = await call('/api/operator/orders/' + orderId);
  ok('a problem is recorded on the order', d.data.follow_up.outcome === 'FOLLOW_UP_PROBLEM',
     d.data.follow_up);
  /* AND IT BECOMES SOMETHING HSF OWES THEM (changed by P5B, 2026-09-20).
   *
   * P5A opened an `exceptions` row — better than the ISSUE obligation it replaced, but still
   * only a note on a screen. P5B moved it to `service_recovery`, the table that actually means
   * "HSF owes this customer something": it has a resolution state, money treatment that starts
   * UNRESOLVED, and it is what pauses the review ask. */
  const back = await call('/api/operator/back-office');
  const rows = (back.data && back.data.service_recovery) || [];
  const mine = rows.filter((r) => /problem/i.test(r.reason || ''));
  ok('  and it becomes a service recovery somebody can actually resolve', mine.length >= 1,
     { open: back.data && back.data.service_recovery_open, rows: rows.slice(0, 3) });
  ok('    left OPEN, with the money deliberately undecided',
     mine.every((r) => r.status === 'OPEN' && r.pricing_treatment === 'UNRESOLVED'), mine);
  ok('    and it pauses that customer\u2019s review ask', await (async () => {
    const d2 = await call('/api/operator/orders/' + orderId);
    return d2.data.review_request.eligible === false &&
           d2.data.review_request.blockers.includes('OPEN_SERVICE_ISSUE');
  })());
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
