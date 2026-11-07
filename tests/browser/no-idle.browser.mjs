/* NO DRIVER WAITING AROUND, ON THE SCREENS (no-idle-1, Operator 5.0H.167.0 / Driver 4.35.0 / hsf-driver-v112; owner 2026-11-07).
 *
 * "I do not want a driver to ever be waiting around." The backend suite (no-idle.test) holds the rules; this walks the
 * screens at 390 x 844:
 *
 *   OPERATOR: a day where the driver finishes Patrick early afternoon and Dan's time says 5:00-6:30 PM. The day's
 *   "needs attention" list says "<Driver> waits N h M min before Dan ..." with the fixes (ask for earlier ...), quiet,
 *   never a blocker. Dan's order sheet shows Customer asked for (his form: 8-6), HSF told them (the day-before text,
 *   5:00-6:30 PM), Planned against (5:00-6:30, HARD, typed on the order) and asks which it is. RECORD WHAT THEY ASKED
 *   FOR -> "evening", Flexible, his words -> the sheet says flexible, and the plan no longer waits for him.
 *   DRIVER: on Dan's arrival-time page, a map time of 2:40 PM is 2 h 15 min before his told 5:00 PM, so the page says
 *   "You'd be about 135 min early" with the ready text and one button, Ask to come early: Messages opens with
 *   "Hi Mr. <last>, this is <driver> with High School Firewood. Is it okay if I come a little earlier, around 2:45?",
 *   HSF records the ask; "Did he say yes?" -> Yes -> recorded, and the page says he said yes. 390 wide: nothing sideways.
 *
 * Screenshots: no-idle-* (tests/browser/artifacts).
 *
 *   node tests/browser/no-idle.browser.mjs */
