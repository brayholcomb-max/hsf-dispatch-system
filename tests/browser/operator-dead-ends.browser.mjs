/* DEAD-END CARDS OPEN WHAT THEY ARE ABOUT (operator-dead-ends-1; Operator 5.0H.106.6).
 *
 * TODAY's cards that block a day or ask for a decision were routed by whichever id they carried:
 * any card with a driver_id and no specific branch opened the truck-capacity sheet ("SAY WHAT IT CAN
 * CARRY"), and a card with only a date or a make-good id had no button. This suite draws each card
 * the server sends, in the real app, and proves for every one:
 *
 *   it renders a button whose action and ids are the right ones,
 *   tapping it opens the right target (a sheet, a screen on the right day, a row outlined),
 *   and no card that is not about a truck's capacity opens the truck sheet.
 *
 * The cards are the server's own shapes, added to the real /api/operator/today answer by a test shim
 * on fetch (never product code). The targets are real: a driver, an order and a make-up delivery
 * written to the local database through the API.
 *
 *   node tests/browser/operator-dead-ends.browser.mjs        (API=http://127.0.0.1:8814)
 */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
mkdirSync('tests/browser/artifacts', { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  const j = await r.json().catch(() => null);
  return { status: r.status, data: j && j.data !== undefined ? j.data : j };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
const TS = new Date().toISOString();

/* ------------------------------------------------------------ the real targets */
const [DAY, DAY2] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9871, count: 2 });
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZ Deadend Driver ' + stamp,
  phone: '(555) 017-' + String(1000 + (Number(stamp) % 8999)), training_status: 'NEEDS_TRAINING', driver_tier: 1, issue_device: false } });
const DRV = drv.data && drv.data.driver_id;
const ord = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'de-' + stamp,
  customer_name: 'ZZ Deadend Customer ' + stamp, phone: '(555) 018-' + String(1000 + (Number(stamp) % 8999)),
  address: '531 Invented Deadend Ln, Cumming', service: 'STACKED', requested_date: DAY,
  source_timestamp: TS, items: [{ package: 'JUNIOR', quantity: 1 }] } });
const ORDER = ord.data && ord.data.order_id;
const rec = await call('/api/operator/back-office', { body: { recovery: {
  reason: 'Dead-end fixture. Short load.', custom_description: '60 large sticks', custom_quantity: 60, custom_unit: 'LARGE_STICK' } } });
const RECOVERY = rec.data && rec.data.service_recovery_id;
ok('setup: a driver, an order on a future day and a make-up delivery exist', !!DRV && !!ORDER && !!RECOVERY && !!DAY && !!DAY2,
  { DRV, ORDER, RECOVERY, DAY, DAY2 });
const PHONE = '(555) 017-' + String(1000 + (Number(stamp) % 8999));

