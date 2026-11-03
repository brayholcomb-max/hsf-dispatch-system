/* THE LONG-DISTANCE FEE TEXT, AS LYLE USES IT ON A PHONE (delivery-fee-economics-1).
 *
 * Owner 2026-10-08: no "price this delivery" step. The fee is the policy's; Lyle gets an alert to
 * TEXT the customer. This opens the real Operator app and holds:
 *
 *   TODAY      "Text <First L.> the long-distance fee: $X (total $Y)" with the minutes under it,
 *              one main button TEXT <FIRST>; no PRICE THIS DELIVERY, no ACCEPTED / EDITED / WAIVED dropdown
 *   the sheet  the drafted text (policy fee and total), COPY, OPEN GOOGLE VOICE, I SENT IT as the one primary
 *              action, "Different fee (Bray)" as a quiet link
 *   after      the card says "Waiting on <First> about the $X fee" with SAID YES / SAID NO: THE FEE /
 *              THE TOTAL / OTHER / NO ANSWER; SAID YES puts the fee on the order, once
 *   ORDERS     "FEE TEXTS TO SEND (N)" and "WAITING FOR AN ANSWER (N)" chips at the top, always visible,
 *              quiet at zero; a row opens the same sheet the TODAY card opens
 *   MONEY      LONG-DISTANCE ECONOMICS with LOW EVIDENCE
 *
 * at 390 and 320 wide: no sideways scroll, every control inside the screen, and nothing under the
 * bottom navigation.
 *
 *   API=http://127.0.0.1:8788 node tests/browser/delivery-fee-texts.browser.mjs
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
{
  const root = join(HERE, '..', '..');
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync(join(root, 'operator', f), 'utf8') !== readFileSync(join(root, 'deploy/operator', f), 'utf8'); }
    catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7349, count: 1 });
const mk = async (label, first, minutes, miles) => {
  const r = await api('/api/operator/orders', {
    headers: { 'X-HSF-Test-Road-Minutes': String(minutes), 'X-HSF-Test-Road-Miles': String(miles) },
    body: { source_type: 'MANUAL', source_key: 'dfeeb-' + label + stamp,
      customer_name: first + ' Zzfee' + label + stamp, phone: '(555) 019-' + String(stamp).slice(-4),
      address: '5 Invented Feetext Ridge ' + label + stamp + ', Dawsonville', service: 'STACKED',
      requested_date: DAY, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }] } });
  return { id: r.data && r.data.order_id, first, last: 'Zzfee' + label + stamp, label };
};
const TEXTME = await mk('Text', 'Quillan', 51, 28);
const WAITME = await mk('Wait', 'Dariela', 60, 40);
const LOCAL = await mk('Local', 'Elbert', 44, 30);
const SAIDYES = await mk('Yes', 'Franklyn', 70, 50);
ok('fixtures: four orders', [TEXTME, WAITME, LOCAL, SAIDYES].every((o) => !!o.id));
/* operator-release-b-3 (owner 2026-10-12): while a far order's CONFIRMATION is unsent, the confirmation carries the fee and the
   separate fee text is folded into it (tests/browser/confirmation-with-fee.browser.mjs). This suite is about the SEPARATE fee
   text, which is the path for an order whose confirmation went before the drive was known, so these orders are confirmed by
   phone first (ALREADY HANDLED), exactly as that happens in the field. */
for (const o of [TEXTME, WAITME, LOCAL, SAIDYES]) {
  const c = await api('/api/operator/messages-due', { body: { order_id: o.id, type: 'ACK_SENT', action: 'ALREADY_HANDLED', channel: 'CALL', note: 'phoned the customer', idempotency_key: 'dfeeb-ack-' + o.id } });
  if (c.status !== 200) console.log('   (could not mark ' + o.label + ' confirmed: ' + JSON.stringify(c.data).slice(0, 200) + ')');
}
const sentWait = await api('/api/operator/delivery-fee', { body: { action: 'SENT', order_id: WAITME.id } });
ok('fixture: one fee text already sent (waiting)', sentWait.status === 200 && sentWait.data.quoted_fee_cents === 3000, sentWait);
await api('/api/operator/delivery-fee', { body: { action: 'SENT', order_id: SAIDYES.id } });

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
const js = (s) => chrome.eval(s);
const openTab = (s) => js(`(function(){ var t = document.querySelector('#tabs [data-screen="${s}"]'); if (t) t.click(); window.scrollTo(0,0); return 1; })()`);
const closeAnySheet = () => js(`(function(){ var s = document.getElementById('opSheet');
  if (!s) return 0; var c = s.querySelector('[data-sheet-cancel]'); if (c) c.click(); else s.remove(); return 1; })()`);
