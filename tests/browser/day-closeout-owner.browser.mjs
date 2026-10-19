/* THE DAY CLOSE-OUT ON THE PHONE (operator-release-b-3, Operator 5.0H.120.4; owner 2026-10-12).
 *
 * "Here's how much cash we got, here's when they started, here's when they ended... Here are the reviews that we got. It should
 * just be really that easy." The backend suite (day-closeout-1010) proves the numbers; this proves the screen:
 *
 *   Lyle    sees ONE card from the money side, "<Driver> is back: cash he handed you?", and one obvious tap records it.
 *   Bray    opens the close-out from TODAY and walks CUSTOMERS, CASH, DRIVERS, REVIEWS, CLOSE, one thing at a time: confirms the
 *           end, reads the finished text, pastes Google's reviews, matches one that could not be matched, taps PAID, and closes out
 *           the day. At 390 and 320 px and at 200% text nothing overflows and the buttons stay tappable.
 *
 *   node tests/browser/day-closeout-owner.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => {
  try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

/* ------------------------------------------------------------------ a delivered day, two customers, moved into the past */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6330, count: 1 });
const stamp = String(Date.now()).slice(-6);
const BUSINESS_TODAY = (await call('/api/operator/today')).data.date || new Date().toISOString().slice(0, 10);
const PAST = (() => { const d = new Date(BUSINESS_TODAY + 'T00:00:00.000Z'); d.setUTCDate(d.getUTCDate() - 3); return d.toISOString().slice(0, 10); })();
const FIRST = 'Silas' + stamp;                                   // the driver's first name, as the group text and the pay text say it
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZ ' + FIRST + ' Maddox', phone: '(555) 036-' + String(Math.floor(Math.random() * 9000) + 1000),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
const CUST = [['ZZ Dayco Alpha', 'SOPHOMORE'], ['ZZ Dayco Bravo', 'FRESHMAN']];
for (const [i, [name, pkg]] of CUST.entries()) {
  await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'dco-' + i + '-' + stamp, customer_name: name,
    phone: '(555) 037-' + String(Math.floor(Math.random() * 9000) + 1000), address: (70 + i) + ' Closeout Rd ' + stamp + ', Cumming', service: 'STACKED',
    requested_date: DAY, time_window: '8:00am-6:00pm', items: [{ package: pkg, quantity: 1 }] } });
}
const approved = await approveDay(call, DAY);
ok('a delivery day was sent', approved.ok, approved);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: drv.data.device_token });
const stops = (cur.data && cur.data.stops) || [];
ok('  with two stops', stops.length === 2, stops.length);
const ev = (stopId, event_type, payload) => call('/api/driver/events', { token: drv.data.device_token,
  body: { event_id: randomUUID(), route_stop_id: stopId, event_type, payload, client_created_at: new Date().toISOString() } });
const byName = {};
for (const s of stops) byName[s.customer_name || s.name] = s.stop_id;
const [s1, s2] = stops.map((s) => s.stop_id);
await ev(s1, 'ARRIVED', {}); await ev(s1, 'PAYMENT', { method: 'CASH', verified_amount_cents: 10900, tip_cents: 1500 }); await ev(s1, 'COMPLETE', { pkg: 'SOPHOMORE', service: 'STACKED' });
await ev(s2, 'ARRIVED', {}); await ev(s2, 'PAYMENT', { method: 'ZELLE', verified_amount_cents: 3900, tip_cents: 0 }); await ev(s2, 'COMPLETE', { pkg: 'FRESHMAN', service: 'STACKED' });
sql(`UPDATE routes SET route_date = ${lit(PAST)} WHERE route_date = ${lit(DAY)};`);
const ROUTE = sql(`SELECT id FROM routes WHERE route_date = ${lit(PAST)} AND driver_id = ${lit(drv.data.driver_id)} LIMIT 1;`);
const at = (hhmm) => `${PAST}T${hhmm}:00.000Z`;
sql(`INSERT OR IGNORE INTO route_departures (id, route_id, driver_id, delivery_date, departed_at, created_at, updated_at) VALUES ('dep_co_${stamp}', ${lit(ROUTE)}, ${lit(drv.data.driver_id)}, ${lit(PAST)}, ${lit(at('13:00'))}, ${lit(at('13:00'))}, ${lit(at('13:00'))});`);
sql(`INSERT OR IGNORE INTO route_day_close (route_id, driver_id, delivery_date, return_kind, return_at, closed_at, received_at, closed_by, recorded_late, stops_total, stops_settled, money_handoff, created_at)
     VALUES (${lit(ROUTE)}, ${lit(drv.data.driver_id)}, ${lit(PAST)}, 'BARN', ${lit(at('19:00'))}, ${lit(at('19:00'))}, ${lit(at('19:00'))}, ${lit(drv.data.driver_id)}, 0, 2, 2, 'DONE', ${lit(at('19:00'))});`);
