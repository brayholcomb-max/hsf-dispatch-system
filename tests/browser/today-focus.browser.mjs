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
 *   4. an empty TODAY says "Nothing to do right now." (operator-redesign-1: no path is drawn when it holds nothing);
 *   5. at 390 and 320: no sideways scroll, and nothing ends up under the tab bar.
 *   6. (operator-redesign-1, owner 2026-10-18, replacing owner-review-train-3's "one item, then N more things") TODAY is
 *      a few paths, each one whole button, in the owner's order: the plan, Orders to answer, Follow-up texts, Other
 *      things. Only an urgent problem is a card on TODAY itself. Other things is a page of its own (back says Today),
 *      ONE card per page with Previous / Next and "1 of N" in the header; the day card, the day's status and Recent
 *      changes are on the plan page. Checks 1 and 3 are read on the page where each thing now is.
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
      document.getElementById('deviceLabel').value='TF '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as ' + identity, await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  /* Nothing a click-through opens may write: confirmations are answered no. Plus the empty-state shim. */
  await js(`(function(){ window.confirm=function(){return false;}; window.prompt=function(){return null;};
    if (window.__tfShim) return 1; window.__tfShim = true; var f = window.fetch;
    window.fetch = function (u, o) {
      var p = f.call(this, u, o);
      if (!window.__tfEmpty || !/\\/api\\/operator\\/(today\\?|messages\\?view=followups|messages-due|referral-leads|still-owed|fallback-packet\\?summary|waiting)/.test(String(u))) return p;
      return p.then(function (r) { return r.clone().json().then(function (j) {
        var d = j && j.data ? j.data : j;
        d.needs_you = []; d.action_count = 0;
        /* operator-redesign-1: the paths read their own lists; the empty state empties them too. */
        d.owed = 0; d.rows = []; if (d.older) { d.older.count = 0; d.older.rows = []; d.older.skippable = []; } d.due = []; d.days = []; d.other_texts = []; /* still-owed (money-texts-1): owed 0 reads as none */ if (Array.isArray(d.leads)) { d.leads = []; d.count = 0; }
        if (d.saturday && d.saturday.cycle) { d.saturday.cycle.action = null; d.saturday.cycle.waiting_on = null; }
        /* 'ALL': no open day either (operator-walkthrough-fixes-1: an open day is never "Nothing to do"). */
        if (window.__tfEmpty === 'ALL' && d.saturday) { d.saturday.cycle = null; }
        return new Response(JSON.stringify(j), { status: r.status, headers: { 'Content-Type': 'application/json' } }); }); });
    }; return 1; })()`);
}
const goToday = async () => {
  await js(`(function(){ var c=document.getElementById('opSheet'); if(c) c.remove();
    [].forEach.call(document.querySelectorAll('body > .float-panel, body > .sheet-backdrop'), function(p){p.remove();});
    document.querySelector('.tab[data-screen="money"]').click(); document.querySelector('.tab[data-screen="today"]').click(); return 1; })()`);
  const up = await waitFor(`document.getElementById('needsBody') && !/Loading/.test(document.getElementById('needsBody').innerText) && document.getElementById('todayBlocks') && !/Loading/.test(document.getElementById('todayBlocks').innerText)`, 30000);
  await wait(1500);
  return up;
};

/* operator-redesign-1 (owner 2026-10-18): TODAY is a few paths; everything that is not one of them is Other things, one
   card per page; the day card, the day's status and Recent changes are on the plan page. */
