/* NOTIFY LYLE, IN A REAL BROWSER (notify-lyle-1; ships as Operator 5.0H.106 in ops-lane-1).
 *
 * What Lyle does and sees, at phone widths, against the real app and server:
 *
 *   the header says whether this phone will buzz (Alerts off / Alerts on), one tap from anywhere
 *   TURN ON NOTIFICATIONS does every link in one tap and the screen then says ON
 *   an iPhone not on the Home Screen gets the install steps instead of a dead button
 *   SEND A TEST goes through the real server to a STUB PUSH SERVICE run by this suite — or, when
 *     the server has no signing key, is refused naming HSF_VAPID_PRIVATE_KEY (and the screen says
 *     so before anybody taps)
 *   a new order reaches Lyle's phone through the same path (or is recorded as not sent, with the reason) and
 *     opens its confirmation; a driver's complaint is Bray's buzz since new-order-push-1 (Lyle hears new orders
 *     only, 2026-11-02), and its card's link opens that exact card's target: the order
 *     (ops-lane-1: the truck-notice endpoint this used is not on live, so its kinds are dormant;
 *     the complaint path is live Driver 4.20.0's own event)
 *   the evening reorder reminder's link (#reorders) lands on the reorder rows of the shared customer
 *     messages (customer-messaging-1, owner bug 2026-10-06: never ORDERS)
 *   the owner's rules can be changed and saved from the same screen
 *
 * The browser's push service is replaced (headless Chrome has none): the page is given a
 * subscription whose endpoint is this suite's own HTTP listener, so the server's real VAPID-signed
 * POST arrives here and is inspected. Nothing leaves the machine.
 *
 *   node tests/browser/notify-lyle.browser.mjs        (API=http://127.0.0.1:8788)
 */
