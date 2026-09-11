/* THE SCREENSHOT, ON THE REAL SCREEN (5.0H.80)
 *
 * The owner sent a picture of the route review. It said:
 *
 *     LOAD 1     2 of 2.7 Juniors · 0.6 left
 *     1x Custom (220 pieces) · 1 Juniors · about 57 min
 *     1x Junior · 1 Junior · about 55 min
 *
 * and his question was the one the screen did not answer: will 220 large pieces
 * and a Junior actually go on the truck? This suite rebuilds that exact day and
 * proves the screen now leads with the wood, shows the engine's number without
 * the rounding that hid it, says the capacity is not proven, offers the
 * decision, and — when he says no — really replans the day.
 *
 *     node tests/browser/load-fit.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const RUN_BLOCK = (((stamp % 100000) * 6421) % 4000);
const DATE = new Date(stamp + 86400000 * (1700 + 16 * RUN_BLOCK)).toISOString().slice(0, 10);

let phoneSeq = 0;
const phone = () => '(555) 6' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;

const drv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ FitUI ' + stamp, phone: phone(),
  training_status: 'READY', driver_tier: 1 } });
const DRIVER = drv.data && drv.data.driver_id;
/* The real Saturday's truck: 2.65 Juniors that nobody has ever measured. */
await api('/api/operator/trucks', { body: { driver_id: DRIVER,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'ESTIMATED', capacity_juniors: 2.65,
  evidence_note: 'Fit UI fixture. Nobody has loaded this truck.' } });
await api('/api/operator/availability', { body: { date: DATE, driver_id: DRIVER, response: 'YES' } });

/* A 220-piece complimentary make-good and three Juniors. */
const MAKE_GOOD = await api('/api/operator/orders', { body: {
  source_type: 'MANUAL', source_key: 'fitui-' + stamp + '-mg',
  customer_name: 'ZZ FitUI MakeGood ' + stamp, phone: phone(),
  address: 'Make Good Way, Cumming', service: 'STACKED',
  requested_date: DATE, planned_date: DATE, source_timestamp: new Date().toISOString(),
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: 220 }],
  amount_override_cents: 0, amount_override_reason: 'Complimentary make-good' } });
const MG_ID = MAKE_GOOD.data && MAKE_GOOD.data.order_id;
const JUNIORS = [];
for (const label of ['North', 'South', 'West']) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'fitui-' + stamp + '-' + label,
    customer_name: 'ZZ FitUI ' + label + ' ' + stamp, phone: phone(),
    address: label + ' FitUI Way, Cumming', service: 'STACKED',
    requested_date: DATE, planned_date: DATE, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  JUNIORS.push(r.data && r.data.order_id);
}
ok('the screenshot day was set up', !!DRIVER && !!MG_ID && JUNIORS.every(Boolean),
   { DRIVER, MG_ID, JUNIORS });

const chrome = await Chrome.launch('tests/browser/artifacts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function openOperator() {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  return chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) {
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('PIN'); }, 2200); });
    }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) {
      var toggle = document.getElementById('bootstrapToggle');
      if (toggle) toggle.click();
      document.getElementById('deviceLabel').value = 'FitUI ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
}

