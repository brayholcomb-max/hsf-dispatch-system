/* SEND WITH QUO, AT 390 PX ON THE REAL OPERATOR (quo-send-1, Operator 5.0H.152.0).
 *
 *   1. Quo not connected: every row is as it was (TEXT is the main button, no SEND WITH QUO); Help says "Quo not
 *      connected yet"; TODAY keeps CHECK CUSTOMER TEXTS.
 *   2. Connected (the stub; nothing reaches Quo): SEND WITH QUO is the main button and TEXT stays beside it, quiet.
 *      The sheet shows exactly the words, to whom and from which number; SEND sends them once and records them as sent.
 *   3. Curly quotes typed into the words: "Fix the words first" shows the plain version; it is sent only after that.
 *   4. SEND ALL CONFIRMATIONS: every text in full first, then one tap; one at a time, one result each; the one Quo
 *      refuses says why and stays on the list.
 *   5. Replies: a signed reply shows on TODAY as NEW REPLIES (in place of CHECK CUSTOMER TEXTS); a STOP says HSF will
 *      not text them again; READ clears it.
 *
 * Screenshots (believable made-up names): tests/browser/artifacts/quo-01-messages-390.png, quo-02-send-sheet-390.png,
 * quo-03-fix-390.png, quo-04-send-all-390.png, quo-05-send-all-done-390.png, quo-06-replies-390.png.
 *
 *     node tests/browser/quo-send.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { signWebhook, TEST_WEBHOOK_SECRET } from '../../functions/_lib/quo.mjs';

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
const YDAY = shift(today, -1);
const TS = shift(today, -10) + 'T12:00:00.000Z';
const NEW_TS = new Date(Date.now() - 2 * 3600000).toISOString();
const setup = (o) => api('/api/operator/quo', { body: { action: 'test_setup', ...o } });
const outbox = () => { try { return JSON.parse(sql(`SELECT value_json FROM operator_settings WHERE key = 'quo_test'`) || '{}').outbox || []; } catch { return []; } };
/* A fresh area code each run, inside the 555-01xx fixture range, so a run never meets an earlier run's customers. */
const AREA = '7' + stamp.slice(-2);
const ph = (n) => '(' + AREA + ') 555-01' + n;
const e164 = (n) => '+1' + AREA + '55501' + n;

/* ------------------------------------------------------------------ the world */
await setup({ connected: false });
const dv = await api('/api/operator/drivers', { body: { display_name: 'Evan Porter', phone: '(555) 016-' + stamp.slice(-4), training_status: 'READY', driver_tier: 1 } });
const DRV = dv.data && dv.data.driver_id;
ok('the world: a driver', !!DRV, dv);
const RY = 'rte_qs_y_' + stamp;
sql(`INSERT INTO routes (id, route_date, driver_id, status, version, approved_at, created_at, updated_at, data_mode)
  VALUES (${lit(RY)}, ${lit(YDAY)}, ${lit(DRV)}, 'APPROVED', 1, ${lit(TS)}, ${lit(TS)}, ${lit(TS)}, 'PRODUCTION')`);
