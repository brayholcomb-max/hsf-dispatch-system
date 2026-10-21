/* THE DAILY PLAN (PDF), ONE TAP FROM TODAY (daily-plan-1, owner 2026-10-17).
 *
 * Lyle, Saturday 7 AM: "I have looked and looked and I am not able to find the daily plan where you can save it as a
 * PDF... I find this incredibly helpful." It was a quiet PRINT SATURDAY on a sent day's workspace and an entry under
 * MORE. This suite holds the fix to what Lyle and Bray see on a 390-wide phone:
 *
 *   TODAY's first path is the plan (operator-redesign-1, O2): one tap and its page carries "Open the daily plan (PDF)"
 *   for today's approved day, on sight, without opening MORE, for Lyle (OPERATOR) AND Bray (BRAY); NOW does not repeat it;
 *   one tap opens the plan, already built: one table per driver, his approved barn time, every stop numbered, the
 *   customer's phone, "Collect $..." or "No payment this trip", money per driver and for the day;
 *   SAVE AS PDF / PRINT is the one primary and calls window.print();
 *   printed, each driver starts a new page and nothing above the plan is printed;
 *   390 wide never scrolls sideways.
 *
 * "Today" is the fixture day: the page's own business-date clock is pointed at it, as the Driver suites do. Every
 * fixture goes in through the real Operator endpoints. Synthetic data only; every name starts "ZZ".
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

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
const tail = stamp.slice(-4);
const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 8417, count: 1 });

console.log('\n== an approved day with two drivers, ' + DAY + ' ==');
const D = [];
for (const k of [0, 1]) {
  const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ Dplan' + ['ana', 'ben'][k] + ' ' + tail,
    phone: '(555) 017-' + String(Number(tail) + k).padStart(4, '0').slice(-4), training_status: 'READY', driver_tier: 1 } });
  const id = d.data && d.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'daily-plan browser fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: id, response: 'YES', requested_start: '07:00', estimated_end: '16:00' } });
  D.push(id);
}
ok('two drivers', D.every(Boolean), D);
const PHONES = [];
const order = async (k, driver, extra) => {
  const phone = '(555) 018-' + String(Number(tail) + k).padStart(4, '0').slice(-4);
  PHONES.push(phone);
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dplan-' + stamp + '-' + k,
    customer_name: 'ZZ Dplan Cust' + 'xyz'[k] + ' ' + tail, phone, address: (410 + k) + ' Invented Plan Ln, Cumming, GA 30040',
    service: 'STACKED', requested_date: DAY, planned_date: DAY, payment_preference: 'CASH', expected_home: 'YES',
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  /* Pinned to its driver the way HSF pins a referral (owner rule 10/8), so HSF's own plan uses both drivers. */
  await api('/api/operator/orders/' + (o.data && o.data.order_id), { method: 'PATCH', body: { preferred_driver_id: driver } });
  return o.data && o.data.order_id;
};
await order(0, D[0], { placement_access: 'Gate code 4321' });
await order(1, D[0], { amount_override_cents: 0, amount_override_reason: 'Fixture: free delivery, nothing to collect' });
await order(2, D[1], {});
/* HSF's own plan (not a MANUAL draft), so the approved routes carry the planner's barn time. */
const offered = await api('/api/operator/plan?date=' + DAY);
ok('the plan gives each driver a barn time', ((offered.data && offered.data.plan && offered.data.plan.assignments) || []).length === 2 &&
  offered.data.plan.assignments.every((a) => !!a.starts_at_barn), ((offered.data && offered.data.plan && offered.data.plan.assignments) || []).map((a) => [a.driver_id, a.starts_at_barn, (a.stops || []).length]));
const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'dplan-' + stamp,
  objective: offered.data.plan.objective, engine: offered.data.plan.engine,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved and sent', sent.status, 200);
