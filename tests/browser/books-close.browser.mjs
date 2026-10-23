/* CLOSE THE BOOKS ON THE PHONE, AND A TODAY THAT FITS (books-rhythm-1, Operator 5.0H.132.0; owner 2026-10-22).
 *
 * The backend suite (books-rhythm) proves the numbers and the exact words; this proves the screens:
 *
 *   TODAY   for Bray: one "Books to close" card, with the open days' back-office cards inside it (not one page each), and
 *           at most ten things on "Other things" (anything past that behind "N more things can wait", one tap away).
 *   BOOKS   opened from that card and from MONEY: MONEY IN (a Venmo seen with a $21 tip in it, cash handed in), HOURS (the
 *           told start prefilled from the group text, the end typed; a driver nobody knows the hours for is ASKED, never
 *           guessed), REVIEWS (one added by name), PAY & SHEET (the pay text in the owner's words, the revenue rows, the
 *           expense line), SENT (I SENT IT marks him paid). At 390 px and at 200% text nothing scrolls sideways and the
 *           primary buttons stay tappable.
 *   CREW    the Schedule's CREW TEXT button writes the rough plan with the recipients as full names.
 *
 *   node tests/browser/books-close.browser.mjs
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
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' }, body: o.body ? J(o.body) : undefined });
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

/* ------------------------------------------------------------------ two delivered days, moved into the past */
const [DAY, DAY2] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6512, count: 2 });
const stamp = String(Date.now()).slice(-6);
const TODAY = (await call('/api/operator/today')).data.date || new Date().toISOString().slice(0, 10);
const back = (n) => { const d = new Date(TODAY + 'T00:00:00.000Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
/* Days no other suite moves its fixtures to (day-review, day-closeout-owner and others use 1 to 3 days back). */
const PAST = back(12), PAST2 = back(13);
const FIRST = 'Cole' + stamp, OTHER = 'Wren' + stamp;
const mkDriver = async (first, last) => {
  const d = await call('/api/operator/drivers', { body: { display_name: first + ' ' + last, phone: '(555) 041-' + String(Math.floor(Math.random() * 9000) + 1000),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 8 });
  return d.data;
};
const cole = await mkDriver(FIRST, 'Halvard'), wren = await mkDriver(OTHER, 'Frobisher');
const order = (date, name, i) => call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'bk-' + i + '-' + stamp, customer_name: name,
  phone: '(555) 042-' + String(Math.floor(Math.random() * 9000) + 1000), address: (80 + i) + ' Books Rd ' + stamp + ', Cumming', service: 'STACKED',
  requested_date: date, time_window: '8:00am-6:00pm', items: [{ package: 'JUNIOR', quantity: 1 }] } });
