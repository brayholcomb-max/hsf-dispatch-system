/* THE TEXT QUEUE COVERS MONEY, AND STILL OWED (money-texts-1, Operator 5.0H.149.0), at 390 px on the real Operator.
 *
 *   1. TODAY carries a "Still owed" path while a money text is due.
 *   2. Still owed: oldest first, the amount, days since delivery, the last money text and the next one. MORE shows the
 *      words (Zelle to the email, signed by whoever is signed in); I SENT IT records it once, and the row then says
 *      "Last text: Payment text". Nothing scrolls sideways.
 *   3. Customer messages lists the balance due, the payment thank-you and the review link with the other texts.
 *   4. MONEY → REVIEW: the pile is split. What only needs a look is ticked and confirmed in one tap (CONFIRM ALL I'VE
 *      SEEN, the same VERIFY_PAYMENT as SAVE); the problems keep their own form.
 *
 * Screenshots (believable made-up names, owner rule 2026-10-22): tests/browser/artifacts/mt-01-today-390.png,
 * mt-02-still-owed-390.png, mt-03-owed-open-390.png, mt-04-messages-390.png, mt-05-verify-390.png.
 *
 *     node tests/browser/money-texts.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => (v === null || v === undefined) ? 'NULL' : "'" + String(v).replace(/'/g, "''") + "'";
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 700) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: j && (j.data || j) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200 || !DB_FILE) {
  console.log('\nNOT RUN — no dev server on ' + API + ' or no local database');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

const stamp = String(Date.now()).slice(-6);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const shift = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const YDAY = shift(today, -1), EARLIER = shift(today, -6);
const TS = shift(today, -10) + 'T12:00:00.000Z';

/* ------------------------------------------------------------------ the world: one driver, last two delivery days */
const dv = await api('/api/operator/drivers', { body: { display_name: 'Evan Porter', phone: '(555) 016-' + stamp.slice(-4),
  training_status: 'READY', driver_tier: 1 } });
const DRV = dv.data && dv.data.driver_id;
ok('the world: a driver', !!DRV, dv);
const routeFor = (id, date) => sql(`INSERT INTO routes (id, route_date, driver_id, status, version, approved_at, created_at, updated_at, data_mode)
  VALUES (${lit(id)}, ${lit(date)}, ${lit(DRV)}, 'APPROVED', 1, ${lit(TS)}, ${lit(TS)}, ${lit(TS)}, 'PRODUCTION')`);
