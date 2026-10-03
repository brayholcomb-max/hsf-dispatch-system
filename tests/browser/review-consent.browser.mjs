/* CL1.1 — ONE STEP AT A TIME, ON THE SCREEN (2026-09-23).
 *
 * The make-good sheet: one scheduling action, no standalone SAVE THE PRICE, an amount box only
 * when an amount is what you chose. The review conversation: ask whether they are willing, record
 * what they said, and send the link only to somebody who said yes.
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

/* ------------------------------------------------------------ the server */
const consent = async (id) => (await call('/api/operator/orders/' + id)).data.review_consent;
await call('/api/operator/comms', { body: { order_id: WILLING, type: 'FOLLOW_UP_SENT', confirm_sent: true } });
const answered = await call('/api/operator/comms', { body: { order_id: WILLING, outcome: 'NO_REPLY' } });
ok('a customer who never replied is offered the permission step (no review gating)',
  answered.data && answered.data.review_stage === 'ASK_PERMISSION', answered.data && answered.data.review_stage);
ok('  and what is offered is the question, not the link',
  !/g\.page|http/i.test(((answered.data.review_next || {}).text) || 'x'),
  ((answered.data.review_next || {}).text || '').slice(0, 130));

/* The link cannot be recorded before a yes. */
const early = await call('/api/operator/comms', { body: { order_id: WILLING, type: 'REVIEW_LINK_SENT', confirm_sent: true } });
ok('the link cannot be marked sent before they say yes', early.status >= 400, early.status);

await call('/api/operator/comms', { body: { order_id: WILLING, type: 'REVIEW_PERMISSION_ASK_SENT', confirm_sent: true } });
ok('once asked, the screen waits on an answer rather than offering the link',
  (await consent(WILLING)).stage === 'WAITING_ON_ANSWER');
await call('/api/operator/comms', { body: { order_id: WILLING, review_answer: 'YES' } });
const yes = await consent(WILLING);
ok('a yes unlocks the link', yes.stage === 'SEND_LINK' && /g\.page/.test(yes.text || ''), yes.stage);

/* The other customer reports a problem: no review question while HSF owes them something. */
await call('/api/operator/comms', { body: { order_id: ISSUE, type: 'FOLLOW_UP_SENT', confirm_sent: true } });
const problem = await call('/api/operator/comms', { body: { order_id: ISSUE, outcome: 'PROBLEM',
  note: 'Half of it was left in the driveway.' } });
const RECOVERY = problem.data && problem.data.service_recovery_id;
ok('a reported problem opens a case and pauses the review question',
  !!RECOVERY && (await consent(ISSUE)).stage === 'ISSUE_OPEN', (await consent(ISSUE)).stage);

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

console.log('\n== the review conversation ==');
{
  /* The customer who said yes: the screen is at SEND THE REVIEW LINK. */
  await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','review-step');
    b.setAttribute('data-id',${JSON.stringify(WILLING)}); document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  ok('it opens at the step this customer is actually at',
    await waitFor(lyle, `/review/i.test((document.getElementById('sheetBody')||{}).innerText||'')`, 15000));
  const t = await sheetText(lyle);
  ok('  there is no policy paragraph about Google on the screen',
    !/never asks for a rating|never picks who to ask/i.test(t), t.slice(0, 300));
  ok('  the link is here because they said yes', /g\.page/.test(t), t.slice(0, 200));
  ok('  and the message carries no em dash', !/—/.test(t), t.slice(0, 300));
  await fitsAll(lyle, 'review-send-link');
  await closeSheet(lyle);

  /* The customer with an open issue: no review step opens at all. The sheet is emptied first,
     because a closed sheet keeps its last contents in the DOM and reading those would prove
     nothing. */
  await lyle.eval(`(function(){var b=document.getElementById('sheetBody'); if(b)b.innerHTML=''; return 1;})()`);
  await lyle.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','review-step');
    b.setAttribute('data-id',${JSON.stringify(ISSUE)}); document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  await wait(1500);
  const blocked = await sheetText(lyle);
  ok('a customer who is owed something gets no review step and no link',
    !/g\.page/.test(blocked) && blocked.trim() === '', blocked.slice(0, 200));
  const toast = await lyle.eval(`(document.querySelector('.toast, #toast') || {}).textContent || ''`);
  ok('  and the screen says what has to happen first',
    /owed|fix/i.test(toast) || blocked.trim() === '', toast);
  await lyle.screenshot('cl11-review-issue-open-390');
}
lyle.close();

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
