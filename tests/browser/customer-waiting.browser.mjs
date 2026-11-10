/* THE CONFIRMATION TEXT, MOVE TO A DAY AND THE WAITING BOX, ON A PHONE (operator-release-b-3, Operator 5.0H.120.7; owner 2026-10-12).
 *
 * Opens the real Operator app at 390 and 320 wide and holds:
 *
 *   1. ONE CONFIRMATION   the far order's confirmation sheet has exactly one draft (no variant buttons), thanks at the start and at the
 *                         end, the fee sentence, the ask for a time, and never "stacked" / "dumped" / "a closer time"
 *   2. THE WAITING BOX    Customer messages has a WAITING ON CUSTOMERS filter with the count; its rows say who, what, and when it was sent;
 *                         no FOLLOW UP before it is time; TODAY's "more" page carries the same box; nothing sideways
 *   3. MOVE TO A DAY      the order sheet has MOVE TO A DAY; picking a day drafts the owner's text; OPEN GOOGLE VOICE opens the two-step
 *                         sheet; I SENT IT puts the order in the box as a new-day answer
 *   4. THE ANSWER         YES moves the order to the proposed day (and with no window, the order waits on a time window until it is entered)
 *   5. THE FOLLOW-UP      two days on (the test clock), FOLLOW UP appears, its sheet holds a short thanks-first text, I SENT IT records it, and
 *                         the row says the next one is two days away; both owners see the same box
 *
 *   API=http://127.0.0.1:8788 node tests/browser/customer-waiting.browser.mjs */
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { ackDayWords } from '../../functions/_lib/acknowledgment.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7712, count: 1 });
const addDaysTo = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const mk = async (label, first, headers, extra = {}) => {
  const r = await api('/api/operator/orders', {
    headers,
    body: { source_type: 'MANUAL', source_key: 'cwait-' + label + stamp,
      customer_name: first + ' Zzwait' + label + stamp, phone: '(555) 019-' + String(stamp + label.length).slice(-4),
      address: '9 Invented Waiting Ridge ' + label + stamp + ', Dawsonville', service: 'DUMPED',
      requested_date: DAY, source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  return { id: r.data && r.data.order_id, first, label, name: first + ' Zzwait' + label + stamp };
};
const FAR = await mk('Far', 'Cornelius', { 'X-HSF-Test-Road-Minutes': '51', 'X-HSF-Test-Road-Miles': '28' });
const LOCAL = await mk('Local', 'Barnaby', { 'X-HSF-Test-Road-Minutes': '20', 'X-HSF-Test-Road-Miles': '12' });
const MOVE = await mk('Move', 'Quillan', { 'X-HSF-Test-Road-Minutes': '20', 'X-HSF-Test-Road-Miles': '12' });
ok('fixtures: three orders (one far, DUMPED, so the confirmation must not say so)', [FAR, LOCAL, MOVE].every((o) => !!o.id));

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
const js = (s) => chrome.eval(s);
const waitFor = async (fn, n = 40) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await wait(250); } return null; };
const enroll = async (who) => {
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  return js(`(function(){
    /* A database with no named phone yet asks "Who's using this phone?" first (name enrolment): tap the name. */
    var nc = document.getElementById('nameCard'), nb = document.querySelector('[data-name-enroll="' + ${JSON.stringify(who)} + '"]');
    if (nc && !nc.hidden && nb) { nb.click();
      return new Promise(function(r){ setTimeout(function(){ r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); }); }
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = ${JSON.stringify(who)};
    document.getElementById('deviceLabel').value = 'ZZ Waiting ' + ${stamp};
    document.getElementById('secretInput').value = ${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){ r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
};
const tap = (sel, text) => js(`(function(){
  var all = Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(sel)}));
  var hit = all.filter(function (e) { return ${JSON.stringify(text || '')} === '' || e.innerText.trim().indexOf(${JSON.stringify(text || '')}) === 0; })[0];
  if (!hit) return 'NO_MATCH'; hit.scrollIntoView({ block: 'center' }); hit.click(); return 'OK'; })()`);
const geo = () => js(`(function(){ var W = window.innerWidth, bad = [];
  Array.prototype.forEach.call(document.querySelectorAll('#main button, #main a, #opSheet button, #opSheet textarea, #opSheet input'), function (e) {
    var r = e.getBoundingClientRect(); if (!r.width || !r.height) return; if (r.right > W + 1 || r.left < -1) bad.push((e.innerText || e.id || e.tagName).slice(0, 30)); });
  return JSON.stringify({ docW: document.documentElement.scrollWidth, W: W, bad: bad }); })()`).then(JSON.parse);
/* Open Customer messages (the same route the app's own links use). */
const openMessages = async (filter) => {
  await js(`(function(){ if (location.hash === '#messages') location.hash = 'today'; location.hash = 'messages'; return 1; })()`);
  await waitFor(async () => js(`!!document.getElementById('msgqList') && !!document.getElementById('msgqWaitChip')`), 40);
  await wait(600);
  if (filter === 'WAITING') {
    for (let i = 0; i < 4; i++) {
      if (await js(`!!document.getElementById('waitCard')`)) break;
      await js(`(function(){ var b = document.getElementById('msgqWaitChip'); if (b) b.click(); return 1; })()`);
      await waitFor(async () => js(`!!document.getElementById('waitCard')`), 12);
    }
  }
};
const waitRows = () => js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('#main .wait-row'), function (r) {
  return { id: r.getAttribute('data-wait'), kind: r.getAttribute('data-wait-kind'), fu: r.getAttribute('data-follow-up'), text: r.innerText.replace(/\\s+/g, ' ').trim(),
    buttons: Array.prototype.map.call(r.querySelectorAll('button, a.btn'), function (b) { return b.innerText.trim(); }) }; }))`).then(JSON.parse);
