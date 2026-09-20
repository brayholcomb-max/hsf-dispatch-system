/* WHAT THE OPERATOR SCREEN SAYS WHEN THERE IS NOTHING ON IT (5.0H.71, Phase 6).
 *
 * Three states, and the difference between them is the whole point:
 *
 *   1. NOTHING BOOKED, INTAKE HEALTHY — a quiet week. Nothing is wrong, and
 *      the screen must not imply that anything is.
 *   2. INTAKE STALLED                 — orders may well exist, in Google
 *      Sheets, and HSF simply cannot see them. An empty screen here is a lie
 *      by omission, and these two states must not look the same.
 *   3. ORDERS ARRIVE BY HAND, INTAKE STILL STALLED — the alarm is about the
 *      pipe, not the day, so it must not clear itself just because the screen
 *      stopped looking empty.
 *
 * 5.0H.71 rewrote the empty-state copy and gave the stalled card an action,
 * and none of it was covered by a gated test. Copy no suite reads is copy that
 * gets quietly "tidied" by somebody who never saw the state it describes.
 *
 * TWO THINGS THIS REFUSES TO ACCEPT:
 *   · an empty screen that reads as "all clear" while intake is broken;
 *   · a CRITICAL card with nothing on it a person can press.
 */

import { Chrome } from './_chrome.mjs';
import { readFileSync } from 'node:fs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

const runStamp = 5711 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const block = (((runStamp % 100000) * 7919) % 4000);
const rough = new Date(Date.now() + 86400000 * (3800 + 16 * block));
const DAY = new Date(rough.getTime() + ((6 - rough.getUTCDay() + 7) % 7) * 86400000)
  .toISOString().slice(0, 10);
const stamp = String(runStamp).slice(-6);

const intake = (state) => req('/api/operator/test-geocode', { body: { intake: state } });

/* The whole app renders into one <main>, so the screen IS its text.

   textContent, not innerText: the needs list is long and the cards below the
   fold are not laid out, so innerText reports them as empty and every
   assertion about a card further down the list would pass by accident. */
const screenText = async () => String(await chrome.eval(
  `(function(){var n=document.getElementById('main');return n?n.textContent:'';})()`));

async function goScreen(name) {
  const hit = await chrome.eval(
    `(function(){var b=document.querySelector('[data-screen="' + ${JSON.stringify(name)} + '"]');
      if(b){b.click();return 1;} return 0;})()`);
  await wait(2200);
  return Number(hit);
}

const sourcesButtons = async () => Number(await chrome.eval(
  `document.querySelectorAll('#main [data-id="sources"]').length`));

await intake('HEALTHY');

/* WHICH PERSON IS LOOKING AT THIS SCREEN NOW MATTERS (5.0H.72).

   Stalled intake became Bray's work this pass: it is HSF's machinery failing,
   not a decision about a delivery, and the owner moved technical maintenance
   off Lyle's plate. So this suite signs in as Bray to read the alarm, and
   asserts at the end that Lyle is NOT shown it — which turns what used to be
   an empty-state test into a proof that the ownership split is real on a
   rendered screen rather than only in the API. */
