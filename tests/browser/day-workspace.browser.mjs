/* ONE OPERATOR WORKSPACE (5.0H.81D)
 *
 * The planning screen was seventeen cards, seventy-three controls and nine red
 * buttons, 11.8 phone screens tall at production size, with the same Saturday
 * drawn four ways. This suite is the redesign's contract, and every assertion
 * drives the real UI and checks the SERVER's answer — never that a button
 * merely exists (the class of test that let EARLIER and LATER stay broken).
 *
 * Production-shaped fixtures only (tests/fixtures/production-day.mjs): nineteen
 * drivers, a four-delivery day, a two-driver day, a four-driver day.
 *
 *     node tests/browser/day-workspace.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { seedProductionDay, addLateOrder } from '../fixtures/production-day.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const health = await api('/api/health');
if (health.status !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const [DAY_NONE, DAY_ONE, DAY_TWO, DAY_FOUR] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 8190, count: 4 });
const none = await seedProductionDay(api, { date: DAY_NONE, scenario: 'incomplete', stamp: String(Date.now()).slice(-5) });
const one = await seedProductionDay(api, { date: DAY_ONE, scenario: 'four', stamp: String(Date.now() + 7).slice(-5) });
const two = await seedProductionDay(api, { date: DAY_TWO, scenario: 'two', stamp: String(Date.now() + 13).slice(-5) });
const four = await seedProductionDay(api, { date: DAY_FOUR, scenario: 'four-drivers', stamp: String(Date.now() + 29).slice(-5) });
ok('four production-shaped days were built', [none, one, two, four].every((d) => d.orders.every(Boolean) && d.drivers.every(Boolean)));

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (expr) => chrome.eval(expr);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
const click = (sel) => js(`(function(){var b=document.querySelector(${JSON.stringify(sel)});if(!b||b.disabled)return false;b.click();return true;})()`);
const plan = async (date) => (await api('/api/operator/plan?date=' + date)).data;
const orderOf = (env, driverId) => ((((env && env.plan && env.plan.assignments) || [])
  .find((a) => a.driver_id === driverId) || { stops: [] }).stops).map((s) => s.order_id);
const holder = (env, id) => (((env && env.plan && env.plan.assignments) || []).find((a) =>
  a.stops.some((s) => s.order_id === id)) || {}).driver_id || null;
const names = (env) => ((env && env.plan && env.plan.assignments) || []).flatMap((a) => a.stops.map((s) => s.customer_name));

/* THE ONE INSTRUMENT: what is visibly strongest, how tall, how many places draw the day. */
async function look(dayNames) {
  return js(`(function(){
    var main=document.getElementById('main');
    var vis=function(n){ if(!n) return false; var r=n.getBoundingClientRect(); return n.offsetParent!==null && r.width>2 && r.height>2; };
    var prim=[].slice.call(main.querySelectorAll('.btn--primary')).filter(vis);
    var nm=${JSON.stringify(dayNames)};
    /* 5.0H.81D audit: every child of #main counts, visible or not (a collapsed <details>, #reviewTools, #reviewEdit, #reviewBar), so a second rendering anywhere fails. */
    var renderings=[].slice.call(main.children).filter(function(s){
      var t=s.textContent||''; return nm.filter(function(x){return t.indexOf(x)!==-1;}).length>=2; });
    var doc=document.documentElement;
    return { primary: prim.map(function(b){return (b.textContent||'').replace(/\\s+/g,' ').trim();}),
      screens: Math.round(doc.scrollHeight/window.innerHeight*100)/100,
      renderings: renderings.length, sideways: doc.scrollWidth > window.innerWidth + 1,
      clipped: prim.some(function(b){var r=b.getBoundingClientRect(); return r.right>window.innerWidth+1||r.left<-1;}) };
  })()`);
}

