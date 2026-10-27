/* CL1 — THE CUSTOMER LOOP, ON THE SCREEN (2026-09-22).
 *
 * One delivered customer on the dev server, walked through the loop a person actually works:
 * the check-in is due, it is sent, they answer, a problem becomes a case somebody can finish,
 * the case settles, and the review ask becomes available — never because the answer was a nice
 * one. Then the duplicate-card rule is read off a real TODAY.
 *
 * 320 / 375 / 390 / 430 and 200% text.
 *
 *   node tests/browser/customer-loop.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck, approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-5);

/* ------------------------------------------------- a delivered customer */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9711, count: 1 });
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZLoop Driver' + stamp,
  phone: '(555) 097-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY',
  driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, TOKEN = drv.data.device_token;
await giveTruck(call, DRIVER, { capacity_juniors: 8, evidence_note: 'Loop fixture. Not a real measurement.' });
await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mk = async (tag) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'cl1-' + tag + stamp,
    /* A real last name after the tag: a one-letter "surname" is an initial, and HSF drafts no
       customer text without a last name (owner rule 2026-09-25, customer-name.mjs). */
    customer_name: 'ZZLoop ' + tag + ' ' + tag + 'loop ' + stamp, phone: '(555) 098-' + String(1000 + tag.charCodeAt(0)),
    address: tag + ' Loop Rd, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await call('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  return o.data.order_id;
};
/* Two more customers so the queue shows both of its states when it is looked at: one still owed
   a check-in, and one already texted whose answer nobody has recorded. */
const HAPPY = await mk('A'), UNHAPPY = await mk('B'), WAITING = await mk('C'), ANSWERING = await mk('D');
ok('the day is sent', (await approveDay(call, DAY)).ok);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stops = (cur.data && cur.data.stops) || [];
const stopOf = (o) => (stops.find((s) => s.order_id === o) || {}).stop_id;
const event = (o, type, payload) => call('/api/driver/events', { token: TOKEN, body: { event_id: randomUUID(),
  route_stop_id: stopOf(o), event_type: type, payload, client_created_at: new Date().toISOString() } });
for (const o of [HAPPY, UNHAPPY, WAITING, ANSWERING]) {
  await event(o, 'PAYMENT', { method: 'CASH', verified_amount_cents: 29500 });
  await event(o, 'COMPLETE', {});
}
/* A check-in is owed the day AFTER a delivery, so the fixture delivery is moved into the past.
   TWO DAYS, NOT ONE, AND DELIBERATELY: `date('now')` in sqlite is UTC while the queue counts in
   the business day (America/New_York), so after 8pm ET "yesterday" by UTC is still today in the
   business clock and every one of these customers reads TOO_SOON. A gate round that starts in
   the evening would fail on the clock rather than on the code. Two days is unambiguous at every
   hour and still well inside the fourteen-day window. */
const BACK = "'-2 day'";
sql(`UPDATE orders SET planned_date = date('now', ${BACK}), requested_date = date('now', ${BACK})
      WHERE id IN (${lit(HAPPY)}, ${lit(UNHAPPY)}, ${lit(WAITING)}, ${lit(ANSWERING)})`);
sql(`UPDATE routes SET route_date = date('now', ${BACK})
      WHERE id IN (SELECT route_id FROM route_stops WHERE order_id IN (${lit(HAPPY)}, ${lit(UNHAPPY)}, ${lit(WAITING)}, ${lit(ANSWERING)}))`);
/* THE DAY AFTER COUNTS FROM WHEN THE STOP WAS COMPLETED (day-after-1): the completion events move back with the delivery. */
sql(`UPDATE completion_events SET client_created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ${BACK}), server_received_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ${BACK})
      WHERE route_stop_id IN (SELECT id FROM route_stops WHERE order_id IN (${lit(HAPPY)}, ${lit(UNHAPPY)}, ${lit(WAITING)}, ${lit(ANSWERING)}))`);

/* --------------------------------------------------------- the answers */
const followUp = async (orderId) => (await call('/api/operator/orders/' + orderId)).data.follow_up;
let f = await followUp(HAPPY);
ok('a delivered customer is owed a check-in, with the text written', !!(f && f.eligible && f.text), f && f.hold);
/* This call carries the ADMIN token, and ADMIN is deliberately not a person: the truthful
   signature is the company, never a guessed name. Either canonical phrase is correct; a mixture
   of the two in one message is the defect CL1 fixed. */
{
  const txt = (f && f.text) || '';
  const intro = /this is High School Firewood\./.test(txt) || /this is \w+ with High School Firewood\./.test(txt);
  ok('  it is introduced by one canonical identity', intro, txt.slice(0, 80));
  ok('  and carries no sign-off to contradict it (the introduction names whoever sends it)', !/\nThanks,/.test(txt), txt.slice(-60));
  ok('  with no em dash anywhere in it', !/—/.test(txt), txt.slice(-60));
}

