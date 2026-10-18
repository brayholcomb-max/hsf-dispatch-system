/* TODAY FOCUS (today-focus-1, owner rule 2026-10-05).
 *
 *   "Sometimes the main thing on Today, you can't click it. It doesn't bring you to what you
 *    actually need to do. The previous changes and all that stuff sometimes get really convoluted."
 *
 * TODAY shows only what needs a person now, and every card's main action opens the thing to do.
 * History, the day's status, the drivers and their phones, and cards that are information sit
 * behind one compact link. This suite asserts, as Lyle (OPERATOR) and as Bray (BRAY):
 *
 *   1. every card on the main list has a main button, the whole card reaches it, and it opens
 *      something (a sheet, a panel or another screen), never nothing;
 *   2. each kind of card opens its exact target (a table of card kinds through the app's own
 *      renderer), including the ones that used to open a driver's truck for a phone problem;
 *   3. no information card is on the main list; the day's status, the drivers, the phones and
 *      WHAT CHANGED are one tap away, behind "Recent changes";
 *   4. an empty TODAY says "Nothing needs you right now" with the next thing in one tappable line;
 *   5. at 390 and 320: no sideways scroll, and nothing ends up under the tab bar.
 *   6. (owner-review-train-3) only the single most important item takes TODAY; everything else is ONE line,
 *      "N more things", that opens a page of its own with a back button in the header (not an in-place
 *      expander); alerts, the name, MORE and LOCK live in one Menu button. Checks 1, 3 and 4 above are read on
 *      the page where the thing now is: the lead on TODAY, the rest (and "Recent changes") on that page.
 *
 * Fixtures: a far-future day (emptyDays) with a driver who said yes and has no truck (Bray's
 * GET_TRUCK_INFO) and a long-distance order with no price (Lyle's). Taken out of production at the
 * end. The empty state is drawn from TODAY's own answer with the work removed by a test shim on
 * fetch, never product code.
 *
 *   node tests/browser/today-focus.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  const j = await r.json().catch(() => null);
  return { status: r.status, data: j && j.data !== undefined ? j.data : j };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => DB_FILE ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim() : '';
const lit = (s) => (s === null || s === undefined ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
const TS = new Date().toISOString();

/* ------------------------------------------------------------ fixtures */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6131, count: 1 });
const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZ Tfocus Nocar ' + stamp,
  phone: '(555) 017-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: false } });
const NOCAR = drv.data && drv.data.driver_id;
await call('/api/operator/availability', { body: { date: DAY, driver_id: NOCAR, response: 'YES' } });
const ord = await call('/api/operator/orders', { headers: { 'X-HSF-Test-Road-Minutes': '80', 'X-HSF-Test-Road-Miles': '64' },
  body: { source_type: 'MANUAL', source_key: 'tfocus-' + stamp, customer_name: 'ZZ Tfocus Farway ' + stamp,
    phone: '(555) 018-' + stamp.slice(-4), address: '9 Invented Tfocus Ridge, Dawsonville', service: 'STACKED',
    requested_date: DAY, source_timestamp: TS, items: [{ package: 'JUNIOR', quantity: 1 }] } });
const FAR = ord.data && ord.data.order_id;
/* operator-release-b-3 (owner 2026-10-12): an unsent confirmation carries the fee and the separate fee card is folded into it, so this
   order is confirmed by phone first; this suite is about the fee card's place on TODAY (the path for an order confirmed before its
   drive was known). The folded case is tests/browser/confirmation-with-fee.browser.mjs. */
await call('/api/operator/messages-due', { body: { order_id: FAR, type: 'ACK_SENT', action: 'ALREADY_HANDLED', channel: 'CALL',
  note: 'phoned the customer', idempotency_key: 'tfocus-ack-' + stamp } });
