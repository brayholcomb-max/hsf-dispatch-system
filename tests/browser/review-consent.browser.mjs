/* CL1.1 — ONE STEP AT A TIME, ON THE SCREEN (2026-09-23; day-after-1).
 *
 * The make-good sheet: one scheduling action, no standalone SAVE THE PRICE, an amount box only
 * when an amount is what you chose. The review request: ONE text with the one link, after a happy
 * answer to the check-in (followup-seq-2, Lyle 2026-10-21; it replaced the ask-first, link-second
 * conversation; those server and screen paths are gone and this suite proves it).
 *
 * 320 / 375 / 390 / 430 and 200% text.
 *
 *   node tests/browser/review-consent.browser.mjs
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

/* ------------------------------------------------- two delivered customers */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9911, count: 1 });
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZCons Driver' + stamp,
  phone: '(555) 099-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY',
  driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, TOKEN = drv.data.device_token;
await giveTruck(call, DRIVER, { capacity_juniors: 8, evidence_note: 'Consent fixture. Not a real measurement.' });
await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mk = async (tag) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'cl11-' + tag + stamp,
    customer_name: 'ZZCons ' + tag + ' ' + tag + 'son ' + stamp, phone: '(555) 091-' + String(1000 + tag.charCodeAt(0)),
    address: tag + ' Consent Rd, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await call('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  return o.data.order_id;
};
const WILLING = await mk('A'), ISSUE = await mk('B');
ok('the day is sent', (await approveDay(call, DAY)).ok);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stops = (cur.data && cur.data.stops) || [];
const stopOf = (o) => (stops.find((s) => s.order_id === o) || {}).stop_id;
for (const o of [WILLING, ISSUE]) {
  await call('/api/driver/events', { token: TOKEN, body: { event_id: randomUUID(),
    route_stop_id: stopOf(o), event_type: 'PAYMENT', payload: { method: 'CASH', verified_amount_cents: 29500 },
    client_created_at: new Date().toISOString() } });
  await call('/api/driver/events', { token: TOKEN, body: { event_id: randomUUID(),
    route_stop_id: stopOf(o), event_type: 'COMPLETE', payload: {}, client_created_at: new Date().toISOString() } });
}
sql(`UPDATE orders SET planned_date = date('now','-2 day'), requested_date = date('now','-2 day')
      WHERE id IN (${lit(WILLING)}, ${lit(ISSUE)})`);
sql(`UPDATE routes SET route_date = date('now','-2 day')
      WHERE id IN (SELECT route_id FROM route_stops WHERE order_id IN (${lit(WILLING)}, ${lit(ISSUE)}))`);
/* The day after counts from COMPLETE: the completion events move back with the delivery (day-after-1). */
sql(`UPDATE completion_events SET client_created_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 day'), server_received_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 day')
      WHERE route_stop_id IN (SELECT id FROM route_stops WHERE order_id IN (${lit(WILLING)}, ${lit(ISSUE)}))`);

/* ------------------------------------------------------------ the server */
const state = async (id) => (await call('/api/operator/orders/' + id)).data.follow_up;
await call('/api/operator/comms', { body: { order_id: WILLING, type: 'FOLLOW_UP_SENT', confirm_sent: true } });
const answered = await call('/api/operator/comms', { body: { order_id: WILLING, outcome: 'NO_REPLY' } });
const w1 = await state(WILLING);
/* followup-seq-2 (Lyle 2026-10-21, the owner's decision): the review ask follows a HAPPY answer to the check-in. A customer
   who has not answered stays on Follow-up texts, waiting, with no review words. */
ok('a customer who never replied waits for their answer: listed, no review words yet',
  answered.status === 200 && w1.step === 'REVIEW_REQUEST' && w1.awaiting_answer === true && !w1.text, w1);
await call('/api/operator/comms', { body: { order_id: WILLING, outcome: 'ALL_GOOD' } });
const w2 = await state(WILLING);
ok('  Happy: the review ask, Lyle\'s words, with the one link, in one message',
  /would you leave us a quick review\? https:\/\/g\.page\/r\/CfjM3MezTkQxEBM\/review Thank you!$/.test(w2.text || '') && (w2.text.match(/g\.page/g) || []).length === 1, (w2.text || '').slice(0, 200));

/* The old three-step server paths are gone, not merely hidden. */
const oldAnswer = await call('/api/operator/comms', { body: { order_id: WILLING, review_answer: 'YES' } });
ok('the old review_answer "yes" round trip no longer exists', oldAnswer.status === 400, oldAnswer.status);
ok('  and the retired review keys are not served', (await call('/api/operator/orders/' + WILLING)).data.review_consent === undefined);

/* The other customer reports a problem: no review request while HSF owes them something. */
await call('/api/operator/comms', { body: { order_id: ISSUE, type: 'FOLLOW_UP_SENT', confirm_sent: true } });
const problem = await call('/api/operator/comms', { body: { order_id: ISSUE, outcome: 'PROBLEM',
  note: 'Half of it was left in the driveway.' } });
const RECOVERY = problem.data && problem.data.service_recovery_id;
ok('a reported problem opens a case and pauses the review request',
  !!RECOVERY && (await state(ISSUE)).review_state === 'ISSUE_OPEN', (await state(ISSUE)).review_state);

