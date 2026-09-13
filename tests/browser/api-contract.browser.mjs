/* NOT EVERY ANSWER IS DATA (5.0H.80H)
 *
 * On a Saturday morning at the barn the Operator app said "Bad JSON from
 * server" after SUGGEST ASSIGNMENTS had already written the draft. The owner
 * read that as the suggestion having failed and pressed it three times. Two
 * things hand a browser a body that is not JSON: Cloudflare answering for a
 * Worker (an HTML error page) and a weak-signal phone whose body was cut off.
 * This proves the app now tells those apart, in words, and that a refresh
 * failing AFTER a successful write never reads as the write failing.
 *
 *     node tests/browser/api-contract.browser.mjs */

import { Chrome } from './_chrome.mjs';
import { ensureServer, isUp } from '../../scripts/test-server.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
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
const apiSafe = async (path, tries = 4) => {
  for (let i = 0; i < tries; i++) {
    try { return await api(path); } catch {
      try {
        if (!(await isUp(8788))) await ensureServer(serverState, 8788, 'api-contract recovery');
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
const RUN_BLOCK = (((stamp % 100000) * 5197) % 4000);
const DATE = new Date(stamp + 86400000 * (1700 + 16 * RUN_BLOCK)).toISOString().slice(0, 10);
let phoneSeq = 0;
const phone = () => '(555) 7' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;

const drv = await api('/api/operator/drivers', { body: {
  display_name: 'ZZ Contract ' + stamp, phone: phone(), training_status: 'READY', driver_tier: 1,
  /* The suggestion endpoint only plans with a driver who has a connected phone. */
  issue_device: true } });
const DRIVER = drv.data && drv.data.driver_id;
await api('/api/operator/trucks', { body: { driver_id: DRIVER,
  truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
  capacity_evidence: 'OBSERVED', capacity_juniors: 4, evidence_note: 'Contract fixture.' } });
/* The suggestion endpoint counts a driver available only with a start and an
   end, unlike the plan screen. Both are given so the draft is really written. */
await api('/api/operator/availability', { body: { date: DATE, driver_id: DRIVER, response: 'YES',
  requested_start: '08:00', estimated_end: '17:00' } });
for (const label of ['East', 'West']) {
  await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'contract-' + stamp + '-' + label,
    customer_name: 'ZZ Contract ' + label + ' ' + stamp, phone: phone(),
    address: label + ' Contract Way, Cumming', service: 'STACKED',
    requested_date: DATE, planned_date: DATE, source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
}
ok('a two-stop day was set up', !!DRIVER, { DRIVER });

const chrome = await Chrome.launch('tests/browser/artifacts');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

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
   is replaced — which is what a weak signal does to a phone at the barn. */
const fakeReplyOnce = (pathPart, status, body, contentType) => chrome.eval(`(function(){
  var real = window.fetch;
  var done = false;
  window.fetch = function (url, opts) {
    if (!done && String(url).indexOf(${JSON.stringify(pathPart)}) !== -1) {
      done = true;
      window.fetch = real;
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
  return 'FAKED'; })()`);

const entry = await openOperator();
ok('the Operator app opens', /ENROLLED|PIN|ALREADY_OPEN/.test(entry), { entry });
ok('the day opens', (await openDay(DATE)) === 'OK');
await armToastLog();

const planText = () => chrome.eval(`(function(){ var b=document.getElementById('planBody'); return b ? b.textContent.replace(/\\s+/g,' ').trim().slice(0,300) : ''; })()`);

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
  ok('the app never says "Bad JSON"', !/Bad JSON/i.test(shown), shown);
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
  ok('a truncated body is named as cut off', /cut off before it finished/.test(shown), shown);
  ok('  with the advice to check signal', /Check your signal/.test(shown), shown);
}

console.log('\n== TODAY, REPLAYED: the tap commits, the reply is lost, HSF reconciles ==');
{
  /* The exact shape of 12 September: SUGGEST COMMITS and Cloudflare answers
     for the Worker with an HTML error page. The old client called that a
     failure, the owner tapped again, and every tap minted a new key — seven
     drafts, no approval, and a driver with no route all morning.

     ONE HEAVY SUGGEST, DELIBERATELY. Solving a day is the most expensive thing
     this app asks of the dev server, and an in-flight request whose response is
     abandoned is what kills it (scripts/test-server.mjs). This suite used to
     stage the same reconcile twice, once behind a truncated body and once
     behind an HTML page; the mutation path cannot tell those apart — both are
     simply "not data" — so the second run proved nothing the first had not and
     cost the round its server. The truncated class is still proven on the write
     path below, on the second tap, which the server answers from the spent key
     without solving anything. */
  const before = await apiSafe('/api/operator/routes?date=' + DATE);
  const draftsBefore = ((before.data && before.data.routes) || [])
    .filter((r) => r.status === 'DRAFT').length;

  /* A DEAD SERVER IS NOT A VERDICT ON THE PRODUCT. If wrangler goes down during
     the tap, the app is right to say it cannot tell, and there is nothing to
     read back. The harness's own fragility is handled by the harness: revive it
     and stage the tap once more. A second death is reported, never swallowed. */
  const tapWithLostReply = async (status, body, contentType, waitMs) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      await chrome.eval(`(function(){ window.__toasts = []; return 1; })()`);
      await fakeReplyOnce('/api/operator/suggest-assignments', status, body, contentType);
      await chrome.eval(`(function(){ var b = document.querySelector('[data-act="suggest-assignments"]'); if (b) b.click(); return !!b; })()`);
      await wait(waitMs);
      const said = (await toasts()).join(' || ');
      if (await isUp(8788)) return { said, alive: true };
      console.log('       (the dev server went down during the tap — reviving and staging it again)');
      try { await ensureServer(serverState, 8788, 'api-contract recovery'); } catch { /* reported below */ }
      await wait(2000);
    }
    return { said: '', alive: false };
  };

  const first = await tapWithLostReply(502,
    '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>',
    'text/html; charset=UTF-8', 12000);
  ok('the server answered the tap, so there is something to judge', first.alive,
     { note: 'wrangler died twice during one SUGGEST — harness, not product' });
  console.log('       toasts: ' + first.said);

  const after = await apiSafe('/api/operator/routes?date=' + DATE);
  const drafts = ((after.data && after.data.routes) || []).filter((r) => r.status === 'DRAFT');

  ok('the app never calls a committed save a failure',
     !/Bad JSON|NOT SAVED/i.test(first.said), first.said);

  /* WHAT IT SAYS AND WHAT IS IN THE DATABASE ARE THE SAME SENTENCE.

     HSF has three answers here, not two. It saved and checked; it could not
     save; or it COULD NOT TELL — "HSF could not tell whether the plan saved",
     which is honest, safe, and not a claim that anything landed. That sentence
     contains the word "saved", so a /saved/i match read it as success and let
     an empty database pass. A claim is only a claim when nothing is unsure. */
  const unsure = /could not tell/i.test(first.said);
  const claimsSaved = /saved\./i.test(first.said) && !unsure;
  ok('  it says the plan is saved, having checked', claimsSaved, first.said);
  ok('  which is true: the draft is on the server', drafts.length === 1,
     { drafts: drafts.length, before: draftsBefore });
  ok('  and it never claims saved with nothing on the server',
     claimsSaved === (drafts.length > 0), { says: first.said, drafts: drafts.length });

  /* AND TAPPING AGAIN DOES NOT STACK UP. The same intent keeps its key, so the
     server recognises it instead of building another day. This tap is answered
     from the spent key without a solve, which is what makes it cheap enough to
     also carry the other shape of a lost reply: a body cut off part-way. */
  const idsBefore = drafts.map((r) => r.id).sort().join(',');
  const second = await tapWithLostReply(200,
    '{"ok":true,"suggested":false,"already_sugg', 'application/json; charset=utf-8', 10000);
  ok('a second tap is answered too', second.alive, { said: second.said });
  ok('  and a cut-off reply is not called a failure either',
     !/Bad JSON|NOT SAVED/i.test(second.said), second.said);

  const third = await apiSafe('/api/operator/routes?date=' + DATE);
  const idsAfter = ((third.data && third.data.routes) || [])
    .filter((r) => r.status === 'DRAFT').map((r) => r.id).sort().join(',');
  /* Tapping SUGGEST again is a person asking for the day to be re-planned, and
     re-planning it is right. What must never happen — and what a fresh key per
     tap allowed — is the day stacking up: a second draft route, or a customer
     placed twice. */
  ok('  a second tap never builds a second draft route',
     idsAfter === idsBefore && idsAfter.length > 0, { before: idsBefore, after: idsAfter });
  const board = await apiSafe('/api/operator/assignment-board?date=' + DATE);
  const placed = ((board.data && board.data.orders) || []).filter((o) => o.driver_id);
  const uniq = new Set(placed.map((o) => o.order_id));
  ok('  and no customer is placed twice', uniq.size === placed.length,
     { placed: placed.length, uniq: uniq.size });

  /* AND THE DAY CAN STILL BE SENT — the stale-approval loop is what kept a
     driver routeless all morning. */
  const plan = await apiSafe('/api/operator/plan?date=' + DATE);
  ok('  the plan still offers a token to approve with',
     !!(plan.data && plan.data.server_plan_token && plan.data.plan_id), Object.keys(plan.data || {}));
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
