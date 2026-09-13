/* ONE SELECTED DAY, OR NONE (5.0H.56 continuation, Item 1).
 *
 * The screen showed:
 *
 *     WHO CAN DRIVE SATURDAY, SEPTEMBER 5?
 *     Route date  [ 02/24/2029 ]
 *
 * Both were drawn from the same variable. Both were correct when drawn. They
 * disagreed because FOUR places set the date and each refreshed a different
 * part of the screen, so whichever request landed last decided what a card
 * said — and a heading rendered once at screen-open never moved at all.
 *
 * A test per heading would not have caught it, and did not: several passes of
 * green suites shipped that contradiction. So this suite does not check
 * headings one at a time. It asserts the property:
 *
 *     EVERY SURFACE ON THE DAY SCREEN IS ABOUT THE SELECTED DAY.
 *
 * Each date-dependent surface is stamped `data-for-date` by whichever loader
 * painted it, with the day THAT REQUEST asked for — never with the current
 * selection, which would let a stale paint certify itself. A surface added
 * later and forgotten shows up here as an unstamped surface, not a silent gap.
 *
 * 5.0H.81D: the seventeen-card planning screen became a WORKSPACE (#availRegion,
 * #planRegion, #attnRegion — hidden when empty) and a separate REVIEW
 * (#reviewRoutes). The day is named by #dayTitle and #reviewTitle. The old
 * "at least five cards stamped" threshold assumed nine cards; the same rigour
 * against the new list is: EVERY visible surface in DAY_SURFACES carries the
 * selected day, with the two workspace regions (and the review's routes)
 * required to be visible — and the diagnostic is asked after every change,
 * including after REVIEW opens and closes.
 *
 * The interesting cases are the ones that produced the bug: changing the date
 * twice quickly so a slow response for the abandoned day lands afterwards, and
 * arriving at the screen from the Today card's stage button, which set the date
 * and repainted nothing.
 */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}

/* ---- TWO DIFFERENT SATURDAYS, each with its own drivers and customers ----
   Different SIZES, so a card showing the wrong day is wrong in a way a person
   would see, not merely mis-stamped. */
/* TWO SATURDAYS, BOTH PROVED EMPTY. Computing them from the clock is not
   enough: two suites can land on the same far-future day, and in the release
   gate one did — another suite's customers were already on a day this kind of
   fixture assumed it had to itself. */
const runStamp = 5602 * 100000 + (Date.now() % 100000);
const stamp = String(runStamp).slice(-6);
const [DAY_A, DAY_B] = await emptyDays((p) => req(p).then((r) => r.data),
                                       { seed: 5602, count: 2 });

