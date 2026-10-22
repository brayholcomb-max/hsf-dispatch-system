/* THE SCHEDULE THE OWNER SEES, ON A WEEK THAT LOOKS REAL (schedule-calendar-1, owner 2026-10-22).
 *
 * Owner on the first screenshots: "In your examples put made-up names, not random characters." The test suites keep
 * their ZZ fixtures (they need them to stay apart from each other); this one builds a believable, made-up week through
 * the real Operator endpoints and takes the screenshots the owner looks at:
 *
 *   Saturday, sent: six drivers. Warrick Carter can work 7:30 to 12 and again from 2:30 (tryouts in between), Mason
 *   Reed all day, Luke Bennett must leave by 3, Caleb Brooks from 9, Ethan Hayes maybe, Noah Price can't. Twelve
 *   customers in Cumming, Alpharetta, Milton and Canton, two of them promised the afternoon.
 *   Sunday: four customers, planned and not approved yet (the problem day).
 *   Monday: one customer and nobody yet.
 *
 * Every name, street and phone is invented (phones in the reserved 555-01xx range). The screenshots go to
 * ~/Desktop/HSF_WALKTHROUGH/schedule-calendar/ as phone-day-v3, phone-problem-v3, phone-200-v3 and laptop-week-v3. */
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
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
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

/* THE SATURDAY AFTER NEXT, so the dates read like a real week; a far-off empty Saturday only if that one is taken. */
async function isEmpty(day) {
  const b = (await api('/api/operator/assignment-board?date=' + day)).data || {};
  const av = (await api('/api/operator/availability?date=' + day)).data || {};
  return !((b.orders || b.cards || []).length) && !((av.drivers || []).some((x) => String(x.response || '').toUpperCase() !== 'NOT_ASKED'));
}
const todayET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dow = new Date(todayET + 'T12:00:00Z').getUTCDay();
let SAT = addDays(todayET, ((6 - dow + 7) % 7 || 7) + 7);
if (!(await isEmpty(SAT) && await isEmpty(addDays(SAT, 1)) && await isEmpty(addDays(SAT, 2)))) {
  [SAT] = await emptyDays(async (p) => (await api(p)).data, { seed: 9301, count: 1 });
}
const SUN = addDays(SAT, 1), MON = addDays(SAT, 2);
let phoneN = 0;
const phone = () => '(470) 555-01' + String(10 + (phoneN++ % 90)).padStart(2, '0');

console.log('\n== a believable week from ' + SAT + ' ==');
const CREW = [['Warrick Carter', 4], ['Mason Reed', 4], ['Luke Bennett', 3], ['Caleb Brooks', 4], ['Ethan Hayes', 3], ['Noah Price', 3]];
const D = {};
for (const [name, cap] of CREW) {
  const r = await api('/api/operator/drivers', { body: { display_name: name, phone: phone(), training_status: 'READY', driver_tier: 1 } });
  D[name.split(' ')[0]] = r.data && r.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: r.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: cap, evidence_note: 'Demo week for the owner\'s screenshots. Not a real measurement.' } });
}
ok('six drivers', Object.values(D).every(Boolean), D);
const say = (n, date, body) => api('/api/operator/availability', { body: { date, driver_id: D[n], ...body } });
await say('Warrick', SAT, { response: 'YES', requested_start: '07:30', must_be_done_by: '12:00', second_start: '14:30', second_end: '18:30', note: 'Tryouts 12 to 2:30' });
await say('Mason', SAT, { response: 'YES', whole_day: true });
await say('Luke', SAT, { response: 'YES', requested_start: '08:00', must_be_done_by: '15:00' });
await say('Caleb', SAT, { response: 'YES', requested_start: '09:00' });
await say('Ethan', SAT, { response: 'MAYBE', note: 'Might have work until noon' });
await say('Noah', SAT, { response: 'NO' });
await say('Mason', SUN, { response: 'YES', requested_start: '12:30', must_be_done_by: '17:30' });
await say('Warrick', SUN, { response: 'YES', requested_start: '13:00' });

