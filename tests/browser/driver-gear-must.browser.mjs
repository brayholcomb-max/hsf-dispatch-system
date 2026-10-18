/* NO WHEELBARROW OR STRAP = YOU CAN'T DRIVE (release-c gear, owner 2026-10-17).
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
 * Screenshots: gear-setup-390, gear-ready-tomorrow-390, gear-start-today-390 (tests/browser/artifacts).
 * Creates a ZZ fixture driver, truck and order on an empty far-future fixture Saturday.
 *
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/driver-gear-must.browser.mjs */
import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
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

const MUST = 'No wheelbarrow or strap = you can’t drive';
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
    eq(tag + ': wheelbarrow and strap first, the blower or broom after', m.order, ['barrow', 'strap', 'blower']);
    ok(tag + ': the two are inside the red block, the blower or broom is not',
       m.rows.length === 3 && m.rows[0].inMust && m.rows[1].inMust && !m.rows[2].inMust, m.rows);
    eq(tag + ': the plain words, above the two', [m.line && m.line.text, m.line && m.line.inMust, m.lineBeforeRows], [MUST, true, true]);
    ok(tag + ': the words are big, heavy and red', !!m.line && m.line.fs >= (big ? 40 : 20) && m.line.fw >= 800 && RED.test(m.line.color), m.line);
    ok(tag + ': the block is red', !!m.must && (RED.test(m.must.border) || RED.test(m.must.bg)), m.must);
    ok(tag + ': the two rows are big and bold, bigger than the blower or broom (quieter)',
       m.rows.length === 3 && m.rows[0].fs >= (big ? 40 : 20) && m.rows[1].fs >= (big ? 40 : 20) && m.rows[0].fw >= 800 &&
       m.rows[2].fs < m.rows[0].fs, m.rows.map((r) => [r.id, r.fs, r.fw]));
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
  console.log('\n== (a) setup: wheelbarrow and strap first, big and red ==');
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/');
  await ev(`(async function(){ try { localStorage.clear(); sessionStorage.clear(); } catch(e){}
    try { var r = await navigator.serviceWorker.getRegistrations(); for (var i=0;i<r.length;i++) await r[i].unregister(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/'); await wait(1800);
  eq('a fresh phone opens on setup', await ev(`location.hash`), '#/setup');
  /* Paired the way a driver pairs: his name in the dropdown (by id, never by name). */
  let picked = false;
  for (let i = 0; i < 30 && !picked; i++) {
    picked = (await ev(`(function(){ var sel = document.getElementById('driverPick'); if (!sel) return 'NO_SELECT';
      for (var i = 0; i < sel.options.length; i++) if (sel.options[i].value === ${J(driverId)}) { sel.selectedIndex = i; sel.dispatchEvent(new Event('change', { bubbles: true })); return 'OK'; }
      return 'NO_OPTION'; })()`)) === 'OK';
    if (!picked) await wait(1000);
  }
  let paired = false;
  for (let i = 0; i < 30 && !paired; i++) {
    paired = (await ev(`(function(){ try { var s = HSF.shared.status(); return s.paired && s.driver ? s.driver.id : ''; } catch (e) { return ''; } })()`)) === driverId;
    if (!paired) await wait(1000);
  }
  ok('the phone is paired as him', picked && paired);
  token = await ev(`localStorage.getItem('hsfDriverDeviceToken_v1')`);
  await wait(1500);
  await ev(`(function(){ var set = function (bind, v) { var el = document.querySelector('[data-bind="' + bind + '"]'); if (!el) return; el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    set('settings.truck.year', '2015'); set('settings.truck.make', 'Ford'); set('settings.truck.model', 'F-150'); return 1; })()`);
  eq('  still on setup', await ev(`location.hash`), '#/setup');
  await emphasis('setup', 'gear-setup-390');

  /* ------------------------------------------------------------ (a) READY FOR TOMORROW */
  console.log('\n== (a) READY FOR TOMORROW: the same, with nothing ticked for that date ==');
  const ap = await approveDay(call, DAY);
  ok('the day is approved and sent', ap.ok, { status: ap.status, reason: ap.reason });
  /* Setup the way a driver does it: the three boxes, then SAVE AND START. */
  for (const k of ['barrow', 'strap', 'blower']) {
    await ev(`document.querySelector('[data-gear="youbring"] input[data-key="${k}"]').click()`); await wait(450);
  }
  await ev(`(function(){ var b = document.querySelector('[data-act="finish-setup"]'); if (b) b.click(); return !!b; })()`); await wait(1200);
  ok('setup is saved: Home', (await ev(`location.hash`)) === '#/home', JSON.parse(await ev(`JSON.stringify({ hash: location.hash,
    ticks: Array.prototype.map.call(document.querySelectorAll('[data-gear="youbring"] input'), function(i){ return i.checked; }),
    toast: ((document.querySelector('.toast') || {}).textContent || ''), paired: (function(){ try { return HSF.shared.status(); } catch (e) { return String(e); } })() })`)));
  /* Setup was long ago: finished, but its ticks are about another date. */
  await ev(`(function(){ localStorage.setItem(${J(GEAR_KEY)}, JSON.stringify({ driver: ${J(driverId)}, items: { barrow: true, strap: true, blower: true }, on: '2000-01-01', 'for': '2000-01-01', setup: true }));
    return 1; })()`);
  await ev(`(function(){ return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); })()`);
  for (let i = 0; i < 12; i++) { if (Number(await ev(`HSFApp.getShift().stops.length`)) >= 1) break; await wait(1000); }
  eq('the route is on the phone', Number(await ev(`HSFApp.getShift().stops.length`)), 1);
  await ev(`location.hash = '#/checkapp'`); await wait(900);
  eq('READY FOR TOMORROW is open', await ev(`location.hash`), '#/checkapp');
  eq('  nothing ticked for that date', JSON.parse(await ev(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('[data-gear="youbring"] input'), function(i){ return i.checked; }))`)), [false, false, false]);
  await emphasis('READY FOR TOMORROW', 'gear-ready-tomorrow-390');

  /* ------------------------------------------------------------ (a) Practice */
  console.log('\n== (a) Practice: the same block ==');
  await ev(`location.hash = '#/home'`); await wait(600);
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
      'DEPARTURE:STRAPS': { state: 'CONFIRMED', note: null, at: ${J(lastNight)}, routeId: null, writeKey: 'rdy_STRAPS_lastnight', sent: true } };
    localStorage.setItem('hsfReadinessLocal_v1', JSON.stringify(all)); location.hash = '#/home'; location.reload(); return 1; })()`);
  await wait(2800);
  ok('the night-before gear is all ticked for the day', await ev(`HSFApp.gearConfirmed ? HSFApp.gearConfirmed(${J(DAY)}) : (function(){ var r = JSON.parse(localStorage.getItem(${J(GEAR_KEY)})); return r.for === ${J(DAY)}; })()`));
  await ev(`location.hash = '#/start'`); await wait(2200);
  const BARN = `(function(){ var vw = document.documentElement.clientWidth; var b = document.querySelector('[data-gear="barn"]'); if (!b) return JSON.stringify({ present: false });
    var line = b.querySelector('[data-gear="must-line"]'), ls = line ? getComputedStyle(line) : null, bs = getComputedStyle(b);
    var rows = Array.prototype.map.call(b.querySelectorAll('[data-act="rdy-toggle"], [data-act="toggle-start"]'), function (r) {
      var t = r.querySelector('.check-txt'), cs = getComputedStyle(t), rr = r.getBoundingClientRect();
      return { key: r.getAttribute('data-key'), text: (t.childNodes[0] && t.childNodes[0].textContent || t.textContent).trim(), on: r.getAttribute('aria-pressed') === 'true',
        fs: parseFloat(cs.fontSize), fw: Number(cs.fontWeight), h: Math.round(rr.height), inside: rr.left >= -1 && rr.right <= vw + 1 }; });
    var first = [].filter.call(document.querySelectorAll('#main h2.h'), function (h) { return /Before you go to the barn/.test(h.textContent); })[0] || null;
    var br = b.getBoundingClientRect();
    /* Only the block is this suite's: the CHECK WEATHER "Needs signal" tag further down is wider than 320 px at 200% on dbbc7095 too. */
    var wide = [].filter.call(b.querySelectorAll('*'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1; })
      .slice(0, 4).map(function (e) { return e.tagName + '.' + String(e.className).slice(0, 30) + ':' + (e.textContent || '').trim().slice(0, 30); });
    return JSON.stringify({ present: true, line: line ? { text: line.textContent.trim(), fs: parseFloat(ls.fontSize), fw: Number(ls.fontWeight), color: ls.color } : null,
      red: bs.borderTopColor + '|' + bs.borderLeftColor + '|' + bs.backgroundColor, rows: rows,
      beforeLists: !!first && !!(b.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING),
      elsewhere: document.querySelectorAll('#main [data-act="rdy-toggle"][data-key="WHEELBARROW"], #main [data-act="rdy-toggle"][data-key="STRAPS"]').length,
      youBring: document.querySelectorAll('[data-gear="youbring"]').length,
      blockInside: br.left >= -1 && br.right <= vw + 1, wide: wide,
      hScroll: document.documentElement.scrollWidth > vw + 1 }); })()`;
  let barn = JSON.parse(await ev(BARN));
  ok('START TODAY has the barn gear block', barn.present, barn);
  eq('  with the two, in the owner’s words', (barn.rows || []).map((r) => r.text), ['Wheelbarrow is in my truck right now', 'Strap is in my truck right now']);
  eq('  recorded on HSF’s departure list (WHEELBARROW, STRAPS)', (barn.rows || []).map((r) => r.key), ['WHEELBARROW', 'STRAPS']);
  eq('  asked once on the screen (not again in the lists below)', barn.elsewhere, 2);
  eq('  and NOT ticked, although he ticked everything last night', (barn.rows || []).map((r) => r.on), [false, false]);
  ok('  under the plain words, big, heavy and red', !!barn.line && barn.line.text === MUST && barn.line.fs >= 20 && barn.line.fw >= 800 && RED.test(barn.line.color), barn.line);
  ok('  in a red block, before the rest of the list', RED.test(barn.red) && barn.beforeLists, barn);
  ok('  the two rows are big, bold and thumb-sized', (barn.rows || []).length === 2 && barn.rows.every((r) => r.fs >= 20 && r.fw >= 800 && r.h >= 60 && r.inside), barn.rows);
  eq('  the night-before boxes are not repeated here', barn.youBring, 0);
  ok('  no sideways scroll', !barn.hScroll);

  /* Everything else done: truck, the home list, the rest of HSF's list. */
  if (await ev(`!!document.querySelector('[data-act="truck-confirm"]')`)) { await ev(`document.querySelector('[data-act="truck-confirm"]').click()`); await wait(500); }
  const OTHER = '[data-act="toggle-start"][aria-pressed="false"]:not([disabled]):not([data-key="barrow"]):not([data-key="strap"]), [data-act="rdy-toggle"][aria-pressed="false"]:not([data-key="WHEELBARROW"]):not([data-key="STRAPS"])';
  for (let i = 0; i < 40; i++) {
    const did = await ev(`(function(){ var e = document.querySelector(${J(OTHER)}); if (!e) return 0; e.click(); return 1; })()`);
    if (!did) { await wait(700); if (!(await ev(`!!document.querySelector(${J(OTHER)})`))) break; continue; }
    await wait(450);
  }
  await wait(800);
  const startBtn = async () => JSON.parse(await ev(`JSON.stringify((function(){ var b = document.querySelector('[data-act="start-route-now"]'); return b ? { text: b.textContent.trim(), disabled: !!b.disabled } : null; })())`));
  let sb = await startBtn();
  ok('everything else done: the route still cannot start', !!sb && sb.disabled && /Confirm every item first/.test(sb.text), sb);
  ok('  and the screen says 2 items are left', /2 items left to confirm/.test(await ev(`document.getElementById('main').innerText`)));
  await ev(`(function(){ var b = document.querySelector('[data-gear="barn"]'); window.scrollTo(0, Math.max(0, b.getBoundingClientRect().top + window.pageYOffset - 70)); return 1; })()`); await wait(250);
  await chrome.screenshot('gear-start-today-390');
  {
    await chrome.setViewport(320, 700); await render(); await ev(DOUBLE);
    const big = JSON.parse(await ev(BARN));
    ok('320px / 200% text: the barn block fits, nothing in it off screen', big.present && big.blockInside && !big.wide.length && (big.rows || []).every((r) => r.inside), big);
    await ev(UNDOUBLE); await chrome.setViewport(390, 844); await render();
  }
  /* He looks in the truck and taps the two. */
  for (const k of ['WHEELBARROW', 'STRAPS']) {
    await ev(`document.querySelector('[data-gear="barn"] [data-key="${k}"]').click()`); await wait(700);
  }
  barn = JSON.parse(await ev(BARN));
  eq('this morning he taps the two: both ticked', (barn.rows || []).map((r) => r.on), [true, true]);
  for (let i = 0; i < 10; i++) { sb = await startBtn(); if (sb && !sb.disabled) break; await wait(600); }
  ok('  and the route can start', !!sb && !sb.disabled, sb);
  let srv = null;
  for (let i = 0; i < 10; i++) {
    srv = (await api('/api/driver/readiness?date=' + DAY, { token })).data;
    const got = (srv && srv.items || []).filter((x) => x.key === 'WHEELBARROW' || x.key === 'STRAPS');
    if (got.length === 2 && got.every((x) => x.state === 'CONFIRMED')) break;
    await wait(800);
  }
  const both = (srv && srv.items || []).filter((x) => x.key === 'WHEELBARROW' || x.key === 'STRAPS');
  const todayIs = await ev(`HSFBusinessDate.today(Date.now())`);
  ok('  HSF’s departure list (Lyle’s readiness view) has both confirmed, today',
     both.length === 2 && both.every((x) => x.state === 'CONFIRMED' && x.confirmed_at &&
       new Date(x.confirmed_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }) === todayIs), both);
} catch (e) {
  failures++; console.log('FAIL suite threw: ' + (e && e.stack || e));
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