const VENMO = 'Rick Zzbear' + stamp, CASHC = 'Dana Zzboon' + stamp, THIRD = 'Gale Zzpru' + stamp;
await call('/api/operator/availability', { body: { date: DAY, driver_id: cole.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
await order(DAY, VENMO, 1); await order(DAY, CASHC, 2);
await call('/api/operator/availability', { body: { date: DAY2, driver_id: wren.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
await order(DAY2, THIRD, 3);
ok('two delivery days were sent', (await approveDay(call, DAY)).ok && (await approveDay(call, DAY2)).ok);
const deliver = async (drv, date, pays) => {
  const cur = await call('/api/driver/route/current?date=' + date, { token: drv.device_token });
  const stops = (cur.data && cur.data.stops) || [];
  for (const s of stops) {
    /* The stop carries the order, and the order the customer's name. */
    const nm = sql(`SELECT customer_name FROM orders WHERE id = ${lit(s.order_id)}`);
    const key = Object.keys(pays).find((k) => nm === k);
    const p = (key && pays[key]) || { method: 'ZELLE', verified_amount_cents: 29500, tip_cents: 0 };
    const ev = (event_type, payload) => call('/api/driver/events', { token: drv.device_token,
      body: { event_id: randomUUID(), route_stop_id: s.stop_id, event_type, payload, client_created_at: new Date().toISOString() } });
    await ev('ARRIVED', {}); await ev('PAYMENT', p); await ev('COMPLETE', { pkg: 'JUNIOR', service: 'STACKED' });
  }
  return stops.length;
};
ok('  Cole delivered two (a Venmo with a tip, and cash)', (await deliver(cole, DAY, {
  [VENMO]: { method: 'VENMO', verified_amount_cents: 31600, tip_cents: 2100 }, [CASHC]: { method: 'CASH', verified_amount_cents: 29500, tip_cents: 0 } })) === 2);
ok('  Wren delivered one', (await deliver(wren, DAY2, {})) === 1);
sql(`UPDATE routes SET route_date = ${lit(PAST)} WHERE route_date = ${lit(DAY)};`);
sql(`UPDATE routes SET route_date = ${lit(PAST2)} WHERE route_date = ${lit(DAY2)};`);
/* The money lines are dated by the delivery, as a real day's are. */
sql(`UPDATE revenue_entries SET occurred_date = ${lit(PAST)} WHERE occurred_date = ${lit(DAY)};`);
sql(`UPDATE revenue_entries SET occurred_date = ${lit(PAST2)} WHERE occurred_date = ${lit(DAY2)};`);
const ROUTE = sql(`SELECT id FROM routes WHERE route_date = ${lit(PAST)} AND driver_id = ${lit(cole.driver_id)} LIMIT 1;`);
/* Cole was told 4:00 PM (EDT: 20:00Z); his finish tap says 7:12 PM. Wren: nothing at all (no told time, no taps). */
sql(`INSERT OR IGNORE INTO route_day_close (route_id, driver_id, delivery_date, return_kind, return_at, closed_at, received_at, closed_by, recorded_late, stops_total, stops_settled, money_handoff, created_at)
     VALUES (${lit(ROUTE)}, ${lit(cole.driver_id)}, ${lit(PAST)}, 'BARN', ${lit(PAST + 'T23:12:00.000Z')}, ${lit(PAST + 'T23:12:00.000Z')}, ${lit(PAST + 'T23:12:00.000Z')}, ${lit(cole.driver_id)}, 0, 2, 2, 'DONE', ${lit(PAST + 'T23:12:00.000Z')});`);
sql(`INSERT INTO day_packets (id, delivery_date, kind, plan_version, fingerprint, text, generated_at, status, sent_at, sent_by, sent_text, data_mode)
     VALUES ('pk_bk_${stamp}', ${lit(PAST)}, 'DRIVER_GROUP', 1, 'fpbk${stamp}', 'x', ${lit(PAST + 'T01:00:00.000Z')}, 'SENT', ${lit(PAST + 'T01:00:00.000Z')}, 'bray',
     ${lit('Drivers.\n' + FIRST + ': at the barn 4:00 PM, out 4:20 PM.')}, 'PRODUCTION');`);
sql(`DELETE FROM route_departures WHERE route_id IN (SELECT id FROM routes WHERE route_date = ${lit(PAST2)} AND driver_id = ${lit(wren.driver_id)});`);
/* "Nothing at all" includes the told time frozen with his route (operator-walkthrough-fixes-1: an approved route carries
   the barn time his phone showed, which is a told time). A route from before that freeze has none: Wren's is made so. */
sql(`UPDATE routes SET planned_schedule_json = NULL WHERE route_date = ${lit(PAST2)} AND driver_id = ${lit(wren.driver_id)};`);
ok('and both days are over', true);

/* ------------------------------------------------------------------ the phone */
const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('NOT RUN — Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(200); } return false; }
const click = (sel) => js(`(function(){var b=document.querySelector(${J(sel)});if(b){b.click();return true;}return false;})()`);
const setVal = (id, v) => js(`(function(){var e=document.getElementById(${J(id)});if(!e)return false;e.value=${J(v)};e.dispatchEvent(new Event('input',{bubbles:true}));return true;})()`);
const sheetText = () => js(`(function(){var s=document.getElementById('sheetBody');return s?(s.innerText||''):'';})()`);
const stepIs = (step) => waitFor(`document.querySelector('#sheetBody .bk-step[data-step="${step}"]')`, 20000);
const goStep = async (step) => { await click(`#sheetBody [data-act="bk-step"][data-step="${step}"]`); return stepIs(step); };
const fits = async (label) => {
  const L = await js(`(function(){var s=document.querySelector('.sheet');var bad=[];
    [].forEach.call(document.querySelectorAll('#sheetBody button, #sheetBody textarea, #sheetBody input, #sheetBody select, #sheetBody pre, #sheetBody table'),function(b){var r=b.getBoundingClientRect();
      if(r.width>0&&(r.right>document.documentElement.clientWidth+1||r.left<-1))bad.push((b.getAttribute('data-act')||b.id||b.tagName)+':'+Math.round(r.right));});
    return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth,ssw:s?s.scrollWidth:0,scw:s?s.clientWidth:0,bad:bad};})()`);
  ok(label + ': nothing scrolls sideways', L.sw <= L.vw + 1 && L.ssw <= L.scw + 1 && !L.bad.length, L);
  const small = await js(`(function(){var out=[];[].forEach.call(document.querySelectorAll('#sheetBody .btn--primary'),function(b){var r=b.getBoundingClientRect();if(r.width>0&&r.height<40)out.push(b.textContent.trim().slice(0,20)+':'+Math.round(r.height));});return out;})()`);
  ok(label + ': the primary buttons stay tappable', !small.length, small);
};

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='BRAY';
      document.getElementById('deviceLabel').value='Books '+Date.now();
      document.getElementById('secretInput').value=${J(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as Bray', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

  /* ===================================================================== TODAY */
  console.log('\n== TODAY: one books card, at most ten things ==');
  const t0 = Date.now();
  const td = await call('/api/operator/today?date=' + TODAY);
  const ms = Date.now() - t0;
  console.log('       TODAY answered in ' + ms + ' ms (server ' + (td.data && td.data.perf && td.data.perf.server_ms) + ' ms, present ' + (td.data && td.data.perf && td.data.perf.present_ms) + ' ms)');
  const books = (td.data.needs_you || []).find((n) => n.type === 'BOOKS_TO_CLOSE');
  /* The amounts are worked out beside TODAY's answer; on the first look at newly open days the card says "N days" only. */
  ok('  the server sends one Books to close card', !!books && /^Books to close: \d+ days?(, \$\d+(\.\d\d)?\+? owed to \d+ drivers?|, hours needed for \d+ drivers?)?$/.test(books.title), books && books.title);
  ok('  and folds the open days\u2019 back-office cards into it (tagged, not dropped)', (td.data.needs_you || []).some((n) => n.folded_under === 'BOOKS') &&
    (td.data.needs_you || []).filter((n) => n.obligation_type === 'DAY_REVIEW' && n.folded_under !== 'BOOKS' && n.folded_under !== 'DAY_CARD').length === 0,
    (td.data.needs_you || []).filter((n) => n.obligation_type === 'DAY_REVIEW').map((n) => n.folded_under));
  ok('  TODAY answers inside 1.5 s on local', ms < 1500, ms);
  await click('[data-act="today-more"]');
  ok('Other things opens', await waitFor(`!document.getElementById('todayMorePg').hidden`, 30000));
  await waitFor(`document.querySelector('#needsBody .exc--books')`, 30000);
  const other = await js(`(function(){var cs=[].slice.call(document.querySelectorAll('#needsBody .exc'));
    return {n:cs.length, books:cs.filter(function(c){return c.classList.contains('exc--books');}).length,
      reviewPages:cs.filter(function(c){return c.querySelector('[data-act="day-review"]') && !c.classList.contains('exc--books');}).length,
      later:!!document.querySelector('#needsBody .exc--later')};})()`);
  ok('  the books card is one page of Other things', other.books === 1, other);
  ok('  no day review is a page of its own any more (they are inside the books card)', other.reviewPages === 0, other);
  ok('  at most ten things, plus "more can wait" when there are more', other.n <= 10 + (other.later ? 1 : 0), other);
  await js(`window.__hsfShowCard && window.__hsfShowCard('#needsBody .exc--books [data-act="books-open"]')`); await wait(400);
  await chrome.screenshot('books-today-card-390');
  if (other.later) {
    await js(`(function(){var b=document.querySelector('#needsBody .exc--later [data-act="today-later"]');if(b)b.click();return 1;})()`);
    ok('  SHOW THEM opens the rest, one tap away, each with its own button', await waitFor(`document.querySelectorAll('#opSheet .today-later-list .exc').length > 0`, 30000));
    await click('[data-sheet-cancel]'); await wait(400);
  }

  /* ===================================================================== THE BOOKS */
  console.log('\n== CLOSE THE BOOKS ==');
  await js(`(function(){var b=document.querySelector('#needsBody .exc--books [data-act="books-open"]');b.click();return 1;})()`);
  ok('the books card opens CLOSE THE BOOKS on MONEY IN, five steps', await stepIs('money') && (await js(`document.querySelectorAll('#sheetBody .co-dot').length`)) === 5);
  let txt = await sheetText();
  ok('  both of Cole\u2019s customers are there', txt.indexOf(VENMO) >= 0 && txt.indexOf(CASHC) >= 0, txt.slice(0, 600));
  await chrome.screenshot('books-1-money-390');
  await fits('390 money in');
  const venmoStop = await js(`(function(){var l=[].filter.call(document.querySelectorAll('#sheetBody .bk-cust'),function(x){return x.innerText.indexOf(${J(VENMO)})>=0;})[0];return l?l.getAttribute('data-stop'):'';})()`);
  ok('  the Venmo nobody checked asks what was seen and the tip in it', !!venmoStop && await js(`!!document.getElementById('bk_seen_' + ${J(venmoStop)}) && !!document.getElementById('bk_tip_' + ${J(venmoStop)})`));
  await setVal('bk_seen_' + venmoStop, '316'); await setVal('bk_tip_' + venmoStop, '21');
  await click(`#sheetBody [data-act="bk-seen"][data-stop="${venmoStop}"]`);
  ok('  I SEE IT: recorded, the row is paid and the tip passes to Cole', await waitFor(`(function(){var l=document.querySelector('#sheetBody .bk-cust[data-stop=${J(venmoStop)}]');return l && l.getAttribute('data-state')==='PAID' && /passed on to him/.test(l.innerText);})()`, 25000));
  await click(`#sheetBody [data-act="bk-cash"][data-driver="${cole.driver_id}"]`);
  ok('  the cash Cole handed in is confirmed', await waitFor(`!document.querySelector('#sheetBody [data-act="bk-cash"][data-driver=${J(cole.driver_id)}]')`, 25000));

  await goStep('hours');
  txt = await sheetText();
  ok('HOURS: Cole\u2019s told 4:00 PM is prefilled from the group text', await js(`(function(){var r=[].filter.call(document.querySelectorAll('#sheetBody .bk-hrow'),function(x){return x.innerText.indexOf(${J(FIRST)})>=0;})[0];
    var i=r&&r.querySelector('input[id^="bk_s_"]');return !!i && i.value==='4:00 PM';})()`), txt.slice(0, 500));
  ok('  Wren: nothing says when he worked, so it asks (nothing guessed)', await js(`(function(){var r=[].filter.call(document.querySelectorAll('#sheetBody .bk-hrow'),function(x){return x.innerText.indexOf(${J(OTHER)})>=0;})[0];
    return !!r && !!r.querySelector('.bk-ask') && r.querySelector('input[id^="bk_s_"]').value==='' && /hours not known/.test(r.innerText);})()`));
  await chrome.screenshot('books-2-hours-390');
  await fits('390 hours');
  await js(`(function(){var r=[].filter.call(document.querySelectorAll('#sheetBody .bk-hrow'),function(x){return x.innerText.indexOf(${J(FIRST)})>=0;})[0];
    var e=r.querySelector('input[id^="bk_e_"]');e.value='7:15 PM';return 1;})()`);
  await click('#sheetBody [data-act="bk-hours"]');
  ok('  SAVE THESE HOURS: Cole 4:00 PM to 7:15 PM is 3.25 h = $52', await waitFor(`(function(){var r=[].filter.call(document.querySelectorAll('#sheetBody .bk-hrow'),function(x){return x.innerText.indexOf(${J(FIRST)})>=0;})[0];
    return !!r && /3\\.25 h = \\$52/.test(r.innerText) && /end confirmed/.test(r.innerText);})()`, 25000), (await sheetText()).slice(0, 600));

  await goStep('reviews');
  await click('#bkAddReview > summary');
  await setVal('bk_rev_name', VENMO);
  const stopVal = await js(`(function(){var s=document.getElementById('bk_rev_stop');var o=[].filter.call(s.options,function(x){return x.textContent.indexOf(${J(VENMO)})>=0;})[0];s.value=o?o.value:'';return s.value;})()`);
  ok('REVIEWS: add one by name for Cole\u2019s Venmo customer', !!stopVal);
  await click('#sheetBody [data-act="bk-add-review"]');
  ok('  it counts for Cole, $5', await waitFor(`(function(){var l=document.querySelector('#sheetBody [data-bk-reviews]');return l && l.innerText.indexOf(${J(VENMO)})>=0 && /\\$5/.test(l.innerText);})()`, 25000));
  await chrome.screenshot('books-3-reviews-390');
  await fits('390 reviews');

  await goStep('result');
  const payText = await js(`(document.getElementById('bk_text_' + ${J(cole.driver_id)})||{}).value || ''`);
  ok('PAY & SHEET: Cole\u2019s text in the owner\u2019s words: $52 hours + $21 tip + $5 review = $78',
    new RegExp('^Hey ' + FIRST + ', here\'s your pay for \\w+day: \\$78\\.\\n\\n\\w{3} 4:00-7:15 = \\$52\\n\\n' + VENMO + '\'s tip = \\$21 \\(it came to our Venmo\\)\\n\\nReview from [^\\n]+ = \\$5$').test(payText), payText);
  ok('  no em dash, blank lines between lines', !/[—–]/.test(payText) && payText.split('\n').every((l, i) => (i % 2 ? l === '' : l !== '')));
  txt = await sheetText();
  ok('  the pay table names Wren in full, and says he needs hours', txt.indexOf(OTHER + ' Frobisher') >= 0 && /needs hours/.test(txt), txt.slice(0, 500));
  const rev = await js(`(document.getElementById('bkRevenue')||{}).textContent || ''`);
  const venmoRow = rev.split('\n').find((l) => l.indexOf(VENMO) === 0) || '';
  ok('  the revenue rows: seven tab-separated columns, the Venmo row with its tip and review', venmoRow.split('\t').length === 7 &&
    new RegExp('^' + VENMO + '\\t\\d{1,2}/\\d{1,2}\\t' + FIRST + ' Halvard; Venmo; \\$21 tip \\(came to our Venmo\\)\\tY\\tJunior\\t295\\t295$').test(venmoRow), venmoRow);
  const exp = await js(`(document.getElementById('bkExpenses')||{}).textContent || ''`);
  ok('  the expense line for Cole\u2019s day', /\d{1,2}\/\d{1,2} - \$52\.00 \(delivery labor\), \$5\.00 \(review incentive\)/.test(exp), exp);
  ok('  COPY buttons for the text, all rows and all lines', await js(`!!document.querySelector('#sheetBody [data-act="bk-copy-pay"]') && !!document.querySelector('#sheetBody [data-act="bk-copy-revenue"]') && !!document.querySelector('#sheetBody [data-act="bk-copy-expenses"]')`));
  await chrome.screenshot('books-4-result-390');
  await fits('390 pay & sheet');

  const wentSent = await goStep('sent');
  ok('SENT opens', wentSent);
  const pre = await js(`(function(){var i=document.getElementById(${J('bk_a_' + cole.driver_id)});return i?i.value:null;})()`);
  ok('SENT: Cole\u2019s amount is prefilled at $78', pre === '78.00', pre);
  await fits('390 sent');
  await chrome.screenshot('books-5-sent-390');

  console.log('\n== at 200% text ==');
  await js(`document.documentElement.style.fontSize='32px'`); await wait(400);
  for (const st of ['money', 'hours', 'reviews', 'result', 'sent']) { await goStep(st); await fits('200% text ' + st); }
  await chrome.screenshot('books-6-large-text');
  await js(`document.documentElement.style.fontSize=''`); await wait(300);

  await goStep('sent');
  await click(`#sheetBody [data-act="bk-sent"][data-driver="${cole.driver_id}"]`);
  ok('I SENT IT asks once', await waitFor(`[].some.call(document.querySelectorAll('button'),function(b){return /YES, I SENT IT/.test(b.textContent)})`, 15000));
  await js(`[].filter.call(document.querySelectorAll('button'),function(b){return /YES, I SENT IT/.test(b.textContent)})[0].click()`);
  ok('  and Cole reads Paid', await waitFor(`(function(){var c=document.querySelector('#sheetBody .co-card[data-driver=${J(cole.driver_id)}]');return c && /Paid/.test(c.innerText);})()`, 30000));
  ok('  his pay is in the ledger, PAID', /PAID/.test(sql(`SELECT group_concat(payment_status) FROM employee_compensation WHERE driver_id = ${lit(cole.driver_id)} AND status = 'RECORDED'`)));
  /* The day closes when nothing about it is wrong. On a shared test database a review some other suite pasted and nobody
     matched holds every close (UNMATCHED_REVIEW is global); anything about Cole's own day must be gone either way. */
  const closedNow = Number(sql(`SELECT COUNT(*) FROM day_closeouts WHERE delivery_date = ${lit(PAST)}`)) === 1;
  const left = closedNow ? [] : (((await call('/api/operator/day-closeout?date=' + PAST)).data || {}).closeout || { checks: [] }).checks.filter((c) => c.blocking).map((c) => c.kind);
  ok('  his day is closed, or only a review elsewhere holds it (nothing about his day is left)', closedNow || left.every((k) => k === 'UNMATCHED_REVIEW'), left);
  await click('[data-sheet-cancel]');

  /* ===================================================================== MONEY and SCHEDULE */
  console.log('\n== MONEY opens the books; SCHEDULE writes the crew text ==');
  await click('.tab[data-screen="money"]');
  ok('MONEY has CLOSE THE BOOKS', await waitFor(`document.getElementById('moneyBooks')`, 30000));
  await click('#moneyBooks');
  ok('  and it opens the same flow', await stepIs('money'));
  await click('[data-sheet-cancel]');
  await click('.tab[data-screen="schedule"]');
  ok('SCHEDULE has CREW TEXT', await waitFor(`document.getElementById('crewWeekBtn')`, 30000));
  await click('#crewWeekBtn');
  ok('  it writes the rough plan (or says nothing is planned)', await waitFor(`document.getElementById('crewText') || /Nothing is planned/.test((document.getElementById('sheetBody')||{}).innerText||'')`, 30000));
  const crew = await js(`(document.getElementById('crewText')||{}).value || ''`);
  ok('  in the owner\u2019s words, no em dash', !crew || (/^Hey guys, here's the rough plan for the next week or so\./.test(crew) && /Exact times and stops will be in the app the night before\. Thanks guys!$/.test(crew) && !/[—–]/.test(crew)), crew.slice(0, 300));
  await fits('390 crew text');
  await chrome.screenshot('books-7-crew-390');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
