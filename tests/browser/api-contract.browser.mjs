/* NOT EVERY ANSWER IS DATA (5.0H.80H, migrated 5.0H.81D)
 *
 * On a Saturday morning at the barn the Operator app said "Bad JSON from
 * server" after SUGGEST ASSIGNMENTS had already written the draft. The owner
 * read that as the suggestion having failed and pressed it three times. Two
 * things hand a browser a body that is not JSON: Cloudflare answering for a
 * Worker (an HTML error page) and a weak-signal phone whose body was cut off.
 * This proves the app now tells those apart, in words, and that a write whose
 * REPLY is lost never reads as the write failing.
 *
 * 5.0H.81D: SUGGEST ASSIGNMENTS no longer exists — the plan is read, not
 * requested. The write the Operator now makes on a Saturday morning is a
 * route edit (POST /operator/route-pins), so the lost-reply invariants are
 * proven there: the words match the database in both directions, a repeat of
 * the same absolute edit never stacks up, and the day can still be sent.
 *
 *     node tests/browser/api-contract.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { ensureServer, isUp } from '../../scripts/test-server.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
/* THE PORT THIS SUITE IS ACTUALLY TALKING TO (gate-reliability-2). The liveness check and the
   recovery below said 8788 whatever API was. Run against another port (HSF_TEST_PORT, as parallel
   worktrees and run-targeted do), every lost-reply tap read "the dev server went down", and the
   "recovery" freed port 8788 and started a server there: a stranger's server on 8788 would have been
   killed, and the four lost-reply checks failed with nothing wrong. */
const SERVER_PORT = Number(new URL(API).port || 8788);
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

/* THIS SUITE REVIVES THE SERVER IT KNOCKS OVER.

   The wrangler dev server dies when a client abandons an in-flight request
   (see scripts/test-server.mjs) — which is precisely the condition under test
   here. The gate's supervisor restarts it between suites, but these reads
   happen INSIDE the suite, so it brings it back itself rather than reporting a
   dead socket as a product failure. Same helper the harness uses, and it
   adopts a healthy server rather than starting a second one. */
