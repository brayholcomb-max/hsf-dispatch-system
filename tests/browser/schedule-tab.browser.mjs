/* SCHEDULE — THE TAB LYLE LOOKS AT (schedule-tab-1, owner 2026-10-18).
 *
 * Owner: "make a live updated and clear schedule for the operator to look at in the app that has its own tab."
 *
 * One order booked for tomorrow (business date) through the real order endpoint, then on Lyle's phone:
 * SCHEDULE is a tab; it opens on seven day cards, today first and open, the rest closed; tomorrow says
 * "Not sent yet" with the order in it; a tap opens and closes a day and changes nothing; tapping the order
 * opens the order sheet; it says "Updated h:mm"; 390 and 320 wide never scroll sideways and every tab label
 * stays whole. */

import { mkdirSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

const stamp = String(Date.now()).slice(-6);
const first = await api('/api/operator/schedule?days=2');
eq('the schedule answers', first.status, 200);
const days0 = (first.data && (first.data.data || first.data).schedule) || [];
const TOMORROW = days0[1] && days0[1].date;
ok('it starts today', days0[0] && days0[0].is_today === true, days0[0]);
const NAME = 'ZZ Schedule Tab ' + stamp;
const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'sch-' + stamp,
  customer_name: NAME, phone: '(555) 017-' + stamp.slice(-4), address: '417 Invented Schedule Ln, Cumming, GA 30040',
  service: 'STACKED', requested_date: TOMORROW, payment_preference: 'CASH', expected_home: 'YES',
  source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
ok('an order for tomorrow', o.status === 200 || o.status === 201, o.data);

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (s) => chrome.eval(s);
async function waitFor(cond, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const LAYOUT = `(function(){
  var vw = innerWidth;
  var wide = [].filter.call(document.querySelectorAll('#main *'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1; })
    .map(function (e) { return e.tagName + '.' + e.className; }).slice(0, 5);
  var tabs = [].map.call(document.querySelectorAll('#tabs .tab'), function (t) {
    var r = t.getBoundingClientRect(), l = t.querySelector('.tab-l'), lr = l.getBoundingClientRect();
    return { s: t.getAttribute('data-screen'), h: Math.round(r.height), inside: r.left >= -2 && r.right <= vw + 2,
      labelInTab: lr.left >= r.left - 1 && lr.right <= r.right + 1, oneLine: lr.height < parseFloat(getComputedStyle(l).lineHeight || '0') * 1.6 || lr.height < 30 };
  });
  return JSON.stringify({ vw: vw, sideways: document.documentElement.scrollWidth > vw + 1, wide: wide, tabs: tabs });
})()`;

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      document.getElementById('deviceLabel').value='Schedule ' + Date.now();
      document.getElementById('newPin').value='5252';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='5252'; document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 20000));

  console.log('\n== SCHEDULE is a tab ==');
  const tabs = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#tabs .tab'), function (t) {
    return { s: t.getAttribute('data-screen'), text: t.querySelector('.tab-l').textContent.trim() }; }))`));
  eq('the tab bar: Today, Now, Schedule, Orders, Money', tabs.map((t) => t.text), ['Today', 'Now', 'Schedule', 'Orders', 'Money']);
  await js(`document.querySelector('#tabs [data-screen="schedule"]').click(); 1`);
  ok('it opens and loads', await waitFor(`document.getElementById('schedTitle') && document.body.getAttribute('data-hsf-schedule')`, 20000));
  eq('  titled Schedule', await js(`document.getElementById('schedTitle').textContent`), 'Schedule');
  eq('  SCHEDULE is lit', await js(`document.querySelector('.tab--on').getAttribute('data-screen')`), 'schedule');
  ok('  it says when it was updated', /^Updated \d{1,2}:\d{2}$/.test(await js(`document.getElementById('schedUpdated').textContent`)),
    await js(`document.getElementById('schedUpdated').textContent`));
  const cards = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('.sch-day'), function (c) {
    return { date: c.getAttribute('data-date'), state: c.getAttribute('data-state'),
      open: !c.querySelector('.sch-body').hidden, head: c.querySelector('.sch-toggle').innerText }; }))`));
  eq('seven days', cards.length, 7);
  ok('  today first, open; the rest closed', /^Today/.test(cards[0].head) && cards[0].open && cards.slice(1).every((c) => !c.open), cards);
  /* Tomorrow is normally not sent yet; an earlier suite in a gate round may have sent it, and then the new order
     is the one booked for that day and on no route. Either way the order is on tomorrow's card. */
  ok('  tomorrow is booked', cards[1].date === TOMORROW && ['NOT_SENT', 'SENT'].includes(cards[1].state), cards[1]);
  ok('  and says how on its face', cards[1].state === 'SENT' ? /Sent to drivers/.test(cards[1].head) : /Not sent yet/.test(cards[1].head), cards[1].head);
  await chrome.screenshot('schedule-390');

  console.log('\n== a tap opens a day and changes nothing ==');
  await js(`document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-toggle').click(); 1`);
  ok('tomorrow opens', await waitFor(`!document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-body').hidden`, 3000));
  const body = await js(`document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-body').innerText`);
  ok('  with the order in it, its town and its amount', body.includes(NAME) && /Cumming/.test(body) && /\$\d/.test(body), body.slice(0, 400));
  ok('  and no button that changes anything', await js(`[].every.call(document.querySelectorAll('#main [data-act]'), function (b) {
    return ['sch-toggle', 'order-edit'].indexOf(b.getAttribute('data-act')) !== -1; })`));
  await chrome.screenshot('schedule-tomorrow-390');
  {
    const m = JSON.parse(await js(LAYOUT));
    ok('390 wide: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
    ok('  five tabs, inside the screen, 44px, labels whole', m.tabs.length === 5 && m.tabs.every((t) => t.inside && t.h >= 44 && t.labelInTab), m.tabs);
  }
  await chrome.setViewport(320, 760);
  await wait(500);
  {
    const m = JSON.parse(await js(LAYOUT));
    ok('320 wide: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
    ok('  five tabs, inside the screen, 44px, labels whole', m.tabs.length === 5 && m.tabs.every((t) => t.inside && t.h >= 44 && t.labelInTab), m.tabs);
    await chrome.screenshot('schedule-320');
  }
  await chrome.setViewport(390, 844);

  console.log('\n== an order opens the order sheet ==');
  await js(`(function(){ var b = [].filter.call(document.querySelectorAll('.sch-stop'), function (x) { return x.innerText.indexOf(${J(NAME)}) !== -1; })[0];
    if (b) b.click(); return !!b; })()`);
  ok('the order sheet opens', await waitFor(`document.getElementById('opSheet')`, 10000));

  console.log('\n== it asks again on its own ==');
  {
    const before = Number(await js(`document.body.getAttribute('data-hsf-schedule')`));
    await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
    await wait(300);
    await js(`document.querySelector('#tabs [data-screen="schedule"]').click(); 1`);
    ok('opening the tab again reads it again', await waitFor(`Number(document.body.getAttribute('data-hsf-schedule')) > ${before}`, 15000));
    ok('  and tomorrow stays as Lyle left it', await waitFor(`!document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-body').hidden`, 3000));
  }

  console.log('\n== a sent day, as drawn (the answer stubbed in the page; nothing written) ==');
  {
    const fixture = { ok: true, from: TOMORROW, days: 1, today: TOMORROW, refresh_seconds: 60, schedule: [{
      date: TOMORROW, day_words: 'Monday, Oct 19', is_today: true, state: 'SENT', state_words: 'Sent to drivers',
      deliveries: 3, money_cents: 92500, money_words: '$925',
      drivers: [{ driver_id: 'drv_x', driver_name: 'Ana Stub', driver_phone: '(555) 010-0001', barn_time: '6:45 AM',
        done: 1, money_cents: 92500, money_words: '$925', now_words: 'On the way to stop 2 · Two',
        stops: [
          { number: 1, order_id: 'ord_x1', customer_name: 'ZZ Stub One', town: 'Cumming', package_words: '1× Junior', amount_words: '$295', promise: '8:00am-10:00am', planned_arrival: '8:05 AM', status: 'DONE', status_words: 'Done' },
          { number: 2, order_id: 'ord_x2', customer_name: 'ZZ Stub Two', town: 'Dawsonville', package_words: '1× Junior', amount_words: '$335', fee_words: 'includes $40 long-distance fee', promise: null, planned_arrival: '9:10 AM', status: 'ON_THE_WAY', status_words: 'On the way' },
          { number: 3, order_id: 'ord_x3', customer_name: 'ZZ Stub Three', town: 'Gainesville', package_words: '1× Junior', amount_words: '$295', promise: 'Afternoon', planned_arrival: '10:30 AM', status: 'TO_GO', status_words: 'To go' }] }],
      orders: [], not_on_route: [{ order_id: 'ord_x4', customer_name: 'ZZ Stub Left Off', town: 'Cumming', package_words: '1× Junior', amount_words: '$295' }],
      said_yes: [], free: [{ driver_id: 'drv_y', driver_name: 'Cal Stub', driver_phone: '(555) 010-0003', hours: 'from 8:00 AM' }] }] };
    await js(`(function(){ var real = window.fetch, body = ${J(J(fixture))};
      window.fetch = function (u, o) { if (String(u).indexOf('/api/operator/schedule') !== -1)
        return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real.apply(this, arguments); }; return 1; })()`);
    const before = Number(await js(`document.body.getAttribute('data-hsf-schedule')`));
    await js(`document.querySelector('#tabs [data-screen="today"]').click(); 1`);
    await wait(400);
    await js(`document.querySelector('#tabs [data-screen="schedule"]').click(); 1`);
    ok('it reads again', await waitFor(`Number(document.body.getAttribute('data-hsf-schedule')) > ${before} && document.querySelector('.sch-drv')`, 15000));
    const drv = await js(`document.querySelector('.sch-drv').innerText`);
    ok('the driver, his barn time, his stops and his money', /Ana Stub/.test(drv) && /Barn 6:45 AM/.test(drv) && /3 stops/.test(drv) && /\$925/.test(drv), drv);
    ok('  what he is doing now, and how many are done', /On the way to stop 2/.test(drv) && /1 of 3 done/.test(drv), drv);
    eq('  his number calls him', await js(`document.querySelector('.sch-drv .sch-call').getAttribute('href')`), 'tel:5550100001');
    eq('  each stop says where it stands; "to go" is quiet', JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('.sch-drv .sch-stop'), function (b) {
      var p = b.querySelector('.sch-st'); return p ? p.textContent : ''; }))`)), ['Done', 'On the way', '']);
    ok('  the fee is said', /includes \$40 long-distance fee/.test(drv), drv);
    ok('an order on no route is said out loud', /on no route/.test(await js(`document.querySelector('.sch-wrong').innerText`)));
    ok('a driver who said yes and has nothing is listed as free', /Free, not used[\s\S]*Cal Stub/i.test(await js(`document.querySelector('.sch-free').innerText`)));
    const m = JSON.parse(await js(LAYOUT));
    ok('390 wide: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
    await chrome.screenshot('schedule-sent-390');
    await chrome.setViewport(320, 760); await wait(400);
    const m2 = JSON.parse(await js(LAYOUT));
    ok('320 wide: nothing scrolls sideways', !m2.sideways && !m2.wide.length, m2);
    await chrome.screenshot('schedule-sent-320');
    await chrome.setViewport(390, 844);
  }
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