async function enroll() {
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return new Promise(function(r){setTimeout(function(){r('PIN')},2200)})}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      document.getElementById('deviceLabel').value='Workspace '+Date.now();
      document.getElementById('newPin').value='3131';document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){setTimeout(function(){r('ENROLLED')},3200)})}
    return 'OPEN';})()`);
  await wait(800);
}
async function openDay(date) {
  await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await wait(2200);
  /* WAIT FOR THE BUTTON, NOT A CLOCK (RI1-DECISION, 2026-09-25). The pause above is a guess at
     how long TODAY takes to draw; on CI it took longer, this tap found no stage button, and the day
     never opened (operator-scheduling 2/2 in clean worlds, run 36124194996). */
  await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
  await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
  /* THIS DAY'S OWN ANSWER. The previous day's plan stays on screen for a moment
     after the date changes (the bug screenshot loop 1 found in the harness). */
  return waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
async function openReview() {
  await click('[data-act="open-review"]');
  return waitFor(`document.querySelector('#reviewRoutes .route, #reviewRoutes .plan-big')`, 30000);
}
const editDone = () => waitFor(`!document.querySelector('.rvedit--busy') && document.querySelector('.rvedit--ok, .rvedit--no, .rvedit--unknown')`, 60000);
const domOrder = (driverId) => js(`[].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(driverId)}] .ev--stop')).map(function(r){return r.getAttribute('data-stop');})`);
async function waitForDomOrder(driverId, want) {
  return waitFor(`JSON.stringify([].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(driverId)}] .ev--stop')).map(function(r){return r.getAttribute('data-stop');}))===${JSON.stringify(JSON.stringify(want))}`, 30000);
}

await chrome.setViewport(390, 844);
await enroll();

