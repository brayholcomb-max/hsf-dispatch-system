/* MONEY BOOKS FIXES 1, ON THE SCREEN (money-books-fixes-1, Operator 5.0H.106.2; closeout 2026-10-07).
 *
 * One real Saturday on the dev server, made into the shapes production had on 2026-10-07:
 *   A  cash the owner counted in before the fix, never carried into the house (B1)
 *   B  a Venmo payment the owner corrected with CORRECT BALANCE (ADJUSTED) (B3)
 *   C  an ordinary counted cash delivery (control)
 *   and the driver finished the day at the customer with a return time carried over from an
 *   earlier Saturday (LABOR TIME NEEDS EVIDENCE), and an app work record for the day (B2).
 *
 * Then MONEY is read and used the way the owner would:
 *   - Needs attention names both new kinds of row, and REVIEW lists them with one SAVE each;
 *   - IN THE HOUSE puts the counted cash on the deposit list; WENT HOME closes the labor row;
 *   - Per driver shows no mismatch and no CONFIRM for the corrected delivery;
 *   - ENTER HOURS on a day that already has hours refuses a silent second entry and asks why;
 *   - 320 / 375 / 390 / 430 px and large text: one scroll container, nothing sideways, no overlap.
 *
 * FAKE DATA ONLY.   node tests/browser/money-books-fixes.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck, approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  const j = await r.json().catch(() => null);
  return { status: r.status, data: j && j.data !== undefined && j.ok !== undefined ? j.data : j };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
if (!DB_FILE) { console.log('\nNOT RUN — no local D1 file'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-5);

/* ---------------------------------------------------------------- the day */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9617 + (Number(stamp) % 97), count: 1 });
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZBooks Driver' + stamp,
  phone: '(555) 093-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY',
  driver_tier: 1, issue_device: true } });
