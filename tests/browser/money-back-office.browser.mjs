/* MB1 — THE DAY'S MONEY, ON THE SCREEN (2026-09-22).
 *
 * One real Saturday on the dev server: four deliveries, one paid in cash and counted at the door,
 * one paid in cash with nobody recording how much, one paid by Venmo, one nobody has paid. The
 * driver finishes the day. Then the money screen is read and looked at: what is still out, what
 * is in the house waiting to be deposited, what HSF owes the driver, and what is simply unknown.
 *
 * 320 / 375 / 390 / 430 and 200% text.
 *
 *   node tests/browser/money-back-office.browser.mjs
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

/* ---------------------------------------------------------------- the day */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9411, count: 1 });
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZMoney Driver' + stamp,
  phone: '(555) 094-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY',
  driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, TOKEN = drv.data.device_token;
await giveTruck(call, DRIVER, { capacity_juniors: 8, evidence_note: 'Money fixture. Not a real measurement.' });
await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mk = async (tag) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'mb1-' + tag + stamp,
    customer_name: 'ZZMoney ' + tag + ' ' + tag + 'son ' + stamp, phone: '(555) 095-' + String(1000 + tag.charCodeAt(0)),
    address: tag + ' Money Rd, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await call('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  return o.data.order_id;
};
const COUNTED = await mk('A'), UNCOUNTED = await mk('B'), VENMO = await mk('C'), UNPAID = await mk('D');
ok('the day is sent', (await approveDay(call, DAY)).ok);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stops = (cur.data && cur.data.stops) || [];
const stopOf = (o) => (stops.find((s) => s.order_id === o) || {}).stop_id;
const due = (o) => Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stopOf(o))}`));
const event = (o, type, payload) => call('/api/driver/events', { token: TOKEN, body: { event_id: randomUUID(),
  route_stop_id: stopOf(o), event_type: type, payload, client_created_at: new Date().toISOString() } });

await event(COUNTED, 'PAYMENT', { method: 'CASH', verified_amount_cents: due(COUNTED), tip_cents: 2000 });
await event(UNCOUNTED, 'PAYMENT', { method: 'CASH' });
await event(VENMO, 'PAYMENT', { method: 'VENMO', verified_amount_cents: due(VENMO) });
for (const o of [COUNTED, UNCOUNTED, VENMO, UNPAID]) await event(o, 'COMPLETE', {});
const closedAt = new Date().toISOString();
await call('/api/driver/day-close', { token: TOKEN, body: { route_id: sql(`SELECT id FROM routes WHERE route_date = ${lit(DAY)} AND driver_id = ${lit(DRIVER)} AND status = 'APPROVED'`),
  closed_at: closedAt, return_kind: 'BARN', return_at: closedAt, money_handoff: 'DONE',
  property_handoff: 'DONE', stops_total: 4, stops_settled: 4, write_key: 'mb1:' + stamp } });

/* -------------------------------------------------------------- the answer */
const dayMoney = async () => (await call('/api/operator/day-money?date=' + DAY)).data;
let m = await dayMoney();
ok('the day knows what is still out, in three different ways',
  m.open.with_driver_deliveries >= 1 && m.open.awaiting_verification_deliveries >= 1 && m.open.customer_owes_deliveries === 1,
  [m.open.with_driver_deliveries, m.open.awaiting_verification_deliveries, m.open.customer_owes_deliveries]);
ok('a delivery nobody counted is counted, never priced', m.open.unknown_collection_deliveries === 1 &&
  m.cash.with_drivers[0].counted_cents === due(COUNTED), [m.open.unknown_collection_deliveries, m.cash.with_drivers]);
ok('the tip is his, and is not business cash', m.drivers[0].tips_kept_cents === 2000 &&
  m.cash.with_drivers_counted_cents === due(COUNTED), [m.drivers[0].tips_kept_cents, m.cash.with_drivers_counted_cents]);
ok('a day with no departure cannot be paid, and says why', m.drivers[0].pay_state === 'HOURS_NEED_REVIEW' ||
  m.drivers[0].hours.minutes !== null, m.drivers[0].hours);

/* The business counts the cash in: it leaves the driver and becomes cash in the house. */
await call('/api/operator/money', { body: { route_stop_id: stopOf(COUNTED), action: 'CASH_RECEIVED' } });
m = await dayMoney();
ok('counting it in moves it from the driver to the house, once',
  m.cash.with_drivers_counted_cents === 0 && m.cash.to_deposit_cents === due(COUNTED),
  [m.cash.with_drivers_counted_cents, m.cash.to_deposit_cents]);

/* ------------------------------------------------------------- the screens */
const launch = async (identity) => {
  const chrome = await Chrome.launch('tests/browser/artifacts');
  if (!chrome) return null;
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await chrome.eval(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value='MB '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  return chrome;
};
async function waitFor(chrome, cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await chrome.eval(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const fitsAll = async (chrome, name, extra) => {
  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, 844); await wait(500);
    const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok(name + ' ' + w + 'px: no sideways scroll', L.sw <= L.vw + 1, L);
    if (extra) ok(name + ' ' + w + 'px: ' + extra.label, await chrome.eval(extra.expr));
    await chrome.screenshot('mb1-' + name + '-' + w);
  }
  await chrome.setViewport(390, 844);
  await chrome.eval(`document.documentElement.style.fontSize='32px'`); await wait(700);
  const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(name + ' 200% text: still fits', L.sw <= L.vw + 1, L);
  await chrome.screenshot('mb1-' + name + '-390-200');
  await chrome.eval(`document.documentElement.style.fontSize=''`); await wait(300);
};

console.log('\n== BRAY: the day’s money ==');
const bray = await launch('BRAY');
if (!bray) { console.log('NOT RUN — Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}`); process.exit(failures ? 1 : 0); }
ok('the app opens', await waitFor(bray, `!document.getElementById('tabs').hidden`, 60000));
/* The app's own way to a day: the deep link the cards use, then the money screen. The money
   screen reads the day the operator is looking at, so the date has to be adopted first. */