console.log('\n== nobody available: the one action is UPDATE AVAILABILITY ==');
{
  ok('the day opens', await openDay(DAY_NONE));
  const l = await look([]);
  eq('exactly one primary action, and it is the availability one', l.primary, ['UPDATE AVAILABILITY']);
  ok('the plan area explains the blocker instead of an empty plan',
     /NEED A DRIVER/.test(await js(`document.getElementById('wsPlan').textContent`)));
  ok('the whole workspace fits in two phone screens', l.screens <= 2, l.screens);
  ok('the nineteen-driver roster is NOT the first thing on the page',
     (await js(`document.querySelectorAll('#main [data-act="avail-set"]').length`)) === 0);
  await click('[data-act="open-availability"]');
  ok('UPDATE AVAILABILITY opens the full roster', await waitFor(`document.querySelectorAll('#opSheet [data-act="avail-set"][data-response="YES"]').length >= 3`));
  const firstDriver = none.drivers[0];
  await js(`(function(){var b=document.querySelector('#opSheet [data-act="avail-set"][data-response="YES"][data-driver=${JSON.stringify(firstDriver)}]');if(b)b.click();return !!b;})()`);
  ok('  and recording YES still takes one tap', await waitFor(`document.querySelector('#opSheet [data-until-input=${JSON.stringify(firstDriver)}]')`));
  const saved = await api('/api/operator/availability?date=' + DAY_NONE);
  ok('  the server has the answer', ((saved.data && saved.data.drivers) || []).some((d) => d.driver_id === firstDriver && d.response === 'YES'), saved.data && saved.data.stage);
  /* LC1.1: the end time and the start time are two fields now, and the one save action appears
     only once something has changed. `input` is dispatched because setting `.value` from script
     fires nothing, and the button is hidden until a real edit happens. */
  await js(`(function(){var i=document.querySelector('#opSheet [data-until-input=${JSON.stringify(firstDriver)}]');i.value='16:30';i.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()`);
  ok('  the save action appears only once something changed',
     await waitFor(`(function(){var b=document.querySelector('#opSheet [data-act="avail-hours"][data-driver=${JSON.stringify(firstDriver)}]');return !!b && !b.hidden;})()`));
  await js(`(function(){var b=document.querySelector('#opSheet [data-act="avail-hours"][data-driver=${JSON.stringify(firstDriver)}]');if(b)b.click();return !!b;})()`);
  ok('  and YES UNTIL is recorded against that driver', await waitFor(`/until|done by/.test(document.getElementById('wsAvail').textContent)`, 30000),
     await js(`document.getElementById('wsAvail').textContent`));
  /* 5.0H.81D audit: the words on screen are not the record — the server must hold 16:30 as that driver's end. */
  const untilRow = (((await api('/api/operator/availability?date=' + DAY_NONE)).data || {}).drivers || []).find((d) => d.driver_id === firstDriver);
  ok('  and the server holds 16:30 as that driver\'s end', !!untilRow && /^16:30(:00)?$/.test(String(untilRow.estimated_end || '')), untilRow);
  await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();return 1;})()`);
}

console.log('\n== a planned four-delivery Saturday ==');
const env1 = await plan(DAY_ONE);
const dayNames1 = names(env1);
const alton = env1.plan.assignments[0].driver_id;
{
  ok('the day opens', await openDay(DAY_ONE));
  const l = await look(dayNames1);
  eq('exactly one primary action: REVIEW PLAN', l.primary, ['REVIEW PLAN']);
  eq('the day\'s customers are not drawn on the overview at all', l.renderings, 0);
  ok('the overview fits in two phone screens (was 11.8)', l.screens <= 2, l.screens);
  const text = await js(`document.getElementById('wsPlan').textContent`);
  const rv = env1.plan.route_view.drivers[0];
  ok('it says the deliveries, loads and finish the SERVER planned',
     text.includes(rv.deliveries + ' deliver') && text.includes(rv.loads + ' load') && text.includes(rv.route_end),
     { text, deliveries: rv.deliveries, loads: rv.loads, end: rv.route_end });
  /* 5.0H.81D loop 1: the counts line names each number; "waiting" is only for drivers who were asked. */
  const availText = await js(`document.getElementById('wsAvail').textContent`);
  ok('availability is a summary line, with who said yes',
     /1 yes · 11 no/.test(availText) && availText.indexOf('YES') !== -1 && !/\d+ waiting · \d+ no/.test(availText), availText);
}

console.log('\n== REVIEW reads like the physical day ==');
{
  ok('review opens as its own screen', await openReview());
  ok('  with none of the workspace regions around it', !(await js(`!!document.getElementById('wsPlan')`)));
  const l = await look(dayNames1);
  eq('exactly one primary action: APPROVE & SEND', l.primary, ['APPROVE & SEND']);
  eq('the day is drawn in exactly one place', l.renderings, 1);
  const shape = await js(`[].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(alton)}] .ev')).map(function(e){
      return e.classList.contains('ev--reload') ? 'R' : e.classList.contains('ev--load') ? 'L' : e.classList.contains('ev--finish') ? 'F' : 'S'; }).join('')`);
  const segs = env1.plan.route_view.drivers[0].segments;
  const want = segs.map((sg) => (sg.is_reload ? 'R' : 'L') + 'S'.repeat(sg.stops.length)).join('') + 'F';
  eq('BARN · LOAD, the stops, BARN · RELOAD, the stops, FINISH — as the server schedules it', shape, want);
  ok('  and the plan does need a reload (the day this shape is for)', segs.length >= 2, segs.length);
  eq('the stops are in the server\'s order', await domOrder(alton), orderOf(env1, alton));
  /* STAGE C2 (5.0H.81F): the slot that was empty in 81D now carries the engine's
     answer, word for word from the server's segments. Every load has one, and
     only the last load is counted. */
  eq('every barn load says COUNT or NO COUNT, as the server derived it',
     await js(`[].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(alton)}] .ev--load [data-count-slot]')).map(function(s){return s.textContent;}).join('|')`),
     segs.map((sg) => sg.count === 'COUNT'
       ? 'COUNT' + (sg.count_target_pieces ? ' ' + sg.count_target_pieces : '')
       : (sg.count === 'NO_COUNT' ? 'NO COUNT' : 'MISSING')).join('|'));
  eq('  every load has an answer, and only the last load is counted',
     segs.map((sg) => sg.count), segs.map((sg, i) => (i === segs.length - 1 ? 'COUNT' : 'NO_COUNT')));
}

