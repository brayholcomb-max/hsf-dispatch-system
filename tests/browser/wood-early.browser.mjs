/* WHICH WOOD, ASKED BEFORE THE STACKING (wood-early-1, Driver 4.27.1 / hsf-driver-v100).
 *
 * Owner, Mon 2026-10-26, on the real app with a real synced route, at 390 px:
 *
 *   1. "Not sure which wood? Call Bray." under the secondary wood choice, everywhere the wood is asked, as a call he
 *      can tap. Bray's number is the one saved in the Operator (operator_settings owners.bray_phone), sent with the
 *      route; until it is saved the phone offers its own owner number ("Call the owner").
 *   2. "The piece count for each one is going to change": right after "I'm parked", before the door and before any
 *      count, "Which wood are you stacking?" with the load's (or the order's) wood pre-selected and one tap required.
 *      The stacking target follows it (a Junior is about 210 normal / about 160 secondary pieces).
 *   3. A custom stop still asks after the final count and before the total, pre-selected from the door answer, and
 *      the total is that wood's curve.
 *   4. A package changed to custom at the door (even after its count) asks the same before the total.
 *   5. A package's payment page says which wood it was. The answer is on the stop's events (wood_type) and the
 *      server remembers it on the stop (wood_source DOOR).
 *
 * Screenshots (believable made-up names, invented streets, 555-01xx numbers) go to tests/browser/artifacts/:
 *   woodearly-01-door-wood-390, woodearly-02-stacking-secondary-390, woodearly-03-custom-confirm-390,
 *   woodearly-04-change-to-custom-390, and the 320 px / 200% text checks woodearly-05-door-wood-320-200.
 *
 *     API=http://127.0.0.1:8830 node tests/browser/wood-early.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const dollars = (c) => (c / 100).toFixed(2);
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9761, count: 1 });
const DRIVER = 'Owen Mercer';
/* Bray's number as the Operator would save it in Help, a reserved fixture number. Put back as it was at the end. */
const BRAY_FIXTURE = '555-010-0199';
const ownersBefore = ((await api('/api/operator/settings')).data || {}).settings?.owners || { bray_phone: null, lyle_phone: null };
await api('/api/operator/settings', { body: { key: 'owners', value: { ...ownersBefore, bray_phone: null } } });

const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 016-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const token = dv.data && dv.data.device_token;
ok('a paired phone exists', !!token, dv.status);
await api('/api/operator/trucks', { body: { driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'wood-early fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: dv.data.driver_id, response: 'YES' } });
const w = await api('/api/operator/wood-type', { body: { date: DAY, wood_type: 'NORMAL' } });
eq('normal wood is going out that day', w.data && w.data.day && w.data.day.wood_type, 'NORMAL');
const mk = async (name, n, items) => {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'woodearly-' + n + '-' + stamp, customer_name: name,
    phone: '(555) 01' + n + '-' + stamp.slice(-4), address: (200 + Number(stamp.slice(-3))) + ' Zzbriarwood Glen ' + n + ' Ct, Cumming', service: 'STACKED',
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items } });
  return o.data && o.data.order_id;
};
const JUNIOR_ORDER = await mk('Megan Whitfield', 5, [{ package: 'JUNIOR', quantity: 1 }]);
const CUSTOM_ORDER = await mk('Graham Porter', 6, [{ package: 'CUSTOM', quantity: 1, custom_pieces: 150 }]);
const CHANGE_ORDER = await mk('Leah Donovan', 7, [{ package: 'SOPHOMORE', quantity: 1 }]);
ok('a Junior, a custom and a Sophomore order exist', !!JUNIOR_ORDER && !!CUSTOM_ORDER && !!CHANGE_ORDER);
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the day is approved and sent', ap.ok, { status: ap.status, data: ap.data && ap.data.reason });
const priceOf = async (items, wood) => Number((await api('/api/operator/price', { body: { items, service: 'STACKED', wood_type: wood } })).data.amount_due_cents);
const CUSTOM_COUNT = 165, CHANGE_COUNT = 90;
const customSecondary = await priceOf([{ package: 'CUSTOM', quantity: 1, custom_pieces: CUSTOM_COUNT }], 'MEXICAN');
const customNormal = await priceOf([{ package: 'CUSTOM', quantity: 1, custom_pieces: CUSTOM_COUNT }], 'NORMAL');
const changeNormal = await priceOf([{ package: 'CUSTOM', quantity: 1, custom_pieces: CHANGE_COUNT }], 'NORMAL');
const changeSecondary = await priceOf([{ package: 'CUSTOM', quantity: 1, custom_pieces: CHANGE_COUNT }], 'MEXICAN');
const juniorCents = await priceOf([{ package: 'JUNIOR', quantity: 1 }], 'MEXICAN');
ok('the two woods price a count differently', customSecondary !== customNormal && changeSecondary !== changeNormal, { customSecondary, customNormal });

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${JSON.stringify(sel)});
  if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const findStop = (orderId) => `(HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; })`;