import { createServer } from 'node:http';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const call = async (path, { method, body, token = ADMIN } = {}) => {
  const res = await fetch(API + path, { method: method || (body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* THE STUB PUSH SERVICE. Records every POST the server makes to a phone endpoint. */
const hits = [];
const pushSvc = createServer((req, res) => {
  hits.push({ path: req.url, method: req.method, auth: String(req.headers.authorization || ''), ttl: req.headers.ttl });
  req.resume(); res.statusCode = 201; res.end();
});
await new Promise((r) => pushSvc.listen(0, '127.0.0.1', r));
const PUSH_PORT = pushSvc.address().port;
const RUN = String(Date.now()).slice(-6);
const ENDPOINT = 'http://127.0.0.1:' + PUSH_PORT + '/push/lyle-' + RUN;

const rulesBefore = (await call('/api/operator/notify-rules')).data;
const hasKey = !!(rulesBefore && rulesBefore.sending && rulesBefore.sending.pages_signing_key);
console.log('   server signing key: ' + (hasKey ? 'PRESENT (delivery path)' : 'ABSENT (honest-failure path)'));
/* Quiet hours off for the run, so the result does not depend on the hour; restored at the end. */
await call('/api/operator/notify-rules', { body: { quiet: { on: false } } });

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { pushSvc.close(); console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

/* A phone whose push service is this suite. Permission starts unasked and becomes granted when the
   app asks (as a person tapping Allow would); the subscription survives reloads. */
await chrome.send('Page.addScriptToEvaluateOnNewDocument', { source: `(function(){
  var EP = ${JSON.stringify(ENDPOINT)};
  var granted = false; try { granted = localStorage.getItem('zz_perm') === 'granted'; } catch (e) {}
  try { Object.defineProperty(Notification, 'permission', { get: function(){ return granted ? 'granted' : 'default'; }, configurable: true }); } catch (e) {}
  Notification.requestPermission = function(){ granted = true; try { localStorage.setItem('zz_perm', 'granted'); } catch (e) {} return Promise.resolve('granted'); };
  function fake(){ return { endpoint: EP, toJSON: function(){ return { endpoint: EP, keys: { p256dh: 'B' + 'x'.repeat(86), auth: 'zzauth' + 'y'.repeat(16) } }; },
    unsubscribe: function(){ try { localStorage.removeItem('zz_sub'); } catch (e) {} return Promise.resolve(true); } }; }
  if (window.PushManager) {
    PushManager.prototype.getSubscription = function(){ var on = false; try { on = !!localStorage.getItem('zz_sub'); } catch (e) {} return Promise.resolve(on ? fake() : null); };
    PushManager.prototype.subscribe = function(){ try { localStorage.setItem('zz_sub', '1'); } catch (e) {} return Promise.resolve(fake()); };
  }
})();` });

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='NJ '+Date.now();
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens as Lyle', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

console.log('\n== the header says whether this phone will buzz ==');
{
  const chip = await js(`(function(){var b=document.getElementById('alertsBtn');return b?{hidden:b.hidden,text:b.textContent,on:b.getAttribute('data-on')}:null;})()`);
  ok('an Alerts button is in the header', chip && !chip.hidden, chip);
  ok('  and says OFF before anything is set up', chip && /Alerts off/.test(chip.text) && chip.on === '0', chip);
  await js(`document.getElementById('alertsBtn').click()`);
  ok('one tap opens Notifications', await waitFor(`document.getElementById('notifState')`, 20000));
  await wait(800);
  const s = await js(`(function(){var c=document.getElementById('notifChain');return {t:c.innerText,
    on:(document.getElementById('notifState')||{}).getAttribute&&document.getElementById('notifState').getAttribute('data-on'),
    btn:(document.getElementById('notifOn')||{}).textContent||'', primaries:c.querySelectorAll('.btn--primary').length};})()`);
  ok('  it says OFF', s.on === '0' && /OFF/.test(s.t), s);
  ok('  with one button: TURN ON NOTIFICATIONS', /TURN ON NOTIFICATIONS/.test(s.btn) && s.primaries === 1, s);
  if (!hasKey) {
    const k = await js(`(document.getElementById('notifKeyMissing')||{}).innerText||''`);
    ok('  and, before anybody taps, it says HSF cannot send yet and names HSF_VAPID_PRIVATE_KEY', /HSF_VAPID_PRIVATE_KEY/.test(k) && /cannot send/i.test(k), k);
  }
  await chrome.screenshot('notify-lyle-off-390');
}

console.log('\n== TURN ON NOTIFICATIONS: one tap, every link ==');
{
  await js(`document.getElementById('notifOn').click()`);
  ok('the screen says ON', await waitFor(`document.getElementById('notifState') && document.getElementById('notifState').getAttribute('data-on')==='1'`, 30000),
     await js(`(document.getElementById('notifChain')||{}).innerText||''`));
  const st = await js(`(function(){return {chip:document.getElementById('alertsBtn').textContent,
    test:!!document.getElementById('notifTest'), off:!!document.getElementById('notifOff'),
    msg:(document.getElementById('notifMsg')||{}).textContent||''};})()`);
  ok('  the header says Alerts on', /Alerts on/.test(st.chip), st);
  ok('  a test button and an off switch are offered', st.test && st.off, st);
  const chainText = await js(`document.getElementById('notifChain').innerText`);
  ok('  HSF has this phone on record (the chain says so)', /\u2713 HSF has it on record/.test(chainText), chainText.slice(0, 400));
  const subs = ((await call('/api/operator/push-subscription')).data.subscriptions || []);
  ok('  as Lyle’s, following the owner’s rules (it named no kinds)',
     subs.some((x) => x.identity === 'OPERATOR' && x.active === 1 && x.categories === 'OWNER_RULES'), subs.slice(0, 3));
  await chrome.screenshot('notify-lyle-on-390');
}

console.log('\n== SEND A TEST ==');
{
  const before = hits.length;
  await js(`document.getElementById('notifTest').click()`);
  await waitFor(`(document.getElementById('notifMsg')||{}).textContent && !/Sending/.test(document.getElementById('notifMsg').textContent)`, 30000);
  const msg = await js(`document.getElementById('notifMsg').textContent`);
  if (hasKey) {
    ok('the server signed and sent it to the push service (this suite)', hits.length === before + 1 && /^vapid t=[^,]+, k=/.test(hits[hits.length - 1].auth), hits.slice(before));
    ok('  the phone is told the push service took it — never DELIVERED', /Sent to 1 phone/.test(msg) && !/delivered/i.test(msg), msg);
    const lock = await fetch(API + '/api/push/latest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: ENDPOINT }) }).then((r) => r.json());
    ok('  and what the service worker would show is the test sentence', /test alert/.test(lock.body || ''), lock);
  } else {
    ok('with no signing key it is refused, naming HSF_VAPID_PRIVATE_KEY and the Pages project', /HSF_VAPID_PRIVATE_KEY/.test(msg) && /Pages/.test(msg), msg);
    ok('  and nothing reached the push service', hits.length === before, hits.slice(before));
  }
}

console.log('\n== a new order reaches Lyle; a driver’s complaint is a card (Bray’s buzz), and its link opens that card’s order ==');
{
  const [DAY] = await emptyDays(async (p) => (await call(p)).data, { seed: 7533, count: 1 });
  const d = await call('/api/operator/drivers', { body: { display_name: 'ZZ Notifycomplaint ' + RUN, phone: '(555) 019-' + RUN.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = d.data && d.data.driver_id, dtok = d.data && d.data.device_token;
  await call('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'notify-lyle fixture. Not a real measurement.' } });
  await call('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
  const beforeOrder = hits.length;
  const o = await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'nj-' + RUN, customer_name: 'ZZ Nj Complainer ' + RUN,
    phone: '(555) 018-' + RUN.slice(-4), address: '12 Invented Notify Rd, Cumming, GA 30040', service: 'STACKED', requested_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const orderId = o.data && o.data.order_id;
  await call('/api/operator/assign', { body: { order_id: orderId, driver_id: driverId, date: DAY } });
  const off = await call('/api/operator/plan?date=' + DAY + '&source=MANUAL');
  const sent = await call('/api/operator/plan', { body: { date: DAY, action: 'APPROVE_ALL', source: 'MANUAL', plan_id: off.data.plan_id,
    server_plan_token: off.data.server_plan_token, input_hash: off.data.input_hash, plan_fingerprint: off.data.plan_fingerprint,
    idempotency_key: 'nj-' + RUN, assignments: off.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  ok('a sent day with one delivery', sent.status === 200, sent.data);
  const rt = await call('/api/driver/route/current?date=' + DAY, { token: dtok });
  const stopId = ((rt.data && rt.data.stops) || [])[0] && (rt.data.stops[0].stop_id || rt.data.stops[0].route_stop_id);
  const before = hits.length;
  const rep = await call('/api/driver/events', { token: dtok, body: { event_id: 'nj_c_' + RUN, route_stop_id: stopId,
    event_type: 'COMPLAINT', client_created_at: new Date().toISOString(), payload: { message: 'fixture complaint' } } });
  ok('the driver reports a complaint at the door (live Driver 4.20.0 event)', rep.status === 200 && rep.data && rep.data.accepted === 1, rep.data);
  const card = ((await call('/api/operator/today')).data.needs_you || []).find((n) => n.type === 'PROBLEM_COMPLAINT' && n.order_id === orderId) ||
    ((await call('/api/operator/today')).data.needs_you || []).find((n) => (n.card_keys || []).some((k) => /^exc:/.test(k)) && n.order_id === orderId);
  const excKey = card && (card.card_keys || []).find((k) => /^exc:/.test(k));
  ok('  it is a card on TODAY carrying the key a push names', !!excKey, card);
  /* new-order-push-1 (Lyle, 2026-11-02): Lyle's phone hears new orders only. The order this section made is the push
     that reaches him; the complaint is Bray's buzz (and a card on Lyle's TODAY). The send happens after the response,
     throttled; nudge the sync the way any screen open does. */
  let landed = false, recorded = null;
  for (let i = 0; i < 6 && !landed; i++) {
    await wait(i ? 16500 : 2500);
    if (hasKey) landed = hits.slice(beforeOrder).some((h) => h.path === '/push/lyle-' + RUN);
    else {
      const r = (await call('/api/operator/notify-rules')).data;
      recorded = (r.recent_sends || []).find((x) => x.category === 'NEW_ORDER' && /NOT_CONFIGURED/.test(String(x.last_error)));
      landed = !!recorded;
    }
    if (!landed) await call('/api/operator/events?limit=1');
  }
  if (hasKey) {
    ok('Lyle’s phone was buzzed for the new order (a signed POST to his endpoint), without anybody opening TODAY', landed, hits.slice(beforeOrder));
    const lock = await fetch(API + '/api/push/latest', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: ENDPOINT }) }).then((r) => r.json());
    ok('  the lock screen says it is a new order, and opens that order’s confirmation', lock.kind === 'NEW_ORDER' && /^New order: /.test(lock.title || '') &&
       (lock.url || '').indexOf('#to=today&open=ack&order=' + orderId) !== -1, lock);
    ok('  never an address on it', !/Invented|Notify Rd|Cumming/.test((lock.title || '') + (lock.body || '')), lock);
  } else {
    ok('with no key nothing is sent, and the ledger records exactly why for the new order (NOT_CONFIGURED, the key named)', landed && /HSF_VAPID_PRIVATE_KEY/.test(recorded.last_error), recorded);
  }
  const rules = (await call('/api/operator/notify-rules')).data;
  const complaintKind = (rules.kinds || []).find((k) => k.category === 'CUSTOMER_COMPLAINT');
  ok('  the complaint buzzes Bray, never Lyle', complaintKind && complaintKind.goes_to.join() === 'BRAY', complaintKind);
  const url = '/operator/#card=' + encodeURIComponent(excKey || 'exc:none') + '&open=today';
  await js(`(function(){window.__hsfLastFocus=null;location.hash=${JSON.stringify(url.replace(/^\/operator\//, ''))};return 1;})()`);
  ok('TODAY opens and finds the card', await waitFor(`window.__hsfLastFocus && window.__hsfLastFocus.found === true`, 30000),
     await js(`window.__hsfLastFocus`));
  const f = await js(`window.__hsfLastFocus`);
  ok('  and opens its main target — the order (the card’s first button on live TODAY)', f && f.act === 'order-edit' && f.opened === true, f);
  ok('  the order is on screen', await waitFor(`document.querySelector('.sheet-backdrop, .float-panel')`, 20000));
  ok('  the card is marked as the one the alert was about', await js(`!!document.querySelector('[data-focused="1"]')`));
  await chrome.screenshot('notify-lyle-deeplink-390');
  await js(`(function(){var b=document.querySelector('.sheet-backdrop [data-act="sheet-close"], .sheet-backdrop .sheet-close, .float-panel [data-act="panel-close"]');if(b){b.click();return 1;}
    var bd=document.querySelector('.sheet-backdrop'); if(bd) bd.remove(); var fp=document.querySelector('.float-panel'); if(fp) fp.remove(); return 0;})()`);
  await js(`(function(){window.__hsfLastFocus=null;location.hash='card=obl%3Aobl_zz_gone_${RUN}&open=today';return 1;})()`);
  ok('an alert whose card is gone says so instead of opening the wrong thing',
     await waitFor(`window.__hsfLastFocus && window.__hsfLastFocus.found === false`, 30000), await js(`window.__hsfLastFocus`));
  await call('/api/operator/problems', { body: { exception_id: excKey && excKey.slice(4), action: 'RESOLVE', note: 'notify-lyle fixture' } }).catch(() => null);
}

console.log('\n== the evening reorder reminder lands on the reorder list ==');
{
  await js(`(function(){location.hash='reorders';return 1;})()`);
  /* customer-messaging-1 (owner bug 2026-10-06): the reminder opens the customer messages, filtered
     to reorder texts, and never ORDERS (which shows active orders only). */
  ok('#reorders opens the customer messages at the reorder texts', await waitFor(`!!document.querySelector('#main .msgq-head') &&
    /Showing reorder texts/.test(document.getElementById('main').innerText) &&
    !(document.querySelector('.tab--on') && document.querySelector('.tab--on').getAttribute('data-screen')==='orders')`, 30000));
}

console.log('\n== the owner’s rules, from the same screen ==');
{
  await js(`(function(){var b=document.getElementById('alertsBtn');if(b)b.click();return 1;})()`);
  await waitFor(`document.getElementById('notifRulesBox')`, 20000);
  await js(`document.getElementById('notifRulesBox').open = true`);
  ok('every kind is listed with who it goes to', await waitFor(`document.querySelectorAll('#notifRules .notif-kind').length >= 10`, 20000));
  const t = await js(`document.getElementById('notifRules').innerText`);
  ok('  and the screen says only Lyle and Bray can ever be notified', /never a customer or a driver/i.test(t), t.slice(0, 200));
  ok('  and, first, that Lyle\u2019s phone gets new orders only (new-order-push-1)', /Lyle\u2019s phone gets new orders only\. Every other alert goes to Bray\./.test(
     await js(`(document.querySelector('#notifRules [data-lyle-only]')||{}).innerText||''`)), t.slice(0, 200));
  await js(`(function(){var li=document.querySelector('#notifRules .notif-kind[data-cat="PROMISE_TIGHT"]');li.querySelector('[data-nk="on"]').checked=false;
    document.getElementById('notifRulesSave').click();return 1;})()`);
  ok('  a change saves', await waitFor(`(document.getElementById('notifRulesMsg')||{}).textContent==='Saved.'`, 20000));
  const saved = (await call('/api/operator/notify-rules')).data.rules.kinds.PROMISE_TIGHT.on;
  ok('  and the server has it', saved === false, saved);
  await call('/api/operator/notify-rules', { body: { kinds: { PROMISE_TIGHT: { on: rulesBefore.rules.kinds.PROMISE_TIGHT.on } } } });
  for (const w of [320, 390]) {
    await chrome.setViewport(w, 844); await wait(400);
    const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok(w + 'px: the screen and its rules fit with no sideways scroll', L.sw <= L.vw + 1, L);
    await chrome.screenshot('notify-lyle-rules-' + w);
  }
  await js(`document.documentElement.style.fontSize='32px'`); await wait(600);
  {
    const L = await js(`(function(){var b=document.getElementById('alertsBtn').getBoundingClientRect();
      return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth,chipRight:b.right};})()`);
    ok('320px at 200% text: still fits, the header button included', L.sw <= L.vw + 1 && L.chipRight <= L.vw + 1, L);
    await js(`window.scrollTo(0,0)`); await chrome.screenshot('notify-lyle-320-200');
  }
  await js(`document.documentElement.style.fontSize=''`); await chrome.setViewport(390, 844); await wait(300);
}

console.log('\n== an iPhone not on the Home Screen gets the steps, not a dead button ==');
{
  await js(`(function(){try{Object.defineProperty(navigator,'userAgent',{get:function(){return 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';},configurable:true});}catch(e){}
    var b=document.querySelector('[data-act="more-back"]'); if(b) b.click(); return 1;})()`);
  await wait(500);
  await js(`(function(){var b=document.getElementById('alertsBtn'); if(b) b.click(); return 1;})()`);
  await waitFor(`document.getElementById('notifChain') && !/Checking/.test(document.getElementById('notifChain').innerText)`, 20000);
  /* The header button toggles; make sure we are on the screen. */
  if (!(await js(`!!document.getElementById('notifChain')`))) { await js(`document.getElementById('alertsBtn').click()`); await waitFor(`document.getElementById('notifChain')`, 15000); }
  await wait(800);
  const t = await js(`(document.getElementById('notifChain')||{}).innerText||''`);
  ok('the steps: Share, Add to Home Screen, open from the icon, TURN ON, test',
     /Add to Home Screen/.test(t) && /Share/.test(t) && /TURN ON NOTIFICATIONS/.test(t) && /SEND A TEST/.test(t), t.slice(0, 400));
  ok('  and no button that would silently do nothing', !(await js(`!!document.getElementById('notifOn')`)));
  await chrome.screenshot('notify-lyle-iphone-steps-390');
}

/* Leave nothing behind: this phone off, the rules as they were. */
await call('/api/operator/push-subscription?endpoint=' + encodeURIComponent(ENDPOINT), { method: 'DELETE' });
await call('/api/operator/notify-rules', { body: { quiet: rulesBefore.rules.quiet } });
await chrome.close();
pushSvc.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