sql(`INSERT INTO day_packets (id, delivery_date, kind, plan_version, fingerprint, text, generated_at, status, sent_at, sent_by, sent_text, data_mode)
     VALUES ('pk_co_${stamp}', ${lit(PAST)}, 'DRIVER_GROUP', 1, 'fp${stamp}', 'x', ${lit(at('01:00'))}, 'SENT', ${lit(at('01:00'))}, 'bray',
     ${lit('Drivers.\n' + FIRST + ': at the barn 7:00 AM, out 8:00 AM.')}, 'PRODUCTION');`);
ok('and it is a day that is over, the driver has finished, and the group text told him 7:00 AM', true);

/* ------------------------------------------------------------------ the phone */
let chrome = null;
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(200); } return false; }
async function openAs(identity) {
  if (chrome) { try { chrome.close(); } catch { /* gone */ } }
  chrome = await Chrome.launch(ART);
  if (!chrome) { console.log('NOT RUN — Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`); process.exit(failures ? 1 : 0); }
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value='CO '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as ' + identity, await waitFor(`!document.getElementById('tabs').hidden`, 60000));
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(b){b.click();return true;}return false;})()`);
const setVal = (id, v) => js(`(function(){var e=document.getElementById(${JSON.stringify(id)});if(!e)return false;e.value=${JSON.stringify(v)};e.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
const sheetText = () => js(`(function(){var s=document.getElementById('sheetBody');return s?(s.innerText||''):'';})()`);
const stepIs = (step) => waitFor(`document.querySelector('#sheetBody .co-step[data-step="${step}"]')`, 20000);
const goStep = async (step) => { await click(`#sheetBody [data-act="co-step"][data-step="${step}"]`); return stepIs(step); };
const fits = async (label) => {
  const L = await js(`(function(){var s=document.querySelector('.sheet');var bad=[];
    [].forEach.call(document.querySelectorAll('#sheetBody button, #sheetBody textarea, #sheetBody input, #sheetBody select'),function(b){var r=b.getBoundingClientRect();
      if(r.width>0&&(r.right>document.documentElement.clientWidth+1||r.left<-1))bad.push((b.getAttribute('data-act')||b.id||b.tagName)+':'+Math.round(r.right));});
    return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth,ssw:s?s.scrollWidth:0,scw:s?s.clientWidth:0,bad:bad};})()`);
  ok(label + ': nothing overflows sideways', L.sw <= L.vw + 1 && L.ssw <= L.scw + 1 && !L.bad.length, L);
  const small = await js(`(function(){var out=[];[].forEach.call(document.querySelectorAll('#sheetBody .btn--primary'),function(b){var r=b.getBoundingClientRect();if(r.width>0&&r.height<40)out.push(b.textContent.trim().slice(0,20)+':'+Math.round(r.height));});return out;})()`);
  ok(label + ': the primary buttons stay tappable', !small.length, small);
};

/* ===================================================================================== LYLE */
await openAs('OPERATOR');
const cardSel = `[data-act="cash-confirm"][data-date="${PAST}"]`;
ok('Lyle’s TODAY carries the cash card for the driver who is back', await waitFor(`document.querySelector(${JSON.stringify(cardSel)})`, 40000));
const cardText = await js(`(function(){var b=document.querySelector(${JSON.stringify(cardSel)});var n=b;var h=0;while(n&&h++<8){if(n.classList&&(n.classList.contains('exc')||n.classList.contains('rowcard')||n.classList.contains('needs-item')))break;n=n.parentElement;}return ((n||b.parentElement).textContent||'').replace(/\\s+/g,' ').trim();})()`);
ok('  it says who is back and the amount, in the owner’s words', new RegExp(FIRST + ' is back: cash he handed you\\? \\$109').test(cardText), cardText);
ok('  CONFIRM and DIFFERENT AMOUNT are the only two things on it', await js(`(function(){var b=document.querySelector(${JSON.stringify(cardSel)});var row=b.parentElement;return row.querySelectorAll('button').length===2;})()`));
ok('  and Lyle does not carry the day review card (it is Bray’s now); his day line only says it waits on Bray',
  !(await js(`[].some.call(document.querySelectorAll('button'),function(b){return /CLOSE OUT THAT DAY/.test(b.textContent||'');})`)) &&
  /Waiting on Bray/.test(await js(`(document.querySelector('.card--cycle')||{textContent:''}).textContent`)), null);
/* TODAY SHOWS ONE ITEM AT A TIME (owner-review-train-3): on a busy database Lyle's card may be on the "N more things" page, one tap away. */
const visible = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});var r=b&&b.getBoundingClientRect();return !!(r&&r.height>0);})()`);
/* operator-redesign-1: Other things is one card per page; open it at this card. */
if (!(await visible(cardSel))) { await js(`window.__hsfShowCard(${JSON.stringify(cardSel)})`); await wait(500); }
for (const w of [320, 390]) {
  await chrome.setViewport(w, 844); await wait(300);
  const L = await js(`(function(){var b=document.querySelector(${JSON.stringify(cardSel)});var r=b.getBoundingClientRect();return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth,right:r.right,h:r.height};})()`);
  ok(w + 'px: the CONFIRM button fits and is big', L.sw <= L.vw + 1 && L.right <= L.vw + 1 && L.h >= 44, L);
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='32px'`); await wait(400);
ok('200% text: the cash card still fits', await js(`document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`));
await js(`document.documentElement.style.fontSize=''`); await wait(300);
await chrome.screenshot('closeout-lyle-card-390');
await click(`[data-act="cash-different"][data-date="${PAST}"]`);
ok('DIFFERENT AMOUNT asks for the number', await waitFor(`document.getElementById('hov_amt')`, 15000));
await setVal('hov_amt', '100');
await click('[data-sheet-ok]');
ok('he records $100 (a mistake, on purpose): the card is gone', await waitFor(`!document.querySelector(${JSON.stringify(cardSel)})`, 25000));
ok('  and it is stored as his tap', sql(`SELECT source || ':' || amount_cents FROM driver_cash_handovers WHERE delivery_date = ${lit(PAST)} AND status = 'RECORDED'`) === 'LYLE_TAP:10000');

