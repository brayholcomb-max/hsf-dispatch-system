/* LYLE'S TODAY: A DRIVER WHO HAS NOT CONFIRMED HIS WHEELBARROW AND STRAP (release-c gear, owner 2026-10-17).
 *
 * On the real Operator app in a real browser, against the dev server, at 390 wide (and 320):
 *   1. a driver on tomorrow's sent route whose phone has never confirmed his gear for that day: after 7 PM
 *      Eastern TODAY has ONE card for him, in the owner's words
 *        "<first name> hasn’t confirmed his wheelbarrow and strap for tomorrow, text him"
 *      with ONE action, TEXT <HIM>: the two-step Google Voice sheet with his number and the words; HSF sends
 *      nothing (on localhost Google Voice is recorded, never opened)
 *   2. before 7 PM the same evening: no card
 *   3. his phone confirms the gear for that day: the card is gone by itself
 *   4. no sideways scroll at 390 and 320; the button is thumb-sized
 * The server's clock is the evening before the fixture day (X-HSF-Test-Now, test controls only).
 *
 *   node tests/browser/operator-gear-card.browser.mjs */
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
const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 11018, count: 1 });
const EVE = new Date(Date.parse(DAY + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
/* 7:30 PM and 6:30 PM Eastern on the evening before (EDT or EST: both are checked against the server's own words). */
const etOffset = (d) => (new Date(d + 'T12:00:00Z').toLocaleString('en-US', { timeZone: 'America/New_York', timeZoneName: 'short' }).includes('EDT') ? 4 : 5);
const eveAt = (h, m) => new Date(Date.parse(EVE + 'T00:00:00Z') + ((h + etOffset(EVE)) * 60 + m) * 60000).toISOString();
const AFTER = eveAt(19, 30), BEFORE = eveAt(18, 30);
const NAME = 'ZZ Gearcard ' + tail;
const PHONE = '(555) 017-' + tail;

console.log('\n== one driver on ' + DAY + ', his phone has never confirmed his gear ==');
const dv = await api('/api/operator/drivers', { body: { display_name: NAME, phone: PHONE, training_status: 'READY',
  driver_tier: 1, issue_device: true } });
const driverId = dv.data.driver_id, token = dv.data.device_token;
await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'Gear card fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'ogc-' + stamp,
  customer_name: 'ZZ Customer Ogc ' + tail, phone: '(555) 016-' + tail, address: '316 Invented Strap Ln, Cumming, GA 30040',
  service: 'STACKED', requested_date: DAY, payment_preference: 'CASH', expected_home: 'YES',
  source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: DAY } });
const offered = await api('/api/operator/plan?date=' + DAY + '&source=MANUAL');
const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL',
  plan_id: offered.data.plan_id, server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
  plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'ogc-' + stamp,
  assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });
eq('the day is sent', sent.status, 200);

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
const TITLE = 'Gearcard hasn’t confirmed his wheelbarrow and strap for tomorrow, text him';
const CARD = `(function(){ return [].filter.call(document.querySelectorAll('#main .exc'), function (c) {
  return (c.querySelector('.exc-who') || {}).textContent === ${J(TITLE)}; })[0] || null; })()`;