const openMore = async () => {
  await js(`(function(){ var b=document.querySelector('#main [data-act="today-more"]'); if(b) b.click(); return !!b; })()`);
  return waitFor(`!document.getElementById('todayMorePg').hidden`, 10000);
};
const openPlan = async () => {
  await js(`(function(){ var b=document.querySelector('#todayBlocks [data-path="plan"]'); if(b) b.click(); return !!b; })()`);
  return waitFor(`!document.getElementById('todayPlanPg').hidden`, 10000);
};
/* Other things, at card k (the pager is Previous / Next). */
const moreAt = async (k) => {
  for (let i = 0; i < 40; i++) { const moved = await js(`(function(){ var b=document.querySelector('#todayMore [data-act="more-prev"]'); if(!b || b.disabled) return false; b.click(); return true; })()`); if (!moved) break; await wait(380); }
  for (let i = 0; i < k; i++) { await js(`(function(){ var b=document.querySelector('#todayMore [data-act="more-next"]'); if(b && !b.disabled) b.click(); return 1; })()`); await wait(380); }
  await wait(200);
};
/* The index of the card a selector is in, among Other things. */
const moreIndexOf = (sel) => js(`(function(){ var b=document.querySelector(${JSON.stringify(sel)}); var c=b && b.closest('.exc'); return c ? [].indexOf.call(document.querySelectorAll('#needsBody .exc'), c) : -1; })()`);
const backToLead = async () => {
  await js(`(function(){ var b=document.getElementById('backBtn'); if(b && !b.hidden) b.click(); return 1; })()`);
  return waitFor(`!document.getElementById('todayLead').hidden`, 10000);
};
/* The visible cards: every card on the page being shown that is not folded behind a tap or on another page. */
const MAIN_LIST = `(function(){
  var main=document.getElementById('main');
  var shut=function(n){ var d=n.closest('details'); return !!((d && !d.open) || n.closest('.today-off') || n.closest('[hidden]')); };
  var cards=[].slice.call(main.querySelectorAll('.exc, .card--cycle')).filter(function(n){ return !n.closest('#recentBox') && !shut(n); });
  return cards.map(function(n, i){
    var m=n.querySelector('[data-main="1"]') || (n.matches('.card--cycle') ? n.querySelector('.btn--big[data-act]') : null);
    var r=m ? m.getBoundingClientRect() : null;
    return { i: i, cls: String(n.className), urgent: !!n.closest('#urgentBody'), head: (n.querySelector('.exc-who, .cycle-head')||{}).textContent || '',
      act: m && m.getAttribute('data-act'), id: m && m.getAttribute('data-id'), date: m && m.getAttribute('data-date'),
      shown: !!(r && r.width > 0 && r.height > 0), disabled: !!(m && m.disabled) };
  });
})()`;
const WHERE = `(function(){
  var fp=document.querySelector('body > .float-panel'); if(fp) return { kind:'PANEL', title:(fp.querySelector('h2')||{}).textContent||'' };
  var s=document.querySelector('#opSheet .sheet'); if(s) return { kind:'SHEET', title:(s.querySelector('h2')||{}).textContent||'' };
  var t=document.querySelector('.tab.tab--on'); var h=document.querySelector('#main h2, #main h1'); var rd=document.getElementById('routeDate');
  var rb=document.getElementById('recentBox'); var lead=document.getElementById('todayLead');
  return { kind:'SCREEN', onToday: !!document.getElementById('todayLead'), recentOpen: !!(rb && rb.open), title: h ? h.textContent : '', day: rd ? rd.value : null };
})()`;

const DECIDES = { 'pair-approve': 1, 'pair-deny': 1, 'revoke-driver-dev': 1, 'correction-decide': 1, 'cash-confirm': 1,
  'texts-checked': 1, 'gear-text': 1, 'nopkg-sms': 1, 'nopkg-copy': 1,
  /* address-truth-1: USE THIS changes the order's address; a headline tap never does it for him. */
  'addr-use': 1,
  /* pay-later-1: "Awaiting payment" 24 h on: its main button texts the customer (or copies the text), like gear-text. */
  'pay-later-text': 1, 'pay-later-copy': 1 };