const DRIVER = drv.data.driver_id, TOKEN = drv.data.device_token;
await giveTruck(call, DRIVER, { capacity_juniors: 8, evidence_note: 'Books fixture. Not a real measurement.' });
await call('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'YES' } });
const mk = async (tag) => {
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'books-' + tag + stamp,
    customer_name: 'ZZBooks ' + tag + ' ' + tag + 'ford ' + stamp,
    /* Unique per run, so a second run never folds into the first run's customers. */
    phone: '(555) 092-' + String(1000 + ((Number(stamp) + tag.charCodeAt(0) * 37) % 8999)),
    address: tag + ' ' + stamp + ' Ledger Rd, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await call('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: DRIVER, date: DAY } });
  return o.data.order_id;
};
const A = await mk('A'), B = await mk('B'), C = await mk('C');
ok('the day is sent', (await approveDay(call, DAY)).ok);
const ROUTE = sql(`SELECT id FROM routes WHERE route_date = ${lit(DAY)} AND driver_id = ${lit(DRIVER)} AND status = 'APPROVED'`);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: TOKEN });
const stops = (cur.data && cur.data.stops) || [];
const stopOf = (o) => (stops.find((s) => s.order_id === o) || {}).stop_id;
const due = (o) => Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(stopOf(o))}`));
const event = (o, type, payload) => call('/api/driver/events', { token: TOKEN, body: { event_id: randomUUID(),
  route_stop_id: stopOf(o), event_type: type, payload, client_created_at: new Date().toISOString() } });
await event(A, 'PAYMENT', { method: 'CASH' });
await event(B, 'PAYMENT', { method: 'VENMO', verified_amount_cents: due(B) });
await event(C, 'PAYMENT', { method: 'CASH', verified_amount_cents: due(C) });
for (const o of [A, B, C]) await event(o, 'COMPLETE', {});

/* The truck left in the morning; the day finished at the last customer with a return time carried
   over from an earlier Saturday. */
const left = new Date(Date.now() - 5 * 3600000).toISOString();
sql(`INSERT INTO route_departures (id, route_id, driver_id, delivery_date, departed_at, created_at, updated_at)
     VALUES ('dep_books_${stamp}', ${lit(ROUTE)}, ${lit(DRIVER)}, ${lit(DAY)}, ${lit(left)}, ${lit(left)}, ${lit(left)})`);
const closedAt = new Date().toISOString();
await call('/api/driver/day-close', { token: TOKEN, body: { route_id: ROUTE, closed_at: closedAt, return_kind: 'BARN',
  return_at: new Date(Date.now() - 8 * 86400000).toISOString(), money_handoff: 'DONE', property_handoff: 'DONE',
  stops_total: 3, stops_settled: 3, write_key: 'books:' + stamp } });
ok('the day closed', sql(`SELECT COUNT(*) FROM route_day_close WHERE route_id = ${lit(ROUTE)}`) === '1');
if (!sql(`SELECT id FROM employee_work WHERE route_id = ${lit(ROUTE)} AND status = 'RECORDED'`)) {
  await call('/api/operator/back-office', { body: { derive_work: ROUTE } });
}
await call('/api/operator/back-office', { body: { sweep_unpaid: true } });
ok('the app worked the day out from departure to finish', !!sql(`SELECT id FROM employee_work WHERE route_id = ${lit(ROUTE)} AND source = 'APP_DERIVED'`));

/* A: counted in on Needs attention BEFORE the fix — the payment received, the driver's row settled,
   and nothing in the house (the shape live 468173c left on nine production deliveries). */
const nowIso = new Date().toISOString();
sql(`UPDATE payment_status SET custody_state = 'RECEIVED', verified_amount_cents = ${due(A)}, reconciliation_status = 'RECONCILED',
       verified_by = 'BRAY', verified_at = ${lit(nowIso)} WHERE route_stop_id = ${lit(stopOf(A))}`);
sql(`UPDATE cash_custody SET status = 'SETTLED' WHERE route_stop_id = ${lit(stopOf(A))} AND held_by_kind = 'DRIVER'`);
sql(`UPDATE revenue_entries SET received_cents = amount_cents, paid_raw_cents = amount_cents, status = 'RECEIVED',
       payment_method = 'CASH', payment_verification_source = 'CASH_COUNTED' WHERE source_key = ${lit('HSF-ORDER-' + A)}`);
/* B: the owner saw $250 in Venmo and corrected the balance to it (ADJUSTED). */
let r = await call('/api/operator/money-truth', { body: { action: 'VERIFY_PAYMENT', order_id: B, paid_cents: 25000,
  method: 'VENMO', source: 'VENMO_ACCOUNT', reason: 'fixture' } });
ok('B: $250 of $295 verified', r.status === 200 && r.data.status === 'PARTIAL', r.data);
const BENTRY = sql(`SELECT id FROM revenue_entries WHERE source_key = ${lit('HSF-ORDER-' + B)}`);
r = await call('/api/operator/revenue', { body: { id: BENTRY, correct_balance: { reason: 'INCORRECT_AMOUNT' } } });
ok('B: the owner corrects the balance to $250 (ADJUSTED)', r.status === 200 &&
  sql(`SELECT status || '/' || amount_cents || '/' || difference_cents FROM revenue_entries WHERE id = ${lit(BENTRY)}`) === 'ADJUSTED/25000/0',
  sql(`SELECT status || '/' || amount_cents || '/' || difference_cents FROM revenue_entries WHERE id = ${lit(BENTRY)}`));
/* C: counted in through the ordinary door. */
await call('/api/operator/money', { body: { route_stop_id: stopOf(C), action: 'CASH_RECEIVED' } });

const truth = (await call('/api/operator/money-truth')).data;
ok('the server lists A as cash counted, not banked', (truth.cash_not_banked || []).some((x) => x.route_stop_id === stopOf(A)), truth.counts);
ok('and this day as labor time needing evidence', (truth.labor_evidence || []).some((x) => x.route_id === ROUTE), truth.labor_evidence);
const md = (await call('/api/operator/money-by-driver?date=' + DAY)).data;
const card = (md.drivers || []).find((d) => d.driver_id === DRIVER) || {};
ok('Per driver (server): no mismatch for the corrected delivery', !(card.mismatches || []).some((m) => m.order_id === B), card.mismatches);

/* ------------------------------------------------------------- the screens */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('NOT RUN — Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}`); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const shots = [];
/* A tapped button is disabled for 900 ms (the app's own double-tap guard), so a second tap on the
   same button waits that out, as a person would. */
