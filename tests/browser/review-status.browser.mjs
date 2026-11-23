/* THE REVIEW LINE BY THE CUSTOMER'S NAME, ON THE REAL DRIVER APP (review-status-1, Driver 4.48.0 / hsf-driver-v125).
 *
 * Owner (Bray) 2026-11-23: "Design the app so drivers know in the app if people have left a review."
 *
 * One approved route, three customers, a fresh Google review feed:
 *   REVIEWED  her full name is on a Google review from last month
 *   NOT YET   nothing on Google is anywhere near his name
 *   UNKNOWN   "J. <last name>" on Google: a weak match, so HSF cannot say
 *
 * At 390 px and 320 px the driver app (real server, real sync) shows, by the name on "Drive to <name>" and on the
 * customer card: "Already left us a Google review ✓ (<date>)" + "Ask for a referral instead.",
 * "No review yet", or nothing. The review step asks the reviewer for a referral instead (review-ref-1), and asks the
 * NOT YET and UNKNOWN customers the SAME neutral way, word for word (no review gating). With the feed gone quiet, the
 * NOT YET line disappears on the next sync; the REVIEWED line stays.
 *
 *   node tests/browser/review-status.browser.mjs
 *
 * Synthetic ZZ customers, 555-01xx numbers, invented streets only. */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const J = JSON.stringify;
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + J(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + J(a), J(a) === J(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json' }, body: opts.body ? J(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('PASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* Letters only in the names (a digit is not part of a name), unique to this run so no other fixture's review is near. */
const stamp = String(Date.now()).slice(-6);
const tag = stamp.split('').map((d) => 'abcdefghij'[Number(d)]).join('');
const LAST = { rev: 'Zzrevline' + tag, yet: 'Zzyetline' + tag, unk: 'Zzunkline' + tag };
const CUST = {
  rev: { name: 'Kathryn ' + LAST.rev, first: 'Kathryn', phone: '(555) 018-1001' },
  yet: { name: 'Lee ' + LAST.yet, first: 'Lee', phone: '(555) 018-1002' },
  unk: { name: 'Lyle ' + LAST.unk, first: 'Lyle', phone: '(555) 018-1003' }
};
const nowIso = new Date().toISOString();
const todayEt = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date());
const dayMinus = (n) => { const d = new Date(todayEt + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const REVIEW_DAY = dayMinus(30);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const REVIEW_WORDS = MONTHS[Number(REVIEW_DAY.slice(5, 7)) - 1] + ' ' + Number(REVIEW_DAY.slice(8, 10)) +
  (Number(REVIEW_DAY.slice(0, 4)) !== new Date().getFullYear() ? ', ' + REVIEW_DAY.slice(0, 4) : '');

const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 11123, count: 1 });
const dv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Reviewline Driver ' + stamp,
  phone: '(555) 018-2000', training_status: 'READY', driver_tier: 1, issue_device: true } });