async function checkIdentity(identity) {
  console.log('\n== ' + identity + ' ==');
  await openAs(identity);
  ok(identity + ': TODAY paints', await goToday());
  /* 6. TODAY IS PATHS. On TODAY itself only an urgent card (the problem banner) is a card; everything else is a path. */
  const lead = await js(MAIN_LIST);
  ok(identity + ': 6. TODAY is paths, not a list of cards (only an urgent problem is a card on it)', lead.every((c) => c.urgent), lead);
  ok(identity + ': 1. every urgent card has a main button that is on the card and enabled', lead.filter((c) => !c.act || !c.shown || c.disabled).length === 0, lead);
  const paths = await js(`[].map.call(document.querySelectorAll('#todayBlocks .path'), function (p) { return { id: p.getAttribute('data-path'), count: Number(p.getAttribute('data-count') || 0), tag: p.tagName }; })`);
  const at = (id) => paths.findIndex((p) => p.id === id);
  /* orders to answer first (owner 2026-10-20); referral leads after the follow-up texts (referral-followup-1) */
  /* Still owed (money-texts-1), when a money text is due, after the referral leads and before Other things. */
  const ORDER = ['answer', 'plan', 'follow', 'lead', 'owed', 'more'];
  ok(identity + ': 6. the paths are in the owner’s order (orders to answer, plan, follow-up texts, other things)',
    paths.every((p, i) => i === 0 || ORDER.indexOf(paths[i - 1].id) < ORDER.indexOf(p.id)), paths);
  ok(identity + ': 6. each path is one whole button', paths.every((p) => p.tag === 'BUTTON'), paths);
  /* Other things: one card per page, and the count is the number of things in it. */
  const more = [];
  if (at('more') >= 0) {
    const moreOpened = await openMore();
    ok(identity + ': 6. Other things opens a page of its own, with a back button that says Today', moreOpened &&
      await js(`(function(){ var b=document.getElementById('backBtn'); return !!b && !b.hidden && /Today/.test(b.textContent) && document.getElementById('todayLead').hidden; })()`));
    const n = await js(`document.querySelectorAll('#needsBody .exc').length`);
    for (let k = 0; k < n; k++) {
      await moreAt(k);
      const page = await js(MAIN_LIST);
      ok(identity + ': 6. Other things ' + (k + 1) + ' of ' + n + ' is ONE card, with its main button on it and enabled',
        page.length === 1 && !!page[0].act && page[0].shown && !page[0].disabled, page);
      if (page[0]) more.push({ ...page[0], k });
    }
    if (n > 1) { await moreAt(0); const hc = await js(`(document.getElementById('barCount')||{}).textContent`); ok(identity + ': 6. the header counts them ("1 of ' + n + '")', hc === '1 of ' + n, hc); }
    ok(identity + ': 6. the number on the path counts what is on that page (' + paths[at('more')].count + ')', paths[at('more')].count >= n && n > 0, { path: paths[at('more')], n });
    await chrome.screenshot('today-focus-' + identity.toLowerCase() + '-more-390');
    ok(identity + ': 6. the back button returns to the paths', await backToLead());
  }
  /* The plan page: the day card when it asks something, and the way into the day. */
  let plan = [];
  if (at('plan') >= 0) {
    ok(identity + ': the plan path opens its page', await openPlan());
    plan = (await js(MAIN_LIST)).map((c) => ({ ...c, page: 'plan' }));
    ok(identity + ': 1. every card on the plan page has a main button that is on the card and enabled', plan.filter((c) => !c.act || !c.shown || c.disabled).length === 0, plan);
    await backToLead();
  }

  /* 1. where each one goes (every card opens something, never nothing): tapped on its own page, by its headline. */
  const tapList = lead.map((c) => ({ ...c, page: 'lead' })).concat(more.map((c) => ({ ...c, page: 'more' }))).concat(plan);
  for (const c of tapList.slice(0, 10)) {
    await goToday();
    if (c.page === 'more') { await openMore(); await moreAt(c.k); }
    if (c.page === 'plan') await openPlan();
    const clicked = await js(`(function(){ var shut=function(n){ var d=n.closest('details'); return !!((d && !d.open) || n.closest('.today-off') || n.closest('[hidden]')); };
      var cards=[].slice.call(document.querySelectorAll('#main .exc, #main .card--cycle')).filter(function(n){ return !n.closest('#recentBox') && !shut(n); });
      var n=cards[${c.page === 'more' ? 0 : c.i}]; if(!n) return 'NO_CARD';
      /* the headline, not the button: the whole card is the way in */
      var h=n.querySelector('.exc-who, .cycle-head') || n; h.click(); return 'CLICKED'; })()`);
    await wait(2200);
    const w = await js(WHERE);
    /* A card whose main button DECIDES, approves, copies or sends is read on a headline tap and left for his own tap
       (the focus rule, FOCUS_OPENS / TAP_ALSO_OPENS): for those the tap must change nothing. Every other card opens. */
    if (DECIDES[c.act]) {
      ok(identity + ': 1. tapping "' + c.head.slice(0, 50) + '" (' + c.act + ') decides nothing for him: it stays on TODAY', clicked === 'CLICKED' && w.kind === 'SCREEN' && w.onToday, { c, w });
      continue;
    }
    const opened = clicked === 'CLICKED' && (w.kind !== 'SCREEN' || !w.onToday || (c.act === 'cycle-phones' && w.recentOpen));
    ok(identity + ': 1. tapping "' + c.head.slice(0, 50) + '" (' + c.act + ') opens ' + w.kind + ' ' + String(w.title).slice(0, 40), opened, { c, w });
  }

  /* 3. nothing informational on TODAY: the day status, drivers, phones and what changed are on the plan page, behind one
     closed link, "Recent changes". */
  await goToday();
  ok(identity + ': 3. on TODAY itself Recent changes, the day status and the drivers are not on the screen at all', await js(`(function(){ var rb=document.getElementById('recentBox'); return !!rb && rb.getBoundingClientRect().height === 0; })()`));
  if (await js(`!!document.querySelector('#todayBlocks [data-path="plan"]')`)) {
    await openPlan();
    const info = await js(`(function(){ var m=document.getElementById('main'); var rb=document.getElementById('recentBox');
      var outside=function(sel){ return [].slice.call(m.querySelectorAll(sel)).filter(function(n){ return (!rb || !rb.contains(n)) && !n.closest('[hidden]'); }).length; };
      return { stage: outside('.card--stage'), drivers: outside('.card--drivers'), phones: outside('.card--phones'),
        feed: outside('#activityBody'), info: outside('.card--info'), recent: !!rb && !rb.open,
        link: (document.getElementById('recentLink')||{}).textContent || '' }; })()`);
    ok(identity + ': 3. the day status, drivers, phones, information cards and WHAT CHANGED are not loose on the plan page',
      info.stage === 0 && info.drivers === 0 && info.phones === 0 && info.feed === 0 && info.info === 0, info);
    ok(identity + ': 3. they are behind one closed link, "Recent changes"', info.recent && /^Recent changes/.test(info.link), info);
    await js(`document.getElementById('recentLink').click()`);
    ok(identity + ': 3. one tap opens it: WHAT CHANGED and the way into the day are there',
      await waitFor(`document.getElementById('recentBox').open && /What changed/i.test(document.getElementById('activityBody').innerText) && !!document.querySelector('#recentBox [data-act="stage-go"]')`, 20000));
    await js(`document.querySelector('#recentBox [data-act="go-activity"]').click()`);
    ok(identity + ': 3. and the whole history is one more tap', await waitFor(`/What changed/i.test((document.querySelector('#main h2')||{}).textContent||'')`, 15000));
  }

  /* 5. layout */
  await goToday();
  for (const [w, h] of [[390, 844], [320, 700]]) {
    await chrome.setViewport(w, h); await wait(500);
    const m = await js(`(function(){ window.scrollTo(0, document.documentElement.scrollHeight); var tb=document.getElementById('tabs').getBoundingClientRect().top;
      var link=document.getElementById('todaySentLink').getBoundingClientRect();
      var cov=[].slice.call(document.querySelectorAll('#todayLead [data-main="1"], #todayBlocks .path')).filter(function(b){ var d=b.closest('details'); return !((d && !d.open) || b.closest('.today-off') || b.closest('[hidden]')); }).map(function(b){
        b.scrollIntoView({block:'center'}); var r=b.getBoundingClientRect(); var at=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
        return !!at && (at===b || b.contains(at)); });
      return { sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth, linkBottom: Math.round(link.bottom), tabTop: Math.round(tb), covered: cov.filter(function(x){return !x;}).length, n: cov.length }; })()`);
    ok(identity + ' @' + w + ': 5. no sideways scroll', m.sw <= m.vw + 1, m);
    ok(identity + ' @' + w + ': 5. the last thing on TODAY (Texts already sent) ends above the tab bar', m.linkBottom <= m.tabTop + 1, m);
    ok(identity + ' @' + w + ': 5. no path and no main button is covered', m.covered === 0, m);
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
    return b.closest('.today-off') || b.closest('[hidden]') ? null : { act: b.getAttribute('data-act') }; })()`);
  /* On TODAY, or on Other things at its own card, or on the plan page (operator-redesign-1). */
  const onSomePage = async (sel) => {
    await goToday();
    let c = await findShown(sel);
    if (!c) { await openMore(); const k = await moreIndexOf(sel); if (k >= 0) { await moreAt(k); c = await findShown(sel); } }
    if (!c) { await goToday(); await openPlan(); c = await findShown(sel); }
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
  const info = () => js(`(function(){ var b=document.querySelector(${JSON.stringify(sel)}); if(!b || b.closest('.today-off') || b.closest('[hidden]')) return null; var d=b.closest('details'); if(d) d.open=true;
    var c=b.closest('.exc'); return { label: b.textContent, inRecent: !!b.closest('#recentBox'), title: c ? (c.querySelector('.exc-who, h3, strong')||c).textContent.slice(0, 120) : null }; })()`);
  await goToday();
  let card = await info();
  if (!card) { await openMore(); const k = await moreIndexOf(sel); if (k >= 0) { await moreAt(k); card = await info(); } }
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
  const nocarSel = '#main [data-main="1"][data-act="fix-truck"][data-id=' + JSON.stringify(NOCAR) + ']';
  let card = await js(`(function(){ var b=document.querySelector(${JSON.stringify(nocarSel)});
    if(!b) return null; if(b.closest('.today-off') || b.closest('[hidden]')) return 'HIDDEN'; return 1; })()`);
  if (card === 'HIDDEN') { await openMore(); await moreAt(await moreIndexOf(nocarSel));
    card = await js(`(function(){ var b=document.querySelector(${JSON.stringify(nocarSel)}); return b && !b.closest('.today-off') && !b.closest('[hidden]') ? 1 : null; })()`); }
  /* TEN THINGS ON TODAY (books-rhythm-1, owner 2026-10-22: "at most the things that need someone today/tomorrow"). On the
     gate's crowded database a truck question for a far-future day ranks past the first ten, so it is behind "N more things
     can wait", one tap away in its own sheet with the same button. Reachable from TODAY is what this proves. */
  let inLater = false;
  if (!card) {
    await js(`(function(){ var b=document.querySelector('#main .exc--later [data-act="today-later"]'); if(b) b.click(); return 1; })()`);
    inLater = await waitFor(`document.querySelector('#opSheet [data-main="1"][data-act="fix-truck"][data-id=${JSON.stringify(NOCAR)}]')`, 10000);
    if (inLater) card = 1;
  }
  ok('Bray: the truckless driver is on his TODAY and the button opens that driver’s truck, not the list', !!card);
  if (card) {
    await js(`document.querySelector('${inLater ? '#opSheet' : '#main'} [data-main="1"][data-act="fix-truck"][data-id=${JSON.stringify(NOCAR)}]').click()`);
    ok('   it opens his truck sheet', await waitFor(`/TFOCUS NOCAR/i.test((document.querySelector('#opSheet h2')||{}).textContent||'')`, 15000));
  }
}

