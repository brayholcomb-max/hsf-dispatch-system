/* WHO'S USING THIS PHONE? IN A REAL BROWSER (owner-review-train-3, Operator 5.0H.117).
 *
 * Owner decision 2026-10-08: "I select my name, and then I'm in." The first screen of an Operator phone
 * is two big buttons, BRAY and LYLE. One tap enrols the phone as that identity and it STAYS signed in:
 * no owner secret, no PIN, no auto-lock; a reload opens straight in; SIGN OUT OF THIS PHONE in MORE
 * puts the screen back. The server switch is HSF_OPERATOR_NAME_ENROLL (unset = ON); the local test
 * server runs it OFF for the older suites, so this suite asks for ON per page with
 * X-HSF-Test-Name-Enroll. Held: tap BRAY -> Bray's TODAY, tap LYLE -> Lyle's, no PIN screen after a
 * reload, sign out works, a revoked phone falls back to the name screen, an old PIN phone opens
 * without its PIN whatever the switch says (operator-no-pin-1, 5.0H.134: there is no PIN any more),
 * OFF shows the old card (with no PIN field). One primary action (none here:
 * two equal names), rem units, no em dash, nothing sideways at 390 / 320 / 320 at 200% text.
 *
 *   node scripts/run-targeted.mjs browser/operator-name-enroll */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN - no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const ON = { 'X-HSF-Test-Name-Enroll': 'ON' };