const stopVal = (orderId, expr) => js(`(function(){ var s = ${findStop(orderId)}; return s ? (${expr}) : 'NO_STOP'; })()`);
/* On "Drive there" with the arrival-time text sent: the next tap is "I'm parked". */
const atNavigate = (orderId) => js(`(function(){
  var a = window.HSFApp; var sh = a.getShift();
  if (!sh.startedAt) sh.startedAt = Date.now();
  (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
  sh.startRouteSent = true; sh.truckConfirmed = true;
  var s = ${findStop(orderId)}; if (!s) return 'NO_STOP';
  s.flow.etaTextSent = true; s.flow.enoughWood = true; s.flow.step = 'navigate';
  a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 'OK'; })()`);
/* The door pages said (the agenda, the moisture test, placement): on to the stacking. */
const toCount = (orderId) => js(`(function(){ var a = window.HSFApp; var s = ${findStop(orderId)}; if (!s) return 'NO_STOP';
  s.flow.present = true; ['placement','agenda','moisture'].forEach(function (k) { s.flow.checks[k] = true; }); s.flow.agendaSaid = 'YES';
  s.flow.step = 'count'; a.saveShift(); a.render(); return 'OK'; })()`);
const toPayment = (orderId) => js(`(function(){ var a = window.HSFApp; var s = ${findStop(orderId)}; if (!s) return 'NO_STOP';
  ['cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; }); s.flow.photoSent = true; s.flow.visual = { 0: 'MATCHES' };
  s.flow.step = 'payment'; a.saveShift(); a.render(); return 'OK'; })()`);
const setCount = (orderId, n) => js(`(function(){ var a = window.HSFApp; var s = ${findStop(orderId)}; s.flow.countDraft = { 0: '${n}' }; a.saveShift(); a.render(); return 1; })()`);
const screenText = async () => String(await js(`((document.getElementById('main') || document.body).innerText || '') + '\\n' + ((document.getElementById('actionbar') || {}).innerText || '')`));
const helpState = () => js(`(function(){ var h = document.querySelector('[data-wood-help]'); if (!h) return null;
  var a = h.querySelector('a, button'); var choice = document.querySelector('[data-wood-choice], [data-load-wood-choice]');
  var sec = choice && choice.querySelector('[data-v="MEXICAN"]');
  return { who: h.getAttribute('data-wood-help'), text: h.innerText.trim(), href: a && a.getAttribute('href'),
    tag: a && a.tagName, h: a ? Math.round(a.getBoundingClientRect().height) : 0,
    underSecondary: !!sec && sec.getBoundingClientRect().bottom <= h.getBoundingClientRect().top + 1 &&
      !choice.querySelector('[data-v="MEXICAN"] ~ .btn') }; })()`);
const sideways = () => js(`document.documentElement.scrollWidth > innerWidth + 1`);
const sync = async () => {
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
  await sleep(2500);
};

