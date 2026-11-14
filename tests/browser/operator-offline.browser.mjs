/* TODAY WITH NO SIGNAL (operator-offline-1, Operator 5.0H.177.0; Lyle on an airplane 2026-11-11).
 *
 * Lyle's phone showed "Today / Loading…" for ever with no connection: TODAY's read had no time limit, and its failure was
 * painted only on Other things, a hidden page. Now a TODAY read that does not answer in 8 seconds (or fails) shows the
 * last TODAY this phone loaded, with one line saying when; with nothing kept it says "No connection." with RETRY.
 *
 *   1. With signal: TODAY loads and is kept on the phone (localStorage, per person).
 *   2. A connection that HANGS (every /api request held, never answered), page reloaded: the app still opens, and TODAY
 *      shows the same paths as before, under "Offline. Showing Today as loaded at h:mm AM/PM." with TRY AGAIN. Never
 *      "Loading…". 390 and 320 wide: nothing scrolls sideways.
 *   3. NO CONNECTION AT ALL and nothing kept (every /api request fails), page reloaded: "No connection. Reconnect to load
 *      Today." with RETRY, at once. ORDERS says the same.
 *   4. Signal back, RETRY: the real TODAY, no offline line, and it is kept again.
 *
 * Nothing is written to the database but this phone's own enrolment.
 *
 *   node tests/browser/operator-offline.browser.mjs        (API=http://127.0.0.1:8797 for another port)
 */
import { readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const SIDEWAYS = `(function(){ var vw = document.documentElement.clientWidth; return document.documentElement.scrollWidth > vw + 1; })()`;
const LEAD_TEXT = `(document.getElementById('todayLead') || {}).innerText || ''`;
const KEPT = `(function(){ try { return localStorage.getItem('hsfOperatorOffline_v1:OPERATOR:today') ? 1 : 0; } catch (e) { return 0; } })()`;

/* THE NETWORK, BY HAND: 'pass' (signal), 'hang' (held for ever) or 'fail' (no connection). Only /api is touched. */
let mode = 'pass';
const held = [];
await chrome.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/*' }] });
chrome.on('Fetch.requestPaused', (p) => {
  if (mode === 'hang') { held.push(p.requestId); return; }
  if (mode === 'fail') { chrome.send('Fetch.failRequest', { requestId: p.requestId, errorReason: 'InternetDisconnected' }).catch(() => {}); return; }
  chrome.send('Fetch.continueRequest', { requestId: p.requestId }).catch(() => {});
});
const failHeld = async () => { for (const id of held.splice(0)) await chrome.send('Fetch.failRequest', { requestId: id, errorReason: 'InternetDisconnected' }).catch(() => {}); };

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      var s=document.getElementById('identitySel'); if(s) s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Offline ' + Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));
  ok('  and is Operator 5.0H.182.0', /OPERATOR_BUILD = 'Operator 5\.0H\.182\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));

  console.log('\n== 1. with signal: TODAY loads and is kept ==');
  await click('.tab[data-screen="today"]');
  ok('TODAY paints its paths', await waitFor(`document.getElementById('todayBlocks') && document.getElementById('todayBlocks').hasAttribute('data-paths') &&
    !/Loading/.test(document.getElementById('todayBlocks').innerText) && document.getElementById('todayBlocks').innerText.trim()`, 40000));
  ok('  and it is kept on the phone, for Lyle', await waitFor(KEPT, 15000));
  await wait(2500);   /* the paths' own lists answer too, and are kept */
  const before = await js(`document.getElementById('todayBlocks').getAttribute('data-paths')`);
  const beforeText = await js(`document.getElementById('todayBlocks').innerText.replace(/\\s+/g, ' ').trim()`);
  ok('  no offline line with signal', !(await js(`!!document.querySelector('[data-offline-line]')`)));

  console.log('\n== 2. a connection that hangs: the kept TODAY, and when it was loaded ==');
  mode = 'hang';
  const t0 = Date.now();
  await chrome.goto(API + '/operator/');
  ok('the app opens even though HSF never answers', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  ok('TODAY shows the kept copy with the offline line', await waitFor(`document.querySelector('#todayOffline [data-offline-line="today"]')`, 30000));
  const secs = Math.round((Date.now() - t0) / 1000);
  ok('  within about 8 + 8 seconds, not for ever (' + secs + ' s)', secs <= 25, secs);
  const line = await js(`document.querySelector('[data-offline-line="today"]').innerText.replace(/\\s+/g, ' ').trim()`);
  ok('  the line: "Offline. Showing Today as loaded at h:mm AM/PM."', /^Offline\. Showing Today as loaded at \d{1,2}:\d{2} [AP]M\. Tap TRY AGAIN when you have signal\./.test(line), line);
  ok('  with TRY AGAIN', await js(`!!document.querySelector('[data-offline-line="today"] [data-act="offline-retry"]')`));
  ok('  the same paths as with signal', await waitFor(`document.getElementById('todayBlocks').getAttribute('data-paths') === ${JSON.stringify(before)} &&
    document.getElementById('todayBlocks').innerText.replace(/\\s+/g, ' ').trim() === ${JSON.stringify(beforeText)}`, 15000),
    { before: beforeText, now: await js(`document.getElementById('todayBlocks').innerText.replace(/\\s+/g, ' ').trim()`) });
  ok('  and no "Loading…" on TODAY', !/Loading/.test(await js(LEAD_TEXT)), await js(LEAD_TEXT));
  ok('  390 wide: nothing scrolls sideways', !(await js(SIDEWAYS)));
  await chrome.screenshot('operator-offline-01-kept-today-390');
  await chrome.setViewport(320, 640);
  await wait(400);
  ok('  320 wide: nothing scrolls sideways', !(await js(SIDEWAYS)));
  await chrome.setViewport(390, 844);
  await failHeld();

  console.log('\n== 3. no connection and nothing kept: "No connection." with RETRY ==');
  await js(`(function(){ for (var i = localStorage.length - 1; i >= 0; i--) { var k = localStorage.key(i);
    if (k && k.indexOf('hsfOperatorOffline_v1:') === 0) localStorage.removeItem(k); } return 1; })()`);
  mode = 'fail';
  const t1 = Date.now();
  await chrome.goto(API + '/operator/');
  ok('the app opens', await waitFor(`!document.getElementById('tabs').hidden`, 20000));
  ok('TODAY says "No connection."', await waitFor(`document.querySelector('#todayBlocks [data-offline-none]')`, 20000));
  ok('  at once, not after a wait (' + Math.round((Date.now() - t1) / 1000) + ' s)', Date.now() - t1 < 8000, Date.now() - t1);
  /* textContent: the card heading is drawn in capitals by the stylesheet; the words are what is checked. */
  const none = await js(`document.querySelector('#todayBlocks [data-offline-none]').textContent.replace(/\\s+/g, ' ').trim()`);
  ok('  "No connection. Reconnect to load Today." and RETRY', /^No connection\.\s*Reconnect to load Today\.\s*RETRY$/.test(none), none);
  ok('  and no "Loading…" on TODAY', !/Loading/.test(await js(LEAD_TEXT)), await js(LEAD_TEXT));
  ok('  no offline line (nothing kept to show)', !(await js(`!!document.querySelector('[data-offline-line]')`)));
  await chrome.screenshot('operator-offline-02-no-connection-390');
  await click('.tab[data-screen="orders"]');
  ok('ORDERS says "No connection." too, not "Loading…"', await waitFor(`document.querySelector('#orderList [data-offline-none]')`, 20000),
    await js(`(document.getElementById('orderList') || {}).innerText`));
  await click('.tab[data-screen="today"]');
  await waitFor(`document.querySelector('#todayBlocks [data-offline-none]')`, 20000);

  console.log('\n== 4. signal back: RETRY brings the real TODAY ==');
  mode = 'pass';
  ok('RETRY is there', await click('#todayBlocks [data-act="offline-retry"]'));
  ok('TODAY loads again, the same paths', await waitFor(`!document.querySelector('[data-offline-none]') &&
    document.getElementById('todayBlocks').getAttribute('data-paths') === ${JSON.stringify(before)}`, 30000));
  ok('  with no offline line', !(await js(`!!document.querySelector('[data-offline-line]')`)));
  ok('  and it is kept again', await waitFor(KEPT, 15000));
} finally {
  await chrome.send('Fetch.disable').catch(() => {});
  chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