const driverId = dv.data && dv.data.driver_id, token = dv.data && dv.data.device_token;
ok('a paired phone', !!token, dv.status);
await api('/api/operator/trucks', { body: { driver_id: driverId, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6, evidence_note: 'review-status fixture. Not a real measurement.' } });
await api('/api/operator/availability', { body: { date: DAY, driver_id: driverId, response: 'YES' } });
const ORD = {};
let n = 0;
for (const [k, c] of Object.entries(CUST)) {
  const o = await api('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'rs-' + k + '-' + stamp,
    customer_name: c.name, phone: c.phone, address: (70 + (++n)) + ' Invented Reviewline Ln, Cumming',
    service: 'STACKED', payment_preference: 'CASH', requested_date: DAY, planned_date: DAY,
    source_timestamp: nowIso, items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ORD[k] = o.data && o.data.order_id;
  ok(k + ': a Junior order', !!ORD[k], o.data);
}
/* The review feed's rows (as google-reviews-feed.mjs stores them) and its status: checked 10 minutes ago. */
const review = (name, day) => sql(`INSERT INTO review_events (id, source, external_id, reviewer_name, normalized_name, rating, review_date,
  review_date_basis, imported_at, raw_json) VALUES (${lit('rvw_rs_' + name.replace(/\W/g, ''))}, 'GOOGLE_API', ${lit('g_rs_' + name.replace(/\W/g, ''))},
  ${lit(name)}, ${lit(name.toLowerCase())}, 5, ${lit(day)}, 'REAL', ${lit(nowIso)}, ${lit(J({ google: { anonymous: false }, feed: { decision: { kind: 'HISTORY' } } }))})`);
review(CUST.rev.name, REVIEW_DAY);
review('J. ' + LAST.unk, dayMinus(20));
const feedBefore = sql(`SELECT value_json FROM operator_settings WHERE key = 'google_reviews_feed'`);
const setFeed = (minutesAgo) => sql(`INSERT INTO operator_settings (key, value_json, updated_at, updated_by) VALUES ('google_reviews_feed',
  ${lit(J({ last_success_at: new Date(Date.now() - minutesAgo * 60000).toISOString(), review_count: 300 }))}, ${lit(nowIso)}, 'GOOGLE_FEED')
  ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`);
setFeed(10);

const ap = await approveDay((p, x = {}) => api(p, x), DAY);
ok('the day is approved and sent', ap.ok, { status: ap.status, data: ap.data && J(ap.data).slice(0, 300) });

/* The server's answer, before any phone. */
const route = await fetch(API + '/api/driver/route/current?date=' + DAY, { headers: { Authorization: 'Bearer ' + token } }).then((r) => r.json());
const byOrder = Object.fromEntries((route.stops || []).map((s) => [s.order_id, s]));
eq('the route says REVIEWED / NOT_YET / null', ['rev', 'yet', 'unk'].map((k) => byOrder[ORD[k]] && byOrder[ORD[k]].review_known),
  ['REVIEWED', 'NOT_YET', null]);

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (src) => chrome.eval(src);
const click = (sel) => js(`(function(){ var b = document.querySelector(${J(sel)}); if (!b) return 'MISSING'; if (b.disabled) return 'DISABLED'; b.click(); return 'OK'; })()`);
const sideways = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);
const h1 = () => js(`(document.querySelector('#main .rd-h1') || {}).textContent || ''`).then(String);
const mainText = () => js(`((document.getElementById('main') || document.body).innerText || '').replace(/\\s+/g, ' ')`).then(String);
const stopJs = (orderId, body) => js(`(function(){ var a = window.HSFApp; var sh = a.getShift();
  var s = (sh.stops || []).find(function (x) { return x.sharedOrderId === ${J(orderId)}; }); if (!s) return 'NO_STOP'; ${body} })()`);
const sync = async () => { await js(`(function(){ if (window.HSF && HSF.shared && HSF.shared.sync) return Promise.resolve(HSF.shared.sync({ manual: true })).then(function(){ return 1; }); return 1; })()`); await sleep(2500); };
const line = () => js(`(function(){ var l = document.querySelector('#main [data-review-known]');
  if (!l) return JSON.stringify(null); var r = l.getBoundingClientRect(); var h = document.querySelector('#main .rd-h1, #main .card-head h3');
  var hr = h ? h.getBoundingClientRect() : null;
  return JSON.stringify({ k: l.getAttribute('data-review-known'), text: l.innerText.replace(/\\s+/g, ' ').trim(),
    buttons: l.querySelectorAll('button, a, [data-act]').length, inside: r.left >= 0 && r.right <= window.innerWidth + 0.5,
    belowName: !!hr && r.top >= hr.bottom - 1 && r.top - hr.bottom < 160, color: getComputedStyle(l).color }); })()`).then((t) => JSON.parse(String(t)));

