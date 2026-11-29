/* NO WHEELBARROW OR STRAP = YOU CAN'T DRIVE (release-c gear, owner 2026-10-17).
 *
 * release-m-2 (owner 2026-10-24: "Make sure bringing a blower/broom is on the same level as bringing a strap and
 * wheelbarrow. Those are all three very important."): the blower or broom is the third must tick everywhere the
 * wheelbarrow and the strap are asked, and the third "in my truck right now" at the barn. Ticking the wheelbarrow and
 * the strap without it is not enough: YOU'RE READY stays grey, the receipt carries GEAR_NOT_CONFIRMED, and the route
 * does not start.
 *
 * Saturday 10/17: Bowman arrived at the barn with no wheelbarrow. On the real Driver app in a real browser,
 * against the dev server, at 390 px (and 320 px with every font doubled):
 *
 *   (a) EMPHASIS, everywhere the gear is asked (setup, READY FOR TOMORROW, Practice): the wheelbarrow and the
 *       strap come first, big and red, under the plain words "No wheelbarrow or strap = you can’t drive";
 *       the leaf blower or broom is still there, quieter, after them. Still real checkboxes, still nothing
 *       but checkboxes in the block (a tick is not a commit), no sideways scroll, nothing clipped.
 *   (c) AT THE BARN: START TODAY asks again, fresh, "Wheelbarrow is in my truck right now" and "Strap is in
 *       my truck right now", in the same big red block, separate from the night-before ticks. With every
 *       night-before box ticked and the two tapped LAST NIGHT, the route cannot start; with everything else
 *       done it still cannot start; tapping the two this morning starts it, and HSF's departure list (which
 *       Lyle reads) has them confirmed today.
 *
 * driver-redesign-1 (Driver 4.23.0, owner-approved design 2026-10-18): setup is one tap on a name (no gear block
 * there any more), the leaf blower or broom is no longer a night-before tick (it stays on the departure checklist,
 * Help), and Prepare for tomorrow draws the two as the design's plain tick rows under "Bring your wheelbarrow and
 * your strap" with the owner's line under them. Practice keeps the red block. START TODAY keeps the two, fresh,
 * as the design's standout (red) rows, and the route still cannot start without them this morning.
 *
 * Screenshots: gear-setup-390, gear-ready-tomorrow-390, gear-start-today-390 (tests/browser/artifacts).
 * Creates a ZZ fixture driver, truck and order on an empty far-future fixture Saturday.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/driver-gear-must.browser.mjs */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { approvePhone } from './_approve-phone.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';
import { GEAR_KEY } from './_gear.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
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

/* driver-walkthrough-fixes-1: "means", never an equals sign as a word. */
const MUST = 'No wheelbarrow, strap or blower/broom means you can’t drive';
const tail = String(Date.now()).slice(-6);
const NAME = 'ZZ Gearmust ' + tail;
const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const ev = (expr) => chrome.eval(expr);
const render = async () => { await ev(`HSFApp.render()`); await wait(350); };

const DOUBLE = `(function(){
  var all = Array.prototype.slice.call(document.querySelectorAll('body *'));
  var sizes = all.map(function(e){ return parseFloat(getComputedStyle(e).fontSize) || 0; });
  all.forEach(function(e, i){ if (sizes[i] && !e.hasAttribute('data-fs0')) { e.setAttribute('data-fs0', e.style.fontSize || ''); e.style.fontSize = (sizes[i] * 2) + 'px'; } });
  return all.length; })()`;
const UNDOUBLE = `(function(){ Array.prototype.forEach.call(document.querySelectorAll('[data-fs0]'), function(e){ e.style.fontSize = e.getAttribute('data-fs0'); e.removeAttribute('data-fs0'); }); return 1; })()`;