console.log('\n== EDIT ROUTE: a move is decided by the server, with its consequence ==');
{
  await click('[data-act="edit-route"]');
  ok('edit mode shows a drag handle and arrows on every stop',
     await waitFor(`document.querySelectorAll('[data-drag-handle]').length === ${orderOf(env1, alton).length} && document.querySelectorAll('[data-act="stop-up"]').length === ${orderOf(env1, alton).length}`));
  ok('  and no row carries a pile of controls until it is tapped',
     (await js(`document.querySelectorAll('.ev-actions').length`)) === 0);

  const envBeforeMove = await plan(DAY_ONE); /* 5.0H.81D audit: kept so "re-timed" compares against the times before the move. */
  const before = orderOf(envBeforeMove, alton);
  const last = before[before.length - 1];
  await click('[data-act="stop-up"][data-id="' + last + '"]');
  ok('tapping ↑ on the last stop answers', await editDone());
  const after = orderOf(await plan(DAY_ONE), alton);
  eq('  and the server moved exactly that stop up one place',
     after, before.slice(0, -2).concat([last, before[before.length - 2]]));
  ok('  and the screen shows that same order', await waitForDomOrder(alton, after));
  const banner = await js(`(document.querySelector('.rvedit')||{}).textContent||''`);
  ok('  with the consequence in minutes, loads and promises', /MIN|NO REAL CHANGE/.test(banner) && /loads|reload/i.test(banner) && /promise/i.test(banner), banner);
  /* 5.0H.81D audit: finite times alone would pass with stale times; at least one stop's arrival must differ from before the move. */
  const timesOf = (env) => Object.fromEntries(env.plan.assignments.flatMap((a) => a.stops.map((s) => [s.order_id, s.planned_arrival_min])));
  const envMoved = await plan(DAY_ONE);
  const t0 = timesOf(envBeforeMove), t1 = timesOf(envMoved);
  ok('  and every stop is re-timed',
     envMoved.plan.assignments.every((a) => a.stops.every((s) => Number.isFinite(s.planned_arrival_min))) &&
       Object.keys(t1).some((id) => t0[id] !== t1[id]), { before: t0, after: t1 });

  await click('[data-act="edit-undo"]');
  ok('UNDO answers', await waitFor(`!document.querySelector('.rvedit--busy') && document.querySelector('.rvedit')`, 60000));
  await waitFor(`!document.querySelector('.rvedit--busy')`, 60000);
  eq('  and the server has the original order back', orderOf(await plan(DAY_ONE), alton), before);
  ok('  and so does the screen', await waitForDomOrder(alton, before));

  /* THIS FIXTURE'S FIRST STOP CARRIES THE 8-10 PROMISE (full rerun finding): anything
     put ahead of it is rightly refused. So the drag goes to SECOND place, which is
     allowed, and MAKE FIRST below proves the refusal instead. */
  const promisedFirst = ((await plan(DAY_ONE)).plan.assignments[0].stops[0] || {}).time_commitment;
  ok('the fixture\'s first stop is the one with the early promise', !!promisedFirst, promisedFirst);
  /* DRAG: the last stop's handle, dropped on the top half of the SECOND stop. */
  await waitFor(`document.querySelectorAll('[data-drag-handle]').length > 1`);
  const pts = await js(`(function(){
    var rows=document.querySelectorAll('.route[data-route=${JSON.stringify(alton)}] .ev--stop');
    rows[1].scrollIntoView({block:'center'});
    var h=rows[rows.length-1].querySelector('[data-drag-handle]'); var a=h.getBoundingClientRect(); var b=rows[1].getBoundingClientRect();
    return { ax:a.left+a.width/2, ay:a.top+a.height/2, bx:b.left+b.width/2, by:b.top+4 }; })()`);
  await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pts.ax, y: pts.ay });
  await chrome.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pts.ax, y: pts.ay, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 12; i++) {
    await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1,
      x: pts.ax + (pts.bx - pts.ax) * i / 12, y: pts.ay + (pts.by - pts.ay) * i / 12 });
    await wait(30);
  }
  await chrome.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pts.bx, y: pts.by, button: 'left', buttons: 0, clickCount: 1 });
  ok('dragging the last stop to second place answers', await editDone());
  const dragged = orderOf(await plan(DAY_ONE), alton);
  eq('  and the server has it second, behind the promised stop',
     dragged, [before[0], before[before.length - 1]].concat(before.slice(1, -1)));
  ok('  and the screen agrees', await waitForDomOrder(alton, dragged));

  await click('[data-act="pin-reset"]');
  ok('BACK TO HSF\'S PLAN clears every change', await waitFor(`!document.querySelector('.rv-mine')`, 60000));
  eq('  on the server too', ((await api('/api/operator/route-pins?date=' + DAY_ONE)).data.pins || []).length, 0);
  ok('  and the order is HSF\'s again', await waitForDomOrder(alton, before));

  /* MAKE FIRST, from the stop's own small menu. */
  await click('[data-act="edit-route"]');
  const third = before[2];
  await click('[data-act="stop-open"][data-id="' + third + '"]');
  ok('tapping a stop reveals its business overrides', await waitFor(`document.querySelector('.ev--open [data-act="stop-first"]')`));
  await click('.ev--open [data-act="stop-first"]');
  ok('MAKE FIRST answers', await editDone());
  /* A REAL SERVER REFUSAL: putting it ahead of the 8-10 customer would miss that promise. */
  const refusedFirst = await js(`(document.querySelector('.rvedit--no')||{}).textContent||''`);
  /* Either hard limit is a correct refusal: the solver may keep everybody and miss the
     promise, or keep the promise and leave customers with nobody (rerun 2 got the second).
     The sentence names whichever it was — never a generic failure. */
  ok('  and HSF refuses it, naming the limit it would break',
     /CAN.T DO THAT/.test(refusedFirst) && /promise|off the route/i.test(refusedFirst), refusedFirst);
  eq('  and nothing moved on the server', orderOf(await plan(DAY_ONE), alton), before);
  eq('  and nothing was stored', ((await api('/api/operator/route-pins?date=' + DAY_ONE)).data.pins || []).length, 0);
}

