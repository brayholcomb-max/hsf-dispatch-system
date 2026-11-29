/* THE DRIVER HAS TO TICK WHAT HE BRINGS (Driver 4.20.10 / v76, owner 2026-10-14:
 * "make them have to check off what they have to bring for the app").
 *
 * 4.20.9 told a driver, in a note, that HSF provides no wheelbarrow, strap or cleanup tool. 4.20.10 makes
 * him say so: three real checkboxes under the same sentence.
 *
 *   "I have my own wheelbarrow" / "I have my own tie-down strap" / "I have a leaf blower or broom"
 *
 * WHAT THIS HOLDS, at 390 px, 320 px and 320 px with every font doubled:
 *   (a) SETUP: a freshly paired phone cannot SAVE AND START until all three are ticked, and can after;
 *       it is not asked again on that phone for that driver, and IS asked again when the phone is
 *       re-paired to a different driver;
 *   (b) READY FOR TOMORROW: with the route, the phone and the name all fine, the verdict is NOT READY YET
 *       with the one fix "Tick what you bring." until all three are ticked, then YOU'RE READY; the ticks
 *       start empty on a new date; the receipt the Operator reads says whether the driver ticked;
 *   (c) PRACTICE: the same three ticks sit above the scenarios, which cannot be started until they are
 *       ticked; ticks made there count for setup;
 *   (d) START TODAY keeps the server departure list as its required check-off ("Wheelbarrow is in my truck
 *       right now", "Strap is in my truck right now" since release-c gear), and does not ask the same thing a
 *       second time;
 *   and the boxes are real checkboxes, large tap targets, plain words, no em dash, nothing clipped, no
 *   sideways scroll, and no button or link in the block (a tick is not a commit).
 *
 * driver-redesign-1 (Driver 4.23.0, owner-approved design 2026-10-18) changed the shape, not the rule:
 *   - tapping a name is the whole setup (design D1), so setup no longer holds a tick gate; the two that decide
 *     whether he can drive are asked where they matter, the night before and at the barn;
 *   - the leaf blower or broom tick is gone from the night before (it stays on the departure checklist on Help);
 *     the WHEELBARROW and the STRAP are the two boxes, on Prepare for tomorrow and at the start of Practice;
 *   - "I'm ready" is grey until both are ticked; the receipt Lyle reads still says whether the driver ticked;
 *   - every new route date starts unticked; START TODAY still asks "in my truck right now", fresh;
 *   - a phone re-paired to a different driver is asked again (his ticks are not the last driver's).
 *
 * Drivers are picked by tapping their name button (the driver id is on it), never by matching text.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/driver-gear-checkoff.browser.mjs */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { approvePhone } from './_approve-phone.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';