const ids = {};
let seq = 0;
/* An unpaid delivery yesterday: the money text is owed (one row per customer on Customer messages). */
function unpaid(key, name, n) {
  seq += 1;
  const k = key + stamp, oid = 'ord_qs_' + k, sid = 'stp_qs_' + k, rid = 'rev_qs_' + k;
  ids[key] = { oid, sid, rid, n };
  sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status, amount_due_cents, planned_date,
         created_at, updated_at, data_mode, pre_cutover)
       VALUES (${lit(oid)}, ${lit(oid)}, ${lit(name)}, ${lit(ph(n))}, ${lit((400 + seq) + ' Zz Quo Way, Cumming, GA 30041')}, 'JUNIOR', 'STACKED', 'COMPLETED',
         29500, ${lit(YDAY)}, ${lit(TS)}, ${lit(TS)}, 'PRODUCTION', 0)`);
  sql(`INSERT INTO order_items (id, order_id, package, quantity, seq, created_at, updated_at) VALUES (${lit('oi_qs_' + k)}, ${lit(oid)}, 'JUNIOR', 1, 1, ${lit(TS)}, ${lit(TS)})`);
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, finalized_amount_cents, created_at, updated_at, data_mode)
       VALUES (${lit(sid)}, ${lit(RY)}, ${lit(oid)}, ${seq}, 'COMPLETE', 29500, ${lit(TS)}, ${lit(TS)}, 'PRODUCTION')`);
  sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (${lit('ce_qs_' + k)}, ${lit(sid)}, 'COMPLETE', '{"service":"STACKED"}', ${lit(YDAY + 'T18:00:00.000Z')}, ${lit(YDAY + 'T18:00:00.000Z')})`);
  sql(`INSERT INTO payment_status (route_stop_id, method, verified_amount_cents, tip_cents, reconciliation_status, custody_state, updated_at)
       VALUES (${lit(sid)}, 'UNPAID', NULL, 0, 'PENDING', NULL, ${lit(TS)})`);
  sql(`INSERT INTO revenue_entries (id, occurred_date, amount_cents, received_cents, status, payment_method, source_type, source_ref, order_id,
         route_stop_id, driver_id, customer_name, data_mode, created_by, created_at, updated_at, source_key, charge_kind)
       VALUES (${lit(rid)}, ${lit(YDAY)}, 29500, 0, 'UNPAID', 'UNPAID', 'APP_DELIVERY', ${lit('stop:' + sid)}, ${lit(oid)}, ${lit(sid)}, ${lit(DRV)},
         ${lit(name)}, 'PRODUCTION', 'SYSTEM', ${lit(TS)}, ${lit(TS)}, ${lit('HSF-ORDER-' + oid)}, 'CHARGED')`);
}
/* A new website order: the confirmation (ACK) is owed. */
function fresh(key, name, n) {
  seq += 1;
  const oid = 'ord_qs_' + key + stamp;
  ids[key] = { oid, n };
  sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status, amount_due_cents, requested_date,
         distance_state, created_at, updated_at, data_mode, pre_cutover)
       VALUES (${lit(oid)}, ${lit(oid)}, ${lit(name)}, ${lit(ph(n))}, ${lit((500 + seq) + ' Zz Quo Way, Cumming, GA 30041')}, 'JUNIOR', 'STACKED', 'NEW',
         29500, ${lit(shift(today, 9))}, 'LOCAL', ${lit(NEW_TS)}, ${lit(NEW_TS)}, 'PRODUCTION', 0)`);
  sql(`INSERT INTO order_items (id, order_id, package, quantity, seq, created_at, updated_at) VALUES (${lit('oi_qs_' + key + stamp)}, ${lit(oid)}, 'JUNIOR', 1, 1, ${lit(NEW_TS)}, ${lit(NEW_TS)})`);
}
unpaid('jones', 'David Jones', 61);
unpaid('rick', 'Karen Rick', 62);
fresh('kirk', 'Laura Kirkland', 63);
fresh('moss', 'Peter Moss', 64);
fresh('vance', 'Helen Vance', 65);
const keyOf = (k) => ids[k].rid ? 'UNPAID_AFTER_DELIVERY:' + ids[k].rid : 'ACK:' + ids[k].oid;

const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr)) return true; await wait(250); } return false; };
const sideways = () => js(`document.documentElement.scrollWidth > document.documentElement.clientWidth + 1`);
const shot = async (name) => { await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 7000); await wait(250); await chrome.screenshot(name); };
const clickSel = (sel) => js(`(function(){ var b = document.querySelector(${JSON.stringify(sel)}); if (!b) return 'MISSING'; b.click(); return 'OK'; })()`);
const rowSel = (k) => '[data-msgq="' + keyOf(k) + '"]';
const openMessages = async () => {
  await js(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'messages-open'); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  return waitFor(`!!document.querySelector('#msgqList .msgq-row')`, 20000);
};
const enroll = async () => {
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1500);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Quo ' + ${JSON.stringify(stamp)};
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  const opened = await waitFor(`!document.getElementById('tabs').hidden`, 30000);
  await waitFor(`(document.getElementById('toast') || {}).hidden !== false`, 9000);
  return opened;
};

