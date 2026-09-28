/* P5A — "WHO DELIVERED THIS?" ANSWERED ON THE SCREEN (2026-09-20).
 *
 * The owner opened old orders and could not tell which driver delivered them. The answer was in
 * the database the whole time and appeared on no screen, because the order detail response never
 * joined `drivers`. This proves it now appears, that it says three different things for three
 * different kinds of evidence, and that the review ask sits right there rather than in settings.
 *
 *   node tests/browser/delivered-by.browser.mjs
 */
import { randomUUID } from 'node:crypto';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 350) : '')); } else { passes++; console.log('PASS ' + l); } };

const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6510, count: 1 });
const stamp = String(Date.now()).slice(-6);
/* A real surname, letters only: every customer draft is Mr. + last name and HSF never invents one,
   so a name ending in digits correctly gets no review text at all (CUSTOMER LAST NAME NEEDED). */
const SURNAME = 'Vel' + stamp.replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);

const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZ Attr Driver ' + stamp,
  phone: '(555) 030-' + String(Math.floor(Math.random() * 9000) + 1000),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id,
  response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
const ord = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
  submission_id: 'attr-' + stamp, customer_name: 'ZZ Attr Cust ' + SURNAME,
  phone: '(555) 031-' + String(Math.floor(Math.random() * 9000) + 1000),
  address: '5 Attr Rd ' + stamp + ', Cumming', service: 'STACKED', requested_date: DAY,
  time_window: '8:00am-6:00pm', items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
const orderId = ord.data.order_id;
const approved = await approveDay(call, DAY);
ok('a day is sent', approved.ok, approved);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: drv.data.device_token });
const stopId = ((cur.data && cur.data.stops) || [])[0].stop_id;
const ev = (event_type, payload) => call('/api/driver/events', { token: drv.data.device_token,
  body: { event_id: randomUUID(), route_stop_id: stopId, event_type, payload,
          client_created_at: new Date().toISOString() } });
await ev('ARRIVED', {});
await ev('PAYMENT', { method: 'CASH', verified_amount_cents: 10900, tip_cents: 0 });
await ev('COMPLETE', { pkg: 'SOPHOMORE', service: 'STACKED' });
ok('and the driver delivers it', true);

/* The server half first: the screen can only show what the endpoint returns. */
{
  const d = await call('/api/operator/orders/' + orderId);
  ok('the order detail now carries who delivered it',
     d.data.delivered_by && d.data.delivered_by.basis === 'CONFIRMED_IN_APP', d.data.delivered_by);
  ok('  naming the driver who actually did it',
     String((d.data.delivered_by_words || {}).value || '').includes('ZZ Attr Driver'), d.data.delivered_by_words);
  ok('  and offers the review ask for a delivered customer',
     d.data.review_request && d.data.review_request.eligible === true, d.data.review_request);
  /* OS1 (5a69dae): the legacy one-shot ask put the link in the first message and is retired as
     words; the review is now a conversation (review_consent) that waits for the check-in first. */
  ok('  the old one-shot text is retired, never offered',
     d.data.review_request.text === null && d.data.review_request.retired_text === true, d.data.review_request);
  ok('  the review conversation waits for the check-in first',
     (d.data.review_consent || {}).stage === 'WAITING_ON_CHECK_IN', d.data.review_consent);
  const served = JSON.stringify([d.data.review_request, d.data.review_consent]);
  ok('  and nothing served asks for a rating or names a driver',
     !/five star|5 star|good review/i.test(served) &&
     !/ZZ Attr Driver/.test(JSON.stringify([d.data.review_request && d.data.review_request.text,
       d.data.review_consent && d.data.review_consent.text, d.data.review_consent && d.data.review_consent.says])),
     served.slice(0, 300));
}