await call('/api/operator/comms', { body: { order_id: HAPPY, type: 'FOLLOW_UP_SENT', confirm_sent: true } });
const sent = await followUp(HAPPY);
ok('once it is sent it stops being asked for (the same delivery\'s next step is the review request)', sent && sent.check_in === 'SENT' && sent.step === 'REVIEW_REQUEST', sent && sent.step);

const allGood = await call('/api/operator/comms', { body: { order_id: HAPPY, outcome: 'ALL_GOOD' } });
ok('"everything was fine" settles the check-in and nothing else (the review request is never gated on it)',
  allGood.data && allGood.data.settles_follow_up === true && allGood.data.review_next === undefined,
  allGood.data && Object.keys(allGood.data));
ok('  the same delivery\'s next step is the neutral review request, with the one link',
  (await followUp(HAPPY)).step === 'REVIEW_REQUEST' && /g\.page\/r\/CfjM3MezTkQxEBM\/review/.test((await followUp(HAPPY)).text || ''));

/* no-reply-1 (Lyle 2026-10-27): Did not respond is its own answer and ends the day-after: no review ask. */
await call('/api/operator/comms', { body: { order_id: UNHAPPY, type: 'FOLLOW_UP_SENT', confirm_sent: true } });
const noReply = await call('/api/operator/comms', { body: { order_id: UNHAPPY, outcome: 'NO_REPLY' } });
ok('a customer recorded as Did not respond is not asked for a review',
  noReply.status === 200 && noReply.data.ends_day_after === true && (await followUp(UNHAPPY)).step === null, noReply.data);

/* One customer has been texted and nobody has recorded what they said: that is the state the
   queue offers the three answers for. */
await call('/api/operator/comms', { body: { order_id: ANSWERING, type: 'FOLLOW_UP_SENT', confirm_sent: true } });

/* Then they report a problem: it becomes a case, and the ask waits. */
const problem = await call('/api/operator/comms', { body: { order_id: UNHAPPY, outcome: 'PROBLEM',
  note: 'The stacking was not finished.' } });
const RECOVERY = problem.data && problem.data.service_recovery_id;
ok('a reported problem opens one precise case', !!RECOVERY && problem.data.created === true, problem.data);
const blocked = await followUp(UNHAPPY);
ok('  and the review request waits while HSF owes them something',
  blocked && blocked.review_state === 'ISSUE_OPEN' && blocked.step === null && !blocked.text, blocked && blocked.review_state);