await bray.goto(API + '/operator/#day:' + DAY); await wait(2500);
await bray.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','go-money');
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
ok('the money screen opens', await waitFor(bray, `document.getElementById('dmBody') !== null`, 20000));
/* owner-review-train-3: the day's details are behind one tap on MONEY; this suite reads them, so it opens them. */
await bray.eval(`(function(){ var d=document.getElementById('moneyDetails'); if(d) d.open=true; return !!d; })()`);
await waitFor(bray, `!/Loading/.test((document.getElementById('dmBody')||{}).innerText||'')`, 20000);
const dm = async () => bray.eval(`(document.getElementById('dmBody')||{}).innerText||''`);
{
  const t = await dm();
  ok('it answers the five questions in the owner’s order',
    /HSF money/.test(t) && /Cash to deposit/.test(t) && /Driver pay/.test(t) && /Unknown/.test(t), t.slice(0, 300));
  ok('  unknown looks unknown, and is never a dollar figure', /no collected figure/.test(t), t.slice(0, 400));
  ok('  a tip is named as the driver’s', /Tips he keeps/.test(t) || /tips are the driver/i.test(t), t.slice(0, 600));
  ok('  no raw cents, ISO dates or code words on the screen',
    !/\d{4}-\d{2}-\d{2}T|_[A-Z]{3,}|undefined|NaN|cents/.test(t), t.slice(0, 600));
  ok('  one primary action', await bray.eval(`document.querySelectorAll('#dmBody .btn--primary').length === 1`));
}
await fitsAll(bray, 'day-money', { label: 'the money answer is on the screen',
  expr: `/HSF money/.test((document.getElementById('dmBody')||{}).innerText||'')` });

console.log('\n== depositing what is in the house ==');
{
  ok('the deposit button says the amount', await bray.eval(
    `/DEPOSIT \\$/.test((document.querySelector('[data-act="dm-deposit"]')||{}).textContent||'')`));
  await bray.eval(`document.querySelector('[data-act="dm-deposit"]').click(); 1`);
  await wait(2500);
  const after = await dayMoney();
  ok('depositing empties the queue and records it', after.cash.to_deposit_cents === 0 &&
    Number(sql(`SELECT COUNT(*) FROM cash_custody WHERE held_by_kind = 'DEPOSITED' AND deposited_at IS NOT NULL`)) >= 1,
    after.cash.to_deposit_cents);
  await bray.screenshot('mb1-cash-deposited-390');
  const t = await dm();
  ok('  and the screen stops asking for it', /nothing waiting/.test(t), t.slice(0, 300));
}