const RY = 'rte_mt_y_' + stamp, RE = 'rte_mt_e_' + stamp;
routeFor(RY, YDAY); routeFor(RE, EARLIER);
let seq = 0;
const ids = {};
function delivery(d) {
  seq += 1;
  const k = d.key + stamp, oid = 'ord_mt_' + k, sid = 'stp_mt_' + k, rid = 'rev_mt_' + k;
  ids[d.key] = { oid, sid, rid };
  sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status, amount_due_cents,
         placement_access, planned_date, created_at, updated_at, data_mode, pre_cutover)
       VALUES (${lit(oid)}, ${lit(oid)}, ${lit(d.name)}, ${lit(d.phone)}, ${lit((300 + seq) + ' Zz Ledger Way, Cumming')}, ${lit(d.pkg || 'JUNIOR')},
         'STACKED', 'COMPLETED', ${d.due}, ${lit(d.placement || null)}, ${lit(d.date)}, ${lit(TS)}, ${lit(TS)}, 'PRODUCTION', 0)`);
  sql(`INSERT INTO order_items (id, order_id, package, quantity, seq, created_at, updated_at)
       VALUES (${lit('oi_mt_' + k)}, ${lit(oid)}, ${lit(d.pkg || 'JUNIOR')}, 1, 1, ${lit(TS)}, ${lit(TS)})`);
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, finalized_amount_cents, created_at, updated_at, data_mode)
       VALUES (${lit(sid)}, ${lit(d.route)}, ${lit(oid)}, ${seq}, 'COMPLETE', ${d.due}, ${lit(TS)}, ${lit(TS)}, 'PRODUCTION')`);
  sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (${lit('ce_mt_' + k)}, ${lit(sid)}, 'COMPLETE', '{"service":"STACKED"}', ${lit(d.date + 'T18:00:00.000Z')}, ${lit(d.date + 'T18:00:00.000Z')})`);
  if (d.review) sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (${lit('cr_mt_' + k)}, ${lit(sid)}, 'REVIEW_STATUS', ${lit(JSON.stringify(d.review))}, ${lit(d.date + 'T18:01:00.000Z')}, ${lit(d.date + 'T18:01:00.000Z')})`);
  sql(`INSERT INTO payment_status (route_stop_id, method, verified_amount_cents, tip_cents, reconciliation_status, custody_state, updated_at, verified_at)
       VALUES (${lit(sid)}, ${lit(d.method)}, ${d.reported === undefined ? 'NULL' : d.reported}, 0, 'PENDING', ${lit(d.method === 'CASH' ? 'WITH_DRIVER' : null)},
         ${lit(TS)}, ${lit(d.verifiedAt || null)})`);
  sql(`INSERT INTO revenue_entries (id, occurred_date, amount_cents, received_cents, status, payment_method, source_type, source_ref, order_id,
         route_stop_id, driver_id, customer_name, data_mode, created_by, created_at, updated_at, source_key, charge_kind)
       VALUES (${lit(rid)}, ${lit(d.date)}, ${d.due}, ${d.received || 0}, ${lit(d.status)}, ${lit(d.method)}, 'APP_DELIVERY', ${lit('stop:' + sid)},
         ${lit(oid)}, ${lit(sid)}, ${lit(DRV)}, ${lit(d.name)}, 'PRODUCTION', 'SYSTEM', ${lit(TS)}, ${lit(d.updatedAt || TS)}, ${lit('HSF-ORDER-' + oid)}, 'CHARGED')`);
}
const ph = (n) => '(678) 555-01' + n;
delivery({ key: 'ellis', date: EARLIER, route: RE, name: 'Mark Ellis', phone: ph(41), pkg: 'SOPHOMORE', due: 10900, method: 'UNPAID', status: 'UNPAID' });
delivery({ key: 'jones', date: YDAY, route: RY, name: 'David Jones', phone: ph(42), due: 29500, method: 'UNPAID', status: 'UNPAID',
  placement: 'On the wood rack in the backyard. Gate is unlocked.' });
delivery({ key: 'rick', date: YDAY, route: RY, name: 'Karen Rick', phone: ph(43), due: 43900, method: 'ZELLE', reported: 42900, received: 42900, status: 'PARTIAL' });
delivery({ key: 'bollingham', date: YDAY, route: RY, name: 'Richard Bollingham', phone: ph(44), due: 29500, method: 'VENMO', reported: 29500, status: 'AWAITING_CONFIRMATION' });
delivery({ key: 'hall', date: YDAY, route: RY, name: 'Thomas Hall', phone: ph(45), due: 29500, method: 'UNPAID', received: 29500, status: 'RECEIVED',
  updatedAt: new Date().toISOString(), verifiedAt: new Date().toISOString() });
delivery({ key: 'pike', date: YDAY, route: RY, name: 'Gordon Pike', phone: ph(46), due: 29500, method: 'VENMO', reported: 29500, received: 29500, status: 'RECEIVED',
  review: { outcome: 'ASKED', detail: 'NEEDS_LINK' } });

