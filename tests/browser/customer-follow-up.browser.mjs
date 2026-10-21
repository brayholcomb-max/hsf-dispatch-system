/* P5A — THE DAY AFTER, ON THE SCREEN (2026-09-20; day-after-1).
 *
 * The owner asked that every completed delivery get a copy-ready follow-up the next day. This
 * proves the card is there (Bray's DAY-AFTER TEXTS), that COPY actually copies, that recording the
 * send is a separate deliberate act, and that what the customer said back can be recorded afterwards.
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
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });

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
const REVIEW_FIX = [];

/* A delivery that really happened, moved to yesterday so the check-in is owed today. */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6720, count: 1 });
const stamp = String(Date.now()).slice(-6);
/* YESTERDAY IN GEORGIA, NOT IN UTC.
 *
 * Between about 8pm and midnight Eastern the browser's UTC date is already tomorrow, so
 * `Date.now() - 86400000` produces a date the server still calls TODAY — and the follow-up
 * comes back TOO_SOON. HSF has been bitten by this in dev-seed before. The server's own
 * business date is the only correct starting point. */
const BUSINESS_TODAY = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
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
/* The day after counts from COMPLETE: the completion events move back with the delivery (day-after-1). */
sql(`UPDATE completion_events SET client_created_at = ${lit(YESTERDAY + 'T17:30:00.000Z')}, server_received_at = ${lit(YESTERDAY + 'T17:30:00.000Z')}
      WHERE route_stop_id IN (SELECT id FROM route_stops WHERE order_id = ${lit(orderId)});`);
sql(`UPDATE orders SET planned_date = ${lit(YESTERDAY)}, requested_date = ${lit(YESTERDAY)} WHERE id = ${lit(orderId)};`);
ok('and the delivery was yesterday', true);

/* The server half. */
{
  const d = await call('/api/operator/orders/' + orderId);
  const f = d.data.follow_up;
  ok('the order carries a follow-up that is owed', f && f.eligible === true, f);
  ok('  naming, by first name, the driver the app saw deliver it',
     /your experience with Bowmanzz\?/.test(f.text), f.text);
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
    var s=document.getElementById('identitySel');if(s)s.value='BRAY';
    document.getElementById('deviceLabel').value='FUP '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens (as Bray, who owns the day-after texts)', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* THE CARD ON TODAY (reshaped by P5B, 2026-09-20; Bray's DAY-AFTER TEXTS in day-after-1).
 *
 * ONE card for the whole category: twelve of them on a real morning took TODAY from about 31 items
 * to 43. The check-in itself did not change: it moved behind one door. */
/* followups-card-1 (owner 2026-10-17): the top card, "Yesterday's deliveries: N follow-up texts" (or the older line),
   with One at a time for this sheet. It replaced the one-line DAY-AFTER TEXTS: N card. */
/* operator-redesign-1 (owner 2026-10-18): ONE block on TODAY, "Follow-up texts", with the count; it opens one customer
   per page. The one-at-a-time day-after sheet is one tap from each page ("More choices") and from Customer messages. */
ok('the Follow-up texts path is waiting on TODAY',
   await waitFor(`document.querySelector('#todayBlocks [data-path="follow"]')`, 40000));
ok('  and a person can actually see it, not just the DOM, without opening anything', await js(`(function(){
  var b=document.querySelector('#todayBlocks [data-path="follow"]');
  if(!b || b.closest('[hidden]')) return false;
  var r=b.getBoundingClientRect();
  return r.width > 0 && r.height > 0;})()`));
{
  const words = await js(`(document.querySelector('#todayBlocks [data-path="follow"]')||{}).innerText||''`);
  ok('  saying how many are owed', /^\d+$/.test(await js(`(document.querySelector('#todayBlocks [data-path="follow"] .path-count')||{}).textContent||''`)), words.slice(0, 300));
  ok('  never showing a machine word', !/CUSTOMER_FOLLOW_UP/.test(words), words.slice(0, 300));
}
await chrome.screenshot('follow-up-today-390');