const PEOPLE = [
  ['Mrs. Patterson', '1418 Laurel Creek Dr, Cumming, GA 30040', [{ package: 'JUNIOR', quantity: 1 }]],
  ['David Lin', '305 Briar Hollow Ct, Alpharetta, GA 30004', [{ package: 'JUNIOR', quantity: 2 }]],
  ['Karen Holt', '88 Old Mill Pass, Milton, GA 30004', [{ package: 'SOPHOMORE', quantity: 1 }]],
  ['Mr. Alvarez', '2210 Bethany Bend, Milton, GA 30004', [{ package: 'JUNIOR', quantity: 1 }]],
  ['Jenna Brooks', '61 Riverstone Way, Canton, GA 30115', [{ package: 'JUNIOR', quantity: 1 }]],
  ['Tom Whitfield', '4790 Settingdown Rd, Cumming, GA 30041', [{ package: 'JUNIOR', quantity: 1 }], '3:00pm-5:30pm'],
  ['Mrs. Okafor', '12 Wren Hollow Ln, Cumming, GA 30040', [{ package: 'SOPHOMORE', quantity: 2 }]],
  ['Greg Sanders', '930 Hickory Flat Ct, Canton, GA 30115', [{ package: 'JUNIOR', quantity: 1 }]],
  ['Priya Natarajan', '17 Cotton Field Dr, Alpharetta, GA 30004', [{ package: 'JUNIOR', quantity: 1 }], '3:00pm-6:00pm'],
  ['Mr. Dempsey', '5402 Pine Bluff Trl, Cumming, GA 30028', [{ package: 'JUNIOR', quantity: 1 }]],
  ['Lauren Pike', '240 Mayfield Rd, Milton, GA 30004', [{ package: 'JUNIOR', quantity: 1 }]],
  ['Sam Castillo', '77 Sable Ridge Ct, Cumming, GA 30040', [{ package: 'SOPHOMORE', quantity: 1 }], '9:00am-11:00am']
];
const SUNDAY = [
  ['The Morgans', '19 Hidden Lake Dr, Cumming, GA 30041', [{ package: 'JUNIOR', quantity: 1 }]],
  ['Rachel Kim', '602 Arbor Gate Ln, Alpharetta, GA 30004', [{ package: 'JUNIOR', quantity: 1 }]],
  ['Mr. Hughes', '1150 Union Hill Rd, Canton, GA 30115', [{ package: 'JUNIOR', quantity: 2 }]],
  ['Beth Lawson', '33 Kingsmill Ct, Cumming, GA 30040', [{ package: 'SOPHOMORE', quantity: 1 }]]
];
let k = 0;
const order = (date, [name, address, items, promise]) => api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'demo-' + date + '-' + (k++) + '-' + Date.now(),
  customer_name: name, phone: phone(), address, service: 'STACKED', requested_date: date, planned_date: date, payment_preference: 'CASH',
  expected_home: 'YES', source_timestamp: new Date().toISOString(), items, ...(promise ? { time_commitment: promise } : {}) } });
const SATIDS = {};
for (const p of PEOPLE) { const r = await order(SAT, p); SATIDS[p[0]] = r.data && r.data.order_id; }
/* Two of Warrick's regulars asked for him (a referral pin): one in the morning, one promised the afternoon, so his day has
   both parts with tryouts in between. */
for (const who of ['Sam Castillo', 'Tom Whitfield']) {
  await api('/api/operator/orders/' + SATIDS[who], { method: 'PATCH', body: { preferred_driver_id: D.Warrick } });
}
for (const p of SUNDAY) await order(SUN, p);
await order(MON, ['Mrs. Delgado', '845 Brookwood Dr, Milton, GA 30004', [{ package: 'JUNIOR', quantity: 1 }]]);