const tap = (sel, text) => js(`(function(){
  var all = Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(sel)}));
  var hit = all.filter(function (e) { return ${JSON.stringify(text || '')} === '' || e.innerText.trim().indexOf(${JSON.stringify(text || '')}) === 0; })[0];
  if (!hit) return 'NO_MATCH'; hit.scrollIntoView({ block: 'center' }); hit.click(); return 'OK'; })()`);

/* Geometry of whatever is on screen: nothing sideways, nothing under the bottom navigation. */
const GEO = `(function(){
  var W = window.innerWidth, H = window.innerHeight;
  var tabs = document.getElementById('tabs'); var navTop = tabs && !tabs.hidden ? tabs.getBoundingClientRect().top : H;
  var bad = [];
  Array.prototype.forEach.call(document.querySelectorAll('#main button, #main a, #opSheet button, #opSheet textarea'), function (e) {
    var r = e.getBoundingClientRect(); if (!r.width || !r.height) return;
    if (r.right > W + 1 || r.left < -1) bad.push((e.innerText || e.id || e.tagName).slice(0, 30) + ' sideways');
  });
  return JSON.stringify({ docW: document.documentElement.scrollWidth, W: W, navTop: navTop, bad: bad });
})()`;
const geo = async () => JSON.parse(await js(GEO));
const sheetState = async () => JSON.parse(await js(`(function(){
  var s = document.querySelector('#opSheet .sheet'); if (!s) return JSON.stringify({ open: false });
  var body = document.getElementById('sheetBody');
  var ok = s.querySelector('[data-sheet-ok]'), msg = s.querySelector('#fee_msg');
  var btn = function (t) { return Array.prototype.some.call(s.querySelectorAll('button'), function (b) { return b.innerText.trim().indexOf(t) === 0; }); };
  var sr = s.getBoundingClientRect(); var tabs = document.getElementById('tabs');
  var navTop = tabs && !tabs.hidden ? tabs.getBoundingClientRect().top : window.innerHeight;
  var actions = s.querySelector('.sheet-actions'); var ar = actions ? actions.getBoundingClientRect() : null;
  return JSON.stringify({ open: true, title: s.querySelector('h2').innerText, text: body ? body.innerText : '',
    msg: msg ? msg.value : null, okLabel: ok ? ok.innerText.trim() : null, okIsPrimary: ok ? ok.classList.contains('btn--primary') : null,
    primaries: s.querySelectorAll('.btn--primary').length,
    hasCopy: btn('COPY'), hasMessages: btn('OPEN GOOGLE VOICE'), hasDifferent: btn('Different fee'),
    dropdown: !!s.querySelector('#dq_answer'), outcomes: Array.prototype.map.call(s.querySelectorAll('[data-act="fee-outcome"]'), function (b) { return b.innerText.trim(); }),
    sheetBottom: sr.bottom, actionsBottom: ar ? ar.bottom : null, navTop: navTop, H: window.innerHeight, sw: s.scrollWidth, cw: s.clientWidth });
})()`));
const waitFor = async (fn, n = 40) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await wait(200); } return null; };
const todayText = () => js(`document.getElementById('main') ? document.getElementById('main').innerText : ''`);
/* The long-distance card for a customer: a new order also has its own "acknowledge" card with the name on it,
   so the card is picked by what it says about the fee. */