/* ONE TAP TO THE ONE-AT-A-TIME SHEET (from Customer messages); VIEW ALL IS THE LIST, and this customer is in it by name. */
await js(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','more-open'); b.setAttribute('data-id','messages'); b.hidden = true; document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
await waitFor(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]')`, 20000);
await js(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]').click()`);
ok('one tap opens the day-after sheet', await waitFor(`document.querySelector('#daBody[data-da-order]')`, 20000));
await js(`(function(){var v=document.querySelector('#daBody [data-act="da-viewall"]'); if (v) v.click(); return 1;})()`);
ok('VIEW ALL opens the list of every day-after text', await waitFor(`document.querySelectorAll('[data-followup]').length > 0`, 20000));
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
     /How did everything go with the firewood, the stacking, and your experience with Bowmanzz\?/.test(copied) && /Is there anything we could have done better\?/.test(copied), copied.slice(0, 260));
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
  ok('  and nobody is asked twice (the next step for the same delivery is the review request)',
     d.data.follow_up.check_in === 'SENT' && d.data.follow_up.step === 'REVIEW_REQUEST', d.data.follow_up);
}
ok('the check-in row leaves the list once it is done (the delivery\'s one row is now its review request)',
   await waitFor(`!document.querySelector('[data-followup="${orderId}"][data-type="FOLLOW_UP"]') && !!document.querySelector('[data-followup="${orderId}"][data-type="REVIEW_REQUEST"]')`, 20000));

/* THE ORDER SHEET SHOWS THE DAY AFTER IN WORDS, WITH ONE BUTTON THAT OPENS IT.
 *
 * It replaces the three-step review conversation and its "Check in first" line: the order sheet says what
 * has happened (checked in, nothing recorded about what they said), what is next (the review request) and
 * opens the one-at-a-time sheet at this customer. */
{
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
  const text = await js(`(document.getElementById('sheetBody')||{}).innerText||''`);
  ok('the order sheet says it was checked in and what is next, with the one button',
     /Checked in/.test(text) && /Nothing recorded about what they said back/.test(text) &&
     await js(`!!document.querySelector('#sheetBody [data-dayafter] [data-act="dayafter-open"]')`), text.slice(0, 400));
  ok('  and the old review-conversation controls are gone',
     await js(`!document.querySelector('[data-act="review-step"], [data-act="review-answer"]')`) && !/Check in first\. The review question comes after\./.test(text));
  await js(`document.querySelector('#sheetBody [data-dayafter] [data-act="dayafter-open"]').click()`);
  ok('  the button opens the day-after sheet at the review request for this customer',
     await waitFor(`document.querySelector('#daBody[data-da-step="REVIEW_REQUEST"][data-da-order="${orderId}"]')`, 15000));
  const msg = await js(`(document.getElementById('daText')||{}).innerText||''`);
  ok('  with the neutral words and the one link', /honest Google review about your experience: https:\/\/g\.page\/r\/CfjM3MezTkQxEBM\/review/.test(msg), msg);
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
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
  ok('  including no reply, which is not a failure, and the problem named for what it does', /NO REPLY/.test(labels) && /CUSTOMER HAS AN ISSUE/.test(labels), labels);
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
  ok('    and it pauses that customer\u2019s review request', await (async () => {
    const d2 = await call('/api/operator/orders/' + orderId);
    return d2.data.follow_up.review_state === 'ISSUE_OPEN' && d2.data.follow_up.step === null;
  })());
}

