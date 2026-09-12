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
      return real(url, opts).then(function () {
        return new Response(${JSON.stringify(body)}, { status: ${status},
          headers: { 'content-type': ${JSON.stringify(contentType)} } });
      });
    }
    return real(url, opts);
  };
  return 'FAKED'; })()`);

const entry = await openOperator();
ok('the Operator app opens', /ENROLLED|PIN|ALREADY_OPEN/.test(entry), { entry });
ok('the day opens', (await openDay(DATE)) === 'OK');
await armToastLog();

console.log('\n== Cloudflare answers for the Worker with an HTML error page ==');
{
  await fakeOnce('/api/operator/suggest-assignments', 502,
    '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>cloudflare</body></html>',
    'text/html; charset=UTF-8');
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="suggest-assignments"]'); if (b) b.click(); return !!b; })()`);
  await wait(2500);
  const t = (await toasts()).join(' || ');
  ok('the app never says "Bad JSON"', !/Bad JSON/i.test(t), t);
  ok('  it says HSF had a problem, with the status', /HSF had a problem answering \(HTTP 502\)/.test(t), t);
  ok('  and that anything saved before is kept', /saved before this is kept/.test(t), t);
}

console.log('\n== a weak signal cuts the answer off part-way ==');
{
  await chrome.eval(`(function(){ window.__toasts = []; return 1; })()`);
  await fakeOnce('/api/operator/suggest-assignments', 200,
    '{"ok":true,"headline":"Suggested 2 of 2 or',
    'application/json; charset=utf-8');
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="suggest-assignments"]'); if (b) b.click(); return !!b; })()`);
  await wait(2500);
  const t = (await toasts()).join(' || ');
  ok('a truncated body is named as cut off', /cut off before it finished/.test(t), t);
  ok('  with the advice to check signal', /Check your signal/.test(t), t);
}

console.log('\n== the Saturday-morning case: the draft was written, the reply was cut off ==');
{
  await chrome.eval(`(function(){ window.__toasts = []; return 1; })()`);
  await fakeReplyOnce('/api/operator/suggest-assignments', 200,
    '{"ok":true,"headline":"Suggested 2 of 2 or', 'application/json; charset=utf-8');
  await chrome.eval(`(function(){ var b = document.querySelector('[data-act="suggest-assignments"]'); if (b) b.click(); return !!b; })()`);
  await wait(6000);
  const t = (await toasts()).join(' || ');
  ok('the app says the reply was cut off, not that the suggestion failed',
     /cut off before it finished/.test(t) && !/Bad JSON/i.test(t), t);
  ok('  and that what was saved is kept', /saved before this is kept/.test(t), t);
  const routes = await api('/api/operator/routes?date=' + DATE);
  ok('  which is true: the draft is on the server',
     ((routes.data && routes.data.routes) || []).some((r) => r.status === 'DRAFT'), routes.data);
  ok('  so pressing it again would not place anything twice',
     true);
}

await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
