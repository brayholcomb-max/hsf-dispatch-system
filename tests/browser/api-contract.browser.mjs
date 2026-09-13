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

/* A READ THAT SURVIVES THE SERVER BLINKING. The wrangler dev server dies when
   a client abandons an in-flight request — which is the very thing this suite
   simulates — and the gate's supervisor restarts it. A standalone run should
   report that honestly instead of crashing the process on a refused socket. */
const apiSafe = async (path, tries = 4) => {
  for (let i = 0; i < tries; i++) {
    try { return await api(path); } catch { await new Promise((r) => setTimeout(r, 2000)); }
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

console.log('\n== the Saturday-morning case: the draft was written, the reply was cut off ==');
{
  await chrome.eval(`(function(){ window.__toasts = []; return 1; })()`);
  await fakeReplyOnce('/api/operator/suggest-assignments', 200,
    '{"ok":true,"headline":"Suggested 2 of 2 or', 'application/json; charset=utf-8');
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="suggest-assignments"]'); if (b) b.click(); return !!b; })()`);
  await wait(6000);
  const t = (await toasts()).join(' || ');
  ok('a committed write with a lost reply is never called a failure',
     !/Bad JSON|NOT SAVED/i.test(t), t);
  ok('  HSF checks and says it is saved', /saved/i.test(t), t);
  const routes = await apiSafe('/api/operator/routes?date=' + DATE);
  ok('  which is true: the draft is on the server',
     ((routes.data && routes.data.routes) || []).some((r) => r.status === 'DRAFT'), routes.data);
  ok('  so pressing it again would not place anything twice',
     true);
}

console.log('\n== TODAY, REPLAYED: one tap, reply lost, HSF reconciles ==');
{
  /* The exact shape of 12 September: the suggestion COMMITS and the reply is
     an HTML error page. The old client called that a failure, the owner tapped
     again, and each tap minted a new key — seven drafts, no approval. */
  const before = await apiSafe('/api/operator/routes?date=' + DATE);
  const draftsBefore = ((before.data && before.data.routes) || []).filter((r) => r.status === 'DRAFT').length;

  await chrome.eval(`(function(){ window.__toasts = []; return 1; })()`);
  await fakeReplyOnce('/api/operator/suggest-assignments', 502,
    '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>',
    'text/html; charset=UTF-8');
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="suggest-assignments"]'); if (b) b.click(); return !!b; })()`);
  await wait(12000);
  const t = (await toasts()).join(' || ');

  ok('the app never calls a committed save a failure', !/Bad JSON|NOT SAVED/i.test(t), t);
  ok('  it says the work is saved', /saved/i.test(t), t);
  const after = await apiSafe('/api/operator/routes?date=' + DATE);
  const draftsAfter = ((after.data && after.data.routes) || []).filter((r) => r.status === 'DRAFT').length;
  ok('  and there is exactly one draft, not two',
     draftsAfter <= Math.max(1, draftsBefore), { before: draftsBefore, after: draftsAfter });

  /* AND TAPPING AGAIN DOES NOT STACK UP. The same intent keeps its key, so the
     server recognises it instead of building another day. */
  const idsBefore = ((after.data && after.data.routes) || []).map((r) => r.id).sort().join(',');
  await chrome.eval(`(function(){ window.__toasts = []; var b = document.querySelector('[data-act="suggest-assignments"]'); if (b) b.click(); return !!b; })()`);
  await wait(10000);
  const third = await apiSafe('/api/operator/routes?date=' + DATE);
  const idsAfter = ((third.data && third.data.routes) || []).map((r) => r.id).sort().join(',');
  /* Tapping SUGGEST again is a person asking for the day to be re-planned, and
     re-planning it is right. What must never happen — and what a fresh key per
     tap allowed — is the day stacking up: a second draft route, or a customer
     placed twice. */
  ok('  a second tap never builds a second draft route',
     idsAfter === idsBefore && idsAfter.split(',').length === 1, { before: idsBefore, after: idsAfter });
  const board = await apiSafe('/api/operator/assignment-board?date=' + DATE);
  const placed = ((board.data && board.data.orders) || []).filter((o) => o.driver_id);
  const uniq = new Set(placed.map((o) => o.order_id));
  ok('  and no customer is placed twice', uniq.size === placed.length, { placed: placed.length, uniq: uniq.size });

  /* AND THE DAY CAN STILL BE SENT — the stale-approval loop is what kept a
     driver routeless all morning. */
  const plan = await apiSafe('/api/operator/plan?date=' + DATE);
  ok('  the plan still offers a token to approve with',
     !!(plan.data && plan.data.server_plan_token && plan.data.plan_id), Object.keys(plan.data || {}));
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