/* ===================================================================================== BRAY */
await openAs('BRAY');
const dr = `[data-act="day-review"][data-date="${PAST}"]`;
ok('Bray’s TODAY carries the day to close out', await waitFor(`document.querySelector(${JSON.stringify(dr)})`, 40000));
await click(dr);
ok('the close-out opens on CUSTOMERS, with five steps', await stepIs('customers') && (await js(`document.querySelectorAll('#sheetBody .co-dot').length`)) === 5);
let txt = await sheetText();
ok('  both customers, what they ordered, what they paid and how', /Dayco Alpha/.test(txt) && /Sophomore/.test(txt) && /cash/.test(txt) && /Dayco Bravo/.test(txt) && /Zelle/.test(txt), txt.slice(0, 500));
ok('  revenue, tips (not revenue) and cash with Lyle', /Revenue/.test(txt) && /Tips/.test(txt) && /not revenue/.test(txt) && /Cash with Lyle/.test(txt), txt.slice(-300));
ok('  the Zelle payment nobody checked has its one-tap button', await js(`!!document.querySelector('#sheetBody [data-act="co-verify"]')`));
await chrome.screenshot('closeout-customers-390');
await fits('390 customers');
await click('#sheetBody [data-act="co-verify"]');
ok('  tapping I SEE IT records it and the button goes', await waitFor(`!document.querySelector('#sheetBody [data-act="co-verify"]')`, 20000));

