/* ALERTS ON THE DRIVER'S PHONE, AS HE SEES THEM (driver-push-1, Driver 4.22.0 / v82, owner 2026-10-17).
 *
 * Owner: "make sure the app can send notifications to the drivers. Make it easy for them." On the real Driver app in
 * a real browser, against the dev server, at 390 px:
 *   1. AN iPHONE IN A SAFARI TAB cannot get web alerts at all, so Home shows the three plain steps (Share, Add to
 *      Home Screen, open HSF from the Home Screen) and no button that could not work.
 *   2. THE SAME iPHONE FROM THE HOME SCREEN shows ONE big TURN ON ALERTS button. One tap: the phone's Allow prompt
 *      (stubbed here as a person tapping Allow), a subscription, and HSF has it for THIS driver.
 *   3. ONCE ON, HOME SAYS NOTHING about alerts (status only when wrong). Settings says they are on and has Send me a
 *      test alert, which reaches this phone's push service (this suite runs one) when the server can sign.
 *   4. A DAY APPROVED FOR HIM buzzes his phone (when the server can sign), and the lock-screen question
 *      (/api/driver/push-latest) is answered with his own route, never a customer.
 *   5. A phone that said no sees where to turn alerts back on.
 * Screenshots: driver-alerts-steps-390, driver-alerts-button-390, driver-alerts-settings-390.
 *
 * driver-redesign-1 (Driver 4.23.0, owner-approved design 2026-10-18): Home has no cards. "Turn on alerts" is a
 * quiet button above the one red button, only while alerts are off and he can turn them on; the Home Screen steps
 * and the blocked words live on Help (Turn on alerts -> This phone), where a driver looks for a setting.
 *
 *   node tests/browser/driver-alerts.browser.mjs */
import { createServer } from 'node:http';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { TICK_GEAR_JS } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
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

/* THE STUB PUSH SERVICE: records every POST the server makes to this phone's endpoint. */
const hits = [];
const pushSvc = createServer((req, res) => { hits.push({ path: req.url, auth: String(req.headers.authorization || '') }); req.resume(); res.statusCode = 201; res.end(); });
await new Promise((r) => pushSvc.listen(0, '127.0.0.1', r));
const RUN = String(Date.now()).slice(-6);
const ENDPOINT = 'http://127.0.0.1:' + pushSvc.address().port + '/push/driver-' + RUN;