/* ------------------------------------------------------------ the screens */
const launch = async (identity) => {
  const chrome = await Chrome.launch('tests/browser/artifacts');
  if (!chrome) return null;
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await chrome.eval(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value='CL '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  return chrome;
};
async function waitFor(chrome, cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await chrome.eval(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const fitsAll = async (chrome, name) => {
  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, 844); await wait(500);
    const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok(name + ' ' + w + 'px: no sideways scroll', L.sw <= L.vw + 1, L);
    await chrome.screenshot('cl1-' + name + '-' + w);
  }
  await chrome.setViewport(390, 844);
  await chrome.eval(`document.documentElement.style.fontSize='32px'`); await wait(700);
  const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(name + ' 200% text: still fits', L.sw <= L.vw + 1, L);
  await chrome.screenshot('cl1-' + name + '-390-200');
  await chrome.eval(`document.documentElement.style.fontSize=''`); await wait(300);
};

console.log('\n== the screens ==');
const lyle = await launch('OPERATOR');
if (!lyle) { console.log('NOT RUN — Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}`); process.exit(failures ? 1 : 0); }
ok('the app opens', await waitFor(lyle, `!document.getElementById('tabs').hidden`, 60000));
await waitFor(lyle, `document.querySelectorAll('#needsBody .exc, #needsBody .rowcard').length > 0`, 30000);

/* ONE CARD PER CUSTOMER — read off the real screen. */
{
  const seen = await lyle.eval(`(function(){
    var t = document.getElementById('needsBody').innerText || '';
    return { checkins: (t.match(/24-HOUR CHECK-IN/g)||[]).length, text: t.slice(0, 400) };})()`);
  ok('the old per-customer check-in cards are gone', seen.checkins === 0, seen);
  await lyle.screenshot('cl1-today-one-card-390');
}

/* The day-after texts live in Customer messages for Lyle (the card on TODAY is Bray's). */
await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','more-open');b.setAttribute('data-id','messages');
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
const queueOpen = await waitFor(lyle, `document.querySelector('.msgq-head') && document.querySelectorAll('[data-followup]').length > 0`, 20000);
ok('Customer messages opens, listing the day-after texts', queueOpen);
if (queueOpen) {
  const rows = await lyle.eval(`Array.prototype.map.call(document.querySelectorAll('[data-followup]'), function(r){return r.innerText;}).join(' || ')`);
  /* A full gate round leaves other suites' customers in this queue, so this asks whether OUR customer is in it, never how many are. */
  ok('  a customer still owed a check-in is listed, with the finished words behind MORE',
    /ZZLoop C/.test(rows) && await lyle.eval(`!!document.querySelector('[data-followup] .msgq-text')`), rows.slice(0, 300));
  /* release-c-1 says the kind quietly ("Review request"), not in capitals. */
  ok('  a customer already texted whose delivery owes a review request is listed as that', /REVIEW REQUEST/i.test(rows), rows.slice(0, 500));
  ok('  and no status code is shown to a person', !/FOLLOW_UP_[A-Z]|REVIEW_REQUEST_SENT/.test(rows), rows.slice(0, 300));
  await lyle.eval(`(function(){var d=document.querySelectorAll('.msgq-history details'); for (var i=0;i<d.length;i++) d[i].open=true; return 1;})()`);
  ok('  a customer already texted is asked what they said',
    /ZZLoop D/.test(await lyle.eval(`document.getElementById('main').innerText`)) && /what did they say/i.test(await lyle.eval(`document.getElementById('main').innerText`)));
  await fitsAll(lyle, 'customer-messages');
  /* The three answers a person can record. */
  const labels = await lyle.eval(`Array.prototype.map.call(document.querySelectorAll('[data-act="followup-outcome"]'), function(b){return b.textContent;}).join('|')`);
  ok('  the three answers are offered together, the middle one named for what it does', /ALL GOOD/.test(labels) && /CUSTOMER HAS AN ISSUE/.test(labels) && /DID NOT RESPOND/.test(labels), labels);
  await lyle.screenshot('cl1-outcome-buttons-390');
  await lyle.eval(`(function(){var b=Array.prototype.find.call(
    document.querySelectorAll('[data-act="followup-outcome"][data-id="${ANSWERING}"]'),
    function(x){return x.getAttribute('data-outcome')==='ALL_GOOD';}); if(b)b.click(); return 1;})()`);
  await wait(2500);
  const afterAnswer = await followUp(ANSWERING);
  ok('  "everything was fine" settles the check-in, and the review request is simply the next step', afterAnswer.outcome === 'FOLLOW_UP_ALL_GOOD' && afterAnswer.step === 'REVIEW_REQUEST', afterAnswer.outcome);
  /* The one-at-a-time sheet, opened at that customer: the neutral request, nothing else. */
  await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','dayafter-open');b.setAttribute('data-id',${JSON.stringify(ANSWERING)});
    document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  const asked = await waitFor(lyle, `document.querySelector('#daBody[data-da-step="REVIEW_REQUEST"]')`, 15000);
  ok('  the day-after sheet opens at the review request', asked);
  if (asked) {
    const msg = await lyle.eval(`document.getElementById('daText').innerText`);
    /* Lyle's approved wording (10/21) asks for "a quick review": still no stars, no driver, no content. */
    ok('    the message asks for no stars, no driver and no particular content',
      msg.length > 40 && !/star|rating|mention|driver/i.test(msg.replace(/https:\S+/, '')) && /quick review/.test(msg), msg.slice(0, 200));
    ok('    and carries the one canonical link', /https:\/\/g\.page\/r\/CfjM3MezTkQxEBM\/review/.test(msg), msg.slice(-80));
    ok('    with one message and the review request\'s own actions, nothing else',
      await lyle.eval(`Array.prototype.map.call(document.querySelectorAll('#daBody .da-actions button'), function(b){return b.textContent.trim();}).join('|')`) === 'TEXT IT|I SENT IT|ALREADY REVIEWED|NOT NOW');
    await fitsAll(lyle, 'review-request');
  }
  await lyle.eval(`(function(){var s=document.getElementById('opSheet'); if(s) s.remove(); return 1;})()`);
}

/* The service recovery sheet now offers settling, not only cancelling. */
/* The sheet reads what the ORDERS screen loads (that is where a make-good lives), so it is
   opened the way a person opens it: the app's own deep link. */
await lyle.goto(API + '/operator/#orders'); await wait(3000);
await waitFor(lyle, `document.getElementById('orderList') !== null`, 20000);
await wait(1500);
await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','recovery-open');
  b.setAttribute('data-id',${JSON.stringify(RECOVERY)}); document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
const recOpen = await waitFor(lyle, `document.getElementById('recResolution') !== null`, 15000);
ok('the make-up sheet offers a way to settle it that is not cancelling', recOpen);
if (recOpen) {
  const t = await lyle.eval(`document.getElementById('sheetBody').innerText`);
  ok('  settling and cancelling do not read alike',
    /MARK IT SETTLED/.test(t) && /CANCEL THIS MAKE-UP/.test(t) && /no longer doing this/.test(t), t.slice(-300));
  await fitsAll(lyle, 'service-recovery');
  await lyle.eval(`(function(){var s=document.getElementById('recResolution'); s.value='RESOLVED_WITH_CUSTOMER';
    document.querySelector('[data-act="recovery-resolve"]').click(); return 1;})()`);
  await wait(2500);
  const after = await followUp(UNHAPPY);
  ok('settling it lets that customer be asked again (B)',
    after && after.review_state === 'REQUEST_DUE' && after.step === 'REVIEW_REQUEST', after && after.review_state);
  await lyle.screenshot('cl1-recovery-settled-390');
}
lyle.close();

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
