/* RELEASE C ON THE DRIVER'S PHONE (release-c-1, Driver 4.21.0 / v81, owner review 2026-10-16).
 *
 * On the real Driver app in a real browser, against the dev server, at 390 (and 320) px wide:
 *   1. THE NIGHT-BEFORE CARD, redesigned: the day, the customer's name, "Be at the barn by H:MM" (the approved barn
 *      start rounded DOWN to the quarter hour, then 15 minutes earlier: 6:45 -> 6:30), and ONE primary button. No
 *      weekday tucked under a button. A phone that already held the route before the barn time existed gets it on
 *      its next sync.
 *   2. THE ORDER, READ ONLY: tapping the customer on the card (or on Ready for tomorrow) shows the order with nothing
 *      to type, tick or change, and it opens full screen.
 *   3. THE AGENDA AT THE DOOR: "Is the customer here? YES" lands on the agenda, its own step BEFORE placement, headed
 *      "Say something like this to the customer" on the black card, with the IMPORTANT payment point impossible to
 *      miss; all five ticks move on to placement.
 *   4. THE REVIEW ON THE LAST TRIP ONLY: a stop after which another trip of the same order follows has no review step
 *      and its card says "On the last trip"; the last trip asks as before.
 *   5. EVERY PICTURE FULL SCREEN: every image on every Driver screen and sheet (Help, quick tools, show the customer,
 *      photo match, the review and payment QR codes, and the package pictures when upgrading a customer) opens full
 *      screen. Only the app's own logo does not.
 * Screenshots: release-c-night-card-390, release-c-order-readonly-390, release-c-agenda-390, release-c-upgrade-photos-390.
 *
 *   node tests/browser/release-c-driver.browser.mjs */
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
const stamp = Date.now();
const tail = String(stamp).slice(-4);
const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const mainText = () => js(`(document.getElementById('main') || document.body).innerText + '\\n' + ((document.getElementById('actionbar') || {}).innerText || '')`);
const render = (hash) => js(`(function(){ ${hash ? `location.hash = ${J(hash)};` : ''} HSFApp.render(); return 1; })()`);
const hScroll = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);
const setToday = (d) => js(`(function(){ if (!window.__realToday) window.__realToday = HSFBusinessDate.today;
  HSFBusinessDate.today = ${d ? `function (at) { return at === undefined || at === null ? ${J(d)} : window.__realToday(at); }` : 'window.__realToday'}; return 1; })()`);