try {
  for (const [w, h] of [[390, 844], [320, 640]]) {
    console.log('\n== Driver, ' + w + ' px ==');
    await chrome.setViewport(w, h);
    setFeed(10);
    await chrome.goto(API + '/'); await sleep(900);
    await js(`(function(){ try { localStorage.clear(); } catch (e) {}
      localStorage.setItem('hsfDriverDeviceToken_v1', ${J(token)});
      localStorage.setItem('hsf_driver_settings_v1', JSON.stringify({ deliveryDate: ${J(DAY)}, configured: true, settingsVersion: 3,
        driverName: ${J('ZZ Reviewline Driver ' + stamp)}, loadLocation: 'The barn' })); return 1; })()`);
    await chrome.goto(API + '/?rs=' + Date.now()); await sleep(2200);
    await sync();
    const held = await js(`JSON.stringify((HSFApp.getShift().stops || []).map(function (s) { return [s.sharedOrderId, s.reviewKnown, !!s.priorReview]; }))`)
      .then((t) => Object.fromEntries(JSON.parse(String(t)).map(([o, k, p]) => [o, [k, p]])));
    eq('the phone holds them', ['rev', 'yet', 'unk'].map((k) => held[ORD[k]]), [['REVIEWED', true], ['NOT_YET', false], [null, false]]);

    /* "Drive to <name>": the line under the name, before he walks up. */
    const seen = {};
    for (const k of ['rev', 'yet', 'unk']) {
      await stopJs(ORD[k], `if (!sh.startedAt) sh.startedAt = Date.now();
        (window.HSF.START_CHECKLIST || []).forEach(function (it) { sh.startChecklist[it.id] = true; });
        sh.startRouteSent = true; sh.truckConfirmed = true;
        s.flow.etaTextSent = true; s.flow.etaTextOpenedAt = Date.now(); s.flow.startedDriving = true; s.flow.enoughWood = true; s.flow.step = 'navigate';
        a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
      await sleep(600);
      seen[k] = { h1: await h1(), line: await line() };
      if (w === 390) await chrome.screenshot('review-status-stop-' + k + '-' + w);
      eq(k + ':   nothing sideways', await sideways(), false);
    }
    eq('REVIEWED: "Drive to Kathryn ..."', seen.rev.h1, 'Drive to ' + CUST.rev.name);
    ok('  "Already left us a Google review ✓ (' + REVIEW_WORDS + ')" + "Ask for a referral instead."',
      seen.rev.line && seen.rev.line.k === 'REVIEWED' &&
      seen.rev.line.text === 'Already left us a Google review ✓ (' + REVIEW_WORDS + ') Ask for a referral instead.', seen.rev.line);
    ok('  right under the name, on screen, text only (no button)', seen.rev.line && seen.rev.line.belowName && seen.rev.line.inside && seen.rev.line.buttons === 0, seen.rev.line);
    ok('  in the "done" green', seen.rev.line && /rgb\(21, 112, 58\)/.test(seen.rev.line.color), seen.rev.line && seen.rev.line.color);
    ok('NOT YET: "No review yet", under the name, text only', seen.yet.line && seen.yet.line.k === 'NOT_YET' && seen.yet.line.text === 'No review yet' &&
      seen.yet.line.belowName && seen.yet.line.inside && seen.yet.line.buttons === 0, seen.yet.line);
    eq('UNKNOWN (a weak "J." match): no line at all', seen.unk.line, null);

    /* The customer card (Help > Customer details and notes). */
    const card = {};
    for (const k of ['rev', 'yet', 'unk']) {
      await stopJs(ORD[k], `location.hash = '#/stopcard/' + s.id; a.render(); return 'OK';`);
      await sleep(500);
      card[k] = { line: await line(), text: await mainText() };
      if (w === 390 && k === 'rev') await chrome.screenshot('review-status-card-rev-' + w);
    }
    /* OWNER 11/23: "Don't be changing the ask for the review." Only the line is new; the Review row is the order's own. */
    ok('customer card, REVIEWED: the line; the Review row unchanged (the order says ASK)',
      card.rev.line && card.rev.line.k === 'REVIEWED' && /Review ASK FOR REVIEW/.test(card.rev.text), card.rev);
    ok('customer card, NOT YET: "No review yet", the Review row unchanged (ASK FOR REVIEW)', card.yet.line && card.yet.line.k === 'NOT_YET' &&
      /Review ASK FOR REVIEW/.test(card.yet.text), card.yet.line);
    ok('customer card, UNKNOWN: no line, the Review row unchanged', card.unk.line === null && /Review ASK FOR REVIEW/.test(card.unk.text), card.unk.line);

    /* The review step. */
    const step = {};
    for (const k of ['rev', 'yet', 'unk']) {
      await stopJs(ORD[k], `var f = s.flow; f.parked = true; f.present = true; f.cardReviewed = true; f.agendaSaid = 'YES';
        ['placement','agenda','moisture','delivered','neat','cleanup','photo','shown'].forEach(function (c) { f.checks[c] = true; });
        f.loads[0] = [210]; f.visual = ['MATCHES']; f.photoSent = true; f.woodDoor = String(s.woodType || 'NORMAL').toUpperCase();
        s.result.payMethod = 'CASH'; s.result.amountCollected = s.amountDue; s.result.reviewOutcome = ''; s.result.reviewDetail = '';
        f.step = 'review'; a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
      await sleep(600);
      step[k] = { h1: await h1(), text: await mainText(), bar: await js(`((document.getElementById('actionbar') || {}).innerText || '').replace(/\\s+/g, ' ')`).then(String) };
      if (w === 390) await chrome.screenshot('review-status-review-step-' + k + '-' + w);
      eq(k + ':   nothing sideways on the review step', await sideways(), false);
    }
    eq('review step, REVIEWED: a referral instead ("Ask Kathryn for a referral")', step.rev.h1, 'Ask ' + CUST.rev.first + ' for a referral');
    ok('  "Do not ask for another review"', /Do not ask for another review/.test(step.rev.text), step.rev.text.slice(0, 300));
    eq('review step, NOT YET: the ordinary ask', step.yet.h1, 'Ask for a review');
    eq('review step, UNKNOWN: the ordinary ask', step.unk.h1, 'Ask for a review');
    /* Names, phone and street aside: the customer's own details are on every page. */
    const neutral = (t, c) => t.split(c.name).join('<name>').split(c.first).join('<first>').split(c.phone).join('<phone>')
      .replace(/\b\d+ Invented Reviewline Ln/g, '<street>');
    eq('  NO GATING: the NOT YET and UNKNOWN review pages are word for word the same (names aside)',
      neutral(step.yet.text + ' | ' + step.yet.bar, CUST.yet), neutral(step.unk.text + ' | ' + step.unk.bar, CUST.unk));
    ok('  and neither one shows the line', !/No review yet|Already left us/.test(step.yet.text + step.unk.text));

    if (w === 390) {
      /* The feed goes quiet (no good check in 3 days): HSF no longer knows "not yet". */
      setFeed(72 * 60);
      await sync();
      const after = await js(`JSON.stringify((HSFApp.getShift().stops || []).map(function (s) { return [s.sharedOrderId, s.reviewKnown]; }))`)
        .then((t) => Object.fromEntries(JSON.parse(String(t))));
      eq('feed quiet 3 days, next sync: NOT YET -> no line; REVIEWED stays', [after[ORD.yet], after[ORD.rev]], [null, 'REVIEWED']);
      await stopJs(ORD.yet, `s.flow.step = 'navigate'; a.saveShift(); location.hash = '#/stop/' + s.id; a.render(); return 'OK';`);
      await sleep(500);
      eq('  the stop page shows no line for him now', await line(), null);
    }
  }
} catch (e) {
  failures++;
  console.log('FAIL harness threw  ' + J(String((e && e.stack) || e)).slice(0, 800));
} finally {
  await chrome.close();
  /* Leave the feed status as it was. */
  if (feedBefore) sql(`UPDATE operator_settings SET value_json = ${lit(feedBefore)} WHERE key = 'google_reviews_feed'`);
  else sql(`DELETE FROM operator_settings WHERE key = 'google_reviews_feed'`);
}

console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
