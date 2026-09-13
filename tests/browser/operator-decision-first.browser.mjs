/* THE DECISION COMES BEFORE THE DASHBOARD (5.0H.55, Parts 6-9).
 *
 * A screenshot of the Saturday screen showed the entire first phone viewport
 * spent on a date field, a Refresh button, a proposal button with a three-line
 * explanation, two tool buttons and six metric cards — and not one word about
 * the thing Harlan opened the screen to do, which is say who can drive.
 *
 * That is not a cosmetic complaint. Every pixel above the decision is scrolling
 * a person does before they can work, on every Saturday, forever.
 *
 * The rule this suite holds, and the only one that matters:
 *
 *   THE FIRST REAL CONTENT ON THE DAY SCREEN IS THE DECISION.
 *   Metrics may follow it. Nothing may precede it.
 *
 * 5.0H.81D: the day screen is now a workspace with ONE primary action. "The
 * decision comes first" means that one primary is above the fold on a phone;
 * when nobody can drive yet it is UPDATE AVAILABILITY and #availRegion is the
 * first region. The nineteen-name roster is not on the page until that button
 * is tapped, and in the sheet YES is still one tap with a thumb-sized target.
 *
 * It measures pixels rather than reading the DOM order, because "above the
 * fold" is a fact about a phone, not about a document.
 */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { seedProductionDay } from '../fixtures/production-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const PHONE_W = 390;   /* an iPhone 14/15; 375 is checked at the end too */
/* The thumb minimum mobile-measure holds: 44pt less a twentieth of a point of
   documented measurement noise. (This suite used to allow 40.) */
const MIN_TAP = 43.95;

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
const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

async function req(path, opts = {}) {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  let data = null; try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}

/* ---- a production-shaped Saturday nobody has said yes to yet ----
   5.0H.81D: was three hand-rolled drivers on a clock-computed day; now the
   production shape (19 drivers, 11 said no, nobody yes, 4 deliveries) on a day
   proved empty. */
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5501, count: 1 });
const seed = await seedProductionDay(req, { date: DAY, scenario: 'incomplete',
  stamp: String(Date.now()).slice(-5) });
const DRIVER = seed.drivers[0];
const DRIVER_NAME = 'ZZ Driver 01 ' + seed.stamp;

console.log('\n== a Saturday nobody has said yes to yet ==');
ok('the day exists', seed.drivers.length === 19 && seed.drivers.every(Boolean) &&
   seed.orders.length === 4 && seed.orders.every(Boolean), { drivers: seed.drivers.length, orders: seed.orders });

async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}

await chrome.setViewport(PHONE_W, 844);
await chrome.goto(API + '/operator/');
await wait(2000);
await chrome.eval(`(function(){
  var e = document.getElementById('enrollCard');
  if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
    document.getElementById('deviceLabel').value='Decide ' + Date.now();
    document.getElementById('newPin').value='7171';
    document.getElementById('secretInput').value=${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
  var p = document.getElementById('pinCard');
  if (p && !p.hidden) { document.getElementById('pinInput').value='7171';
    document.getElementById('pinBtn').click(); return 'PIN'; }
  return 'OPEN'; })()`);
await wait(3200);
await chrome.eval(`(function(){
  var s=document.querySelector('[data-act="stage-go"]'); if(s){s.click(); return 'STAGE';}
  var r=document.querySelector('[data-act="go-routes"]'); if(r){r.click(); return 'ROUTES';}
  return 'NONE'; })()`);
await waitFor(`document.getElementById('routeDate') || document.querySelector('[data-act="close-review"]')`, 10000);
await chrome.eval(`(function(){ var b=document.querySelector('[data-act="close-review"]'); if(b) b.click(); return 1; })()`);
await waitFor(`document.getElementById('routeDate')`, 10000);
await chrome.eval(`(function(){ var i=document.getElementById('routeDate'); if(!i) return 0;
  i.value=${JSON.stringify(DAY)}; i.dispatchEvent(new Event('change',{bubbles:true})); return 1; })()`);
