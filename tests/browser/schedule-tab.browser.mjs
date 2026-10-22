/* SCHEDULE — THE TAB LYLE LOOKS AT (schedule-tab-1, owner 2026-10-18).
 *
 * Owner: "make a live updated and clear schedule for the operator to look at in the app that has its own tab."
 *
 * One order booked for tomorrow (business date) through the real order endpoint, then on Lyle's phone:
 * SCHEDULE is a tab; it opens on seven day cards, today first and open, the rest closed; tomorrow says
 * "Not sent yet" with the order in it; a tap opens and closes a day and changes nothing; tapping the order
 * opens the order sheet; it says "Updated h:mm"; 390 and 320 wide never scroll sideways and every tab label
 * stays whole.
 * ROOM AND COULD MOVE (schedule-capacity-1, owner 2026-10-20): every day card says its room in one line ("Room for N more",
 * "No drivers yet", "Over by about N"); a could-move row opens the existing move-to-a-day sheet with the suggested day
 * picked; 390, 320 and 200% text stay whole. The numbers themselves are held by backend/schedule-view. */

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
  /* An intended inner sideways scroller (data-hscroll: SCHEDULE's week lanes, schedule-calendar-1) may hold content past the
     edge; the scroller itself may not, and the page may never scroll sideways. */
  var wide = [].filter.call(document.querySelectorAll('#main *'), function (e) { var r = e.getBoundingClientRect();
      return r.width > 0 && r.right > vw + 1 && !(e.parentNode && e.parentNode.closest && e.parentNode.closest('[data-hscroll]')); })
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
  {
    const rooms = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('.sch-day'), function (c) {
      var r = c.querySelector('.sch-room'); return r ? r.textContent : null; }))`));
    ok('every day card says its room in one line (Room for N more / No drivers yet / Full / Over by about N / why not)',
      rooms.length === 7 && rooms.every((t) => /^(Room for .+ more( Junior| Juniors)?|Routes sent( · room for .+ more Juniors?)?|No drivers yet|Full|Over by about .+|Room unknown: .+)( · \d+ could move)?$/.test(t || '')), rooms);
  }
  await chrome.screenshot('schedule-390');

  console.log('\n== a tap opens a day and changes nothing ==');
  await js(`document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-toggle').click(); 1`);
  ok('tomorrow opens', await waitFor(`!document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-body').hidden`, 3000));
  const body = await js(`document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-body').innerText`);
  ok('  with the order in it, its town and its amount', body.includes(NAME) && /Cumming/.test(body) && /\$\d/.test(body), body.slice(0, 400));
  ok('  and no button that changes anything', await js(`[].every.call(document.querySelectorAll('#main [data-act]'), function (b) {
    /* sch-move (schedule-capacity-1) opens the move-to-a-day sheet; nothing changes until I SENT IT there.
       crew-week (books-rhythm-1, CREW TEXT in the header) opens the crew text sheet: a GET and two copy buttons. */
    return ['sch-toggle', 'order-edit', 'sch-move', 'map-stop', 'go-routes', 'crew-week'].indexOf(b.getAttribute('data-act')) !== -1; })`),
    await js(`[].map.call(document.querySelectorAll('#main [data-act]'), function (b) { return b.getAttribute('data-act'); })
      .filter(function (a) { return ['sch-toggle', 'order-edit', 'sch-move', 'map-stop', 'go-routes', 'crew-week'].indexOf(a) === -1; })`));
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

  console.log('\n== every day opens its workspace (operator-parity-1) ==');
  {
    const opens = await js(`[].map.call(document.querySelectorAll('.sch-day'), function (c) { var b = c.querySelector('.sch-open[data-act="go-routes"]'); return b ? b.getAttribute('data-date') : null; })`);
    eq('each of the seven days has Open the day, for its own date', opens, cards.map((c) => c.date));
    await js(`document.querySelector('.sch-day[data-date="${TOMORROW}"] .sch-open').click(); 1`);
    ok('Open the day opens that day\'s workspace', await waitFor(`document.getElementById('routeDate') && document.getElementById('routeDate').value === ${J(TOMORROW)}`, 15000),
      await js(`(document.getElementById('routeDate')||{}).value||null`));
    await js(`document.querySelector('#tabs [data-screen="today"]').click(); 1`);
    ok('TODAY: Recent changes sits with the plan when there is a plan path, else on the first page', await waitFor(`(function(){
      var paths = (document.getElementById('todayBlocks')||{getAttribute:function(){return null;}}).getAttribute('data-paths');
      var box = document.getElementById('recentBox'); if (paths === null || !box) return false;
      return (' ' + paths + ' ').indexOf(' plan ') !== -1 ? !!box.closest('#todayPlanPg') : !!box.closest('#todayLead'); })()`, 20000),
      await js(`JSON.stringify({ paths: (document.getElementById('todayBlocks')||{getAttribute:function(){return null;}}).getAttribute('data-paths'),
        inPlan: !!(document.getElementById('recentBox')||{closest:function(){return null;}}).closest('#todayPlanPg'),
        inLead: !!(document.getElementById('recentBox')||{closest:function(){return null;}}).closest('#todayLead'), box: !!document.getElementById('recentBox') })`));
    await js(`document.querySelector('#tabs [data-screen="schedule"]').click(); 1`);
    await waitFor(`document.querySelector('.sch-day[data-date="${TOMORROW}"]')`, 15000);
    await js(`(function(){ var c = document.querySelector('.sch-day[data-date="${TOMORROW}"]'); if (c.querySelector('.sch-body').hidden) c.querySelector('.sch-toggle').click(); return 1; })()`);
  }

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

  console.log('\n== room and could move, as drawn (the answer stubbed in the page; nothing written) ==');
  {
    const real = (await api('/api/operator/schedule?days=7')).data;
    const R = (real && (real.data || real)) || {};
    const D = (R.schedule || []).map((x) => x.date);
    const dow = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
    const WEEKEND = D.slice(1).find((d) => dow(d) === 6) || D.slice(1).find((d) => dow(d) === 0) || D[6];
    const ORDER_ID = (o.data && (o.data.order_id || (o.data.data || {}).order_id)) || null;
    const day = (i, extra) => ({ date: D[i], day_words: (R.schedule[i] || {}).day_words, is_today: i === 0, state: 'NOTHING', state_words: 'Nothing booked',
      deliveries: 0, money_cents: 0, money_words: '$0', drivers: [], orders: [], not_on_route: [], said_yes: [], free: [],
      room: { state: 'NO_DRIVERS', line: 'No drivers yet', attention: false }, could_move: [], ...extra });
    const fixture = { ok: true, from: D[0], days: 7, today: D[0], refresh_seconds: 60, barn: null, schedule: [
      day(0),
      day(1, { state: 'NOT_SENT', state_words: 'Not sent yet', deliveries: 1, money_cents: 29500, money_words: '$295',
        orders: [{ order_id: ORDER_ID, customer_name: NAME, town: 'Cumming', package_words: 'Junior, stacked', amount_words: '$295' }],
        said_yes: [{ driver_id: 'drv_s', driver_name: 'Sam Stub', hours: '8:00 AM to 5:00 PM' }],
        room: { state: 'ROOM', line: 'Room for 3½ more Juniors', attention: false, room_je: 3.5 },
        could_move: [{ order_id: ORDER_ID, customer_name: NAME, je: 1, reason: 'Weekday delivery: ' + ((R.schedule.find((x) => x.date === WEEKEND) || {}).day_words || WEEKEND) + ' has room.', to_date: WEEKEND }] }),
      day(2, { state: 'NOT_SENT', state_words: 'Not sent yet', deliveries: 4, money_cents: 118000, money_words: '$1,180',
        orders: [1, 2, 3, 4].map((k) => ({ order_id: 'ord_over' + k, customer_name: 'ZZ Over Stub ' + k, town: 'Cumming', package_words: 'Junior, stacked', amount_words: '$295' })),
        room: { state: 'OVER', line: 'Over by about 2 Juniors', attention: true, over_je: 2 },
        could_move: [4, 3].map((k) => ({ order_id: 'ord_over' + k, customer_name: 'ZZ Over Stub ' + k, je: 1,
          reason: 'Doesn’t fit: the day is over by about 2 Juniors.', to_date: null })) }),
      day(3, { room: { state: 'ROOM', line: 'Room for 9 more Juniors', attention: false, room_je: 9 },
        said_yes: [{ driver_id: 'drv_t', driver_name: 'Tia Stub With A Very Long Name', hours: '8:00 AM to 5:00 PM' }] }),
      day(4), day(5), day(6)] };
    await js(`(function(){ var real = window.__hsfRealFetch || window.fetch; window.__hsfRealFetch = real; var body = ${J(J(fixture))};
      window.fetch = function (u, o) { if (String(u).indexOf('/api/operator/schedule') !== -1)
        return Promise.resolve(new Response(body, { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return real.apply(this, arguments); }; return 1; })()`);
    const before = Number(await js(`document.body.getAttribute('data-hsf-schedule')`));
    await js(`document.querySelector('#tabs [data-screen="today"]').click(); 1`);
    await wait(400);
    await js(`document.querySelector('#tabs [data-screen="schedule"]').click(); 1`);
    ok('it reads the week again', await waitFor(`Number(document.body.getAttribute('data-hsf-schedule')) > ${before} && document.querySelectorAll('.sch-day').length === 7`, 15000));
    const faces = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('.sch-day'), function (c) {
      var r = c.querySelector('.sch-room'); return { room: r ? r.textContent : null, attn: !!(r && r.classList.contains('sch-room--attn')) }; }))`));
    eq('each day says its room on its face', faces.map((f) => f.room), ['No drivers yet', 'Room for 3½ more Juniors · 1 could move',
      'Over by about 2 Juniors · 2 could move', 'Room for 9 more Juniors', 'No drivers yet', 'No drivers yet', 'No drivers yet']);
    eq('  louder only when something needs attention (the day over capacity)', faces.map((f) => f.attn), [false, false, true, false, false, false, false]);
    await chrome.screenshot('schedule-capacity-390');
    await js(`(function(){ [1, 2].forEach(function (i) { var c = document.querySelectorAll('.sch-day')[i]; if (c.querySelector('.sch-body').hidden) c.querySelector('.sch-toggle').click(); }); return 1; })()`);
    const moves = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('.sch-day')[2].querySelectorAll('.sch-move-row'), function (b) { return b.innerText.replace(/\\s+/g, ' ').trim(); }))`));
    ok('the over-full day lists the orders that do not fit, each with why', moves.length === 2 && /ZZ Over Stub 4/.test(moves[0]) && /Doesn’t fit/.test(moves[0]), moves);
    const mv = await js(`(document.querySelectorAll('.sch-day')[1].querySelector('.sch-move-row')||{}).innerText||''`);
    ok('the weekday order says it could go to the weekend day, and why', mv.indexOf(NAME) !== -1 && /Weekday delivery: .* has room\./.test(mv), mv);
    await chrome.screenshot('schedule-could-move-390');
    for (const [w, px] of [[320, 16], [390, 32], [320, 32]]) {
      await chrome.setViewport(w, 844);
      await js(`document.documentElement.style.fontSize='${px}px'; window.dispatchEvent(new Event('resize')); 1`);
      await wait(400);
      const m = JSON.parse(await js(LAYOUT));
      ok(w + ' wide at ' + (px === 16 ? '100' : '200') + '% text: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
      const clip = await js(`[].filter.call(document.querySelectorAll('.sch-room, .sch-move-row'), function (e) { return e.scrollWidth > e.clientWidth + 1; }).length`);
      eq('  the room lines and could-move rows are whole', clip, 0);
      if (px === 32) await chrome.screenshot('schedule-capacity-' + w + '-200');
    }
    await js(`document.documentElement.style.fontSize=''; 1`);
    await chrome.setViewport(390, 844);
    if (ORDER_ID) {
      await js(`document.querySelectorAll('.sch-day')[1].querySelector('.sch-move-row').click(); 1`);
      ok('a could-move row opens the existing move-to-a-day sheet', await waitFor(`/Move to a day/.test((document.querySelector('#opSheet h2')||{}).textContent||'')`, 10000));
      eq('  with the suggested day picked', await js(`(document.getElementById('nd_date')||{}).value||''`), WEEKEND);
      const moved = (await api('/api/operator/orders/' + ORDER_ID)).data;
      const od = (moved && (moved.data || moved).order) || {};
      eq('  and nothing moved', od.planned_date || od.requested_date, TOMORROW);
      await chrome.screenshot('schedule-move-sheet-390');
      await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
    }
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