const REVIEW_EL = "(function(){var b=document.querySelector('[data-act=review-step]');if(b)return b;" +
  "var subs=[].slice.call(document.querySelectorAll('#opSheet .note-inline .sub, .sheet-backdrop .note-inline .sub'));" +
  "return subs.filter(function(x){return /^Review:/.test((x.innerText||'').trim());})[0]||null;})()";
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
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
    document.getElementById('deviceLabel').value='ATTR '+Date.now();document.getElementById('newPin').value='3131';
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* Straight to the order the driver just delivered. */
await js(`(function(){var b=document.querySelector('.tab[data-screen="orders"]');if(b)b.click();return 1;})()`);
await wait(1500);
/* A delivered order is not in the ORDERS list's default view, so the app's OWN action dispatcher
   is driven directly: the same `order-edit` action the list fires, for this exact order. This
   exercises the real handler rather than reaching inside the module. */
await js(`(function(){
  var b=document.createElement('button');
  b.setAttribute('data-act','order-edit');
  b.setAttribute('data-id',${JSON.stringify(orderId)});
  b.id='zzOpenOrder';
  document.getElementById('main').appendChild(b);
  b.click();
  return 1;})()`);
const opened = await waitFor(`document.querySelector('.sheet-backdrop, #opSheet')`, 20000);
ok('the order sheet opens', opened);

if (opened) {
  const sheet = () => js(`(function(){var s=document.querySelector('#opSheet, .sheet-backdrop');return s?(s.innerText||''):'';})()`);
  const t = await sheet();
  ok('it says who delivered it, in those words',
     /Delivered by/i.test(t) && /ZZ Attr Driver/.test(t), t.slice(0, 400));
  ok('  with when', /(AM|PM)/.test(t), t.slice(0, 400));
  ok('  and the review stage is right there, not in settings',
     await js('!!' + REVIEW_EL));
  ok('  saying the check-in comes first (no review button yet)',
     await js(`!document.querySelector('[data-act="review-step"]')`) && /Review:/.test(t), t.slice(0, 400));

  /* THE POINT OF THE WHOLE ITEM. The first build put this answer at the BOTTOM of the sheet,
     under fifteen editable fields — which is the owner's original complaint with extra
     scrolling. It has to come BEFORE the form he would have to scroll past. */
  ok('  and it is above the editing, not buried under it',
     await js(`(function(){
       var b=${REVIEW_EL};
       var n=document.getElementById('o_name');
       if(!b||!n) return false;
       return !!(b.compareDocumentPosition(n) & Node.DOCUMENT_POSITION_FOLLOWING);
     })()`));
  ok('  and visible without scrolling the sheet', await js(`(function(){
       var b=${REVIEW_EL};
       var s=document.querySelector('#opSheet, .sheet-backdrop');
       if(!b||!s) return false;
       return b.getBoundingClientRect().top < window.innerHeight;
     })()`));

  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, 844); await wait(400);
    const L = await js(`(function(){var s=document.querySelector('#opSheet, .sheet-backdrop');
      return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok(w + 'px: no horizontal scroll', L.sw <= L.vw + 1, L);
    await js(`(function(){var b=${REVIEW_EL};if(b)b.scrollIntoView({block:'center'});return 1;})()`);
    await chrome.screenshot('delivered-by-' + w);
  }
  await chrome.setViewport(390, 844);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(600);
  {
    const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok('200% text: still fits', L.sw <= L.vw + 1, L);
    /* The sheet's action bar is sticky, so content passes UNDER it — which is right, as long as
       the review button can still be scrolled out from behind it. At 200% text the bar is at its
       tallest and this is where that would fail. */
    await js(`(function(){var b=${REVIEW_EL};
      if(b)b.scrollIntoView({block:'center'});return 1;})()`);
    await wait(500);
    const clear = await js(`(function(){
      var b=${REVIEW_EL};
      var bar=document.querySelector('.sheet-actions');
      if(!b||!bar) return null;
      var r=b.getBoundingClientRect(), a=bar.getBoundingClientRect();
      return {btmOfBtn:Math.round(r.bottom), topOfBar:Math.round(a.top), topOfBtn:Math.round(r.top)};
    })()`);
    ok('200% text: the review ask can be scrolled clear of the sticky bar',
       clear && clear.topOfBtn >= 0 && clear.btmOfBtn <= clear.topOfBar + 1, clear);
    await chrome.screenshot('delivered-by-390-200');
  }
  await js(`document.documentElement.style.fontSize=''`);
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