console.log('\n== a lost reply is never a failure ==');
{
  await waitFor(`document.querySelector('.route')`);
  if (!(await js(`!!document.querySelector('[data-drag-handle]')`))) await click('[data-act="edit-route"]');
  await waitFor(`document.querySelector('[data-act="stop-down"]')`);
  const before = orderOf(await plan(DAY_ONE), alton);
  await js(`(function(){ window.__lostOnce = true; var real = window.fetch; window.fetch = function(url, opts){
    if (window.__lostOnce && String(url).indexOf('/operator/route-pins') !== -1 && opts && opts.method === 'POST') {
      window.__lostOnce = false;
      return real(url, opts).then(function(res){ return res.text().then(function(){
        return new Response('<!DOCTYPE html><html><body>cloudflare 502</body></html>', { status: 502, headers: { 'content-type': 'text/html' } }); }); }); }
    return real(url, opts); }; return 1; })()`);
  /* A STOP THAT CAN MOVE. This fixture's first stop carries the 8-10 promise,
     so moving it later is rightly refused — which tests the refusal, not the
     lost reply. Found in screenshot loop 2. */
  const movable = await js(`(function(){ var rows=[].slice.call(document.querySelectorAll('.route .ev--stop')); for (var i=0;i<rows.length-1;i++){ if(!rows[i].querySelector('.ev-promise')) { var b=rows[i].querySelector('[data-act="stop-down"]'); if(b && !b.disabled){ b.click(); return rows[i].getAttribute('data-stop'); } } } return null; })()`);
  ok('there is a stop without a promise that can move later', !!movable, before);
  ok('the move answers', await editDone());
  /* 5.0H.81D audit: prove the fake really replaced the reply, or this section tests an ordinary edit. */
  ok('  the reply really was replaced by an error page', (await js(`window.__lostOnce === false`)) === true);
  const banner = await js(`(document.querySelector('.rvedit')||{}).textContent||''`);
  ok('  never "Bad JSON", never "NOT SAVED", never "NOT SURE IT SAVED", never raw HTML', !/Bad JSON|NOT SAVED|NOT SURE IT SAVED|DOCTYPE|Unexpected token/i.test(banner), banner); /* 5.0H.81D audit: an unsure answer is not a recovered one. */
  ok('  and it says HSF checked because the reply was lost', /reply was lost/i.test(banner) && !/NOT SURE/i.test(banner), banner); /* 5.0H.81D audit: the lost-reply path must be the one that ran. */
  ok('  and it says the work is saved', /SAVED|MIN|NO REAL CHANGE/.test(banner), banner);
  const after = orderOf(await plan(DAY_ONE), alton);
  eq('  and the server moved the stop exactly once', after.indexOf(movable), before.indexOf(movable) + 1);
  const rows = (await api('/api/operator/route-pins?date=' + DAY_ONE)).data.pins || [];
  ok('  with one live decision per delivery, no duplicates',
     rows.length > 0 && new Set(rows.map((r) => r.order_id)).size === rows.length, rows.length); /* 5.0H.81D audit: an empty table has no duplicates either. */
  await click('[data-act="pin-reset"]');
  await waitFor(`!document.querySelector('.rv-mine')`, 60000);
}