console.log('\n== the driver’s settlement ==');
{
  const t = await dm();
  ok('each driver has his own card', /ZZMoney Driver/.test(t), t.slice(0, 200));
  ok('  business cash and his tips are never mixed',
    /Business cash to return/.test(t) && /Tips he keeps/.test(t), t.slice(0, 600));
  ok('  and when HSF cannot work out the hours it says so, rather than $0.00',
    /need review/.test(t) || /Hours/.test(t), t.slice(0, 600));
  ok('  a $0.00 is never printed where the answer is unknown', !/\$0\.00/.test(t), t.slice(0, 600));
  /* The artifact has to show the thing it is named after. */
  await bray.eval(`(function(){var h=Array.prototype.find.call(document.querySelectorAll('#dmBody h3'),
    function(x){return /ZZMoney/.test(x.textContent);}); if(h) h.scrollIntoView({block:'start'}); return !!h;})()`);
  await wait(600);
  await bray.screenshot('mb1-driver-settlement-390');
  /* And the way out of "hours need review": one sheet, one field. */
  const hoursBtn = await bray.eval(`document.querySelectorAll('[data-act="dm-hours"]').length`);
  if (hoursBtn) {
    await bray.eval(`document.querySelector('[data-act="dm-hours"]').click(); 1`);
    await waitFor(bray, `document.getElementById('dmHours') !== null`, 10000);
    ok('  entering hours is one field, and says it is a statement not a measurement',
      /statement, not as a measurement/.test(await bray.eval(`(document.getElementById('sheetBody')||{}).innerText||''`)));
    await bray.screenshot('mb1-hours-needed-390');
    await bray.eval(`(function(){var b=document.querySelector('[data-act="sheet-close"],#sheetClose');
      if(b)b.click(); return 1;})()`);
  }
}