/* THE CUSTOMER CARD (follow-up-card-1, owner 2026-10-19): the phone, how they paid, and the review mark.
 * A review matched to this delivery shows "Left a review ✓" and no ask. A match whose review is OLDER than the
 * delivery is not about it (the 8/29 imports were matched by name) and is ignored. "They left a review" records the
 * existing ALREADY_REVIEWED answer. */
{
  const card = () => js(`(function(){ var c = document.getElementById('ccCard'); if (!c) return JSON.stringify({ none: true });
    var facts = {}; [].forEach.call(c.querySelectorAll('.cc-fact'), function (f) { facts[f.querySelector('dt').textContent] = f.querySelector('dd').textContent; });
    return JSON.stringify({ order: c.getAttribute('data-order'), kind: c.getAttribute('data-kind'), step: c.getAttribute('data-step'),
      tel: (document.getElementById('ccTel')||{}).textContent || null, facts: facts, label: (document.getElementById('ccStep')||{}).textContent || '',
      reviewed: (document.getElementById('ccReviewed')||{}).textContent || '', question: !!document.getElementById('ccQuestion'),
      text: (document.getElementById('ccText')||{}).textContent || '', hold: (document.getElementById('ccHold')||{}).textContent || '',
      leftBtn: !!c.querySelector('[data-act="cc-reviewed"]'), google: (document.getElementById('ccGoogle')||{}).getAttribute ? document.getElementById('ccGoogle').getAttribute('href') : null }); })()`).then(JSON.parse);
  const open = async (id) => {
    await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); window.__hsfOpenCustomer(${JSON.stringify(id)}); return 1; })()`);
    return waitFor(`(document.getElementById('ccCard')||{getAttribute:function(){return null;}}).getAttribute('data-order') === ${JSON.stringify(id)}`, 20000);
  };
  ok('the customer card opens for Jeffreyzz', await open(orderId));
  let c = await card();
  ok('  with the phone, tap-to-call', /^555-033-\d{4}$/.test(c.tel || ''), c);
  eq('  how they paid, as the driver recorded it', c.facts.Paid, 'Cash');
  ok('  the address and the driver', /9 Follow Rd/.test(c.facts.Address || '') && /^Bowmanzz Followdriver/.test(c.facts.Driver || ''), c.facts);
  ok('  the open problem holds the ask, and says so (no question, no review words)', /reported a problem/.test(c.hold) && !c.question && !c.text, c);

  /* Two more deliveries from yesterday, recorded the way the driver app records them. */
  const plain = (tag, name) => {
    /* One route for both, on a driver of their own: a route is one per driver per day. */
    const oid = 'ord_cfr_' + tag + stamp, rid = 'rte_cfr_' + stamp, sid = 'stp_cfr_' + tag + stamp, did = 'drv_cfr_' + stamp;
    sql(`INSERT OR IGNORE INTO drivers (id, display_name, active, training_status, driver_tier, role, created_at, updated_at)
         VALUES (${lit(did)}, ${lit('Revzz Carddriver')}, 1, 'READY', 1, 'DRIVER', datetime('now'), datetime('now'));`);
    sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status, requested_date, planned_date,
          amount_due_cents, created_at, updated_at, data_mode)
         VALUES (${lit(oid)}, ${lit('cfr' + tag + stamp)}, ${lit(name)}, ${lit('(555) 034-' + String(4000 + tag.charCodeAt(0)))}, ${lit(tag + ' Review Rd, Cumming')},
                 'SOPHOMORE', 'STACKED', 'COMPLETED', ${lit(YESTERDAY)}, ${lit(YESTERDAY)}, 10900, datetime('now'), datetime('now'), 'PRODUCTION');`);
    sql(`INSERT OR IGNORE INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
         VALUES (${lit(rid)}, ${lit(YESTERDAY)}, ${lit(did)}, 'APPROVED', 1, datetime('now'), datetime('now'));`);
    sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, created_at, updated_at)
         VALUES (${lit(sid)}, ${lit(rid)}, ${lit(oid)}, ${tag === 'R' ? 1 : 2}, 'COMPLETE', datetime('now'), datetime('now'));`);
    sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
         VALUES (${lit('ev_cfr_' + tag + stamp)}, ${lit(sid)}, 'COMPLETE', '{"service":"STACKED"}', ${lit(YESTERDAY + 'T18:00:00.000Z')}, ${lit(YESTERDAY + 'T18:00:00.000Z')});`);
    return oid;
  };
  const RITA = plain('R', 'Rita Reviewzz ' + stamp), SAM = plain('S', 'Sam Saidzz ' + stamp);
  REVIEW_FIX.push(RITA, SAM);
  const review = (tag, oid, day) => {
    sql(`INSERT INTO review_events (id, source, reviewer_name, normalized_name, rating, review_text, review_date, imported_at)
         VALUES (${lit('rev_cfr_' + tag + stamp)}, 'GOOGLE', 'Rita R', 'rita r', 5, 'Great wood', ${lit(day)}, datetime('now'));`);
    sql(`INSERT INTO review_matches (id, review_event_id, order_id, status, confidence, created_at)
         VALUES (${lit('rm_cfr_' + tag + stamp)}, ${lit('rev_cfr_' + tag + stamp)}, ${lit(oid)}, 'MATCHED', 'EXACT_UNIQUE', datetime('now'));`);
  };
  /* An August review matched to Rita by name: older than this delivery, so it is not about it. */
  review('old', RITA, '2026-08-29');
  ok('Rita’s card opens', await open(RITA));
  c = await card();
  ok('  a review older than the delivery is ignored: no mark, Step 1 of 3', !c.reviewed && c.label === 'Step 1 of 3: check in' && c.kind === 'send', c);
  ok('  They left a review and Check Google reviews are offered', c.leftBtn && /^https:\/\/g\.page\/r\/CfjM3MezTkQxEBM$/.test(c.google || ''), c);
  await chrome.screenshot('cc-customer-card-390');
  /* Her own review, the day after the wood came. */
  review('new', RITA, BUSINESS_TODAY);
  ok('a review matched to this delivery: the card says Left a review ✓', await open(RITA) && (await card()).reviewed === 'Left a review ✓', await card());
  c = await card();
  ok('  and no review ask: no step 1 or 2, no question, no review words, no They left a review', !/^Step [12]/.test(c.label) && !c.question && !/g\.page/.test(c.text) && !c.leftBtn, c);
  /* STEP 3 (referral-followup-1, owner 2026-10-20): the thank-you is the referral ask, in the owner's words, signed. */
  eq('  what is left is step 3', c.label, 'Step 3 of 3: ask for referrals');
  ok('  the thank-you asks them to share our information, with the website and HSF\u2019s number, signed by Bray',
    c.text === "Hi Ms. Reviewzz, this is Bray with High School Firewood. Thank you so much for the review! Would you be willing to share our information with a couple of friends who might need firewood? Here's our contact info: highschoolfirewood.com, (404) 698-1463.", c.text);
  ok('  no discount and nothing about the driver', !/discount|free|\$|driver|Revzz/i.test(c.text), c.text);
  ok('  no names question before the ask has gone out', !(await js(`!!document.getElementById('ccNamesQ')`)));
  await chrome.screenshot('cc-left-a-review-390');
  /* Copy text, then I sent it: THANK_YOU_SENT and REFERRAL_ASK_SENT, and the card turns to Who did you share it with? */
  await js(`document.querySelector('#ccCard [data-act="cc-copy-text"]').click(); 1`);
  ok('  Copy text asks Did you send it?', await waitFor(`(document.getElementById('ccCard')||{getAttribute:function(){}}).getAttribute('data-phase') === 'ask'`, 10000));
  await js(`document.querySelector('#ccCard [data-act="cc-sent"]').click(); 1`);
  let ritaTypes = [];
  for (let i = 0; i < 60; i++) {
    ritaTypes = (((await call('/api/operator/comms?order_id=' + RITA)).data || {}).events || []).map((e) => e.type);
    if (ritaTypes.includes('THANK_YOU_SENT') && ritaTypes.includes('REFERRAL_ASK_SENT')) break;
    await wait(300);
  }
  ok('  I sent it records the thank-you and the referral ask', ritaTypes.includes('THANK_YOU_SENT') && ritaTypes.includes('REFERRAL_ASK_SENT'), ritaTypes);
  ok('  and the card asks Who did you share it with?, with They gave us names', await waitFor(`/Who did you share it with\?/.test((document.getElementById('ccNamesQ')||{}).textContent||'') && !!document.querySelector('#ccCard [data-act="cc-names"]')`, 20000));
  await js(`document.querySelector('#ccCard [data-act="cc-names"]').click(); 1`);
  ok('  They gave us names opens a name and a phone', await waitFor(`document.querySelectorAll('#ccNames .cc-nm-row').length === 1`, 5000));
  await js(`(function(){ var r = document.querySelector('#ccNames .cc-nm-row'); r.querySelector('.cc-nm-name').value = 'Gina Friendzz'; r.querySelector('.cc-nm-phone').value = '(555) 035-${1000 + (Number(stamp) % 8000)}'; return 1; })()`);
  await js(`document.querySelector('#ccNames [data-act="cc-names-add"]').click(); 1`);
  ok('  Add another keeps what was typed and adds a row', await waitFor(`document.querySelectorAll('#ccNames .cc-nm-row').length === 2 && document.querySelector('#ccNames .cc-nm-name').value === 'Gina Friendzz'`, 5000));
  await js(`(function(){ var r = document.querySelectorAll('#ccNames .cc-nm-row')[1]; r.querySelector('.cc-nm-name').value = 'Hal Friendzz'; r.querySelector('.cc-nm-phone').value = '555-036-${1000 + (Number(stamp) % 8000)}'; return 1; })()`);
  await js(`document.querySelector('#ccNames [data-act="cc-names-save"]').click(); 1`);
  ok('  Save names: both are listed on her card, on Referral leads', await waitFor(`document.querySelectorAll('#ccLeads .cc-lead[data-status="OPEN"]').length === 2`, 20000),
    await js(`(document.getElementById('ccLeads')||{}).textContent||''`));
  const leads = ((await call('/api/operator/referral-leads')).data || {}).leads || [];
  const mine = leads.filter((l) => l.referred_by_order_id === RITA);
  /* (read with the admin token, so signed by the company rather than a person) */
  ok('  each is a lead tied to Rita, with its first text ready', mine.length === 2 && mine.every((l) => /^Rita Reviewzz/.test(l.referred_by) &&
    /^Hi (Gina|Hal), this is High School Firewood\. Rita Reviewzz \d+ thought you might be interested in firewood\./.test(l.draft)), mine);
  for (const l of mine) await call('/api/operator/referral-leads', { body: { lead_id: l.id, action: 'SKIP' } });

  ok('Sam’s card opens at step 1', await open(SAM) && (await card()).label === 'Step 1 of 3: check in');
  await js(`document.querySelector('#ccCard [data-act="cc-reviewed"]').click(); 1`);
  ok('They left a review records it and the mark replaces the ask', await waitFor(`/Left a review/.test((document.getElementById('ccReviewed')||{}).textContent||'')`, 20000) &&
    ((await call('/api/operator/comms?order_id=' + SAM)).data.events || []).some((e) => e.type === 'REVIEW_ALREADY_REVIEWED'),
    ((await call('/api/operator/comms?order_id=' + SAM)).data.events || []).map((e) => e.type));
  c = await card();
  ok('  no check-in, no review ask after it', !c.question && !/^Step [12]/.test(c.label) && !c.leftBtn, c);
  eq('  step 3 is next for Sam', c.label, 'Step 3 of 3: ask for referrals');
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
}
/* Leave them finished: thanked, and the matches no longer pending anything. */
for (const id of REVIEW_FIX) {
  for (const [type, status] of [['FOLLOW_UP_SKIPPED', 'SKIPPED'], ['REVIEW_REQUEST_SENT', 'SENT'], ['THANK_YOU_SENT', 'SENT'], ['REFERRAL_ASK_SENT', 'SENT']]) {
    sql(`INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
         VALUES (${lit('ce_cfrpost_' + type + id)}, ${lit(id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(status)}, datetime('now'), datetime('now'));`);
  }
}
sql(`UPDATE review_matches SET status = 'REJECTED' WHERE id LIKE ${lit('rm_cfr_%' + stamp)};`);
sql(`UPDATE drivers SET active = 0 WHERE id = ${lit('drv_cfr_' + stamp)};`);

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