const syncNow = async () => { await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }, function(){ return 0; }); })()`); await wait(1500); };
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400e3).toISOString().slice(0, 10);
const clock = (min) => { const h = Math.floor(min / 60) % 24, m = min % 60; return (h % 12 === 0 ? 12 : h % 12) + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM'); };

/* Every image on the current screen (and any open sheet), and whether it opens full screen. */
const ZOOM_AUDIT = `JSON.stringify(Array.prototype.filter.call(document.querySelectorAll('img'), function (i) {
    var r = i.getBoundingClientRect(); return r.width > 0 && r.height > 0 && !i.closest('#zoomView'); })
  .map(function (i) { return { src: (i.getAttribute('src') || '').split('/').pop(), logo: i.classList.contains('appbar-mark') || !!i.closest('.hero'),
    zoomable: i.getAttribute('data-zoomable') === '1' }; }))`;
async function everyPictureOpens(where) {
  const imgs = JSON.parse(await js(ZOOM_AUDIT)).filter((i) => !i.logo);
  ok(where + ': every picture is marked to open full screen (' + imgs.length + ')', imgs.length > 0 && imgs.every((i) => i.zoomable), imgs);
  const opened = await js(`(function(){ var i = Array.prototype.find.call(document.querySelectorAll('img[data-zoomable="1"]'), function (x) { var r = x.getBoundingClientRect(); return r.width > 0; });
    if (!i) return 'NONE'; i.click(); var z = document.getElementById('zoomView'); var ok = !!z && !z.hidden && !!z.querySelector('.zoom-img');
    if (z) z.querySelector('.zoom-close').click(); return ok ? 'OPENED' : 'NOT OPENED'; })()`);
  eq(where + ':   and a tap opens it full screen', opened, 'OPENED');
  await wait(250);
}

try {
  await chrome.setViewport(390, 844);
  const [DAY] = await emptyDays(async (p) => (await api(p)).data, { seed: 11016, count: 1 });
  const EVE = addDays(DAY, -1);
  const NAME = 'ZZ Raymond Willingham ' + tail;
  const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Releasec ' + tail, phone: '(555) 017-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id, token = dv.data.device_token;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Release C fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES', requested_start: '06:45' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'rcd-' + stamp, customer_name: NAME,
    phone: '(555) 0171-' + tail, address: '81 Invented Release Ln, Cumming', service: 'STACKED', requested_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', placement_access: 'Left of the garage, under the eave',
    source_timestamp: new Date().toISOString(), items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
  const orderId = o.data.order_id;
  const offered = await api('/api/operator/plan?date=' + DAY);
  const sent = await api('/api/operator/plan', { method: 'POST', body: { date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash, plan_fingerprint: offered.data.plan_fingerprint,
    idempotency_key: 'rcd-' + stamp, assignments: offered.data.plan.assignments.map((a) => ({ driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
  ok('the fixture day (' + DAY + ') is approved', sent.status === 200, sent.data);
  const rc = await api('/api/driver/route/current?date=' + DAY, { token });
  const startMin = rc.data && rc.data.route ? rc.data.route.starts_at_barn_min : null;
  ok('the server sends the approved barn start (' + (rc.data && rc.data.route && rc.data.route.starts_at_barn) + ')', Number.isFinite(startMin), rc.data && rc.data.route);
  const BY = clock(Math.floor(startMin / 15) * 15 - 15);

  /* Pair the phone, the evening before the route. */
  await chrome.goto(API + '/');
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1200);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ configured: true, driverName: 'ZZ Releasec', truck: { year: '2015', make: 'Invented', model: 'Hauler' } })); return 1; })()`);
  await chrome.goto(API + '/'); await wait(2000);
  await js(TICK_GEAR_JS);
  await setToday(EVE);
  await syncNow();
  await render('#/home'); await wait(500);

  console.log('\n== 1. the night-before card ==');
  const card = JSON.parse(await js(`JSON.stringify((function(){ var c = document.querySelector('#main .nightcard[data-night-before]'); if (!c) return null;
    var b = c.querySelectorAll('.btn'); var barn = c.querySelector('.nightcard-barn');
    return { day: (c.querySelector('.nightcard-day') || {}).textContent || '', names: Array.prototype.map.call(c.querySelectorAll('.nightcard-who a'), function (a) { return a.textContent; }),
      barn: barn ? barn.textContent.replace(/\\s+/g, ' ').trim() : null, barnSize: barn ? parseFloat(getComputedStyle(barn.querySelector('strong')).fontSize) : 0,
      buttons: b.length, primary: c.querySelectorAll('.btn--primary').length, label: b[0] ? b[0].innerText.replace(/\\s+/g, ' ').trim() : '',
      act: b[0] ? b[0].getAttribute('data-act') : '', small: c.querySelectorAll('.btn small').length, text: c.innerText }; })())`));
  const dayName = new Date(DAY + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
  ok('Home shows ONE night-before card', !!card, card);
  eq('  the day, first: Tomorrow, ' + dayName, card && card.day, 'Tomorrow, ' + dayName);
  eq('  the customer\'s name', card && card.names, [NAME]);
  eq('  "Be at the barn by ' + BY + '" (approved ' + clock(startMin) + ', down to the quarter hour, 15 minutes earlier)', card && card.barn, 'Be at the barn by ' + BY);
  ok('  the barn time is big (24px or more)', !!card && card.barnSize >= 24, card && card.barnSize);
  ok('  ONE button, the primary one, opening Ready for tomorrow, with no weekday tucked under it',
    !!card && card.buttons === 1 && card.primary === 1 && card.act === 'goto-checkapp' && card.label === 'Prepare for tomorrow' && card.small === 0, card);
  eq('  and it is the only primary button on Home', await js(`document.querySelectorAll('#main .btn--primary').length`), 1);
  ok('  no em dash on the card', !!card && card.text.indexOf('—') === -1, card && card.text);
  ok('no sideways scroll at 390', !(await hScroll()));
  await chrome.screenshot('release-c-night-card-390');
  await chrome.setViewport(320, 700); await render(); await wait(300);
  ok('no sideways scroll at 320, the card fits', !(await hScroll()) && await js(`(function(){ var c = document.querySelector('.nightcard').getBoundingClientRect(); return c.left >= 0 && c.right <= innerWidth + 1; })()`));
  await chrome.setViewport(390, 844); await render(); await wait(300);

  /* A phone that downloaded the route before this release has no barn time on it: the next sync adds it. */
  await js(`(function(){ var s = HSFApp.getShift(); delete s.sharedRoute.barnStartMin; delete s.sharedRoute.barnStartClock; HSFApp.saveShift(); HSFApp.render(); return 1; })()`);
  ok('  a route held without a barn time shows no barn line (nothing invented)', !(await js(`!!document.querySelector('.nightcard-barn')`)));
  await syncNow(); await render('#/home'); await wait(400);
  eq('  the next sync of the SAME route adds it', await js(`(document.querySelector('.nightcard-barn') || {}).textContent || ''`), 'Be at the barn by ' + BY);

  console.log('\n== 2. the order, read only, the night before ==');
  await click('.nightcard-who a'); await wait(600);
  const sid = await js(`HSFApp.getShift().stops[0].id`);
  eq('tapping the customer opens their order', await js('location.hash'), '#/stop/' + sid);
  const ro = JSON.parse(await js(`JSON.stringify((function(){ var v = document.querySelector('#main [data-order-readonly]'); if (!v) return null;
    var main = document.getElementById('main');
    return { text: v.innerText, inputs: main.querySelectorAll('input, textarea, select').length,
      acts: Array.prototype.map.call(main.querySelectorAll('[data-act]'), function (b) { return b.getAttribute('data-act'); }),
      zoom: !!v.querySelector('[data-zoom-order]') }; })())`));
  ok('it is the read-only order view', !!ro, ro);
  ok('  with the package, the pieces, the service, the amount, the address and where the wood goes',
    !!ro && /Sophomore/i.test(ro.text) && /PIECES/i.test(ro.text) && /Stacked/.test(ro.text) && /\$\d/.test(ro.text) &&
    /81 Invented Release Ln/.test(ro.text) && /Left of the garage/.test(ro.text), ro && ro.text);
  ok('  nothing to type, tick or change on the screen (no fields, no actions; no Edit card / Change order / Call)',
    !!ro && ro.inputs === 0 && ro.acts.length === 0 && !/Edit card|Change order|Call customer|CORRECT WHAT/i.test(ro.text), ro);
  ok('  no phone number', !!ro && !/\(555\)|555-|0171/.test(ro.text), ro && ro.text);
  ok('  the bottom bar is the same one action: Prepare for tomorrow', /^Prepare for tomorrow/.test(await js(`(document.querySelector('#actionbar .btn--primary') || {}).innerText || ''`)));
  ok('no sideways scroll', !(await hScroll()));
  await chrome.screenshot('release-c-order-readonly-390');
  await click('[data-order-readonly] [data-zoom-order]'); await wait(300);
  ok('  and it opens full screen', await js(`(function(){ var z = document.getElementById('zoomView'); return !!z && !z.hidden && !!z.querySelector('.zoom-order'); })()`));
  await click('#zoomView .zoom-close'); await wait(300);
  await click('#actionbar [data-act="goto-checkapp"]'); await wait(600);
  eq('Ready for tomorrow lists the customer too, tappable', await js(`Array.prototype.map.call(document.querySelectorAll('#main .nightcard-who a'), function (a) { return [a.textContent, a.getAttribute('href')]; })`),
    [[NAME, '#/stop/' + sid]]);

  console.log('\n== 3. the agenda at the door ==');
  await setToday(DAY);
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.parked = true; s.flow.startedDriving = true; s.flow.present = null; s.flow.enoughWood = true;
    s.flow.cardReviewed = true; s.flow.step = 'presentQ'; s.flow.far = 'presentQ'; s.flow.checks = {}; HSFApp.saveShift(); location.hash = '#/stop/' + ${J(sid)}; HSFApp.render(); return 1; })()`);
  await wait(400);
  await click('[data-act="flow-present"][data-v="yes"]'); await wait(500);
  eq('"Is the customer here? YES" lands on the agenda', await js(`HSFApp.stopById(${J(sid)}).flow.step`), 'agenda');
  const ag = JSON.parse(await js(`JSON.stringify((function(){ var b = document.querySelector('.saythis[data-say="agenda"]'); if (!b) return null;
    var imp = b.querySelector('.saypoint--important'); var flag = imp && imp.querySelector('.saypoint-flag');
    var fr = flag ? flag.getBoundingClientRect() : null, ir = imp ? imp.querySelector('.saypoint-txt').getBoundingClientRect() : null;
    return { head: b.querySelector('.saythis-head').textContent, bg: getComputedStyle(b).backgroundColor,
      placementTap: !!document.querySelector('[data-act="flow-work-check"][data-key="placement"]'),
      flag: flag ? { text: flag.textContent, size: parseFloat(getComputedStyle(flag).fontSize), bg: getComputedStyle(flag).backgroundColor,
        color: getComputedStyle(flag).color, wide: fr.width / ir.width, h: fr.height } : null,
      impBorder: imp ? parseFloat(getComputedStyle(imp).borderLeftWidth) : 0, others: b.querySelectorAll('.saypoint-flag').length }; })())`));
  eq('  headed "Say something like this to the customer"', ag && ag.head, 'Say something like this to the customer');
  eq('  on the black card', ag && ag.bg, 'rgb(22, 24, 29)');
  ok('  the agenda is its own step: no placement tap on it yet', !!ag && !ag.placementTap, ag);
  ok('  IMPORTANT on the payment point is impossible to miss: 18px+, black on yellow, a band across the point\'s words, a thick yellow border',
    !!ag && !!ag.flag && /IMPORTANT/.test(ag.flag.text) && ag.flag.size >= 18 && ag.flag.bg === 'rgb(255, 204, 0)' && ag.flag.color === 'rgb(0, 0, 0)' &&
    ag.flag.wide >= 0.95 && ag.impBorder >= 4 && ag.others === 1, ag);
  ok('no sideways scroll on the agenda at 390', !(await hScroll()));
  await js(`(function(){ var i = document.querySelector('.saypoint--important'); if (i) i.scrollIntoView({ block: 'center' }); return 1; })()`); await wait(200);
  await chrome.screenshot('release-c-agenda-390');
  await js(`window.scrollTo(0, 0)`);
  for (const k of ['agenda_time', 'agenda_truck', 'agenda_where', 'agenda_payment']) { await click('[data-key="' + k + '"]'); await wait(300); }
  eq('  four of five ticks: still on the agenda', await js(`HSFApp.stopById(${J(sid)}).flow.step`), 'agenda');
  await click('[data-key="agenda_works"]'); await wait(500);
  eq('  the fifth tick moves on to placement', await js(`HSFApp.stopById(${J(sid)}).flow.step`), 'placement');
  ok('  where placement is its own one tap, with the access note', await js(`!!document.querySelector('[data-act="flow-work-check"][data-key="placement"]') && !document.querySelector('.saythis[data-say="agenda"]')`) &&
    /Left of the garage/.test(await mainText()));
  await click('[data-act="flow-work-check"][data-key="placement"]'); await wait(500);
  eq('  and the placement tap moves on to moisture', await js(`HSFApp.stopById(${J(sid)}).flow.step`), 'moisture');
  eq('  the moisture card has the same heading', await js(`(document.querySelector('.saythis[data-say="moisture"] .saythis-head') || {}).textContent`), 'Say something like this to the customer');

  console.log('\n== 4. the review is asked on the last trip only ==');
  const nextAfterPayment = async (later) => {
    await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.laterTripFollows = ${later ? 'true' : 'false'}; s.flow.step = 'payment'; s.flow.far = 'payment';
      s.result.payMethod = 'CASH'; s.result.amountCollected = ''; HSFApp.saveShift(); location.hash = '#/stop/' + ${J(sid)}; HSFApp.render(); return 1; })()`);
    await wait(400);
    await click('#actionbar .btn--primary'); await wait(500);
    return js(`HSFApp.stopById(${J(sid)}).flow.step`);
  };
  eq('the last trip (or an ordinary stop): payment, then the review', await nextAfterPayment(false), 'review');
  ok('  the review step shows the review QR', await js(`!!document.querySelector('figure.qr img[src*="qr-google-review"]')`));
  eq('a trip after which another trip of the order follows: payment, then pull away (no review step)', await nextAfterPayment(true), 'pullaway');
  await render('#/stop/' + sid); await wait(300);
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.step = 'card'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  ok('  its customer card says the review is on the last trip', /Review\s*On the last trip/.test(await mainText()), (await mainText()).slice(0, 600));
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.laterTripFollows = false; s.flow.step = 'count'; s.result.payMethod = ''; HSFApp.saveShift(); HSFApp.render(); return 1; })()`);

  console.log('\n== 5. every picture opens full screen ==');
  await render('#/resources'); await wait(500);
  await everyPictureOpens('Help / reference');
  await render('#/stop/' + sid); await wait(400);
  for (const [act, extra, where] of [['qt-photo', {}, 'the package photo sheet'], ['qt-photoshow', {}, 'show the customer the package'],
    ['qt-qrshow', { v: 'review' }, 'the review QR for the customer'], ['qt-qrshow', { v: 'venmo' }, 'the Venmo QR for the customer']]) {
    await js(`(function(){ document.body.insertAdjacentHTML('beforeend', '<button id="zzAct" data-act="${act}" data-id="${sid}"${extra.v ? ' data-v="' + extra.v + '"' : ''}></button>');
      document.getElementById('zzAct').click(); document.getElementById('zzAct').remove(); return 1; })()`);
    await wait(500);
    await everyPictureOpens(where);
    await js(`(function(){ var c = document.querySelector('#modalActions button'); if (c) c.click(); return 1; })()`);
    await wait(300);
  }
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.step = 'photomatch'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  await everyPictureOpens('the photo match step');
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.step = 'review'; HSFApp.saveShift(); HSFApp.render(); return 1; })()`); await wait(400);
  await everyPictureOpens('the review step');
  /* Selling the customer more: the upgrade choices carry their package pictures. */
  await render('#/change/' + sid); await wait(400);
  await click('[data-act="change-type"][data-v="UPGRADE"]'); await wait(500);
  const picks = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main .pkgpick'), function (p) {
    var i = p.querySelector('img'); var b = p.querySelector('[data-act="change-pick-pkg"]');
    return { pkg: b ? b.getAttribute('data-v') : null, img: i ? (i.getAttribute('src') || '').split('/').pop() : null, inButton: !!(i && i.closest('[data-act]')) }; }))`));
  ok('the upgrade choices each show their package picture, beside the button (not inside it)',
    picks.length >= 2 && picks.every((p) => p.img && !p.inButton) && picks.some((p) => p.pkg === 'JUNIOR' && /junior/.test(p.img)), picks);
  ok('no sideways scroll on the upgrade choices', !(await hScroll()));
  await chrome.screenshot('release-c-upgrade-photos-390');
  await everyPictureOpens('the upgrade choices');
  eq('  looking at a picture picks nothing', await js(`(HSFApp.stopById(${J(sid)}).change || {}).newPkg || null`), null);
  console.log('\n== 6. an earlier trip says payment is on the last trip (coordinator walk, 10/17) ==');
  const agendaWords = async (later) => {
    await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.laterTripFollows = ${later ? 'true' : 'false'}; s.flow.step = 'agenda'; s.flow.far = 'agenda';
      HSFApp.saveShift(); location.hash = '#/stop/' + ${J(sid)}; HSFApp.render(); return 1; })()`);
    await wait(400);
    return JSON.parse(await js(`JSON.stringify({ p4: ((document.querySelector('.saypoint[data-key="agenda_payment"]') || {}).innerText || '').replace(/\\s+/g, ' '),
      imp: !!document.querySelector('.saypoint--important[data-key="agenda_payment"]'), ex: (document.querySelector('.saythis-example .saythis-words') || {}).textContent || '' })`));
  };
  const early = await agendaWords(true);
  ok('on a trip after which another trip follows, point 4 says payment is collected on the last trip, still IMPORTANT',
    /Did you say payment is collected on the last trip, once everything is stacked and they.re 100% satisfied\?/.test(early.p4) && early.imp && !/you.ll collect payment\?/.test(early.p4), early);
  ok('  and the example says so too', /we.ll collect payment on the last trip/.test(early.ex) && !/after you.re 100% satisfied, we.ll collect payment\./.test(early.ex), early.ex);
  const last = await agendaWords(false);
  ok('the last (paying) trip keeps the ordinary words', /you.ll do the stacking, and once they.re 100% satisfied, you.ll collect payment\?/.test(last.p4) &&
    /after you.re 100% satisfied, we.ll collect payment\./.test(last.ex), last);
  await js(`(function(){ var s = HSFApp.stopById(${J(sid)}); s.flow.step = 'count'; HSFApp.saveShift(); return 1; })()`);

  console.log('\n== 7. YOU BRING ticked once counts for Ready for tomorrow ==');
  const gearOn = () => js(`(function(){ var b = document.querySelectorAll('[data-gear="youbring"] input.gear-cb'); return b.length > 0 && Array.prototype.every.call(b, function (x) { return x.checked; }); })()`);
  await setToday(EVE);
  await js(`(function(){ localStorage.removeItem('hsf_driver_gear_v1'); return 1; })()`);
  await render('#/setup'); await wait(500);
  const boxes = await js(`document.querySelectorAll('#main [data-gear="youbring"] input.gear-cb').length`);
  for (let i = 0; i < boxes; i++) { await js(`(function(){ var b = document.querySelectorAll('#main [data-gear="youbring"] input.gear-cb')[${i}]; if (!b.checked) b.click(); return 1; })()`); await wait(250); }
  ok('the driver ticks the three in setup (' + boxes + ')', boxes === 3 && await gearOn());
  await render('#/checkapp'); await wait(500);
  ok('  Ready for tomorrow shows them already ticked, nothing to tick twice', await gearOn());
  ok('  and does not say "Tick what you bring"', !/Tick what you bring/.test(await mainText()));
  /* Ticked the evening before with no route on the phone yet (the record says that evening), looked at on the route's morning. */
  await js(`(function(){ var r = JSON.parse(localStorage.getItem('hsf_driver_gear_v1')); r.on = ${J(EVE)}; r['for'] = ${J(EVE)}; localStorage.setItem('hsf_driver_gear_v1', JSON.stringify(r)); return 1; })()`);
  await setToday(DAY); await render('#/checkapp'); await wait(500);
  ok('ticked the night before, they still count on the route\'s morning', await gearOn());
  await js(`(function(){ var r = JSON.parse(localStorage.getItem('hsf_driver_gear_v1')); r.on = ${J(addDays(DAY, -3))}; r['for'] = ${J(addDays(DAY, -3))}; localStorage.setItem('hsf_driver_gear_v1', JSON.stringify(r)); return 1; })()`);
  await render('#/checkapp'); await wait(400);
  ok('  ticks from days earlier do not (every route day is asked fresh)', !(await gearOn()));
  await js(TICK_GEAR_JS);

  console.log('\n== 8. the day\'s summary never says [LOCATION] ==');
  await js(`(function(){ var s = HSFApp.getShift(); s.returningTo = ''; HSFApp.saveShift(); return 1; })()`);
  await render('#/endroute'); await wait(500);
  const endText = await mainText();
  ok('with no return place typed, the route-complete message says "Returning to: the barn"', /Returning to: the barn/.test(endText) && !/\[LOCATION\]/.test(endText), endText.slice(0, 600));

  await render('#/home'); await wait(400);
  const logo = JSON.parse(await js(ZOOM_AUDIT)).filter((i) => i.logo);
  ok('the app\'s own logo is the one picture that does not open', logo.every((i) => !i.zoomable), logo);
  await setToday(null);
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