const OFF = { 'X-HSF-Test-Name-Enroll': 'OFF' };
const KEY = 'hsfOperatorDevice_v1';

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN - no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 15000) { const t0 = Date.now(); while (Date.now() - t0 < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(200); } return false; }
const headers = (h) => chrome.send('Network.setExtraHTTPHeaders', { headers: h });
const device = async () => js(`(function(){ try { return JSON.parse(localStorage.getItem('${KEY}') || 'null'); } catch (e) { return null; } })()`);
const fresh = async (h) => {
  await headers(h);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} return 1; })()`);
  await chrome.goto(API + '/operator/');
};
const visible = (id) => js(`(function(){ var e = document.getElementById(${JSON.stringify(id)}); if (!e || e.hidden) return false; var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`);
const today = () => js(`fetch('/api/operator/today', { headers: { Authorization: 'Bearer ' + JSON.parse(localStorage.getItem('${KEY}')).token }, cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { return { who: d.viewer_identity, area: d.viewer_area_owner }; })`);
const geometry = () => js(`(function(){
  var de = document.documentElement, w = de.clientWidth;
  var tooWide = [].slice.call(document.querySelectorAll('#authShell *')).filter(function (n) { var r = n.getBoundingClientRect(); return r.width > 0 && (r.right > w + 1 || r.left < -1); }).length;
  var small = [].slice.call(document.querySelectorAll('#nameCard .namepick-btn')).filter(function (b) { return b.getBoundingClientRect().height < 44; }).length;
  var clipped = [].slice.call(document.querySelectorAll('#nameCard *')).filter(function (n) { return n.scrollWidth > n.clientWidth + 1 && n.clientWidth > 0 && getComputedStyle(n).overflow !== 'visible'; }).length;
  var lefts = [].slice.call(document.querySelectorAll('#nameCard .namepick-btn')).map(function (b) { return Math.round(b.getBoundingClientRect().left); });
  var aligned = lefts.every(function (l) { return l === lefts[0]; });
  return { sideways: de.scrollWidth > w + 1, tooWide: tooWide, small: small, clipped: clipped, aligned: aligned, w: w };
})()`);

try {
  await chrome.send('Network.enable', {});
  await chrome.setViewport(390, 844);

  /* ============================================================ the first screen */
  console.log('\n== the first screen of a new phone: Who\'s using this phone? ==');
  await fresh(ON);
  ok('the name card appears', await waitFor(`!document.getElementById('nameCard').hidden`));
  eq('  the owner-secret card is not shown', await visible('enrollCard'), false);
  eq('  and neither is a PIN box', await visible('pinCard'), false);
  const card = await js(`(function(){ var c = document.getElementById('nameCard'); return { h: c.querySelector('h2').textContent, btns: [].map.call(c.querySelectorAll('button'), function (b) { return b.textContent.trim(); }),
    primaries: document.querySelectorAll('#authShell .btn--primary:not([hidden])').length, text: c.innerText, secret: !!c.querySelector('input') }; })()`);
  eq('it asks "Who’s using this phone?"', card.h.replace(/’/g, "'"), "Who's using this phone?");
  eq('  with two big buttons, BRAY and LYLE', card.btns, ['BRAY', 'LYLE']);
  eq('  and nothing to type', card.secret, false);
  ok('  no em dash on the screen', !/—/.test(card.text), card.text);
  eq('  no visible primary button (two equal names)', await js(`[].filter.call(document.querySelectorAll('#nameCard .btn--primary'), function (b) { return b.offsetParent; }).length`), 0);
  const g390 = await geometry();
  ok('390: nothing sideways, buttons thumb sized', g390.aligned && !g390.sideways && g390.tooWide === 0 && g390.small === 0 && g390.clipped === 0, g390);
  await chrome.screenshot('name-enroll-390');
  await chrome.setViewport(320, 640);
  const g320 = await geometry();
  ok('320: nothing sideways, buttons thumb sized', g320.aligned && !g320.sideways && g320.tooWide === 0 && g320.small === 0 && g320.clipped === 0, g320);
  await chrome.screenshot('name-enroll-320');
  await js(`document.documentElement.style.fontSize = '32px'; 1`);
  await wait(300);
  const g200 = await geometry();
  ok('320 at 200% text: nothing sideways, nothing clipped', g200.aligned && !g200.sideways && g200.tooWide === 0 && g200.small === 0 && g200.clipped === 0, g200);
  await chrome.screenshot('name-enroll-320-200');
  await js(`document.documentElement.style.fontSize = ''; 1`);
  await chrome.setViewport(390, 844);

  /* ============================================================ tap BRAY */
  console.log('\n== tap BRAY: this phone is Bray, and TODAY is his ==');
  await js(`document.querySelector('[data-name-enroll="BRAY"]').click(); 1`);
  ok('the app opens', await waitFor(`!document.getElementById('tabs').hidden`, 20000));
  eq('  as Bray Holcomb', await js(`document.getElementById('barIdentity').textContent`), 'Bray Holcomb');
  const d1 = await device();
  ok('  the phone stored a device marked open, with no PIN', !!d1 && /^hsfo_/.test(d1.token) && d1.open === true && !('pinHash' in d1) && d1.identity === 'BRAY', d1 && Object.keys(d1));
  const t1 = await today();
  eq('  TODAY is Bray\'s (financial back office)', [t1.who, /FINANCIAL_BACK_OFFICE/.test(t1.area)], ['BRAY', true]);
  ok('  and the TODAY screen is drawn', await waitFor(`document.getElementById('main').innerText.length > 20`, 15000));
  /* walkthrough 2026-10-22, finding 11: the name card stayed drawn above TODAY until the app was reopened. */
  eq('  the "Who\'s using this phone?" card is gone right after the tap, with no reload', await visible('nameCard'), false);
  await chrome.screenshot('opfix-11-first-sign-in-390');
  eq('the header LOCK button is gone (nothing to lock)', await visible('lockBtn'), false);
  await chrome.screenshot('name-enroll-bray-today-390');

  console.log('\n== no PIN screen after a reload ==');
  for (let i = 1; i <= 2; i++) {
    await chrome.goto(API + '/operator/');
    ok('reload ' + i + ': straight into the app', await waitFor(`!document.getElementById('tabs').hidden`, 20000));
    eq('  no PIN card', await visible('pinCard'), false);
    eq('  still Bray', await js(`document.getElementById('barIdentity').textContent`), 'Bray Holcomb');
  }
  /* A phone left alone does not lock itself: no timer, no visibility lock. */
  await js(`document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('blur')); 1`);
  await wait(1500);
  eq('hidden then shown again: still open', await js(`!document.getElementById('tabs').hidden && document.body.getAttribute('data-locked')`), '0');
  const hasAuto = await js(`(function(){ return /setTimeout\\([^)]*lock|idleLock|autoLock/i.test(document.scripts[document.scripts.length - 1].textContent || ''); })()`);
  eq('  and the page carries no lock timer', hasAuto, false);

  /* ============================================================ sign out */
  console.log('\n== SIGN OUT OF THIS PHONE (MORE) ==');
  await js(`document.getElementById('moreBtn').click(); 1`);
  await waitFor(`document.querySelector('[data-act="more-open"][data-id="devices"]')`, 10000);
  await js(`document.querySelector('[data-act="more-open"][data-id="devices"]').click(); 1`);
  ok('the devices screen offers SIGN OUT OF THIS PHONE', await waitFor(`document.querySelector('[data-act="sign-out-phone"]')`, 10000));
  eq('  and not LOCK NOW or a PIN reset', await js(`!!document.querySelector('[data-act="lock-now"]')`), false);
  const braySignedOutToken = d1.token;
  await js(`document.querySelector('[data-act="sign-out-phone"]').click(); 1`);
  ok('one confirm', await waitFor(`document.querySelector('.float-panel [data-yes]')`, 10000));
  await js(`document.querySelector('.float-panel [data-yes]').click(); 1`);
  ok('it returns to Who’s using this phone?', await waitFor(`!document.getElementById('nameCard').hidden`, 20000));
  eq('  the phone forgot itself', await device(), null);
  const dead = await js(`fetch('/api/operator/enroll', { headers: { Authorization: 'Bearer ${braySignedOutToken}' } }).then(function (r) { return r.status; })`);
  eq('  and the server revoked that phone’s token', dead, 401);

  /* ============================================================ tap LYLE */
  console.log('\n== tap LYLE: this phone is Lyle, and TODAY is his ==');
  await js(`document.querySelector('[data-name-enroll="OPERATOR"]').click(); 1`);
  ok('the app opens', await waitFor(`!document.getElementById('tabs').hidden`, 20000));
  eq('  as Lyle Ashcroft', await js(`document.getElementById('barIdentity').textContent`), 'Lyle Ashcroft');
  const d2 = await device();
  ok('  stored open, no PIN, identity OPERATOR', !!d2 && d2.open === true && !('pinHash' in d2) && d2.identity === 'OPERATOR', d2 && Object.keys(d2));
  const t2 = await today();
  eq('  TODAY is Lyle\'s (operations), not Bray\'s', [t2.who, /OPERATIONS/.test(t2.area), /FINANCIAL/.test(t2.area)], ['OPERATOR', true, false]);
  await chrome.goto(API + '/operator/');
  ok('a reload opens straight in', await waitFor(`!document.getElementById('tabs').hidden`, 20000) && !(await visible('pinCard')));
  eq('  still Lyle', await js(`document.getElementById('barIdentity').textContent`), 'Lyle Ashcroft');

  /* ============================================================ revoked */
  console.log('\n== a phone the owner revoked falls back to the name screen ==');
  const list = await fetch(API + '/api/operator/enroll', { headers: { Authorization: 'Bearer ' + ADMIN } }).then((r) => r.json());
  const mineRow = list.devices.find((x) => x.active && x.identity === 'OPERATOR' && x.id === d2.deviceId);
  ok('Lyle’s phone is in the owner’s device list', !!mineRow, null);
  await fetch(API + '/api/operator/enroll?id=' + encodeURIComponent(d2.deviceId), { method: 'DELETE', headers: { Authorization: 'Bearer ' + ADMIN } });
  await chrome.goto(API + '/operator/');
  ok('after revoke the phone shows the name screen again', await waitFor(`!document.getElementById('nameCard').hidden`, 20000));
  eq('  and forgot the dead token', await device(), null);

  /* ============================================================ old PIN phone */
  console.log('\n== a phone enrolled the old way (owner secret + PIN) ==');
  const old = await fetch(API + '/api/operator/enroll', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ admin_secret: ADMIN, identity: 'BRAY', label: 'old PIN phone' }) }).then((r) => r.json());
  ok('the owner-secret endpoint still enrols', /^hsfo_/.test(String(old.device_token)), null);
  const record = JSON.stringify({ token: old.device_token, identity: 'BRAY', pinHash: 'x'.repeat(64), label: 'old' });
  const putOld = async () => js(`(function(){ localStorage.setItem('${KEY}', ${JSON.stringify(record)}); return 1; })()`);
  /* operator-no-pin-1: the switch no longer decides anything for an enrolled phone. OFF first, the case
     that used to show the PIN card. */
  await headers(OFF); await chrome.goto(API + '/operator/'); await putOld(); await chrome.goto(API + '/operator/');
  ok('with the switch OFF it opens without a PIN', await waitFor(`!document.getElementById('tabs').hidden`, 20000));
  eq('  there is no PIN card at all', await js(`!!document.getElementById('pinCard')`), false);
  await wait(600);
  const migrated = await device();
  ok('  migrated in place: same token, PIN hash dropped, marked open, its own id learned',
    !!migrated && migrated.token === old.device_token && migrated.open === true && !('pinHash' in migrated) && migrated.deviceId === old.device_id,
    migrated && Object.keys(migrated));
  await headers(ON); await putOld(); await chrome.goto(API + '/operator/');
  ok('with the switch ON it opens without a PIN too', await waitFor(`!document.getElementById('tabs').hidden`, 20000));
  eq('  and remembers it is open', (await device()).open, true);
  eq('  no PIN card was needed', await visible('pinCard'), false);
  /* SIGN OUT on a migrated phone revokes its server row (it learned its id), not just the local copy. The app may
     reopen on the remembered devices screen, and MORE toggles, so go there only if it is not already showing. */
  if (!(await js(`!!document.querySelector('[data-act="sign-out-phone"]')`))) {
    await js(`document.getElementById('moreBtn').click(); 1`);
    if (!(await waitFor(`document.querySelector('[data-act="more-open"][data-id="devices"]')`, 5000))) await js(`document.getElementById('moreBtn').click(); 1`);
    await waitFor(`document.querySelector('[data-act="more-open"][data-id="devices"]')`, 10000);
    await js(`(function(){ var b = document.querySelector('[data-act="more-open"][data-id="devices"]'); if (b) b.click(); return 1; })()`);
  }
  ok('the migrated phone offers SIGN OUT OF THIS PHONE', await waitFor(`document.querySelector('[data-act="sign-out-phone"]')`, 10000));
  await js(`document.querySelector('[data-act="sign-out-phone"]').click(); 1`);
  await waitFor(`document.querySelector('.float-panel [data-yes]')`, 10000);
  await js(`document.querySelector('.float-panel [data-yes]').click(); 1`);
  ok('  it returns to the sign-in screen', await waitFor(`!document.getElementById('nameCard').hidden`, 20000));
  eq('  and the server revoked the old phone\u2019s token', await js(`fetch('/api/operator/enroll', { headers: { Authorization: 'Bearer ${old.device_token}' } }).then(function (r) { return r.status; })`), 401);

  /* ============================================================ OFF */
  console.log('\n== OFF: the old enrolment card, as before ==');
  await fresh(OFF);
  ok('the owner-secret card shows', await waitFor(`!document.getElementById('enrollCard').hidden`, 15000));
  eq('  and the name card does not', await visible('nameCard'), false);
  eq('  and it asks for no PIN', await js(`!document.getElementById('newPin') && !/PIN/.test(document.getElementById('enrollCard').innerText)`), true);
  eq('  a tap cannot enrol (the endpoint answers as unknown)', await js(`fetch('/api/operator/name-enroll', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ identity: 'BRAY' }) }).then(function (r) { return r.status; })`), 404);

  /* ============================================================ the stylesheet */
  console.log('\n== the name screen is rem, with no px font ==');
  const css = await js(`fetch('/operator/operator.css').then(function (r) { return r.text(); })`);
  const block = String(css).slice(String(css).indexOf("WHO'S USING THIS PHONE?"));
  ok('its rules use no px', block.length > 50 && !/\dpx/.test(block), block.slice(0, 200));
} catch (err) {
  failures++;
  console.log('FAIL the suite threw  ' + (err && err.message) + '\n' + (err && err.stack || '').split('\n').slice(0, 4).join('\n'));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
