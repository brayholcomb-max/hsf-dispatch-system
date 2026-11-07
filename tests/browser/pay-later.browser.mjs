/* CUSTOMER NOT HOME / WILL PAY LATER, ON THE REAL APPS (pay-later-1, Operator 5.0H.168.0 / Driver 4.36.0 / hsf-driver-v113).
 *
 * Owner (Bray, 2026-11-07): Alton Hixon's customer was not home and "he couldn't select an option that said they didn't
 * pay"; the done text should ask "how would you like to pay? We can send you a QR code"; and "it was probably more
 * important to get the review".
 *
 *   DRIVER (390 px)  at the door: the payment page offers "Customer not home / will pay later" after the five choices;
 *                    on the not-home path it leads, above them. One tap: "Not home, will pay later", Next says
 *                    "Will pay later" and is enabled. The PAYMENT goes out UNPAID with pay_later.
 *                    The last page: the thank-you says "this is Alton with High School Firewood", the total, and ENDS
 *                    with "How would you like to pay? We prefer cash, but we can send you a Zelle or Venmo QR code.";
 *                    the review link is its own text right under it (the link alone on its last line); one tap sends
 *                    the Zelle or Venmo code (share sheet with the image; without one, the code full screen).
 *                    "I sent the thank-you" records PAY_ASK_SENT. Help has "Send a payment code".
 *   SERVER           payment_status UNPAID, the ledger UNPAID with $0 received, the owners' problem says why.
 *   OPERATOR (390)   TODAY's Still owed carries it at once; the row says "Not home, will pay later", the phone, the
 *                    driver's ask, and Lyle's reminder ready to copy for the day it is due.
 *
 * Screenshots (believable made-up names): tests/browser/artifacts/pay-later-01-payment-at-door-390.png,
 * pay-later-02-payment-not-home-390.png, pay-later-03-chosen-390.png, pay-later-04-done-texts-390.png,
 * pay-later-05-code-full-screen-390.png, pay-later-06-today-390.png, pay-later-07-still-owed-390.png.
 *
 *     node tests/browser/pay-later.browser.mjs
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
const J = JSON.stringify;
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + J(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + J(a), J(a) === J(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined ? d.data : d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const DRIVER = 'Alton Pelham ' + stamp;
const CUSTOMER = 'Brian Hartwell';
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 9711, count: 1 });
const dv = await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 016-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
const DRV = dv.data && dv.data.driver_id, TOKEN = dv.data && dv.data.device_token;
ok('the world: a paired phone', !!TOKEN, dv.status);
await api('/api/operator/trucks', { body: { driver_id: DRV, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'pay-later fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: DRV, response: 'YES' } });
const PHONE = '(555) 017-' + stamp.slice(-4);
const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'pl-' + stamp, customer_name: CUSTOMER,
  phone: PHONE, address: '61 Invented Pine Ct, Cumming', service: 'STACKED', payment_preference: 'CASH',
  requested_date: DAY, planned_date: DAY, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
const ORDER = o.data && o.data.order_id;
ok('the world: a Junior order', !!ORDER, o.data);
const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the world: its day is approved and sent', ap.ok, { status: ap.status });
const STOP = sql(`SELECT id FROM route_stops WHERE order_id = ${lit(ORDER)} AND status != 'CANCELED'`);
const DUE = Number(sql(`SELECT finalized_amount_cents FROM route_stops WHERE id = ${lit(STOP)}`));
const DUE$ = '$' + (DUE % 100 ? (DUE / 100).toFixed(2) : String(DUE / 100));

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${J(sel)}); if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const has = (sel) => js(`!!document.querySelector(${J(sel)})`);
const waitFor = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`!!(${expr})`)) return true; await sleep(250); } return false; };
const screenText = () => js(`(function(){ return ((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' '); })()`).then(String);
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
const mainBtn = () => js(`(function(){ var b = document.querySelector('#actionbar .rd-main'); return J2({ act: b && b.getAttribute('data-act'), text: b && b.textContent.trim(), off: !!(b && b.disabled) }); function J2(x){ return JSON.stringify(x); } })()`).then((t) => JSON.parse(String(t)));
const stopJs = (body) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${J(ORDER)}; }); if (!s) return 'NO_STOP'; ${body} })()`);
const shot = async (name) => { await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 7000); await sleep(250); await chrome.screenshot(name); };

try {
  /* ================================================================ DRIVER */
  console.log('\n== Driver: the payment page ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/'); await sleep(900);
  await js(`(function(){ try { localStorage.clear(); } catch (e) {}
    localStorage.setItem('hsfDriverDeviceToken_v1', ${J(TOKEN)});
    localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(DAY)}, configured: true, settingsVersion: 3,
      driverName: ${J(DRIVER)}, loadLocation: 'Ball Ground' })); return 1; })()`);
  await chrome.goto(API + '/?pl=' + Date.now()); await sleep(2200);
  await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`);
  await sleep(3000);
  eq('the stop is on the phone', await stopJs(`return s.sharedStopId || 'NO_SHARED_ID';`), STOP);
  ok('Driver build 4.36.0', /APP_BUILD = 'Driver build 4\.36\.0'/.test(await (await fetch(API + '/app.js')).text()));

  /* At the door: the customer answered, the wood is stacked, the payment step. */
  await stopJs(`if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    s.flow.etaTextSent = true; s.flow.startedDriving = true; s.flow.enoughWood = true; s.flow.parked = true; s.flow.present = true;
    s.flow.cardReviewed = true; s.flow.agendaSaid = 'YES'; s.flow.arrivedAt = Date.now() - 1800000; s.flow.serviceStartedAt = Date.now() - 1800000;
    ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (k) { s.flow.checks[k] = true; });
    s.flow.loads[0] = [210]; s.flow.visual = ['MATCHES']; s.flow.photoSent = true; s.flow.woodDoor = String(s.woodType || 'NORMAL').toUpperCase();
    s.result.payMethod = ''; s.flow.payAutoSkip = true; s.flow.step = 'payment';
    a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
  await sleep(700);
  const door = JSON.parse(String(await js(`JSON.stringify((function(){ var pl = document.querySelector('[data-act="pay-later"]'); var ch = document.querySelector('.rd-choices');
    return { label: pl ? pl.textContent.trim() : null, five: [].map.call(document.querySelectorAll('.rd-choice[data-act="pay-method"]'), function (b) { return b.textContent.trim(); }),
      after: !!(pl && ch && (ch.compareDocumentPosition(pl) & Node.DOCUMENT_POSITION_FOLLOWING)) }; })())`)));
  eq('at the door: "Customer not home / will pay later"', door.label, 'Customer not home / will pay later');
  eq('  the five choices are unchanged', door.five, ['Cash', 'Check', 'Venmo', 'Zelle', 'Didn’t pay']);
  ok('  and it comes after them', door.after, door);
  eq('  nothing sideways at 390', await sideways(), false);
  await shot('pay-later-01-payment-at-door-390');

  await stopJs(`s.flow.present = false; s.flow.step = 'payment'; a.saveShift(); a.render(); return 'OK';`);
  await sleep(500);
  const away = JSON.parse(String(await js(`JSON.stringify((function(){ var pl = document.querySelector('[data-act="pay-later"]'); var ch = document.querySelector('.rd-choices');
    return { label: pl ? pl.textContent.trim() : null, before: !!(pl && ch && (ch.compareDocumentPosition(pl) & Node.DOCUMENT_POSITION_PRECEDING)),
      or: /Or, if Brian paid:/.test(document.getElementById('main').innerText) }; })())`)));
  ok('nobody home: it LEADS, above the five ("Or, if Brian paid:")', away.label === 'Customer not home / will pay later' && away.before && away.or, away);
  const m0 = await mainBtn();
  ok('  Next stays grey until he answers', m0.off, m0);
  await shot('pay-later-02-payment-not-home-390');

  eq('he taps it', await click('[data-act="pay-later"]'), 'OK'); await sleep(500);
  const chosen = await screenText();
  ok('  one line: "Paid: Not home, will pay later" with Change', /Paid: Not home, will pay later/.test(chosen) && await has('[data-pay-chosen="UNPAID"] [data-act="pay-method-change"]'), chosen.slice(0, 400));
  ok('  says what happens next', await has('[data-pay-later-note]'), chosen.slice(0, 400));
  const m1 = await mainBtn();
  eq('  the main button: "Will pay later", enabled', [m1.text, m1.off], ['Will pay later', false]);
  eq('  the phone holds UNPAID + payLater', await stopJs(`return s.result.payMethod + '|' + s.result.payLater;`), 'UNPAID|true');
  await shot('pay-later-03-chosen-390');

  /* TEXT THEM THE PAY LINK (Bowman, 11/7). This phone has no Venmo handle: Zelle only, never a guessed recipient. */
  const zOnly = String(await js(`(document.querySelector('[data-pay-link] textarea') || {}).value || ''`));
  ok('the pay link text, no Venmo handle on this phone: Zelle only, the total, Zelle first, the official email', zOnly.length > 0 && !/venmo/i.test(zOnly) &&
    zOnly.includes('Your total is ' + DUE$ + '. Since you weren\'t home, Zelle is easiest.') && /Zelle: highschool\.firewood@gmail\.com/.test(zOnly) && !/cash/i.test(zOnly), zOnly);
  /* The owner sets the official handle on the phone (Settings, "Venmo recipient name"); a test handle here. */
  await js(`(function(){ var k = 'hsf_driver_settings_v1'; var st = JSON.parse(localStorage.getItem(k) || '{}'); st.venmoHandle = '@HSF-Test-Handle';
    localStorage.setItem(k, JSON.stringify(st)); return 1; })()`);
  await chrome.goto(API + '/?pl2=' + Date.now()); await sleep(2500);
  await stopJs(`s.flow.payLinkText = null; location.hash = '#/stop/' + s.id; a.render(); return 'OK';`); await sleep(600);
  const plink = String(await js(`(document.querySelector('[data-pay-link] textarea') || {}).value || ''`));
  const linkLines = plink.split('\n');
  ok('with the official handle: "Since you weren\'t home, Zelle or Venmo is easiest", Zelle, then the Venmo link alone on the last line',
    /^Hi Mr\. Hartwell, this is Alton with High School Firewood\. Your firewood is delivered\. Sorry we missed you!/.test(plink) &&
    plink.includes('Your total is ' + DUE$ + '. Since you weren\'t home, Zelle or Venmo is easiest.') &&
    linkLines[linkLines.length - 1] === 'https://venmo.com/u/HSF-Test-Handle' && linkLines[linkLines.length - 3] === 'Or pay with Venmo here:', plink);
  ok('  under 600 characters, plain quotes, no em dash, a blank line between lines', plink.length < 600 && !/[\u2014\u2013\u2018\u2019\u201c\u201d]/.test(plink) &&
    !/[^\n]\n[^\n]/.test(plink), { n: plink.length, plink });
  await js(`(function(){ try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function () { return Promise.resolve(); } } }); } catch (e) {}
    if (window.HSFApp.clearSmsForTest) window.HSFApp.clearSmsForTest(); return 1; })()`);
  eq('Text them the pay link', await click('[data-pay-link] [data-act="rd-pay-link-text"]'), 'OK'); await sleep(700);
  const sms = String(await js(`(window.HSFApp.lastSmsUrl && window.HSFApp.lastSmsUrl()) || ''`));
  const digits = PHONE.replace(/\D/g, '');
  ok('  it opens Messages to the customer\'s number with the words filled in', sms.indexOf('sms:' + digits) === 0 &&
    decodeURIComponent(sms.split('body=')[1] || '') === plink, sms.slice(0, 160));
  eq('I sent the pay link', await click('[data-pay-link] [data-act="rd-pay-link-sent"]'), 'OK'); await sleep(500);
  ok('  the tick says when', /I sent the pay link \(\d{1,2}:\d\d/.test(await screenText()), (await screenText()).slice(0, 500));
  await shot('pay-later-03b-pay-link-390');
  eq('Will pay later', await click('#actionbar [data-act="step-next"]'), 'OK'); await sleep(900);
  ok('  the PAYMENT milestone left the phone', await stopJs(`return !!s.flow.paymentRecordedAt;`), await stopJs(`return JSON.stringify(s.flow.step);`));

  console.log('\n== Driver: the last page, the texts ==');
  await stopJs(`s.result.reviewOutcome = 'NOT ASKED'; s.result.issue = 'Nobody home'; s.flow.pulledAway = true; s.flow.step = 'complete';
    a.saveShift(); a.render(); return 'OK';`);
  await sleep(1200);
  const thanks = String(await js(`(document.querySelector('textarea[data-bind$=".flow.thankYouText"]') || {}).value || ''`));
  ok('the thank-you: "Hi Mr. Hartwell, this is Alton with High School Firewood." and "Sorry we missed you!"',
    /^Hi Mr\. Hartwell, this is Alton with High School Firewood\. Your firewood delivery is complete\. Sorry we missed you!/.test(thanks), thanks);
  ok('  the pay link went: it ENDS with the total and points at the link (no second ask)', thanks.endsWith('Your total is ' + DUE$ + '. The Zelle and Venmo details are in my earlier text.'), thanks);
  ok('  a blank line between lines; no em dash, no curly quotes, no "barn", no link in it', !/[^\n]\n[^\n]/.test(thanks) && !/[—–‘’“”]/.test(thanks) &&
    !/\bbarn\b/i.test(thanks) && !/https?:/.test(thanks), thanks);
  const link = String(await js(`(document.querySelector('[data-review-link-text] textarea') || {}).value || ''`));
  const lastLine = link.split('\n').pop();
  ok('the review link is its own text right under it, the link alone on its last line', /^If you are willing to leave us a review, it means a lot to our students\. Here is the link:\n\nhttps?:\/\/\S+$/.test(link) &&
    /^https?:\/\/\S+$/.test(lastLine), link);
  ok('  and it stands out ("Next, the review link. It matters most.")', /Next, the review link\. It matters most\./.test(await screenText()));
  ok('the Zelle and Venmo codes are one tap each', await has('[data-pay-codes] [data-act="rd-pay-qr"][data-v="zelle"]') && await has('[data-pay-codes] [data-act="rd-pay-qr"][data-v="venmo"]'));
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`(function(){ var t = document.querySelector('textarea[data-bind$=".flow.thankYouText"]'); if (t) t.scrollIntoView({ block: 'start' }); window.scrollBy(0, -70); return 1; })()`);
  await shot('pay-later-04-done-texts-390');

  /* No share sheet in this browser: the code opens full screen, to screenshot. */
  await js(`(function(){ navigator.canShare = function () { return false; }; return 1; })()`);
  eq('Send the Zelle code (no share sheet here)', await click('[data-pay-codes] [data-act="rd-pay-qr"][data-v="zelle"]'), 'OK'); await sleep(700);
  ok('  the Zelle code opens full screen', await waitFor(`document.getElementById('modalBackdrop') && !document.getElementById('modalBackdrop').hidden && document.querySelector('#modalBackdrop img[src*="qr-zelle"]')`, 4000));
  await shot('pay-later-05-code-full-screen-390');
  await js(`(function(){ var b = document.getElementById('modalBackdrop'); if (b) b.hidden = true; return 1; })()`);
  await sleep(500);
  /* A phone that can share a picture: the image and one line of words go to his texting app. */
  await js(`(function(){ window.__shared = null; navigator.canShare = function () { return true; };
    navigator.share = function (d) { window.__shared = { n: (d.files || []).length, type: d.files && d.files[0] && d.files[0].type, name: d.files && d.files[0] && d.files[0].name, text: d.text }; return Promise.resolve(); };
    return 1; })()`);
  await stopJs(`a.render(); return 'OK';`); await sleep(800);
  eq('Send the Venmo code (share sheet)', await click('[data-pay-codes] [data-act="rd-pay-qr"][data-v="venmo"]'), 'OK'); await sleep(500);
  const shared = JSON.parse(String(await js(`JSON.stringify(window.__shared)`)));
  ok('  the Venmo code image goes out with one line: the total, thank you', shared && shared.n === 1 && shared.type === 'image/png' && /venmo/.test(shared.name) &&
    /^Here is our Venmo code/.test(shared.text) && shared.text.includes('Your total is ' + DUE$ + '.') && !/[—–]/.test(shared.text), shared);

  eq('I sent the thank-you', await click('[data-act="flow-absent-check"][data-key="thankYouSent"]'), 'OK'); await sleep(500);
  eq('I sent the review link', await click('[data-act="rd-review-link-sent"]'), 'OK'); await sleep(400);
  eq('Finish the stop', await click('#actionbar [data-act="finish-stop"]'), 'OK'); await sleep(1200);
  eq('  the stop is done on the phone', await stopJs(`return s.status;`), 'COMPLETE');

  console.log('\n== Server: owed, never paid ==');
  await js(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
  let rev = '';
  for (let t = 0; t < 30 && !rev; t++) {
    await sleep(1000);
    if (t % 5 === 4) await js(`(function(){ try { if (HSF.shared.flush) HSF.shared.flush(); } catch (e) {} return 1; })()`);
    rev = sql(`SELECT status || '|' || amount_cents || '|' || received_cents FROM revenue_entries WHERE route_stop_id = ${lit(STOP)} AND status <> 'VOID'`);
  }
  eq('the ledger: UNPAID, the amount due, $0 received', rev, 'UNPAID|' + DUE + '|0');
  eq('payment_status: UNPAID, no amount', sql(`SELECT method || '|' || COALESCE(verified_amount_cents, 'null') FROM payment_status WHERE route_stop_id = ${lit(STOP)}`), 'UNPAID|null');
  eq('the PAYMENT says pay_later', sql(`SELECT json_extract(event_payload_json, '$.pay_later') || '|' || json_extract(event_payload_json, '$.unpaid_reason') FROM completion_events
    WHERE route_stop_id = ${lit(STOP)} AND event_type = 'PAYMENT' ORDER BY server_received_at DESC LIMIT 1`), '1|NOT_HOME_PAY_LATER');
  let ask = '';
  for (let t = 0; t < 3 && !ask; t++) { ask = sql(`SELECT COUNT(*) FROM completion_events WHERE route_stop_id = ${lit(STOP)} AND event_type = 'NOTE' AND event_payload_json LIKE '%PAY_ASK_SENT%'`); if (ask === '0') { ask = ''; await sleep(1000); } }
  eq('the thank-you pointed at the pay link, so no second ask was recorded (the link is the ask)', ask, '');
  eq('NOT an unpaid-at-the-door alarm (no UNPAID problem on the stop)', sql(`SELECT COUNT(*) FROM exceptions WHERE route_stop_id = ${lit(STOP)} AND resolved = 0 AND type = 'UNPAID'`), '0');
  eq('the pay link is recorded once, with the methods offered', sql(`SELECT COUNT(*) || '|' || json_extract(MIN(event_payload_json), '$.methods') FROM completion_events
    WHERE route_stop_id = ${lit(STOP)} AND event_type = 'NOTE' AND event_payload_json LIKE '%PAY_LINK_SENT%'`), '1|["ZELLE","VENMO"]');
  const so = await api('/api/operator/still-owed');
  const row = (so.data && so.data.owed || []).find((x) => x.order_id === ORDER);
  ok('/operator/still-owed: "Awaiting payment: link sent", the phone, the driver\'s link, the reminder next (not due yet)', row && row.pay_later && row.phone &&
    /^Awaiting payment: link sent \d{1,2}:\d\d [AP]M$/.test(row.state_words) && row.last_text && row.last_text.words === 'Pay link texted' &&
    row.next && row.next.kind === 'UNPAID_FOLLOW_UP' && !row.next.due_now, row);
  const tday = await api('/api/operator/today?date=' + DAY);
  const aw = ((tday.data && tday.data.needs_you) || []).find((n) => n.type === 'MONEY_AWAITING' && n.route_stop_id === STOP);
  ok('TODAY for that day: "Awaiting payment: link sent <time>" with the amount, not "Unpaid delivery"', aw && /^Awaiting payment: link sent /.test(aw.title) &&
    aw.detail.includes(CUSTOMER) && !((tday.data && tday.data.needs_you) || []).some((n) => n.type === 'MONEY_UNPAID' && n.route_stop_id === STOP), aw || (tday.data && tday.data.needs_you || []).map((n) => n.type));

  console.log('\n== Driver: Help ==');
  await js(`(function(){ location.hash = '#/help'; return 1; })()`); await sleep(700);
  ok('Help has "Send a payment code (Zelle or Venmo)"', /Send a payment code \(Zelle or Venmo\)/.test(await screenText()));

  /* ================================================================ OPERATOR */
  console.log('\n== Operator: TODAY and Still owed ==');
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Pay later ' + ${J(stamp)};
    var np = document.getElementById('newPin'); if (np) np.value = '3131';
    document.getElementById('secretInput').value = ${J(OP)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  ok('Operator 5.0H.168.0', /OPERATOR_BUILD = 'Operator 5\.0H\.168\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));
  ok('TODAY has a Still owed path', await waitFor(`/\\bowed\\b/.test((document.getElementById('todayBlocks') || {}).getAttribute ? document.getElementById('todayBlocks').getAttribute('data-paths') || '' : '')`, 30000));
  await shot('pay-later-06-today-390');
  await click('[data-path="owed"]');
  ok('Still owed opens', await waitFor(`!!document.querySelector('#owedList .owed-row')`, 20000));
  const rid = sql(`SELECT id FROM revenue_entries WHERE route_stop_id = ${lit(STOP)} AND status <> 'VOID'`);
  const sel = '.owed-row[data-owed="' + rid + '"]';
  ok('  our row is marked pay later', await has(sel + '[data-pay-later="1"]'));
  const txt = String(await js(`(document.querySelector(${J(sel)}) || {}).innerText || ''`)).replace(/\s+/g, ' ');
  ok('  "Awaiting payment: link sent <time>", the phone, Alton texted the pay link, the reminder next', /Awaiting payment: link sent \d{1,2}:\d\d [AP]M/.test(txt) &&
    /Phone: 555-017-/.test(txt) && /Last text: Pay link texted, .*\(Alton\)/.test(txt) && /Next: Payment reminder on /.test(txt), txt);
  await click(sel + ' [data-act="owed-more"]'); await sleep(400);
  const ready = String(await js(`(document.querySelector(${J(sel + ' [data-owed-ready]')}) || {}).value || ''`));
  ok('  MORE: Lyle\'s reminder, ready to copy for its day', /^Hi Mr\. Hartwell, this is Lyle with High School Firewood\. Just a friendly reminder that \$\d+/.test(ready) &&
    await has(sel + ' [data-act="owed-copy"]'), ready);
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`(function(){ var r = document.querySelector(${J(sel)}); if (r) r.scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); return 1; })()`);
  await shot('pay-later-07-still-owed-390');

  console.log('\n== Operator: 24 hours later, nothing recorded: Lyle\'s follow-up ==');
  const ago = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  sql(`UPDATE completion_events SET server_received_at = ${lit(ago)} WHERE route_stop_id = ${lit(STOP)}`);
  const t2 = await api('/api/operator/today');
  const fu = ((t2.data && t2.data.needs_you) || []).find((n) => n.obligation_type === 'FOLLOW_UP_UNPAID' && n.entity_id === rid);
  ok('the card: "Awaiting payment: Brian Hartwell", the phone and the reminder text', fu && fu.title === 'Awaiting payment: ' + CUSTOMER && fu.pay_later &&
    fu.pay_later.phone && /^Hi Mr\. Hartwell, this is (\w+ with )?High School Firewood\. Just a friendly reminder/.test(fu.pay_later.text || '') &&
    /Zelle is easiest: highschool\.firewood@gmail\.com\./.test(fu.pay_later.text || '') && /The driver texted the pay link \w{3}, \w{3} \d{1,2} at \d{1,2}:\d\d [AP]M\./.test(fu.detail || ''), fu);
  ok('  on Lyle\'s TODAY (shared with Bray)', !!fu && (fu.shared_owners || []).indexOf('OPERATOR') !== -1, fu && [fu.owner, fu.shared_owners]);
  if (fu && !fu.pay_later) console.log('   (debug) card keys: ' + Object.keys(fu).join(','));
  await click('#backBtn'); await sleep(800);
  await js(`(function(){ location.reload(); return 1; })()`); await sleep(3500);
  await waitFor(`!document.getElementById('tabs').hidden`, 20000);
  if (await has('#backBtn:not([hidden])')) { await click('#backBtn'); await sleep(800); }
  await waitFor(`document.querySelector('[data-path="more"]')`, 20000);
  await click('[data-path="more"]'); await sleep(800);
  for (let i = 0; i < 60 && !(await has('[data-pay-later-card]')); i++) {
    if ((await click('[data-act="more-next"]')) !== 'OK') break;
    await sleep(250);
  }
  ok('  drawn as its own card (Other things) with TEXT and COPY', await has('[data-pay-later-card] [data-act="pay-later-text"]') &&
    await has('[data-pay-later-card] [data-act="pay-later-copy"]') && await has('[data-pay-later-card] [data-pay-later-text]'),
    (await screenText()).slice(0, 300));
  await js(`(function(){ var c = document.querySelector('[data-pay-later-card]'); if (c) c.scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); return 1; })()`);
  await shot('pay-later-08-follow-up-card-390');
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + J(String((e && e.stack) || e)).slice(0, 800));
} finally {
  await chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
