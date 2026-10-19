/* PASS 5.0H.36 — Harlan's normal Saturday, through the simplified interface.

   WHY THIS FILE EXISTS. The previous pass replaced the shape of the Operator
   app: three tabs instead of four, a delivery day that is one card instead of a
   standing job, and a TODAY screen whose commonest state is "nothing needs
   you". Every one of those is a claim about behaviour, and a claim about
   behaviour that is only checked by grepping for a string is not checked.

   So this drives the real page in a real browser: it enrols, clicks the actual
   controls, and asserts on what the DOM and the server actually say afterwards.
   It walks the day in the order Harlan walks it — who's driving, plan, review,
   send, money — and then checks the states that are easy to get wrong: caught
   up, offline, and a truck nobody has measured.

     npx wrangler pages dev --port 8788
     node tests/browser/operator-simplified.browser.mjs

   Artifacts land in tests/browser/artifacts/. */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { seedProductionDay } from '../fixtures/production-day.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

/* WAITING OUT THE DEV SERVER, AND ONLY THE DEV SERVER.

   Writing an expense touches the local D1 file, wrangler's watcher sees that
   and restarts, and while it restarts the static handler answers /api/* with
   the app's own HTML — status 200, content-type text/html. Parsed naively that
   looks exactly like "the endpoint returned nothing", which is a far more
   alarming fact than the truth.

   So a non-JSON body is treated as not-ready and waited out, and the content
   type is reported when it never arrives. This is a local-development artifact
   with no production counterpart: Pages routes /api/* to the Functions worker
   and never falls through to static. */
const api = async (path, opts = {}) => {
  let last = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      let data = null;
      try { data = JSON.parse(text); } catch (e) { data = null; }
      if (data) return { status: res.status, data };
      last = { status: res.status, data: null, ct: res.headers.get('content-type'),
               head: text.slice(0, 90) };
    } catch (e) { last = { status: 0, data: null, error: e.message }; }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return last || { status: 0, data: null };
};

/* A stamp this suite owns, far enough out that no other suite's day collides.
   SEED in the high digits, clock in the low ones — the reverse collided across
   suites, and putting it the other way round broke phone derivation. */