console.log('\n== owner-review-train-3: ONE summary, the details behind a tap; how customers paid (owner 2026-10-08) ==');
{
  await bray.eval(`document.querySelector('.tab[data-screen="money"]').click(); 1`);
  await waitFor(bray, `document.getElementById('moneySummary') && /Collected/.test(document.getElementById('moneySummary').innerText)`, 20000);
  const sm = await bray.eval(`(function(){ var b=document.getElementById('moneySummary'); var det=document.getElementById('moneyDetails');
    return JSON.stringify({ text: b.innerText.replace(/\\s+/g,' '), figs: b.querySelectorAll('.ms-fig').length, detailsOpen: det.open, dmInside: det.contains(document.getElementById('dmCard')),
      primaries: [].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function(n){ var r=n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !n.closest('details:not([open])'); }).length }); })()`).then(JSON.parse);
  ok('the screen opens on ONE summary: the day, Collected, Still owed, Cash to bank', /Collected/.test(sm.text) && /Still owed/.test(sm.text) && /Cash to bank/.test(sm.text) && sm.figs === 3, sm);
  ok('  everything that was on the screen is still there, in Details, closed', sm.detailsOpen === false && sm.dmInside === true, sm);
  ok('  and the screen shows at most one primary action', sm.primaries <= 1, sm);
  await bray.screenshot('r2-money-summary-390');
  await bray.eval(`(function(){ var b=document.querySelector('#moneySummary [data-act="go-paid"]'); if(b) b.click(); return !!b; })()`);
  ok('HOW CUSTOMERS PAID opens a page of its own, with a back button in the header', await waitFor(bray, `document.getElementById('paidList') && document.querySelectorAll('#paidList .paidrow').length >= 3 && !document.getElementById('backBtn').hidden`, 20000));
  const rows = await bray.eval(`JSON.stringify([].map.call(document.querySelectorAll('#paidList .paidrow'), function(r){ return { name: (r.querySelector('.paidrow-name')||{}).textContent, label: (r.querySelector('.ans-label')||{}).textContent, meta: (r.querySelector('.paidrow-meta')||{}).textContent, confirm: !!r.querySelector('[data-act="paid-confirm"]') }; }))`).then(JSON.parse);
  const venmo = rows.find((r) => /Venmo/.test(r.meta || ''));
  ok('  the Venmo the driver only reported is "to confirm", with a one-tap CONFIRM for that amount', !!venmo && venmo.label === 'to confirm' && venmo.confirm, rows);
  ok('  a customer who has not paid says so', rows.some((r) => r.label === 'not paid'), rows);
  ok('  cash the driver is carrying says so', rows.some((r) => /driver has it|paid/.test(r.label || '') && /Cash/.test(r.meta || '')), rows);
  await bray.screenshot('r2-how-customers-paid-390');
  await bray.eval(`(function(){ var b=document.querySelector('#paidList [data-act="paid-confirm"]'); if(b) b.click(); return !!b; })()`);
  ok('one tap CONFIRM records it, and the row reads paid', await waitFor(bray, `(function(){ var r=[].slice.call(document.querySelectorAll('#paidList .paidrow')).filter(function(x){ return /Venmo/.test(x.textContent); })[0]; return !!r && /paid/.test((r.querySelector('.ans-label')||{}).textContent||'') && !/to confirm/.test(r.textContent); })()`, 20000));
  ok('  and the server now has it as verified', Number(sql(`SELECT COUNT(*) FROM payment_status WHERE method = 'VENMO' AND reconciliation_status IN ('VERIFIED','RECONCILED') AND route_stop_id = ${lit(stopOf(VENMO))}`)) === 1);
  await fitsAll(bray, 'how-paid', { label: 'every customer is on the page', expr: `document.querySelectorAll('#paidList .paidrow').length >= 3` });
  await bray.eval(`document.getElementById('backBtn').click(); 1`);
  ok('Back returns to MONEY', await waitFor(bray, `document.getElementById('moneySummary')`, 10000));
  /* "I don't know": wherever an amount is asked for. */
  await bray.eval(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','dm-hours'); b.setAttribute('data-driver',${JSON.stringify(DRIVER)}); b.setAttribute('data-date',${JSON.stringify(DAY)}); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('the hours sheet offers "I don\u2019t know, leave it blank"', await waitFor(bray, `document.querySelector('#opSheet [data-act="dont-know"]')`, 10000));
  await bray.eval(`document.querySelector('#opSheet [data-act="dont-know"]').click(); 1`);
  ok('  and tapping it closes the sheet and records nothing (the item stays unknown)', await waitFor(bray, `!document.getElementById('opSheet')`, 8000));
}

console.log('\n== 5.0H.119.1: cash counted, not banked -> the summary shows the amount and never says "accounted for" ==');
{
  /* The state production has: the cash was counted in and no custody row says where it is. The deposit above
     ended the trail for A; take that row out of the trail (VOID, as a bad count would be) so A is exactly
     "counted, not banked", then read the SAME day on the summary and on Needs attention. */
  const amount = due(COUNTED);
  sql(`UPDATE cash_custody SET status = 'VOID' WHERE route_stop_id = ${lit(stopOf(COUNTED))} AND held_by_kind IN ('OWNER', 'DEPOSITED')`);
  const truth = (await call('/api/operator/money-truth')).data || {};
  const mine = (truth.cash_not_banked || []).filter((x) => x.route_stop_id === stopOf(COUNTED));
  ok('the server lists A as cash counted, not banked, at the counted amount', mine.length === 1 && mine[0].counted_cents === amount, mine);
  const dmv = await dayMoney();
  ok('the day-money answer carries ONE figure for it: the same amount, not accounted for',
    dmv.summary && dmv.summary.cash_to_bank_cents === amount && dmv.summary.accounted_for === false &&
    !/accounted for/.test(dmv.summary.line), dmv.summary);
  /* Re-open this day the way the suite first did (the Money tab on its own opens the operator's current day). */
  await bray.goto(API + '/operator/#day:' + DAY); await wait(2500);
  await bray.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','go-money');
    document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  await waitFor(bray, `document.getElementById('moneySummary') && /Cash to bank/.test(document.getElementById('moneySummary').innerText)`, 20000);
  const want = '$' + (amount / 100).toFixed(2);
  const shown = await waitFor(bray, `(function(){ var t=document.getElementById('moneySummary').innerText.replace(/\\s+/g,' ');
    return t.indexOf('Cash to bank ${want}') >= 0; })()`, 20000);
  const text = await bray.eval(`document.getElementById('moneySummary').innerText.replace(/\\s+/g,' ')`);
  ok('the summary’s Cash to bank is the counted amount, not $0.00', shown, text);
  ok('  and it never says all the money is accounted for', !/accounted for/i.test(text), text);
  ok('  Needs attention counts the same delivery', await waitFor(bray, `/cash counted, not banked/.test((document.getElementById('truthBody')||{}).innerText||'')`, 20000));
  ok('  the summary’s one action is to say where the cash is', await bray.eval(`!!document.querySelector('#moneySummary [data-act="truth-review"]')`));
  await bray.screenshot('r2b-money-cash-not-banked-390');
}

bray.close();
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