const offered = await api('/api/operator/plan?date=' + SAT);
const A = (offered.data && offered.data.plan && offered.data.plan.assignments) || [];
const sent = await api('/api/operator/plan', { method: 'POST', body: { date: SAT, action: 'APPROVE_ALL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'demo-' + SAT + '-' + Date.now(),
  objective: offered.data.plan.objective, engine: offered.data.plan.engine,
  assignments: A.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
ok('Saturday is planned and sent', sent.status === 200, [sent.status, sent.data && (sent.data.error || sent.data.reason)]);
const will = A.find((a) => a.driver_id === D.Warrick);
console.log('  Warrick: ' + (will ? (will.parts ? will.parts.map((p) => p.starts_at_barn + '-' + p.finishes).join(', ') : will.starts_at_barn + '-' + will.finishes) : 'no route') +
  '; unassigned ' + ((offered.data.plan.unassigned || []).length));
await api('/api/operator/plan?date=' + SUN);

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (s) => chrome.eval(s);
async function waitFor(cond, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true; await wait(250); }
  return false;
}
async function shot(name, sel = '#schedCal .cal') {
  try {
    await js(`(function(){ [].forEach.call(document.querySelectorAll('.toast, #tabs'), function (n) { n.setAttribute('data-shot-hide', n.style.visibility || ''); n.style.visibility = 'hidden'; }); return 1; })()`);
    const box = JSON.parse(await js(`(function(){ var n = document.querySelector(${J(sel)}); var r = n.getBoundingClientRect();
      return JSON.stringify({ x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }); })()`));
    const r = await chrome.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
      clip: { x: Math.max(0, box.x - 8), y: Math.max(0, box.y - 8), width: box.w + 16, height: box.h + 16, scale: 1 } });
    await js(`(function(){ [].forEach.call(document.querySelectorAll('[data-shot-hide]'), function (n) { n.style.visibility = n.getAttribute('data-shot-hide'); n.removeAttribute('data-shot-hide'); }); return 1; })()`);
    const file = join(ART, name + '.png');
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    if (WALK) copyFileSync(file, join(WALK, name + '.png'));
    return true;
  } catch (e) { console.log('  (screenshot ' + name + ' not taken: ' + String(e && e.message).slice(0, 120) + ')'); return false; }
}
try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){try{localStorage.clear();sessionStorage.clear();}catch(e){}return 1;})()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='9301';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Demo '+Date.now();document.getElementById('newPin').value='9301';
      document.getElementById('secretInput').value=${J(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  await js(`(function(){ window.__realToday = window.__realToday || HSFBusinessDate.today;
    HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(SAT)} : window.__realToday(at); }; return 1; })()`);
  await js(`document.querySelector('#tabs [data-screen="schedule"]').click(); 1`);
  ok('Schedule shows the week', await waitFor(`document.querySelector('#schedCal .cd[data-date="${SAT}"]')`, 20000));
  ok('Warrick\'s day shows his break', await js(`(function(){ var d = document.querySelector('.cd[data-date="${SAT}"] .cd-drv[data-driver="${D.Warrick}"]');
    return !!d && /Break until/.test(d.innerText) && d.querySelectorAll('.cd-bar .cd-rt').length === 2; })()`),
    await js(`(document.querySelector('.cd[data-date="${SAT}"] .cd-drv[data-driver="${D.Warrick}"]')||{}).innerText||''`));
  await js(`window.scrollTo(0, 0); 1`);
  await shot('phone-day-v3');
  await js(`document.querySelector('.cal-pick[data-date="${SUN}"]').click(); 1`);
  ok('Sunday says it is planned and not sent yet', await js(`/not approved or sent yet/.test(document.querySelector('.cd[data-date="${SUN}"]').innerText)`));
  await shot('phone-problem-v3');
  await js(`document.querySelector('.cal-pick[data-date="${SAT}"]').click(); document.documentElement.style.fontSize='32px'; window.dispatchEvent(new Event('resize')); 1`);
  await wait(500);
  ok('200% text: nothing scrolls sideways', await js(`document.documentElement.scrollWidth <= innerWidth + 1`));
  await shot('phone-200-v3');
  await js(`document.documentElement.style.fontSize=''; 1`);
  await chrome.setViewport(1280, 1000);
  await js(`window.dispatchEvent(new Event('resize')); 1`);
  await wait(500);
  ok('a laptop shows the week', await js(`document.querySelector('#schedCal .cal').getAttribute('data-mode') === 'week'`));
  await shot('laptop-week-v3');
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
if (WALK) console.log('\nscreenshots: ' + ['phone-day-v3', 'phone-problem-v3', 'phone-200-v3', 'laptop-week-v3'].map((n) => join(WALK, n + '.png')).join(', '));
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