const WORKSPACE_READY = `document.querySelector('#wsAvail .avl-counts') && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#main .btn--primary')`;
ok('the day opens', await waitFor(WORKSPACE_READY, 30000));
await wait(1500);

/* The one instrument, used at every width. */
const MEASURE = `(function(){
  window.scrollTo(0, 0);
  var main = document.getElementById('main');
  var vis = function (n) { if (!n) return false; var r = n.getBoundingClientRect();
    return n.offsetParent !== null && !n.hidden && r.width > 2 && r.height > 2; };
  var top = function (n) { return vis(n) ? Math.round(n.getBoundingClientRect().top + window.scrollY) : null; };
  var prim = [].slice.call(main.querySelectorAll('.btn--primary')).filter(vis).map(function (b) {
    var r = b.getBoundingClientRect();
    return { act: b.getAttribute('data-act'), text: (b.textContent || '').replace(/\\s+/g, ' ').trim(),
             top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height * 100) / 100,
             left: Math.round(r.left), right: Math.round(r.right) };
  });
  var small = [].slice.call(main.querySelectorAll('button, a.btn, input, select')).filter(function (c) {
    if (!vis(c) || (c.checkVisibility && !c.checkVisibility())) return false;
    var r = c.getBoundingClientRect(); return r.height < ${MIN_TAP};
  }).map(function (c) { var r = c.getBoundingClientRect();
    return { t: (c.textContent || c.id || c.tagName).trim().slice(0, 30), h: Math.round(r.height * 100) / 100 }; });
  var date = document.getElementById('routeDate');
  return JSON.stringify({
    vh: window.innerHeight, vw: window.innerWidth,
    primary: prim,
    regions: [].slice.call(main.querySelectorAll('section')).filter(vis).map(function (s) { return s.id || s.className; }),
    availTop: top(document.getElementById('availRegion')),
    planTop: top(document.getElementById('planRegion')),
    attnTop: top(document.getElementById('attnRegion')),
    heading: (document.getElementById('availH') || {}).textContent || '',
    dateInHeader: !!(date && date.closest('.dayhead')),
    legacyBeforeDecision: main.querySelectorAll('[data-act="suggest-plan"], .kpis, [data-act="more-open"]').length,
    rosterOnPage: main.querySelectorAll('[data-act="avail-set"]').length,
    sheetOpen: !!document.getElementById('opSheet'),
    none: !!document.querySelector('#wsAvail .avl-none'),
    counts: ((document.querySelector('#wsAvail .avl-counts') || {}).textContent || '').trim(),
    small: small,
    overflow: document.documentElement.scrollWidth > window.innerWidth + 1
  });
})()`;

/* 5.0H.81D (loop 1): the counts line names each number — "N yes · N no · N
   waiting for a reply · N not asked" — because "waiting" was being said about
   drivers nobody had asked. Parsed by label, never by position. */
