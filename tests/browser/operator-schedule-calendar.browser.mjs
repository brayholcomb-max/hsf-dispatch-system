/* SCHEDULE AS A CALENDAR, ON A LAPTOP AND A PHONE (schedule-calendar-1, Operator 5.0H.133.0; owner 2026-10-22).
 *
 * The owner wanted to SEE the week like Google Calendar or Outlook: which drivers can work when and what is booked. This
 * suite builds a realistic week through the real Operator endpoints (six drivers with trucks, twelve orders approved and
 * sent on one day, a plan offered and not approved the next day, an order with nobody the day after) and holds what is
 * drawn at 1280 wide, 390 wide and 200% text:
 *
 *   every block sits at its time: availability from the driver's start, a HARD end as a solid edge at the time he
 *     must leave by, each stop at its planned arrival, each route from the approved barn time;
 *   a sent route is solid ink and a plan nobody approved is dashed and says Draft;
 *   a sunset line on every day, at the barn's sunset;
 *   a NO is only a "Can't work" line; a short day says so in its head;
 *   a stop opens its order, a route opens the day, an empty part of a lane opens the Who is driving sheet at him;
 *   a laptop shows the week, a phone (and 200% text) one day with arrows, day buttons and a swipe, and nothing
 *     scrolls sideways;
 *   the Schedule loads in under 1.5 s with this week in it.
 *
 * The fixture week is "this week" on the page's own business-date clock, as the Driver suites do. Synthetic data only;
 * every name starts "ZZ". Screenshots go to ~/Desktop/HSF_WALKTHROUGH/schedule-calendar/ as well as the artifacts. */
import { mkdirSync, readFileSync, copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
const WALK = process.env.HSF_WALKTHROUGH === '0' ? null : join(homedir(), 'Desktop', 'HSF_WALKTHROUGH', 'schedule-calendar');
mkdirSync(ART, { recursive: true });
if (WALK) { try { mkdirSync(WALK, { recursive: true }); } catch { /* optional */ } }
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: (j && j.data && typeof j.data === 'object' && !Array.isArray(j.data) ? { ...j, ...j.data } : j) };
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
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);

const stamp = String(Date.now()).slice(-6);
const tail = stamp.slice(-4);
const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 6113, count: 1 });
const D1 = addDays(DAY, 1), D2 = addDays(DAY, 2);

console.log('\n== the week: ' + DAY + ' sent, ' + D1 + ' planned not sent, ' + D2 + ' an order and nobody ==');
const NAMES = ['Ana', 'Bea', 'Cam', 'Dev', 'Eli', 'Fay', 'Gus', 'Hal'];
const DRV = {};
for (const [k, n] of NAMES.entries()) {
  const d = await api('/api/operator/drivers', { body: { display_name: 'ZZ' + n + ' Cal' + tail,
    phone: '(555) 019-' + String(Number(tail) + k).padStart(4, '0').slice(-4), training_status: 'READY', driver_tier: 1 } });
  const id = d.data && d.data.driver_id;
  DRV[n] = id;
  if (k < 6) {
    await api('/api/operator/trucks', { body: { driver_id: id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'schedule-calendar browser fixture. Not a real measurement.' } });
  }
}
ok('eight drivers, six with trucks', Object.values(DRV).every(Boolean), DRV);
const say = (n, date, body) => api('/api/operator/availability', { body: { date, driver_id: DRV[n], ...body } });
const answers = [
  /* The whole-day answer with HSF's own estimated finish: an estimate, never his limit. */
  await say('Ana', DAY, { response: 'YES', must_be_done_by: '', estimated_end: '16:00' }),
  await say('Bea', DAY, { response: 'YES', requested_start: '08:00', must_be_done_by: '14:00' }),
  await say('Cam', DAY, { response: 'YES', whole_day: true }),
  await say('Dev', DAY, { response: 'YES', requested_start: '09:00', estimated_end: '17:00' }),
  await say('Eli', DAY, { response: 'YES', requested_start: '07:30' }),
  await say('Fay', DAY, { response: 'YES', requested_start: '10:00', must_be_done_by: '18:00' }),
  await say('Gus', DAY, { response: 'MAYBE', note: 'Tryouts 12 to 2:30, could come after' }),
  await say('Hal', DAY, { response: 'NO' }),
  await say('Ana', D1, { response: 'YES', requested_start: '08:00', estimated_end: '15:00' }),
  await say('Cam', D1, { response: 'YES', whole_day: true })
];
ok('every answer recorded', answers.every((a) => a.status === 200), answers.map((a) => [a.status, a.data && (a.data.error || a.data.says)]));
const ORD = [];
const order = async (date, k, extra = {}) => {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'scal-' + stamp + '-' + date + '-' + k,
    customer_name: 'ZZ Calcust' + String.fromCharCode(65 + (k % 26)) + ' ' + tail + (date === DAY ? '' : ' ' + date.slice(8)),
    phone: '(555) 01' + (date === DAY ? '8' : date === D1 ? '7' : '6') + '-' + String(Number(tail) + k).padStart(4, '0').slice(-4),
    address: (300 + k) + ' Invented Calendar Ln, Cumming, GA 30040', service: 'STACKED', requested_date: date, planned_date: date,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  ORD.push({ date, id: o.data && o.data.order_id, status: o.status });
  return o.data && o.data.order_id;
};
for (let k = 0; k < 12; k++) await order(DAY, k);
for (let k = 0; k < 3; k++) await order(D1, 20 + k);
await order(D2, 30);
ok('twelve orders on ' + DAY + ', three the next day, one the day after', ORD.length === 16 && ORD.every((o) => o.id), ORD.filter((o) => !o.id));