const cardOf = (name) => js(`(function(){
  document.querySelectorAll('#main details').forEach(function (x) { x.open = true; });
  var all = Array.prototype.slice.call(document.querySelectorAll('.exc'));
  var hit = all.filter(function (e) { var t = e.innerText;
    return t.indexOf(${JSON.stringify(name)}) !== -1 && /long-distance fee|Waiting on|fee$/m.test(t); })[0];
  return hit ? hit.innerText : null; })()`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entry = await js(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    document.getElementById('deviceLabel').value = 'ZZ Feetext ' + ${stamp};
    document.getElementById('secretInput').value = ${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  const SIZES = [{ w: 390, h: 844 }, { w: 320, h: 568 }];
  for (const cfg of SIZES) {
    const tag = cfg.w + 'x' + cfg.h;
    console.log('\n######## ' + tag + ' ########');
    await closeAnySheet();
    await chrome.setViewport(cfg.w, cfg.h);
    await wait(300);

    /* ---------------------------------------------------------------- TODAY: the alert to text */
    await openTab('today');
    const seen = await waitFor(async () => { const t = await todayText(); return t.indexOf('Quillan Z') !== -1 || t.indexOf('Text Quillan') !== -1 ? t : null; }, 40);
    const card = await cardOf('Quillan');
    if (!card) {
      ok(tag + ' TODAY lists the card for the order to text', false, (seen || '').slice(0, 300));
    } else {
      ok(tag + ' TODAY: "Text Quillan Z. the long-distance fee: $20 (total $315)"', /Text Quillan Z\. the long-distance fee: \$20 \(total \$315\)/.test(card), card);
      ok(tag + '   the minutes sit under it', /51 min one way/.test(card), card);
      ok(tag + '   the one main action is TEXT QUILLAN', /TEXT QUILLAN/.test(card) && !/PRICE THIS DELIVERY/.test(card), card);
      ok(tag + '   the old ACCEPTED / EDITED / WAIVED choices are not on the card', !/Yes: long-distance fee|Charge a different|Do not charge for the drive|WAIVE/.test(card), card);
    }
    ok(tag + ' TODAY: no card for the order 44 minutes away', (await cardOf('Elbert')) === null);
    const waitCard = await cardOf('Dariela');
    ok(tag + ' TODAY: the sent one reads "Waiting on Dariela about the $30 fee" with ONE action, WHAT DID DARIELA SAY (the five answers are in the sheet)',
      !!waitCard && /Waiting on Dariela about the \$30 fee/.test(waitCard) && /WHAT DID DARIELA SAY/.test(waitCard) && !['SAID YES', 'SAID NO', 'NO ANSWER'].some((b) => waitCard.indexOf(b) !== -1), waitCard);
    let g = await geo();
    ok(tag + ' TODAY: no sideways scroll, every control on screen', g.docW <= g.W + 1 && g.bad.length === 0, g);
    await chrome.screenshot('dfee-today-' + tag);

    /* ---------------------------------------------------------------- the text sheet */
    const opened = await tap('#main [data-act="fee-text-open"]', 'TEXT QUILLAN');
    ok(tag + ' TEXT QUILLAN opens the sheet', opened === 'OK', opened);
    const sh = await waitFor(async () => { const s = await sheetState(); return s.open && s.msg ? s : null; });
    ok(tag + ' the sheet holds the drafted text with the policy fee and total',
      !!sh && /^Hi (Mr\. Zzfee\w+|[A-Z][a-z]+), this is /.test(sh.msg) && !/^Hi M[rs]\. /.test(sh.msg.replace(/^Hi Mr\. Zzfee\w+/, 'X')) && /Our firewood storage is in Ball Ground, which is about a [^.]+ drive from your home\. Delivery is free within 45 minutes, so there is a \$20 long-distance fee and your total would be \$315\. Does that work for you\? Thank you!$/.test(sh.msg) && !/—/.test(sh.msg), sh && sh.msg);
    ok(tag + '   COPY and OPEN GOOGLE VOICE are there', !!sh && sh.hasCopy && sh.hasMessages, sh);
    ok(tag + '   I SENT IT is the one primary action', !!sh && sh.okLabel === 'I SENT IT' && sh.okIsPrimary && sh.primaries === 1, sh);
    ok(tag + '   "Different fee (Bray)" is a quiet link, and there is no price dropdown', !!sh && sh.hasDifferent && !sh.dropdown, sh);
    ok(tag + '   the sheet buttons are on screen (a sheet covers the navigation by design)', !!sh && (sh.actionsBottom === null || sh.actionsBottom <= sh.H + 1), sh);
    ok(tag + '   nothing sideways', !!sh && sh.sw <= sh.cw + 1 && (await geo()).docW <= cfg.w + 1, sh);
    await chrome.screenshot('dfee-sheet-' + tag);
    await closeAnySheet();

    /* ---------------------------------------------------------------- ORDERS: the place to check */
    await openTab('orders');
    const chips = await waitFor(async () => {
      const t = await js(`(function(){ var c = Array.prototype.map.call(document.querySelectorAll('#feeChips .feechip'), function (b) {
        var r = b.getBoundingClientRect(); return { text: b.innerText.trim(), hot: b.classList.contains('feechip--hot'), h: r.height, right: r.right, left: r.left }; });
        return c.length ? JSON.stringify(c) : null; })()`);
      return t ? JSON.parse(t) : null;
    });
    const dist = (await api('/api/operator/distance')).data;
    ok(tag + ' ORDERS: the two chips, worded exactly, with the server\'s counts',
      !!chips && chips[0].text === 'FEE TEXTS TO SEND (' + dist.to_text + ')' && chips[1].text === 'WAITING FOR AN ANSWER (' + dist.waiting_on_answer + ')', [chips, dist.to_text, dist.waiting_on_answer]);
    ok(tag + '   both counts include ours', dist.to_text >= 1 && dist.waiting_on_answer >= 2, dist);
    ok(tag + '   the chips are thumb sized and on screen', !!chips && chips.every((c) => c.h >= 43 && c.right <= cfg.w + 1 && c.left >= -1), chips);
    ok(tag + '   with something to send, the first is in the attention style', !!chips && chips[0].hot, chips);
    g = await geo();
    ok(tag + '   no sideways scroll on ORDERS', g.docW <= g.W + 1 && g.bad.length === 0, g);
    await chrome.screenshot('dfee-orders-' + tag);

    await tap('#feeChips .feechip', 'FEE TEXTS TO SEND');
    const rowsText = await waitFor(async () => { const t = await js(`(function(){ return Array.prototype.map.call(document.querySelectorAll('#orderList .feerow'), function (r) { return r.innerText.replace(/\\s+/g, ' ').trim(); }).join(' | '); })()`); return t || null; });
    ok(tag + '   tapping the chip lists the orders to text', !!rowsText && /Text Quillan Z\. the long-distance fee: \$20/.test(rowsText), rowsText);
    ok(tag + '   and not the local order', !!rowsText && rowsText.indexOf('Elbert') === -1, rowsText);
    await tap('#orderList .feerow', 'Text Quillan');
    const rs = await waitFor(async () => { const s = await sheetState(); return s.open && s.msg ? s : null; });
    ok(tag + '   a row opens the same TEXT QUILLAN sheet as the TODAY card', !!rs && /^text quillan/i.test(rs.title) && rs.okLabel === 'I SENT IT' && /\$315\b/.test(rs.msg), rs && [rs.title, rs.okLabel]);
    await closeAnySheet();

    await tap('#feeChips .feechip', 'WAITING FOR AN ANSWER');
    const waitRows = await waitFor(async () => { const t = await js(`(function(){ return Array.prototype.map.call(document.querySelectorAll('#orderList .feerow'), function (r) { return r.innerText.replace(/\\s+/g, ' ').trim(); }).join(' | '); })()`); return t || null; });
    ok(tag + '   the waiting chip lists who is being waited on', !!waitRows && /Waiting on Dariela about the \$30 fee/.test(waitRows), waitRows);
    await tap('#orderList .feerow', 'Waiting on Dariela');
    const ws = await waitFor(async () => { const s = await sheetState(); return s.open && s.outcomes && s.outcomes.length ? s : null; });
    ok(tag + '   its row opens the sheet with the five things the customer can say', !!ws && ws.outcomes.length === 5 && ws.okLabel === null, ws && ws.outcomes);
    ok(tag + '   inside the screen, clear of the navigation', !!ws && ws.sw <= ws.cw + 1, ws);
    await closeAnySheet();
    await tap('#feeChips .feechip', 'WAITING FOR AN ANSWER');   // close the list again

    /* ---------------------------------------------------------------- ORDERS at zero: still there, quiet */
    await js(`(function(){ if (!window.__realFetch) window.__realFetch = window.fetch;
      window.fetch = function (u, o) { if (String(u).indexOf('/api/operator/distance') !== -1) return Promise.resolve(new Response(JSON.stringify({ ok: true, orders: [], waiting: 0, to_text: 0, waiting_on_answer: 0 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        return window.__realFetch.apply(window, arguments); }; return 1; })()`);
    await openTab('today'); await wait(300); await openTab('orders');
    const zero = await waitFor(async () => {
      const t = await js(`(function(){ var c = Array.prototype.map.call(document.querySelectorAll('#feeChips .feechip'), function (b) { return { text: b.innerText.trim(), hot: b.classList.contains('feechip--hot') || b.classList.contains('feechip--wait') }; });
        return JSON.stringify(c); })()`);
      const v = JSON.parse(t); return v.length === 2 && v[0].text === 'FEE TEXTS TO SEND (0)' ? v : null;
    }, 30);
    ok(tag + ' ORDERS at zero: "FEE TEXTS TO SEND (0)" is still there, in the quiet style', !!zero && zero[1].text === 'WAITING FOR AN ANSWER (0)' && !zero[0].hot && !zero[1].hot, zero);
    await js(`(function(){ if (window.__realFetch) window.fetch = window.__realFetch; return 1; })()`);
  }

  /* ---------------------------------------------------------------- the whole flow, once, at 390 */
  console.log('\n######## the flow ########');
  await chrome.setViewport(390, 844);
  await closeAnySheet();
  await openTab('today');
  await waitFor(async () => (await cardOf('Quillan')) ? 1 : null, 40);
  await tap('#main [data-act="fee-text-open"]', 'TEXT QUILLAN');
  await waitFor(async () => { const s = await sheetState(); return s.open && s.msg ? s : null; });
  const before = (await api('/api/operator/delivery-fee?view=economics')).data.totals.quotes;
  await js(`(function(){ document.querySelector('#opSheet [data-sheet-ok]').click(); return 1; })()`);
  const after = await waitFor(async () => { const d = (await api('/api/operator/distance')).data; const r = (d.orders || []).find((o) => o.order_id === TEXTME.id); return r && r.phase === 'WAITING' ? r : null; }, 40);
  ok('I SENT IT records the quote at the policy fee and the order moves to waiting', !!after && after.fee_quote && after.fee_quote.quoted_fee_cents === 2000 && after.fee_quote.approved_by === 'POLICY', after && after.fee_quote);
  ok('  one more quote on the record', (await api('/api/operator/delivery-fee?view=economics')).data.totals.quotes === before + 1);
  await waitFor(async () => { const c = await cardOf('Quillan'); return c && /Waiting on Quillan about the \$20 fee/.test(c) ? c : null; }, 40);
  const wc = await cardOf('Quillan');
  ok('TODAY now reads "Waiting on Quillan about the $20 fee" with ONE main action that opens the sheet', !!wc && /Waiting on Quillan about the \$20 fee/.test(wc) && /WHAT DID QUILLAN SAY/.test(wc) && !/SAID YES|SAID NO|NO ANSWER|TEXT QUILLAN/.test(wc), wc);
  /* every card also carries the small "..." task menu (SNOOZE x3, RESOLVE, DON'T ASK AGAIN: notify-deeplink-1), five buttons
     that are not the card's action; the count is of the card's own buttons. */
  const mains = await js(`(function(){ var all = Array.prototype.filter.call(document.querySelectorAll('#main .exc'), function (e) { return /Waiting on Quillan/.test(e.innerText); });
    return JSON.stringify(all.map(function (e) { return { mains: e.querySelectorAll('[data-main="1"]').length, buttons: e.querySelectorAll('button:not([data-act^="task-"])').length, act: (e.querySelector('[data-main="1"]') || {}).getAttribute ? e.querySelector('[data-main="1"]').getAttribute('data-act') : null }; })); })()`);
  const mm = JSON.parse(mains || '[]')[0];
  ok('  one data-main action, and it is fee-text-open (opens the sheet, records nothing)', !!mm && mm.mains === 1 && mm.act === 'fee-text-open' && mm.buttons === 1, mm);
  /* A TAP ON THE HEADLINE opens the sheet and records nothing (today-focus rule). */
  const quoteCount = (await api('/api/operator/delivery-fee?view=economics')).data.totals.accepted;
  await js(`(function(){ var c = Array.prototype.filter.call(document.querySelectorAll('#main .exc'), function (e) { return /Waiting on Quillan/.test(e.innerText); })[0];
    var h = c && c.querySelector('.exc-who'); if (h) { h.scrollIntoView({ block: 'center' }); h.click(); } return 1; })()`);
  const headSheet = await waitFor(async () => { const s = await sheetState(); return s.open && s.outcomes.length === 5 ? s : null; }, 25);
  ok('  a tap on the headline opens the sheet with the five answers', !!headSheet, headSheet);
  ok('  and recorded nothing', (await api('/api/operator/delivery-fee?view=economics')).data.totals.accepted === quoteCount);
  await closeAnySheet();
  await tap('#main [data-act="fee-text-open"][data-id="' + SAIDYES.id + '"]', 'WHAT DID');
  await waitFor(async () => { const s = await sheetState(); return s.open && s.outcomes.length === 5 ? s : null; }, 25);
  const yes = await tap('#opSheet [data-act="fee-outcome"][data-id="' + SAIDYES.id + '"][data-outcome="ACCEPTED"]', 'SAID YES');
  const done = await waitFor(async () => { const o = (await api('/api/operator/orders/' + SAIDYES.id)).data; const x = (o && (o.order || o)) || {}; return x.distance_state === 'FEE_ACCEPTED' ? x : null; }, 40);
  ok('SAID YES puts the fee on the order, beside the wood, once', yes === 'OK' && !!done && done.distance_fee_cents === 5000 && done.amount_due_cents === 29500, done && [done.distance_fee_cents, done.amount_due_cents]);
  await wait(500);
  ok('  and its card is gone from TODAY', (await cardOf('Franklyn')) === null);
  const q = (await api('/api/operator/delivery-fee?view=economics')).data;
  ok('  the learning record counts it accepted', q.totals.accepted >= 1);

  /* ---------------------------------------------------------------- MONEY: the learning view */
  for (const cfg of SIZES) {
    const tag = cfg.w + 'x' + cfg.h;
    await chrome.setViewport(cfg.w, cfg.h);
    await openTab('money');
    const econ = await waitFor(async () => { const t = await js(`(function(){ var md = document.getElementById('moneyDetails'); if (md) md.open = true; var d = document.getElementById('feeEconDetails'); if (!d) return null; d.open = true; return d.innerText; })()`); return t || null; }, 50);
    ok(tag + ' MONEY: LONG-DISTANCE ECONOMICS is there', !!econ && /LONG-DISTANCE ECONOMICS/.test(econ), econ && econ.slice(0, 200));
    ok(tag + '   quotes, acceptance, fee lost, total declines, no response, average fee and minutes, an estimate', !!econ &&
      ['Quotes sent', 'Accepted', 'Fees agreed', 'Said no to the fee', 'Said no to the total', 'No response', 'Average fee', 'Estimated contribution'].every((s) => econ.indexOf(s) !== -1), econ && econ.slice(0, 600));
    ok(tag + '   all five cohorts, each LOW EVIDENCE with so few quotes, and no advice',
      !!econ && ['46 to 55 min', '56 to 65 min', '66 to 75 min', '76 to 90 min', 'Over 90 min'].every((s) => econ.indexOf(s) !== -1) &&
      (econ.match(/LOW EVIDENCE/g) || []).length === 5 && !/RECOMMENDATION:/.test(econ), econ && econ.slice(0, 900));
    ok(tag + '   it says capacity cost is not measured yet', !!econ && /not measured yet/.test(econ));
    const gm = await geo();
    ok(tag + '   no sideways scroll', gm.docW <= gm.W + 1 && gm.bad.length === 0, gm);
    await chrome.screenshot('dfee-money-' + tag);
  }
} finally {
  try { chrome.close(); } catch { /* gone */ }
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
