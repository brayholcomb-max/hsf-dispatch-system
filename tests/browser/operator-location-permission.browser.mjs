/* LYLE SEES A DRIVER WHOSE PHONE IS NOT ON ALWAYS (release-c location, owner 2026-10-16).
 *
 * On the real Operator app in a real browser, against the dev server, at 390 wide:
 *   1. a driver on the day's route whose iPhone app reported "While Using": TODAY has one card for him,
 *      in plain words, with what to tell him (Settings > HSF Driver > Location > Always, Precise on),
 *      ONE action (CALL him) and what his phone said behind one tap
 *   2. NOW: his truck card says the same thing, and his own page adds CALL and the details
 *   3. his phone reports Always: the card is gone from TODAY and from NOW by itself
 *   4. no sideways scroll at 390 and 320; the main button is thumb-sized
 * Every fixture goes in through the real Operator and Driver endpoints, on an empty far-future Saturday.
 *
 *   node tests/browser/operator-location-permission.browser.mjs */
import { mkdirSync, readFileSync } from 'node:fs';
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
const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 10816, count: 1 });
const NAME = 'ZZ Locop ' + tail;
const PHONE = '(555) 019-' + tail;

console.log('\n== one driver on ' + DAY + ', his iPhone app on While Using ==');
const dv = await api('/api/operator/drivers', { body: { display_name: NAME, phone: PHONE, training_status: 'READY',
  driver_tier: 1, issue_device: true } });
const driverId = dv.data.driver_id, token = dv.data.device_token;
await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'Location card fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'olp-' + stamp,
  customer_name: 'ZZ Customer Olp ' + tail, phone: '(555) 013-' + tail, address: '313 Invented Always Ln, Cumming, GA 30040',
  service: 'STACKED', requested_date: DAY, payment_preference: 'CASH', expected_home: 'YES',
  source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: DAY } });
const offered = await api('/api/operator/plan?date=' + DAY + '&source=MANUAL');
const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'olp-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is sent', sent.status, 200);
const said = await api('/api/driver/location', { token, body: { action: 'PERMISSION', provider: 'NATIVE_BACKGROUND', permission: 'WHEN_IN_USE' } });
ok('his phone says While Using', said.status === 200 && said.data && said.data.recorded === true, said.data);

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
const sideways = () => js(`document.documentElement.scrollWidth > innerWidth + 1`);
const CARD = `(function(){ return [].filter.call(document.querySelectorAll('#main .exc'), function (c) {
  return /While Using, not Always/.test(c.innerText) && !c.classList.contains('trk-loccheck'); })[0] || null; })()`;