let lastDump = '';
const dump = async (what) => { lastDump = '[' + what + '] ' + (await js(`(document.getElementById('main') ? document.getElementById('main').innerText : '').replace(/\\s+/g, ' ').slice(0, 500) + ' | hash=' + location.hash`)); console.log('   ' + lastDump); };
const sheetText = () => js(`(function(){ var s = document.querySelector('#opSheet .sheet'); return s ? s.innerText.replace(/\\s+/g, ' ') : null; })()`);
const closeSheetIf = () => js(`(function(){ var s = document.getElementById('opSheet'); if (!s) return 0; var c = s.querySelector('[data-sheet-cancel]'); if (c) c.click(); else s.remove(); return 1; })()`);

try {
  await chrome.setViewport(390, 844);
  const entry = await enroll('OPERATOR');
  ok('Lyle enrols and the Operator app opens', entry === 'UNLOCKED', { entry });

  /* ------------------------------------------------------------ 1. ONE CONFIRMATION */
  console.log('\n######## the confirmation ########');
  {
    const sugg = (await api('/api/operator/messages-due')).data.due.find((d) => d.order_id === FAR.id);
    ok('the far order\'s confirmation: exactly one draft', !!sugg && sugg.variants.length === 1, sugg && sugg.variants);
    const t = sugg && sugg.suggested_text;
    /* operator-walkthrough-fixes-1 (walkthrough 2026-10-22, finding 14): the confirmation names the delivery day, and the fee
       version keeps the day-before line after the fee sentence (tests/backend/customer-waiting.test.mjs pins the same shape). */
    const dayLine = ('Your delivery is on ' + ackDayWords(DAY) + '.').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    /* fee-text-1 (OWNER/LYLE 2026-11-03): ONE text in Lyle's shape, in paragraphs; it asks only about the fee (no
       earliest/latest question). cash-first-1: we prefer cash, on its own line before the final thanks. */
    ok('  thanks at the start and the end; the package named (not DUMPED); the day; the fee sentence; the day-before line; cash',
      new RegExp("^Hi Cornelius, this is (Lyle with )?High School Firewood\\. First, I want to thank you so much for your order of a Junior! " + dayLine +
        "\n\nSecond, your address is about a 51-minute drive from where we store your firewood in Ball Ground\\. Delivery is free within 45 minutes, so delivery to you has a \\$20 long-distance delivery fee, and your total would be \\$\\d+(\\.\\d\\d)?\\. Does that work for you\\? Just reply YES and we will get you on the schedule\\.\n\n" +
        "We'll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of\\.\n\n" +
        "We prefer cash, paid to your driver once it's delivered\\.\n\nThanks again for choosing High School Firewood!$").test(t || ''), t);
    ok('  never "stacked", "unstacked", "dumped" or "a closer time"', !/stack|dump|closer time/i.test(t || ''), t);
    await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'ack'); b.setAttribute('data-id', ${JSON.stringify(FAR.id)}); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
    const sheet = await waitFor(async () => js(`document.getElementById('msgSheet') && document.getElementById('msgText') ? document.getElementById('msgText').value : null`), 40);
    ok('the text sheet holds that one text (signed as Bray, owner 11/10), and has no variant buttons', !!sheet && sheet.replace('this is Bray with High School', 'this is High School') === t && (await js(`document.querySelectorAll('#msgSheet [data-variant], #msgSheet .variantbtn').length`)) === 0, sheet);
    await js(`document.getElementById('msgSent').click()`);
    ok('I SENT THIS TEXT records it (and the fee as texted)', !!(await waitFor(async () => {
      const row = ((await api('/api/operator/distance')).data.orders || []).find((o) => o.order_id === FAR.id);
      return row && row.phase === 'WAITING' ? row : null; }, 40)));
    await js(`(function(){ var s = document.getElementById('msgSheet'); if (s) s.remove(); return 1; })()`);
  }

  /* ------------------------------------------------------------ the local order's confirmation asks the time too */
  await api('/api/operator/messages-due', { body: { order_id: LOCAL.id, type: 'ACK_SENT',
    body_text: ((await api('/api/operator/messages-due')).data.due.find((d) => d.order_id === LOCAL.id) || {}).suggested_text, idempotency_key: 'cwait-ack-' + LOCAL.id } });

  for (const cfg of [{ w: 390, h: 844 }, { w: 320, h: 568 }]) {
    const tag = cfg.w + 'x' + cfg.h;
    console.log('\n######## ' + tag + ' ########');
    await chrome.setViewport(cfg.w, cfg.h);

    /* ---------------------------------------------------------- 2. THE WAITING BOX */
    await openMessages('WAITING');
    const rows = await waitFor(async () => { const r = await waitRows(); return r.length >= 2 ? r : null; }, 40);
    if (!rows) await dump(tag + ' no rows');
    const far = rows && rows.find((r) => r.id === FAR.id), loc = rows && rows.find((r) => r.id === LOCAL.id);
    /* fee-text-1: the far customer's text asked only about the fee, so only the fee is waited on. */
    ok(tag + ' the WAITING ON CUSTOMERS filter lists the far customer: who, what (the fee only), when it went out', !!far && /Waiting on: Fee answer \(\$20\)/.test(far.text) && !/Time window/.test(far.text) && /sent just now|sent \d+ (minutes?|hours?) ago/.test(far.text), [far, lastDump]);
    ok(tag + '   and the local customer whose confirmation asked for a time', !!loc && /Waiting on: Time window/.test(loc.text), loc);
    ok(tag + '   each row is ONE status line: no sent words, no draft, in the list (the order sheet holds the history)',
      !!far && !!loc && [far, loc].every((r) => !/Thank you|Hi Mr|[Yy]our address is|Just reply|Would .* work/.test(r.text)) && (await js(`document.querySelectorAll('#main .wait-row .wait-fu, #main .wait-row blockquote, #main .wait-row textarea').length`)) === 0, [far && far.text, loc && loc.text]);
    ok(tag + '   no FOLLOW UP yet (it is too soon)', !!far && !!loc && !far.buttons.includes('FOLLOW UP') && !loc.buttons.includes('FOLLOW UP'), [far && far.buttons, loc && loc.buttons]);
    ok(tag + '   the chip carries the count', (await js(`document.getElementById('msgqWaitChip').innerText`)).indexOf('WAITING ON CUSTOMERS · ') === 0);
    const g = await geo();
    ok(tag + '   nothing scrolls sideways', g.docW <= g.W + 1 && g.bad.length === 0, g);
    await chrome.screenshot('cwait-box-' + tag);

    /* TODAY's "more" page carries the box too. */
    await js(`(function(){ location.hash = 'today'; var t = document.querySelector('#tabs [data-screen="today"]'); if (t) t.click(); return 1; })()`);
    await wait(800);
    /* operator-redesign-1: the box is on Other things, under its cards. That path is drawn only when it holds something
       (a card, or a follow-up that is due); with neither, the box is in Customer messages (above) and nowhere else. */
    await wait(1500);
    const more = await js(`(function(){ var b = document.querySelector('#main [data-act="today-more"]'); if (!b) return null; b.click(); return 'OK'; })()`);
    if (more === 'OK') {
      const onToday = await waitFor(async () => js(`(function(){ var c = document.getElementById('waitCard'); return c && !c.closest('.today-off') && !c.closest('[hidden]') && c.getBoundingClientRect().height > 0 ? c.innerText.replace(/\\s+/g, ' ') : null; })()`), 40);
      ok(tag + ' TODAY\'s Other things page shows "Waiting on customers" with the same rows', !!onToday && /waiting on customers/i.test(onToday), [onToday && onToday.slice(0, 300), lastDump]);
    } else {
      ok(tag + ' TODAY has no Other things path (nothing in it is due), so the box is not repeated there', !(await js(`!!document.querySelector('#todayBlocks [data-path="more"]')`)));
    }
    await chrome.screenshot('cwait-today-' + tag);
    await js(`(function(){ var b = document.querySelector('#main [data-act="today-back"], #todayBack'); if (b) b.click(); return 1; })()`);
  }

  /* ------------------------------------------------------------ 3. MOVE TO A DAY */
  console.log('\n######## move to a day ########');
  await chrome.setViewport(390, 844);
  {
    const SUNDAY = (() => { let d = addDaysTo(DAY, 3); while (new Date(d + 'T12:00:00Z').getUTCDay() !== 0) d = addDaysTo(d, 1); return d; })();
    await js(`(function(){ location.hash = 'orders'; var t = document.querySelector('#tabs [data-screen="orders"]'); if (t) t.click(); return 1; })()`);
    await wait(1200);
    // open the order sheet directly through its own button
    await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'order-edit'); b.setAttribute('data-id', ${JSON.stringify(MOVE.id)}); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
    const hasBtn = await waitFor(async () => js(`!!document.querySelector('#opSheet [data-act="newday-open"]')`), 40);
    ok('the order sheet has MOVE TO A DAY', !!hasBtn);
    await tap('#opSheet [data-act="newday-open"]', 'MOVE TO A DAY');
    await waitFor(async () => js(`!!document.getElementById('nd_date')`), 40);
    ok('  the sheet asks for the day and shows no text until there is one', (await js(`document.getElementById('nd_draft').hidden`)) === true);
    await js(`(function(){ var d = document.getElementById('nd_date'); d.value = ${JSON.stringify(SUNDAY)}; d.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
    const msg = await waitFor(async () => js(`(function(){ var m = document.getElementById('nd_msg'); return m && m.value ? m.value : null; })()`), 40);
    const dayWords = new Date(SUNDAY + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });
    ok('  picking Sunday drafts the owner\'s text', msg === 'Hi Quillan, this is Bray with High School Firewood. Thank you for your order! Would ' + dayWords + ' work for your delivery? If so, what\'s the earliest and latest time that works for you? Thanks so much!', msg);
    ok('  no "this weekend", no "if that day doesn\'t work", no stacked/dumped', !/this weekend|doesn.t work|tell us|stack|dump/i.test(msg || ''), msg);
    await tap('#opSheet [data-act="newday-gv"]', 'OPEN GOOGLE VOICE');
    const gv = await waitFor(async () => js(`(function(){ var g = document.getElementById('gvSheet'); return g ? g.getAttribute('data-gv-step') : null; })()`), 20);
    ok('  OPEN GOOGLE VOICE opens the two-step sheet (step 1: the number)', gv === '1', gv);
    await js(`(function(){ var c = document.getElementById('gvCancel'); if (c) c.click(); return 1; })()`);
    await wait(300);
    await js(`document.querySelector('#opSheet [data-sheet-ok]').click()`);
    const rec = await waitFor(async () => {
      const b = (await api('/api/operator/waiting')).data;
      return b.rows.find((r) => r.order_id === MOVE.id && r.kind === 'NEW_DAY') || null; }, 40);
    ok('  I SENT IT records it: the order is in the box as a new-day answer', !!rec && rec.proposed_date === SUNDAY && /New day answer/.test(rec.what), rec);
    ok('  the order itself did not move yet', ((await api('/api/operator/orders/' + MOVE.id)).data.order.planned_date || DAY) !== SUNDAY);
    await chrome.screenshot('cwait-moveday-390');

    /* ---------------------------------------------------------- 4. THE ANSWER */
    await openMessages('WAITING');
    await waitFor(async () => (await waitRows()).some((r) => r.id === MOVE.id), 40);
    const t1 = await js(`(function(){ var r = document.querySelector('#main .wait-row[data-wait=${JSON.stringify(MOVE.id)}]'); var b = r && r.querySelector('[data-act="wait-answer"]'); if (!b) return 'NO_BUTTON'; b.click(); return b.innerText.trim(); })()`);
    if (t1 !== 'THEY ANSWERED') { await dump('move row'); console.log(JSON.stringify(await waitRows())); }
    ok('the row\'s main button is THEY ANSWERED', t1 === 'THEY ANSWERED', [t1, lastDump]);
    await waitFor(async () => js(`!!document.querySelector('#opSheet [data-act="newday-yes"]')`), 40);
    ok('  the sheet offers YES, another day, and NO', (await sheetText() || '').indexOf('YES,') !== -1 && !!(await js(`document.querySelector('#opSheet [data-act="newday-other"]') && document.querySelector('#opSheet [data-act="newday-no"]')`)));
    await js(`document.querySelector('#opSheet [data-act="newday-yes"]').click()`);
    await waitFor(async () => ((await api('/api/operator/orders/' + MOVE.id)).data.order.planned_date === SUNDAY) || null, 40);
    ok('YES moves the order to Sunday', (await api('/api/operator/orders/' + MOVE.id)).data.order.planned_date === SUNDAY);
    const after = await waitFor(async () => { const r = (await api('/api/operator/waiting')).data.rows.find((x) => x.order_id === MOVE.id); return r && r.kind === 'TIME_WINDOW' ? r : null; }, 40);
    ok('  with no window given, the order now waits on a time window', !!after, after);
    await openMessages('WAITING');
    await waitFor(async () => (await waitRows()).some((r) => r.id === MOVE.id && r.kind === 'TIME_WINDOW'), 40);
    await js(`(function(){ var r = document.querySelector('#main .wait-row[data-wait=${JSON.stringify(MOVE.id)}]'); r.querySelector('[data-act="wait-answer"]').click(); return 1; })()`);
    await waitFor(async () => js(`!!document.getElementById('tw_from')`), 40);
    await js(`(function(){ var a = document.getElementById('tw_from'), b = document.getElementById('tw_to'); a.value = '09:00'; b.value = '11:00';
      a.dispatchEvent(new Event('input', { bubbles: true })); b.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#opSheet [data-sheet-ok]').click(); return 1; })()`);
    const saved = await waitFor(async () => { const o = (await api('/api/operator/orders/' + MOVE.id)).data.order; return o.time_window ? o : null; }, 40);
    ok('entering their window saves it on the order', !!saved && /9(:00)?\s*am/i.test(saved.time_window), saved && saved.time_window);
    ok('  and the order leaves the box', !(await api('/api/operator/waiting')).data.rows.some((r) => r.order_id === MOVE.id));
  }

  /* ------------------------------------------------------------ 5. THE FOLLOW-UP (the test clock stands two days on) */
  console.log('\n######## the follow-up ########');
  for (const cfg of [{ w: 390, h: 844 }, { w: 320, h: 568 }]) {
    const tag = cfg.w + 'x' + cfg.h;
    await chrome.setViewport(cfg.w, cfg.h);
    const NOW = Date.now() + 50 * 3600000;
    await js(`(function(){ if (!window.__realFetch) window.__realFetch = window.fetch;
      window.fetch = function (u, o) { var url = String(u);
        if (url.indexOf('/api/operator/waiting') !== -1) {
          if (!o || !o.method || o.method === 'GET') url += (url.indexOf('?') === -1 ? '?' : '&') + 'now_ms=${NOW}';
          else { var b = JSON.parse(o.body || '{}'); b.now_ms = ${NOW}; o = Object.assign({}, o, { body: JSON.stringify(b) }); } }
        return window.__realFetch.call(window, url, o); }; return 1; })()`);
    await openMessages('WAITING');
    const who = cfg.w === 390 ? LOCAL : FAR;   /* the 390 pass sends LOCAL's follow-up, so the 320 pass looks at the far customer's */
    const rows = await waitFor(async () => { const r = await waitRows(); return r.some((x) => x.id === who.id && x.fu === 'DUE') ? r : null; }, 40);
    const loc = rows && rows.find((r) => r.id === who.id);
    ok(tag + ' two days on, ' + who.label.toLowerCase() + ' customer\'s row shows FOLLOW UP', !!loc && loc.buttons.includes('FOLLOW UP') && /FOLLOW-UP DUE/.test(loc.text), loc);
    const g = await geo();
    ok(tag + '   nothing sideways', g.docW <= g.W + 1 && g.bad.length === 0, g);
    await chrome.screenshot('cwait-followup-' + tag);
    if (cfg.w === 390) {
      await js(`(function(){ var r = document.querySelector('#main .wait-row[data-wait=${JSON.stringify(LOCAL.id)}]'); r.querySelector('[data-act="wait-follow"]').click(); return 1; })()`);
      const fm = await waitFor(async () => js(`(function(){ var m = document.getElementById('wait_msg'); return m ? m.value : null; })()`), 40);
      ok(tag + ' the follow-up sheet: short, thanks at the start, the one question again', /^Hi Barnaby, this is Bray with High School Firewood\. Thanks again for your order! Just following up: what's the earliest and latest time that works for your delivery on [A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}\?$/.test(fm || ''), fm);
      await js(`document.querySelector('#opSheet [data-sheet-ok]').click()`);
      const next = await waitFor(async () => { const r = await waitRows(); const x = r.find((y) => y.id === LOCAL.id); return x && x.fu === 'NOT_YET' ? x : null; }, 40);
      ok(tag + ' I SENT IT records it: the row says the next follow-up is two days away, with no FOLLOW UP button', !!next && /Follow-up in 2 days/.test(next.text) && !next.buttons.includes('FOLLOW UP'), next);
    }
    await js(`(function(){ if (window.__realFetch) window.fetch = window.__realFetch; return 1; })()`);
  }

  /* ------------------------------------------------------------ BRAY SEES THE SAME BOX */
  console.log('\n######## Bray ########');
  const bray = await enroll('BRAY');
  ok('Bray enrols on the same phone', bray === 'UNLOCKED', { bray });
  await chrome.setViewport(390, 844);
  await openMessages('WAITING');
  const brayRows = await waitFor(async () => { const r = await waitRows(); return r.length ? r : null; }, 40);
  ok('Bray sees the same customers in the box (shared)', !!brayRows && brayRows.some((r) => r.id === FAR.id) && brayRows.some((r) => r.id === LOCAL.id), brayRows && brayRows.map((r) => r.id));
  await chrome.screenshot('cwait-bray-390');
} catch (e) {
  console.log('FAIL the suite crashed: ' + (e && e.stack || e));
  failures++;
} finally {
  await closeSheetIf().catch(() => 0);
  chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