const offered = await api('/api/operator/plan?date=' + DAY);
const A = (offered.data && offered.data.plan && offered.data.plan.assignments) || [];
ok('HSF\'s plan for the sent day uses several drivers and every order', A.length >= 2 &&
  A.reduce((n, a) => n + (a.stops || []).length, 0) === 12, A.map((a) => [a.driver_id, a.starts_at_barn, (a.stops || []).length]));
const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'scal-' + stamp,
  objective: offered.data.plan.objective, engine: offered.data.plan.engine,
  assignments: A.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is approved and sent', sent.status, 200);
const draftPlan = await api('/api/operator/plan?date=' + D1);
ok('a plan is offered for ' + D1 + ' and left unapproved', ((draftPlan.data && draftPlan.data.plan && draftPlan.data.plan.assignments) || []).length >= 1,
  draftPlan.data && draftPlan.data.plan);

/* THE SERVER'S ANSWER, read beside the page: what the drawing is checked against. */
const timings = [];
let W = null;
for (let i = 0; i < 3; i++) {
  const t0 = Date.now();
  const r = await api('/api/operator/schedule?from=' + DAY + '&days=7');
  timings.push(Date.now() - t0);
  W = r.data;
}
timings.sort((a, b) => a - b);
console.log('  schedule API, three reads (ms): ' + timings.join(', ') + '; server_ms ' + (W && W.perf && W.perf.server_ms) +
  ', D1 round trips ' + (W && W.perf && W.perf.d1_round_trips));
const S = (W && W.schedule) || [];
const cal = (d) => ((S.find((x) => x.date === d) || {}).calendar) || {};
const C0 = cal(DAY), C1 = cal(D1), C2 = cal(D2);
const laneOf = (c, n) => (c.lanes || []).find((l) => l.driver_id === DRV[n]) || null;
ok('the API: seven lanes on the sent day (six CAN DRIVE, one MAYBE), Hal under Can\'t work',
  (C0.lanes || []).length === 7 && (C0.cant_work || []).map((x) => x.driver_id).join() === DRV.Hal, [(C0.lanes || []).map((l) => [l.first_name, l.answer, l.route && l.route.kind]), C0.cant_work]);
ok('  the sent routes are SENT with stops at planned times', (C0.lanes || []).filter((l) => l.route).length === A.length &&
  (C0.lanes || []).filter((l) => l.route).every((l) => l.route.kind === 'SENT' && l.route.start_min !== null && l.route.stops.every((s) => s.start_min !== null)),
  (C0.lanes || []).map((l) => l.route && [l.route.kind, l.route.start_min, l.route.end_min, l.route.stops.map((s) => s.start_min)]));