/* ------------------------------------------------------------ the cards, in the server's shapes */
const T = (type, extra = {}) => ({ severity: 'WARN', type, title: 'ZZDE ' + type, detail: 'Fixture card.', ...extra });
const CARDS = [
  T('STOP_LEFT_UNFINISHED', { severity: 'HARD', order_id: ORDER, driver_id: DRV, stop_id: 'stp_zz' }),
  /* DRIVER_FIRST_ROUTES replaced DRIVER_NOT_TRAINED (owner 2026-10-17): a WARN, never a gate. */
  T('DRIVER_FIRST_ROUTES', { severity: 'WARN', route_id: 'rte_zz', driver_id: DRV }),
  T('DRIVER_NOT_PAIRED', { severity: 'HARD', route_id: 'rte_zz', driver_id: DRV }),
  T('DRIVER_CLOSEOUT_OPEN', { driver_id: DRV, driver_name: 'ZZ Deadend', route_id: 'rte_zz', route_date: DAY, driver_phone: PHONE }),
  T('DRIVER_PHONE_NOT_READY', { driver_id: DRV, for_date: DAY2 }),
  T('DRIVER_PHONE_BROKEN', { driver_id: DRV, for_date: DAY2 }),
  T('AVAILABILITY_GAP', { severity: 'HARD', route_date: DAY }),
  T('EMPLOYEE_OWED', { owed_cents: 12000, people: 1 }),
  T('SERVICE_RECOVERY_DUE', { service_recovery_id: RECOVERY }),
  T('HISTORICAL_CLOSEOUT_NEEDED', { business_date: DAY, order_ids: [ORDER] }),
  T('OBLIGATION_APPROVE_ROUTE', { obligation_id: 'obl_zz1', obligation_type: 'APPROVE_ROUTE', entity_type: 'route', entity_id: 'rte_zz1', route_date: DAY2 }),
  T('OBLIGATION_REAPPROVE', { obligation_id: 'obl_zz2', obligation_type: 'REAPPROVE', entity_type: 'route', entity_id: 'rte_zz2', route_date: DAY }),
  T('OBLIGATION_GET_TRUCK_INFO', { obligation_id: 'obl_zz3', obligation_type: 'GET_TRUCK_INFO', entity_type: 'driver', entity_id: DRV }),
  T('OBLIGATION_TRUCK_CAPACITY_CONCERN', { obligation_id: 'obl_zz4', obligation_type: 'TRUCK_CAPACITY_CONCERN', entity_type: 'truck', entity_id: 'trk_zz', truck_driver_id: DRV }),
  T('PROBLEM_ORDER_CHANGED_AFTER_APPROVAL', { order_id: ORDER, route_date: DAY, exception_id: 'exc_zz1', card_action: 'go-routes', card_action_label: 'RE-APPROVE THE ROUTE' }),
  T('PROBLEM_DRIVER_ISSUE', { order_id: ORDER, exception_id: 'exc_zz2', card_action: 'order-open', card_action_label: 'OPEN THIS DELIVERY' })
];
/* What each must draw: the action and the data it carries. */
const EXPECT = {
  STOP_LEFT_UNFINISHED: { act: 'order-edit', d: { id: ORDER } },
  DRIVER_FIRST_ROUTES: { act: 'roster-open', d: { id: DRV } },
  DRIVER_NOT_PAIRED: { act: 'pair-driver', d: { id: DRV } },
  DRIVER_CLOSEOUT_OPEN: { act: 'go-routes', d: { date: DAY } },
  DRIVER_PHONE_NOT_READY: { act: 'cycle-phones', d: { date: DAY2, driver: DRV } },
  DRIVER_PHONE_BROKEN: { act: 'cycle-phones', d: { date: DAY2, driver: DRV } },
  AVAILABILITY_GAP: { act: 'outreach-open', d: { date: DAY } },
  EMPLOYEE_OWED: { act: 'go-money', d: { focus: 'pay' } },
  SERVICE_RECOVERY_DUE: { act: 'recovery-open', d: { id: RECOVERY } },
  HISTORICAL_CLOSEOUT_NEEDED: { act: 'more-open', d: { id: 'manualday', date: DAY, orders: ORDER } },
  OBLIGATION_APPROVE_ROUTE: { act: 'go-routes', d: { date: DAY2 } },
  OBLIGATION_REAPPROVE: { act: 'go-routes', d: { date: DAY } },
  OBLIGATION_GET_TRUCK_INFO: { act: 'fix-truck', d: { id: DRV } },
  OBLIGATION_TRUCK_CAPACITY_CONCERN: { act: 'fix-truck', d: { id: DRV } },
  PROBLEM_ORDER_CHANGED_AFTER_APPROVAL: { act: 'go-routes', d: { date: DAY } },
  PROBLEM_DRIVER_ISSUE: { act: 'order-edit', d: { id: ORDER } }
};
const TRUCK_CARDS = ['OBLIGATION_GET_TRUCK_INFO', 'OBLIGATION_TRUCK_CAPACITY_CONCERN'];