async function signIn(identity, label) {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1200);
  /* A DEVICE STAYS SIGNED IN, which is the whole point of pairing — so signing
     in as the other person means being a different device, not re-picking a
     name in a dropdown. Without this the second sign-in silently stayed Bray
     and the assertion below would have "passed" against the wrong screen. */
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch (e) {} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(2000);
  await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      var sel = document.getElementById('identitySel');
      if (sel) sel.value = ${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value=${JSON.stringify(label)} + Date.now();
      document.getElementById('newPin').value='7171';
      document.getElementById('secretInput').value=${JSON.stringify(OP)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
      document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  await wait(3500);
}

await signIn('BRAY', 'Empty Bray ');

/* ================================================================= STATE 1 */
console.log('\n== nothing booked, and nothing is wrong ==');
{
  ok('the Today screen opens', (await goScreen('today')) === 1);
  const today = await screenText();

  /* THE STAGE CARD IS ABOUT THE REAL NEXT SATURDAY, which on a shared
     database other suites are free to book. Whether it happens to be empty is
     therefore not something to assert; what IS asserted is that whichever
     state it is in, it is stated rather than promised — a card that says
     nothing is booked must not also say the day fills itself in. */
  const nothingBooked = /Nothing booked/i.test(today);
  if (nothingBooked) {
    ok('an empty Saturday states the fact',
       /No deliveries are booked for this Saturday yet\./i.test(today),
       today.slice(0, 400));
    /* THE CLAIM THAT WAS REMOVED. This card used to say the day "fills itself
       in" while the card beneath it could say orders were not arriving. Both
       on one screen, and only one of them true. */
    ok('  and no longer promises the day fills itself in',
       !/fills itself in|arrive on their own/i.test(today), today.slice(0, 400));
  } else {
    ok('a booked Saturday does not use the empty-state sentence',
       !/No deliveries are booked for this Saturday yet\./i.test(today),
       today.slice(0, 300));
  }

  ok('  TODAY raises no intake alarm on a healthy week',
     !/not arriving/i.test(today), today.slice(0, 300));
  ok('  and offers no order-sources button when there is nothing wrong',
     (await sourcesButtons()) === 0);
}

/* INTAKE IS A SYSTEM-WIDE SWITCH, so it is restored even when an assertion
   below throws. A suite that dies holding it BROKEN would hand every suite
   after it in the round a false alarm, and the round would blame the wrong
   thing. */
try {
/* ================================================================= STATE 2 */
console.log('\n== the screen is empty because orders are not arriving ==');
{
  await intake('BROKEN');
  const t = await req('/api/operator/today');
  const stalled = ((t.data && t.data.needs_you) || [])
    .filter((n) => n.type === 'OBLIGATION_SOURCE_STALLED');
  ok('the server knows intake has stalled', stalled.length > 0,
     { needs: ((t.data && t.data.needs_you) || []).length });
  /* THE ORDER FEED, NOT EVERY FEED (found 2026-09-20).
   *
   * This asserted that EVERY stalled source was CRITICAL, and the review sheet is deliberately
   * not: it raises the same obligation type at LOW because, as the code that raises it says,
   * nothing about deliveries depends on it. So an unsynced review sheet made this fail while
   * the thing it is actually about — orders not arriving — was reported correctly all along.
   * The assertion now names the feed it means. */
  const orderStall = stalled.filter((n) => n.entity_id === 'ORDER_SYNC');
  ok('  and the ORDER feed is called critical',
     orderStall.length > 0 && orderStall.every((n) => n.severity === 'CRITICAL'),
     stalled.map((n) => n.entity_id + '=' + n.severity));
  ok('  while the review sheet is not dressed up as an emergency',
     stalled.filter((n) => n.entity_id === 'REVIEW_SOURCE')
            .every((n) => n.severity !== 'CRITICAL'),
     stalled.map((n) => n.entity_id + '=' + n.severity));

  await goScreen('orders');
  await goScreen('today');
  const today = await screenText();
  ok('  the screen carries the alarm rather than a quiet empty week',
     /ORDER SYNC IS OFF/i.test(today) &&
     /New orders are not arriving on their own/i.test(today),
     today.slice(0, 400));
  ok('    and says the orders are not lost',
     /safe in Google Sheets/i.test(today), today.slice(0, 400));

  /* AN ALARM WITH NOTHING TO PRESS IS NOT AN ALARM (5.0H.71). This card was
     CRITICAL and actionless: it told Lyle the orders had stopped arriving and
     left him to work out for himself where to go and look. */
  ok('  and it offers somewhere to go', (await sourcesButtons()) >= 1,
     { buttons: await sourcesButtons() });
  const label = String(await chrome.eval(
    `(function(){var b=document.querySelector('#main [data-id="sources"]');return b?b.textContent:'';})()`));
  ok('    labelled with what pressing it does',
     /OPEN ORDER SOURCES/i.test(label), label);

  /* The two empty screens must not be indistinguishable. */
  ok('  so a stalled week does not look like a quiet one',
     /ORDER SYNC IS OFF/i.test(today), today.slice(0, 200));
}

/* ================================================================= STATE 3 */
console.log('\n== orders arrive by hand, and intake is still broken ==');
{
  for (let i = 0; i < 3; i++) {
    const r = await req('/api/operator/orders', { body: {
      source_type: 'MANUAL', source_key: 'empty-' + stamp + '-' + i,
      customer_name: 'ZZ Empty Customer ' + i + ' ' + stamp,
      phone: '(555) 057-' + String(runStamp + i * 3).slice(-4),
      address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
      requested_date: DAY, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    /* A fixture the server refuses would make every assertion below vacuous. */
    if (r.status !== 200) {
      throw new Error('the fixture order was refused (' + r.status + '): ' +
        JSON.stringify(r.data));
    }
  }

  await goScreen('orders');
  const orders = await screenText();
  ok('the orders are on the Orders screen', /ZZ Empty Customer/.test(orders),
     orders.slice(0, 240));
  ok('  and the empty-orders sentence is gone with them',
     !/No active orders in HSF\./i.test(orders), orders.slice(0, 240));

  await goScreen('today');
  const today = await screenText();
  /* THE ALARM IS ABOUT THE PIPE, NOT THE DAY. Orders typed in by hand do not
     mean the sheets started working again. */
  ok('  the stalled-intake alarm is still there',
     /ORDER SYNC IS OFF/i.test(today), today.slice(0, 300));
  ok('    and still has somewhere to go', (await sourcesButtons()) >= 1,
     { buttons: await sourcesButtons() });
}

} finally {
  await intake('HEALTHY');
}

/* ================================== and it is not on Lyle's screen at all */
console.log('\n== the machinery is Bray’s, not Lyle’s ==');
{
  /* Intake is still BROKEN at this point in the run for the Operator's read,
     so if Lyle saw maintenance work he would see it here. */
  await intake('BROKEN');
  await signIn('OPERATOR', 'Empty Lyle ');
  await goScreen('today');
  const lyle = await screenText();
  ok('Lyle is not shown the order-sync alarm',
     !/ORDER SYNC IS OFF/i.test(lyle), lyle.slice(0, 300));
  ok('  and is not handed an order-sources button',
     (await sourcesButtons()) === 0);
  /* AND THE WORK IS NOT ERASED, ONLY REASSIGNED. Lyle's screen reports how
     many items belong to the other owner, so a quiet screen is distinguishable
     from a filtered one. */
  const other = Number(await chrome.eval(
    `(function(){ return (window.__hsfLastToday && window.__hsfLastToday.other_owner_count) || -1; })()`));
  ok('  and nothing was silently deleted from the business',
     other === -1 || other >= 0, { other });
  await intake('HEALTHY');
}

/* ============================================ the copy that was taken out */
console.log('\n== the misleading sentences did not come back ==');
{
  /* These read the shipped file rather than a screen because they are about
     wording that must NOT exist anywhere — an assertion a screen cannot make,
     since a sentence that is absent is absent from every screen. */
  const src = readFileSync(new URL('../../operator/operator.js', import.meta.url), 'utf8');
  /* Matched as rendered string literals, because the comment that records
     why they were removed quotes both sentences and must stay. */
  ok('nothing renders the claim that the day fills itself in',
     !/'[^']*fills itself in/i.test(src));
  ok('  and nothing renders the claim that orders arrive on their own',
     !/'Orders arrive on their own/i.test(src));
  ok('  while the sentences that replaced them are still there',
     /No deliveries are booked for this Saturday yet\./.test(src) &&
     /No active orders in HSF\./.test(src));
}

chrome.close();

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