await call('/api/operator/staffing-decision?date=' + DAY, { headers: { 'X-HSF-Test-Road': '1' } });
ok('setup: a far-future day, a driver with no truck, a long-distance order', !!DAY && !!NOCAR && !!FAR, { DAY, NOCAR, FAR });
/* owner-ux-test-1: a driver WITH a truck says on his phone "I'm bringing a different truck" for DAY
   (driver-simplify-1's /api/driver/truck-notice raises Lyle's DRIVER_TRUCK_CHANGE obligation, entity
   driver_day "<driver>:<date>"). The phone endpoint is not in the owner review train, so the obligation
   is written the way that endpoint writes it; what is under test is the Operator side. */
const drv2 = await call('/api/operator/drivers', { body: { display_name: 'ZZ Tfocus Swap ' + stamp,
  phone: '(555) 017-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: false } });
const SWAP = drv2.data && drv2.data.driver_id;
await call('/api/operator/trucks', { body: { driver_id: SWAP, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 6, year: '2018', make: 'Toyota', model: 'Tacoma',
  evidence_note: 'today-focus fixture. Not a real measurement.' } });
let swapOk = false;
try {
  sql(`INSERT INTO operator_obligations (id, type, entity_type, entity_id, urgency, summary, detail, created_at, data_mode)
       VALUES ('obl_tf_swap_${stamp}', 'DRIVER_TRUCK_CHANGE', 'driver_day', ${lit(SWAP + ':' + DAY)}, 'HIGH',
       'ZZ Tfocus Swap is bringing a different truck', 'Their route waits until you set it up.', ${lit(TS)}, 'PRODUCTION')`);
  swapOk = true;
} catch { swapOk = false; }
ok('setup: a driver with a truck said "different truck" for that day (one DRIVER_TRUCK_CHANGE card)', swapOk && !!SWAP, { SWAP, swapOk });

/* ------------------------------------------------------------ the phone */
let chrome = null;
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(150); } return false; }
async function openAs(identity) {
  if (chrome) { try { chrome.close(); } catch { /* gone */ } }
  chrome = await Chrome.launch(ART);
  if (!chrome) { console.log('NOT RUN — Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`); process.exit(failures ? 1 : 0); }
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value='TF '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as ' + identity, await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  /* Nothing a click-through opens may write: confirmations are answered no. Plus the empty-state shim. */
  await js(`(function(){ window.confirm=function(){return false;}; window.prompt=function(){return null;};
    if (window.__tfShim) return 1; window.__tfShim = true; var f = window.fetch;
    window.fetch = function (u, o) {
      var p = f.call(this, u, o);
      if (!window.__tfEmpty || !/\\/api\\/operator\\/today\\?/.test(String(u))) return p;
      return p.then(function (r) { return r.clone().json().then(function (j) {
        var d = j && j.data ? j.data : j;
        d.needs_you = []; d.action_count = 0;
        if (d.saturday && d.saturday.cycle) { d.saturday.cycle.action = null; d.saturday.cycle.waiting_on = null; }
        return new Response(JSON.stringify(j), { status: r.status, headers: { 'Content-Type': 'application/json' } }); }); });
    }; return 1; })()`);
}
const goToday = async () => {
  await js(`(function(){ var c=document.getElementById('opSheet'); if(c) c.remove();
    [].forEach.call(document.querySelectorAll('body > .float-panel, body > .sheet-backdrop'), function(p){p.remove();});
    document.querySelector('.tab[data-screen="money"]').click(); document.querySelector('.tab[data-screen="today"]').click(); return 1; })()`);
  const up = await waitFor(`document.getElementById('needsBody') && !/Loading/.test(document.getElementById('needsBody').innerText) && document.getElementById('cycleBody') && document.getElementById('cycleBody').children.length + document.getElementById('needsBody').children.length > 0`, 30000);
  await wait(1500);
  return up;
};

/* owner-review-train-3: TODAY shows ONE item; the others are on the page behind "N more things". */
const openMore = async () => {
  await js(`(function(){ var b=document.querySelector('#main [data-act="today-more"]'); if(b) b.click(); return !!b; })()`);
  return waitFor(`document.querySelector('#todayMoreHead') && !document.querySelector('#todayMoreHead').classList.contains('today-off')`, 10000);
};
const backToLead = async () => {
  await js(`(function(){ var b=document.getElementById('backBtn'); if(b && !b.hidden) b.click(); return 1; })()`);
  return waitFor(`document.querySelector('#todayMore') && !document.querySelector('#todayMore').classList.contains('today-off')`, 10000);
};
/* The visible main list: every card on the page being shown that is not folded behind a tap. */
const MAIN_LIST = `(function(){
  var main=document.getElementById('main');
  var shut=function(n){ var d=n.closest('details'); return !!((d && !d.open) || n.closest('.today-off')); };
  var cards=[].slice.call(main.querySelectorAll('.exc, .card--cycle')).filter(function(n){ return !n.closest('#recentBox') && !shut(n); });
  return cards.map(function(n, i){
    var m=n.querySelector('[data-main="1"]') || (n.matches('.card--cycle') ? n.querySelector('.btn--big[data-act]') : null);
    var r=m ? m.getBoundingClientRect() : null;
    return { i: i, cls: String(n.className), head: (n.querySelector('.exc-who, .cycle-head')||{}).textContent || '',
      act: m && m.getAttribute('data-act'), id: m && m.getAttribute('data-id'), date: m && m.getAttribute('data-date'),
      shown: !!(r && r.width > 0 && r.height > 0), disabled: !!(m && m.disabled) };
  });
})()`;
const WHERE = `(function(){
  var fp=document.querySelector('body > .float-panel'); if(fp) return { kind:'PANEL', title:(fp.querySelector('h2')||{}).textContent||'' };
  var s=document.querySelector('#opSheet .sheet'); if(s) return { kind:'SHEET', title:(s.querySelector('h2')||{}).textContent||'' };
  var t=document.querySelector('.tab.tab--on'); var h=document.querySelector('#main h2, #main h1'); var rd=document.getElementById('routeDate');
  var rb=document.getElementById('recentBox');
  return { kind:'SCREEN', onToday: !!document.getElementById('needsBody'), recentOpen: !!(rb && rb.open), title: h ? h.textContent : '', day: rd ? rd.value : null };
})()`;

async function checkIdentity(identity) {
  console.log('\n== ' + identity + ' ==');
  await openAs(identity);
  ok(identity + ': TODAY paints', await goToday());
  const list = await js(MAIN_LIST);
  ok(identity + ': the main list has at least one card or says nothing needs you',
    list.length > 0 || await js(`/Nothing needs you right now/i.test(document.getElementById('main').innerText)`), list.length);
  const dead = list.filter((c) => !c.act || !c.shown || c.disabled);
  ok(identity + ': 1. every card on the main list has a main button that is on the card and enabled', dead.length === 0, dead);
  /* 6. ONE item takes the screen; the rest is one line. */
  ok(identity + ': 6. TODAY shows ONE item, not a list (at most one card or day card on the screen)', list.filter((c) => !/cycle-line/.test(c.cls)).length <= 1, list);
  const line = await js(`(function(){ var b=document.querySelector('#main [data-act="today-more"]'); var l=document.getElementById('todayMore');
    return b && l && !l.classList.contains('today-off') ? { text: b.textContent.replace(/\\s+/g,' ').trim(), count: Number(b.getAttribute('data-count')) } : null; })()`);
  ok(identity + ': 6. everything else is ONE line, "N more things" (or "Recent changes" when there is no more)', !!line && (/^\d+ more things?/.test(line.text) || /^Recent changes/.test(line.text)), line);
  const moreOpened = await openMore();
  ok(identity + ': 6. the line opens a page of its own: a back button in the header, the lead is not on it', moreOpened &&
    await js(`(function(){ var b=document.getElementById('backBtn'); return !!b && !b.hidden && !document.querySelector('#main .today-lead:not(.today-off)'); })()`));
  const more = await js(MAIN_LIST);
  const deadMore = more.filter((c) => !c.act || !c.shown || c.disabled);
  ok(identity + ': 6. every card on that page has a main button that is on the card and enabled', deadMore.length === 0, deadMore);
  ok(identity + ': 6. the number on the line is the number of things on that page' + (line ? ' (' + line.count + ')' : ''), !!line && (line.count === 0 || line.count === more.length), { line, more: more.length });
  await chrome.screenshot('today-focus-' + identity.toLowerCase() + '-more-390');
  ok(identity + ': 6. the back button returns to the one item', await backToLead() && (await js(MAIN_LIST)).length === list.length);

  /* 1. where each one goes (the first eight on the page being shown; every one opens something, never nothing). */
  const tapList = list.map((c) => ({ ...c, page: 'lead' })).concat(more.map((c) => ({ ...c, page: 'more' })));
  for (const c of tapList.slice(0, 10)) {
    await goToday();
    if (c.page === 'more') await openMore();
    const clicked = await js(`(function(){ var shut=function(n){ var d=n.closest('details'); return !!((d && !d.open) || n.closest('.today-off')); };
      var cards=[].slice.call(document.querySelectorAll('#main .exc, #main .card--cycle')).filter(function(n){ return !n.closest('#recentBox') && !shut(n); });
      var n=cards[${c.i}]; if(!n) return 'NO_CARD';
      /* the headline, not the button: the whole card is the way in */
      var h=n.querySelector('.exc-who, .cycle-head') || n; h.click(); return 'CLICKED'; })()`);
    await wait(2200);
    const w = await js(WHERE);
    const opened = clicked === 'CLICKED' && (w.kind !== 'SCREEN' || !w.onToday || (c.act === 'cycle-phones' && w.recentOpen));
    ok(identity + ': 1. tapping "' + c.head.slice(0, 50) + '" (' + c.act + ') opens ' + w.kind + ' ' + String(w.title).slice(0, 40), opened, { c, w });
  }

  /* 3. nothing informational on the main list. Back on TODAY first: the last card tapped above may
     have opened another screen (a go-routes card last in the list), and this reads TODAY's own DOM
     (owner-ux-test-1: with a fourth card on the list the loop ended on ROUTES). */
  await goToday();
  ok(identity + ': 3. on TODAY itself Recent changes, the day status and the drivers are not on the screen at all', await js(`(function(){ var rb=document.getElementById('recentBox'); return !!rb && rb.classList.contains('today-off') && rb.getBoundingClientRect().height === 0; })()`));
  await openMore();
  const info = await js(`(function(){ var m=document.getElementById('main'); var rb=document.getElementById('recentBox');
    var outside=function(sel){ return [].slice.call(m.querySelectorAll(sel)).filter(function(n){ return !rb || !rb.contains(n); }).length; };
    return { stage: outside('.card--stage'), drivers: outside('.card--drivers'), phones: outside('.card--phones'),
      feed: outside('#activityBody'), info: outside('.card--info'), recent: !!rb && !rb.open,
      link: (document.getElementById('recentLink')||{}).textContent || '' }; })()`);
  ok(identity + ': 3. the day status, drivers, phones, information cards and WHAT CHANGED are not on the main list',
    info.stage === 0 && info.drivers === 0 && info.phones === 0 && info.feed === 0 && info.info === 0, info);
  ok(identity + ': 3. they are behind one closed link, "Recent changes"', info.recent && /^Recent changes/.test(info.link), info);
  await js(`document.getElementById('recentLink').click()`);
  ok(identity + ': 3. one tap opens it: WHAT CHANGED and the way into the day are there',
    await waitFor(`document.getElementById('recentBox').open && /What changed/i.test(document.getElementById('activityBody').innerText) && !!document.querySelector('#recentBox [data-act="stage-go"]')`, 20000));
  await js(`document.querySelector('#recentBox [data-act="go-activity"]').click()`);
  ok(identity + ': 3. and the whole history is one more tap', await waitFor(`/What changed/i.test((document.querySelector('#main h2')||{}).textContent||'')`, 15000));

  /* 5. layout */
  await goToday();
  for (const [w, h] of [[390, 844], [320, 700]]) {
    await chrome.setViewport(w, h); await wait(500);
    const m = await js(`(function(){ window.scrollTo(0, document.documentElement.scrollHeight); var tb=document.getElementById('tabs').getBoundingClientRect().top;
      var link=document.querySelector('#main [data-act="today-more"]').getBoundingClientRect();
      var cov=[].slice.call(document.querySelectorAll('#main [data-main="1"]')).filter(function(b){ var d=b.closest('details'); return !((d && !d.open) || b.closest('.today-off')); }).map(function(b){
        b.scrollIntoView({block:'center'}); var r=b.getBoundingClientRect(); var at=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
        return !!at && (at===b || b.contains(at)); });
      return { sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, linkBottom: Math.round(link.bottom), tabTop: Math.round(tb), covered: cov.filter(function(x){return !x;}).length, n: cov.length }; })()`);
    ok(identity + ' @' + w + ': 5. no sideways scroll', m.sw <= m.vw + 1, m);
    ok(identity + ' @' + w + ': 5. the last thing on TODAY (the "N more things" line) ends above the tab bar', m.linkBottom <= m.tabTop + 1, m);
    ok(identity + ' @' + w + ': 5. no main button is covered', m.covered === 0, m);
    await js(`window.scrollTo(0,0)`); await wait(200);
    await chrome.screenshot('today-focus-' + identity.toLowerCase() + '-' + w);
  }
  await chrome.setViewport(390, 844);
}

await checkIdentity('OPERATOR');
/* The fixture cards land where the owner split puts them. */
{
  /* owner-review-train-3: a card that is not the one item is on the "N more things" page; it must be there and SHOWN. */
  const findShown = (sel) => js(`(function(){ var b=document.querySelector(${JSON.stringify(sel)}); if(!b) return null; var d=b.closest('details'); if(d) d.open=true;
    return b.closest('.today-off') ? null : { act: b.getAttribute('data-act') }; })()`);
  const onSomePage = async (sel) => {
    await goToday();
    let c = await findShown(sel);
    if (!c) { await openMore(); c = await findShown(sel); }
    return c;
  };
  const card = await onSomePage('#main [data-main="1"][data-act="fee-text-open"][data-id=' + JSON.stringify(FAR) + ']');
  ok('Lyle: the long-distance order is on his TODAY and its main button opens the fee text', !!card, card);
  if (card) {
    await js(`document.querySelector('#main [data-main="1"][data-act="fee-text-open"][data-id=${JSON.stringify(FAR)}]').click()`);
    ok('   TEXT opens the fee-text sheet for that order', await waitFor(`/^(Text|Waiting on) /i.test((document.querySelector('#opSheet h2')||{}).textContent||'')`, 15000));
  }
}

/* owner-ux-test-1: the "different truck" card is on Lyle's TODAY and opens that driver's truck. */
{
  const sel = '#main [data-main="1"][data-act="fix-truck"][data-id=' + JSON.stringify(SWAP) + ']';
  const info = () => js(`(function(){ var b=document.querySelector(${JSON.stringify(sel)}); if(!b || b.closest('.today-off')) return null; var d=b.closest('details'); if(d) d.open=true;
    var c=b.closest('.exc'); return { label: b.textContent, inRecent: !!b.closest('#recentBox'), title: c ? (c.querySelector('.exc-who, h3, strong')||c).textContent.slice(0, 120) : null }; })()`);
  await goToday();
  let card = await info();
  if (!card) { await openMore(); card = await info(); }
  ok('Lyle: the "different truck" card is on his TODAY (not under Recent changes) and its main button is SET UP THE TRUCK',
    !!card && !card.inRecent && /SET UP THE TRUCK/.test(card.label), card);
  if (card) {
    await js(`document.querySelector(${JSON.stringify(sel)}).click()`);
    ok('   it opens that driver\u2019s truck sheet', await waitFor(`/TFOCUS SWAP/i.test((document.querySelector('#opSheet h2')||{}).textContent||'')`, 15000));
    await goToday();
  }
}

/* 2. every kind of card, through the app's own renderer: the main button and its exact target. */
console.log('\n== 2. each kind of card opens its exact target ==');
{
  const D = 'drv_tf_x', O = 'ord_tf_x';
  const cases = [
    [{ type: 'DRIVER_NOT_PAIRED', driver_id: D, route_date: '2031-01-04' }, 'pair-driver', D, null],
    [{ type: 'DRIVER_DROPPED_OUT', driver_id: D, route_date: '2031-01-04', urgent: true }, 'go-routes', null, '2031-01-04'],
    [{ type: 'DRIVER_CLOSEOUT_OPEN', driver_id: D, route_date: '2031-01-04' }, 'go-routes', null, '2031-01-04'],
    [{ type: 'STOP_LEFT_UNFINISHED', driver_id: D, order_id: O }, 'order-edit', O, null],
    [{ type: 'DRIVER_PHONE_NOT_READY', driver_id: D, for_date: '2031-01-04' }, 'cycle-phones', null, '2031-01-04'],
    /* operator-dead-ends-1 (in this train) opens the driver's own record, outlined, rather than the list. */
    /* DRIVER_FIRST_ROUTES ("First routes: ride-along with Lyle") replaced DRIVER_NOT_TRAINED, owner 2026-10-17. */
    [{ type: 'DRIVER_FIRST_ROUTES', driver_id: D }, 'roster-open', D, null],
    [{ type: 'OBLIGATION_GET_TRUCK_INFO', obligation_type: 'GET_TRUCK_INFO', entity_id: D }, 'fix-truck', D, null],
    [{ type: 'OBLIGATION_TRUCK_CAPACITY_CONCERN', obligation_type: 'TRUCK_CAPACITY_CONCERN', entity_id: 'trk_1', truck_driver_id: D }, 'fix-truck', D, null],
    /* owner-ux-test-1: driver-simplify-1's two phone notices open THAT driver's truck sheet. */
    [{ type: 'OBLIGATION_DRIVER_TRUCK_CHANGE', obligation_type: 'DRIVER_TRUCK_CHANGE', entity_type: 'driver_day', entity_id: D + ':2031-01-04', truck_driver_id: D, for_date: '2031-01-04' }, 'fix-truck', D, null],
    [{ type: 'OBLIGATION_DRIVER_TRUCK_CHANGE', obligation_type: 'DRIVER_TRUCK_CHANGE', entity_type: 'driver_day', entity_id: D + ':2031-01-04' }, 'fix-truck', D, null],
    [{ type: 'OBLIGATION_DRIVER_NEEDS_TRUCK', obligation_type: 'DRIVER_NEEDS_TRUCK', entity_type: 'driver', entity_id: D }, 'fix-truck', D, null],
    [{ type: 'OBLIGATION_APPROVE_ROUTE', obligation_type: 'APPROVE_ROUTE', entity_id: 'rte_1', route_date: '2031-01-04' }, 'go-routes', null, '2031-01-04'],
    [{ type: 'OBLIGATION_REAPPROVE', obligation_type: 'REAPPROVE', entity_id: 'rte_1', route_date: '2031-01-04' }, 'go-routes', null, '2031-01-04'],
    [{ type: 'AVAILABILITY_GAP' }, 'outreach-open', null, null],
    [{ type: 'BRING_LOAD', delivery_date: '2031-01-04' }, 'go-routes', null, '2031-01-04'],
    [{ type: 'HISTORICAL_CLOSEOUT_NEEDED', business_date: '2031-01-04' }, 'more-open', 'manualday', null],
    [{ type: 'EMPLOYEE_OWED', driver_id: D }, 'go-money', null, null],
    [{ type: 'CASH_WITH_DRIVER', driver_id: D }, 'go-money', null, null],
    [{ type: 'PAY_HOURS_NEEDED' }, 'go-money', null, null],
    [{ type: 'PAY_HOURS_NEEDED', hours_driver_id: D, work_date: '2031-01-04' }, 'dm-hours', null, '2031-01-04'],
    [{ type: 'SERVICE_RECOVERY_DUE', service_recovery_id: 'svr_1' }, 'recovery-open', 'svr_1', null],
    [{ type: 'OBLIGATION_SOURCE_STALLED', obligation_type: 'SOURCE_STALLED', entity_id: 'ORDER_SYNC' }, 'more-open', 'sources', null],
    [{ type: 'OBLIGATION_MATCH_REVIEWER', obligation_type: 'MATCH_REVIEWER', queued: true, queue_count: 3 }, 'more-open', 'reviews', null],
    [{ type: 'OBLIGATION_LONG_DISTANCE_PRICE_REQUIRED', obligation_type: 'LONG_DISTANCE_PRICE_REQUIRED', entity_id: O }, 'fee-text-open', O, null],
    [{ type: 'OBLIGATION_LONG_DISTANCE_PRICE_REQUIRED', obligation_type: 'LONG_DISTANCE_PRICE_REQUIRED', entity_id: O, fee_phase: 'WAITING', fee_first_name: 'Colin' }, 'fee-text-open', O, null],
    [{ type: 'OBLIGATION_LONG_DISTANCE_PRICE_REQUIRED', obligation_type: 'LONG_DISTANCE_PRICE_REQUIRED', entity_id: O, fee_phase: 'ADDRESS' }, 'fee-orders', null, null],
    [{ type: 'OBLIGATION_DAY_REVIEW', obligation_type: 'DAY_REVIEW', entity_id: '2031-01-04' }, 'day-review', null, '2031-01-04'],
    [{ type: 'CUSTOMER_MESSAGE_ACK', order_id: O, message_type: 'ACK_SENT' }, 'msg-open', O, null],
    [{ type: 'PROBLEM_ACCESS', order_id: O, card_action: 'order-open' }, 'order-edit', O, null],
    [{ type: 'PROBLEM_ORDER_CHANGED_AFTER_APPROVAL', card_action: 'go-routes', card_action_label: 'RE-APPROVE THE ROUTE', route_date: '2031-01-04' }, 'go-routes', null, '2031-01-04'],
    [{ type: 'DRIVER_HAS_TWO_PHONES', device_id: 'dev_1', driver_id: D }, 'revoke-driver-dev', 'dev_1', null]
  ];
  for (const [nx, act, id, date] of cases) {
    const got = await js(`(function(){ var d=document.createElement('div'); d.innerHTML=window.__hsfTodayCard(${JSON.stringify({ title: 'T', detail: '', ...nx })});
      var m=d.querySelector('[data-main="1"]'); return m ? { act: m.getAttribute('data-act'), id: m.getAttribute('data-id'), date: m.getAttribute('data-date'), label: m.textContent } : null; })()`);
    ok('2. ' + nx.type + ' -> ' + act + (id ? ' ' + id : '') + (date ? ' ' + date : ''),
      !!got && got.act === act && (id === null || got.id === id) && (date === null || got.date === date), got);
  }
  const noTruck = await js(`(function(){ var d=document.createElement('div'); d.innerHTML=window.__hsfTodayCard({ title:'Driver has no paired phone', type:'DRIVER_NOT_PAIRED', driver_id:'x' });
    return !d.querySelector('[data-act="fix-truck"]'); })()`);
  ok('2. a card about a phone never offers the truck sheet', noTruck);
  const info = await js(`(function(){ var d=document.createElement('div'); d.innerHTML=window.__hsfTodayCard({ title:'Something happened', type:'SOMETHING_NEW' });
    return !d.querySelector('[data-main="1"]'); })()`);
  ok('2. a card with nothing to open has no main button (it goes under Recent changes, not on the list)', info);
}

await checkIdentity('BRAY');
{
  await goToday();
  let card = await js(`(function(){ var b=document.querySelector('#main [data-main="1"][data-act="fix-truck"][data-id=${JSON.stringify(NOCAR)}]');
    if(!b) return null; if(b.closest('.today-off')) return 'HIDDEN'; return 1; })()`);
  if (card === 'HIDDEN') { await openMore(); card = await js(`(function(){ var b=document.querySelector('#main [data-main="1"][data-act="fix-truck"][data-id=${JSON.stringify(NOCAR)}]'); return b && !b.closest('.today-off') ? 1 : null; })()`); }
  ok('Bray: the truckless driver is on his TODAY and the button opens that driver’s truck, not the list', !!card);
  if (card) {
    await js(`document.querySelector('#main [data-main="1"][data-act="fix-truck"][data-id=${JSON.stringify(NOCAR)}]').click()`);
    ok('   it opens his truck sheet', await waitFor(`/TFOCUS NOCAR/i.test((document.querySelector('#opSheet h2')||{}).textContent||'')`, 15000));
  }
}

/* 4. the empty TODAY, both identities */
console.log('\n== 4. nothing needs you ==');
for (const identity of ['BRAY', 'OPERATOR']) {
  if (identity === 'OPERATOR') await openAs('OPERATOR');
  await js(`window.__tfEmpty = true; 1`);
  await goToday();
  await waitFor(`/Nothing needs you right now/i.test(document.getElementById('main').innerText)`, 15000);
  const e = await js(`(function(){ var m=document.getElementById('main'); var line=m.querySelector('.card--clear .cycle-line-btn');
    var shut=function(n){ var d=n.closest('details'); return !!(d && !d.open); };
    return { says: /Nothing needs you right now\\./i.test(m.innerText), line: line ? line.innerText.replace(/\\s+/g,' ') : null,
      cards: [].slice.call(m.querySelectorAll('.exc')).filter(function(n){ return !n.closest('#recentBox') && !shut(n); }).length,
      lines: m.querySelectorAll('.card--clear .cycle-line').length }; })()`);
  ok(identity + ': 4. it says "Nothing needs you right now."', e.says, e);
  ok(identity + ': 4. with the next thing in one line, and no cards', e.lines === 1 && !!e.line && e.cards === 0, e);
  await chrome.screenshot('today-focus-empty-' + identity.toLowerCase() + '-390');
  await js(`document.querySelector('.card--clear .cycle-head').click()`);
  await wait(2000);
  const w = await js(WHERE);
  ok(identity + ': 4. tapping that line opens the day', w.kind !== 'SCREEN' || (!w.onToday && !!w.day) || /DAY|SATURDAY|MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SUNDAY/i.test(w.title), w);
  await js(`window.__tfEmpty = false; 1`);
}
try { chrome.close(); } catch { /* gone */ }

/* ------------------------------------------------------------ tidy the fixture away */
{
  const tidy = [
    `UPDATE operator_obligations SET completed_at = ${lit(TS)}, completed_by = 'TEST_CLEANUP' WHERE completed_at IS NULL
       AND (entity_id IN (${lit(NOCAR)}, ${lit(FAR)}, ${lit(DAY)}) OR entity_id LIKE ${lit(DAY + '%')} OR entity_id LIKE ${lit(SWAP + ':%')})`,
    `UPDATE drivers SET active = 0 WHERE id = ${lit(SWAP)}`,
    `UPDATE orders SET order_status = 'CANCELED' WHERE id = ${lit(FAR)}`,
    `UPDATE drivers SET active = 0 WHERE id = ${lit(NOCAR)}`
  ];
  for (const q of tidy) { try { sql(q); } catch { /* the next run proves its own day empty anyway */ } }
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