const countsByLabel = (text) => {
  const t = String(text || '');
  const num = (re) => { const m = t.match(re); return m ? Number(m[1]) : 0; };
  if (!/\d+ yes/.test(t)) return null;
  return { yes: num(/(\d+) yes/), no: num(/(\d+) no\b/), waiting: num(/(\d+) waiting/), notAsked: num(/(\d+) not asked/) };
};
console.log('\n== the decision is the first thing on the screen ==');
const layout = JSON.parse(String(await chrome.eval(MEASURE)));
{
  /* 5.0H.81D: ".card--decide" → #availRegion, the first region of the workspace. */
  ok('there is a decision block', layout.availTop !== null, layout);
  ok('  headed with the actual question', /Who.s available|Who can drive/i.test(layout.heading), layout.heading);
  /* 5.0H.81D: "listing the drivers / each with a YES" → the roster stays off the page until UPDATE AVAILABILITY. */
  ok('  and the roster is NOT drawn on the page', layout.rosterOnPage === 0 && !layout.sheetOpen, layout);
  ok('  it says plainly that nobody can drive yet', layout.none, layout.counts);
  const c0 = countsByLabel(layout.counts);
  ok('  with the counts the server holds (0 yes, 11 no)', !!c0 && c0.yes === 0 && c0.no === 11, layout.counts);

  /* THE MEASUREMENT THAT MATTERS. 5.0H.81D: "first YES above the fold" → the one primary action is. */
  ok('exactly one primary action on the workspace', layout.primary.length === 1, layout.primary);
  ok('  and it is UPDATE AVAILABILITY', layout.primary.length === 1 && layout.primary[0].act === 'open-availability', layout.primary);
  ok('  above the fold on a phone, whole',
     layout.primary.length === 1 && layout.primary[0].bottom <= layout.vh && layout.primary[0].top >= 0,
     { primary: layout.primary[0], viewport: layout.vh });

  ok('#availRegion is the first region', layout.regions[0] === 'availRegion', layout.regions);
  ok('  and the plan comes after it', layout.planTop !== null && layout.planTop > layout.availTop,
     { avail: layout.availTop, plan: layout.planTop });
  if (layout.attnTop !== null) {
    ok('  and so does anything needing attention', layout.attnTop > layout.availTop,
       { avail: layout.availTop, attn: layout.attnTop });
  }
  /* 5.0H.81D: the date field moved into the one-line day header above every region; it may not sit in a region before the decision. */
  ok('  the date field is in the day header, not a block before the decision', layout.dateInHeader, layout);
  /* 5.0H.81D: proposal button, metric cards and tool buttons were removed; they must not come back above the decision. */
  ok('  the proposal button, metric cards and tool buttons are not on this screen',
     layout.legacyBeforeDecision === 0, layout.legacyBeforeDecision);
}