async function openDay(date) {
  const tab = await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]');
    if (s) { s.click(); return 'OK'; }
    var home = document.querySelector('.tab[data-screen="today"]');
    if (!home) return 'NO_TAB';
    home.click(); return 'WENT_HOME'; })()`);
  if (tab === 'WENT_HOME') {
    await wait(2600);
    const second = await chrome.eval(`(function(){
      var s = document.querySelector('[data-act="stage-go"]');
      if (!s) return 'NO_STAGE_CARD';
      s.click(); return 'OK'; })()`);
    if (second !== 'OK') return second;
  } else if (tab !== 'OK') return tab;
  await wait(1800);
  const set = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE';
    d.value = ${JSON.stringify(date)};
    d.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  await wait(5000);
  return set;
}

const frameLoad = () => chrome.eval(`(function(){
  var t = document.querySelector('.loadfit') ||
          document.querySelector('.loadseg-model') ||
          document.getElementById('planCard');
  if (!t) return 'NOTHING_TO_FRAME';
  t.scrollIntoView({ block: 'center' });
  return 'FRAMED'; })()`);

const loadState = () => chrome.eval(`(function(){
  var card = document.getElementById('planCard') || document.body;
  var segs = Array.prototype.map.call(card.querySelectorAll('.loadseg'), function (s) {
    return s.textContent.replace(/\\s+/g, ' ').trim();
  });
  return {
    text: card.textContent.replace(/\\s+/g, ' ').trim(),
    segs: segs,
    fitButtons: Array.prototype.map.call(
      card.querySelectorAll('[data-act="fit-yes"],[data-act="fit-no"]'),
      function (b) { return b.textContent.trim(); }),
    splitIds: (card.querySelector('[data-act="fit-no"]') || {}).getAttribute
      ? card.querySelector('[data-act="fit-no"]').getAttribute('data-ids') : null,
    buttonBox: (function () {
      var b = card.querySelector('[data-act="fit-no"]');
      if (!b) return null;
      var r = b.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    })()
  };
})()`);

const entry = await openOperator();
ok('the Operator app opens', entry === 'ENROLLED' || entry === 'PIN' || entry === 'ALREADY_OPEN', { entry });
const opened = await openDay(DATE);
eq('the day opens', opened, 'OK');
await frameLoad();
await chrome.screenshot('load-fit-1-before-390');

const before = await loadState();

console.log('\n== the load says what is physically on the truck ==');
{
  ok('the wood is counted in pieces', /430 pieces/.test(before.text), before.segs);
  ok('  and the deliveries are counted as deliveries',
     /2 deliveries/.test(before.text), before.segs);
  ok('the make-good says its own piece count', /220 pieces/.test(before.text), before.segs);
  ok('  and the Junior says its own', /210 pieces/.test(before.text), before.segs);
}

console.log('\n== the engine number is not rounded into comfort ==');
{
  ok('the modelled load is shown to the hundredth',
     /Modelled load 2\.05 of 2\.65 Juniors/.test(before.text), before.segs);
  ok('  the old rounded-down header is gone',
     !/2 of 2\.7 Juniors/.test(before.text), before.text.slice(0, 400));
  ok('  and headroom is never called "left"',
     !/0\.6 left/.test(before.text) && /spare by the model/.test(before.text), before.segs);
  ok('the capacity says it is not proven',
     /not been proven by a real load|Nobody has measured/.test(before.text), before.segs);
}

console.log('\n== the wood is said once, in one vocabulary ==');
{
  ok('nothing reads "1 Juniors"', !/\b1 Juniors\b/.test(before.text), before.segs);
  ok('and a Junior is not printed twice on one row',
     !/1× Junior · 1 Junior\b/.test(before.text), before.segs);
}

console.log('\n== the decision is where he is looking ==');
{
  eq('both answers are offered', before.fitButtons.length, 2);
  ok('  in his words', /YES, THEY FIT/.test(before.fitButtons.join('|')) &&
     /NO, SPLIT THIS LOAD/.test(before.fitButtons.join('|')), before.fitButtons);
  ok('  asking about the deliveries on that load',
     String(before.splitIds || '').split(',').length === 2, before.splitIds);
  ok('  and the button is big enough for a thumb',
     before.buttonBox && before.buttonBox.h >= 30 && before.buttonBox.w >= 90, before.buttonBox);
  /* ONE QUESTION, NOT A CHECKLIST. */
  eq('only one load asks', (before.text.match(/go on the truck together/g) || []).length, 1);
}

console.log('\n== "no, split it" replans the day ==');
{
  await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="fit-no"]');
    if (b) b.click(); return 1; })()`);
  await wait(9000);
  await frameLoad();
  await chrome.screenshot('load-fit-2-after-390');
  let after = await loadState();

  /* THE DURABLE RESULT, NOT THE TOAST. The immediate note lives in memory, and
     this suite has watched the dev server die under it mid-render (a known
     wrangler crash the gate's supervisor restarts through). What must be true
     is what the next person to open the day sees, so the day is re-opened and
     read again. */
  if (/Failed to fetch/.test(after.text) || !after.segs.length) {
    await openOperator();          // a reload lands on the PIN card
    await openDay(DATE);
    after = await loadState();
  }

  ok('the make-good no longer rides with a Junior',
     !after.segs.some(function (s) { return /220 pieces/.test(s) && /210 pieces/.test(s); }),
     after.segs);
  ok('the screen says he decided it, and the day was split',
     /cannot ride together, so HSF keeps them on separate loads/.test(after.text),
     after.text.slice(0, 600));
  ok('  with a way to change his mind, even though that load no longer exists',
     /CHANGE THAT/.test(after.text), after.text.slice(0, 600));
  ok('  and it stops asking about that load',
     (after.text.match(/go on the truck together/g) || []).length <= 1, after.segs);
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