console.log('\n== two Saturdays with different work on them ==');
const seeded = {};
for (const [day, nDrivers, nOrders] of [[DAY_A, 1, 2], [DAY_B, 2, 4]]) {
  seeded[day] = { drivers: 0, orders: 0 };
  for (let i = 0; i < nDrivers; i++) {
    const d = await req('/api/operator/drivers', { body: {
      display_name: 'ZZ DateTruth ' + day.slice(5) + '-' + i + ' ' + stamp,
      phone: '(555) 060-' + String(runStamp + i * 31 + day.charCodeAt(8) * 7).slice(-4),
      training_status: 'READY', driver_tier: 1 } });
    const id = d.data && d.data.driver_id;
    if (id) {
      /* 5.0H.81D: a truck, so the day has a plan and REVIEW has routes to stamp. */
      await req('/api/operator/trucks', { body: { driver_id: id,
        truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
        capacity_evidence: 'OBSERVED', capacity_juniors: 3,
        evidence_note: 'DateTruth fixture. Not a real measurement.' } });
      await req('/api/operator/availability', { body: { date: day, driver_id: id, response: 'YES' } });
      seeded[day].drivers++;
    }
  }
  for (let i = 0; i < nOrders; i++) {
    const o = await req('/api/operator/orders', { body: {
      customer_name: 'ZZ DT Cust ' + day.slice(5) + '-' + i + ' ' + stamp,
      phone: '(555) 061-' + String(runStamp + i * 41 + day.charCodeAt(9)).slice(-4),
      address: '110 Academy St, Canton, GA 30114', service: 'STACKED',
      requested_date: day, expected_home: 'YES',
      source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
    if (o.status < 300) seeded[day].orders++;
  }
}
ok('day A has ' + seeded[DAY_A].drivers + ' driver and ' + seeded[DAY_A].orders + ' orders',
   seeded[DAY_A].drivers === 1 && seeded[DAY_A].orders === 2, seeded[DAY_A]);
ok('day B has ' + seeded[DAY_B].drivers + ' drivers and ' + seeded[DAY_B].orders + ' orders',
   seeded[DAY_B].drivers === 2 && seeded[DAY_B].orders === 4, seeded[DAY_B]);

const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(2000);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='DateTruth ' + Date.now();
    document.getElementById('newPin').value='7171';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);

/* ---- helpers that read the screen the way a person does ---- */

/* The app's DAY_SURFACES (operator.js), as the contract names them. The
   diagnostic itself is the app's own sweep; this list is what the suite
   independently requires to be visible and stamped. */
const SURFACES = ['#availRegion', '#planRegion', '#attnRegion', '#reviewRoutes'];
const PLACEHOLDERS = ['Loading…', 'Loading...', 'Loading the roster…',
                      'Loading the drivers…', 'Working out the day…'];

async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const WORKSPACE_READY = `document.querySelector('#wsAvail .avl-counts') && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big')`;
const REVIEW_READY = `document.querySelector('#reviewRoutes .route, #reviewRoutes .plan-big')`;

async function gotoRoutes() {
  await chrome.eval(`(function(){
    var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 'STAGE';}
    var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 'ROUTES';}
    return 'NONE'; })()`);
  await wait(1500);
}
/* A stage intent can open REVIEW directly; the date field lives on the workspace. */
async function ensureWorkspace() {
  const inReview = await chrome.eval(`(function(){ var b=document.querySelector('[data-act="close-review"]'); if(b){b.click(); return 1;} return 0; })()`);
  if (inReview) await waitFor(`document.getElementById('routeDate')`, 10000);
  return !!inReview;
}
async function pickDate(iso) {
  await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
    i.value=${JSON.stringify(iso)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
}
async function screen(iso) {
  return JSON.parse(String(await chrome.eval(`(function(){
    var words = function (iso) {
      var d = new Date(iso + 'T12:00:00');
      return isNaN(d) ? iso : d.toLocaleDateString(undefined,
        { weekday:'long', month:'long', day:'numeric' }).toUpperCase();
    };
    var txt = function (id) { var n=document.getElementById(id); return n ? n.textContent.trim() : null; };
    var stamps = {};
    Array.prototype.forEach.call(document.querySelectorAll('[data-for-date]'), function (n) {
      stamps[n.id || n.className] = n.getAttribute('data-for-date');
    });
    var surfaces = {};
    ${JSON.stringify(SURFACES)}.forEach(function (s) {
      var n = document.querySelector(s);
      if (!n) return;
      var r = n.getBoundingClientRect();
      surfaces[s] = { visible: !n.hidden && n.offsetParent !== null && r.height > 0,
                      stamp: n.getAttribute('data-for-date') };
    });
    var sel = (document.getElementById('routeDate')||{}).value || '';
    var about = ${JSON.stringify(iso || null)} || sel;
    var ph = ${JSON.stringify(PLACEHOLDERS)};
    return JSON.stringify({
      selected: sel,
      /* 5.0H.81D audit: stamps are self-reported, so the content is read too — the counts line and the review's routes. */
      counts: ((document.querySelector('#wsAvail .avl-counts') || {}).textContent || '').trim(),
      routes: Array.prototype.map.call(document.querySelectorAll('#reviewRoutes .route'), function (r) {
        return { driver: r.getAttribute('data-route'),
                 stops: Array.prototype.map.call(r.querySelectorAll('.ev--stop'), function (s) { return s.getAttribute('data-stop'); }) };
      }),
      words: words(about),
      /* 5.0H.81D: decideH/assignH/moneyDayH/byDriverH/eligH/dbH/mapDayH are gone;
         #dayTitle (workspace) and #reviewTitle (review) are the headings naming the day. */
      headings: { dayTitle: txt('dayTitle'), reviewTitle: txt('reviewTitle') },
      stamps: stamps,
      surfaces: surfaces,
      disagreements: (window.__hsfDateTruth ? window.__hsfDateTruth() : 'NO DIAGNOSTIC'),
      /* A SURFACE WHOSE ONLY CONTENT IS A SPINNER MESSAGE. Two cards on this
         screen said "Loading…" permanently because the code that painted them
         had been removed years of passes ago and nothing replaced it. */
      loadingForever: Array.prototype.filter.call(
        document.querySelectorAll('#main .card, #reviewRoutes'), function (c) {
          if (c.hidden) return false;
          var h = c.querySelector('h2');
          var head = h ? h.textContent : '';
          var rest = c.textContent.replace(head, '').replace(/\\s+/g, ' ').trim();
          return ph.indexOf(rest) !== -1;
        }).map(function (c) {
          var h = c.querySelector('h2');
          return (h ? h.textContent : (c.id || '(no heading)')).trim().slice(0, 50);
        })
    });
  })()`)));
}

/* EVERY VISIBLE DAY SURFACE CARRIES THE SELECTED DAY, and the ones this view
   must show are visible. A view that silently drew none of them would
   otherwise pass a sweep over "whatever is visible". */
function surfacesAgree(prefix, s, iso, required) {
  for (const sel of required) {
    const v = s.surfaces[sel];
    ok(prefix + sel + ' is on the screen and stamped with the selected day',
       !!v && v.visible && v.stamp === iso, { surface: v || 'MISSING', selected: iso });
  }
  const visible = Object.entries(s.surfaces).filter(([, v]) => v.visible);
  ok(prefix + 'every visible day surface carries the selected day (' + visible.length + ' visible)',
     visible.length >= required.length && visible.every(([, v]) => v.stamp === iso),
     { surfaces: s.surfaces, selected: iso });
}

await gotoRoutes();
await ensureWorkspace();

/* ==========================================================================
   1. EVERY HEADING NAMES THE SELECTED DAY
   ========================================================================== */

console.log('\n== the screen agrees with itself on day A ==');
await pickDate(DAY_A);
await waitFor(WORKSPACE_READY, 20000);
await wait(6000);
const a = await screen();
{
  ok('the date field holds day A', a.selected === DAY_A, a.selected);
  /* 5.0H.81D: was a loop over seven headings that skipped absent ones; the one heading is now required. */
  ok('  #dayTitle names the selected day',
     !!a.headings.dayTitle && a.headings.dayTitle.toUpperCase().indexOf(a.words) > -1,
     { heading: a.headings.dayTitle, expected: a.words });
  ok('no surface is about another day', Array.isArray(a.disagreements) && a.disagreements.length === 0,
     a.disagreements);
  /* 5.0H.81D: "≥5 cards stamped" assumed nine cards; now every visible DAY_SURFACE, with both workspace regions required. */
  surfacesAgree('  and ', a, DAY_A, ['#availRegion', '#planRegion']);
  /* 5.0H.81D audit: a stale paint stamped with the right day would pass the stamps; day A's own yes-count must be on screen. */
  ok('  and the availability line counts day A\'s ' + seeded[DAY_A].drivers + ' yes',
     a.counts.indexOf(seeded[DAY_A].drivers + ' yes') === 0, a.counts);
}

/* ==========================================================================
   2. CHANGING THE DAY MOVES EVERYTHING, TOGETHER
   ========================================================================== */

console.log('\n== moving to day B moves the whole screen ==');
await pickDate(DAY_B);
await waitFor(WORKSPACE_READY, 20000);
await wait(6000);
const b = await screen();
{
  ok('the date field holds day B', b.selected === DAY_B, b.selected);
  ok('  and day B is a different day from day A', DAY_A !== DAY_B, { DAY_A, DAY_B });

  ok('  #dayTitle moved with it',
     !!b.headings.dayTitle && b.headings.dayTitle.toUpperCase().indexOf(b.words) > -1,
     { heading: b.headings.dayTitle, expected: b.words });
  /* THE EXACT DEFECT: a heading still naming the day before. */
  ok('    and no longer names day A',
     !!b.headings.dayTitle && b.headings.dayTitle.toUpperCase().indexOf(a.words) === -1,
     { heading: b.headings.dayTitle, stale: a.words });

  ok('every surface is about day B', Array.isArray(b.disagreements) && b.disagreements.length === 0,
     b.disagreements);

  const stampsB = Object.values(b.stamps);
  ok('  no surface kept day A\'s stamp', stampsB.indexOf(DAY_A) === -1, b.stamps);
  /* 5.0H.81D: "every stamped card carries day B" is now every visible DAY_SURFACE, workspace regions required. */
  surfacesAgree('  and ', b, DAY_B, ['#availRegion', '#planRegion']);
  /* 5.0H.81D audit: day B's content, not only its stamp — it has a different number of yes answers from day A. */
  ok('  and the availability line counts day B\'s ' + seeded[DAY_B].drivers + ' yes',
     b.counts.indexOf(seeded[DAY_B].drivers + ' yes') === 0, b.counts);
}

/* ==========================================================================
   2b. REVIEW IS ABOUT THE SELECTED DAY TOO (5.0H.81D)
   ========================================================================== */

console.log('\n== opening REVIEW on day B ==');
{
  const opened = await chrome.eval(`(function(){ var b=document.querySelector('[data-act="open-review"]'); if(!b) return false; b.click(); return true; })()`);
  ok('REVIEW PLAN is there to open on day B', opened === true, opened);
  ok('  and the review draws the day', await waitFor(REVIEW_READY, 30000));
  await wait(1500);
  const r = await screen(DAY_B);
  ok('  the review replaced the workspace regions',
     !r.surfaces['#availRegion'] && !r.surfaces['#planRegion'] && !!r.surfaces['#reviewRoutes'], r.surfaces);
  ok('  #reviewTitle names day B',
     !!r.headings.reviewTitle && r.headings.reviewTitle.toUpperCase().indexOf(r.words) > -1,
     { heading: r.headings.reviewTitle, expected: r.words });
  ok('    and not day A',
     !!r.headings.reviewTitle && r.headings.reviewTitle.toUpperCase().indexOf(a.words) === -1,
     { heading: r.headings.reviewTitle, stale: a.words });
  ok('  window.__hsfDateTruth() is [] on the review',
     Array.isArray(r.disagreements) && r.disagreements.length === 0, r.disagreements);
  surfacesAgree('  and ', r, DAY_B, ['#reviewRoutes']);
  ok('  no stamp on the review is day A', Object.values(r.stamps).indexOf(DAY_A) === -1, r.stamps);
  ok('  and the route is not stuck on a spinner message', r.loadingForever.length === 0, r.loadingForever);
  /* 5.0H.81D audit: the review's routes must be day B's plan — same number of routes, same stops in the server's order. */
  const serverB = ((await req('/api/operator/plan?date=' + DAY_B)).data || {});
  const wantB = ((serverB.plan && serverB.plan.assignments) || []).map((x) => ({ driver: x.driver_id, stops: x.stops.map((s) => s.order_id) }));
  ok('  the review draws one route per driver in day B\'s plan',
     wantB.length > 0 && r.routes.length === wantB.length, { screen: r.routes.length, server: wantB.length });
  ok('  and each route\'s stops are the server\'s, in the server\'s order',
     wantB.every((w) => { const s = r.routes.find((x) => x.driver === w.driver); return !!s && JSON.stringify(s.stops) === JSON.stringify(w.stops); }),
     { screen: r.routes, server: wantB });

  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="close-review"]'); if(b) b.click(); return 1; })()`);
  await waitFor(WORKSPACE_READY, 20000);
  await wait(4000);
  const back = await screen();
  ok('closing REVIEW returns to day B', back.selected === DAY_B, back.selected);
  ok('  window.__hsfDateTruth() is [] after closing REVIEW',
     Array.isArray(back.disagreements) && back.disagreements.length === 0, back.disagreements);
  surfacesAgree('  and ', back, DAY_B, ['#availRegion', '#planRegion']);
}

/* ==========================================================================
   3. THE RACE THAT CAUSED IT — two changes, back to back
   ========================================================================== */

console.log('\n== changing the day twice quickly cannot leave a surface behind ==');
{
  /* No settle between them: the first day's responses are still in flight when
     the second selection is made. Whatever lands afterwards must not paint. */
  await pickDate(DAY_A);
  await wait(150);
  await pickDate(DAY_B);
  await wait(9000);
  const race = await screen();
  ok('the selection is day B', race.selected === DAY_B, race.selected);
  ok('  and nothing painted day A over it',
     Array.isArray(race.disagreements) && race.disagreements.length === 0, race.disagreements);
  ok('  the heading names day B',
     !!race.headings.dayTitle && race.headings.dayTitle.toUpperCase().indexOf(b.words) > -1,
     race.headings);
  ok('  and no stamp is day A', Object.values(race.stamps).indexOf(DAY_A) === -1, race.stamps);
  /* 5.0H.81D: the race must also leave every visible surface on day B, not merely "not A". */
  surfacesAgree('  and ', race, DAY_B, ['#availRegion', '#planRegion']);
}

/* ==========================================================================
   4. ARRIVING FROM THE TODAY CARD — the tap that set the date and repainted
      nothing
   ========================================================================== */

console.log('\n== arriving from the Today card ==');
{
  await chrome.eval(`(function(){ var t=document.querySelector('[data-act="go-today"]'); if(t)t.click(); return 1; })()`);
  await wait(2500);
  /* 5.0H.81D audit: the day the Today card names BEFORE the tap is the reference; #routeDate after the tap would certify itself. */
  const todayNamed = (((await req('/api/operator/today')).data || {}).saturday || {}).date || null;
  const cardWords = String(await chrome.eval(`((document.querySelector('.card--stage .stage-when')||{}).textContent||'').trim()`));
  ok('the Today card names a Saturday before the tap', /^\d{4}-\d{2}-\d{2}$/.test(todayNamed || '') && cardWords.length > 0,
     { todayNamed, cardWords });
  const went = await chrome.eval(`(function(){
    var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 1;}
    var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 2;}
    return 0; })()`);
  await wait(7000);
  let t = await screen();
  /* 5.0H.81D: a REVIEW_SEND stage opens REVIEW directly; that arrival is held to the same rule. */
  if (!t.selected && t.surfaces['#reviewRoutes']) {
    const rev = t;
    await ensureWorkspace();
    await waitFor(WORKSPACE_READY, 20000);
    await wait(4000);
    t = await screen();
    ok('the review the stage opened was about the selected day',
       Array.isArray(rev.disagreements) && rev.disagreements.length === 0, rev.disagreements);
    ok('  and #reviewTitle named the day the field holds',
       !!rev.headings.reviewTitle && rev.headings.reviewTitle.toUpperCase().indexOf(t.words) > -1,
       { heading: rev.headings.reviewTitle, field: t.selected });
  }
  ok('the day screen opened', went !== 0 && !!t.selected, { went, selected: t.selected });
  /* 5.0H.81D: was decideH (skipped when absent); #dayTitle is required. */
  /* 5.0H.81D audit: compared with the day Today named before the tap, not with the field the tap itself set. */
  ok('  the day opened is the one the Today card named', !!todayNamed && t.selected === todayNamed,
     { opened: t.selected, todayNamed });
  const namedWords = todayNamed ? new Date(todayNamed + 'T12:00:00').toLocaleDateString(undefined,
    { weekday: 'long', month: 'long', day: 'numeric' }).toUpperCase() : '(none)';
  ok('  #dayTitle names the day the Today card named',
     !!t.headings.dayTitle && t.headings.dayTitle.toUpperCase().indexOf(t.words) > -1 &&
       t.words === namedWords,
     { heading: t.headings.dayTitle, field: t.selected, todayNamed, namedWords });
  ok('  and nothing on the screen is about another day',
     Array.isArray(t.disagreements) && t.disagreements.length === 0, t.disagreements);
  surfacesAgree('  and ', t, t.selected, ['#availRegion', '#planRegion']);
}

/* ==========================================================================
   5. NOTHING SAYS "Loading…" FOREVER
   ========================================================================== */

console.log('\n== no surface is stuck telling Harlan to wait ==');
{
  const t = await screen();
  ok('no surface is still showing only a spinner message',
     Array.isArray(t.loadingForever) && t.loadingForever.length === 0, t.loadingForever);
}

/* ==========================================================================
   6. A CORRUPT REMEMBERED DAY CANNOT BECOME THE SELECTION
   ========================================================================== */

console.log('\n== a corrupted saved session does not name an Invalid Date ==');
{
  await chrome.eval(`(function(){
    try { var k='hsfOperatorUi_v1'; var v=JSON.parse(localStorage.getItem(k)||'{}');
      v.routeDate='not-a-date'; localStorage.setItem(k, JSON.stringify(v)); return 1; }
    catch (e) { return 0; } })()`);
  await chrome.goto(API + '/operator/');
  await wait(2500);
  await chrome.eval(`(function(){
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
      document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  await wait(3200);
  await gotoRoutes();
  await wait(4000);
  const first = await screen();
  await ensureWorkspace();
  await wait(1500);
  const c = await screen();
  ok('the selected day is a real date', /^\d{4}-\d{2}-\d{2}$/.test(c.selected || ''), c.selected);
  ok('  a heading names the day', !!(c.headings.dayTitle || first.headings.reviewTitle), [first.headings, c.headings]);
  ok('  and no heading reads Invalid Date',
     [first.headings, c.headings].flatMap((h) => Object.values(h)).filter(Boolean)
       .every((t) => !/invalid date/i.test(t)), [first.headings, c.headings]);
}

try { chrome.proc.kill(); } catch { /* already gone */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