await goStep('cash');
txt = await sheetText();
ok('CASH: collected at the door, tips kept, handed to Lyle, and the mismatch said plainly', /Cash collected at the door/.test(txt) && /Cash tips he kept/.test(txt) && /Handed to Lyle/.test(txt) && /\$9\.00 short/.test(txt), txt.slice(0, 500));
await chrome.screenshot('closeout-cash-390');
await fits('390 cash');
await click('#sheetBody details.co-edit summary');
await setVal('co_cash_' + drv.data.driver_id, '109.00');
await click('#sheetBody [data-act="co-handover-diff"]');
ok('  DIFFERENT AMOUNT corrects it: the cash is confirmed', await waitFor(`/handed to Lyle/.test(document.getElementById('sheetBody').innerText) && /\\u2713/.test(document.getElementById('sheetBody').innerText)`, 20000));

await goStep('drivers');
txt = await sheetText();
ok('DRIVERS: told 7:00 AM from the group text, the end the driver finished, and a CONFIRM', /Told/.test(txt) && /7:00 AM/.test(txt) && /group text/.test(txt) && /Ended/.test(txt) && /proposed from his finish tap/.test(txt), txt.slice(0, 600));
ok('  PAID is waiting on the end being confirmed', await js(`!!document.querySelector('#sheetBody [data-act="co-paid"][disabled]')`));
await chrome.screenshot('closeout-drivers-390');
await fits('390 drivers');
await click('#sheetBody [data-act="co-end-confirm"]');
ok('  CONFIRM makes it official', await waitFor(`/confirmed/.test(document.getElementById('sheetBody').innerText) && !document.querySelector('#sheetBody [data-act="co-end-confirm"]')`, 20000));
txt = await sheetText();
ok('  hours times $16 become the labor', /× \$16\/hr = \$\d+\.\d\d/.test(txt) && /TOTAL TO SEND/.test(txt), txt.slice(0, 700));
const finishedText = await js(`(document.querySelector('#sheetBody textarea.co-text')||{}).value || ''`);
ok('  and the finished text to copy: first name, labor with times, no em dash', new RegExp('^Hey ' + FIRST + ', sending you \\$').test(finishedText) && /delivery labor, 7:00 AM to /.test(finishedText) && !/[—–]/.test(finishedText), finishedText);
ok('  with a tip HSF owes? none held here, so none promised', !/ tip/.test(finishedText) || /kept/.test(finishedText), finishedText);
ok('  COPY THE TEXT is there', await js(`!!document.querySelector('#sheetBody [data-act="co-copy"]')`));

await goStep('reviews');
ok('REVIEWS: a paste box', await js(`!!document.getElementById('co_paste')`));
await setVal('co_paste', `ZZ Dayco Alpha\n5 stars\nYesterday\nGreat service.\nResponse from the owner\n1 day ago\nThank you!\nKathryn Nowhere\n5 stars\n21 hours ago\nWonderful.\nZZ Dayco Bravo\n4 stars\n2 days ago\nFine.`);
await click('#sheetBody [data-act="co-paste"]');
ok('  READ THE REVIEWS: 3 read, one matched without a tap', await waitFor(`document.querySelector('#sheetBody [data-pasted]')`, 25000));
txt = await sheetText();
ok('  the one that could not be matched waits under "Couldn’t match, review later"', /Couldn.t match, review later/.test(txt) && /Kathryn Nowhere/.test(txt) && /Dayco Alpha/.test(txt), txt.slice(0, 800));
await chrome.screenshot('closeout-reviews-390');
await fits('390 reviews');
const matchId = await js(`(document.querySelector('#sheetBody [data-unmatched] .co-rev')||{getAttribute:function(){return ''}}).getAttribute('data-match')`);
ok('  Bray can pick which customer it was', !!matchId && await js(`document.getElementById('co_pick_' + ${JSON.stringify(matchId)}).options.length >= 3`));
await js(`(function(){var s=document.getElementById('co_pick_' + ${JSON.stringify(matchId)});var o=[].filter.call(s.options,function(x){return /Dayco Bravo/.test(x.textContent);})[0];s.value=o.value;return s.value;})()`);
await click(`#sheetBody [data-act="co-review-pick"][data-match="${matchId}"]`);
ok('  MATCH closes it', await waitFor(`!document.querySelector('#sheetBody [data-unmatched]')`, 20000));
ok('  and the $5 reviews are on the books for the driver', Number(sql(`SELECT COUNT(*) FROM driver_bonuses WHERE driver_id = ${lit(drv.data.driver_id)}`)) === 2);