/* The client asks about the evening before; the server is told what time it is there (test controls only). */
const setClock = (iso) => js(`(function(){ window.__gearNow = ${J(iso)};
  if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = function (at) { return at === undefined || at === null ? ${J(EVE)} : window.__realToday(at); };
  if (!window.__realFetch) { window.__realFetch = window.fetch; window.fetch = function (u, o) {
    o = o || {}; if (String(u).indexOf('/api/operator/today') !== -1 && window.__gearNow) {
      var h = new Headers(o.headers || {}); h.set('X-HSF-Test-Now', window.__gearNow); o = Object.assign({}, o, { headers: h }); }
    return window.__realFetch(u, o); }; }
  return 1; })()`);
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
      document.getElementById('deviceLabel').value='Gearcard ' + Date.now();
      document.getElementById('newPin').value='5151';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='5151'; document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 20000));

  console.log('\n== 2. before 7 PM the evening before: nothing ==');
  await setClock(BEFORE);
  await openToday();
  eq('no gear card at 6:30 PM', await js(`!!${CARD}`), false);

  console.log('\n== 1. after 7 PM: one card, the owner’s words, one action ==');
  await setClock(AFTER);
  await openToday();
  ok('TODAY has his card at 7:30 PM', await waitFor(`${CARD}`, 20000));
  const card = JSON.parse(await js(`JSON.stringify((function(){ var c = ${CARD}; if (!c) return null;
    /* operator-redesign-1: Other things is one card per page; the card is read on its own page. */
    if (c.closest('.today-off') || c.closest('[hidden]')) { if (!c.id) c.id = '__thisCard'; window.__hsfShowCard('#' + c.id); }
    var main = c.querySelector('[data-main="1"]') || c.querySelector('.btn--primary'); var mr = main ? main.getBoundingClientRect() : null;
    return { who: (c.querySelector('.exc-who') || {}).textContent || '', what: (c.querySelector('.exc-what') || {}).textContent || '',
      main: main ? { act: main.getAttribute('data-act'), text: main.innerText.trim(), h: mr.height, w: mr.width } : null,
      primaries: c.querySelectorAll('.btn--primary').length, buttons: c.querySelectorAll('button.btn').length }; })())`));
  eq('  the headline is the owner’s sentence', card && card.who, TITLE);
  ok('  and says why it matters', card && /No wheelbarrow or strap = he can’t drive/.test(card.what), card && card.what);
  ok('  ONE action: TEXT him', card && card.main && card.main.act === 'gear-text' && card.main.text === 'TEXT GEARCARD' &&
     card.primaries === 1 && card.buttons === 1, card);
  ok('  thumb-sized', card && card.main && card.main.h >= 44, card && card.main);
  ok('no sideways scroll at 390', !(await sideways()));
  await js(`(function(){ var c = ${CARD}; c.scrollIntoView({ block: 'center' }); return 1; })()`);
  await wait(300);
  await chrome.screenshot('gear-today-card-390');
  await chrome.setViewport(320, 720); await wait(400);
  ok('no sideways scroll at 320', !(await sideways()));
  await chrome.setViewport(390, 844); await wait(300);

  console.log('\n== TEXT: his number, then the words, then Google Voice; HSF sends nothing ==');
  await js(`(function(){ window.__hsfGvLog = []; (${CARD}).querySelector('[data-act="gear-text"]').click(); return 1; })()`);
  ok('the sheet opens on step 1 with his number', await waitFor(`document.getElementById('gvSheet') && document.getElementById('gvSheet').getAttribute('data-gv-step') === '1'`, 5000));
  eq('  his number', await js(`(document.getElementById('gvNumber') || {}).textContent || ''`), '555-017-' + tail);
  await js(`document.getElementById('gvNext').click()`); await wait(300);
  const words = await js(`(document.getElementById('gvMsg') || {}).value || ''`);
  ok('  step 2: the words, to him, about tomorrow', /^Hi Gearcard, /.test(words) && /tomorrow/.test(words) && /No wheelbarrow or strap = you can’t drive\./.test(words), words);
  await js(`document.getElementById('gvCancel').click()`); await wait(300);
  eq('  cancelled: nothing opened, nothing sent', await js(`(window.__hsfGvLog || []).length`), 0);

  console.log('\n== 3. his phone confirms the gear for that day: gone by itself ==');
  const r = await api('/api/driver/phone-ready', { token, body: { for_date: DAY, verdict: 'READY', reason_codes: [] } });
  ok('his phone reports the gear ticked for ' + DAY, r.status === 200 && r.data && r.data.recorded === true, r.data);
  await openToday();
  eq('TODAY: the card is gone', await js(`!!${CARD}`), false);
} catch (e) {
  failures++; console.log('FAIL the suite threw  ' + String((e && e.stack) || e).slice(0, 600));
} finally {
  chrome.close();
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