/* TODAY asks about the fixture day: only "today" moves; any instant asked about keeps its real day. */
const pretendToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }; return 1; })()`);
const openToday = async () => {
  await js(`(function(){ var t = document.querySelector('#tabs [data-screen="now"]'); if (t) t.click(); return 1; })()`);
  await wait(400);
  await js(`(function(){ document.querySelector('#tabs [data-screen="today"]').click(); return 1; })()`);
  await waitFor(`document.getElementById('cycleBody') && !/Loading/i.test((document.getElementById('main') || {}).innerText || '')`, 20000);
  await wait(1500);
};

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      document.getElementById('deviceLabel').value='Locop ' + Date.now();
      document.getElementById('newPin').value='5151';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='5151'; document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 20000));
  await pretendToday(DAY);

  console.log('\n== 1. TODAY: one card, plain words, what to tell him, one action ==');
  await openToday();
  ok('TODAY has his card', await waitFor(`${CARD}`, 20000));
  const card = JSON.parse(await js(`JSON.stringify((function(){ var c = ${CARD}; if (!c) return null;
    /* operator-redesign-1: Other things is one card per page; the card is read on its own page. */
    if (c.closest('.today-off') || c.closest('[hidden]')) { if (!c.id) c.id = '__thisCard'; window.__hsfShowCard('#' + c.id); }
    var main = c.querySelector('[data-main="1"]'); var mr = main ? main.getBoundingClientRect() : null;
    var det = c.querySelector('details[data-loc-details]');
    return { who: (c.querySelector('.exc-who') || {}).textContent || '', what: (c.querySelector('.exc-what') || {}).textContent || '',
      why: (c.querySelector('.exc-why') || {}).textContent || '',
      main: main ? { act: main.getAttribute('data-act'), text: main.innerText.trim(), phone: main.getAttribute('data-phone'), h: mr.height } : null,
      primaries: c.querySelectorAll('.btn--primary').length, buttons: c.querySelectorAll('button.btn').length,
      details: det ? { open: det.open, summary: det.querySelector('summary').textContent } : null }; })())`));
  eq('  the headline says what is wrong', card && card.who, 'Locop’s location is on While Using, not Always');
  ok('  and why it matters', card && /lose his truck when he switches to Maps or locks the phone/.test(card.what), card && card.what);
  eq('  and exactly what to tell him', card && card.why, 'Tell Locop: Settings > HSF Driver > Location > Always, and Precise Location on.');
  ok('  ONE action: call him, on his number', card && card.main && card.main.act === 'call-driver' && card.main.text === 'CALL LOCOP' &&
     card.main.phone === PHONE && card.primaries === 1 && card.buttons === 1, card && [card.main, card.primaries, card.buttons]);
  ok('  thumb-sized', card && card.main && card.main.h >= 44, card && card.main);
  ok('  the details are behind one tap, closed', card && card.details && card.details.open === false &&
     card.details.summary === 'What his phone said', card && card.details);
  await js(`(function(){ var c = ${CARD}; c.querySelector('details[data-loc-details]').open = true; c.scrollIntoView({ block: 'start' }); return 1; })()`);
  const facts = await js(`(${CARD}).querySelector('details[data-loc-details]').innerText`);
  ok('  and say what his phone reported, and what it could not', /HSF Driver iPhone app/.test(facts) &&
     /Location permission: While Using the App/.test(facts) && /Precise Location: Not known yet/.test(facts) &&
     /Low Power Mode: Not reported by this app version/.test(facts), facts);
  ok('no sideways scroll at 390', !(await sideways()));
  await chrome.screenshot('operator-location-today-390');
  await chrome.setViewport(320, 720);
  await wait(400);
  ok('no sideways scroll at 320', !(await sideways()));
  await chrome.setViewport(390, 844);

  console.log('\n== 2. NOW: his truck card says the same ==');
  await js(`(function(){ location.hash = '#now:' + ${J(DAY)}; return 1; })()`);
  ok('NOW lists him with the location card', await waitFor(`document.querySelector('#nowList .trk[data-driver=${J(driverId)}] .trk-loccheck[data-loc-problem="NOT_ALWAYS"]')`, 20000));
  const nowWhy = await js(`document.querySelector('#nowList .trk-loccheck .exc-why').textContent`);
  eq('  with the same words to tell him', nowWhy, card && card.why);
  await js(`(function(){ document.querySelector('#nowList .trk[data-driver=${J(driverId)}] [data-act="now-driver"]').click(); return 1; })()`);
  ok('his own page: the card, CALL, and what his phone said', await waitFor(`document.querySelector('#nowList .trk-loccheck details[data-loc-details]') &&
    document.querySelector('#nowList .trk-call')`, 15000));
  ok('no sideways scroll at 390', !(await sideways()));
  await chrome.screenshot('operator-location-now-390');

  console.log('\n== 3. he sets Always: gone from both, by itself ==');
  const fixed = await api('/api/driver/location', { token, body: { action: 'PERMISSION', provider: 'NATIVE_BACKGROUND', permission: 'ALWAYS' } });
  ok('his phone says Always', fixed.status === 200 && fixed.data.recorded === true, fixed.data);
  await js(`(function(){ document.querySelector('[data-act="now-refresh"]').click(); return 1; })()`);
  ok('NOW: the location card is gone', await waitFor(`document.querySelector('#nowList .trk') && !document.querySelector('#nowList .trk-loccheck')`, 15000));
  await openToday();
  eq('TODAY: the card is gone', await js(`!!${CARD}`), false);
} catch (e) {
  failures++; console.log('FAIL the suite threw  ' + String((e && e.stack) || e).slice(0, 600));
} finally {
  chrome.close();
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
