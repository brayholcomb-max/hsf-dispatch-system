/* TRIP CHARGE ON THE PHONE (trip-charge-1, Operator 5.0H.178.0; owner Bray 2026-11-13).
 *
 * "The operator can enter an address and see what the trip charge is ... when he's talking to somebody on the phone ... This
 *  should be really easy for him to navigate."
 *
 *   1. ONE TAP from TODAY: the Trip charge block below the paths opens the screen, the address box is ready.
 *   2. A far address (52 min, stated through the test road header): "Trip charge: $20", the drive from the barn, the
 *      four totals exactly as the server prices them (Junior / Sophomore / Freshman with $20, Senior with its three
 *      deliveries' $50), COPY TEXT copies the fee text word for word.
 *   3. Enter on the keyboard checks too. A close address (30 min): "Free delivery", the list prices, the free text.
 *   4. The map off (no road header, no key on a dev server): says so in words, no totals, no copy, never $0 or "free".
 *   5. 320 wide at double text size: nothing sideways, the totals and the button on screen.
 *   6. ONE TAP from Help (the main menu): the Trip charge row; Back returns to Help.
 *
 * Reads only: nothing is written to the database but this phone's own enrolment (and the road lookup's meter row).
 *
 *   node tests/browser/trip-charge.browser.mjs        (API=http://127.0.0.1:8797 for another port)
 */
import { readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

/* What the server says for the same address and road: the screen must show exactly this. */
const ADDR = '100 Oakmont Trl, Cumming, GA 30040';
const asked = async (minutes) => (await fetch(API + '/api/operator/trip-charge?address=' + encodeURIComponent(ADDR), {
  headers: { Authorization: 'Bearer ' + ADMIN, ...(minutes ? { 'X-HSF-Test-Road-Minutes': String(minutes) } : {}) } })).json();
const far = await asked(52);
const near = await asked(30);
if (!far || far.state !== 'CHARGE') {
  console.log('NOT RUN: the dev server does not state a test road (HSF_TEST_CONTROLS off?)', JSON.stringify(far).slice(0, 200));
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (s) => chrome.eval(s);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`).catch(() => false)) return true;
    await wait(250);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(b){b.click();return true;}return false;})()`);
const text = (sel) => js(`((document.querySelector(${JSON.stringify(sel)})||{}).textContent||'').trim()`);
const vis = (sel) => `(function(){ var e=document.querySelector(${JSON.stringify(sel)}); if(!e) return false; var r=e.getBoundingClientRect(); return r.width>0&&r.height>0; })()`;
const SIDEWAYS = `(function(){ var vw = document.documentElement.clientWidth; return document.documentElement.scrollWidth > vw + 1; })()`;
const TOTALS = `[].map.call(document.querySelectorAll('#tripTotals .trip-pkg'), function (r) { return [r.getAttribute('data-pkg'), (r.querySelector('.trip-pkg-total')||{}).textContent]; })`;
const ONE_LINE = `[].every.call(document.querySelectorAll('.trip-pkg-total'), function (e) { var r = e.getBoundingClientRect();
  return r.width > 0 && r.height < parseFloat(getComputedStyle(e).fontSize) * 1.9; })`;
const shots = [];

/* THE ROAD, BY HAND: the phone's own request to /trip-charge gets the test road header (HSF_TEST_CONTROLS only), or
   nothing, which on a dev server with no Maps key is the map being off. */
let roadMinutes = null;
await chrome.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/operator/trip-charge*' }] });
chrome.on('Fetch.requestPaused', (p) => {
  const headers = Object.entries(p.request.headers || {}).map(([name, value]) => ({ name, value: String(value) }));
  if (roadMinutes) headers.push({ name: 'X-HSF-Test-Road-Minutes', value: String(roadMinutes) });
  chrome.send('Fetch.continueRequest', { requestId: p.requestId, headers }).catch(() => {});
});
const check = async (address, minutes, { enter = false } = {}) => {
  roadMinutes = minutes;
  await js(`(function(){ var a=document.getElementById('tripAddr'); if (a) a.value=''; return 1; })()`);
  await chrome.focus('#tripAddr');
  await chrome.typeText(address);
  if (enter) await chrome.pressKey('Enter', 'Enter', 13); else await click('#tripCheck');
  return waitFor(`document.getElementById('tripRes')`, 20000);
};

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      var s=document.getElementById('identitySel'); if(s) s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Trip charge ' + Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));
  ok('  and is Operator 5.0H.181.0', /OPERATOR_BUILD = 'Operator 5\.0H\.181\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));
  /* Copying is recorded, not sent to the machine's clipboard. */
  const stubClipboard = () => js(`(function(){ window.__copied = null; try { Object.defineProperty(navigator, 'clipboard', { configurable: true,
    value: { writeText: function (t) { window.__copied = t; return Promise.resolve(); } } }); } catch (e) {} return 1; })()`);

  console.log('\n== 1. one tap from TODAY ==');
  await click('.tab[data-screen="today"]');
  ok('TODAY shows the Trip charge block', await waitFor(vis('#todayTripBtn'), 20000));
  eq('  it says what it is', await text('#todayTripBtn .path-title'), 'Trip charge');
  ok('  outside the paths (it is a tool, never counted as work)', await js(`!document.querySelector('#todayBlocks #todayTripBtn')`));
  await click('#todayTripBtn');
  ok('one tap: the Trip charge screen', await waitFor(`(document.querySelector('#main .pg-title')||{}).textContent === 'Trip charge'`));
  ok('  the address box and a big CHECK', await js(vis('#tripAddr')) && (await text('#tripCheck')) === 'Check');
  ok('  Back says Back', /Back|Today/.test(await text('#backBtn')));
  shots.push(await chrome.screenshot('trip-charge-1-empty-390'));

  console.log('\n== 2. a far address: the charge, the drive, the totals, the text ==');
  ok('checked', await check(ADDR, 52));
  eq('headline', await text('#tripHead'), far.headline);
  eq('  = Trip charge: $20', far.headline, 'Trip charge: $20');
  ok('  the drive from the barn', /Drive from the barn: 52 minutes/.test(await text('#tripDrive')), await text('#tripDrive'));
  eq('the four totals are the server\'s', await js(TOTALS), far.packages.map((p) => [p.package, p.total_display]));
  ok('  each is the price plus the charge', far.packages.every((p) => p.total_cents === p.price_cents + p.fee_cents));
  eq('  one-trip packages carry $20, the Senior (3 deliveries) $50', far.packages.map((p) => p.fee_cents), [2000, 2000, 2000, 5000]);
  ok('  the Senior row says its deliveries', /3 deliveries/.test(await text('#tripTotals [data-pkg="SENIOR"]')), await text('#tripTotals [data-pkg="SENIOR"]'));
  eq('the text on screen', await text('#tripText'), far.copy_text);
  ok('  it is the fee text', /long-distance delivery fee\. Does that work for you\?$/.test(far.copy_text) && !/barn/i.test(far.copy_text));
  await stubClipboard();
  await click('#tripCopy');
  ok('COPY TEXT copies it, word for word', await waitFor(`window.__copied === ${JSON.stringify(far.copy_text)}`, 5000));
  const senior = far.packages.find((p) => p.package === 'SENIOR');
  ok('the package picker starts on Junior', await js(`(document.querySelector('.trip-pick--on')||{}).getAttribute && document.querySelector('.trip-pick--on').getAttribute('data-pkg') === 'JUNIOR'`));
  await click('.trip-pick[data-pkg="SENIOR"]');
  ok('tap Senior: the text quotes the Senior\'s $50', await waitFor(`(document.getElementById('tripText')||{}).textContent === ${JSON.stringify(senior.copy_text)}`, 5000));
  ok('  ($50 in it)', /a \$50 long-distance delivery fee/.test(senior.copy_text), senior.copy_text);
  eq('  Senior is lit', await js(`document.querySelector('.trip-pick--on').getAttribute('data-pkg')`), 'SENIOR');
  await stubClipboard();
  await click('#tripCopy');
  ok('  COPY TEXT copies the Senior text', await waitFor(`window.__copied === ${JSON.stringify(senior.copy_text)}`, 5000));
  await js(`(function(){ var e=document.getElementById('tripPicks'); if (e) e.scrollIntoView({ block: 'start' }); window.scrollBy(0, -80); return 1; })()`); await wait(3500);
  shots.push(await chrome.screenshot('trip-charge-2c-senior-picked-390'));
  await js(`window.scrollTo(0, 0)`);
  await click('.trip-pick[data-pkg="JUNIOR"]');
  ok('  back to Junior', await waitFor(`(document.getElementById('tripText')||{}).textContent === ${JSON.stringify(far.copy_text)}`, 5000));
  ok('  and says so', await waitFor(`/Copied/.test((document.getElementById('toast')||document.body).textContent||'')`, 5000));
  ok('nothing sideways at 390', !(await js(SIDEWAYS)));
  ok('  every total on one line (never "$1,34" / "9")', await js(ONE_LINE));
  shots.push(await chrome.screenshot('trip-charge-2-fee-390'));
  await js(`window.scrollTo(0, document.documentElement.scrollHeight)`); await wait(300);
  shots.push(await chrome.screenshot('trip-charge-2b-fee-totals-390'));
  await js(`window.scrollTo(0, 0)`);

  console.log('\n== 3. Enter checks too; a close address is free ==');
  await click('[data-act="trip-clear"]');
  ok('NEW ADDRESS empties the box and the answer', await waitFor(`document.getElementById('tripAddr').value === '' && !document.getElementById('tripRes')`));
  ok('checked with Enter', await check(ADDR, 30, { enter: true }));
  eq('headline', await text('#tripHead'), 'Free delivery');
  eq('  the list prices', await js(TOTALS), near.packages.map((p) => [p.package, p.total_display]));
  ok('  free: each total is the package price, nothing added', near.packages.every((p) => p.fee_cents === 0 && p.total_cents === p.price_cents));
  for (const p of near.packages) {
    const pr = await (await fetch(API + '/api/operator/price?package=' + p.package, { headers: { Authorization: 'Bearer ' + ADMIN } })).json();
    eq('  ' + p.label + ' is what the order sheet prices it at', p.price_cents, pr.amount_due_cents);
  }
  ok('  the card is the free colour', await js(`!!document.querySelector('.trip-res--free')`));
  eq('  the free text', await text('#tripText'), near.copy_text);
  ok('  free: no package picker (every package is the same text)', !(await js(`!!document.getElementById('tripPicks')`)));
  shots.push(await chrome.screenshot('trip-charge-3-free-390'));

  console.log('\n== 4. the map off: said, never $0 ==');
  ok('checked with no road', await check(ADDR, null));
  eq('state', await js(`document.getElementById('tripRes').getAttribute('data-state')`), 'MAP_OFF');
  const res = await text('#tripResult');
  ok('  says the map is not answering', /map is not answering/i.test(res), res);
  ok('  and to call back, not "free"', /call back/.test(res) && /Do not tell them delivery is free/.test(res), res);
  ok('  no totals, no copy, no dollar figure', !(await js(`!!document.getElementById('tripTotals') || !!document.getElementById('tripCopy')`)) && !/\$/.test(res), res);
  shots.push(await chrome.screenshot('trip-charge-4-map-off-390'));

  console.log('\n== 5. 320 wide, double text ==');
  await chrome.setViewport(320, 640);
  await js(`document.documentElement.style.fontSize = '200%'`);
  ok('checked', await check(ADDR, 52));
  await wait(300);
  ok('nothing sideways at 320 / 200%', !(await js(SIDEWAYS)));
  ok('  the headline fits its card', await js(`(function(){ var h=document.getElementById('tripHead'), c=document.getElementById('tripRes');
    var a=h.getBoundingClientRect(), b=c.getBoundingClientRect(); return a.right <= b.right + 1 && a.left >= b.left - 1; })()`));
  ok('  every total is inside the screen', await js(`[].every.call(document.querySelectorAll('.trip-pkg-total'), function (e) {
    var r=e.getBoundingClientRect(); return r.right <= document.documentElement.clientWidth + 1 && r.width > 0; })`));
  ok('  every total still on one line', await js(ONE_LINE));
  ok('  CHECK is at least 44 px tall', await js(`document.getElementById('tripCheck').getBoundingClientRect().height >= 44`));
  shots.push(await chrome.screenshot('trip-charge-5-large-text-320'));
  await js(`document.documentElement.style.fontSize = ''`);
  await chrome.setViewport(390, 844);

  console.log('\n== 6. one tap from Help ==');
  await click('#backBtn');
  ok('Back from a TODAY-opened Trip charge: TODAY', await waitFor(vis('#todayTripBtn'), 15000));
  await click('#menuBtn');
  ok('Help', await waitFor(`(document.querySelector('#main .pg-title')||{}).textContent === 'Help'`));
  ok('  has a Trip charge row', await waitFor(vis('#helpTrip')) && /Trip charge/.test(await text('#helpTrip')));
  await click('#helpTrip');
  ok('one tap: Trip charge', await waitFor(`(document.querySelector('#main .pg-title')||{}).textContent === 'Trip charge'`));
  await click('#backBtn');
  ok('  Back returns to Help', await waitFor(`(document.querySelector('#main .pg-title')||{}).textContent === 'Help'`));
} catch (e) {
  failures++; console.log('FAIL the suite threw: ' + (e && e.stack || e));
} finally {
  try { chrome.close(); } catch { /* already gone */ }
}

console.log('\nscreenshots: ' + shots.filter(Boolean).map((s) => ART + '/' + s).join(', '));
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