/* The YOU BRING block: the red part (wheelbarrow, strap, the must line) and the quiet row after it. */
const YOUBRING = `(function(){
  var vw = document.documentElement.clientWidth;
  var b = document.querySelector('[data-gear="youbring"]');
  if (!b) return JSON.stringify({ present: false });
  var must = b.querySelector('[data-gear="must"]');
  var line = b.querySelector('[data-gear="must-line"]');
  var rows = Array.prototype.slice.call(b.querySelectorAll('label[data-gear-item]'));
  var row = function (l) { var r = l.getBoundingClientRect(), t = l.querySelector('.check-txt'), cs = getComputedStyle(t);
    return { id: l.getAttribute('data-gear-item'), text: (l.textContent || '').trim(), inMust: !!must && must.contains(l),
      fs: parseFloat(cs.fontSize), fw: Number(cs.fontWeight), h: Math.round(r.height), type: (l.querySelector('input') || {}).type,
      inside: r.left >= -1 && r.right <= vw + 1, clipped: t.scrollWidth > t.clientWidth + 2 }; };
  var ms = must ? getComputedStyle(must) : null, ls = line ? getComputedStyle(line) : null;
  return JSON.stringify({ present: true,
    order: rows.map(function (l) { return l.getAttribute('data-gear-item'); }),
    rows: rows.map(row),
    line: line ? { text: line.textContent.trim(), fs: parseFloat(ls.fontSize), fw: Number(ls.fontWeight), color: ls.color, inMust: must.contains(line) } : null,
    must: ms ? { border: ms.borderTopColor + '|' + ms.borderLeftColor, bg: ms.backgroundColor } : null,
    lineBeforeRows: !!line && rows.length > 0 && !!(line.compareDocumentPosition(rows[0]) & Node.DOCUMENT_POSITION_FOLLOWING),
    controls: b.querySelectorAll('button, a, select, textarea, input:not([type="checkbox"]), [data-act]:not(input)').length,
    boxes: b.querySelectorAll('input[type="checkbox"]').length,
    lineClipped: !!line && line.scrollWidth > line.clientWidth + 2,
    text: (b.innerText || '').replace(/\\s+/g, ' ').trim(),
    hScroll: document.documentElement.scrollWidth > vw + 1 }); })()`;
const RED = /rgb\((1[5-9]\d|2\d\d), (\d|[1-3]\d), (\d|[1-4]\d)\)/;   // the danger / brand reds, not grey

async function emphasis(screen, shot) {
  for (const big of [false, true]) {
    await chrome.setViewport(big ? 320 : 390, big ? 700 : 844);
    await render();
    if (big) await ev(DOUBLE);
    const m = JSON.parse(await ev(YOUBRING));
    const tag = screen + (big ? ' at 320px / 200% text' : ' at 390px');
    ok(tag + ': the YOU BRING block is there', m.present, m);
    if (!m.present) continue;
    eq(tag + ': the wheelbarrow, the strap and the blower or broom', m.order, ['barrow', 'strap', 'blower']);
    ok(tag + ': all three inside the red block', m.rows.length === 3 && m.rows.every((r) => r.inMust), m.rows);
    eq(tag + ': the plain words, above the three', [m.line && m.line.text, m.line && m.line.inMust, m.lineBeforeRows], [MUST, true, true]);
    ok(tag + ': the words are big, heavy and red', !!m.line && m.line.fs >= (big ? 40 : 20) && m.line.fw >= 800 && RED.test(m.line.color), m.line);
    ok(tag + ': the block is red', !!m.must && (RED.test(m.must.border) || RED.test(m.must.bg)), m.must);
    ok(tag + ': the three rows are equally big and bold', m.rows.length === 3 && m.rows.every((r) => r.fs >= (big ? 40 : 20) && r.fw >= 800 &&
       r.fs === m.rows[0].fs && r.fw === m.rows[0].fw), m.rows.map((r) => [r.id, r.fs, r.fw]));
    eq(tag + ': still three real checkboxes and nothing else', [m.boxes, m.controls], [3, 0]);
    ok(tag + ': nothing clipped, nothing off screen, no sideways scroll', m.rows.every((r) => r.inside && !r.clipped) && !m.lineClipped && !m.hScroll, m);
    ok(tag + ': no em dash', !/—|–/.test(m.text), m.text);
    if (!big && shot) {
      await ev(`(function(){ var b = document.querySelector('[data-gear="youbring"]'); if (b) window.scrollTo(0, Math.max(0, b.getBoundingClientRect().top + window.pageYOffset - 70)); return 1; })()`);
      await wait(200);
      await chrome.screenshot(shot);
    }
    if (big) await ev(UNDOUBLE);
  }
  await chrome.setViewport(390, 844);
  await render();
}