/* ------------------------------------------------------------ the phone */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(150); } return false; }
await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `(function(){
  var f = window.fetch; window.__zzLog = [];
  window.fetch = function (u, o) {
    var url = String(u); window.__zzLog.push(url);
    if (window.__zzCards && /\\/api\\/operator\\/today\\?/.test(url)) {
      return f.call(this, u, o).then(function (res) { return res.clone().json().then(function (j) {
        j.needs_you = (j.needs_you || []).concat(window.__zzCards);
        return new Response(JSON.stringify(j), { status: res.status, headers: { 'Content-Type': 'application/json' } }); }); });
    }
    return f.call(this, u, o);
  };
})();` });
await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/'); await wait(1500);
await js(`(function(){var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='DE '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

const ui = async () => JSON.parse(await js(`localStorage.getItem('hsfOperatorUi_v1') || '{}'`));
const closeSheet = () => js(`(function(){ var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); else { var s = document.getElementById('opSheet'); if (s) s.remove(); } return 1; })()`);
const goToday = async () => {
  await js(`(function(){ document.querySelector('.tab[data-screen="money"]').click(); document.querySelector('.tab[data-screen="today"]').click(); return 1; })()`);
  return waitFor(`document.querySelectorAll('#needsBody .exc').length >= ${CARDS.length}`, 40000);
};
const cardBtns = (type) => js(`JSON.stringify(Array.from(document.querySelectorAll('#main .exc')).filter(function(e){var w=e.querySelector('.exc-who');return w&&w.textContent==='ZZDE ${type}';}).map(function(e){
  return Array.from(e.querySelectorAll('button[data-act]')).map(function(b){return {act:b.getAttribute('data-act'),d:Object.assign({},b.dataset),text:b.textContent};});}))`).then(JSON.parse);
/* The app ignores the same tap twice inside 350 ms (a double tap); a person never taps that fast between screens. */
const tap = async (type, act) => { await wait(450); return tap0(type, act); };
const tap0 = (type, act) => js(`(function(){ var c = Array.from(document.querySelectorAll('#main .exc')).filter(function(e){var w=e.querySelector('.exc-who');return w&&w.textContent==='ZZDE ${type}';})[0];
  var b = c && c.querySelector('button[data-act="${act}"]'); if (!b) return 0; b.click(); return 1; })()`);

await js(`window.__zzCards = ${JSON.stringify(CARDS)}; 1`);
ok('TODAY draws every fixture card', await goToday(), await js(`document.querySelectorAll('#needsBody .exc').length`));
await chrome.screenshot('operator-dead-ends-today-390');

console.log('\n== each card draws one button for the right action ==');
const seenTruck = [];
for (const c of CARDS) {
  const ty = c.type, ex = EXPECT[ty];
  const found = await cardBtns(ty);
  const btns = (found[0] || []);
  const lead = btns[0] || null;
  ok(ty + ': one card, with a button', found.length === 1 && btns.length >= 1, found);
  ok('  its action is ' + ex.act, !!lead && lead.act === ex.act, btns.map((b) => b.act));
  const dataOk = !!lead && Object.keys(ex.d).every((k) => lead.d[k] === ex.d[k]);
  ok('  and it carries ' + JSON.stringify(ex.d), dataOk, lead && lead.d);
  if (btns.some((b) => b.act === 'fix-truck')) seenTruck.push(ty);
}
ok('only the two truck cards open the truck sheet', JSON.stringify(seenTruck.sort()) === JSON.stringify(TRUCK_CARDS.slice().sort()), seenTruck);
{
  const phoneLine = await js(`(function(){ var c = Array.from(document.querySelectorAll('#main .exc')).filter(function(e){var w=e.querySelector('.exc-who');return w&&w.textContent==='ZZDE DRIVER_CLOSEOUT_OPEN';})[0]; return c ? c.textContent : ''; })()`);
  ok('the closeout card shows the driver’s number', phoneLine.indexOf(PHONE) !== -1, phoneLine);
}

console.log('\n== tapping each button opens the right target ==');
const sheetTitle = () => js(`(function(){ var h = document.querySelector('#opSheet .sheet h2'); return h ? h.textContent : ''; })()`);
const back = async () => { await closeSheet(); await goToday(); };

/* STOP_LEFT_UNFINISHED -> the order */
await js(`window.__zzLog.length = 0; 1`);
await tap('STOP_LEFT_UNFINISHED', 'order-edit');
ok('STOP_LEFT_UNFINISHED opens that order’s sheet',
  await waitFor(`document.getElementById('opSheet') && window.__zzLog.some(function(u){return u.indexOf('/api/operator/orders/${ORDER}')!==-1;})`, 20000), await js(`window.__zzLog`));
ok('  and the sheet can record the delivery', await waitFor(`document.querySelector('#opSheet [data-act="past-delivery"]')`, 10000));
await back();

/* DRIVER_FIRST_ROUTES -> his roster row (where Lyle marks him TRAINED after the ride-along) */
await tap('DRIVER_FIRST_ROUTES', 'roster-open');
ok('DRIVER_FIRST_ROUTES opens DRIVERS & TRUCKS', await waitFor(`document.getElementById('rosterBody') && document.querySelector('tr[data-roster-driver]')`, 30000));
ok('  with that driver’s row outlined', await waitFor(`document.querySelector('tr.row--focus[data-roster-driver="${DRV}"]')`, 10000));
ok('  and MARK TRAINED is on that row', await js(`!!document.querySelector('tr.row--focus [data-act="mark-trained"]')`));
await chrome.screenshot('operator-dead-ends-roster-390');
await goToday();

/* DRIVER_NOT_PAIRED -> his phones */
await tap('DRIVER_NOT_PAIRED', 'pair-driver');
ok('DRIVER_NOT_PAIRED opens that driver’s phones', await waitFor(`document.querySelector('body > .float-panel') && /Connecting a phone/i.test(document.querySelector('body > .float-panel').innerText)`, 20000));
await js(`(function(){ var b = document.querySelector('body > .float-panel button'); if (b) b.click(); return 1; })()`);
await goToday();

/* DRIVER_CLOSEOUT_OPEN -> the day */
await tap('DRIVER_CLOSEOUT_OPEN', 'go-routes');
ok('DRIVER_CLOSEOUT_OPEN opens that day on ROUTES', await waitFor(`(function(){ try { var u = JSON.parse(localStorage.getItem('hsfOperatorUi_v1')); return u.screen==='routes' && u.routeDate==='${DAY}'; } catch(e){ return false; } })()`, 20000), await ui());
await goToday();

/* DRIVER_PHONE_NOT_READY / BROKEN -> the phones for that day */
for (const ty of ['DRIVER_PHONE_NOT_READY', 'DRIVER_PHONE_BROKEN']) {
  await tap(ty, 'cycle-phones');
  ok(ty + ' opens that day (no phones list for it on TODAY)', await waitFor(`(function(){ try { var u = JSON.parse(localStorage.getItem('hsfOperatorUi_v1')); return u.screen==='routes' && u.routeDate==='${DAY2}'; } catch(e){ return false; } })()`, 20000), await ui());
  ok('  and does not open a truck sheet', !(await js(`document.getElementById('opSheet') && /truck/i.test(document.getElementById('opSheet').innerText)`)));
  await goToday();
}

/* AVAILABILITY_GAP -> the drivers for the day */
await js(`window.__zzLog.length = 0; 1`);
await tap('AVAILABILITY_GAP', 'outreach-open');
ok('AVAILABILITY_GAP opens the drivers sheet for that day', await waitFor(`document.getElementById('opSheet') && window.__zzLog.some(function(u){return u.indexOf('/api/operator/outreach?date=${DAY}')!==-1;})`, 20000), await js(`window.__zzLog`));
await back();

/* EMPLOYEE_OWED -> MONEY, People to pay */
await tap('EMPLOYEE_OWED', 'go-money');
ok('EMPLOYEE_OWED opens MONEY', await waitFor(`(function(){ try { return JSON.parse(localStorage.getItem('hsfOperatorUi_v1')).screen==='money'; } catch(e){ return false; } })()`, 20000));
ok('  on People to pay', await waitFor(`document.getElementById('payBody') && document.getElementById('payBody').getAttribute('data-landed')==='1'`, 30000));
await goToday();

/* SERVICE_RECOVERY_DUE -> the make-up delivery, from a phone that has not opened ORDERS */
await tap('SERVICE_RECOVERY_DUE', 'recovery-open');
ok('SERVICE_RECOVERY_DUE opens that make-up delivery', await waitFor(`document.getElementById('opSheet') && /Make-up delivery/i.test(document.getElementById('opSheet').innerText)`, 30000), await sheetTitle());
ok('  and it is the one the card named', await js(`/60 large sticks/.test(document.getElementById('opSheet').innerText)`));
await back();

/* HISTORICAL_CLOSEOUT_NEEDED -> RECORD A MANUAL DAY on that day, with the customer marked */
await tap('HISTORICAL_CLOSEOUT_NEEDED', 'more-open');
ok('HISTORICAL_CLOSEOUT_NEEDED opens RECORD A MANUAL DAY on that day', await waitFor(`document.getElementById('md_date') && document.getElementById('md_date').value==='${DAY}'`, 20000));
ok('  already showing that day’s deliveries', await waitFor(`document.querySelector('#mdBody [data-md-order]')`, 20000));
ok('  with the named customer marked', await waitFor(`document.querySelector('#mdBody [data-md-order="${ORDER}"].rowcard--focus')`, 10000));
await goToday();

/* OBLIGATION_APPROVE_ROUTE / REAPPROVE -> that day */
for (const [ty, day] of [['OBLIGATION_APPROVE_ROUTE', DAY2], ['OBLIGATION_REAPPROVE', DAY]]) {
  await tap(ty, 'go-routes');
  ok(ty + ' opens ' + day + ' on ROUTES', await waitFor(`(function(){ try { var u = JSON.parse(localStorage.getItem('hsfOperatorUi_v1')); return u.screen==='routes' && u.routeDate==='${day}'; } catch(e){ return false; } })()`, 20000), await ui());
  await goToday();
}

/* the truck cards are the only ones that open the truck sheet, and for that driver */
for (const ty of TRUCK_CARDS) {
  await js(`window.__zzLog.length = 0; 1`);
  await tap(ty, 'fix-truck');
  ok(ty + ' opens that driver’s truck sheet', await waitFor(`document.getElementById('opSheet') && /truck/i.test(document.getElementById('opSheet').innerText)`, 20000), await sheetTitle());
  await back();
}

/* a PROBLEM card honours the action the server sent */
await tap('PROBLEM_ORDER_CHANGED_AFTER_APPROVAL', 'go-routes');
ok('a route-out-of-date problem opens that day, not the order', await waitFor(`(function(){ try { var u = JSON.parse(localStorage.getItem('hsfOperatorUi_v1')); return u.screen==='routes' && u.routeDate==='${DAY}'; } catch(e){ return false; } })()`, 20000), await ui());
await goToday();
await js(`window.__zzLog.length = 0; 1`);
await tap('PROBLEM_DRIVER_ISSUE', 'order-edit');
ok('a delivery problem opens that order', await waitFor(`document.getElementById('opSheet') && window.__zzLog.some(function(u){return u.indexOf('/api/operator/orders/${ORDER}')!==-1;})`, 20000));
await back();

console.log('\n== the day close-out’s checks get buttons where the screen exists ==');
{
  /* The close-out is drawn from the server's answer; the shim hands it one check of each kind. */
  await js(`(function(){ var f = window.fetch; window.fetch = function (u, o) {
    if (/\\/api\\/operator\\/day-closeout\\?date=/.test(String(u))) {
      var body = { ok: true, closeout: { date: '${DAY}', short_date: '1/1', weekday: 'Saturday', rate_cents: 1600, closed: false, can_close: false, deliveries: 1,
        customers: { rows: [], revenue_cents: 0, tips_cents: 0, cash_with_lyle_cents: 0, owing: [] }, cash: { drivers: [], with_lyle_cents: 0 }, drivers: [],
        reviews: { for_day: [], open: [] }, expense_lines: [], summary: { revenue_cents: 0, tips_cents: 0, cash_with_lyle_cents: 0, labor_cents: 0, review_cents: 0, referral_cents: 0 },
        checks: [
          { kind: 'CASH_NOT_CONFIRMED', blocking: true, step: 'cash', driver_id: '${DRV}', text: 'ZZ cash' },
          { kind: 'CASH_AMOUNT_NOT_RECORDED', blocking: true, step: 'cash', text: 'ZZ unreported' },
          { kind: 'AMOUNT_NOT_RECORDED', blocking: true, step: 'customers', text: 'ZZ owes' },
          { kind: 'HOURS_UNKNOWN', blocking: true, step: 'drivers', driver_id: '${DRV}', text: 'ZZ hours' },
          { kind: 'DELIVERY_UNACCOUNTED', blocking: true, step: 'customers', order_id: '${ORDER}', text: 'ZZ unaccounted' },
          { kind: 'CUSTOM_COUNT_DEVIATION', blocking: false, step: 'customers', order_id: '${ORDER}', text: 'ZZ count' },
          { kind: 'SOMETHING_ELSE', blocking: true, text: 'ZZ other' }] } };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    }
    return f.call(this, u, o); }; return 1; })()`);
  const drBtns = async () => js(`JSON.stringify(Array.from(document.querySelectorAll('#sheetBody [data-check]')).map(function(n){ var b = n.tagName === 'P' ? n.nextElementSibling && n.nextElementSibling.querySelector('button[data-act]') : n.querySelector('button[data-act]'); return { what: (n.querySelector('strong') || n).textContent, act: b && b.getAttribute('data-act'), d: b ? Object.assign({}, b.dataset) : null }; }))`).then(JSON.parse);
  const openReview = async () => { await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act','day-review'); b.setAttribute('data-date','${DAY}'); b.id='zzDr'; document.getElementById('main').appendChild(b); b.click(); b.remove(); return 1; })()`);
    const up = await waitFor(`document.getElementById('sheetBody') && document.querySelector('#sheetBody [data-act="co-step"][data-step="close"]')`, 20000);
    await js(`document.querySelector('#sheetBody [data-act="co-step"][data-step="close"]').click()`);
    return up && await waitFor(`/ZZ cash/.test(document.getElementById('sheetBody').innerText)`, 20000); };
  ok('the close-out opens on its CLOSE step with the checks', await openReview());
  const rows = await drBtns();
  const by = (w) => rows.find((r) => r.what === w) || {};
  ok('a cash line -> the CASH step', by('ZZ cash').act === 'co-step' && by('ZZ cash').d.step === 'cash', by('ZZ cash'));
  ok('an amount nobody recorded on a cash delivery -> MONEY, cash, that day', by('ZZ unreported').act === 'go-money' && by('ZZ unreported').d.focus === 'cash' && by('ZZ unreported').d.date === DAY, by('ZZ unreported'));
  ok('a payment with no amount -> MONEY, that day', by('ZZ owes').act === 'go-money' && by('ZZ owes').d.date === DAY, by('ZZ owes'));
  ok('hours HSF cannot work out -> the hours sheet for that driver and day', by('ZZ hours').act === 'dm-hours' && by('ZZ hours').d.driver === DRV && by('ZZ hours').d.date === DAY, by('ZZ hours'));
  ok('a delivery nobody recorded -> that order', by('ZZ unaccounted').act === 'order-edit' && by('ZZ unaccounted').d.id === ORDER, by('ZZ unaccounted'));
  ok('a count to review -> that order', by('ZZ count').act === 'order-edit' && by('ZZ count').d.id === ORDER, by('ZZ count'));
  ok('a kind with no screen keeps its words and gets no button', by('ZZ other').act === null || by('ZZ other').act === undefined, by('ZZ other'));
  /* tap two of them */
  await js(`document.querySelector('#sheetBody button[data-act="dm-hours"]').click()`);
  ok('ENTER HOURS opens the hours sheet', await waitFor(`document.getElementById('opSheet') && /Hours worked/i.test(document.getElementById('opSheet').innerText)`, 15000));
  await closeSheet();
  ok('the close-out opens again', await openReview());
  await js(`document.querySelector('#sheetBody button[data-act="go-money"][data-focus="cash"]').click()`);
  ok('OPEN MONEY AT THE CASH closes the close-out and opens MONEY at the cash', await waitFor(`!document.getElementById('opSheet') && document.getElementById('cashCard')`, 30000));
}

await chrome.close();
console.log('\n---------------------------------------------');
console.log(`PASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