const serverState = { child: null, adopted: false, restarts: [], starts: 0 };
const apiSafe = async (path, tries = 4, opts = {}) => {
  for (let i = 0; i < tries; i++) {
    try { return await api(path, opts); } catch {
      try {
        if (!(await isUp(SERVER_PORT))) await ensureServer(serverState, SERVER_PORT, 'api-contract recovery');
      } catch { /* one more pass round the loop will tell */ }
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  return { status: 0, data: null };
};

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\n---------------------------------------------');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const [DATE] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 5197, count: 1 });
let phoneSeq = 0;
const phone = () => '(555) 7' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;

const drv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ Contract ' + stamp, phone: phone(), training_status: 'READY', driver_tier: 1,
  issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id;
await api('/api/operator/trucks', { body: { driver_id: DRIVER,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'Contract fixture.' } });
/* A start and an end, so the driver really is available to plan with. */
await api('/api/operator/availability', { body: { date: DATE, driver_id: DRIVER, response: 'YES',
  requested_start: '08:00', estimated_end: '17:00' } });
/* THREE stops: the edits below move the first stop down twice, which needs a
   stop after it both times. */
const ORDERS = [];
for (const label of ['East', 'West', 'North']) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'contract-' + stamp + '-' + label,
    customer_name: 'ZZ Contract ' + label + ' ' + stamp, phone: phone(),
    address: label + ' Contract Way, Cumming', service: 'STACKED',
    requested_date: DATE, planned_date: DATE, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ORDERS.push(r.data && r.data.order_id);
}
ok('a three-stop day was set up', !!DRIVER && ORDERS.every(Boolean), { DRIVER, ORDERS });

const chrome = await Chrome.launch('tests/browser/artifacts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    let v = false;
    try { v = await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`); } catch { v = false; }
    if (v) return true;
    await wait(300);
  }
  return false;
}

async function openOperator() {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  return chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) {
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('PIN'); }, 2200); });
    }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) {
      var toggle = document.getElementById('bootstrapToggle');
      if (toggle) toggle.click();
      document.getElementById('deviceLabel').value = 'Contract ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
}

async function openDay(date) {
  const tab = await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]');
    if (s) { s.click(); return 'OK'; }
    var home = document.querySelector('.tab[data-screen="today"]');
    if (!home) return 'NO_TAB';
    home.click(); return 'WENT_HOME'; })()`);
  if (tab === 'WENT_HOME') {
    await wait(2600);
    const second = await chrome.eval(`(function(){
      var s = document.querySelector('[data-act="stage-go"]');
      if (!s) return 'NO_STAGE_CARD';
      s.click(); return 'OK'; })()`);
    if (second !== 'OK') return second;
  } else if (tab !== 'OK') return tab;
  await wait(1800);
  const set = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE';
    d.value = ${JSON.stringify(date)};
    d.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  await wait(4500);
  return set;
}

/* Watch every toast the app shows from here on. */
const armToastLog = () => chrome.eval(`(function(){
  window.__toasts = [];
  var t = document.getElementById('toast');
  if (!t) return 'NO_TOAST_ELEMENT';
  var obs = new MutationObserver(function(){
    var words = (t.textContent || '').trim();
    if (words && window.__toasts[window.__toasts.length - 1] !== words) window.__toasts.push(words);
  });
  obs.observe(t, { childList: true, subtree: true, characterData: true, attributes: true });
  return 'ARMED'; })()`);
const toasts = () => chrome.eval(`(function(){ return (window.__toasts || []).slice(); })()`);

/* Make ONE path answer with something that is not JSON, leaving every other
   request real. */
const fakeOnce = (pathPart, status, body, contentType) => chrome.eval(`(function(){
  var real = window.fetch;
  var done = false;
  window.fetch = function (url, opts) {
    if (!done && String(url).indexOf(${JSON.stringify(pathPart)}) !== -1) {
      done = true;
      window.fetch = real;
      /* The request is never sent at all here, so nothing is left in flight. */
      return Promise.resolve(new Response(${JSON.stringify(body)}, { status: ${status},
        headers: { 'content-type': ${JSON.stringify(contentType)} } }));
    }
    return real(url, opts);
  };
  return 'FAKED'; })()`);

/* The real request goes to the server and its write happens; only the REPLY
   is replaced — which is what a weak signal does to a phone at the barn.
   5.0H.81D: POST only, so the app's own read-back of route-pins stays real. */
const fakeReplyOnce = (pathPart, status, body, contentType) => chrome.eval(`(function(){
  var real = window.fetch;
  var done = false;
  window.fetch = function (url, opts) {
    if (!done && String(url).indexOf(${JSON.stringify(pathPart)}) !== -1 &&
        opts && String(opts.method || 'GET').toUpperCase() === 'POST') {
      done = true;
      window.fetch = real;
      window.__fakeFired = (window.__fakeFired || 0) + 1; /* 5.0H.81D audit: record that the lost reply was really staged. */
      /* READ THE REAL BODY BEFORE REPLACING IT. Abandoning an in-flight
         response is what kills the wrangler dev server (see
         scripts/test-server.mjs), so the fake would take the server down
         instead of testing it. */
      return real(url, opts).then(function (res) {
        return res.text().then(function () {
          return new Response(${JSON.stringify(body)}, { status: ${status},
            headers: { 'content-type': ${JSON.stringify(contentType)} } });
        }, function () {
          return new Response(${JSON.stringify(body)}, { status: ${status},
            headers: { 'content-type': ${JSON.stringify(contentType)} } });
        });
      });
    }
    return real(url, opts);
  };
  /* ARMED, AND SAYS SO (release-e-1): the suite confirms this is the fetch the page will call before it taps. */
  window.fetch.__hsfFakeFor = ${JSON.stringify(pathPart)};
  return 'FAKED'; })()`);

const entry = await openOperator();
ok('the Operator app opens', /ENROLLED|PIN|ALREADY_OPEN/.test(entry), { entry });
ok('the day opens', (await openDay(DATE)) === 'OK');
await armToastLog();

/* 5.0H.81D: the plan's words live in the workspace's #wsPlan (was #planBody). */
const planText = () => chrome.eval(`(function(){ var b=document.getElementById('wsPlan'); return b ? b.textContent.replace(/\\s+/g,' ').trim().slice(0,300) : ''; })()`);

console.log('\n== Cloudflare answers for the Worker with an HTML error page ==');
{
  /* A READ cannot be reconciled — there is nothing to look up — so this is
     where the plain sentence has to appear. */
  await fakeOnce('/api/operator/plan?date', 502,
    '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>',
    'text/html; charset=UTF-8');
  await chrome.eval(`(function(){ var b=document.getElementById('reload'); if(b) b.click(); return !!b; })()`);
  await wait(5000);
  const shown = String(await planText());
  /* 5.0H.81D audit: "Bad JSON" in a toast or anywhere on the page is the same defect as in the plan region. */
  const anywhere = [shown].concat(await toasts(), [String(await chrome.eval(`document.body.innerText`))]).join(' || ');
  ok('the app never says "Bad JSON"', !/Bad JSON/i.test(anywhere), anywhere.slice(0, 400));
  ok('  it says HSF had a problem, with the status', /HSF had a problem answering \(HTTP 502\)/.test(shown), shown);
  ok('  and that anything saved before is kept', /saved before this is kept/.test(shown), shown);
}

console.log('\n== a weak signal cuts the answer off part-way ==');
{
  await fakeOnce('/api/operator/plan?date', 200,
    '{"ok":true,"plan":{"assignments":[', 'application/json; charset=utf-8');
  await chrome.eval(`(function(){ var b=document.getElementById('reload'); if(b) b.click(); return !!b; })()`);
  await wait(5000);
  const shown = String(await planText());
  /* 5.0H.81D audit: the truncated read is held to the same "never Bad JSON" rule, in toasts and the page too. */
  const anywhere = [shown].concat(await toasts(), [String(await chrome.eval(`document.body.innerText`))]).join(' || ');
  ok('the app never says "Bad JSON" for a cut-off body', !/Bad JSON/i.test(anywhere), anywhere.slice(0, 400));
  ok('a truncated body is named as cut off', /cut off before it finished/.test(shown), shown);
  ok('  with the advice to check signal', /Check your signal/.test(shown), shown);
}

console.log('\n== TODAY, REPLAYED ON A ROUTE EDIT: the tap commits, the reply is lost, HSF reconciles ==');
{
  /* The exact shape of 12 September: the write COMMITS and Cloudflare answers
     for the Worker with an HTML error page. The old client called that a
     failure, the owner tapped again, and every tap minted a new key.

     5.0H.81D: SUGGEST ASSIGNMENTS moved to "the plan is read, not requested";
     the Saturday write is now a route edit, so the same invariants are proven
     on a real ↓ tap in REVIEW → EDIT ROUTE.

     HEAVY SOLVES. Each accepted edit plans the whole day before storing it,
     and an abandoned in-flight response is what kills the dev server. The fake
     below always reads the real body first, and the app's same-key resend is
     answered "already in that place" without a second solve. Two edits carry a
     faked reply (one HTML page, one cut-off body) because no screen control
     repeats an absolute edit; the repeat itself is sent straight to the server. */
  const reviewPins = async () => (((await apiSafe('/api/operator/route-pins?date=' + DATE)).data || {}).pins || []);
  const serverOrder = async () => ((((await apiSafe('/api/operator/plan?date=' + DATE)).data || {}).plan || {}).assignments || [])
    .filter((a) => a.driver_id === DRIVER).flatMap((a) => a.stops.map((s) => s.order_id));
  const waitForDomOrder = (want) => waitFor(`JSON.stringify([].slice.call(document.querySelectorAll('.route[data-route=${JSON.stringify(DRIVER)}] .ev--stop')).map(function(r){return r.getAttribute('data-stop');}))===${JSON.stringify(JSON.stringify(want))}`, 30000);

  const openEditing = async () => {
    await chrome.eval(`(function(){ var b=document.getElementById('reload'); if(b) b.click(); return !!b; })()`);
    const planned = await waitFor(`document.querySelector('#wsPlan [data-act="open-review"]')`, 30000);
    if (!planned) return false;
    await chrome.eval(`(function(){ var b=document.querySelector('#wsPlan [data-act="open-review"]'); if(b) b.click(); return !!b; })()`);
    if (!(await waitFor(`document.querySelector('#reviewTools [data-act="edit-route"]')`, 30000))) return false;
    await chrome.eval(`(function(){ var b=document.querySelector('#reviewTools [data-act="edit-route"]'); if(b && b.getAttribute('aria-pressed')!=='true') b.click(); return 1; })()`);
    return waitFor(`document.querySelector('.route[data-route=${JSON.stringify(DRIVER)}] [data-act="stop-down"]')`, 30000);
  };

  ok('the real plan comes back after the faked reads, and REVIEW → EDIT ROUTE opens', await openEditing(), await planText());
  const hsf = await serverOrder();
  ok('HSF planned all three stops on the one driver', hsf.length === 3, hsf);
  ok('  and the screen shows that order', await waitForDomOrder(hsf));

  /* A DEAD SERVER IS NOT A VERDICT ON THE PRODUCT. If wrangler goes down during
     the tap, the app is right to say it cannot tell, and there is nothing to
     read back. The harness's own fragility is handled by the harness: revive it
     and stage the tap once more — but only if the server does not already hold
     the edit, because re-tapping ↓ on a stop that already moved is a DIFFERENT
     absolute edit. A second death, or an edit that landed during a death, is
     reported, never swallowed. */
  /* THE SAME ↓ TWICE IS A DOUBLE TAP TO THE APP (release-e-1). The Operator drops a second tap on the same control
     within 350 ms (operator.js lastOpTap). Both lost-reply edits tap A's ↓, and on a quiet machine the first edit,
     its checks included, finished in under 350 ms, so the second tap was swallowed as a double tap: no request,
     the fault never fired, and the first edit's banner was read as the second's (fails every time on a fast,
     idle run; passes under load). A person's second, deliberate tap comes later than that, so this waits until
     the guard window has passed before tapping the same control again. */
  let lastTapAt = 0;
  const DOUBLE_TAP_MS = 350;
  const tapWithLostReply = async (orderId, notYet, status, body, contentType) => {
    let missed = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0) {
        await openOperator();
        await openDay(DATE);
        await armToastLog();
        if (!(await openEditing())) continue;
        if (!(await notYet())) return { said: '', alive: true, unjudged: true };
      }
      await chrome.eval(`(function(){ window.__toasts = []; return 1; })()`);
      const firedBefore = Number(await chrome.eval(`window.__fakeFired || 0`)); /* 5.0H.81D audit */
      /* THE FAULT IS ARMED BEFORE THE TAP, AND FIRES, OR NOTHING IS JUDGED (release-e-1; gate d619b19e shard 3).
         Under load the second ↓ was judged on the FIRST edit's banner (still on screen, so the wait returned at
         once) before the tap's request had even gone out: "fired": false, then a cascade. Now: the fake is
         confirmed installed on the page's own fetch; the banner already showing is marked old; the request is
         waited for until the fake has really replaced its reply; and only a NEW result banner is read. A fake
         that never fired is a harness miss, never a product verdict: the tap is staged once more (only while
         the server does not already hold the edit), and judge() still requires fired === true. */
      await fakeReplyOnce('/api/operator/route-pins', status, body, contentType);
      const armed = await waitFor(`window.fetch && window.fetch.__hsfFakeFor === '/api/operator/route-pins'`, 5000);
      if (!armed) { console.log('       (the faked reply was not armed on the page — staging the tap again)'); missed = 'FAKE_NOT_ARMED'; continue; }
      missed = null;
      await chrome.eval(`(function(){ [].forEach.call(document.querySelectorAll('#reviewEdit .rvedit'), function (e) { e.setAttribute('data-was', '1'); }); return 1; })()`);
      const sinceLast = Date.now() - lastTapAt;
      if (sinceLast < DOUBLE_TAP_MS + 150) await wait(DOUBLE_TAP_MS + 150 - sinceLast);
      const tapped = await chrome.eval(`(function(){ var b = document.querySelector('.route[data-route=${JSON.stringify(DRIVER)}] [data-act="stop-down"][data-id=${JSON.stringify(orderId)}]'); if (!b || b.disabled) return false; b.click(); return true; })()`);
      lastTapAt = Date.now();
      if (!tapped) return { said: 'NO ↓ CONTROL FOR ' + orderId, alive: true, tapped: false };
      const firedInTime = await waitFor(`(window.__fakeFired || 0) > ${firedBefore}`, 30000);
      if (!firedInTime) {
        console.log('       (the tap\'s request never met the faked reply — staging the tap again)');
        missed = 'FAKE_NEVER_FIRED';
        continue;
      }
      await waitFor(`(function(){ var b = document.querySelector('#reviewEdit .rvedit'); return !!b && !b.hasAttribute('data-was') && /rvedit--(ok|no|unknown)/.test(b.className); })()`, 60000);
      const banner = String(await chrome.eval(`(function(){ var b=document.querySelector('#reviewEdit .rvedit'); return b ? b.textContent.replace(/\\s+/g,' ').trim() : ''; })()`));
      const said = [banner].concat(await toasts()).filter(Boolean).join(' || ');
      const fired = Number(await chrome.eval(`window.__fakeFired || 0`)) > firedBefore; /* 5.0H.81D audit */
      if (await isUp(SERVER_PORT)) return { said, banner, fired, alive: true, tapped: true };
      console.log('       (the dev server went down during the tap — reviving and staging it again)');
      try { await ensureServer(serverState, SERVER_PORT, 'api-contract recovery'); } catch { /* reported below */ }
      await wait(2000);
    }
    /* Twice the fault never took: a harness miss, reported as one; judge() fails it, never passes it. */
    if (missed) return { said: '', alive: true, unjudged: true, fired: false, harness: missed };
    return { said: '', alive: false };
  };

  /* WHAT IT SAYS AND WHAT IS IN THE DATABASE ARE THE SAME SENTENCE.

     HSF has three answers here, not two. It saved and checked; it could not
     save; or it COULD NOT TELL — "NOT SURE IT SAVED", which is honest, safe, and
     not a claim that anything landed. That sentence contains the word "SAVED",
     so a bare /SAVED/ match would read it as success and let an empty database
     pass. A claim is only a claim when nothing is unsure. */
  const judge = async (label, out, moved, before, expected) => {
    ok(label + ': the server answered the tap, so there is something to judge', out.alive,
       { note: 'wrangler died twice during one edit — harness, not product' });
    ok(label + ': the ↓ control was there to tap', out.tapped !== false, out.said);
    ok(label + ': the words could be judged (the edit did not land during a server death)', !out.unjudged, out);
    console.log('       said: ' + out.said);
    /* 5.0H.81D audit: without these, an ordinary COMMITTED edit (fake never fired, or reply read normally) passed every check below. */
    ok(label + ': the faked reply really replaced the server\'s answer', out.fired === true, out);
    ok(label + ': and the banner says HSF checked because the reply was lost', /reply was lost/i.test(out.banner || ''), out.banner);
    ok(label + ': never "Bad JSON", never "NOT SAVED", never raw HTML',
       !/Bad JSON|NOT SAVED|DOCTYPE|Unexpected token/i.test(out.said), out.said);
    const unsure = /NOT SURE IT SAVED|could not tell/i.test(out.said);
    const claimsSaved = !unsure && /SAVED|MIN\b|NO REAL CHANGE/.test(out.said);
    const pins = await reviewPins();
    const mine = pins.find((p) => p.order_id === moved && p.kind === 'SEQUENCE' && p.target_driver_id === DRIVER);
    const landed = !!mine && Number(mine.seq_rank) === expected.indexOf(moved);
    const after = await serverOrder();
    ok(label + ': it says the move is saved, having checked', claimsSaved, out.said);
    ok(label + ': which is true: the SEQUENCE decision for that driver is on the server', landed, { pins });
    ok(label + ': and the plan order changed exactly once',
       JSON.stringify(after) === JSON.stringify(expected), { before, after, expected });
    ok(label + ': it never claims saved with nothing on the server', claimsSaved === landed,
       { says: out.said, landed });
    ok(label + ': "NOT SURE IT SAVED" only when nothing landed',
       !unsure || (!landed && JSON.stringify(after) === JSON.stringify(before)), { says: out.said, landed, after });
    ok(label + ': and the screen shows the server\'s order', await waitForDomOrder(after));
    return after;
  };

  const [A, B, C] = hsf;
  const one = [B, A, C];
  const first = await tapWithLostReply(A, async () => JSON.stringify(await serverOrder()) === JSON.stringify(hsf), 502,
    '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>',
    'text/html; charset=UTF-8');
  const afterOne = await judge('HTML 502 on ↓', first, A, hsf, one);

  /* THE OTHER SHAPE OF A LOST REPLY: a body cut off part-way, on a second edit. */
  const two = [B, C, A];
  const second = await tapWithLostReply(A, async () => JSON.stringify(await serverOrder()) === JSON.stringify(afterOne), 200,
    '{"ok":true,"applied":true,"change":{"head', 'application/json; charset=utf-8');
  await judge('cut-off body on a second ↓', second, A, afterOne, two);

  /* AND DOING IT AGAIN DOES NOT STACK UP. The same absolute edit — that stop,
     after that stop, on that driver, with the key the app derives for it — is
     answered as already done, and the decisions are exactly what they were. */
  const rowsBefore = await reviewPins();
  const norm = (rows) => JSON.stringify(rows.map((r) => [r.order_id, r.kind, r.target_driver_id || null,
    r.seq_rank === undefined ? null : r.seq_rank]).sort());
  const again = await apiSafe('/api/operator/route-pins', 4, { body: {
    date: DATE, action: 'MOVE', order_id: A, driver_id: DRIVER, after_order_id: C,
    write_key: 'dec_' + DATE + '_MOVE_' + A + '_' + DRIVER + '_' + C } });
  ok('the same absolute edit again is answered as already done',
     again.status === 200 && again.data && again.data.already === true, { status: again.status, data: again.data });
  const rowsAfter = await reviewPins();
  ok('  and it writes no new decision rows', norm(rowsAfter) === norm(rowsBefore),
     { before: rowsBefore.length, after: rowsAfter.length });
  ok('  with one live decision per delivery, no duplicates',
     rowsAfter.length > 0 && new Set(rowsAfter.map((r) => r.order_id)).size === rowsAfter.length, rowsAfter);
  ok('  and the order is still the one edit put there', JSON.stringify(await serverOrder()) === JSON.stringify(two));

  /* 5.0H.81D: "no customer is placed twice" was read off the assignment board, which only holds a driver
     once a day is committed; the one plan is where a placement lives now. */
  const env = (await apiSafe('/api/operator/plan?date=' + DATE)).data || {};
  const placed = ((env.plan && env.plan.assignments) || []).flatMap((a) => a.stops.map((s) => s.order_id));
  ok('  and no customer is placed twice', placed.length === ORDERS.length && new Set(placed).size === placed.length,
     { placed });

  /* AND THE DAY CAN STILL BE SENT — the stale-approval loop is what kept a
     driver routeless all morning. */
  ok('  the plan still offers a token to approve with',
     !!(env.server_plan_token && env.plan_id), Object.keys(env));
  /* 5.0H.81D audit: a token existing is not the day being sendable — approve it the way approveAll() does, from a fresh read. */
  const fresh = (await apiSafe('/api/operator/plan?date=' + DATE)).data || {};
  const sent = await apiSafe('/api/operator/plan', 4, { body: {
    date: DATE, action: 'APPROVE_ALL', plan_id: fresh.plan_id, input_hash: fresh.input_hash,
    plan_fingerprint: fresh.plan_fingerprint, server_plan_token: fresh.server_plan_token,
    source: fresh.source || 'OPTIMIZER', idempotency_key: 'contract_ap_' + stamp,
    assignments: ((fresh.plan && fresh.plan.assignments) || []).map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })),
    objective: fresh.plan && fresh.plan.objective, engine: fresh.plan && fresh.plan.engine, notes: fresh.plan && fresh.plan.notes } });
  ok('  and the day really can be sent after the lost replies', sent.status === 200,
     { status: sent.status, error: sent.data && sent.data.error });
  ok('  and the server then reads the day as approved',
     ((await apiSafe('/api/operator/plan?date=' + DATE)).data || {}).day_approved === true);
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