/* ------------------------------------------------------------ the screens */
const launch = async () => {
  const chrome = await Chrome.launch('tests/browser/artifacts');
  if (!chrome) return null;
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await chrome.eval(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='CC '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  return chrome;
};
async function waitFor(chrome, cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await chrome.eval(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const fitsAll = async (chrome, name) => {
  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, 844); await wait(450);
    const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok(name + ' ' + w + 'px: no sideways scroll', L.sw <= L.vw + 1, L);
    await chrome.screenshot('cl11-' + name + '-' + w);
  }
  await chrome.setViewport(390, 844);
  await chrome.eval(`document.documentElement.style.fontSize='32px'`); await wait(650);
  const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(name + ' 200% text: still fits', L.sw <= L.vw + 1, L);
  await chrome.screenshot('cl11-' + name + '-390-200');
  await chrome.eval(`document.documentElement.style.fontSize=''`); await wait(300);
};
const sheetText = (chrome) => chrome.eval(`(document.getElementById('sheetBody')||{}).innerText||''`);
const closeSheet = (chrome) => chrome.eval(`(function(){var b=document.querySelector('[data-act="sheet-close"],#sheetClose'); if(b)b.click(); return 1;})()`);

const lyle = await launch();
if (!lyle) { console.log('NOT RUN — Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}`); process.exit(failures ? 1 : 0); }
ok('the app opens', await waitFor(lyle, `!document.getElementById('tabs').hidden`, 60000));
await lyle.goto(API + '/operator/#orders'); await wait(2500);
await waitFor(lyle, `document.getElementById('orderList') !== null`, 20000);

console.log('\n== the make-up sheet ==');
{
  await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','recovery-open');
    b.setAttribute('data-id',${JSON.stringify(RECOVERY)}); document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  ok('it opens', await waitFor(lyle, `document.getElementById('recPrice') !== null`, 15000));
  const t = await sheetText(lyle);
  ok('there is no SAVE THE PRICE button', !/SAVE THE PRICE/i.test(t), t.slice(0, 400));
  ok('  one scheduling action, in business words', /SCHEDULE MAKE-GOOD/.test(t), t.slice(0, 400));
  ok('  and it asks what the customer pays', /What should the customer pay\?/.test(t));
  ok('  the amount box is hidden until an amount is what you chose',
    await lyle.eval(`document.getElementById('recAmountRow').hidden === true`));
  ok('  what HSF owes never renders as a bare symbol', !/What we owe:\s*[×x]\s*$/m.test(t), t.slice(0, 200));
  await fitsAll(lyle, 'make-good-new');

  await lyle.eval(`(function(){var s=document.getElementById('recPrice'); s.value='CUSTOM_PRICE';
    s.dispatchEvent(new Event('change', {bubbles:true})); return 1;})()`);
  await wait(400);
  ok('choosing a custom amount reveals the amount box',
    await lyle.eval(`document.getElementById('recAmountRow').hidden === false`));
  await lyle.screenshot('cl11-make-good-custom-390');
  await lyle.eval(`(function(){var s=document.getElementById('recPrice'); s.value='COMPLIMENTARY';
    s.dispatchEvent(new Event('change', {bubbles:true})); return 1;})()`);
  await wait(400);
  ok('  and choosing free hides it again',
    await lyle.eval(`document.getElementById('recAmountRow').hidden === true`));
  await lyle.screenshot('cl11-make-good-free-390');
  ok('settling it another way is separate from scheduling, and cancel is still the rare one',
    /MARK IT SETTLED/.test(t) && /CANCEL THIS MAKE-UP/.test(t) && /Resolved with customer/.test(t));
  await closeSheet(lyle);
}

console.log('\n== the review request ==');
{
  /* The customer whose check-in is done: the day-after sheet, opened at their review request. */
  await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','dayafter-open');
    b.setAttribute('data-id',${JSON.stringify(WILLING)}); document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  ok('it opens at the step this customer is actually at',
    await waitFor(lyle, `document.querySelector('#daBody[data-da-step="REVIEW_REQUEST"][data-da-order="${WILLING}"]')`, 15000));
  const t = await sheetText(lyle);
  ok('  there is no policy paragraph about Google on the screen', !/never asks for a rating|never picks who to ask/i.test(t), t.slice(0, 300));
  ok('  the one link is in the one message', (t.match(/g\.page\/r\/CfjM3MezTkQxEBM\/review/g) || []).length === 1, t.slice(0, 300));
  ok('  and the message carries no em dash', !/—/.test(t), t.slice(0, 300));
  ok('  nothing about asking first, a yes, or a second message (the three-step conversation is gone)',
    !/willing to leave|after they say yes|THEY SAID YES|COPY THE TEXT/.test(t), t.slice(0, 300));
  await fitsAll(lyle, 'review-request');
  await lyle.eval(`(function(){var s=document.getElementById('opSheet'); if(s) s.remove(); return 1;})()`);

  /* The customer with an open issue: their delivery has no day-after step at all. */
  const gone = (await call('/api/operator/messages?type=DAY_AFTER')).data.items.every((i) => i.order_id !== ISSUE);
  ok('a customer who is owed something has no review request and no link anywhere in the queue', gone);
  await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','dayafter-open');
    b.setAttribute('data-id',${JSON.stringify(ISSUE)}); document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  await wait(2000);
  const blocked = await lyle.eval(`(document.getElementById('daText')||{}).innerText||''`);
  ok('  and opening the sheet at them shows nobody else\'s words as theirs',
    !/g\.page/.test(blocked) || !/ZZCons B/i.test(await lyle.eval(`(document.getElementById('daHead')||{}).innerText||''`)), blocked.slice(0, 200));
  await lyle.screenshot('cl11-review-issue-open-390');
}
lyle.close();

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