/* 4. the empty TODAY, both identities: no path has anything in it, so none is drawn (O1). */
console.log('\n== 4. nothing to do ==');
for (const identity of ['BRAY', 'OPERATOR']) {
  if (identity === 'OPERATOR') await openAs('OPERATOR');
  /* 4a. Nothing for this person, but a day is still open (walkthrough 2026-10-22: Lyle's laptop said "Nothing to do right
     now." while Saturday still needed a driver): it says so, names the day, and opens it. */
  await js(`window.__tfEmpty = true; 1`);
  await goToday();
  const opened = await waitFor(`/Nothing (for you|to do) right now/i.test(document.getElementById('main').innerText)`, 15000);
  const o = await js(`(function(){ var c=document.getElementById('todayClear'); return c ? { open: c.getAttribute('data-open-day'),
    text: c.innerText.replace(/\s+/g,' '), btn: !!c.querySelector('[data-act="go-routes"][data-date]') } : null; })()`);
  if (o && o.open) {
    ok(identity + ': 4a. an open day is never "Nothing to do": "Nothing for you right now", the day, and a way in',
      opened && /Nothing for you right now/.test(o.text) && !/Nothing to do right now/.test(o.text) && o.btn, o);
    await chrome.screenshot('opfix-today-open-day-' + identity.toLowerCase() + '-390');
  } else {
    ok(identity + ': 4a. (no open day in this fixture: the plain empty state)', opened, o);
  }
  /* 4b. Nothing open anywhere: the plain empty state. */
  await js(`window.__tfEmpty = 'ALL'; 1`);
  await goToday();
  await waitFor(`/Nothing to do right now/i.test(document.getElementById('main').innerText)`, 15000);
  const e = await js(`(function(){ var m=document.getElementById('main');
    var shut=function(n){ var d=n.closest('details'); return !!((d && !d.open) || n.closest('[hidden]')); };
    return { says: /Nothing to do right now\./i.test(document.getElementById('todayLead').innerText),
      paths: document.querySelectorAll('#todayBlocks .path').length,
      cards: [].slice.call(m.querySelectorAll('.exc')).filter(function(n){ return !n.closest('#recentBox') && !shut(n); }).length,
      sent: !!document.getElementById('todaySentLink') }; })()`);
  ok(identity + ': 4. it says "Nothing to do right now."', e.says, e);
  ok(identity + ': 4. with no path and no card, and the quiet link to the texts already sent', e.paths === 0 && e.cards === 0 && e.sent, e);
  await chrome.screenshot('today-focus-empty-' + identity.toLowerCase() + '-390');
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