ok('  the next day carries a DRAFT', (C1.lanes || []).some((l) => l.route && l.route.kind === 'DRAFT'), (C1.lanes || []).map((l) => [l.first_name, l.route && l.route.kind]));
ok('  the day after says it is short', !!(C2.summary && C2.summary.short), C2.summary);

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (s) => chrome.eval(s);
async function waitFor(cond, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(250);
  }
  return false;
}
/* A clipped capture of the calendar card, beyond the viewport if it is taller. */
async function shot(name, sel = '#schedCal .cal') {
  let file = null;
  try {
    const box = JSON.parse(await js(`(function(){ var n = document.querySelector(${J(sel)}); if (!n) return 'null';
      var r = n.getBoundingClientRect(); return JSON.stringify({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }); })()`));
    const params = { format: 'png', captureBeyondViewport: true };
    if (box) params.clip = { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.w + 16, height: box.h + 16, scale: 1 };
    await js(`(function(){ [].forEach.call(document.querySelectorAll('.toast, #tabs'), function (n) { n.setAttribute('data-shot-hide', n.style.visibility || ''); n.style.visibility = 'hidden'; }); return 1; })()`);
    const r = await chrome.send('Page.captureScreenshot', params);
    await js(`(function(){ [].forEach.call(document.querySelectorAll('[data-shot-hide]'), function (n) { n.style.visibility = n.getAttribute('data-shot-hide'); n.removeAttribute('data-shot-hide'); }); return 1; })()`);
    file = join(ART, name + '.png');
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    if (WALK) { try { copyFileSync(file, join(WALK, name + '.png')); } catch { /* optional */ } }
  } catch (e) { console.log('  (screenshot ' + name + ' not taken: ' + String(e && e.message).slice(0, 120) + ')'); }
  return file;
}
const LAYOUT = `(function(){
  var vw = innerWidth;
  /* Lanes inside a day's own sideways scroller (.cal-xs) may run past the edge; the scroller itself may not. */
  var wide = [].filter.call(document.querySelectorAll('#main *'), function (e) { var r = e.getBoundingClientRect();
      return r.width > 0 && r.right > vw + 1 && !(e.parentNode && e.parentNode.closest && e.parentNode.closest('.cal-xs')); })
    .map(function (e) { return e.tagName + '.' + e.className; }).slice(0, 5);
  return JSON.stringify({ vw: vw, sideways: document.documentElement.scrollWidth > vw + 1, wide: wide });
})()`;
/* Where each drawn block sits, against the times the server gave, in the page's own pixels. */
const GEOM = (date) => `(function(){
  var cal = document.querySelector('#schedCal .cal'); var body = cal && cal.querySelector('.cal-body[data-date="${date}"]');
  if (!body) return 'null';
  var from = Number(cal.getAttribute('data-from')), to = Number(cal.getAttribute('data-to'));
  var b = body.getBoundingClientRect(); var hour = b.height / ((to - from) / 60);
  var at = function (n) { var r = n.getBoundingClientRect(); return { top: r.top - b.top, bottom: r.bottom - b.top, left: r.left, right: r.right, w: r.width, h: r.height }; };
  var lanes = [].map.call(body.querySelectorAll('.cal-lane[data-driver]'), function (l) {
    var lr = l.getBoundingClientRect();
    var av = l.querySelector('.cal-av'), rt = l.querySelector('.cal-rt'), tag = l.querySelector('.cal-rt-tag');
    return { driver: l.getAttribute('data-driver'), left: lr.left, right: lr.right, w: lr.width,
      av: av ? Object.assign(at(av), { cls: av.className, text: av.innerText, bb: getComputedStyle(av).borderBottomWidth, bbs: getComputedStyle(av).borderBottomStyle }) : null,
      rt: rt ? Object.assign(at(rt), { cls: rt.className, text: tag ? tag.innerText : '', tagTop: tag ? at(tag).top : null, bs: getComputedStyle(rt).borderTopStyle, bg: getComputedStyle(rt).backgroundColor,
        act: rt.getAttribute('data-act'), date: rt.getAttribute('data-date') }) : null,
      stops: [].map.call(l.querySelectorAll('.cal-st'), function (s) { return Object.assign(at(s), { id: s.getAttribute('data-id'), text: s.innerText,
        clipped: s.scrollWidth > s.clientWidth + 1 && getComputedStyle(s).overflow !== 'hidden' }); }) };
  });
  var sun = body.querySelector('.cal-sun');
  return JSON.stringify({ from: from, to: to, hour: hour, height: b.height, left: b.left, right: b.right, lanes: lanes,
    sun: sun ? { top: sun.getBoundingClientRect().top - b.top, min: Number(sun.getAttribute('data-min')), text: sun.innerText } : null });
})()`;
const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
function checkPositions(label, g, c) {
  const px = (min) => (min - g.from) / 60 * g.hour;
  const bad = [];
  for (const l of c.lanes || []) {
    const d = g.lanes.find((x) => x.driver === l.driver_id);
    if (!d) { bad.push(['no lane', l.first_name]); continue; }
    if (l.window && l.window.start_min !== null && d.av && !near(d.av.top, px(l.window.start_min))) bad.push(['av top', l.first_name, d.av.top, px(l.window.start_min)]);
    if (l.window && l.window.end_min !== null && d.av && !near(d.av.bottom, px(l.window.end_min))) bad.push(['av end', l.first_name, d.av.bottom, px(l.window.end_min)]);
    if (l.route) {
      if (!d.rt || !near(d.rt.top, px(l.route.start_min))) bad.push(['route top', l.first_name, d.rt && d.rt.top, px(l.route.start_min)]);
      for (const s of l.route.stops) {
        const e = d.stops.find((x) => x.id === s.order_id);
        if (!e || !near(e.top, px(s.start_min))) bad.push(['stop', l.first_name, s.customer_name, e && e.top, px(s.start_min)]);
      }
    }
  }
  ok(label, bad.length === 0, bad.slice(0, 6));
}