const rules = (await api('/api/operator/notify-rules')).data;
const hasKey = !!(rules && rules.sending && rules.sending.pages_signing_key);
console.log('   server signing key: ' + (hasKey ? 'PRESENT (delivery path)' : 'ABSENT (screen path only)'));
const quietBefore = rules && rules.rules && rules.rules.quiet;
await api('/api/operator/notify-rules', { body: { quiet: { on: false } } });

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { pushSvc.close(); console.log('\nNOT RUN — Chrome did not start'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
const mainText = () => js(`(document.getElementById('main') || document.body).innerText`);
async function waitFor(cond, ms = 20000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const refresh = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.alertsRefresh()).then(function(){ HSFApp.render(); return 1; }, function(){ return 0; }); })()`); await wait(400); };

/* A PHONE: an iPhone user agent, Home Screen or not (zz_standalone), and a permission that starts unasked and becomes
   granted (or denied, zz_deny) when the app asks, as a person tapping Allow (or Don't Allow) would. */
await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `(function(){
  var EP = ${J(ENDPOINT)};
  var ls = function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } };
  try { Object.defineProperty(navigator, 'userAgent', { get: function(){ return 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1'; }, configurable: true }); } catch (e) {}
  try { Object.defineProperty(navigator, 'standalone', { get: function(){ return ls('zz_standalone') === '1'; }, configurable: true }); } catch (e) {}
  try { Object.defineProperty(Notification, 'permission', { get: function(){ return ls('zz_perm') || 'default'; }, configurable: true }); } catch (e) {}
  Notification.requestPermission = function(){ var p = ls('zz_deny') === '1' ? 'denied' : 'granted'; try { localStorage.setItem('zz_perm', p); } catch (e) {} return Promise.resolve(p); };
  function fake(){ return { endpoint: EP, toJSON: function(){ return { endpoint: EP, keys: { p256dh: 'B' + 'x'.repeat(86), auth: 'zzauth' + 'y'.repeat(16) } }; },
    unsubscribe: function(){ try { localStorage.removeItem('zz_sub'); } catch (e) {} return Promise.resolve(true); } }; }
  if (window.PushManager) {
    PushManager.prototype.getSubscription = function(){ return Promise.resolve(ls('zz_sub') ? fake() : null); };
    PushManager.prototype.subscribe = function(){ try { localStorage.setItem('zz_sub', '1'); } catch (e) {} return Promise.resolve(fake()); };
  }
})();` });

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 11017, count: 1 });
  const tail = RUN.slice(-4);
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Alertdriver ' + tail, phone: '(555) 018-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  ok('a driver with a paired phone', !!(driverId && token), dv.data);

  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1000);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: 'ZZ Alertdriver', truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2000);
  await js(TICK_GEAR_JS);
  await js(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`);
  await refresh();

  console.log('\n== 1. an iPhone in a Safari tab: the three steps, on Help, no button ==');
  {
    eq('Home says nothing about alerts (a button that cannot work here is not offered)', await js(`!!document.querySelector('[data-alerts]') || /alerts/i.test(document.getElementById('actionbar').innerText)`), false);
    await js(`(function(){ location.hash = '#/help'; HSFApp.render(); return 1; })()`); await wait(400);
    ok('Help offers Turn on alerts, which says how on this phone', /Turn on alerts/.test(await mainText()) && /How to, on this phone/.test(await mainText()));
    await js(`(function(){ location.hash = '#/setup'; HSFApp.render(); return 1; })()`); await wait(500);
    const card = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('[data-alerts-settings]'); if (!c) return null;
      return { kind: c.getAttribute('data-alerts-settings'), steps: c.querySelectorAll('ol li').length, text: c.innerText, buttons: c.querySelectorAll('.btn').length }; })())`));
    eq('  the steps are there', card && card.kind, 'NEEDS_HOME_SCREEN');
    ok('  three plain steps: Share, Add to Home Screen, open HSF from the Home Screen', !!card && card.steps === 3 &&
      /Share/.test(card.text) && /Add to Home Screen/.test(card.text) && /from your Home Screen/.test(card.text), card);
    eq('  and no button that cannot work here', card && card.buttons, 0);
    ok('  no sideways scroll', !(await js(`document.documentElement.scrollWidth > window.innerWidth + 1`)));
    await chrome.screenshot('driver-alerts-steps-390');
    await js(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(300);
  }

  console.log('\n== 2. the same iPhone from the Home Screen: ONE big button ==');
  {
    await js(`localStorage.setItem('zz_standalone', '1')`);
    await refresh();
    const card = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('#actionbar [data-alerts]'); if (!c) return null;
      var b = c.querySelector('.btn'); return { kind: c.getAttribute('data-alerts'), buttons: c.querySelectorAll('.btn').length,
        label: b ? b.innerText.trim() : '', act: b ? b.getAttribute('data-act') : '', h: b ? b.getBoundingClientRect().height : 0, cls: b ? b.className : '' }; })())`));
    eq('Home shows Turn on alerts, one button', [card && card.kind, card && card.buttons], ['off', 1]);
    eq('  Turn on alerts', card && card.label, 'Turn on alerts');
    ok('  big enough to hit with a thumb (48px or more), quiet (not red)', !!card && card.h >= 48 && !/btn--primary/.test(card.cls), card);
    /* driver-walkthrough-fixes-1 (owner walkthrough 2026-10-22): with no route yet Home has no red button at all ("No
       route yet. It'll be here the night before." instead of a dead "Get today's route"), so Turn on alerts is one of
       the quiet choices in the bottom bar and never competes with a red one. */
    eq('  and Home has no red button while there is no route (never a dead one)', await js(`document.querySelectorAll('#main .btn--primary, #actionbar .btn--primary').length`), 0);
    ok('  Turn on alerts is a quiet choice in the bottom bar', await js(`!!document.querySelector('#actionbar [data-alerts] .rd-quiet')`));
    await chrome.screenshot('driver-alerts-button-390');
    await js(`document.querySelector('#actionbar [data-act="alerts-on"]').click()`);
    ok('one tap: alerts are on', await waitFor(`HSF.shared.alertsState().state === 'ON'`, 15000), await js(`JSON.stringify(HSF.shared.alertsState())`));
    const g = await api('/api/driver/push-subscription?endpoint=' + encodeURIComponent(ENDPOINT), { token });
    ok('  HSF has this phone, for this driver', g.status === 200 && g.data.this_phone.on === true, g.data);
  }

  console.log('\n== 3. on: Home says nothing; Settings has the test ==');
  {
    await js(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`); await wait(400);
    eq('Home has no alerts button once they are on', await js(`!!document.querySelector('[data-alerts]')`), false);
    ok('  and no alerts words at all', !/Turn on alerts|TURN ON ALERTS|Get HSF alerts/i.test(await mainText() + await js(`document.getElementById('actionbar').innerText`)));
    await js(`(function(){ location.hash = '#/setup'; HSFApp.render(); return 1; })()`); await wait(600);
    const s = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('[data-alerts-settings]'); if (!c) return null;
      return { state: c.getAttribute('data-alerts-settings'), text: c.innerText, test: !!c.querySelector('[data-act="alerts-test"]') }; })())`));
    ok('Settings: "Alerts are on for this phone" and Send me a test alert', !!s && s.state === 'ON' && /Alerts are on for this phone/.test(s.text) && s.test, s);
    await js(`document.querySelector('[data-alerts-settings]').scrollIntoView()`);
    await chrome.screenshot('driver-alerts-settings-390');
    const before = hits.length;
    await js(`document.querySelector('[data-act="alerts-test"]').click()`);
    await wait(2500);
    if (hasKey) {
      ok('  the test reached this phone\'s push service, signed', hits.slice(before).some((h) => h.path === '/push/driver-' + RUN && /^vapid t=/.test(h.auth)), hits.slice(before));
      const lock = await fetch(API + '/api/driver/push-latest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: J({ endpoint: ENDPOINT }) }).then((r) => r.json());
      eq('  and the lock screen says it is a test', lock.body, 'Test alert: this phone will get your HSF alerts.');
    } else {
      eq('  with no signing key nothing reaches the push service', hits.length, before);
    }
  }

  console.log('\n== 4. a day approved for him buzzes his phone, with his route and no customer ==');
  {
    await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Driver alerts fixture. Not a real measurement.' } });
    await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES', requested_start: '07:00' } });
    await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dal-' + RUN, customer_name: 'ZZ Alertcustomer ' + tail,
      phone: '(555) 0181-' + tail, address: '18 Invented Alert Ln, Cumming', service: 'STACKED', requested_date: DAY,
      payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
    const offered = await api('/api/operator/plan?date=' + DAY);
    const before = hits.length;
    const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
      server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
      idempotency_key: 'dal-' + RUN, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
    ok('the fixture day (' + DAY + ') is approved', sent.status === 200, sent.data && sent.data.error);
    await wait(3000);
    if (hasKey) {
      ok('  his phone was buzzed, without him opening the app', hits.slice(before).some((h) => h.path === '/push/driver-' + RUN), hits.slice(before));
      const lock = await fetch(API + '/api/driver/push-latest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: J({ endpoint: ENDPOINT }) }).then((r) => r.json());
      ok('  the lock screen: his route is ready, with a tap to see it', /^Your route for .+ is ready$/.test(lock.title || '') && /Tap to see it\.$/.test(lock.body || ''), lock);
      ok('  and no customer in it', !/Alertcustomer|Invented Alert|555/.test(J(lock)), lock);
    } else {
      eq('  with no signing key nothing reaches the push service (the notifier sends it later)', hits.length, before);
    }
  }

  console.log('\n== 5. a phone that said no sees where to turn it back on ==');
  {
    await js(`(function(){ localStorage.setItem('zz_perm', 'denied'); return 1; })()`);
    await js(`(function(){ location.hash = '#/home'; HSFApp.render(); return 1; })()`);
    await refresh();
    eq('Home: no alerts button (nothing he can tap there would work)', await js(`!!document.querySelector('[data-alerts]')`), false);
    await js(`(function(){ location.hash = '#/setup'; HSFApp.render(); return 1; })()`); await wait(500);
    const c = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('[data-alerts-settings]'); return c ? { kind: c.getAttribute('data-alerts-settings'), text: c.innerText } : null; })())`));
    ok('This phone (from Help): alerts are blocked, and the words say Settings > Notifications > HSF > Allow Notifications', !!c && c.kind === 'BLOCKED' &&
      /Settings/.test(c.text) && /Notifications/.test(c.text) && /Allow Notifications/.test(c.text), c);
  }
} catch (e) {
  failures++; console.log('FAIL the suite threw  ' + String((e && e.stack) || e).slice(0, 600));
} finally {
  if (quietBefore) await api('/api/operator/notify-rules', { body: { quiet: quietBefore } }).catch(() => null);
  await chrome.close();
  pushSvc.close();
}
console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 0`);
process.exit(failures ? 1 : 0);
