/* DP1 (2026-09-30) — AN UNPAIRED PHONE WITH NO SIGNAL WAITS QUIETLY, AND PAIRS AT ONCE WHEN SIGNAL COMES.
 *
 * WHAT WAS WRONG, measured on production (fbdbb52): an unpaired phone with no signal asked
 * GET /api/driver/pair-request?names=1 about 1,355 times in four seconds (3,000+ in ten seconds on
 * this machine; 5,546 in three seconds against production with the API blocked). The failure
 * re-rendered the setup screen, and the render asked again, with no backoff at all.
 *
 * THIS SUITE HOLDS:
 *   17. with no signal, ten seconds of an idle unpaired phone costs at most one request (none, when
 *       the phone knows it is offline); with a network that lies (online, every call failing) the
 *       phone backs off to a handful;
 *   18. when the network returns, the name list is there within a couple of seconds, without a tap;
 *   19. nothing claims more than is true while offline: no "pairing", no route, no READY — it says
 *       there is no signal and that the list loads by itself.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/dp1-pairing-offline.browser.mjs */
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const chrome = await Chrome.launch('tests/browser/artifacts');
const reqs = [];
chrome.ws.addEventListener('message', (ev) => {
  let m; try { m = JSON.parse(ev.data); } catch { return; }
  if (m.method === 'Network.requestWillBeSent') reqs.push({ t: Date.now(), url: m.params.request.url });
});
const pairAsks = (since) => reqs.filter((q) => q.t >= since && /\/api\/driver\/pair-request/.test(q.url)).length;
/* The shared panel and the first screen together (driver-redesign-1 draws the names in #main). */
const panel = () => chrome.eval(`((document.getElementById('sharedPanel')||{}).innerText || '') + ' ' + ((document.getElementById('main')||{}).innerText || '')`);
const setNet = (offline) => chrome.send('Network.emulateNetworkConditions', { offline, latency: offline ? 0 : 40,
  downloadThroughput: offline ? 0 : 1500000, uploadThroughput: offline ? 0 : 750000 });

try {
  await chrome.send('Network.enable', {});
  await chrome.setViewport(390, 844);
  /* A fresh, unpaired install, online once so the app is on the phone. */
  await chrome.goto(API + '/');
  await chrome.eval(`(async function(){ try { localStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){}
    return 1; })()`);
  await chrome.goto(API + '/'); await wait(2000);
  await chrome.eval(`(async function(){ await navigator.serviceWorker.ready; return 1; })()`);
  await chrome.goto(API + '/'); await wait(2000);
  /* driver-redesign-1 (design D1): the names are buttons on the first screen. */
  ok('online, the unpaired phone shows the name list', /WHO ARE YOU/i.test(await panel()) &&
     (await chrome.eval(`document.querySelectorAll('[data-act="shared-pick-name"]').length > 0`)), (await panel()).slice(0, 200));

  console.log('\n== 17. no signal: an idle unpaired phone is quiet ==');
  await setNet(true);
  await chrome.send('Page.navigate', { url: API + '/' });
  await wait(1500);
  const t0 = Date.now();
  await wait(10000);
  const offlineAsks = pairAsks(t0);
  ok('ten seconds offline cost at most one name-list request (was 3,000+)', offlineAsks <= 1, offlineAsks);
  const off = await panel();

  console.log('\n== 19. and it says only what is true ==');
  ok('it says there is no signal', /No signal/.test(off), off.slice(0, 300));
  ok('  and that the list comes by itself', /load by themselves when this phone has signal/.test(off), off.slice(0, 400));
  ok('  and does not pretend to be loading it', !/Loading the names|Loading the driver list/.test(off), off.slice(0, 400));
  ok('  nor to be pairing, nor to be ready', !/Pairing this phone|\bREADY\b|ROUTE DOWNLOADED/.test(off), off.slice(0, 400));
  eq('  and nothing is paired', await chrome.eval(`!!localStorage.getItem('hsfDriverDeviceToken_v1')`), false);
  await chrome.screenshot('dp1-unpaired-offline-390');

  console.log('\n== 18. signal comes back: the list, straight away, no tap ==');
  const r0 = Date.now();
  await setNet(false);
  let back = null;
  for (let i = 0; i < 100; i++) {
    if (await chrome.eval(`document.querySelectorAll('[data-act="shared-pick-name"]').length > 1`)) { back = Date.now() - r0; break; }
    await wait(50);
  }
  ok('the name list is on screen within two seconds of the network returning', back !== null && back < 2000, back);
  ok('  and the no-signal note is gone', !/No signal/.test(await panel()), (await panel()).slice(0, 200));

  console.log('\n== 17b. a network that says online and fails every call: backoff, not a loop ==');
  await chrome.send('Network.setBlockedURLs', { urls: ['*/api/*'] });
  await chrome.send('Page.navigate', { url: API + '/' });
  const b0 = Date.now();
  await wait(10000);
  const blockedAsks = pairAsks(b0);
  ok('ten seconds of failing calls cost at most four requests (was 3,000+)', blockedAsks >= 1 && blockedAsks <= 4, blockedAsks);
  await chrome.send('Network.setBlockedURLs', { urls: [] });
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.send('Network.setBlockedURLs', { urls: [] }); await setNet(false); } catch { /* gone */ }
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