const settle = () => wait(1100);
try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='BRAY';
      document.getElementById('deviceLabel').value='Books '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  await chrome.goto(API + '/operator/#day:' + DAY); await wait(2500);
  await js(`(function(){var b=document.createElement('button');b.setAttribute('data-act','go-money');
    document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  ok('MONEY opens with Needs attention', await waitFor(`document.getElementById('truthCard')`, 30000));

  console.log('\n== Needs attention names the two new kinds of row ==');
  const cardText = await js(`(document.getElementById('truthCard')||{}).innerText||''`);
  ok('  "cash counted, not banked" is counted', /\d+ deliver(y|ies) of cash counted, not banked/.test(cardText), cardText);
  ok('  "labor time needs evidence" is counted', /\d+ days? of labor time needs? evidence/.test(cardText), cardText);
  ok('  still one action: REVIEW', await js(`document.querySelectorAll('#truthCard button').length === 1`));
  shots.push(await chrome.screenshot('books-needs-attention-390'));

  await js(`(function(){var b=document.querySelector('[data-act="truth-review"]');if(b)b.click();return 1;})()`);
  ok('REVIEW lists the counted cash and the labor day',
    await waitFor(`document.querySelector('[data-truth-cash="${stopOf(A)}"]') && document.querySelector('[data-truth-labor="${ROUTE}"]')`, 10000));
  const rows = JSON.parse(await js(`JSON.stringify({
    cash: (document.querySelector('[data-truth-cash="${stopOf(A)}"]')||{}).innerText||'',
    labor: (document.querySelector('[data-truth-labor="${ROUTE}"]')||{}).innerText||'',
    cashButtons: document.querySelectorAll('[data-truth-cash="${stopOf(A)}"] button').length,
    laborButtons: document.querySelectorAll('[data-truth-labor="${ROUTE}"] button').length })`));
  ok('  the cash row says what was counted, by whom, and that it is not on the deposit list',
    /Counted \$295\.00 by BRAY/.test(rows.cash) && /not in the deposit list/.test(rows.cash), rows.cash);
  ok('  the labor row says known, missing and what it costs',
    /Known:/.test(rows.labor) && /Missing:/.test(rows.labor) && /What it costs:/.test(rows.labor) && /floor/.test(rows.labor), rows.labor);
  ok('  each row has one button', rows.cashButtons === 1 && rows.laborButtons === 1, rows);
  ok('  no database words', !/route_stop|cash_custody|EXPECTED_ONLY|undefined|NaN/.test(rows.cash + rows.labor), rows);

  const layout = async () => JSON.parse(await js(`(function(){
    var sheet = document.querySelector('#opSheet .sheet');
    if (!sheet) return JSON.stringify({ missing: true });
    var all = [sheet].concat([].slice.call(sheet.querySelectorAll('*')));
    var scrollers = all.filter(function (n) { var cs = getComputedStyle(n);
      return /(auto|scroll)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1; }).length;
    var nested = [].slice.call(sheet.querySelectorAll('*')).filter(function (n) { var cs = getComputedStyle(n);
      return /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1); }).length;
    var vis = function (n) { var r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
    var ctrls = [].slice.call(sheet.querySelectorAll('button, input, select')).filter(vis).map(function (n) { return n.getBoundingClientRect(); });
    var overlaps = 0;
    for (var i = 0; i < ctrls.length; i++) for (var j = i + 1; j < ctrls.length; j++) { var a = ctrls[i], b = ctrls[j];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps++; }
    return JSON.stringify({ scrollers: scrollers, nested: nested, overlaps: overlaps,
      sideways: document.documentElement.scrollWidth > window.innerWidth + 1 || sheet.scrollWidth > sheet.clientWidth + 1 });
  })()`));
  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, w === 320 ? 640 : 800); await wait(500);
    await js(`(function(){var r=document.querySelector('[data-truth-labor="${ROUTE}"]'); if(r) r.scrollIntoView({block:'center'}); return 1;})()`);
    const l = await layout();
    ok('at ' + w + 'px: one scroll container, nothing sideways, no control overlaps another',
      l.scrollers <= 1 && l.nested === 0 && !l.sideways && l.overlaps === 0, l);
    shots.push(await chrome.screenshot('books-review-' + w));
  }
  await chrome.setViewport(320, 640);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(700);
  const big = await layout();
  ok('large text at 320px: still one scroll container, nothing sideways, no overlap',
    big.scrollers <= 1 && big.nested === 0 && !big.sideways && big.overlaps === 0, big);
  shots.push(await chrome.screenshot('books-review-320-large'));
  await js(`document.documentElement.style.fontSize=''`); await chrome.setViewport(390, 844); await wait(400);

  console.log('\n== cash counted, not banked: IN THE HOUSE ==');
  const says = (sel) => js(`((document.querySelector('${sel} .tv-says')||{}).textContent)||''`);
  await js(`(function(){var r=document.querySelector('[data-truth-cash="${stopOf(A)}"]'); r.scrollIntoView({block:'center'});
    r.querySelector('.tc-where').value='BANKED'; r.querySelector('.tc-date').value='';
    r.querySelector('[data-act="truth-cash"]').click(); return 1;})()`);
  await settle();
  ok('  BANKED with no day asks for the day and saves nothing', /Pick the day/.test(await says(`[data-truth-cash="${stopOf(A)}"]`)) &&
    sql(`SELECT COUNT(*) FROM cash_custody WHERE route_stop_id = ${lit(stopOf(A))} AND held_by_kind <> 'DRIVER'`) === '0');
  await js(`(function(){var r=document.querySelector('[data-truth-cash="${stopOf(A)}"]');
    r.querySelector('.tc-where').value='HOUSE'; r.querySelector('[data-act="truth-cash"]').click(); return 1;})()`);
  ok('  IN THE HOUSE answers in the row', await waitFor(`/in the house/.test((document.querySelector('[data-truth-cash="${stopOf(A)}"] .tv-says')||{}).textContent||'')`, 15000),
    await says(`[data-truth-cash="${stopOf(A)}"]`));
  ok('  one OWNER row at the counted $295, waiting to be deposited',
    sql(`SELECT held_by_kind || ':' || status || ':' || amount_cents FROM cash_custody WHERE route_stop_id = ${lit(stopOf(A))} AND held_by_kind <> 'DRIVER'`) === 'OWNER:OPEN:' + due(A),
    sql(`SELECT held_by_kind || ':' || status || ':' || amount_cents FROM cash_custody WHERE route_stop_id = ${lit(stopOf(A))}`));
  const dm = (await call('/api/operator/day-money?date=' + DAY)).data;
  ok('  and the day’s deposit list now carries A and C', dm.cash.to_deposit_cents === due(A) + due(C), dm.cash.to_deposit_cents);
  shots.push(await chrome.screenshot('books-cash-in-the-house-390'));

  console.log('\n== labor time needs evidence: WENT HOME ==');
  await js(`(function(){var r=document.querySelector('[data-truth-labor="${ROUTE}"]'); r.scrollIntoView({block:'center'});
    r.querySelector('.tl-answer').value='RETURNED'; r.querySelector('.tl-time').value='';
    r.querySelector('[data-act="truth-labor"]').click(); return 1;})()`);
  await settle();
  ok('  DROVE BACK with no time asks for the time and saves nothing', /what time he got back/.test(await says(`[data-truth-labor="${ROUTE}"]`)) &&
    sql(`SELECT COUNT(*) FROM audit_log WHERE entity_type = 'route' AND entity_id = ${lit(ROUTE)} AND action = 'LABOR_END_STATED'`) === '0');
  await js(`(function(){var r=document.querySelector('[data-truth-labor="${ROUTE}"]');
    r.querySelector('.tl-answer').value='NO_RETURN'; r.querySelector('[data-act="truth-labor"]').click(); return 1;})()`);
  ok('  WENT HOME answers in the row', await waitFor(`/went home/.test((document.querySelector('[data-truth-labor="${ROUTE}"] .tv-says')||{}).textContent||'')`, 15000),
    await says(`[data-truth-labor="${ROUTE}"]`));
  ok('  the statement is kept against the route, once',
    sql(`SELECT COUNT(*) FROM audit_log WHERE entity_type = 'route' AND entity_id = ${lit(ROUTE)} AND action = 'LABOR_END_STATED'`) === '1');
  const after = (await call('/api/operator/money-truth')).data;
  ok('  and neither row is asked again', !(after.cash_not_banked || []).some((x) => x.route_stop_id === stopOf(A)) &&
    !(after.labor_evidence || []).some((x) => x.route_id === ROUTE), after.counts);
  await js(`(function(){var b=document.querySelector('[data-act="sheet-close"],#sheetClose'); if(b)b.click(); return 1;})()`);
  await wait(600);

  console.log('\n== Per driver: the owner’s correction stands ==');
  await waitFor(`/ZZBooks Driver/.test((document.getElementById('driverMoneyBody')||{}).innerText||'')`, 20000);
  const pd = JSON.parse(await js(`JSON.stringify({ text: (document.getElementById('driverMoneyBody')||{}).innerText||'',
    confirmB: document.querySelectorAll('#driverMoneyBody [data-act="money"][data-stop="${stopOf(B)}"]').length })`));
  ok('  no CONFIRM button for the corrected delivery', pd.confirmB === 0, pd);
  ok('  and no mismatch sentence for it', !/ZZBooks B .*expected \$295\.00, recorded \$250\.00/.test(pd.text), pd.text.slice(0, 600));
  r = await call('/api/operator/money', { body: { route_stop_id: stopOf(B), action: 'ELECTRONIC_VERIFIED', amount_cents: 29500 } });
  ok('  a stale confirm sent anyway is refused and the correction is untouched', r.status === 409 &&
    sql(`SELECT status || '/' || amount_cents || '/' || received_cents FROM revenue_entries WHERE id = ${lit(BENTRY)}`) === 'ADJUSTED/25000/25000', r);
  shots.push(await chrome.screenshot('books-per-driver-390'));

  console.log('\n== ENTER HOURS on a day that already has hours ==');
  await js(`(function(){var b=document.createElement('button');b.setAttribute('data-act','dm-hours');
    b.setAttribute('data-driver',${JSON.stringify(DRIVER)});b.setAttribute('data-date',${JSON.stringify(DAY)});
    document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  await waitFor(`document.getElementById('dmHours') !== null`, 10000);
  await js(`(function(){document.getElementById('dmHours').value='1'; document.querySelector('[data-act="dm-hours-save"]').click(); return 1;})()`);
  ok('  a second entry is refused and the sheet asks why these hours are extra', await waitFor(`document.getElementById('dmHoursWhy') !== null`, 15000));
  const sheetText = await js(`(document.querySelector('#opSheet .sheet')||{}).innerText||''`);
  ok('  it says what is already recorded, and the button says ADDITIONAL',
    /already has a work record/.test(sheetText) && /RECORD AS ADDITIONAL HOURS/.test(sheetText), sheetText.slice(0, 500));
  eq('  nothing was saved', sql(`SELECT COUNT(*) FROM employee_work WHERE driver_id = ${lit(DRIVER)} AND work_date = ${lit(DAY)} AND status = 'RECORDED'`), '1');
  shots.push(await chrome.screenshot('books-hours-additional-390'));
  await settle();
  await js(`(function(){document.getElementById('dmHoursWhy').value='Drive back to the barn the app never saw';
    document.querySelector('[data-act="dm-hours-save"]').click(); return 1;})()`);
  ok('  with a reason it is recorded as additional work',
    await waitFor(`!document.getElementById('dmHoursWhy')`, 15000) &&
    sql(`SELECT COUNT(*) FROM employee_work WHERE driver_id = ${lit(DRIVER)} AND work_date = ${lit(DAY)} AND notes LIKE 'ADDITIONAL: Drive back%'`) === '1');
  const bo = (await call('/api/operator/back-office')).data;
  ok('  and it is not called a duplicate', !(bo.possible_duplicates || []).some((d) => d.driver_id === DRIVER), bo.possible_duplicates);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}
function eq(l, a, b) { ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b }); }
if (shots.length) console.log('screenshots: ' + shots.join(', '));
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
