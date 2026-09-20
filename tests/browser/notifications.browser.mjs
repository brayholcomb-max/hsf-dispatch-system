/* P4 — THE NOTIFICATIONS SCREEN TELLS THE TRUTH ABOUT ITSELF (2026-09-20).
 *
 * The owner tried to turn notifications on and nothing ever arrived. The screen he was looking at
 * decided everything from `Notification.permission`: granted printed NOTIFICATIONS ARE ON FOR
 * THIS PHONE, and — because the ENABLE button only rendered when permission was NOT granted —
 * offered him no way to try again. Production meanwhile held zero subscriptions, so nothing could
 * possibly arrive. A dead end that reported success.
 *
 * What this proves, in a real browser, at the widths a phone actually is:
 *
 *   permission granted is NOT enough to claim alerts are set up
 *   every link in the chain is named, including the ones HSF cannot see
 *   there is always a way forward — the button does not disappear when it is most needed
 *   nothing on the screen exposes an endpoint or a key
 *
 *   node tests/browser/notifications.browser.mjs
 */
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='NTF '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* THE MUTATION THE OWNER'S BUG WAS. Permission is forced to 'granted' while this browser has no
   push subscription and the server has no record — exactly his state. The screen must not claim
   alerts are set up, and must still offer a way forward. */
await js(`(function(){
  try { Object.defineProperty(Notification, 'permission', { get: function(){ return 'granted'; }, configurable: true }); } catch(e) {}
  return Notification.permission; })()`);

/* MORE is a header button, not a tab. */
await js(`(function(){var b=document.getElementById('moreBtn');if(b)b.click();return 1;})()`);
ok('the MORE menu opens', await waitFor(`document.querySelector('[data-act="more-open"][data-id="notifs"]')`, 20000));
await js(`(function(){var b=document.querySelector('[data-act="more-open"][data-id="notifs"]');if(b)b.click();return 1;})()`);
ok('the notifications screen opens', await waitFor(`document.getElementById('notifChain')`, 20000));
await wait(2500);

const text = () => js(`(document.getElementById('notifChain')||{}).innerText||''`);
{
  const t = await text();
  ok('with permission granted but nothing registered, it does NOT claim alerts are set up',
     !/ALERTS ARE SET UP/i.test(t), t.slice(0, 300));
  ok('  it says plainly that this phone is not set up', /NOT SET UP/i.test(t), t.slice(0, 200));
  ok('  and names the links it checked, including HSF’s own record',
     /record/i.test(t) && /subscription/i.test(t), t.slice(0, 400));
  ok('  there is still a way forward — the button does not vanish when it is most needed',
     await js(`!!document.getElementById('notifOn')`));
  ok('  and nothing on screen leaks an endpoint or a key',
     !/push\.example|p256dh|BKe2ky/i.test(t), t.slice(0, 200));
}

for (const w of [320, 375, 390, 430]) {
  await chrome.setViewport(w, 844); await wait(400);
  const L = await js(`(function(){var c=document.getElementById('notifChain');var r=c.getBoundingClientRect();
    return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth,right:r.right};})()`);
  ok(w + 'px: fits with no horizontal scroll', L.sw <= L.vw + 1 && L.right <= L.vw + 1, L);
  await js(`document.getElementById('notifChain').scrollIntoView({block:'center'})`);
  await chrome.screenshot('notifications-' + w);
}

await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='32px'`); await wait(600);
{
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('200% text: still fits', L.sw <= L.vw + 1, L);
  await js(`document.getElementById('notifChain').scrollIntoView({block:'center'})`);
  await chrome.screenshot('notifications-390-200');
}
await js(`document.documentElement.style.fontSize=''`); await wait(300);

/* One primary action, not a row of competing red buttons. */
{
  const primaries = await js(`document.querySelectorAll('#notifChain .btn--primary').length`);
  ok('exactly one primary action on the screen', primaries === 1, primaries);
}

/* BLOCKED IS SAID AS BLOCKED. */
await js(`(function(){
  try { Object.defineProperty(Notification, 'permission', { get: function(){ return 'denied'; }, configurable: true }); } catch(e) {}
  return 1; })()`);
/* Back out to the MORE list, then in again, so the screen re-renders from the new permission.
   `more-back` is the app's own way back; the header MORE button toggles to TODAY from here. */
await js(`(function(){var b=document.querySelector('[data-act="more-back"]');
  if(b){b.click();return 'back';} var m=document.getElementById('moreBtn'); if(m)m.click(); return 'more';})()`);
await waitFor(`document.querySelector('[data-act="more-open"][data-id="notifs"]')`, 15000);
await js(`(function(){var b=document.querySelector('[data-act="more-open"][data-id="notifs"]');if(b)b.click();return 1;})()`);
await waitFor(`document.getElementById('notifChain')`, 15000);
await wait(1500);
{
  const t = await text();
  ok('a blocked phone is told it is blocked, not that alerts are on',
     /blocked/i.test(t) && !/ALERTS ARE SET UP/i.test(t), t.slice(0, 300));
  ok('  and is told where to unblock it', /settings/i.test(t), t.slice(0, 300));
  /* No button renders when a phone has blocked notifications, so nothing may tell him to press
     one. Found by reading the screenshot; pinned here so it cannot come back. */
  ok('  and is never told to press a button that is not there',
     !/button below/i.test(t), t.slice(0, 400));
  ok('  with no primary action offered, because none would work',
     (await js(`document.querySelectorAll('#notifChain .btn--primary').length`)) === 0);
  await chrome.screenshot('notifications-blocked-390');
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