import { GEAR_KEY } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = process.env.HSF_GEAR_SHOTS || 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const J = JSON.stringify;
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? J(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
const call = (p, o = {}) => api(p, { method: o.method || (o.body ? 'POST' : 'GET'), body: o.body || null });
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

/* release-c gear (owner 2026-10-17): "No strap or cleanup tool means you do not leave" became the red line over the
   wheelbarrow and the strap, "No wheelbarrow or strap = you can’t drive" (driver-gear-must.browser.mjs holds it). */
/* driver-walkthrough-fixes-1 (owner walkthrough 2026-10-22): the leaf blower is out of YOU BRING; its tick went on 10/18. */
/* release-m-2 (owner 2026-10-24: "Make sure bringing a blower/broom is on the same level as bringing a strap and
   wheelbarrow. Those are all three very important."): the blower or broom is the third box, everywhere. */
const SENTENCE = 'You bring these. HSF does not provide them: your own wheelbarrow, your own tie-down strap and your own leaf blower or broom.';
const LABELS_PRACTICE = ['I have my own wheelbarrow', 'I have my own tie-down strap', 'I have my own leaf blower or broom'];
const LABELS_NIGHT = ['My wheelbarrow', 'My strap', 'My blower or broom'];
const KEYS = ['barrow', 'strap', 'blower'];
const NEED_ALL = 'OFF I\u2019m ready / Tick all three first: your wheelbarrow, your strap and your blower or broom.';
const tail = String(Date.now()).slice(-6);
const NAME_A = 'ZZ Gearcheck A ' + tail, NAME_B = 'ZZ Gearcheck B ' + tail;

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const ev = (expr) => chrome.eval(expr);

const DOUBLE_SRC = `function(){
  var all = Array.prototype.slice.call(document.querySelectorAll('body *'));
  var sizes = all.map(function(e){ return parseFloat(getComputedStyle(e).fontSize) || 0; });
  all.forEach(function(e, i){ if (sizes[i] && !e.hasAttribute('data-fs0')) { e.setAttribute('data-fs0', e.style.fontSize || ''); e.style.fontSize = (sizes[i] * 2) + 'px'; } });
  return all.length;
}`;
const DOUBLE = `(${DOUBLE_SRC})()`;

/* Everything about the block a driver can see or tap, in one read. */
const MEASURE_SRC = `function(){
  var vw = document.documentElement.clientWidth;
  var b = document.querySelector('[data-gear="youbring"]');
  if (!b) return JSON.stringify({ present: false });
  var rows = Array.prototype.slice.call(b.querySelectorAll('label'));
  var info = rows.map(function (l) {
    l.scrollIntoView({ block: 'center' });
    var r = l.getBoundingClientRect(), i = l.querySelector('input'), ir = (l.querySelector('.rd-tick-box') || i).getBoundingClientRect();
    var hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    var tx = l.querySelector('.check-txt, .rd-tick-txt');
    var fs = parseFloat(getComputedStyle(tx).fontSize);
    return { text: (tx.textContent || '').trim(), checked: !!i.checked, type: i.type, h: Math.round(r.height), boxW: Math.round(ir.width), boxH: Math.round(ir.height),
      inside: r.left >= -1 && r.right <= vw + 1, tappable: !!hit && l.contains(hit), cover: hit && !l.contains(hit) ? (hit.tagName + '.' + hit.className + '@' + Math.round(r.top) + '-' + Math.round(r.bottom)) : '', fs: fs,
      clipped: l.scrollWidth > l.clientWidth + 2 || tx.scrollWidth > tx.clientWidth + 2 };
  });
  var p = b.querySelector('p');
  var br = b.getBoundingClientRect();
  return JSON.stringify({
    present: true, count: document.querySelectorAll('[data-gear="youbring"]').length,
    head: ((b.querySelector('strong') || {}).textContent || '').trim(),
    sentence: ((p || {}).textContent || '').trim(), night: !!b.closest('.rd'),
    text: (b.innerText || '').replace(/\\s+/g, ' ').trim(),
    inputs: b.querySelectorAll('input[type="checkbox"]').length,
    otherControls: b.querySelectorAll('button, a, select, textarea, input:not([type="checkbox"]), [data-act]:not(input)').length,
    rows: info, sentenceFs: p ? parseFloat(getComputedStyle(p).fontSize) : (info[0] ? info[0].fs : 0),
    boxInside: br.left >= -1 && br.right <= vw + 1,
    hScroll: document.documentElement.scrollWidth > vw + 1, vw: vw,
    /* What sticks out, when something does: the deepest elements past the right edge. */
    wide: document.documentElement.scrollWidth > vw + 1 ? Array.prototype.filter.call(document.querySelectorAll('body *'), function (e) {
      var r = e.getBoundingClientRect();
      return (r.width && r.right > vw + 1 && !Array.prototype.some.call(e.children, function (c) { return c.getBoundingClientRect().right > vw + 1; })) ||
        (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).overflowX === 'visible' && !e.children.length);
    }).slice(0, 5).map(function (e) { return e.tagName + '.' + String(e.className || '').slice(0, 40) + ':' + Math.round(e.getBoundingClientRect().right) + ':' + String(e.textContent || '').trim().slice(0, 40); }) : []
  });
}`;
const MEASURE = `(${MEASURE_SRC})()`;
const DOUBLE_THEN_MEASURE = `(function(){ (${DOUBLE_SRC})(); return (${MEASURE_SRC})(); })()`;
const measure = async (big) => JSON.parse(await ev(big ? DOUBLE_THEN_MEASURE : MEASURE));
const render = async () => { await ev(`HSFApp.render()`); await wait(350); };

/* The block, at all three sizes, in whatever state the screen is in. `want` is the ticked count. */
async function layout(screen, shot, want) {
  for (const [w, h, big] of [[390, 844, false], [320, 700, false], [320, 700, true]]) {
    await chrome.setViewport(w, h);
    await render();
    const m = await measure(big);
    const tag = screen + ' at ' + w + 'px' + (big ? ' / 200% text' : '');
    ok(tag + ': the block is there once', m.present && m.count === 1, m);
    if (!m.present) continue;
    if (!m.night) {
      eq(tag + ': it says YOU BRING', m.head, 'YOU BRING');
      eq(tag + ': the exact sentence', m.sentence, SENTENCE);
    }
    eq(tag + ': three real checkboxes, in order (the wheelbarrow, the strap, the blower or broom)', m.rows.map((r) => r.text), m.night ? LABELS_NIGHT : LABELS_PRACTICE);
    ok(tag + ': they are type checkbox', m.inputs === 3 && m.rows.every((r) => r.type === 'checkbox'), m.rows);
    eq(tag + ': no button, link or other control in the block', m.otherControls, 0);
    eq(tag + ': ' + want + ' of 3 ticked', m.rows.filter((r) => r.checked).length, want);
    ok(tag + ': each row is a big tap target (60px and a 28px box)', m.rows.every((r) => r.h >= 56 && r.boxW >= 28 && r.boxH >= 28), m.rows);
    ok(tag + ': each row is on screen and tappable', m.rows.every((r) => r.inside && r.tappable), m.rows.filter((r) => !(r.inside && r.tappable)).map((r) => ({ t: r.text.slice(0, 12), cover: r.cover, inside: r.inside })));
    ok(tag + ': readable', m.sentenceFs >= (big ? 28 : 14) && m.rows.every((r) => r.fs >= (big ? 28 : 14)), { s: m.sentenceFs, rows: m.rows.map((r) => r.fs) });
    ok(tag + ': nothing clipped', m.boxInside && m.rows.every((r) => !r.clipped), m);
    ok(tag + ': no sideways scroll', !m.hScroll, { vw: m.vw, wide: m.wide });
    ok(tag + ': no em dash', !/—|–/.test(m.text), m.text);
    if (shot) await chrome.screenshot('gearcheck-' + shot + '-' + w + (big ? '-200' : ''));
    if (big) { await ev(`(function(){ Array.prototype.forEach.call(document.querySelectorAll('[data-fs0]'), function(e){ e.style.fontSize = e.getAttribute('data-fs0'); e.removeAttribute('data-fs0'); }); return 1; })()`); }
  }
  await chrome.setViewport(390, 844);
  await render();
}

/* Tap the real checkbox for one item. Waits out the app's 350 ms double-tap guard. */
async function tick(key) {
  await ev(`(function(){ var i = document.querySelector('[data-gear="youbring"] input[data-key="${key}"]'); i.click(); return 1; })()`);
  await wait(450);
}
const ticked = async () => JSON.parse(await ev(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-gear="youbring"] input'), function(i){ return i.checked; }))`));
const hash = () => ev(`location.hash`);
const recorded = async () => JSON.parse(await ev(`localStorage.getItem(${J(GEAR_KEY)}) || 'null'`));
const bodyText = () => ev(`(document.getElementById('main') || document.body).innerText.replace(/\\s+/g, ' ')`);
const saveState = () => ev(`(function(){ var b = document.querySelector('[data-act="finish-setup"]'); return JSON.stringify({ there: !!b, disabled: !!(b && b.disabled), hint: !!document.querySelector('[data-gear="setup-hint"]') }); })()`).then((s) => JSON.parse(s));
const configured = async () => !!JSON.parse(await ev(`localStorage.getItem('hsf_driver_settings_v1') || '{}'`)).configured;

async function pickDriver(id) {
  for (let i = 0; i < 30; i++) {
    const r = await ev(`(function(){ var b = document.querySelector('[data-act="shared-pick-name"][data-driver="' + ${J(id)} + '"]'); if (!b) return 'NO_NAME';
      b.click(); return 'OK'; })()`);
    if (r === 'OK') return await approvePhone(api, id);
    await wait(1000);
  }
  return false;
}
async function pairedAs(id) {
  for (let i = 0; i < 30; i++) {
    const got = await ev(`(function(){ try { var s = HSF.shared.status(); return s.paired && s.driver ? s.driver.id : ''; } catch (e) { return ''; } })()`);
    if (got === id) { await wait(1500); return true; }
    await wait(1000);
  }
  return false;
}
const setTruck = () => ev(`(function(){
  var set = function (bind, v) { var el = document.querySelector('[data-bind="' + bind + '"]'); if (!el) return; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
  set('settings.truck.year', '2015'); set('settings.truck.make', 'Ford'); set('settings.truck.model', 'F-150'); return 1; })()`);

try {
  /* ------------------------------------------------------------ fixtures */
  const mkDriver = async (name, n) => (await api('/api/operator/drivers', { body: { display_name: name, phone: '(555) 077-' + String(tail + n).slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: false } })).data.driver_id;
  const A = await mkDriver(NAME_A, 1), B = await mkDriver(NAME_B, 2);
  ok('two drivers are on the roster, neither with a phone', !!A && !!B && A !== B);
  const [DAY, DAY2] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 10600, count: 2 });
  await api('/api/operator/trucks', { body: { driver_id: A, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 2.65, evidence_note: 'Gear fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: A, response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'gearcheck-' + tail, customer_name: 'Gearcheck Cust ' + tail,
    phone: '(555) 078-' + tail.slice(-4), address: '1 Gear Way, Canton', service: 'STACKED', requested_date: DAY, planned_date: DAY,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ok('one delivery is on the day', !!(o.data && o.data.order_id), o.status);
  await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: A, date: DAY } });

  /* ------------------------------------------------ (a) setup, after pairing */
  console.log('\n== (a) a new phone: tapping a name is the whole setup ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await ev(`(async function(){ try { localStorage.clear(); sessionStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1800);
  eq('a fresh phone opens on the setup screen (Who are you?)', await hash(), '#/setup');
  ok('the name list has driver A under his id', await pickDriver(A));
  ok('the phone is paired as A', await pairedAs(A));
  await wait(1500);
  /* driver-walkthrough-fixes-1: set up at once; Start here (once, never a gate), then Home. */
  eq('  and is set up at once, on Start here, with no tick gate on the way', [await hash(), await configured()], ['#/welcome', true]);
  await ev(`(function(){ var b = document.querySelector('[data-act="welcome-done"]'); if (b) b.click(); return 1; })()`); await wait(800);
  eq('  "Later" goes Home', await hash(), '#/home');
  eq('  nothing was ticked for him', (await recorded() || {}).items ? Object.values((await recorded()).items).filter(Boolean).length : 0, 0);

  /* ------------------------------------------- (b) the night before */
  console.log('\n== (b) READY FOR TOMORROW ==');
  const ap = await approveDay(call, DAY);
  ok('the day is approved and sent', ap.ok, { status: ap.status, reason: ap.reason });
  await ev(`location.hash = '#/home'`); await wait(700);
  await ev(`(function(){ var b = document.querySelector('[data-act="route-get"]'); if (b) b.click(); return !!b; })()`);
  for (let i = 0; i < 12; i++) {
    if (Number(await ev(`HSFApp.getShift().stops.length`)) >= 1) break;
    await wait(1000);
  }
  eq('the route is on the phone: one stop', Number(await ev(`HSFApp.getShift().stops.length`)), 1);
  /* setup was long ago: finished (so Home is not blocked) but the ticks are about another date */
  await ev(`(function(){ localStorage.setItem(${J(GEAR_KEY)}, JSON.stringify({ driver: ${J(A)}, items: { barrow: true, strap: true, blower: true }, on: '2000-01-01', 'for': '2000-01-01', setup: true })); return 1; })()`);
  const runCheck = async () => {
    await ev(`(function(){ var b = document.querySelector('[data-act="run-app-check"]'); if (b) b.click(); return !!b; })()`);
    await wait(4500);
  };
  /* The verdict is the one main button: grey "I'm ready" with the reason under it (driver-walkthrough-fixes-1), or red. */
  const verdict = () => ev(`(function(){ var b = document.querySelector('#actionbar .btn--primary'); var w = document.querySelector('#actionbar .rd-why');
    return b ? (b.disabled ? 'OFF ' : 'ON ') + b.innerText.replace(/\\s+/g,' ').trim() + (w ? ' / ' + w.textContent.trim() : '') : ''; })()`);
  const receipt = async () => {
    const tok = await ev(`localStorage.getItem('hsfDriverDeviceToken_v1')`);
    const r = await api('/api/driver/phone-ready', { token: tok });
    return (r.data && r.data.readiness) || null;
  };
  await ev(`location.hash = '#/checkapp'`); await wait(900);
  eq('Prepare for tomorrow is open', await hash(), '#/checkapp');
  eq('the ticks are empty for this date', await ticked(), [false, false, false]);
  await ev(`HSF.shared.reportReadiness()`); await wait(2500);
  let v = await verdict();
  ok('with nothing ticked the button is grey and says what is missing', v === NEED_ALL, v);
  let rc = await receipt();
  ok('  the receipt Lyle reads says the driver has not ticked', !!rc && rc.reason_codes.indexOf('GEAR_NOT_CONFIRMED') !== -1, rc && rc.reason_codes);
  await layout('Prepare for tomorrow, nothing ticked', 'tomorrow-unticked', 0);
  await tick('barrow');
  v = await verdict();
  ok('one tick: still grey, same words', v === NEED_ALL, v);
  await tick('strap');
  v = await verdict();
  ok('wheelbarrow and strap without the blower or broom: still grey, same words', v === NEED_ALL, v);
  await ev(`HSF.shared.reportReadiness()`); await wait(2500);
  rc = await receipt();
  ok('  and the receipt Lyle reads still says the driver has not ticked', !!rc && rc.reason_codes.indexOf('GEAR_NOT_CONFIRMED') !== -1, rc && rc.reason_codes);
  await tick('blower');
  v = await verdict();
  ok('all three ticked: I\'m ready, red', v === 'ON I\u2019m ready', v);
  await layout('Prepare for tomorrow, all three ticked', 'tomorrow-ticked', 3);
  for (let i = 0; i < 10; i++) { rc = await receipt(); if (rc && rc.reason_codes.indexOf('GEAR_NOT_CONFIRMED') === -1) break; await wait(1000); }
  ok('  and the receipt now says the driver ticked', !!rc && rc.reason_codes.indexOf('GEAR_NOT_CONFIRMED') === -1, rc && rc.reason_codes);
  await chrome.goto(API + '/#/checkapp'); await wait(1800);
  eq('the ticks are still there after the app is closed and opened', await ticked(), [true, true, true]);

  console.log('\n== (b2) a new date starts unticked ==');
  await ev(`(function(){ window.__realToday = HSFBusinessDate.today; HSFBusinessDate.today = function () { return ${J(DAY2)}; };
    var r = HSFApp.getShift().sharedRoute; r.routeDate = ${J(DAY2)}; HSFApp.render(); return 1; })()`);
  await wait(500);
  eq('next route date: all three are empty again', await ticked(), [false, false, false]);
  v = await verdict();
  ok('  and the button is grey again', v === NEED_ALL, v);
  for (const k of KEYS) await tick(k);
  v = await verdict();
  ok('  ticking the three for the new date gives I\'m ready', v === 'ON I\u2019m ready', v);
  await ev(`(function(){ HSFBusinessDate.today = window.__realToday; var r = HSFApp.getShift().sharedRoute; r.routeDate = ${J(DAY)}; HSFApp.render(); return 1; })()`);
  await wait(400);

  /* release-c gear (owner 2026-10-17): the wheelbarrow and the strap are asked fresh at the barn, "in my truck right now". */
  console.log('\n== (d) START TODAY: already a required check-off, "in my truck right now", not asked twice ==');
  await ev(`location.hash = '#/start'`); await wait(1800);
  const start = await bodyText();
  ok('the barn list has "Wheelbarrow is in my truck right now"', /Wheelbarrow is in my truck right now/.test(start), start.slice(0, 500));
  ok('  and "Strap is in my truck right now"', /Strap is in my truck right now/.test(start), start.slice(0, 500));
  ok('  and "Blower or broom is in my truck right now"', /Blower or broom is in my truck right now/.test(start), start.slice(0, 500));
  eq('  and the night-before tick boxes are NOT repeated there', Number(await ev(`document.querySelectorAll('[data-gear="youbring"]').length`)), 0);
  ok('  the three rows stand out (the owner\'s "can\'t drive" three)', Number(await ev(`document.querySelectorAll('#main [data-gear="barn"] .rd-tick--standout').length`)) >= 3);
  eq('  the blower or broom is not repeated in the rest of the checklist', Number(await ev(`document.querySelectorAll('#main [data-checklist] [data-key="BLOWER_BROOM"]').length`)), 0);
  /* Owner round 2 (2026-10-22): the whole checklist is in front of him before GO, tap-to-check, below the two that decide it. */
  ok('  the rest of the departure checklist is on the page too, tap each one (owner round 2)', /The rest of the checklist/.test(start) &&
    Number(await ev(`document.querySelectorAll('#main [data-checklist] .rd-tick').length`)) >= 5, start.slice(0, 500));

  /* ------------------------------------------------ (c) Practice Mode */
  console.log('\n== (c) Practice Mode ==');
  await ev(`localStorage.removeItem(${J(GEAR_KEY)})`);
  await ev(`location.hash = '#/home'`); await wait(700);
  await ev(`location.hash = '#/help'`); await wait(600);
  await ev(`document.querySelector('[data-act="goto-practice"]').click()`); await wait(800);
  eq('Practice Mode is open', await hash(), '#/practice');
  eq('the three ticks are at the start, empty', await ticked(), [false, false, false]);
  const rowsOff = JSON.parse(await ev(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-act="practice-start"]'), function(b){ return !!b.disabled; }))`));
  ok('every scenario is switched off', rowsOff.length >= 4 && rowsOff.every(Boolean), rowsOff);
  ok('  with one line saying what to do', Number(await ev(`document.querySelectorAll('[data-gear="practice-hint"]').length`)) === 1);
  await ev(`(function(){ var b = document.querySelector('[data-act="practice-start"][data-scenario="typical"]'); b.removeAttribute('disabled'); b.click(); return 1; })()`); await wait(700);
  eq('a forced tap on a scenario does not start it', await hash(), '#/practice');
  await wait(4500); /* let the "Tick what you bring first" toast go before the layout is measured */
  await layout('Practice Mode start, nothing ticked', 'practice-unticked', 0);
  for (const k of KEYS) await tick(k);
  const rowsOn = JSON.parse(await ev(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-act="practice-start"]'), function(b){ return !!b.disabled; }))`));
  ok('all three ticked: the scenarios are on', rowsOn.length >= 4 && rowsOn.every((x) => !x), rowsOn);
  await layout('Practice Mode start, all three ticked', 'practice-ticked', 3);
  await ev(`document.querySelector('[data-act="practice-start"][data-scenario="typical"]').click()`); await wait(900);
  ok('a scenario now starts', (await hash()) !== '#/practice', await hash());
  await ev(`location.hash = '#/practice'`); await wait(500);
  await ev(`document.querySelector('[data-act="practice-exit"]').click()`); await wait(600);
  eq('leaving Practice returns to the real app', await ev(`HSFApp.isPracticeMode()`), false);
  /* --------------------------------------- re-paired to someone else */
  console.log('\n== re-pairing: the same driver is not asked again; a different driver is ==');
  const unpair = async () => {
    await ev(`location.hash = '#/help'`); await wait(500);
    await ev(`document.querySelector('[data-act="shared-unpair"]').click()`); await wait(500);
    await ev(`document.querySelector('[data-modal="confirm"]').click()`); await wait(1200);
  };
  await ev(`location.hash = '#/checkapp'`); await wait(600);
  for (const k of KEYS) if (!(await ticked())[KEYS.indexOf(k)]) await tick(k);
  await unpair();
  eq('unpaired: the phone has no driver', await ev(`HSF.shared.status().paired`), false);
  await ev(`location.hash = '#/setup'`); await wait(1500);
  ok('the name list still has A under his id', await pickDriver(A));
  ok('the phone is paired as A again', await pairedAs(A));
  await ev(`location.hash = '#/checkapp'`); await wait(800);
  eq('same driver: his three ticks are still there', await ticked(), [true, true, true]);
  await unpair();
  await ev(`location.hash = '#/setup'`); await wait(1500);
  ok('the name list has B under his id', await pickDriver(B));
  ok('the phone is paired as B', await pairedAs(B));
  await wait(1000);
  await ev(`location.hash = '#/checkapp'`); await wait(900);
  eq('a different driver is asked again: nothing ticked for him', await ticked(), [false, false, false]);
  for (const k of KEYS) await tick(k);
  eq('  after his three ticks the record is his', (await recorded() || {}).driver, B);
} catch (e) {
  failures++; console.log('FAIL suite threw: ' + (e && e.stack || e));
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