console.log('\n== and saying yes works from there ==');
{
  await chrome.eval(`(function(){ var b=document.querySelector('#main .btn--primary[data-act="open-availability"]'); if(b) b.click(); return !!b; })()`);
  ok('UPDATE AVAILABILITY opens the roster', await waitFor(`document.querySelector('#opSheet [data-act="avail-set"]')`, 15000));
  await wait(500);
  const target = JSON.parse(String(await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(JSON.stringify(DRIVER)).slice(1, -1)}]');
    if (!b) return JSON.stringify({ rendered: false });
    var visible = b.checkVisibility ? b.checkVisibility() : b.offsetParent !== null;
    if (visible) b.scrollIntoView({ block: 'center' });
    var r = b.getBoundingClientRect();
    return JSON.stringify({ rendered: true, visible: visible, inClosedDetails: !!(b.closest('details') && !b.closest('details').open),
      w: Math.round(r.width * 100) / 100, h: Math.round(r.height * 100) / 100,
      left: Math.round(r.left), right: Math.round(r.right), vw: window.innerWidth });
  })()`)));
  ok('  the driver who has not answered is in the sheet', target.rendered, target);
  ok('  and their YES is one tap — nothing to expand first', target.rendered && target.visible, target);
  ok('  with a thumb-sized target (≥44pt both ways)',
     target.visible && target.h >= MIN_TAP && target.w >= MIN_TAP, target);
  ok('  inside the screen', target.visible && target.left >= -1 && target.right <= target.vw + 1, target);

  const serverBefore = await req('/api/operator/availability?date=' + DAY);
  const yesBefore = ((serverBefore.data && serverBefore.data.drivers) || [])
    .filter((d) => String(d.response).toUpperCase() === 'YES').length;
  const tapped = await chrome.eval(`(function(){
    var b = document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(JSON.stringify(DRIVER)).slice(1, -1)}]');
    if (!b) return false;
    var d = b.closest('details'); if (d && !d.open) d.open = true;   /* so the rest can still be judged */
    b.click(); return true; })()`);
  ok('  the YES was tapped', tapped === true, tapped);
  await wait(2500);
  const serverAfter = await req('/api/operator/availability?date=' + DAY);
  const mine = ((serverAfter.data && serverAfter.data.drivers) || []).find((d) => d.driver_id === DRIVER);
  ok('the server recorded YES for that driver', !!mine && String(mine.response).toUpperCase() === 'YES', mine);
  ok('  and exactly one more yes than before',
     ((serverAfter.data && serverAfter.data.drivers) || []).filter((d) => String(d.response).toUpperCase() === 'YES').length === yesBefore + 1,
     { before: yesBefore });
  /* 5.0H.81D: aria-pressed on the old roster → the sheet's YES for that driver is drawn as the chosen answer. */
  ok('  and the sheet shows it chosen',
     await waitFor(`(document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(JSON.stringify(DRIVER)).slice(1, -1)}]')||{className:''}).className.indexOf('btn--ok') !== -1`, 15000));

  await chrome.eval(`(function(){ var c=document.querySelector('#opSheet [data-sheet-cancel]'); if(c) c.click(); return 1; })()`);
  ok('the availability summary lists that driver',
     await waitFor(`[].some.call(document.querySelectorAll('#wsAvail li.avl-yes'), function(li){ return li.textContent.indexOf(${JSON.stringify(DRIVER_NAME)}) !== -1; })`, 20000),
     await chrome.eval(`(document.getElementById('wsAvail')||{}).textContent||''`));
  /* 5.0H.81D: ".decide-n says how many can drive" → the counts line moved by exactly this answer. */
  await waitFor(`/^1 yes/.test(((document.querySelector('#wsAvail .avl-counts')||{}).textContent||'').trim())`, 20000);
  const after = JSON.parse(String(await chrome.eval(MEASURE)));
  const b0 = countsByLabel(layout.counts);
  const c1 = countsByLabel(after.counts);
  /* A driver nobody had asked says yes: yes goes up by one, and whichever group
     he was in (not asked, or waiting for a reply) goes down by one. No changes. */
  ok('  and the screen says how many can drive',
     !!b0 && !!c1 && c1.yes === b0.yes + 1 && c1.no === b0.no &&
       (c1.notAsked + c1.waiting) === (b0.notAsked + b0.waiting) - 1,
     { before: layout.counts, after: after.counts });
  ok('  and "Nobody has said yes yet" is gone', !after.none, after.counts);
}

console.log('\n== and it still fits a 375px phone ==');
{
  /* Back to nobody-available, so the decision is again the one thing to do. */
  await req('/api/operator/availability', { body: { date: DAY, driver_id: DRIVER, response: 'PENDING' } });
  await chrome.setViewport(375, 812);
  await chrome.eval(`(function(){ var r=document.getElementById('reload'); if(r) r.click(); return 1; })()`);
  await waitFor(`document.querySelector('#wsAvail .avl-none') && document.querySelector('#main .btn--primary[data-act="open-availability"]')`, 30000);
  await wait(1200);
  const narrow = JSON.parse(String(await chrome.eval(MEASURE)));
  ok('exactly one primary action at 375px', narrow.primary.length === 1, narrow.primary);
  ok('  UPDATE AVAILABILITY, above the fold at 375×812',
     narrow.primary.length === 1 && narrow.primary[0].act === 'open-availability' &&
     narrow.primary[0].bottom <= narrow.vh && narrow.primary[0].top >= 0, { primary: narrow.primary, vh: narrow.vh });
  ok('  #availRegion is still the first region', narrow.regions[0] === 'availRegion', narrow.regions);
  ok('  the primary is thumb-sized', narrow.primary.length === 1 && narrow.primary[0].h >= MIN_TAP, narrow.primary);
  ok('  every visible control is thumb-sized', narrow.small.length === 0, narrow.small);
  ok('  and nothing overflows sideways', !narrow.overflow, narrow);
}

try { await chrome.close(); } catch { /* the browser is not the subject */ }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