try {
  await chrome.setViewport(390, 844);

  console.log('\n== 1. Quo not connected ==');
  ok('the Operator app opens', await enroll());
  ok('TODAY keeps CHECK CUSTOMER TEXTS', ((await api('/api/operator/today')).data.needs_you || []).concat((await api('/api/operator/today')).data.needs || [])
    .some((n) => n.type === 'CHECK_TEXTS'));
  ok('Customer messages opens', await openMessages());
  ok('  David Jones: TEXT is the main button, no SEND WITH QUO', await js(`(function(){ var r = document.querySelector(${JSON.stringify(rowSel('jones'))});
      return !!r && !r.querySelector('[data-act="quo-send"]') && r.querySelector('[data-act="msgq-text"]').classList.contains('btn--primary'); })()`));
  ok('  no SEND ALL', await js(`(document.getElementById('msgqQuoAll') || {}).hidden !== false`));
  await clickSel('#menuBtn');
  const helpQuo = await (async () => { await waitFor(`!!document.getElementById('helpQuo')`, 8000); return js(`(document.getElementById('helpQuo') || {}).innerText || ''`); })();
  ok('  Help says "Quo not connected yet"', /Quo not connected yet/.test(helpQuo), helpQuo);

  console.log('\n== 2. Connected: SEND WITH QUO ==');
  await setup({ connected: true, fail: [ph(64)] });
  ok('the app opens again', await enroll());
  ok('Customer messages opens', await openMessages());
  ok('  David Jones: SEND WITH QUO is the main button, TEXT is beside it, quiet', await js(`(function(){ var r = document.querySelector(${JSON.stringify(rowSel('jones'))});
      if (!r) return false; var q = r.querySelector('[data-act="quo-send"]'), t = r.querySelector('[data-act="msgq-text"]');
      return !!q && q.classList.contains('btn--primary') && !!t && t.classList.contains('btn--quiet'); })()`));
  ok('  SEND ALL CONFIRMATIONS is offered for this run\u2019s three (and any others owed)', Number((/SEND ALL CONFIRMATIONS \((\d+)\)/.exec(await js(`(document.getElementById('msgqQuoAll') || {}).innerText || ''`)) || [])[1]) >= 3,
    await js(`(document.getElementById('msgqQuoAll') || {}).innerText || ''`));
  ok('  nothing scrolls sideways at 390', !(await sideways()));
  await js(`(function(){ var r = document.querySelector(${JSON.stringify(rowSel('jones'))}); if (r) r.scrollIntoView({ block: 'center' }); return 1; })()`);
  await shot('quo-01-messages-390');

  const jonesWords = await js(`(document.querySelector(${JSON.stringify(rowSel('jones') + ' textarea.msgq-text')}) || {}).value || ''`);
  await clickSel(rowSel('jones') + ' [data-act="quo-send"]');
  ok('the send sheet opens with the exact words', await waitFor(`!!document.querySelector('.quo-sheet[data-quo="send"]')`, 10000) &&
    await js(`(document.querySelector('.quo-sheet .quo-words') || {}).innerText === ${JSON.stringify(jonesWords)}`));
  const sub = await js(`(document.querySelector('#opSheet .sub') || {}).innerText || ''`);
  ok('  to David Jones, his number, from the HSF inbox', /To David Jones/.test(sub) && new RegExp(AREA + '-555-0161').test(sub) && /From \(404\) 555-0100/.test(sub), sub);
  await shot('quo-02-send-sheet-390');
  await clickSel('#opSheet [data-sheet-ok]');
  ok('  SEND: the row leaves the list', await waitFor(`!document.querySelector(${JSON.stringify(rowSel('jones'))})`, 15000));
  ok('  Quo got exactly those words, once, to his number', outbox().filter((o) => o.to[0] === e164(61)).length === 1 &&
    outbox().find((o) => o.to[0] === e164(61)).content === jonesWords, outbox());
  ok('  recorded as sent, by Lyle, with the Quo id', sql(`SELECT actor_id || '|' || (external_id IS NOT NULL) FROM communication_events WHERE order_id = ${lit(ids.jones.oid)} AND type = 'UNPAID_AFTER_DELIVERY_SENT'`) === 'OPERATOR|1');

  console.log('\n== 3. Curly quotes are fixed before anything goes ==');
  await clickSel(rowSel('rick') + ' [data-act="msgq-expand"]');
  await wait(300);
  await js(`(function(){ var b = document.querySelector(${JSON.stringify(rowSel('rick') + ' textarea.msgq-text')}); b.value = b.value.replace("won't", 'won\\u2019t'); return 1; })()`);
  await clickSel(rowSel('rick') + ' [data-act="quo-send"]');
  ok('"Fix the words first" opens, saying why', await waitFor(`!!document.querySelector('.quo-sheet[data-quo="fix"]')`, 10000) &&
    /Curly quotes/.test(await js(`document.querySelector('.quo-sheet[data-quo="fix"]').innerText`)));
  ok('  the plain version is shown', await js(`/won't/.test(document.querySelector('.quo-sheet .quo-words').innerText) && !/\\u2019/.test(document.querySelector('.quo-sheet .quo-words').innerText)`));
  ok('  nothing was sent yet', !outbox().some((o) => o.to[0] === e164(62)));
  await shot('quo-03-fix-390');
  await clickSel('#opSheet [data-sheet-ok]');
  ok('  USE THESE WORDS opens the send sheet', await waitFor(`!!document.querySelector('.quo-sheet[data-quo="send"]')`, 10000));
  await clickSel('#opSheet [data-sheet-ok]');
  ok('  SEND: Karen Rick gets the plain words', await waitFor(`!document.querySelector(${JSON.stringify(rowSel('rick'))})`, 15000) &&
    /won't/.test((outbox().find((o) => o.to[0] === e164(62)) || {}).content || ''), outbox().map((o) => o.content));

  console.log('\n== 4. SEND ALL CONFIRMATIONS ==');
  await clickSel('#msgqQuoAll [data-kind="ACK"]');
  ok('every confirmation is shown in full first', await waitFor(`document.querySelectorAll('.quo-all-row').length >= 3`, 15000));
  const mineSel = '.quo-all-row[data-key$="' + stamp + '"]';
  const names = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll(${JSON.stringify(mineSel)} + ' .quo-all-who strong'), function (s) { return s.innerText; }))`));
  ok('  Laura Kirkland, Peter Moss and Helen Vance', ['Laura Kirkland', 'Peter Moss', 'Helen Vance'].every((n) => names.includes(n)), names);
  ok('  nothing sent before the one tap', !outbox().some((o) => [e164(63), e164(64), e164(65)].includes(o.to[0])));
  ok('  each text is plain (no curly quotes reach Quo)', await js(`[].every.call(document.querySelectorAll('.quo-all-row .quo-words'), function (w) { return !/[\\u2018\\u2019\\u201c\\u201d\\u2014]/.test(w.innerText); })`));
  ok('  nothing scrolls sideways at 390', !(await sideways()));
  await shot('quo-04-send-all-390');
  await clickSel('[data-act="quo-all-go"]');
  ok('  sent one at a time, one result each', await waitFor(`!!document.querySelector('#quoAll[data-done="1"]')`, 40000));
  const res = JSON.parse(await js(`JSON.stringify([].map.call(document.querySelectorAll(${JSON.stringify(mineSel)}), function (r) { return { name: r.querySelector('strong').innerText, state: r.getAttribute('data-state'), words: (r.querySelector('.quo-all-res') || {}).innerText || '' }; }))`));
  const by = (n) => res.find((r) => r.name === n) || {};
  ok('  Laura Kirkland and Helen Vance sent; Peter Moss not sent, with Quo’s reason', by('Laura Kirkland').state === 'SENT' && by('Helen Vance').state === 'SENT' &&
    by('Peter Moss').state === 'FAILED' && /Not sent: Quo did not send it/.test(by('Peter Moss').words), res);
  ok('  the summary says what happened', /\d+ sent, \d+ not sent\. The ones not sent are still on the list\./.test(await js(`(document.getElementById('quoAllSum') || {}).innerText || ''`)),
    await js(`(document.getElementById('quoAllSum') || {}).innerText || ''`));
  await shot('quo-05-send-all-done-390');
  ok('  in the database: two confirmations recorded, none for Peter Moss',
    sql(`SELECT COUNT(*) FROM communication_events WHERE type = 'ACK_SENT' AND order_id IN (${lit(ids.kirk.oid)}, ${lit(ids.vance.oid)})`) === '2' &&
    sql(`SELECT COUNT(*) FROM communication_events WHERE type = 'ACK_SENT' AND order_id = ${lit(ids.moss.oid)}`) === '0');
  await clickSel('#opSheet [data-sheet-cancel]');
  await wait(300);
  ok('  Peter Moss is still on the list, ready', await waitFor(`!!document.querySelector(${JSON.stringify(rowSel('moss'))})`, 15000) &&
    await js(`(document.querySelector(${JSON.stringify(rowSel('moss'))}) || {}).getAttribute('data-msgq-status') === 'READY'`));

  console.log('\n== 5. Replies on TODAY ==');
  const hook = async (from, text, id) => {
    const body = JSON.stringify({ id: 'evt_' + id, type: 'message.received', data: { resource: { id: 'AC' + id, direction: 'incoming', text, status: 'received',
      createdAt: new Date().toISOString() }, context: { senderIdentifier: from, recipientIdentifiers: ['+14045550100'] } } });
    const ts = String(Math.floor(Date.now() / 1000));
    const res2 = await fetch(API + '/api/quo/webhook', { method: 'POST', body, headers: { 'Content-Type': 'application/json', 'webhook-id': 'wh_' + id,
      'webhook-timestamp': ts, 'webhook-signature': await signWebhook(TEST_WEBHOOK_SECRET, 'wh_' + id, ts, body) } });
    return res2.status;
  };
  const unsigned = await fetch(API + '/api/quo/webhook', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }).then((r) => r.status);
  ok('an unsigned webhook is refused (401)', unsigned === 401, unsigned);
  ok('a signed reply from Laura Kirkland is taken', await hook(e164(63), 'Thank you! Saturday works great.', 'k' + stamp) === 200);
  ok('a STOP from Helen Vance is taken', await hook(e164(65), 'STOP', 'v' + stamp) === 200);
  ok('  STOP is recorded for her number', sql(`SELECT action FROM contact_consent_events WHERE phone_key = '${AREA}5550165' AND method = 'QUO_REPLY'`) === 'OPT_OUT');
  await clickSel('#tabs [data-screen="today"]');
  const t = (await api('/api/operator/today')).data;
  const types = (t.needs_you || []).concat(t.needs || []).map((n) => n.type);
  ok('TODAY: NEW REPLIES in place of CHECK CUSTOMER TEXTS', types.includes('QUO_REPLIES') && !types.includes('CHECK_TEXTS'), types);
  await js(`(function(){ var b = document.createElement('button'); b.type = 'button'; b.setAttribute('data-act', 'quo-inbox'); b.setAttribute('data-which', 'replies');
    document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('the replies sheet lists both, named', await waitFor(`document.querySelectorAll('.quo-reply').length >= 2`, 15000) &&
    await js(`/Laura Kirkland/.test(document.querySelector('.quo-inbox').innerText) && /Helen Vance/.test(document.querySelector('.quo-inbox').innerText)`));
  ok('  the STOP says HSF will not text her again', await js(`/will not text them again/.test((document.querySelector('.quo-reply[data-consent="OPT_OUT"]') || {}).innerText || '')`));
  ok('  nothing scrolls sideways at 390', !(await sideways()));
  await shot('quo-06-replies-390');
  await clickSel('[data-act="quo-read-all"]');
  ok('  MARK ALL READ clears them', await (async () => { for (let i = 0; i < 30; i++) {
    const r = await api('/api/operator/quo?view=inbox'); if (r.data && r.data.replies && !r.data.replies.length) return true; await wait(400); } return false; })());
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
  await setup({ connected: false });
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