console.log('\n== a new order after the plan ==');
{
  await click('[data-act="close-review"]');
  await waitFor(`document.getElementById('wsPlan')`);
  await addLateOrder(api, { date: DAY_ONE, stamp: one.stamp });
  await click('#reload');
  ok('the plan says there is one new delivery', await waitFor(`/1 NEW DELIVERY/.test(document.getElementById('wsPlan').textContent)`, 30000),
     await js(`document.getElementById('wsPlan').textContent`));
  const env = await plan(DAY_ONE);
  eq('  and HSF has already fitted it into the one plan', env.plan.assignments.reduce((n, a) => n + a.stops.length, 0), 5);
  const l = await look(names(env));
  eq('  still exactly one primary action', l.primary, ['REVIEW PLAN']);
  eq('  and still no second rendering of the day', l.renderings, 0);
}

console.log('\n== two drivers: moving a delivery between routes ==');
const env2 = await plan(DAY_TWO);
{
  ok('the day opens', await openDay(DAY_TWO));
  ok('review opens', await openReview());
  eq('one route section per driver HSF used', await js(`document.querySelectorAll('#reviewRoutes .route').length`), env2.plan.assignments.length);
  const from = env2.plan.assignments[0];
  const orderId = from.stops[from.stops.length - 1].order_id;
  const target = two.yes.find((d) => d !== from.driver_id);
  await click('[data-act="stop-open"][data-id="' + orderId + '"]');
  ok('the stop offers ANOTHER DRIVER', await waitFor(`document.querySelector('.ev--open [data-act="stop-driver"]')`));
  await click('.ev--open [data-act="stop-driver"]');
  ok('  which lists the other driver who said yes', await waitFor(`document.querySelector('#opSheet [data-act="stop-assign"][data-driver=${JSON.stringify(target)}]')`));
  await click('#opSheet [data-act="stop-assign"][data-driver="' + target + '"]');
  ok('picking them answers', await editDone());
  const after = await plan(DAY_TWO);
  eq('  and the server has the delivery with that driver', holder(after, orderId), target);
  /* 5.0H.81D audit: an empty load_segments passed .every(); require loads on every route, a real change from env2, and numeric objective figures. */
  ok('  with capacity, loads and times recomputed for the routes',
     holder(env2, orderId) !== holder(after, orderId) &&
     (typeof (after.plan.objective || {}).paid_minutes === 'number' || typeof (after.plan.objective || {}).loads === 'number') &&
     after.plan.assignments.every((a) => a.stops.every((s) => Number.isFinite(s.planned_arrival_min)) &&
       a.load_segments && a.load_segments.length > 0 &&
       a.load_segments.every((sg) => Number(sg.capacity_used) <= Number(a.capacity_juniors) + 1e-9)),
     { was: holder(env2, orderId), now: holder(after, orderId), objective: after.plan.objective,
       segs: after.plan.assignments.map((a) => (a.load_segments || []).length) });
  ok('  and the screen shows it on that route', await waitFor(`document.querySelector('.route[data-route=${JSON.stringify(target)}] .ev--stop[data-stop=${JSON.stringify(orderId)}]')`, 30000));

  /* A REAL REFUSAL, from the server: the driver Lyle picks withdraws first. */
  const back = env2.plan.assignments[0].driver_id;
  const moveId = (await plan(DAY_TWO)).plan.assignments.find((a) => a.driver_id === target).stops[0].order_id;
  const other = two.yes.find((d) => d !== target);
  await click('[data-act="stop-open"][data-id="' + moveId + '"]');
  await waitFor(`document.querySelector('.ev--open [data-act="stop-driver"]')`);
  await click('.ev--open [data-act="stop-driver"]');
  await waitFor(`document.querySelector('#opSheet [data-act="stop-assign"]')`);
  await api('/api/operator/availability', { body: { date: DAY_TWO, driver_id: other, response: 'NO' } });
  await click('#opSheet [data-act="stop-assign"][data-driver="' + other + '"]');
  ok('an edit the server cannot keep answers', await editDone());
  const refusal = await js(`(document.querySelector('.rvedit--no')||{}).textContent||''`);
  ok('  as CAN\'T DO THAT, with the reason', /CAN.T DO THAT/.test(refusal) && /not driving this day/.test(refusal), refusal);
  eq('  and nothing moved', holder(await plan(DAY_TWO), moveId), target);
  await api('/api/operator/availability', { body: { date: DAY_TWO, driver_id: other, response: 'YES', requested_start: '08:00', estimated_end: '17:45' } });
  void back;
}