/* Prepare for tomorrow (design D3): the heading, the two plain tick rows, the owner's line under them. */
async function nightRows(shot) {
  for (const big of [false, true]) {
    await chrome.setViewport(big ? 320 : 390, big ? 700 : 844);
    await render();
    if (big) await ev(DOUBLE);
    const m = JSON.parse(await ev(`(function(){ var vw = document.documentElement.clientWidth; var b = document.querySelector('[data-gear="youbring"]');
      if (!b) return JSON.stringify({ present: false });
      var head = document.querySelector('#main [data-gear="must-line"]');
      var rows = Array.prototype.map.call(b.querySelectorAll('label[data-gear-item]'), function (l) { var t = l.querySelector('.rd-tick-txt'), r = l.getBoundingClientRect();
        return { id: l.getAttribute('data-gear-item'), text: t.textContent.trim(), fs: parseFloat(getComputedStyle(t).fontSize), h: Math.round(r.height),
          type: (l.querySelector('input') || {}).type, inside: r.left >= -1 && r.right <= vw + 1, clipped: t.scrollWidth > t.clientWidth + 2 }; });
      return JSON.stringify({ present: true, head: head ? head.textContent.trim() : '', rows: rows,
        controls: b.querySelectorAll('button, a, select, textarea, input:not([type="checkbox"]), [data-act]:not(input)').length,
        text: document.getElementById('main').innerText, hScroll: document.documentElement.scrollWidth > vw + 1 }); })()`));
    const tag = 'Prepare for tomorrow' + (big ? ' at 320px / 200% text' : ' at 390px');
    ok(tag + ': the block is there', m.present, m);
    if (!m.present) continue;
    eq(tag + ': "Bring your wheelbarrow, your strap and your blower or broom"', m.head, 'Bring your wheelbarrow, your strap and your blower or broom');
    eq(tag + ': the three, in the design\'s words', m.rows.map((r) => [r.id, r.text]), [['barrow', 'My wheelbarrow'], ['strap', 'My strap'], ['blower', 'My blower or broom']]);
    ok(tag + ': real checkboxes, 64px rows, 19px or more, all three the same size', m.rows.every((r) => r.type === 'checkbox' && r.h >= 60 && r.fs >= (big ? 38 : 19) &&
       r.fs === m.rows[0].fs), m.rows);
    eq(tag + ': nothing but the checkboxes in the block', m.controls, 0);
    ok(tag + ': the owner\'s line is on the screen', m.text.indexOf(MUST) !== -1, m.text.slice(0, 400));
    ok(tag + ': nothing clipped, no sideways scroll', m.rows.every((r) => r.inside && !r.clipped) && !m.hScroll, m);
    if (!big && shot) await chrome.screenshot(shot);
    if (big) await ev(UNDOUBLE);
  }
  await chrome.setViewport(390, 844);
  await render();
}