const PKT = (await api('/api/operator/fallback-packet?date=' + DAY)).data || {};
eq('the plan has both drivers', (PKT.drivers || []).length, 2);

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
async function enroll(identity) {
  await chrome.goto('about:blank');
  await chrome.goto(API + '/operator/');
  await js(`(function(){try{localStorage.clear();sessionStorage.clear();}catch(e){}return 1;})()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='4141';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${J(identity)};
      document.getElementById('deviceLabel').value='DP '+Date.now();document.getElementById('newPin').value='4141';
      document.getElementById('secretInput').value=${J(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  return waitFor(`!document.getElementById('tabs').hidden`, 60000);
}
/* The fixture day is "today" on the page's own business-date clock. */
const pointTodayAt = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); };
  /* The server's day card knows nothing of the page's pointed clock: on this phone it asks nothing, so the plan path is
     the fixture day's approved plan (operator-redesign-1: a day card that asks something leads the plan path). */
  if (!window.__dpShim) { window.__dpShim = true; var f = window.fetch; window.fetch = function (u, o) { var p = f.call(this, u, o);
    if (String(u).indexOf('/api/operator/today?') === -1) return p;
    return p.then(function (r) { return r.clone().json().then(function (j) { var x = j && j.data ? j.data : j;
      if (x.saturday && x.saturday.cycle) x.saturday.cycle.action = null;
      return new Response(JSON.stringify(j), { status: r.status, headers: { 'Content-Type': 'application/json' } }); }); }); }; }
  return 1; })()`);
const openTab = (screen) => js(`(function(){ document.querySelector('#tabs [data-screen="${screen}"]').click(); return 1; })()`);
const noSideways = `document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1`;
const onSight = (sel) => `(function(){ var b = document.querySelector(${J(sel)}); if (!b || b.closest('[hidden]')) return false;
  var r = b.getBoundingClientRect(); return r.height >= 44 && r.top >= 0 && r.bottom <= innerHeight && r.right <= innerWidth + 1; })()`;
const cardOnSight = onSight('#main #dailyPlanCard[data-act="daily-plan-open"]');
const visibleText = (sel) => js(`(function(){ var n = document.querySelector(${J(sel)}); return n ? n.innerText : ''; })()`);

/* operator-redesign-1 (owner 2026-10-18, O2): the plan is TODAY's first path, "Today's plan"; its page has the day in four
   rows and the main button "Open the daily plan (PDF)". */
async function todayButton(who) {
  await pointTodayAt(DAY);
  await openTab('now'); await wait(300); await openTab('today');
  ok(who + ': TODAY shows the plan path, Today’s plan, on sight at 390, without opening MORE',
    await waitFor(`${onSight('#todayBlocks [data-path="plan"]')} && /^Today’s plan$/.test(document.querySelector('#todayBlocks [data-path="plan"] .path-title').textContent)`, 20000));
  /* Orders to answer come first when there are any (owner 2026-10-20); otherwise the plan leads. */
  ok('  it is the first path, after Orders to answer when there are any', await js(`(function(){ var ps = [].map.call(document.querySelectorAll('#todayBlocks .path'), function (p) { return p.getAttribute('data-path'); });
    return ps.filter(function (p) { return p !== 'answer'; })[0] === 'plan' && (ps[0] === 'plan' || ps[0] === 'answer'); })()`),
    await js(`[].map.call(document.querySelectorAll('#todayBlocks .path'), function (p) { return p.getAttribute('data-path'); })`));
  await js(`document.querySelector('#todayBlocks [data-path="plan"]').click(); 1`);
  ok('  one tap: the plan page carries Open the daily plan (PDF) for today, on sight',
    await waitFor(`document.querySelector('#dailyPlanCard[data-date=${J(DAY)}]') && ${cardOnSight}`, 20000));
  eq('  the button says so', (await js(`(document.querySelector('#dailyPlanCard')||{}).textContent`) || '').trim(), 'Open the daily plan (PDF)');
  ok('  it is not behind MORE (it is on TODAY’s own plan page)', await js(`!!document.querySelector('#main #todayPlanPg #dailyPlanBody #dailyPlanCard')`));
  ok('  one main button on the page', await js(`[].filter.call(document.querySelectorAll('#todayPlanPg .btn-main, #todayPlanPg .btn--primary'), function (b) { return b.getBoundingClientRect().height > 0; }).length <= 1`));
  ok('  TODAY never scrolls sideways', await js(noSideways));
}

try {
  await chrome.setViewport(390, 844);

  console.log('\n== Lyle (OPERATOR): TODAY ==');
  ok('the Operator opens as Lyle', await enroll('OPERATOR'));
  await todayButton('Lyle');
  await waitFor(`!/Loading/.test((document.getElementById('needsBody')||{}).innerText||'') && (document.getElementById('toast')||{}).hidden !== false`, 20000);
  await chrome.screenshot('daily-plan-today-390');

  console.log('\n== one tap opens the plan ==');
  await js(`(function(){ window.__printed = 0; window.print = function () { window.__printed++; }; return 1; })()`);
  await js(`document.querySelector('#dailyPlanCard[data-act="daily-plan-open"]').click(); 1`);
  ok('the plan is built, no second tap', await waitFor(`document.querySelectorAll('#packetBody .packet-driver').length === 2`, 20000));
  eq('  for the day it was opened for', await js(`document.getElementById('packetDate').value`), DAY);
  eq('one table per driver', await js(`[].map.call(document.querySelectorAll('#packetBody .packet-driver'), function (s) { return s.querySelectorAll('table.dp-table').length; })`), [1, 1]);
  const sections = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#packetBody .packet-driver'), function (s) {
    return { id: s.getAttribute('data-driver'), head: s.querySelector('h3').innerText, barn: (s.querySelector('.packet-barn')||{}).innerText || '',
      nums: [].map.call(s.querySelectorAll('tr.dp-stop td.dp-n'), function (td) { return td.textContent.trim(); }),
      text: s.innerText, total: (s.querySelector('.dp-total')||{}).innerText || '' }; }))`));
  for (const s of sections) {
    const d = (PKT.drivers || []).find((x) => x.driver_id === s.id) || {};
    ok('  ' + d.driver_name + ': his name heads his table', s.head.indexOf(d.driver_name) === 0, s.head);
    ok('  ' + d.driver_name + ': the barn time the day was approved with', !!d.barn_at && /^\d{1,2}:\d\d [AP]M$/.test(d.barn_at) &&
      new RegExp('At the barn: ' + d.barn_at, 'i').test(s.barn), { api: d.barn_at, page: s.barn });
    eq('  ' + d.driver_name + ': every stop numbered in order', s.nums, (d.stops || []).map((x, i) => String(i + 1)));
    ok('  ' + d.driver_name + ': money expected for him', new RegExp('Money expected, ' + d.driver_name + ': \\' + d.money_expected).test(s.total), { api: d.money_expected, page: s.total });
  }
  const all = sections.map((s) => s.text).join('\n');
  ok('every customer\'s phone is on it', PHONES.every((p) => all.includes(p)), PHONES);
  ok('what to collect, in words', /Collect \$\d+\.\d\d \(CASH\)/.test(all), all.slice(0, 400));
  ok('the free stop says "No payment this trip"', /No payment this trip/i.test(all), all.slice(0, 400));
  ok('the access note is on its stop', /Gate code 4321/.test(all));
  ok('the whole day\'s money', new RegExp('Money expected, whole day: \\' + PKT.money_expected).test(await visibleText('.dp-daytotal')), PKT.money_expected);
  eq('one primary: SAVE AS PDF / PRINT', await js(`[].slice.call(document.querySelectorAll('#main .btn--primary')).filter(function(b){return b.offsetParent!==null;}).map(function(b){return b.textContent.trim();})`), ['SAVE AS PDF / PRINT']);
  ok('  on sight at the top', await js(`(function(){ var r = document.querySelector('[data-act="packet-print"]').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.height >= 44; })()`));
  ok('the plan never scrolls sideways at 390', await js(noSideways), await js(`[document.documentElement.scrollWidth, document.documentElement.clientWidth]`));
  ok('no em dashes on the page', !/\u2014/.test(await visibleText('#main')));
  await chrome.screenshot('daily-plan-page-390');
  await js(`(function(){ var t = document.querySelector('#packetBody .dp-table'); window.scrollTo(0, t.getBoundingClientRect().top + scrollY - 120); return 1; })()`);
  await wait(300);
  await chrome.screenshot('daily-plan-page-390-stops');
  await js(`window.scrollTo(0, 0); 1`);
  await js(`document.querySelector('[data-act="packet-print"]').click(); 1`);
  eq('  and it opens the print sheet (window.print)', await js(`window.__printed`), 1);

  console.log('\n== printed: a page per driver, the plan and nothing else ==');
  await chrome.send('Emulation.setEmulatedMedia', { media: 'print' });
  await wait(200);
  const pr = JSON.parse(await js(`JSON.stringify((function(){
    var drv = document.querySelectorAll('#packetBody .packet-driver'), cs = function (n) { return n ? getComputedStyle(n) : {}; };
    var shown = function (sel) { var n = document.querySelector(sel); return !!n && n.getClientRects().length > 0; };
    return { first: cs(drv[0]).breakBefore, second: cs(drv[1]).breakBefore,
      pick: shown('#packetDate'), btn: shown('[data-act="packet-print"]'), back: shown('[data-act="packet-back"]'),
      title: shown('#main h2:not(.packet-title)'), plan: shown('.packet-title'), head: cs(document.querySelector('.dp-table thead')).display,
      row: cs(document.querySelector('tr.dp-stop')).breakInside }; })())`));
  /* The same page as a PDF, the way Save as PDF makes it, kept with the screenshots for review. */
  try {
    const pdf = await chrome.send('Page.printToPDF', { printBackground: false, paperWidth: 8.5, paperHeight: 11,
      marginTop: 0.4, marginBottom: 0.4, marginLeft: 0.4, marginRight: 0.4 }, 120000);
    writeFileSync(ART + '/daily-plan-print.pdf', Buffer.from(pdf.data, 'base64'));
  } catch (e) { console.log('(no PDF artifact: ' + String(e && e.message || e).slice(0, 80) + ')'); }
  await chrome.send('Emulation.setEmulatedMedia', { media: '' });
  eq('  the second driver starts a new page', pr.second, 'page');
  eq('  the first shares page one with the day', pr.first, 'auto');
  ok('  the day picker, the screen title, the button and Back are not printed', !pr.pick && !pr.title && !pr.btn && !pr.back, pr);
  ok('  the plan itself is', pr.plan === true, pr);
  eq('  the column heads repeat on every page', pr.head, 'table-header-group');
  eq('  a stop is never split across two pages', pr.row, 'avoid');

  console.log('\n== back, and NOW ==');
  await js(`document.querySelector('[data-act="packet-back"]').click(); 1`);
  ok('‹ Today goes back to TODAY', await waitFor(`document.getElementById('dailyPlanBody') && document.getElementById('todayLead')`, 15000));
  /* NOW is trucks and road problems only (operator-redesign-1, O8): the plan is TODAY's, not repeated on NOW. */
  await openTab('now');
  await waitFor(`!!document.getElementById('nowList')`, 15000); await wait(800);
  ok('NOW does not repeat the daily plan button (it is TODAY\u2019s plan path)', !(await js(`!!document.querySelector('#main #dailyPlanCard, #main [data-act="daily-plan-open"]')`)));

  console.log('\n== Bray (BRAY): the same button on his TODAY ==');
  ok('the Operator opens as Bray', await enroll('BRAY'));
  await todayButton('Bray');
  await js(`document.querySelector('#dailyPlanCard[data-act="daily-plan-open"]').click(); 1`);
  ok('  and it opens the plan, one table per driver', await waitFor(`document.querySelectorAll('#packetBody .packet-driver table.dp-table').length === 2`, 20000));
} catch (e) {
  failures++;
  console.log('FAIL the suite crashed: ' + String((e && e.message) || e).slice(0, 300));
} finally {
  chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
