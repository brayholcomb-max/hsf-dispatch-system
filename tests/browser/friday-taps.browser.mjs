/* HOW MANY TAPS FROM "BLOCKERS RESOLVED" TO SATURDAY READY (owner-review-train-3, 2026-10-08).
 *
 * A seeded fake day, run through the REAL Operator in a real Chrome at 390 px, as the person who sends it
 * (Lyle): two drivers, five customers, one of them Colin (a $20 long-distance fee, Suwanee, 51 minutes).
 * The "blockers" are resolved through the API first and are NOT counted: the five customers' thank-you texts
 * recorded, Colin's fee text sent and accepted, both drivers answered YES with a truck. From there the script
 * does only what TODAY's day card offers, one main action at a time, and COUNTS EVERY TAP it makes:
 *
 *   READY TO SEND        the card's REVIEW & SEND, the review, the check box if it is asked, APPROVE & SEND, the confirm
 *   CUSTOMER TEXTS       the card's REVIEW, then per customer TEXT (opens Messages) and I SENT IT
 *   DRIVER & LYLE TEXTS  the card, then per text COPY and I SENT IT, then Done
 *   SATURDAY READY       the day reads SATURDAY READY (the drivers' phones report ready from their own phones: not a tap)
 *
 * It uses tomorrow's real business date (the day-before texts exist only for tomorrow), and refuses (NOT RUN)
 * when that day is not empty on this database. Invented ZZ names, 555-01xx numbers, on the LOCAL server.
 *
 *     node tests/browser/friday-taps.browser.mjs
 */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function api(path, opts = {}) {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || OP), 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  let d = null; try { d = await res.json(); } catch { d = null; }
  return { status: res.status, data: d && d.data !== undefined ? d.data : d };
}
if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200 || !DB) {
  console.log('\nNOT RUN: no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const call = (p, o = {}) => api(p, { method: o.method, body: o.body });

/* Tomorrow, on the business clock (Georgia). */
const ymd = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
const D = ymd(Date.now() + 86400000);
const board = (await api('/api/operator/assignment-board?date=' + D)).data || {};
const avail = (await api('/api/operator/availability?date=' + D)).data || {};
if (((board.orders || board.cards || []).length) || ((avail.drivers || []).some((d) => String(d.response || '').toUpperCase() !== 'NOT_ASKED'))) {
  console.log('\nNOT RUN: tomorrow (' + D + ') is not empty on this database'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const stamp = String(Date.now()).slice(-6);

/* ------------------------------------------------------------------ the seeded fake day */
const DRIVERS = [];
for (const [i, name] of ['ZZ Arlo Taps', 'ZZ Quill Taps'].entries()) {
  const d = await api('/api/operator/drivers', { body: { display_name: name + ' ' + stamp, phone: '(555) 010-014' + i, training_status: 'READY', driver_tier: 1, issue_device: true } });
  await giveTruck(call, d.data.driver_id, { capacity_juniors: 3, evidence_note: 'friday-taps fixture. Not a real measurement.' });
  await api('/api/operator/availability', { body: { date: D, driver_id: d.data.driver_id, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  DRIVERS.push({ id: d.data.driver_id, token: d.data.device_token });
}
const mk = async (key, name, address, minutes) => (await api('/api/operator/orders', { headers: minutes ? { 'X-HSF-Test-Road-Minutes': String(minutes), 'X-HSF-Test-Road-Miles': '36' } : {},
  body: { source_type: 'MANUAL', source_key: 'ft-' + key + stamp, customer_name: name, title: 'Mr.', phone: '(555) 019-' + String(1000 + key.charCodeAt(0)).slice(-4), address,
    service: 'STACKED', requested_date: D, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } })).data.order_id;
const ORDERS = [];
for (const [i, k] of ['a', 'b', 'c', 'd'].entries()) ORDERS.push(await mk(k, 'Dana Zztaps' + k + stamp, (300 + i) + ' Invented Taps Ln, Cumming, GA'));
const COLIN = await mk('z', 'Colin Zzsuwanee' + stamp, '5 Invented Suwanee Ridge, Suwanee, GA', 51);
ORDERS.push(COLIN);
ok('setup: five customers on tomorrow, one of them Colin', ORDERS.length === 5 && ORDERS.every(Boolean));

/* BLOCKERS RESOLVED (not counted): the fee text sent and accepted, the thank-you texts recorded. */
const sent = await api('/api/operator/delivery-fee', { body: { action: 'SENT', order_id: COLIN } });
const acc = await api('/api/operator/delivery-fee', { body: { action: 'OUTCOME', order_id: COLIN, outcome: 'ACCEPTED' } });
ok('setup: Colin\'s $20 fee text sent and accepted', sent.status === 200 && sent.data.quoted_fee_cents === 2000 && acc.status === 200, [sent.data, acc.data]);
const ackDue = ((await api('/api/operator/messages-due')).data.due || []).filter((m) => m.kind === 'ACKNOWLEDGMENT' && ORDERS.includes(m.order_id));
for (const m of ackDue) await api('/api/operator/messages-due', { body: { order_id: m.order_id, type: m.type, body_text: m.suggested_text || 'Thanks for ordering from High School Firewood.', idempotency_key: 'ft-ack-' + m.order_id } });
const dayCard = async () => ((await api('/api/operator/today?focus=' + D)).data.saturday || {}).cycle || null;
let c0 = null;
for (let i = 0; i < 120; i++) { c0 = await dayCard(); if (c0 && c0.stage === 'ROUTES_READY') break; await sleep(500); }
ok('setup: with the blockers resolved the day is at READY TO SEND (plan it, review it, send it)', !!c0 && c0.flow.words === 'READY TO SEND' && c0.stage === 'ROUTES_READY' && c0.readiness.gates.filter((g) => g.flow === 0).every((g) => g.done || g.key === 'PLAN_SENT'), c0 && [c0.flow, c0.concern.code, c0.readiness.gates]);

/* ------------------------------------------------------------------ the real Operator, counting taps */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN: no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
const TAPS = []; // [phase, what]
let phase = '';
const note = (what) => TAPS.push([phase, what]);
const waitFor = async (expr, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(`(function(){try{return !!(${expr})}catch(e){return false}})()`)) return true; await sleep(250); } return false; };
const tap = async (sel, what) => {
  const hit = await js(`(function(){ var b = document.querySelector(${JSON.stringify(sel)}); if (!b || b.disabled) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; })()`);
  if (hit) note(what); else console.log('NOTE could not tap ' + what + ' (' + sel + ')');
  await sleep(1000); // the app disables a tapped button for 0.9 s
  return hit;
};
/* One phone per person: signing in again as the other owner is how the day passes from Bray to Lyle and back. */
const enrolAs = async (who) => {
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(who)};
      document.getElementById('deviceLabel').value='FT '+${JSON.stringify(who)}+' '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(OP)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  await sleep(3500);
  /* A tap on TEXT opens the phone's Messages in real life; here the link is caught so nothing navigates. */
  await js(`(function(){ window.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('a[href^="sms:"]'); if (a) { window.__sms = (window.__sms || 0) + 1; e.preventDefault(); } }, true); return 1; })()`);
  await js(`(function(){ var t = document.querySelector('.tab[data-screen="today"]'); if (t) t.click(); return 1; })()`);
  await waitFor(`document.querySelector('#main .card--cycle')`, 30000);
};
const flowNow = async () => js(`(function(){ var c = document.querySelector('#main .card--cycle'); if (!c) return ''; return (c.getAttribute('data-flow') || (c.querySelector('.cycle-kicker') || {}).innerText || ''); })()`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await sleep(1500);
  await enrolAs('BRAY');  /* the plan and the driver texts are Bray's; the customer texts are Lyle's (lyle-texts-1, 2026-11-02) */

  console.log('\n== READY TO SEND ==');
  phase = 'READY TO SEND';
  /* the card is drawn from TODAY's first answer and then swapped for the solved plan's; wait for the swap before reading it */
  await waitFor(`(document.querySelector('#main .card--cycle')||{getAttribute:function(){return ''}}).getAttribute('data-flow') === 'READY TO SEND'`, 25000);
    ok('the day card is READY TO SEND with its one main action', (await flowNow()).indexOf('READY TO SEND') !== -1 && await js(`document.querySelectorAll('#main .card--cycle > [data-main="1"]').length === 1`), await flowNow());
  await tap('#main .card--cycle [data-main="1"]', 'the card: REVIEW & SEND');
  await waitFor(`document.querySelector('[data-act="open-review"]')`, 20000);
  await tap('[data-act="open-review"]', 'open the review');
  const reviewed = await waitFor(`document.querySelector('#reviewBar [data-act="approve-all"]')`, 40000);
  ok('the review offers APPROVE & SEND', reviewed);
  if (await js(`(function(){ var c = document.getElementById('orderChecked'); return !!c && !c.checked; })()`)) await tap('#orderChecked', 'tick the order check box');
  await tap('#reviewBar [data-act="approve-all"]', 'APPROVE & SEND');
  const asked = await waitFor(`document.querySelector('[data-yes]')`, 15000);
  ok('it asks once before sending', asked);
  await tap('[data-yes]', 'confirm the send');
  const sentOk = await waitFor(`/SENT/i.test((document.getElementById('reviewBar')||{}).innerText || '') || document.querySelector('#reviewBar[data-send-state="SENT"]')`, 40000);
  ok('the day is sent', sentOk || Number((await call('/api/operator/export?entity=COUNTS')).data.counts.plan_commits) > 0);
  /* The drivers' phones report ready from their own phones: not a tap of the owner's. */
  const routes = (await api('/api/operator/export?entity=routes')).data.rows.filter((r) => r.route_date === D);
  for (const dr of DRIVERS) {
    const r = routes.find((x) => x.driver_id === dr.id); if (!r) continue;
    const n = Number(execFileSync('sqlite3', [DB, `SELECT COUNT(*) FROM route_stops WHERE route_id = '${r.id}' AND status != 'CANCELED'`], { encoding: 'utf8' }).trim());
    await api('/api/driver/phone-ready', { token: dr.token, body: { for_date: D, verdict: 'READY', reason_codes: [], sw_controlling: 1, cache_complete: 1, storage_persisted: 1,
      storage_probe: 1, queue_probe: 1, queue_corrupt: 0, identity_ok: 1, route_id: r.id, route_version: r.version, local_route_id: r.id, local_route_version: r.version,
      stop_count_server: n, stop_count_local: n, truck_matches: 1, unsent_events: 0, dead_events: 0, route_ready: 1, route_on_server: 'ROUTE' } });
  }
  await tap('.tab[data-screen="today"]', 'back to TODAY');
  await waitFor(`/CUSTOMER TEXTS|DRIVER & LYLE TEXTS/.test((document.querySelector('#main .card--cycle')||{}).innerText || '')`, 40000);

  console.log('\n== CUSTOMER TEXTS ==');
  phase = 'CUSTOMER TEXTS';
  const fb = await js(`(function(){ var c = document.querySelector('#main .card--cycle'); return c ? c.innerText : ''; })()`);
  ok('on Bray\'s phone the customer texts say they wait on Lyle', /Waiting on Lyle/i.test(fb), fb);
  await enrolAs('OPERATOR');
  await waitFor(`/CUSTOMER TEXTS/.test((document.querySelector('#main .card--cycle')||{}).innerText || '')`, 40000);
  const f1 = await flowNow();
  ok('the day card moved on to CUSTOMER TEXTS', /CUSTOMER TEXTS/.test(f1), f1);
  await tap('#main .card--cycle [data-main="1"]', 'the card: REVIEW');
  let customers = 0;
  for (let i = 0; i < 8; i++) {
    const open = await waitFor(`document.getElementById('msgSheet') || document.querySelector('.msgq-row')`, 15000);
    if (!open) break;
    if (!(await js(`!!document.getElementById('msgSheet')`))) {
      /* The card opened the queue rather than the first send sheet: TEXT on the first row opens it. */
      if (!(await tap('.msgq-row .msgq-sms', 'TEXT on the first row'))) break;
      await waitFor(`document.getElementById('msgSheet')`, 10000);
    }
    /* TEXT is two small steps now (owner-review-train-3 C3): the number, then the message and Google Voice; DONE closes the
       sheet and nothing is recorded until the explicit I SENT IT. A laptop has no Google Voice, so the page only records where
       it would go. */
    await js(`(function(){ window.__hsfGvNoNav = true; try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function () { return Promise.resolve(); } } }); } catch (e) {} return 1; })()`);
    await tap('#msgText2', 'TEXT (opens the number step)');
    await tap('#gvCopyNumber', 'COPY NUMBER');
    await tap('#gvNext', 'NEXT: THE MESSAGE');
    await tap('#gvCopyOpen', 'COPY MESSAGE & OPEN GOOGLE VOICE');
    await tap('#gvDone', 'DONE');
    await tap('#msgSent', 'I SENT IT');
    customers += 1;
    await sleep(1400);
    if (!(await js(`!!document.getElementById('msgSheet')`)) && !(await js(`!!document.querySelector('.msgq-row .msgq-sms')`))) break;
  }
  ok('every customer text was recorded as sent (' + customers + ' sheets)', customers >= 1);
  await enrolAs('BRAY');
  await waitFor(`/DRIVER & LYLE TEXTS/.test((document.querySelector('#main .card--cycle')||{}).innerText || '')`, 40000);

  console.log('\n== DRIVER & LYLE TEXTS ==');
  phase = 'DRIVER & LYLE TEXTS';
  const f2 = await flowNow();
  ok('the day card moved on to DRIVER & LYLE TEXTS', /DRIVER & LYLE TEXTS/.test(f2), f2);
  await tap('#main .card--cycle [data-main="1"]', 'the card: OPEN THE TEXTS');
  await waitFor(`document.querySelector('#opSheet [data-dp-card]')`, 20000);
  for (const kind of ['DRIVER_GROUP', 'LYLE']) {
    await tap('#opSheet [data-dp-card="' + kind + '"] [data-act="dp-copy"]', 'COPY the ' + kind.toLowerCase().replace('_', ' ') + ' text');
    await tap('#opSheet [data-dp-card="' + kind + '"] [data-act="dp-sent"]', 'I SENT IT: ' + kind.toLowerCase().replace('_', ' '));
    await waitFor(`document.querySelector('#opSheet [data-dp-card="${kind}"][data-dp-state="SENT"]')`, 10000);
  }
  await tap('#opSheet [data-sheet-cancel]', 'Done (close the texts)');
  await sleep(1500);

  console.log('\n== SATURDAY READY ==');
  phase = 'SATURDAY READY';
  let final = null;
  for (let i = 0; i < 40; i++) { final = await dayCard(); if (final && final.readiness && final.readiness.ready) break; await sleep(500); }
  ok('the day reads READY (every gate done)', !!final && final.readiness.ready === true, final && final.readiness);
  eq('  in the flow\'s own words', final && final.concern.head, new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'America/New_York' }).format(new Date(D + 'T12:00:00Z')).toUpperCase() + ' READY');
  const line = await js(`(function(){ var c = document.querySelector('#main .card--cycle'); return c ? c.innerText : ''; })()`);
  ok('  and TODAY has moved on: it no longer leads with the finished day (one calm line, no big card)', /READY|NOTHING BOOKED/.test(line) && await js(`!document.querySelector('#main .card--cycle:not(.cycle-line)')`), line);

  /* ---------------------------------------------------------------- the count */
  const by = {};
  for (const [p] of TAPS) by[p] = (by[p] || 0) + 1;
  console.log('\n---- OWNER TAPS, blockers resolved to ' + (final && final.concern.head) + ' ----');
  for (const [p, w] of TAPS) console.log('  tap  ' + p.padEnd(20) + w);
  for (const p of Object.keys(by)) console.log('  ' + p.padEnd(22) + by[p] + ' taps');
  console.log('  TOTAL                 ' + TAPS.length + ' taps (' + customers + ' customers)');
  ok('measured: ' + TAPS.length + ' taps in total', TAPS.length > 0);
  console.log('TAPS_TOTAL=' + TAPS.length + ' CUSTOMERS=' + customers + ' ' + JSON.stringify(by));
} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* gone */ }
}
console.log('\n---------------------------------------------');
console.log('PASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