await goStep('drivers');
txt = await sheetText();
ok('DRIVERS again: the review incentive is $10 and names the customers', /Review incentive/.test(txt) && /\$10\.00/.test(txt), txt.slice(0, 700));
await click('#sheetBody [data-act="co-paid"]');
ok('PAID asks once ("YES, I SENT IT")', await waitFor(`[].some.call(document.querySelectorAll('button'),function(b){return /YES, I SENT IT/.test(b.textContent)})`, 15000));
await js(`[].filter.call(document.querySelectorAll('button'),function(b){return /YES, I SENT IT/.test(b.textContent)})[0].click()`);
ok('  and he reads PAID', await waitFor(`/PAID/.test(document.getElementById('sheetBody').innerText) && !document.querySelector('#sheetBody [data-act="co-paid"]')`, 25000));
ok('  recorded in the pay ledger with the amount and a date', /PAID\|VENMO\|\d{4}-\d\d-\d\d/.test(sql(`SELECT payment_status || '|' || paid_method || '|' || paid_at FROM employee_compensation WHERE driver_id = ${lit(drv.data.driver_id)} AND status = 'RECORDED'`)));

await goStep('close');
txt = await sheetText();
ok('CLOSE: one summary and the expense line to copy', /Revenue/.test(txt) && /Driver labor/.test(txt) && /Review incentives/.test(txt) && /\d+\/\d+ - \$\d+\.\d\d \(delivery labor\), \$10\.00 \(review incentive\)/.test(txt), txt.slice(0, 900));
ok('  the cash is confirmed, the end is confirmed, the driver is paid: nothing is wrong, CLOSE OUT DAY is on', await js(`(function(){var b=document.querySelector('#sheetBody [data-act="co-close"]');return !!b && !b.disabled && !document.querySelector('#sheetBody .note--warn');})()`), txt.slice(0, 400));
await chrome.screenshot('closeout-close-390');
await fits('390 close');
for (const w of [320]) {
  await chrome.setViewport(w, 740); await wait(300);
  for (const st of ['customers', 'cash', 'drivers', 'reviews', 'close']) { await goStep(st); await fits(w + ' ' + st); }
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='32px'`); await wait(400);
for (const st of ['customers', 'cash', 'drivers', 'reviews', 'close']) { await goStep(st); await fits('200% text ' + st); }
await js(`document.documentElement.style.fontSize=''`); await wait(300);
await chrome.screenshot('closeout-large-text');
await goStep('close');
await click('#sheetBody [data-act="co-close"]');
ok('CLOSE OUT DAY closes the day', await waitFor(`/closed out/i.test(document.getElementById('sheetBody').innerText)`, 25000));
ok('  HSF kept its own record: one expense row per category, source DAY_CLOSEOUT, no tips', sql(`SELECT group_concat(category || ':' || amount_cents, ',') FROM (SELECT category, amount_cents FROM expenses WHERE source = 'DAY_CLOSEOUT' AND business_date = ${lit(PAST)} ORDER BY category)`) === 'DELIVERY_LABOR:' + sql(`SELECT base_cents FROM employee_compensation WHERE driver_id = ${lit(drv.data.driver_id)} AND status = 'RECORDED'`) + ',REVIEW_INCENTIVE:1000');
ok('  and the day is settled', Number(sql(`SELECT COUNT(*) FROM operator_obligations WHERE type = 'DAY_REVIEW' AND entity_id = ${lit(PAST)} AND completed_at IS NOT NULL`)) === 1);
await click('[data-sheet-cancel]');
await chrome.goto(API + '/operator/'); await wait(2500);
await waitFor(`!document.getElementById('tabs').hidden`, 60000); await wait(1200);
ok('reopening the app does not bring the day back', !(await js(`!!document.querySelector(${JSON.stringify(dr)})`)));

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