console.log('\n== APPROVE & SEND ==');
{
  ok('the day reopens', await openDay(DAY_TWO));
  ok('review opens', await openReview());
  await js(`(function(){var c=document.getElementById('orderChecked');if(c&&!c.checked)c.click();return 1;})()`);
  await click('[data-act="approve-all"]');
  ok('sending asks once', await waitFor(`document.querySelector('[data-yes]')`));
  await click('[data-yes]');
  ok('  and the day is sent', await waitFor(`/Sent/.test((document.getElementById('reviewBar')||{}).textContent||'')`, 60000),
     await js(`(document.getElementById('reviewBar')||{}).textContent`));
  const sent = await plan(DAY_TWO);
  eq('  on the server', sent.day_approved, true);
  eq('  and nothing on the review offers to send it again', await js(`document.querySelectorAll('[data-act="approve-all"]').length`), 0);
}

console.log('\n== four drivers ==');
{
  const env4 = await plan(DAY_FOUR);
  ok('the day opens', await openDay(DAY_FOUR));
  const l = await look(names(env4));
  eq('one primary action', l.primary.length, 1);
  /* 5.0H.81D audit: "with every driver on it" is now counted, not assumed. */
  const planDrivers = await js(`document.querySelectorAll('#wsPlan .plan-driver').length`);
  ok('the overview still fits in two screens with every driver on it',
     l.screens <= 2 && planDrivers === env4.plan.assignments.length, { screens: l.screens, planDrivers, used: env4.plan.assignments.length });
  ok('review opens', await openReview());
  eq('one route section per driver HSF used', await js(`document.querySelectorAll('#reviewRoutes .route').length`), env4.plan.assignments.length);
}

console.log('\n== narrow phone, 200% text ==');
{
  await chrome.setViewport(320, 700);
  ok('the day opens', await openDay(DAY_ONE));
  await js(`(function(){document.documentElement.style.fontSize='32px';return 1;})()`);
  await wait(800);
  let l = await look([]);
  ok('the workspace does not scroll sideways', !l.sideways);
  eq('  its one primary action is REVIEW PLAN', l.primary, ['REVIEW PLAN']); /* 5.0H.81D audit: a missing button is never "not clipped". */
  ok('  and its one primary action is not clipped', l.primary.length === 1 && !l.clipped, l);
  ok('review opens', await openReview());
  /* 5.0H.81D audit: edit mode may already be on from earlier sections; toggle only if off, then prove it opened. */
  if (!(await js(`!!document.querySelector('[data-drag-handle]')`))) await click('[data-act="edit-route"]');
  ok('  edit mode opens', await waitFor(`document.querySelector('[data-drag-handle]')`));
  await wait(800);
  l = await look([]);
  ok('the review in edit mode does not scroll sideways', !l.sideways);
  eq('  its one primary action is APPROVE & SEND', l.primary, ['APPROVE & SEND']); /* 5.0H.81D audit: identify the button before judging its clipping. */
  ok('  and APPROVE & SEND is not clipped', !l.clipped, l);
  await chrome.screenshot('day-workspace-320-200pct-edit');
  await js(`(function(){document.documentElement.style.fontSize='';return 1;})()`);
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