const so = await api('/api/operator/still-owed');
const mine = (so.data && so.data.owed || []).filter((r) => String(r.revenue_id).endsWith(stamp));
ok('the world: Still owed lists Mark Ellis, David Jones and Karen Rick, oldest first', mine.map((r) => r.customer_name).join('|') === 'Mark Ellis|David Jones|Karen Rick',
  mine.map((r) => r.customer_name));

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr)) return true; await wait(250); } return false; };
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
/* A screenshot waits for any toast to clear, so the owner sees the screen, not "Recorded as sent". */
const shot = async (name) => { await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 7000); await wait(250); await chrome.screenshot(name); };
const clickSel = (sel) => js(`(function(){ var b = document.querySelector(${JSON.stringify(sel)}); if (!b) return 'MISSING'; b.click(); return 'OK'; })()`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Money texts ' + ${JSON.stringify(stamp)};
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));
  /* The "This phone is connected" toast clears before any screenshot. */
  await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 9000);
  await wait(500);

  console.log('\n== 1. TODAY: Still owed ==');
  ok('TODAY has a Still owed path', await waitFor(`/\\bowed\\b/.test((document.getElementById('todayBlocks') || {}).getAttribute ? document.getElementById('todayBlocks').getAttribute('data-paths') || '' : '')`, 30000),
    await js(`(document.getElementById('todayBlocks') || {}).getAttribute && document.getElementById('todayBlocks').getAttribute('data-paths')`));
  const pathText = await js(`(function(){ var b = document.querySelector('[data-path="owed"]'); return b ? b.innerText : ''; })()`);
  ok('  it says how much and from how many', /Still owed/.test(pathText) && /\$[\d,]+.* from \d+ customers?/.test(pathText), pathText);
  await shot('mt-01-today-390');

  console.log('\n== 2. Still owed ==');
  await clickSel('[data-path="owed"]');
  ok('the Still owed screen opens', await waitFor(`!!document.querySelector('#owedList .owed-row')`, 20000));
  await wait(400);
  const rows = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#owedList .owed-row'), function (r) {
    return { name: r.querySelector('.owed-top strong').innerText, amt: r.querySelector('.owed-amt').innerText, text: r.innerText, id: r.getAttribute('data-owed') }; }))`));
  const ours = rows.filter((r) => String(r.id).endsWith(stamp));
  ok('  oldest first: Mark Ellis, David Jones, Karen Rick', ours.map((r) => r.name).join('|') === 'Mark Ellis|David Jones|Karen Rick', ours.map((r) => r.name));
  const jr = ours.find((r) => r.name === 'David Jones') || {};
  ok('  David Jones: $295, not paid, 1 day ago, no money text yet, the payment text due now', jr.amt === '$295' && /Not paid/.test(jr.text) &&
    /1 day ago/.test(jr.text) && /No money text sent yet/.test(jr.text) && /Next: Payment text, due now/.test(jr.text), jr);
  const kr = ours.find((r) => r.name === 'Karen Rick') || {};
  ok('  Karen Rick: $10, paid $429 of $439', kr.amt === '$10' && /Paid \$429 of \$439/.test(kr.text), kr);
  ok('  every row has its TEXT button', await js(`[].every.call(document.querySelectorAll('#owedList .owed-row'), function (r) {
      return r.getAttribute('data-owed').slice(-6) !== ${JSON.stringify(stamp)} || !!r.querySelector('[data-act="msgq-text"]'); })`));
  ok('  nothing scrolls sideways at 390', !(await sideways()));
  await shot('mt-02-still-owed-390');

  const jsel = '.owed-row[data-owed="' + ids.jones.rid + '"]';
  await clickSel(jsel + ' [data-act="owed-more"]');
  await wait(300);
  const words = await js(`(document.querySelector(${JSON.stringify(jsel + ' textarea.msgq-text')}) || {}).value || ''`);
  await js(`(function(){ var r = document.querySelector(${JSON.stringify(jsel)}); if (r) r.scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); return 1; })()`);
  await wait(300);
  ok('  MORE shows the words: signed as Bray (owner 11/10: every customer text), the Junior, where it went, cash first, then Zelle to the email (cash-first-1)', /^Hi Mr\. Jones, this is Bray with High School Firewood\. Evan stacked your Junior on your wood rack in your backyard yesterday\. Sorry we missed you!/.test(words) &&
    /We prefer cash\. If cash won't work, you can Zelle highschool\.firewood@gmail\.com\./.test(words) && !/[—–]/.test(words) && !/\bbarn\b/i.test(words), words);
  await shot('mt-03-owed-open-390');
  await clickSel(jsel + ' [data-act="msgq-sent"]');
  ok('  I SENT IT asks first', await waitFor(`!!document.querySelector('[data-yes]')`, 5000));
  await clickSel('[data-yes]');
  ok('  and records the payment text, once', await waitFor(`/Last text: Payment text/.test((document.querySelector(${JSON.stringify(jsel)}) || {}).innerText || '')`, 15000));
  ok('  the next one is the reminder, two days out', /Next: Payment reminder on /.test(await js(`(document.querySelector(${JSON.stringify(jsel)}) || {}).innerText || ''`)));
  ok('  one row in the database', sql(`SELECT COUNT(*) FROM communication_events WHERE order_id = ${lit(ids.jones.oid)} AND type = 'UNPAID_AFTER_DELIVERY_SENT'`) === '1');
  ok('  the header says the way back is TODAY', /Today/.test(await js(`(document.getElementById('backBtn') || {}).innerText || ''`)));
  ok('  "Also to send" carries the thank-you and the review link', await js(`(function(){ var t = (document.getElementById('owedList') || {}).innerText || '';
      return /Thomas Hall/.test(t) && /Gordon Pike/.test(t); })()`));

  console.log('\n== 3. Customer messages ==');
  await js(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'messages-open'); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('Customer messages opens', await waitFor(`!!document.querySelector('#msgqList .msgq-row')`, 20000));
  const types = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll('#msgqList .msgq-row'), function (r) { return r.getAttribute('data-type'); }))`));
  ok('  with the balance due, the payment thank-you and the review link', ['BALANCE_DUE', 'PAYMENT_THANKS', 'REVIEW_LINK'].every((t) => types.includes(t)), types);
  ok('  and David Jones’s payment text is gone (sent)', !(await js(`!!document.querySelector('[data-msgq="UNPAID_AFTER_DELIVERY:${ids.jones.rid}"]')`)));
  await js(`(function(){ var r = document.querySelector('[data-type="BALANCE_DUE"]'); if (r) r.scrollIntoView({ block: 'start' }); return 1; })()`);
  await wait(300);
  ok('  nothing scrolls sideways at 390', !(await sideways()));
  await shot('mt-04-messages-390');

  console.log('\n== 4. MONEY → REVIEW: the pile, split ==');
  await clickSel('#tabs [data-screen="money"]');
  await waitFor(`!!document.querySelector('[data-act="truth-review"]')`, 20000);
  await clickSel('[data-act="truth-review"]');
  ok('the sheet opens with "Look and confirm" and "Problems"', await waitFor(`!!document.getElementById('tvLookH') && !!document.getElementById('tvProbH')`, 15000));
  const box = '.tv-check[data-order="' + ids.bollingham.oid + '"]';
  ok('  Richard Bollingham’s Venmo is in the Venmo group, to tick', await js(`!!document.querySelector('.tv-group[data-tv-method="VENMO"] ${box.replace(/"/g, '\\"')}')`));
  await js(`(function(){ var b = document.querySelector(${JSON.stringify(box)}); if (b) { b.checked = true; b.scrollIntoView({ block: 'center' }); } return 1; })()`);
  await wait(300);
  ok('  nothing scrolls sideways at 390', !(await sideways()));
  await shot('mt-05-verify-390');
  await clickSel('#tvConfirmSeen');
  ok('  CONFIRM ALL I’VE SEEN records it through VERIFY_PAYMENT: received', await (async () => {
    const t = Date.now();
    while (Date.now() - t < 15000) { if (sql(`SELECT status FROM revenue_entries WHERE id = ${lit(ids.bollingham.rid)}`) === 'RECEIVED') return true; await wait(400); }
    return false; })(), sql(`SELECT status || ' ' || received_cents FROM revenue_entries WHERE id = ${lit(ids.bollingham.rid)}`));
} finally {
  await chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