try {
  await chrome.setViewport(1280, 1000);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){try{localStorage.clear();sessionStorage.clear();}catch(e){}return 1;})()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='6113';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='SCAL '+Date.now();document.getElementById('newPin').value='6113';
      document.getElementById('secretInput').value=${J(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  /* The fixture week is this week on the page's own clock. */
  await js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
    HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(DAY)} : window.__realToday(at); }; return 1; })()`);

  console.log('\n== 1280 wide: the week ==');
  await js(`(function(){ window.__schT = null; var t0 = performance.now();
    new MutationObserver(function (m, o) { if (document.body.getAttribute('data-hsf-schedule') && document.querySelector('#schedCal .cal-body')) {
      window.__schT = Math.round(performance.now() - t0); o.disconnect(); } }).observe(document.body, { attributes: true, childList: true, subtree: true });
    document.querySelector('#tabs [data-screen="schedule"]').click(); return 1; })()`);
  ok('Schedule opens with the calendar', await waitFor(`window.__schT !== null`, 20000));
  const loadMs = await js('window.__schT');
  ok('it loads in under 1.5 s with this week in it (' + loadMs + ' ms, tab tap to calendar drawn)', loadMs !== null && loadMs < 1500, loadMs);
  eq('a week on a laptop', await js(`document.querySelector('#schedCal .cal').getAttribute('data-mode')`), 'week');
  const heads = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#schedCal .cal-dh'), function (h) {
    var r = h.getBoundingClientRect(); return { date: h.getAttribute('data-date'), shown: r.width > 0, text: h.innerText.replace(/\\s+/g, ' ').trim() }; }))`));
  eq('seven day columns, the first day first, all shown', [heads.length, heads[0] && heads[0].date, heads.every((h) => h.shown)], [7, DAY, true]);
  ok('the sent day\'s head: 12 orders, the Juniors, the money, 6 said YES', /12 orders/.test(heads[0].text) && /Juniors/.test(heads[0].text) &&
    /\$[\d,]+/.test(heads[0].text) && /6 said YES/.test(heads[0].text), heads[0].text);
  ok('the short day says so in its head, in the staffing words', !!(C2.summary.short) && heads[2].text.indexOf(C2.summary.short.words) !== -1, heads[2].text);
  const short = JSON.parse(await js(`(function(){ var s = document.querySelector('.cal-dh[data-date="${D2}"] .cal-short'); return JSON.stringify(s ? { c: getComputedStyle(s).color } : null); })()`));
  ok('  in amber', short && /rgb\(180, 83, 9\)/.test(short.c), short);
  const g0 = JSON.parse(await js(GEOM(DAY)));
  eq('the grid runs 7 AM to 8 PM (or wider only for a real time outside it)', [g0.from <= 420, g0.to >= 1200], [true, true]);
  eq('a lane per driver who answered; the NO has none', g0.lanes.map((l) => l.driver).sort(), (C0.lanes || []).map((l) => l.driver_id).sort());
  checkPositions('every availability block, route and stop sits at its time (laptop)', g0, C0);
  {
    const bea = g0.lanes.find((l) => l.driver === DRV.Bea) || {};
    const px = (m) => (m - g0.from) / 60 * g0.hour;
    ok('Bea must leave by 2 PM: her block ends at 2 PM with a solid edge and says so',
      bea.av && near(bea.av.bottom, px(840)) && /cal-av--hard/.test(bea.av.cls) && parseFloat(bea.av.bb) >= 4 && bea.av.bbs === 'solid' && /by 2 PM/.test(bea.av.text), bea.av);
    const ana = g0.lanes.find((l) => l.driver === DRV.Ana) || {};
    ok('Ana\'s 4 PM is HSF\'s estimate, not her limit: a dashed edge, never the solid one', ana.av && /cal-av--est/.test(ana.av.cls) &&
      !/cal-av--hard/.test(ana.av.cls) && ana.av.bbs === 'dashed' && near(ana.av.bottom, px(960)) && !/by \d/.test(ana.av.text), ana.av);
    const eli = g0.lanes.find((l) => l.driver === DRV.Eli) || {};
    ok('Eli gave a start and no end: from 7:30, open at the bottom, no edge', eli.av && /cal-av--open/.test(eli.av.cls) && near(eli.av.top, px(450)) &&
      eli.av.bbs === 'none' && /7:30 AM/.test(eli.av.text), eli.av);
    const gus = g0.lanes.find((l) => l.driver === DRV.Gus) || {};
    ok('Gus said MAYBE: hatched, with his words', gus.av && /cal-av--maybe/.test(gus.av.cls) && /Tryouts 12 to 2:30/.test(gus.av.text), gus.av);
  }
  const sentLanes = g0.lanes.filter((l) => l.rt);
  ok('every sent route is solid ink, says its barn time on top, and opens the day', sentLanes.length === A.length && sentLanes.every((l) => /cal-rt--sent/.test(l.rt.cls) &&
    /^\d{1,2}(:\d\d)? AM$/.test(l.rt.text.trim()) && near(l.rt.tagTop, l.rt.top) &&
    l.rt.bs === 'solid' && l.rt.bg === 'rgb(30, 41, 59)' && l.rt.act === 'go-routes' && l.rt.date === DAY), sentLanes.map((l) => l.rt));
  ok('the sunset line is where the server says the sun sets', g0.sun && g0.sun.min === C0.sunset_min && near(g0.sun.top, (C0.sunset_min - g0.from) / 60 * g0.hour) &&
    /^Sunset \d{1,2}(:\d\d)? PM$/.test(g0.sun.text), [g0.sun, C0.sunset_min, C0.sunset_words]);
  eq('Hal is under Can\'t work', await js(`(document.querySelector('.cal-foot[data-date="${DAY}"] .cal-cant')||{}).innerText||''`), 'Can’t work: ZZHal');
  const g1 = JSON.parse(await js(GEOM(D1)));
  const drafts = g1.lanes.filter((l) => l.rt);
  ok('a plan nobody approved is dashed and says Draft', drafts.length >= 1 && drafts.every((l) => /cal-rt--draft/.test(l.rt.cls) && l.rt.bs === 'dashed' && /Draft/.test(l.rt.text)), drafts.map((l) => l.rt));
  checkPositions('  and its stops sit at the planned times too', g1, C1);
  ok('the sunset is on every day', await js(`[].every.call(document.querySelectorAll('#schedCal .cal-body'), function (b) { return !!b.querySelector('.cal-sun'); })`));
  {
    const m = JSON.parse(await js(LAYOUT));
    ok('1280 wide: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
  }
  await js(`document.querySelector('#schedCal .cal').scrollIntoView(); 1`);
  await shot('laptop-week');

  console.log('\n== a tap opens the right place ==');
  {
    const lane = sentLanes[0];
    const stopId = lane.stops[0] && lane.stops[0].id;
    const who = (C0.lanes.find((l) => l.driver_id === lane.driver).route.stops.find((s) => s.order_id === stopId) || {}).customer_name;
    const hit = await js(`(function(){ var s = document.querySelector('.cal-body[data-date="${DAY}"] .cal-st[data-id="${stopId}"]'); s.scrollIntoView({ block: 'center' });
      var r = s.getBoundingClientRect(); var e = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(8, r.height / 2));
      var b = e && e.closest('button'); if (b) b.click(); return b === s; })()`);
    ok('a stop is on top where it is drawn, and a tap on it is the stop', hit);
    ok('  it opens that order', await waitFor(`document.getElementById('opSheet') && document.getElementById('opSheet').innerText.toUpperCase().indexOf(${J(String(who).toUpperCase())}) !== -1`, 10000),
      await js(`(document.getElementById('opSheet')||{}).innerText||''`));
    await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
    const rtHit = await js(`(function(){ var l = document.querySelector('.cal-body[data-date="${DAY}"] .cal-lane[data-driver="${lane.driver}"]');
      var rt = l.querySelector('.cal-rt'); rt.scrollIntoView({ block: 'center' }); var r = rt.getBoundingClientRect();
      var e = document.elementFromPoint(r.left + r.width / 2, r.top + 4); var b = e && e.closest('button'); if (b) b.click(); return b === rt; })()`);
    ok('the top of a route (its barn time) is the route', rtHit);
    ok('  it opens that day', await waitFor(`document.getElementById('routeDate') && document.getElementById('routeDate').value === ${J(DAY)}`, 15000),
      await js(`(document.getElementById('routeDate')||{}).value||null`));
    await js(`document.querySelector('#tabs [data-screen="schedule"]').click(); 1`);
    ok('back on the Schedule', await waitFor(`document.querySelector('#schedCal .cal-body[data-date="${DAY}"]')`, 15000));
    /* Eli starts at 7:30: the half hour before is an empty part of his lane. */
    const empty = await js(`(function(){ var l = document.querySelector('.cal-body[data-date="${DAY}"] .cal-lane[data-driver="${DRV.Eli}"]');
      l.scrollIntoView({ block: 'center' }); var r = l.getBoundingClientRect(); var e = document.elementFromPoint(r.left + r.width / 2, r.top + 6);
      var h = e && e.closest('.cal-hit'); if (h) h.click(); return h ? h.getAttribute('data-driver') : (e ? e.className : null); })()`);
    eq('an empty part of a lane is that driver\'s', empty, DRV.Eli);
    ok('  it opens the Who is driving sheet for that day', await waitFor(`/Who is driving/.test((document.querySelector('#opSheet h2')||{}).textContent||'')`, 15000),
      await js(`(document.querySelector('#opSheet h2')||{}).textContent||''`));
    ok('  at him', await waitFor(`(function(){ var f = document.querySelector('#sheetBody [data-focus="1"]'); return f && f.querySelector('[data-driver="${DRV.Eli}"]'); })()`, 5000));
    await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
  }

  console.log('\n== 390 wide: one day at a time ==');
  await chrome.setViewport(390, 844);
  await js(`window.dispatchEvent(new Event('resize')); 1`);
  await wait(400);
  eq('one day on a phone', await js(`document.querySelector('#schedCal .cal').getAttribute('data-mode')`), 'day');
  await js(`(function(){ var b = document.querySelector('.cal-pick[data-date="${DAY}"]'); if (b) b.click(); return 1; })()`);
  const shown = () => js(`JSON.stringify([].filter.call(document.querySelectorAll('#schedCal .cal-body'), function (b) { return b.getBoundingClientRect().width > 0; }).map(function (b) { return b.getAttribute('data-date'); }))`);
  eq('  just the picked day is drawn', JSON.parse(await shown()), [DAY]);
  ok('  with arrows and a button per day', await js(`(function(){ var n = document.querySelector('#schedCal .cal-nav'); return !!n && n.getBoundingClientRect().height > 0 &&
    document.querySelectorAll('#schedCal .cal-pick').length === 7 && document.querySelectorAll('#schedCal .cal-arrow').length === 2; })()`));
  {
    const m = JSON.parse(await js(LAYOUT));
    ok('390 wide: nothing scrolls sideways', !m.sideways && !m.wide.length, m);
    const g = JSON.parse(await js(GEOM(DAY)));
    checkPositions('every block sits at its time (390)', g, C0);
    ok('  every lane and stop stays inside the day', g.lanes.every((l) => l.left >= g.left - 1 && l.right <= g.right + 1 &&
      l.stops.every((s) => s.left >= l.left - 1 && s.right <= l.right + 1)), g.lanes.map((l) => [l.left, l.right]));
  }
  await js(`document.querySelector('#schedCal .cal').scrollIntoView(); 1`);
  await shot('phone-day');
  await js(`document.querySelector('#schedCal .cal-arrow[data-cal="next"]').click(); 1`);
  eq('the next arrow shows the next day', JSON.parse(await shown()), [D1]);
  await js(`document.querySelector('#schedCal .cal-arrow[data-cal="prev"]').click(); 1`);
  eq('the back arrow, the day before', JSON.parse(await shown()), [DAY]);
  await js(`document.querySelector('.cal-pick[data-date="${D2}"]').click(); 1`);
  eq('a day button shows its day', JSON.parse(await shown()), [D2]);
  ok('  and it is lit', await js(`document.querySelector('.cal-pick[data-date="${D2}"]').getAttribute('aria-pressed') === 'true'`));
  const swiped = await js(`(function(){ var g = document.getElementById('schedCalGrid'); var r = g.getBoundingClientRect();
    var mk = function (x) { return new Touch({ identifier: 1, target: g, clientX: x, clientY: r.top + 40 }); };
    try {
      g.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [mk(300)], changedTouches: [mk(300)] }));
      g.dispatchEvent(new TouchEvent('touchend', { bubbles: true, touches: [], changedTouches: [mk(120)] }));
    } catch (e) { return 'no touch: ' + e.message; }
    return document.querySelector('#schedCal .cal').getAttribute('data-sel'); })()`);
  eq('a swipe to the left shows the next day', swiped, addDays(D2, 1));
  await js(`document.querySelector('.cal-pick[data-date="${DAY}"]').click(); 1`);

  console.log('\n== 200% text ==');
  for (const [w, h] of [[390, 844], [1280, 1000]]) {
    await chrome.setViewport(w, h);
    await js(`document.documentElement.style.fontSize='32px'; window.dispatchEvent(new Event('resize')); 1`);
    await wait(500);
    eq(w + ' wide at 200%: one day at a time', await js(`document.querySelector('#schedCal .cal').getAttribute('data-mode')`), 'day');
    const m = JSON.parse(await js(LAYOUT));
    ok('  nothing scrolls sideways', !m.sideways && !m.wide.length, m);
    const g = JSON.parse(await js(GEOM(DAY)));
    ok('  the hour is twice as tall', near(g.hour, g0.hour * 2, 2), [g.hour, g0.hour]);
    checkPositions('  every block still sits at its time', g, C0);
    const bea = g.lanes.find((l) => l.driver === DRV.Bea) || {};
    ok('  the hard end is still a solid edge', bea.av && /cal-av--hard/.test(bea.av.cls) && parseFloat(bea.av.bb) >= 8, bea.av);
    ok('  every stop stays inside its lane', g.lanes.every((l) => l.stops.every((s) => s.left >= l.left - 1 && s.right <= l.right + 1)));
    const xs = JSON.parse(await js(`(function(){ var x = document.querySelector('.cal-mid[data-date="${DAY}"] .cal-xs'); var r = x.getBoundingClientRect();
      var rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
      return JSON.stringify({ right: r.right, vw: innerWidth, scrolls: x.scrollWidth > x.clientWidth + 1,
        narrowest: Math.min.apply(null, [].map.call(x.querySelectorAll('.cal-lane[data-driver]'), function (l) { return l.getBoundingClientRect().width / rem; })) }); })()`));
    ok('  no lane narrower than 2.5 text widths; the day\'s lanes scroll sideways inside it when they need to, never the page',
      xs.narrowest >= 2.45 && xs.right <= xs.vw + 1 && (w === 390 ? xs.scrolls : true), xs);
    if (w === 390) { await js(`document.querySelector('#schedCal .cal').scrollIntoView(); 1`); await shot('phone-200'); }
  }
  await js(`document.documentElement.style.fontSize=''; 1`);
  await chrome.setViewport(1280, 1000);
  await js(`window.dispatchEvent(new Event('resize')); 1`);
  await wait(300);
  eq('back to the week at 100%', await js(`document.querySelector('#schedCal .cal').getAttribute('data-mode')`), 'week');

  console.log('\n== the list below keeps every detail ==');
  ok('the seven day cards are still there, the first day first, each with Open the day', await js(`(function(){ var c = document.querySelectorAll('.sch-day');
    return c.length === 7 && c[0].getAttribute('data-date') === ${J(DAY)} && [].every.call(c, function (x) { return !!x.querySelector('.sch-open[data-act="go-routes"]'); }); })()`));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
if (WALK) console.log('\nscreenshots: ' + ['laptop-week', 'phone-day', 'phone-200'].map((n) => join(WALK, n + '.png')).join(', '));
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