try {
  await chrome.goto(API + '/');
  await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(token)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${JSON.stringify(DAY)}, configured: true,
      settingsVersion: 3, driverName: ${JSON.stringify(DRIVER)}, loadLocation: 'The barn' }));
    return 1; })()`);
  await chrome.goto(API + '/?woodearly=' + Date.now());
  await sleep(2200);
  await sync();
  await chrome.setViewport(390, 844);
  ok('all three stops are on the phone', await js(`!!(${findStop(JUNIOR_ORDER)}) && !!(${findStop(CUSTOM_ORDER)}) && !!(${findStop(CHANGE_ORDER)})`));
  eq('the route carries no owner contact yet (Bray has not saved his number)', await js(`JSON.stringify(HSFApp.getShift().sharedRoute.ownerContact || null)`), 'null');

  console.log('\n== 2. right after "I\'m parked": Which wood are you stacking? ==');
  eq('Megan Whitfield: Drive there, the text sent', await atNavigate(JUNIOR_ORDER), 'OK');
  await sleep(600);
  eq('he taps I\'m parked', await click('#actionbar [data-act="rd-parked"]'), 'OK');
  await sleep(700);
  eq('  the next page is the wood, before the door', await stopVal(JUNIOR_ORDER, 's.flow.step'), 'wood');
  let t = await screenText();
  ok('  "Which wood are you stacking?" and the piece count changes with it', /Which wood are you stacking\?/.test(t) &&
    /The piece count is different for each wood/.test(t), t.slice(0, 400));
  ok('  Normal wood about 210 pieces, Secondary wood (bigger pieces) about 160, never "Mexican"', /Normal wood\s*About 210 pieces/.test(t) &&
    /Secondary wood\s*\(bigger pieces\)\s*About 160 pieces/.test(t) && !/Mexican/i.test(t), t.slice(0, 500));
  eq('  the order\'s wood (normal) pre-selected, he must tap', await js(`(function(){ var b = document.querySelector('[data-act="rd-wood-door"].btn--primary');
    return b ? b.getAttribute('data-v') + (b.querySelector('[data-wood-preselected]') ? '+' : '') : ''; })()`), 'NORMAL+');
  ok('  no main button: nothing goes on until he taps a wood', !(await js(`!!document.querySelector('#actionbar .rd-main')`)));
  ok('  "Step 2 of" (the wood is a page of the stop)', /Step 2 of \d+/.test(t), t.slice(0, 80));
  let h = await helpState();
  ok('  1. Bray\'s number not saved: "Not sure which wood? Call the owner." calls the phone\'s owner number', !!h && h.who === 'OWNER' &&
    h.text === 'Not sure which wood? Call the owner.' && h.tag === 'A' && /^tel:\+?\d{10,11}$/.test(h.href || ''), h);

  /* Bray saves his number in the Operator's Help; the held route picks it up on the next check, no new version. */
  const saved = await api('/api/operator/settings', { body: { key: 'owners', value: { ...ownersBefore, bray_phone: BRAY_FIXTURE } } });
  eq('Bray saves his number in the Operator', saved.data && saved.data.settings && saved.data.settings.bray_phone, BRAY_FIXTURE);
  const routeNow = await fetch(API + '/api/driver/route/current', { headers: { Authorization: 'Bearer ' + token } }).then((r) => r.json());
  eq('  the route sends it: owner_contact { Bray, his number }', routeNow.route && routeNow.route.owner_contact, { name: 'Bray', phone: BRAY_FIXTURE });
  await sync();
  await js(`HSFApp.render(); 1`); await sleep(500);
  h = await helpState();
  ok('  1. "Not sure which wood? Call Bray." under the secondary wood choice, a tel: link a thumb can hit', !!h && h.who === 'BRAY' &&
    h.text === 'Not sure which wood? Call Bray.' && h.href === 'tel:5550100199' && h.h >= 44 && h.underSecondary, h);
  ok('  nothing sideways at 390', !(await sideways()));
  await chrome.screenshot('woodearly-01-door-wood-390');

  await chrome.setViewport(320, 640);
  await js(`document.documentElement.style.fontSize='32px';1`); await sleep(500);
  const small = JSON.parse(String(await js(`JSON.stringify((function(){ var c = document.querySelector('[data-wood-choice="door"]'); var h = document.querySelector('[data-wood-help] a');
    var r = c.getBoundingClientRect(), hr = h.getBoundingClientRect();
    return { side: document.documentElement.scrollWidth > innerWidth + 1, inside: r.left >= -1 && r.right <= innerWidth + 1 && hr.right <= innerWidth + 1,
      callPx: parseFloat(getComputedStyle(h).fontSize) }; })())`)));
  ok('  at 320 px and 200% text: nothing sideways, the choice and the call inside the screen, the call grows with the text', !small.side && small.inside && small.callPx >= 30, small);
  await chrome.screenshot('woodearly-05-door-wood-320-200');
  await js(`document.documentElement.style.fontSize='';1`);
  await chrome.setViewport(390, 844); await sleep(400);

  eq('he taps Secondary wood', await click('[data-act="rd-wood-door"][data-v="MEXICAN"]'), 'OK');
  await sleep(700);
  eq('  recorded, and on to the door', await stopVal(JUNIOR_ORDER, `[s.flow.step, s.flow.woodDoor].join()`), 'door,MEXICAN');

  console.log('\n== 2. the stacking target is the secondary wood\'s ==');
  eq('the door pages said, he is at Stack and count', await toCount(JUNIOR_ORDER), 'OK');
  await sleep(700);
  t = await screenText();
  ok('  "This trip: 1 Junior · Secondary wood · about 160 pieces"', /This trip: 1 Junior · Secondary wood · about 160 pieces\./.test(t), t.slice(0, 300));
  eq('  the counter says "0 of 160"', String(await js(`((document.querySelector('[data-of]') || {}).textContent || '')`)), '0 of 160');
  ok('  no wood question here (it was asked at the door), never "Mexican"', !/Which wood/.test(t) && !/Mexican/i.test(t));
  await setCount(JUNIOR_ORDER, 182); await sleep(400);
  await chrome.screenshot('woodearly-02-stacking-secondary-390');
  eq('he taps 182 stacked', await click('#actionbar [data-act="rd-count-done"]'), 'OK');
  await sleep(700);
  ok('  5. no wood question after the stacking: straight on', await stopVal(JUNIOR_ORDER, `s.flow.step !== 'count' && !!s.flow.checks.delivered`), await stopVal(JUNIOR_ORDER, 's.flow.step'));
  eq('at payment', await toPayment(JUNIOR_ORDER), 'OK');
  await sleep(700);
  eq('  5. the payment page says the wood: "Secondary wood · 1 Junior, 182 pieces."', String(await js(`((document.querySelector('[data-pay-wood]') || {}).textContent || '')`)),
    'Secondary wood · 1 Junior, 182 pieces.');
  eq('  the package price does not change with the wood', String(await js(`((document.querySelector('.rd-money') || {}).textContent || '').trim()`)), '$' + dollars(juniorCents));
  await sync(); await sleep(1500);
  const jr = sql(`SELECT s.wood_type || '|' || COALESCE(s.wood_source,'') FROM route_stops s WHERE s.order_id = ${lit(JUNIOR_ORDER)} AND s.status != 'CANCELED' LIMIT 1`);
  eq('  the server remembers the stop as secondary wood, said at the door', jr, 'MEXICAN|DOOR');
  const note = sql(`SELECT COUNT(*) FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id WHERE s.order_id = ${lit(JUNIOR_ORDER)}
    AND e.event_type = 'NOTE' AND e.event_payload_json LIKE '%WOOD_AT_DOOR%' AND e.event_payload_json LIKE '%BEFORE_STACKING%' AND e.event_payload_json LIKE '%"wood_type":"MEXICAN"%'`);
  eq('  and the door answer is a NOTE event (WOOD_AT_DOOR, BEFORE_STACKING, MEXICAN)', note, '1');
  const del = sql(`SELECT COUNT(*) FROM completion_events e JOIN route_stops s ON s.id = e.route_stop_id WHERE s.order_id = ${lit(JUNIOR_ORDER)}
    AND e.event_type = 'DELIVERED' AND e.event_payload_json LIKE '%"wood_type":"MEXICAN"%' AND e.event_payload_json LIKE '%"wood_said":"DOOR"%'`);
  eq('  DELIVERED carries wood_type MEXICAN, said at the DOOR', del, '1');

  console.log('\n== 3. custom: the question after the final count, pre-selected from the door ==');
  eq('Graham Porter: Drive there', await atNavigate(CUSTOM_ORDER), 'OK');
  await sleep(500);
  eq('he taps I\'m parked', await click('#actionbar [data-act="rd-parked"]'), 'OK');
  await sleep(700);
  t = await screenText();
  ok('  the door asks the wood; a custom order shows what a Junior is in each', /Which wood are you stacking\?/.test(t) &&
    /A Junior is about 210 pieces/.test(t) && /A Junior is about 160 pieces/.test(t), t.slice(0, 400));
  eq('he taps Secondary wood', await click('[data-act="rd-wood-door"][data-v="MEXICAN"]'), 'OK');
  await sleep(500);
  eq('at the count', await toCount(CUSTOM_ORDER), 'OK');
  await sleep(500);
  await setCount(CUSTOM_ORDER, CUSTOM_COUNT); await sleep(400);
  eq('he taps Customer said stop: ' + CUSTOM_COUNT + ' stacked', await click('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'), 'OK');
  await sleep(700);
  t = await screenText();
  ok('  "Which wood did you stack?" right after the final count, "At the door you said secondary wood."', /Which wood did you stack\?/.test(t) &&
    /At the door you said secondary wood\./.test(t) && !/\$\d/.test(t) && !/Mexican/i.test(t), t.slice(0, 500));
  eq('  the door answer is pre-selected: one tap', await js(`(function(){ var b = document.querySelector('[data-act="rd-wood"].btn--primary'); return b ? b.getAttribute('data-v') : ''; })()`), 'MEXICAN');
  h = await helpState();
  ok('  1. "Not sure which wood? Call Bray." here too, under the secondary wood', !!h && h.who === 'BRAY' && h.underSecondary, h);
  ok('  nothing sideways at 390', !(await sideways()));
  await chrome.screenshot('woodearly-03-custom-confirm-390');
  eq('he taps it', await click('[data-act="rd-wood"].btn--primary'), 'OK');
  await sleep(600);
  eq('at payment', await toPayment(CUSTOM_ORDER), 'OK');
  await sleep(700);
  eq('  the total is ' + CUSTOM_COUNT + ' pieces on the secondary curve', String(await js(`((document.querySelector('.rd-money') || {}).textContent || '').trim()`)), '$' + dollars(customSecondary));
  eq('  "Priced at the secondary wood rate."', String(await js(`((document.querySelector('[data-pay-wood]') || {}).textContent || '')`)),
    CUSTOM_COUNT + ' pieces. Priced at the secondary wood rate.');

  console.log('\n== 4. a Sophomore changed to custom at the door, after its count ==');
  eq('Leah Donovan: Drive there', await atNavigate(CHANGE_ORDER), 'OK');
  await sleep(500);
  eq('he taps I\'m parked', await click('#actionbar [data-act="rd-parked"]'), 'OK');
  await sleep(600);
  eq('he confirms the pre-selected Normal wood', await click('[data-act="rd-wood-door"].btn--primary'), 'OK');
  await sleep(500);
  eq('  recorded as normal', await stopVal(CHANGE_ORDER, 's.flow.woodDoor'), 'NORMAL');
  eq('at the count', await toCount(CHANGE_ORDER), 'OK');
  await sleep(500);
  ok('  "Sophomore · Normal wood · about 70 pieces"', /Sophomore · Normal wood · about 70 pieces/.test(await screenText()));
  await setCount(CHANGE_ORDER, 70); await sleep(300);
  eq('he taps 70 stacked', await click('#actionbar [data-act="rd-count-done"]'), 'OK');
  await sleep(600);
  const past = await stopVal(CHANGE_ORDER, 's.flow.step');
  ok('  past the count (' + past + ')', past !== 'count' && past !== 'wood', past);
  /* Leah wants more: the driver switches the order to custom, priced by the count. */
  await js(`(function(){ var s = ${findStop(CHANGE_ORDER)}; window.location.hash = '#/change/' + s.id; HSFApp.render(); return 1; })()`);
  await sleep(600);
  eq('he opens SWITCH TO CUSTOM', await click('[data-act="change-type"][data-v="CUSTOM"]'), 'OK');
  await sleep(500);
  eq('he applies it (the next stop is fine)', await click('[data-act="change-apply"][data-v="YES"]'), 'OK');
  await sleep(700);
  eq('  4. back to the counter, the pieces kept, nothing final', await stopVal(CHANGE_ORDER, `[s.pkg, s.flow.step, !!s.flow.customFinal, s.flow.woodDoor].join()`),
    'CUSTOM,count,false,NORMAL');
  await setCount(CHANGE_ORDER, CHANGE_COUNT); await sleep(400);
  eq('he taps Customer said stop: ' + CHANGE_COUNT + ' stacked', await click('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'), 'OK');
  await sleep(700);
  t = await screenText();
  ok('  4. "Which wood did you stack?" before the total, the door\'s normal wood pre-selected', /Which wood did you stack\?/.test(t) &&
    /At the door you said normal wood\./.test(t) && !/\$\d/.test(t.slice(t.indexOf('Which wood did you stack?'))), t.slice(0, 400));
  eq('  normal pre-selected', await js(`(function(){ var b = document.querySelector('[data-act="rd-wood"].btn--primary'); return b ? b.getAttribute('data-v') : ''; })()`), 'NORMAL');
  ok('  Call Bray under the secondary wood', ((await helpState()) || {}).who === 'BRAY');
  await chrome.screenshot('woodearly-04-change-to-custom-390');
  eq('he taps Normal wood', await click('[data-act="rd-wood"][data-v="NORMAL"]'), 'OK');
  await sleep(600);
  eq('at payment', await toPayment(CHANGE_ORDER), 'OK');
  await sleep(700);
  eq('  the total is ' + CHANGE_COUNT + ' pieces on the normal curve', String(await js(`((document.querySelector('.rd-money') || {}).textContent || '').trim()`)), '$' + dollars(changeNormal));

  console.log('\n== the barn question has the call too ==');
  await js(`(function(){ window.location.hash = '#/loadwood/1'; HSFApp.render(); return 1; })()`);
  await sleep(600);
  t = await screenText();
  ok('  "Which wood is on the truck?" Normal first, then Secondary, never "Mexican"', /Which wood is on the truck\?/.test(t) &&
    /NORMAL WOOD[\s\S]*SECONDARY WOOD/.test(t) && !/Mexican/i.test(t), t.slice(0, 300));
  h = await helpState();
  ok('  1. "Not sure which wood? Call Bray." under the secondary wood', !!h && h.who === 'BRAY' && h.href === 'tel:5550100199' && h.underSecondary, h);
  ok('  nothing sideways', !(await sideways()));
  await chrome.screenshot('woodearly-06-barn-wood-390');

  console.log('\n== no phone number is in the shipped app ==');
  const appJs = await fetch(API + '/app.js').then((r) => r.text());
  ok('  Bray\'s number reached the phone with the route, never in app.js', appJs.indexOf('0100199') === -1 && appJs.indexOf('Call Bray') !== -1);
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  try { await chrome.close(); } catch {}
  await api('/api/operator/settings', { body: { key: 'owners', value: ownersBefore } }).catch(() => null);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