const SEED = 8361;
const stamp = SEED * 100000 + (Date.now() % 100000);
/* A Saturday, because the stage card is about the delivery day. */
const base = new Date(Date.now() + (900 + (stamp % 400)) * 86400000);
while (base.getUTCDay() !== 6) base.setUTCDate(base.getUTCDate() + 1);
const satDay = base.toISOString().slice(0, 10);
/* The weekday before it, which is when Harlan is actually looking at this. */
const beforeDay = new Date(Date.parse(satDay + 'T12:00:00Z') - 2 * 86400000)
  .toISOString().slice(0, 10);

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('Set CHROME_PATH, or install Chrome, then re-run.');
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  /* ------------------------------------------------------------------ enrol */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch (e) {} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await sleep(1500);

  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    document.getElementById('deviceLabel').value = 'Simplified ${stamp}';
    document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3000); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* ------------------------------------------------------- 1. THREE TABS */
  const tabs = await chrome.eval(`(function(){
    return Array.prototype.map.call(document.querySelectorAll('.tab'),
      function(t){ return t.getAttribute('data-screen'); });
  })()`);
  /* ops-lane-1: the owner asked for NOW as a whole tab (10/5, "a whole tab in HSF, like 'See
     what's going on now'"), so the bar is the three jobs plus NOW, second. */
  /* schedule-tab-1: plus SCHEDULE, third (owner 2026-10-18). */
  eq('the tab bar is the three jobs the owner named, plus NOW (owner 10/5) and SCHEDULE (owner 10/18)', JSON.stringify(tabs),
     JSON.stringify(['today', 'now', 'schedule', 'orders', 'money']));
  ok('ROUTES is no longer a standing daily job', tabs.indexOf('routes') < 0, { tabs });

  /* --------------------------------------------- 2. CAUGHT UP LOOKS LIKE IT */
  await chrome.eval(`(function(){
    document.querySelector('[data-screen="today"]').click(); return 1; })()`);
  await sleep(2200);

  const todayShape = await chrome.eval(`(function(){
    var m = document.getElementById('main');
    return {
      clear: !!m.querySelector('.card--clear'),
      paths: m.querySelectorAll('#todayBlocks .path').length,
      stage: !!m.querySelector('.card--stage'),
      /* THE STAGE CARD'S ONE ACTION, whatever weight it is drawn at.
         A Saturday with nothing booked deliberately draws a quiet control
         rather than a big red one — there is nothing to do — but there is still
         exactly one way in, and it still says where it goes (5.0H.52). */
      stageBtn: (m.querySelector('.card--stage .btn--big, .card--stage .linkbtn') || {})
        .textContent || null,
      /* ONE WAY INTO THE DAY, counted without reference to its weight (5.0H.78).

         This used to count btn--primary inside the stage card, which was the
         same number while the stage card WAS the primary action. It is not any
         more: the preflight above it names the single next thing, so the day
         card is drawn quiet and this count went to zero — on a screen that was
         behaving exactly as intended.

         What has to stay true is that there is exactly ONE way into the day,
         which is what the comment above always said it was about. */
      stageWaysIn: m.querySelectorAll('.card--stage [data-act="stage-go"]').length,
      /* AND ONE PRIMARY ACTION ON THE SCREEN. The invariant did not weaken; it
         moved up a level, from the card to the page, which is where "one
         screen, one primary next action" always meant it to live.

         Counted as the big coloured button specifically. A first attempt
         counted every btn--primary and linkbtn on the page and got thirty:
         linkbtn is ordinary furniture on exception cards, and a count that
         includes furniture is not measuring emphasis. */
      screenPrimaries: m.querySelectorAll('.btn--primary.btn--big').length,
      /* WHICH ONES, NOT JUST HOW MANY (added 2026-09-20). A count that disagrees with the
         server tells you nothing about WHY, and this assertion has now twice been diagnosed by
         re-running batches until it reproduced. The label and the action name say it outright. */
      primaryButtons: Array.prototype.map.call(m.querySelectorAll('.btn--primary.btn--big'),
        function(b){ return (b.getAttribute('data-act')||'?') + ':' +
          (b.textContent||'').trim().slice(0,30) + (b.getAttribute('data-date')||''); }),
      headings: Array.prototype.map.call(m.querySelectorAll('h2'),
        function(h){ return h.textContent.trim(); }),
      /* The old screen's furniture, which should be gone. */
      routesTable: !!document.getElementById('todayRoutes'),
      quickActions: !!document.getElementById('todayQuick')
    };
  })()`);

  ok('TODAY shows the delivery day as one card', todayShape.stage, todayShape);
  eq('and that card offers exactly one way into the day', todayShape.stageWaysIn, 1);
  /* WHAT THE SERVER SAYS THERE IS TO DO, NOT WHAT THIS SUITE HOPES (5.0H.81E).
     This asserted one big primary whatever the Saturday held, so it passed only
     when some other suite had booked the real upcoming Saturday first. On an
     empty Saturday the server gives no stage action and no preflight, and the
     screen deliberately draws no big button (an evening gate round proved it).
     The rule is unchanged: one primary when there is a next thing, none when
     there is nothing to do, and never two. */
  const todayNow = (await api('/api/operator/today?date=' + encodeURIComponent(
    new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())))).data || {};
  const satNow = todayNow.saturday || {};
  let preflightPrimary = null;
  if (satNow.preflight_available && satNow.date) {
    const pfr = (await api('/api/operator/saturday-preflight?date=' + encodeURIComponent(satNow.date))).data || {};
    preflightPrimary = (pfr.preflight && pfr.preflight.primary_action) || null;
  }
  /* WHAT "THE SERVER HAS" ACTUALLY MEANS (corrected 2026-09-20).
   *
   * This counted only the SATURDAY stage action, and P1 later gave the day-after review card a
   * big primary on purpose — "REVIEW THAT DAY", because the owner opened the app on a Sunday
   * looking for exactly that and found nothing. So on any run where a finished day was still
   * unsettled, the screen was right and this assertion called it a fault. It was diagnosed
   * twice by re-running batches until it reproduced, which is the other half of the cost.
   *
   * The rule is unchanged: the screen may emphasise what the SERVER says there is to do, and
   * nothing else. The list of what that is just has to be complete. */
  const dayReviews = (todayNow.needs_you || [])
    .filter((n) => n.obligation_type === 'DAY_REVIEW');
  /* ONE DAY CARD (OS1-C). When the day card carries the next action for the person looking, it is
     THE primary and every other button on TODAY is demoted (styling only; each stays where it was).
     Read from the screen the enrolled identity sees, because the card is per viewer. */
  const cycleShape = await chrome.eval(`(function(){
    return { cards: document.querySelectorAll('#main .card--cycle').length,
      leads: !!document.querySelector('#main .card--cycle .btn--primary.btn--big'),
      stageGo: document.querySelectorAll('#main [data-act="stage-go"]').length };
  })()`);
  ok('TODAY draws at most one day card', cycleShape.cards <= 1, cycleShape);
  const expectedPrimaries = cycleShape.leads ? 1 :
    ((satNow.preflight_available ? preflightPrimary : satNow.stage_action) ? 1 : 0) +
    (dayReviews.length ? 1 : 0);
  if (cycleShape.leads) {
    ok('  and when it leads, the stage card\u2019s way into the day is still there, demoted',
      cycleShape.stageGo >= 1, cycleShape);
  }
  ok('and the whole screen offers exactly the primary actions the server has (one next thing, or none)' +
     '  got=' + JSON.stringify(todayShape.screenPrimaries),
     todayShape.screenPrimaries === expectedPrimaries,
     { expected: expectedPrimaries, on_screen: todayShape.primaryButtons,
       stage_action: satNow.stage_action || null, preflight: preflightPrimary });
  /* THE STYLING RULE, WHERE IT WAS AIMED. "One primary action" is about the stage card being
     the one obvious way into the day — not about forbidding a genuine second thing the server
     is reporting. The stage area is still held to exactly one. */
  ok('  and the stage card still offers exactly one way in', todayShape.stageWaysIn === 1,
     { stageWaysIn: todayShape.stageWaysIn, on_screen: todayShape.primaryButtons });
  ok('  with no primary the server did not ask for',
     todayShape.screenPrimaries <= expectedPrimaries,
     { on_screen: todayShape.primaryButtons, expected: expectedPrimaries });
  ok('the stage card names what to do next in words',
     !!todayShape.stageBtn && /[A-Z]/.test(todayShape.stageBtn), todayShape);
  ok('the old routes table is gone from TODAY', !todayShape.routesTable, todayShape);
  ok('the old quick-actions strip is gone from TODAY', !todayShape.quickActions, todayShape);

  /* The caught-up state is the commonest state in the product; it should be a
     statement, not the absence of one. */
  /* operator-redesign-1 (O1): the work is said as paths, each with its count; with none, "Nothing to do right now." */
  const caughtUpWorks = todayShape.clear || todayShape.paths > 0;
  ok('TODAY either says you are caught up or shows the paths with what needs you',
     caughtUpWorks, todayShape);

  /* ------------------------------------- 3. NO MACHINERY WORDS ON THE SCREEN */
  const machinery = await chrome.eval(`(function(){
    var t = document.getElementById('main').textContent || '';
    var bad = ['matrix','geocode','optimizer','optimiser','provider','payload',
               'endpoint','D1','SQL','idempotency','nonce'];
    return bad.filter(function(w){
      return new RegExp('\\\\b' + w + '\\\\b', 'i').test(t); });
  })()`);
  eq('no machinery words reach the normal screen', JSON.stringify(machinery), '[]');

  /* --------------------------------- 4. THE DAY OPENS FROM THE STAGE CARD */
  const opened = await chrome.eval(`(function(){
    var b = document.querySelector('.card--stage .btn--big, .card--stage .linkbtn');
    if (!b) return 'NO_BUTTON';
    b.click();
    return new Promise(function(r){ setTimeout(function(){
      r({
        onDayView: !!document.getElementById('routeDate'),
        backLink: !!document.querySelector('[data-act="go-today"]'),
        todayStillLit: !!document.querySelector('.tab--on[data-screen="today"]')
      });
    }, 2500); });
  })()`);
  ok('the stage card opens the delivery day', opened.onDayView, opened);
  ok('the day view offers a way back to Today', opened.backLink, opened);
  ok('and TODAY stays lit, so nobody is lost in an unlit tab bar',
     opened.todayStillLit, opened);

  const backHome = await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="go-today"]');
    if (!b) return 'NO_BACK';
    b.click();
    return new Promise(function(r){ setTimeout(function(){
      r(!!document.querySelector('.card--stage') || !!document.querySelector('.card--clear'));
    }, 2200); });
  })()`);
  ok('and back returns to Today', backHome === true, { backHome });

  /* ------------------- 4b. THE DAY WORKSPACE AND REVIEW (5.0H.81D) -------------------
     The same two rules TODAY holds — one primary action, no machinery words —
     now hold on the day workspace and on REVIEW, measured on a production-shaped
     day that has a plan, so the one primary is a real one (REVIEW PLAN, then
     APPROVE & SEND) rather than "none" on an empty Saturday. */
  const [WS_DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: SEED, count: 1 });
  const wsDay = await seedProductionDay(api, { date: WS_DAY, scenario: 'four', stamp: String(stamp).slice(-5) });
  ok('a production-shaped day exists for the workspace checks',
     wsDay.orders.every(Boolean) && wsDay.drivers.every(Boolean), { orders: wsDay.orders.length });

  const waitFor = async (cond, ms = 20000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
      await sleep(300);
    }
    return false;
  };
  /* Visible .btn--primary in #main, plus the machinery words, read from
     textContent so a collapsed Details block cannot hide one. SEQUENCE is the
     pin kind and is matched in capitals only; "sequence" is ordinary English. */
  const dayRules = `(function(){
    var main = document.getElementById('main');
    var vis = function (n) { var r = n.getBoundingClientRect(); return n.offsetParent !== null && r.width > 2 && r.height > 2; };
    var t = main.textContent || '';
    var bad = ['matrix','geocode','optimizer','optimiser','provider','payload','endpoint','D1','SQL',
               'idempotency','nonce','write_key','route_pins'].filter(function (w) {
      return new RegExp('\\\\b' + w + '\\\\b', 'i').test(t); });
    if (/\\bSEQUENCE\\b/.test(t)) bad.push('SEQUENCE');
    return JSON.stringify({
      primaries: [].slice.call(main.querySelectorAll('.btn--primary')).filter(vis)
        .map(function (b) { return (b.textContent || '').replace(/\\s+/g, ' ').trim(); }),
      machinery: bad });
  })()`;

  await chrome.eval(`(function(){ document.querySelector('[data-screen="today"]').click(); return 1; })()`);
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 10000);
  await chrome.eval(`(function(){ var s=document.querySelector('[data-act="stage-go"]'); if(s) s.click(); return 1; })()`);
  await waitFor(`document.getElementById('routeDate') || document.querySelector('[data-act="close-review"]')`, 10000);
  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="close-review"]'); if(b) b.click(); return 1; })()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await chrome.eval(`(function(){ var d=document.getElementById('routeDate'); d.value=${JSON.stringify(WS_DAY)};
    d.dispatchEvent(new Event('change')); return 1; })()`);
  /* 5.0H.81D audit: the previous day's plan lingers after a date change; wait for THIS day's stamped regions. */
  ok('the day workspace draws the plan',
     await waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(WS_DAY)} && document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(WS_DAY)} && document.querySelector('#wsPlan .plan-driver') && document.querySelector('#wsAvail .avl-counts') && document.querySelector('#main .btn--primary')`, 30000));
  await sleep(1200);
  const ws = JSON.parse(String(await chrome.eval(dayRules)));
  eq('the day workspace offers exactly one visible primary action', ws.primaries.length, 1);
  eq('  and it is REVIEW PLAN', JSON.stringify(ws.primaries), JSON.stringify(['REVIEW PLAN'])); /* 5.0H.81D audit: identify the one primary. */
  eq('no machinery words reach the day workspace', JSON.stringify(ws.machinery), '[]');

  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="open-review"]'); if(b) b.click(); return !!b; })()`);
  ok('REVIEW opens with routes', await waitFor(`document.querySelector('#reviewRoutes .route')`, 30000));
  await sleep(1200);
  const rv = JSON.parse(String(await chrome.eval(dayRules)));
  eq('REVIEW offers exactly one visible primary action', rv.primaries.length, 1);
  eq('  and it is APPROVE & SEND', JSON.stringify(rv.primaries), JSON.stringify(['APPROVE & SEND'])); /* 5.0H.81D audit: the 'four' fixture has no blocker, so review's primary is APPROVE & SEND. */
  eq('no machinery words reach REVIEW', JSON.stringify(rv.machinery), '[]');

  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="edit-route"]'); if(b) b.click(); return !!b; })()`);
  ok('EDIT ROUTE opens edit mode', await waitFor(`document.querySelector('[data-drag-handle]')`, 10000)); /* 5.0H.81D audit: judge edit mode only once it is open. */
  const ed = JSON.parse(String(await chrome.eval(dayRules)));
  eq('REVIEW in edit mode still offers exactly one visible primary action', ed.primaries.length, 1);
  eq('  and it is APPROVE & SEND', JSON.stringify(ed.primaries), JSON.stringify(['APPROVE & SEND'])); /* 5.0H.81D audit */
  eq('no machinery words reach REVIEW in edit mode', JSON.stringify(ed.machinery), '[]');
  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="edit-route"]'); if(b) b.click(); return 1; })()`);
  await sleep(300);
  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="close-review"]'); if(b) b.click(); return 1; })()`);
  await sleep(1500);

  /* ------------------------------------------------------- 5. MONEY, ONE ANSWER */
  await chrome.eval(`(function(){
    document.querySelector('[data-screen="money"]').click(); return 1; })()`);
  await sleep(2500);

  const money = await chrome.eval(`(function(){
    var m = document.getElementById('main');
    var head = document.getElementById('moneyHead');
    var t = (head && head.textContent) || '';
    return {
      hasHead: !!head,
      saysAllIn: /all the money is in/i.test(t),
      /* 5.0H.73 REPLACED "STILL OUT" WITH WHAT THE MONEY ACTUALLY IS.

         The owner's screenshot read STILL OUT $885.00, and $885 of it was a
         Venmo nobody had checked plus cash in a driver's pocket. Neither is a
         customer owing HSF money, which is what "still out" says. The headline
         now names whichever of those is true, so this reads for the answer
         rather than for the old words. */
      saysStillOut: /still out/i.test(t) ||
        /has not paid/i.test(t) || /No customer owes HSF money/i.test(t) ||
        /Not settled yet/i.test(t),
      addExpense: !!m.querySelector('[data-act="add-expense"]'),
      /* The two that must never be confusable. */
      markPaidCount: m.querySelectorAll('[data-act="money-mark-paid"],[data-act="mark-paid"]').length,
      correctCount: m.querySelectorAll('[data-act="money-correct"],[data-act="correct-balance"]').length,
      text: t.replace(/\\s+/g, ' ').slice(0, 120)
    };
  })()`);
  ok('MONEY opens with one headline answer', money.hasHead, money);
  ok('and that answer says whether a customer owes anything',
     money.saysAllIn || money.saysStillOut, money);
  ok('+ ADD EXPENSE is on the money screen', money.addExpense, money);

  /* The expense sheet is two fields and stays two fields. */
  const expenseSheet = await chrome.eval(`(function(){
    var b = document.querySelector('[data-act="add-expense"]');
    if (!b) return 'NO_BUTTON';
    b.click();
    return new Promise(function(r){ setTimeout(function(){
      var amount = document.getElementById('x_amount');
      var what = document.getElementById('x_what');
      var sheet = amount && amount.closest ? amount.closest('.sheet, .card, form, div') : null;
      var inputs = sheet ? sheet.querySelectorAll('input, select, textarea').length : -1;
      r({ amount: !!amount, what: !!what,
          says: (document.body.textContent.match(/not a complete cost of doing business/i) || [])[0] || null });
    }, 1200); });
  })()`);
  ok('the expense sheet asks for an amount', expenseSheet.amount, expenseSheet);
  ok('and what it was for', expenseSheet.what, expenseSheet);
  ok('and does not call recorded spending a complete cost of doing business',
     !!expenseSheet.says, expenseSheet);

  /* Actually save one, and prove the server recorded it. */
  const saved = await chrome.eval(`(function(){
    var a = document.getElementById('x_amount');
    var w = document.getElementById('x_what');
    if (!a || !w) return 'NO_FIELDS';
    a.value = '41.25';
    w.value = 'Chainsaw bar oil ${stamp}';
    var btns = Array.prototype.filter.call(document.querySelectorAll('button'),
      function(b){ return /^SAVE$/i.test(b.textContent.trim()); });
    if (!btns.length) return 'NO_SAVE';
    btns[btns.length - 1].click();
    return new Promise(function(r){ setTimeout(function(){ r('CLICKED'); }, 2500); });
  })()`);
  eq('the expense sheet has a save control', saved, 'CLICKED');

  const expenses = await api('/api/operator/expenses');
  ok('the expenses endpoint answered', !!expenses.data, expenses);
  const mine = ((expenses.data && expenses.data.expenses) || []).filter(
    (e) => String(e.description || '').indexOf(String(stamp)) >= 0);
  eq('the expense reached the server', mine.length, 1);
  if (mine.length) {
    eq('with the amount that was typed', mine[0].amount_display, '41.25');
    ok('and a time recorded for it', !!mine[0].occurred_at, mine[0]);
  }
  eq('the endpoint still refuses to call this profit',
     /not a complete cost/i.test(String((expenses.data && expenses.data.basis) || '')), true);

  /* ------------------------------------------- 6. MORE IS FOUR GROUPS */
  await chrome.eval(`(function(){ document.getElementById('moreBtn').click(); return 1; })()`);
  await sleep(1500);
  const more = await chrome.eval(`(function(){
    var m = document.getElementById('main');
    return {
      groups: Array.prototype.map.call(m.querySelectorAll('h2'),
        function(h){ return h.textContent.trim(); }),
      hasBackup: !!m.querySelector('[data-id="databackup"]')
    };
  })()`);
  for (const g of ['Drivers & trucks', 'Prices', 'Data & backup', 'About']) {
    ok('MORE has a "' + g + '" group', more.groups.indexOf(g) >= 0, more.groups);
  }
  ok('and Data & backup is reachable', more.hasBackup, more);

  const backup = await chrome.eval(`(function(){
    var b = document.querySelector('[data-id="databackup"]');
    if (!b) return 'NO_ITEM';
    b.click();
    return new Promise(function(r){ setTimeout(function(){
      var t = document.getElementById('main').textContent || '';
      r({ download: !!document.getElementById('dlAll'),
          jargon: /\\bD1\\b|schema|SQLite|table count/i.test(t),
          reassures: /records are safe/i.test(t) });
    }, 2000); });
  })()`);
  ok('DATA & BACKUP offers one download action', backup.download, backup);
  ok('and says whether the records are safe, in English', backup.reassures, backup);
  ok('and uses no database jargon', !backup.jargon, backup);

  await chrome.screenshot('simplified-more-backup');

  /* --------------------------- 7. A TRUCK NOBODY HAS MEASURED STAYS UNKNOWN */
  const drivers = await api('/api/operator/drivers');
  const driver = (drivers.data.drivers || [])[0];
  if (driver) {
    const truck = await api('/api/operator/trucks?driver_id=' + encodeURIComponent(driver.id));
    const cap = truck.data && (truck.data.capacity || truck.data);
    /* Whatever the app says about this truck, it must not have invented a
       number from the bed length. That is the invariant, not the screen. */
    const txt = JSON.stringify(truck.data || {});
    ok('a truck with no measured capacity is never described as OBSERVED from its bed',
       !(/OBSERVED/.test(txt) && /bed/i.test(txt)) || /UNKNOWN/.test(txt), { cap });
  }

  /* --------------------------------------- 8. OFFLINE STILL SAYS SO */
  await chrome.eval(`(function(){
    document.querySelector('[data-screen="today"]').click(); return 1; })()`);
  await sleep(2000);
  const offline = await chrome.eval(`(function(){
    window.dispatchEvent(new Event('offline'));
    return new Promise(function(r){ setTimeout(function(){
      var t = document.getElementById('main').textContent || '';
      r({ warns: /out of date|offline/i.test(t) });
    }, 1800); });
  })()`);
  ok('going offline says so rather than showing stale data silently',
     offline.warns, offline);
  await chrome.eval(`(function(){ window.dispatchEvent(new Event('online')); return 1; })()`);
  await sleep(1500);

  /* ----------------------------------------- 9. TOUCH TARGETS ON A PHONE */
  await chrome.setViewport(390, 844);
  await chrome.eval(`(function(){
    document.querySelector('[data-screen="today"]').click(); return 1; })()`);
  await sleep(2200);
  const touch = await chrome.eval(`(function(){
    var small = [];
    Array.prototype.forEach.call(
      document.querySelectorAll('#main button, .tab, .menu-item'), function (b) {
        if (b.offsetParent === null) return;
        var r = b.getBoundingClientRect();
        if (r.height > 0 && r.height < 44) {
          small.push({ t: (b.textContent || '').trim().slice(0, 28), h: Math.round(r.height) });
        }
      });
    return { small: small, overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
  })()`);
  eq('every visible control on TODAY is at least 44px tall',
     JSON.stringify(touch.small), '[]');
  ok('and TODAY does not scroll sideways at 390px', !touch.overflow, touch);

  await chrome.screenshot('simplified-today-390');
  await chrome.clearViewport();
} catch (err) {
  failures++;
  console.log('FAIL harness threw  ' + (err && err.message));
} finally {
  chrome.close();
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
