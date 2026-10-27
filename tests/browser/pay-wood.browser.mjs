/* ZELLE TO THE EMAIL, AND THE WOOD BEFORE THE TOTAL (pay-wood-1, Operator 5.0H.148.0 / Driver 4.27.0 / hsf-driver-v99;
 * wood-early-1, Driver 4.27.1 / v100: the package's payment line says the wood, and the Call Bray hint).
 *
 * Owner, Sun 2026-10-25, two things, on the real app with a real synced route, at 390 px:
 *
 *   ZELLE  customers sent Zelle to our texting number, which Chase refuses (a VoIP line): pending, then cancelled after
 *          14 days. The Zelle code screen is the bank's QR for highschool.firewood@gmail.com, the amount, and under it
 *          "Send to highschool.firewood@gmail.com" with the email big and a copy button. No phone number anywhere on it.
 *          cash-first-1 (owner Tue 2026-10-27, Driver 4.28.0 / v101): the payment page says "Ask for cash first. Venmo or
 *          Zelle only if they have no cash." and the ETA text he sends carries "We prefer cash, paid to me once it's
 *          delivered." on its own line, no Zelle.
 *   WOOD   on a custom order, after he enters the final count and BEFORE the total, one required question: "Which wood
 *          did you stack?" Normal wood / Secondary wood (bigger pieces), the truck's wood pre-selected, no dollar amount,
 *          nothing final until he taps. The payment screen then shows the total in that wood's curve and "Priced at the
 *          secondary wood rate". Never "Mexican" on any of these screens.
 *
 * The owner's screenshots are written to tests/browser/artifacts/ as payr-01-zelle-payment-390.png,
 * payr-02-wood-question-390.png and payr-03-total-after-wood-390.png. The customers have believable made-up names
 * (owner rule 2026-10-22), invented streets and 555-01xx-style numbers.
 *
 *     node tests/browser/pay-wood.browser.mjs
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
const COUNTED = 165;
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9731, count: 1 });
const DRIVER = 'Tyler Brooks';
const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 017-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const token = dv.data && dv.data.device_token;
ok('a paired phone exists', !!token, dv.status);
await api('/api/operator/trucks', { body: { driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'pay-wood fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: dv.data.driver_id, response: 'YES' } });
const w = await api('/api/operator/wood-type', { body: { date: DAY, wood_type: 'MEXICAN' } });
eq('the Operator sets the secondary wood going out that day', w.data && w.data.day && w.data.day.wood_type, 'MEXICAN');
const mk = async (name, n, items) => {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'payr-' + n + '-' + stamp, customer_name: name,
    phone: '(555) 01' + n + '-' + stamp.slice(-4), address: (100 + Number(stamp.slice(-3))) + ' Zzlarkspur Hollow ' + n + ' Way, Cumming', service: 'STACKED',
    requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items } });
  return o.data && o.data.order_id;
};
const ZELLE_ORDER = await mk('Daniel Prescott', 3, [{ package: 'JUNIOR', quantity: 1 }]);
const WOOD_ORDER = await mk('Caroline Ashby', 4, [{ package: 'CUSTOM', quantity: 1, custom_pieces: 150 }]);
ok('a Junior and a custom order exist', !!ZELLE_ORDER && !!WOOD_ORDER);
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the day is approved and sent', ap.ok, { status: ap.status, data: ap.data && ap.data.reason });
const priceOf = async (pieces, wood) => Number((await api('/api/operator/price', { body: {
  items: [{ package: 'CUSTOM', quantity: 1, custom_pieces: pieces }], service: 'STACKED', wood_type: wood } })).data.amount_due_cents);
const secondaryCents = await priceOf(COUNTED, 'MEXICAN'), normalCents = await priceOf(COUNTED, 'NORMAL');
ok(COUNTED + ' secondary pieces cost more than ' + COUNTED + ' normal ones (bigger pieces)', secondaryCents > normalCents, { secondaryCents, normalCents });

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${JSON.stringify(sel)});
  if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const findStop = (orderId) => `(HSFApp.getShift().stops || []).find(function (x) { return x.sharedOrderId === ${JSON.stringify(orderId)}; })`;
const atStep = (orderId, step, extra = '') => js(`(function(){
  var a = window.HSFApp; var sh = a.getShift();
  if (!sh.startedAt) sh.startedAt = Date.now();
  (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
  sh.startRouteSent = true; sh.truckConfirmed = true;
  var s = ${findStop(orderId)}; if (!s) return 'NO_STOP';
  s.flow.parked = true; s.flow.present = true; s.flow.cardReviewed = true; s.flow.enoughWood = true;
  s.flow.etaTextSent = true; s.flow.startedDriving = true;
  s.flow.arrivedAt = Date.now() - 900000; s.flow.serviceStartedAt = Date.now() - 900000;
  ['placement','agenda','moisture'].forEach(function (k) { s.flow.checks[k] = true; });
  ${extra}
  s.flow.step = ${JSON.stringify(step)};
  a.saveShift(); window.location.hash = '#/stop/' + s.id; a.render(); return 'OK'; })()`);
const screenText = async () => String(await js(`((document.getElementById('main') || document.body).innerText || '') + '\\n' + ((document.getElementById('actionbar') || {}).innerText || '')`));

try {
  await chrome.goto(API + '/');
  await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${JSON.stringify(token)});
    /* An older phone that saved the texting number as its Zelle recipient: the app replaces it with the email. */
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${JSON.stringify(DAY)}, configured: true,
      settingsVersion: 3, driverName: ${JSON.stringify(DRIVER)}, loadLocation: 'The barn', zelleRecipient: '(404) 698-1463' }));
    return 1; })()`);
  await chrome.goto(API + '/?payr=' + Date.now());
  await sleep(2200);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
  await sleep(3000);
  await chrome.setViewport(390, 844);
  eq('the phone\'s saved Zelle recipient is the email now', await js(`JSON.parse(localStorage.getItem('hsf_driver_settings_v1')).zelleRecipient`), 'highschool.firewood@gmail.com');
  ok('both stops are on the phone', await js(`!!(${findStop(ZELLE_ORDER)}) && !!(${findStop(WOOD_ORDER)})`));

  console.log('\n== ZELLE: the code screen ==');
  const eta = String(await js(`(function(){ var s = ${findStop(ZELLE_ORDER)}; return HSF.MESSAGES.preArrival({ partOfDay: 'morning', title: s.title, name: s.name,
    driver: 'Tyler', eta: '10:05 AM', pays: true }); })()`));
  ok('cash-first-1: the ETA text says we prefer cash, on its own line, and nothing about Zelle', /\n\nWe prefer cash, paid to me once it's delivered\.$/.test(eta) && !/Zelle/.test(eta), eta);
  eq('Daniel Prescott is at payment', await atStep(ZELLE_ORDER, 'payment', `['delivered','neat','cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.loads[0] = [210]; s.flow.visual = { 0: 'MATCHES' }; s.flow.photoSent = true;`), 'OK');
  await sleep(700);
  ok('cash-first-1: the payment page tells him to ask for cash first', /Ask for cash first\. Venmo or Zelle only if they have no cash\./.test(await screenText()));
  eq('he taps Zelle', await click('[data-act="pay-method"][data-v="ZELLE"]'), 'OK');
  await sleep(900);
  const code = JSON.parse(String(await js(`JSON.stringify((function(){ var c = document.querySelector('[data-pay-code="ZELLE"]'); if (!c) return null;
    var q = c.querySelector('img.paycode-qr'), e = c.querySelector('.paycode-email'), b = c.querySelector('[data-act="copy-zelle"]');
    var r = c.getBoundingClientRect(), br = b ? b.getBoundingClientRect() : null;
    return { full: r.left <= 0 && r.top <= 0 && r.width >= innerWidth - 1, qrOk: !!q && q.complete && q.naturalWidth > 100, qrSrc: q && q.getAttribute('src'),
      email: e && e.textContent, emailPx: e ? parseFloat(getComputedStyle(e).fontSize) : 0,
      emailLines: e ? Math.round(e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight)) : 0, line: (c.querySelector('[data-zelle-to]') || {}).textContent,
      copyH: br ? Math.round(br.height) : 0, copyText: b && b.textContent, text: c.innerText,
      buttons: Array.prototype.map.call(c.querySelectorAll('button'), function (x) { return x.textContent.trim(); }), sideways: document.documentElement.scrollWidth > innerWidth + 1 }; })())`)));
  ok('the Zelle code is up, full screen, the QR loaded', !!code && code.full && code.qrOk && code.qrSrc === './assets/img/qr-zelle.png', code);
  eq('  under it: Send to highschool.firewood@gmail.com (cash-first-1: no "NOT our phone number" for the customer)', code && code.line, 'Send to highschool.firewood@gmail.com');
  ok('  the email itself big (20 px or more at 390) and on one line', !!code && code.email === 'highschool.firewood@gmail.com' && code.emailPx >= 20 && code.emailLines === 1, code);
  ok('  a copy button, a full tap target', !!code && code.copyText === 'Copy the email' && code.copyH >= 44, code);
  ok('  no phone number anywhere on it', !!code && !/\(?404\)?[ -.]?698|698-1463|\d{3}[ -.]\d{4}/.test(code.text), code && code.text);
  eq('  the buttons: copy, then Paid, continue, then Paying another way?', code && code.buttons, ['Copy the email', 'Paid, continue', 'Paying another way?']);
  ok('  nothing sideways at 390', !!code && !code.sideways, code);
  /* The QR's own payload, when this Chrome can read QR codes (macOS Chrome has BarcodeDetector). */
  const payload = String(await js(`(function(){ if (!('BarcodeDetector' in window)) return Promise.resolve('NO_DETECTOR');
    var img = document.querySelector('[data-pay-code] img.paycode-qr');
    return new BarcodeDetector({ formats: ['qr_code'] }).detect(img).then(function (r) { return r.length ? r[0].rawValue : 'NONE'; }, function () { return 'ERR'; }); })()`));
  if (/^(NO_DETECTOR|ERR)$/.test(payload)) console.log('   (QR payload not read: ' + payload + ' in this Chrome)');
  else {
    /* Zelle's own enrolment link: https://enroll.zellepay.com/qr-codes?data=<base64 JSON with the token and the name>. */
    let z = null;
    try { z = JSON.parse(Buffer.from(new URL(payload).searchParams.get('data'), 'base64').toString('utf8')); } catch { z = null; }
    ok('  the QR is Zelle\'s own code for the email (token highschool.firewood@gmail.com, HIGH SCHOOL FIREWOOD LLC)',
      /^https:\/\/enroll\.zellepay\.com\/qr-codes\?/.test(payload) && !!z && z.token === 'highschool.firewood@gmail.com' &&
      z.name === 'HIGH SCHOOL FIREWOOD LLC', { payload: payload.slice(0, 80), z });
  }
  await chrome.screenshot('payr-01-zelle-payment-390');
  await chrome.setViewport(320, 640); await sleep(400);
  ok('  at 320: nothing sideways, the email whole, Paid, continue on screen', await js(`(function(){ var c = document.querySelector('[data-pay-code]');
    var b = c.querySelector('[data-act="pay-code-paid"]').getBoundingClientRect(), e = c.querySelector('.paycode-email').getBoundingClientRect();
    return document.documentElement.scrollWidth <= innerWidth + 1 && b.right <= innerWidth + 1 && b.left >= -1 && e.right <= innerWidth + 1; })()`));
  await chrome.setViewport(390, 844); await sleep(400);
  eq('he taps Paid, continue', await click('[data-act="pay-code-paid"]'), 'OK');
  await sleep(600);
  ok('the payment page says Zelle goes to the email, never our phone number', /Zelle goes to highschool\.firewood@gmail\.com, never our phone number\./.test(await screenText()));
  /* wood-early-1 (owner 2026-10-26): a package's payment page says the wood it was stacked in; the package price stays. */
  eq('  wood-early-1: the payment page says the wood: "Secondary wood · 1 Junior, 210 pieces."',
    String(await js(`((document.querySelector('[data-pay-wood]') || {}).textContent || '')`)), 'Secondary wood · 1 Junior, 210 pieces.');

  console.log('\n== WOOD: the question after the final count, before the total ==');
  eq('Caroline Ashby is at the count', await atStep(WOOD_ORDER, 'count', `s.flow.loads[0] = []; s.flow.adj[0] = 0; s.flow.customFinal = false;
    s.flow.countDraft = { 0: '${COUNTED}' };`), 'OK');
  await sleep(700);
  ok('the count page is the counter, no wood question yet, never "Mexican"', /How many did you stack\?/.test(await screenText()) &&
    !/Which wood/.test(await screenText()) && !/Mexican/i.test(await screenText()));
  eq('he taps Customer said stop: ' + COUNTED + ' stacked', await click('#actionbar [data-act="rd-count-done"][data-v="CUSTOMER_SAID_STOP"]'), 'OK');
  await sleep(700);
  const q = await screenText();
  ok('"Which wood did you stack?", with his count', /Which wood did you stack\?/.test(q) && new RegExp('You stacked ' + COUNTED + ' pieces').test(q), q.slice(0, 400));
  ok('  Normal wood / Secondary wood (bigger pieces), never "Mexican", no dollar amount', /Normal wood/.test(q) && /Secondary wood/.test(q) &&
    /bigger pieces/.test(q) && !/Mexican/i.test(q) && !/\$\d/.test(q), q.slice(0, 500));
  eq('  the truck\'s wood (secondary) pre-selected, he must tap', await js(`(function(){ var b = document.querySelector('[data-act="rd-wood"].btn--primary');
    return b ? b.getAttribute('data-v') + (b.querySelector('[data-wood-preselected]') ? '+' : '') : ''; })()`), 'MEXICAN+');
  eq('  nothing final, nothing delivered yet', await js(`(function(){ var s = ${findStop(WOOD_ORDER)}; return [s.flow.step, !!s.flow.customFinal, !!s.flow.checks.delivered].join(); })()`),
    'count,false,false');
  /* wood-early-1: "Not sure which wood? Call ..." under the secondary wood, a call he can tap (Bray's number from the
     route when saved in the Operator, else the phone's owner number). */
  const help = JSON.parse(String(await js(`JSON.stringify((function(){ var h = document.querySelector('[data-wood-help]'); var a = h && h.querySelector('a');
    return h ? { who: h.getAttribute('data-wood-help'), text: h.innerText.trim(), href: a && a.getAttribute('href') } : null; })())`)));
  ok('  wood-early-1: "Not sure which wood? Call ..." under the choice, a tel: link', !!help && /^Not sure which wood\? Call (Bray|the owner)\.$/.test(help.text) &&
    /^tel:/.test(help.href || ''), help);
  await chrome.screenshot('payr-02-wood-question-390');
  eq('he taps Secondary wood', await click('[data-act="rd-wood"][data-v="MEXICAN"]'), 'OK');
  await sleep(700);
  eq('  the count is final, recorded as secondary wood, on to the after photo', await js(`(function(){ var s = ${findStop(WOOD_ORDER)};
    return [s.flow.step, !!s.flow.customFinal, !!s.flow.checks.delivered, s.woodType].join(); })()`), 'photo,true,true,MEXICAN');
  await js(`(function(){ var a = window.HSFApp; var s = ${findStop(WOOD_ORDER)};
    s.flow.checks.cleanup = true; s.flow.checks.photo = true; s.flow.photoSent = true; s.flow.checks.shown = true; s.flow.step = 'payment';
    a.saveShift(); a.render(); return 1; })()`);
  await sleep(700);
  const total = String(await js(`((document.querySelector('.rd-money') || {}).textContent || '').trim()`));
  eq('the total is ' + COUNTED + ' pieces on the secondary wood curve', total, '$' + dollars(secondaryCents));
  ok('  not the normal wood price', total !== '$' + dollars(normalCents), total);
  eq('  "Priced at the secondary wood rate."', String(await js(`((document.querySelector('[data-pay-wood]') || {}).textContent || '')`)),
    COUNTED + ' pieces. Priced at the secondary wood rate.');
  ok('  never "Mexican"', !/Mexican/i.test(await screenText()));
  await chrome.screenshot('payr-03-total-after-wood-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + JSON.stringify(String(e && e.message || e)));
} finally {
  try { await chrome.close(); } catch {}
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