import { execFileSync } from 'node:child_process';
import { globSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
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
{
  const stale = [['operator/operator.js', 'deploy/operator/operator.js'], ['app.js', 'deploy/app.js'], ['driver-shared.mjs', 'deploy/driver-shared.mjs'],
    ['driver-sync.mjs', 'deploy/driver-sync.mjs']]
    .filter(([a, b]) => { try { return readFileSync(a, 'utf8') !== readFileSync(b, 'utf8'); } catch { return true; } });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/ is behind the source for ' + stale.map((x) => x[0]).join(', ')); process.exit(1); }
}
const DB_FILE = (() => {
  try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : "'" + String(v).replace(/'/g, "''") + "'");

const stamp = Date.now();
const tail = String(stamp).slice(-4);
/* Letters, not digits, in the names: a last name with digits is not a name the greeting rule can call Mr. */
const letters = tail.split('').map((c) => 'abcdefghij'[Number(c)]).join('');
const LAST = 'Idlewaite' + letters;
const DRIVER = 'Conrad Zzidle' + letters;

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var e = document.querySelector(${J(sel)}); if (!e) return 'MISSING'; if (e.disabled) return 'DISABLED'; e.click(); return 'OK'; })()`);
const text = (sel) => js(`(function(){var n=document.querySelector(${J(sel)});return n?(n.innerText||n.textContent||'').replace(/\\s+/g,' ').trim():null;})()`);
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const SPY = `(function(){
  window.__sms = []; window.__clip = [];
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__clip.push(t); return Promise.resolve(); } } }); } catch (e) {}
  var loc = window.location, hs = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
  try { Object.defineProperty(loc, 'href', { configurable: true, get: function () { return hs.get.call(loc); },
    set: function (v) { var s = String(v); if (s.indexOf('sms:') === 0) { window.__sms.push(s); return; } hs.set.call(loc, s); } }); } catch (e) {}
  return 1; })()`;

try {
  await chrome.setViewport(390, 844);
  console.log('\n== the day: Conrad finishes Patrick early, Dan says 5:00-6:30 PM ==');
  const [D] = await emptyDays(async (p) => (await api(p)).data, { seed: 7107, count: 1 });
  const drv = (await api('/api/operator/drivers', { body: { display_name: DRIVER, phone: '(555) 041-' + tail,
    training_status: 'READY', driver_tier: 1, issue_device: true } })).data;
  await api('/api/operator/trucks', { body: { driver_id: drv.driver_id, truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'No-idle fixture. Not a real measurement.', name: 'Truck', year: '2017',
    make: 'Ford', model: 'F-150' } });
  await api('/api/operator/availability', { body: { date: D, driver_id: drv.driver_id, response: 'YES', requested_start: '12:00' } });
  const mk = async (i, name, win) => (await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'noidle-' + i + stamp,
    customer_name: name, phone: '(555) 042' + i + '-' + tail, address: (70 + i) + ' Invented Idle Rd, Cumming, GA 30040', service: 'STACKED',
    requested_date: D, expected_home: 'YES', time_window: win, time_commitment: win, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } })).data;
  const pat = await mk(0, 'Patrick Zzidle' + letters, '1:00pm-2:30pm');
  const dan = await mk(1, 'Dan ' + LAST, '5:00pm-6:30pm');
  ok('two orders', !!(pat && pat.order_id && dan && dan.order_id), [pat, dan]);
  /* What Dan's order form said, as it arrived: 8-6. The 5:00-6:30 on the order was typed later. */
  sql(`INSERT INTO raw_order_sources (id, source_type, source_key, source_timestamp, raw_fingerprint, imported_at, raw_payload_json, canonical_order_id, review_flag)
    VALUES (${lit('raw_noidle_' + stamp)}, 'WEBSITE', ${lit('web-noidle-' + stamp)}, ${lit(new Date().toISOString())}, ${lit('fp-noidle-' + stamp)},
    ${lit(new Date().toISOString())}, ${lit(J({ customer_name: 'Dan ' + LAST, time_window: '8:00am-6:00pm' }))}, ${lit(dan.order_id)}, 0);`);
  const offered = await api('/api/operator/plan?date=' + D);
  const gap = ((offered.data && offered.data.plan && offered.data.plan.idle && offered.data.plan.idle.gaps) || []).find((g) => g.order_id === dan.order_id);
  ok('the plan states the wait before Dan', gap && gap.minutes > 15 && new RegExp('^Conrad waits .* before Dan ' + LAST + '$').test(gap.says), offered.data && offered.data.plan && offered.data.plan.idle);

  console.log('\n== Operator: the wait is said before the day is sent ==');
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    /* A database with no named phone yet asks "Who's using this phone?" first (name enrolment): Bray. */
    var nc = document.getElementById('nameCard'), nb = document.querySelector('[data-name-enroll="BRAY"]');
    if (nc && !nc.hidden && nb) { nb.click(); return new Promise(function(r){ setTimeout(function(){ r('NAMED'); }, 3200); }); }
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='No idle '+Date.now();
      var np=document.getElementById('newPin'); if(np) np.value='3131';
      document.getElementById('secretInput').value=${J(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  ok('signed in', await chrome.waitForOperator('open', 30000));
  await chrome.openOperatorDay(D);
  const IDLE = `document.querySelector('#wsAttn [data-idle-gap]')`;
  ok('the day’s list has the wait', await waitFor(IDLE, 45000), await text('#wsAttn'));
  const item = await text('#wsAttn [data-idle-gap]');
  ok('  "Conrad waits ... before Dan ...", when he is free, and the ask', new RegExp('Conrad waits \\d.* before Dan ' + LAST).test(item) &&
    /is free from about/.test(item) && /Ask Dan .* if Conrad can come around/.test(item), item);
  eq('  never a blocker: no primary button on it', await js(`!!document.querySelector('#wsAttn [data-idle-gap] [data-primary="1"]')`), false);
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`(function(){ var b = document.querySelector('#wsAttn [data-idle-gap]'); if (b) b.scrollIntoView({ block: 'center' }); return 1; })()`);
  await chrome.screenshot('no-idle-1-wait-on-the-day');

  console.log('\n== Operator: Dan’s two windows, and what he really asked ==');
  sql(`INSERT INTO customer_message_snapshots (communication_id, order_id, route_stop_id, route_id, route_version, driver_id, driver_first_name,
    delivery_date, range_start_min, range_end_min, planned_arrival_min, sent_at, created_at) VALUES (${lit('com_noidle_' + stamp)}, ${lit(dan.order_id)},
    NULL, NULL, 1, ${lit(drv.driver_id)}, 'Conrad', ${lit(D)}, 1020, 1110, 1020, ${lit(new Date().toISOString())}, ${lit(new Date().toISOString())});`);
  eq('open Dan’s order', await click(`#wsAttn [data-idle-gap] [data-act="order-edit"]`), 'OK');
  ok('  the sheet has the two windows', await waitFor(`document.querySelector('#opSheet #o_tw')`, 15000));
  const tw = JSON.parse(await js(`JSON.stringify((function(){ var b = document.querySelector('#o_tw'); var t = function (k) { var n = b.querySelector('[data-tw="' + k + '"]'); return n ? n.innerText.replace(/\\s+/g, ' ').trim() : null; };
    return { asked: t('asked'), told: t('told'), planned: t('planned'), q: (b.querySelector('[data-tw-question]') || {}).innerText || null }; })())`));
  ok('  Customer asked for: 8:00 AM–6:00 PM, their order form', /Customer asked for/.test(tw.asked) && /8:00 AM–6:00 PM/.test(tw.asked) && /order form/.test(tw.asked), tw);
  ok('  HSF told them: 5:00 PM–6:30 PM, the day-before text, a soft promise', /HSF told them/.test(tw.told) && /5:00 PM–6:30 PM/.test(tw.told) &&
    /day-before text/.test(tw.told) && /soft promise/.test(tw.told), tw);
  ok('  Planned against: 5:00 PM–6:30 PM, HARD, typed on the order', /5:00 PM–6:30 PM/.test(tw.planned) && /HARD/.test(tw.planned) && /typed on the order/.test(tw.planned), tw);
  ok('  and the owner’s question, in words', /what Dan asked for, or what HSF told them/.test(tw.q || ''), tw);
  await js(`(function(){ var b = document.querySelector('#o_tw'); b.scrollIntoView({ block: 'start' }); return 1; })()`);
  await chrome.screenshot('no-idle-2-two-windows');
  eq('RECORD WHAT THEY ASKED FOR', await click('#o_tw [data-act="otw-edit"]'), 'OK'); await wait(300);
  await js(`(function(){ document.getElementById('o_tw_text').value = 'evening';
    document.querySelector('input[name="o_tw_firm"][value="FLEXIBLE"]').checked = true;
    document.getElementById('o_tw_source').value = 'CUSTOMER_TEXT';
    document.getElementById('o_tw_quote').value = 'Tomorrow evening works, nobody is home to pay before then'; return 1; })()`);
  await chrome.screenshot('no-idle-3-record-ask');
  eq('  SAVE WHAT THEY ASKED', await click('#o_tw [data-act="otw-save"]'), 'OK');
  ok('  the sheet reads it back: flexible', await waitFor(`document.querySelector('#o_tw[data-tw-firm="FLEXIBLE"]')`, 15000), await text('#o_tw'));
  const after = await text('#o_tw [data-tw="asked"]');
  ok('  "the evening", flexible, their text, their words', /the evening/.test(after) && /flexible/.test(after) && /their text/.test(after) &&
    /nobody is home to pay/.test(after), after);
  eq('  no question left', await js(`!!document.querySelector('#o_tw [data-tw-question]')`), false);
  eq('  the time boxes now say not before 4:00 PM (the evening floor), so SAVE never writes 5:00-6:30 back', await js(`[document.getElementById('o_from').value, document.getElementById('o_to').value]`), ['16:00', '']);
  eq('  stored: the 4:00 PM floor is the only hard time (owner default for an evening ask)', sql(`SELECT COALESCE(time_commitment, '-') FROM orders WHERE id = ${lit(dan.order_id)}`), 'after 4:00pm');
  eq('  nothing sideways at 390', await sideways(), false);
  await chrome.screenshot('no-idle-4-asked-saved');
  const again = await api('/api/operator/plan?date=' + D);
  const g2 = ((again.data.plan.idle && again.data.plan.idle.gaps) || []).find((g) => g.order_id === dan.order_id);
  const dStop = again.data.plan.assignments.flatMap((a) => a.stops).find((s) => s.order_id === dan.order_id) || {};
  ok('the plan waits less for Dan (' + (gap && gap.minutes) + ' -> ' + (g2 ? g2.minutes : 0) + ' min): he is planned from 4:00 PM, before his told 5:00, as an ask', (!g2 || g2.minutes < gap.minutes) && dStop.planned_arrival_min >= 960 && dStop.early_vs_told_min > 0 && (again.data.plan.asks || []).some((q) => q.order_id === dan.order_id && q.kind === 'EARLY_VS_TOLD'), { g2, dStop });

  console.log('\n== Driver: Ask to come early ==');
  /* The day as the owner sent it before the ask (Dan at 5:00), so the phone holds the case: put the hard time back. */
  await api('/api/operator/orders/' + dan.order_id + '/time-windows', { method: 'PUT', body: { kind: 'ASKED', text: '5:00pm-6:30pm', firmness: 'HARD', source: 'OPERATOR' } });
  const ap = await approveDay((p, x = {}) => api(p, x), D);
  ok('the day is sent', ap.ok, { status: ap.status });
  await chrome.goto(API + '/'); await wait(900);
  await js(`(async function(){ try { localStorage.clear(); } catch(e){} try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await js(`(function(){ localStorage.setItem('hsfDriverDeviceToken_v1', ${J(drv.device_token)});
    localStorage.setItem('hsfDriverIdentity_v1', JSON.stringify({ id: ${J(drv.driver_id)}, name: ${J(DRIVER)} })); return 1; })()`);
  await chrome.goto(API + '/?noidle=' + stamp); await wait(2500);
  await js(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }, function(){ return 0; }); })()`);
  await wait(2500);
  await js(SPY);
  const held = JSON.parse(await js(`JSON.stringify((HSFApp.getShift().stops || []).map(function (s) { return { o: s.sharedOrderId, told: s.toldStartMin, wait: s.plannedWaitMin }; }))`));
  const hd = held.find((s) => s.o === dan.order_id) || {};
  eq('the phone holds Dan with the window he was told (5:00 PM)', hd.told, 1020);
  const setup = await js(`(function(){ var a = window.HSFApp, sh = a.getShift();
    var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${J(dan.order_id)}; }); if (!s) return 'NO_STOP';
    if (!sh.startedAt) sh.startedAt = Date.now();
    (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
    sh.startRouteSent = true; sh.truckConfirmed = true;
    s.flow.step = 'navigate'; s.flow.etaTextSent = false; s.flow.parked = false; s.flow.mapsArrival = '14:40';
    a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK'; })()`);
  eq('Dan’s arrival-time page, his map says 2:40 PM', setup, 'OK');
  ok('  the page offers the ask', await waitFor(`document.querySelector('[data-early-ask="OFFER"]')`, 10000), await text('#main'));
  const box = await text('[data-early-ask="OFFER"]');
  ok('  "You’d be about 125 min early for Mr. ' + LAST + '" (2:45 with the 5-min buffer, against 5:00 PM)', new RegExp('You’d be about 1\\d\\d min early for Mr\\. ' + LAST).test(box), box);
  ok('  the ready text: Mr. + last name, the driver, around 2:45, no em dash', box.indexOf('Hi Mr. ' + LAST + ', this is Conrad with High School Firewood. Is it okay if I come a little earlier, around 2:45?') !== -1 &&
    !/—/.test(box), box);
  eq('  no "call instead" for being early', await js(`!!document.querySelector('.rd-banner[data-problem="promise"]')`), false);
  eq('  nothing sideways at 390', await sideways(), false);
  await js(`(function(){ var b = document.querySelector('[data-early-ask]'); if (b) b.scrollIntoView({ block: 'center' }); return 1; })()`);
  await chrome.screenshot('no-idle-5-driver-ask-offer');
  eq('Ask to come early', await click('[data-act="early-ask"]'), 'OK'); await wait(1500);
  const sms = String(await js(`(window.__sms || []).slice(-1)[0] || (HSFApp.lastSmsUrl ? HSFApp.lastSmsUrl() : '') || ''`));
  const clip = String(await js(`(window.__clip || []).slice(-1)[0] || ''`));
  ok('  Messages opens to Dan with the words', /^sms:/.test(sms) && decodeURIComponent(sms).indexOf('Is it okay if I come a little earlier, around 2:45?') !== -1, { sms, clip });
  ok('  HSF knows he asked (2:45 PM)', await (async () => { for (let i = 0; i < 20; i++) { if (sql(`SELECT COUNT(*) FROM early_arrival_asks WHERE order_id = ${lit(dan.order_id)} AND kind = 'ASKED' AND proposed_min = 885`) === '1') return true; await wait(500); } return false; })());
  await js(`(function(){ HSFApp.render(); return 1; })()`); await wait(500);
  ok('  then "Did Mr. ' + LAST + ' say yes?"', await waitFor(`document.querySelector('[data-early-ask="ASKED"] [data-act="early-answer"][data-v="YES"]')`, 8000), await text('[data-early-ask]'));
  await chrome.screenshot('no-idle-6-driver-did-they-say-yes');
  eq('Yes, come early', await click('[data-act="early-answer"][data-v="YES"]'), 'OK'); await wait(1500);
  await js(`(function(){ HSFApp.render(); return 1; })()`); await wait(400);
  ok('  the page says he said yes', /said yes/.test(await text('[data-early-ask="YES"]') || ''), await text('#main'));
  ok('  recorded on the server', await (async () => { for (let i = 0; i < 20; i++) { if (sql(`SELECT COUNT(*) FROM early_arrival_asks WHERE order_id = ${lit(dan.order_id)} AND kind = 'ANSWER' AND answer = 'YES'`) === '1') return true; await wait(500); } return false; })());
  await chrome.screenshot('no-idle-7-driver-said-yes');
} catch (e) {
  failures++; console.log('FAIL the suite crashed: ' + (e && e.stack || e));
} finally {
  try { await chrome.close(); } catch { /* closed */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