try {
  /* ------------------------------------------------------------ fixtures */
  const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 11017, count: 1 });
  const dv = await api('/api/operator/drivers', { body: { display_name: NAME, phone: '(555) 019-' + tail.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: false } });
  const driverId = dv.data.driver_id;
  let token = null;
  await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3, evidence_note: 'Gear must fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'gearmust-' + tail, customer_name: 'ZZ Gearmust Cust ' + tail,
    phone: '(555) 018-' + tail.slice(-4), address: '17 Invented Barrow Ln, Cumming', service: 'STACKED', requested_date: DAY,
    payment_preference: 'CASH', expected_home: 'YES', source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await api('/api/operator/assign', { body: { order_id: o.data.order_id, driver_id: driverId, date: DAY } });
  ok('one driver, one delivery on ' + DAY, !!driverId && !!(o.data && o.data.order_id));

  /* ------------------------------------------------------------ (a) setup */
  console.log('\n== (a) setup: one tap on his name, no gear block on the way ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await ev(`(async function(){ try { localStorage.clear(); sessionStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1800);
  eq('a fresh phone opens on setup', await ev(`location.hash`), '#/setup');
  let picked = false;
  for (let i = 0; i < 30 && !picked; i++) {
    picked = (await ev(`(function(){ var b = document.querySelector('[data-act="shared-pick-name"][data-driver="' + ${J(driverId)} + '"]'); if (!b) return 'NO_NAME'; b.click(); return 'OK'; })()`)) === 'OK';
    if (!picked) await wait(1000);
  }
  if (picked) picked = await approvePhone(api, driverId);
  let paired = false;
  for (let i = 0; i < 30 && !paired; i++) {
    paired = (await ev(`(function(){ try { var s = HSF.shared.status(); return s.paired && s.driver ? s.driver.id : ''; } catch (e) { return ''; } })()`)) === driverId;
    if (!paired) await wait(1000);
  }
  ok('the phone is paired as him', picked && paired);
  token = await ev(`localStorage.getItem('hsfDriverDeviceToken_v1')`);
  await wait(1500);
  /* driver-walkthrough-fixes-1: Start here once after the name (never a gate), then Home. */
  eq('  and it is set up, on Start here', await ev(`location.hash`), '#/welcome');
  await ev(`(function(){ var b = document.querySelector('[data-act="welcome-done"]'); if (b) b.click(); return 1; })()`); await wait(800);
  eq('  "Later": Home', await ev(`location.hash`), '#/home');
  eq('  no gear block was on the way', await ev(`document.querySelectorAll('[data-gear="youbring"]').length`), 0);
  await chrome.screenshot('gear-setup-390');

  /* ------------------------------------------------------------ (a) READY FOR TOMORROW */
  console.log('\n== (a) READY FOR TOMORROW: the same, with nothing ticked for that date ==');
  const ap = await approveDay(call, DAY);
  ok('the day is approved and sent', ap.ok, { status: ap.status, reason: ap.reason });
  /* Setup was long ago: finished, but its ticks are about another date. */
  await ev(`(function(){ localStorage.setItem(${J(GEAR_KEY)}, JSON.stringify({ driver: ${J(driverId)}, items: { barrow: true, strap: true }, on: '2000-01-01', 'for': '2000-01-01', setup: true }));
    return 1; })()`);
  await ev(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  for (let i = 0; i < 12; i++) { if (Number(await ev(`HSFApp.getShift().stops.length`)) >= 1) break; await wait(1000); }
  eq('the route is on the phone', Number(await ev(`HSFApp.getShift().stops.length`)), 1);
  await ev(`location.hash = '#/checkapp'`); await wait(900);
  eq('Prepare for tomorrow is open', await ev(`location.hash`), '#/checkapp');
  eq('  nothing ticked for that date', JSON.parse(await ev(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-gear="youbring"] input'), function(i){ return i.checked; }))`)), [false, false, false]);
  await nightRows('gear-ready-tomorrow-390');

  /* release-m-2 (owner 2026-10-24): the wheelbarrow and the strap without the blower or broom is not his gear. */
  console.log('\n== (a) the blower or broom is on the same level: two of three is not ready ==');
  const tickNight = async (key) => { await ev(`(function(){ var i = document.querySelector('[data-gear="youbring"] input[data-key="${key}"]'); if (i) i.click(); return !!i; })()`); await wait(500); };
  const readyBtn = async () => JSON.parse(await ev(`JSON.stringify((function(){ var b = document.querySelector('[data-act="rd-ready"]'); return b ? { disabled: !!b.disabled } : null; })())`));
  const whyNow = async () => ev(`(document.querySelector('#actionbar .rd-why') || {}).textContent || ''`);
  await tickNight('barrow'); await tickNight('strap');
  eq('wheelbarrow and strap ticked, blower or broom not', JSON.parse(await ev(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-gear="youbring"] input'), function(i){ return i.checked; }))`)), [true, true, false]);
  eq('  the gear is NOT confirmed for that date', await ev(`HSFApp.gearConfirmed(${J(DAY)})`), false);
  ok('  "I’m ready" stays grey, and says to tick all three', ((await readyBtn()) || {}).disabled === true &&
     /Tick all three first: your wheelbarrow, your strap and your blower or broom\./.test(await whyNow()), { b: await readyBtn(), why: await whyNow() });
  /* The receipt HSF gets (what clears Lyle's 7 PM card) says the gear is not confirmed. */
  let codes = null;
  for (let i = 0; i < 8 && !codes; i++) {
    await ev(`(function(){ try { return Promise.resolve(HSF.shared.reportReadiness({ date: ${J(DAY)} })).then(function(){ return 1; }, function(){ return 0; }); } catch (e) { return 0; } })()`);
    const rows = (((await api('/api/operator/export?entity=device_readiness')).data || {}).rows || []).filter((r) => r.driver_id === driverId && r.for_date === DAY);
    if (rows.length) codes = String(rows[0].reason_codes || "");
    else await wait(700);
  }
  ok('  his receipt for that date carries GEAR_NOT_CONFIRMED', !!codes && /GEAR_NOT_CONFIRMED/.test(codes), codes);
  await tickNight('blower');
  eq('the blower or broom ticked too: the gear is confirmed', await ev(`HSFApp.gearConfirmed(${J(DAY)})`), true);
  ok('  and "I’m ready" can be tapped', ((await readyBtn()) || {}).disabled === false, await readyBtn());
  /* Back to nothing ticked for the sections below. */
  await ev(`(function(){ localStorage.setItem(${J(GEAR_KEY)}, JSON.stringify({ driver: ${J(driverId)}, items: { barrow: true, strap: true, blower: true }, on: '2000-01-01', 'for': '2000-01-01', setup: true })); return 1; })()`);
  await render();

  /* ------------------------------------------------------------ (a) Practice */
  console.log('\n== (a) Practice: the same block ==');
  await ev(`location.hash = '#/help'`); await wait(600);
  await ev(`(function(){ var b = document.querySelector('[data-act="goto-practice"]'); if (b) b.click(); return !!b; })()`); await wait(900);
  eq('Practice Mode is open', await ev(`location.hash`), '#/practice');
  await emphasis('Practice', null);
  await ev(`(function(){ var b = document.querySelector('[data-act="practice-exit"]'); if (b) b.click(); return 1; })()`); await wait(600);
  eq('back out of Practice', await ev(`HSFApp.isPracticeMode()`), false);

  /* ------------------------------------------------------------ (c) START TODAY */
  console.log('\n== (c) START TODAY: a fresh "in my truck right now", not last night’s ticks ==');
  /* Last night: all three YOU BRING boxes ticked for this route day, and the two barn rows tapped too. */
  /* 7:30 PM EDT / 6:30 PM EST on the PREVIOUS Georgia day. "now - 14 hours" was still today after 2 PM
     Eastern, so an afternoon or evening run saw last night's ticks as this morning's. */
  const lastNight = await ev(`new Date(Date.parse(HSFBusinessDate.addDays(HSFBusinessDate.today(), -1) + 'T23:30:00Z')).toISOString()`);
  await ev(`(function(){
    localStorage.setItem(${J(GEAR_KEY)}, JSON.stringify({ driver: ${J(driverId)}, items: { barrow: true, strap: true, blower: true }, on: HSFBusinessDate.today(), 'for': ${J(DAY)}, setup: true }));
    var all = {}; all[${J(DAY)}] = {
      'DEPARTURE:WHEELBARROW': { state: 'CONFIRMED', note: null, at: ${J(lastNight)}, routeId: null, writeKey: 'rdy_WHEELBARROW_lastnight', sent: true },
      'DEPARTURE:STRAPS': { state: 'CONFIRMED', note: null, at: ${J(lastNight)}, routeId: null, writeKey: 'rdy_STRAPS_lastnight', sent: true },
      'DEPARTURE:BLOWER_BROOM': { state: 'CONFIRMED', note: null, at: ${J(lastNight)}, routeId: null, writeKey: 'rdy_BLOWER_BROOM_lastnight', sent: true } };
    localStorage.setItem('hsfReadinessLocal_v1', JSON.stringify(all)); location.hash = '#/home'; location.reload(); return 1; })()`);
  await wait(2800);
  ok('the night-before gear is all ticked for the day', await ev(`HSFApp.gearConfirmed ? HSFApp.gearConfirmed(${J(DAY)}) : (function(){ var r = JSON.parse(localStorage.getItem(${J(GEAR_KEY)})); return r.for === ${J(DAY)}; })()`));
  await ev(`location.hash = '#/start'`); await wait(2200);
  const BARN = `(function(){ var vw = document.documentElement.clientWidth; var b = document.querySelector('[data-gear="barn"]'); if (!b) return JSON.stringify({ present: false });
    var line = document.querySelector('#main [data-gear="must-line"]'), ls = line ? getComputedStyle(line) : null, bs = getComputedStyle(b);
    var rows = Array.prototype.map.call(b.querySelectorAll('[data-act="rdy-toggle"], [data-act="toggle-start"]'), function (r) {
      var t = r.querySelector('.rd-tick-txt'), cs = getComputedStyle(t), rr = r.getBoundingClientRect();
      return { key: r.getAttribute('data-key'), text: (t.childNodes[0] && t.childNodes[0].textContent || t.textContent).trim(), on: r.getAttribute('aria-pressed') === 'true',
        fs: parseFloat(cs.fontSize), fw: Number(cs.fontWeight), h: Math.round(rr.height), inside: rr.left >= -1 && rr.right <= vw + 1,
        border: getComputedStyle(r).borderTopColor + '|' + getComputedStyle(r).backgroundColor }; });
    var first = [].filter.call(document.querySelectorAll('#main h2.h'), function (h) { return /Before you go to the barn/.test(h.textContent); })[0] || null;
    var br = b.getBoundingClientRect();
    /* Only the block is this suite's: the CHECK WEATHER "Needs signal" tag further down is wider than 320 px at 200% on dbbc7095 too. */
    var wide = [].filter.call(b.querySelectorAll('*'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1; })
      .slice(0, 4).map(function (e) { return e.tagName + '.' + String(e.className).slice(0, 30) + ':' + (e.textContent || '').trim().slice(0, 30); });
    return JSON.stringify({ present: true, line: line ? { text: line.textContent.trim(), fs: parseFloat(ls.fontSize), fw: Number(ls.fontWeight), color: ls.color } : null,
      red: bs.borderTopColor + '|' + bs.borderLeftColor + '|' + bs.backgroundColor, rows: rows,
      beforeLists: !!first && !!(b.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING),
      elsewhere: document.querySelectorAll('#main [data-act="rdy-toggle"][data-key="WHEELBARROW"], #main [data-act="rdy-toggle"][data-key="STRAPS"], #main [data-act="rdy-toggle"][data-key="BLOWER_BROOM"]').length,
      youBring: document.querySelectorAll('[data-gear="youbring"]').length,
      blockInside: br.left >= -1 && br.right <= vw + 1, wide: wide,
      hScroll: document.documentElement.scrollWidth > vw + 1 }); })()`;
  let barn = JSON.parse(await ev(BARN));
  ok('START TODAY has the barn gear block', barn.present, barn);
  const GEAR3 = ['WHEELBARROW', 'STRAPS', 'BLOWER_BROOM'];
  const gearRows = (barn.rows || []).filter((r) => GEAR3.includes(r.key));
  eq('  with the three, in the owner’s words', gearRows.map((r) => r.text), ['Wheelbarrow is in my truck right now', 'Strap is in my truck right now', 'Blower or broom is in my truck right now']);
  eq('  recorded on HSF’s departure list (WHEELBARROW, STRAPS, BLOWER_BROOM)', gearRows.map((r) => r.key), GEAR3);
  eq('  asked once on the screen', barn.elsewhere, 3);
  eq('  and NOT ticked, although he ticked everything last night', gearRows.map((r) => r.on), [false, false, false]);
  ok('  under the plain words, big, heavy and red', !!barn.line && barn.line.text === MUST && barn.line.fs >= 20 && barn.line.fw >= 800 && RED.test(barn.line.color), barn.line);
  ok('  the three rows stand out in red (the design\'s standout row), equally big and thumb-sized', gearRows.length === 3 &&
    gearRows.every((r) => RED.test(r.border) && r.fs >= 18 && r.fw >= 700 && r.h >= 60 && r.inside && r.fs === gearRows[0].fs && r.fw === gearRows[0].fw), gearRows);
  eq('  the night-before boxes are not repeated here', barn.youBring, 0);
  ok('  no sideways scroll', !barn.hScroll);

  const startBtn = async () => JSON.parse(await ev(`JSON.stringify((function(){ var b = document.querySelector('[data-act="start-route-now"]'); return b ? { text: b.textContent.trim(), disabled: !!b.disabled } : null; })())`));
  /* The one-load day's own row (the load on the truck) is ticked; only the two remain. */
  if (await ev(`!!document.querySelector('[data-gear="barn"] [data-key="load"][aria-pressed="false"]')`)) { await ev(`document.querySelector('[data-gear="barn"] [data-key="load"]').click()`); await wait(700); }
  /* wood-at-barn-1: that tick asks which wood is on the truck first, then comes back to START TODAY ticked. */
  if (await ev(`!!document.querySelector('[data-act="load-wood"]')`)) { await ev(`document.querySelector('[data-act="load-wood"].btn--primary').click()`); await wait(700); }
  /* START TODAY's third (owner's decision 2026-10-18): the moisture meter, in the truck right now. */
  ok('START TODAY also asks the moisture meter, fresh', await ev(`!!document.querySelector('[data-gear="barn"] [data-key="MOISTURE_METER"][aria-pressed="false"]')`));
  await ev(`document.querySelector('[data-gear="barn"] [data-key="MOISTURE_METER"]').click()`); await wait(700);
  let sb = await startBtn();
  /* driver-walkthrough-fixes-1: the grey button names its action and says what is missing in one line under it. */
  const startWhy = await ev(`(document.querySelector('#actionbar .rd-why') || {}).textContent || ''`);
  ok('everything else done: the route still cannot start, the reason is under the button', !!sb && sb.disabled && /^(Start the route|Load the truck)$/.test(sb.text) &&
    /^Tick (both|all \d) first\. They have to be in your truck right now\.$/.test(startWhy), { sb, startWhy });
  ok('  a forced tap does not start it', await ev(`(function(){ var b = document.querySelector('[data-act="start-route-now"]'); b.removeAttribute('disabled'); b.click(); return !HSFApp.getShift().startRouteSent; })()`));
  await wait(600); await render();
  await ev(`(function(){ var b = document.querySelector('[data-gear="barn"]'); window.scrollTo(0, Math.max(0, b.getBoundingClientRect().top + window.pageYOffset - 70)); return 1; })()`); await wait(250);
  await chrome.screenshot('gear-start-today-390');
  {
    await chrome.setViewport(320, 700); await render(); await ev(DOUBLE);
    const big = JSON.parse(await ev(BARN));
    ok('320px / 200% text: the barn block fits, nothing in it off screen', big.present && big.blockInside && !big.wide.length && (big.rows || []).every((r) => r.inside), big);
    await ev(UNDOUBLE); await chrome.setViewport(390, 844); await render();
  }
  /* He looks in the truck and taps the wheelbarrow and the strap, but has no blower or broom. */
  for (const k of ['WHEELBARROW', 'STRAPS']) {
    await ev(`document.querySelector('[data-gear="barn"] [data-key="${k}"]').click()`); await wait(700);
  }
  barn = JSON.parse(await ev(BARN));
  eq('this morning he taps the wheelbarrow and the strap only', (barn.rows || []).filter((r) => GEAR3.includes(r.key)).map((r) => r.on), [true, true, false]);
  await wait(1500);
  sb = await startBtn();
  ok('  with no blower or broom the route still cannot start', !!sb && sb.disabled, sb);
  ok('  and a forced tap does not start it', await ev(`(function(){ var b = document.querySelector('[data-act="start-route-now"]'); b.removeAttribute('disabled'); b.click(); return !HSFApp.getShift().startRouteSent; })()`));
  await wait(600);
  if ((await ev(`location.hash`)) !== '#/start') { await ev(`location.hash = '#/start'`); await wait(1200); }
  const half = (await api('/api/driver/readiness?date=' + DAY, { token })).data || {};
  ok('  HSF’s departure list is not ready either, missing the blower or broom', half.ready === false &&
     (half.missing || []).some((m) => m.key === 'BLOWER_BROOM'), half.missing);
  await ev(`document.querySelector('[data-gear="barn"] [data-key="BLOWER_BROOM"]').click()`); await wait(700);
  barn = JSON.parse(await ev(BARN));
  eq('then the blower or broom: all three ticked', (barn.rows || []).filter((r) => GEAR3.includes(r.key)).map((r) => r.on), [true, true, true]);
  for (let i = 0; i < 10; i++) { sb = await startBtn(); if (sb && !sb.disabled) break; await wait(600); }
  ok('  and the route can start', !!sb && !sb.disabled, sb);
  let srv = null;
  for (let i = 0; i < 10; i++) {
    srv = (await api('/api/driver/readiness?date=' + DAY, { token })).data;
    const got = (srv && srv.items || []).filter((x) => GEAR3.includes(x.key));
    if (got.length === 3 && got.every((x) => x.state === 'CONFIRMED')) break;
    await wait(800);
  }
  const both = (srv && srv.items || []).filter((x) => GEAR3.includes(x.key));
  const todayIs = await ev(`HSFBusinessDate.today(Date.now())`);
  ok('  HSF’s departure list (Lyle’s readiness view) has all three confirmed, today',
     both.length === 3 && both.every((x) => x.state === 'CONFIRMED' && x.confirmed_at &&
       new Date(x.confirmed_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) === todayIs), both);
} catch (e) {
  failures++; console.log('FAIL suite threw: ' + (e && e.stack || e));
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
