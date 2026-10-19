/* CUSTOMER IDENTITY + MESSAGING CONTROL, IN A REAL BROWSER (customer-messaging-1, 2026-10-06).
 *
 *   OWNER BUG (Bray, live 3d256ca): "the reorder opportunities are going in active orders and not
 *   allowing me to just see active orders." Before this pass, with 3 reorder opportunities the first
 *   active order sat at y=2428 at 390 (usable bottom 786) and y=3000 at 320 (usable bottom 510).
 *
 *   1. ORDERS shows active orders only: no reorder element, and the first active order is on screen
 *      without scrolling, at 390 and 320.
 *   2. TODAY's REORDERS_DUE card and the evening reminder's link (#reorders) open the reorder rows of
 *      the shared customer-message queue.
 *   3. The queue: compact rows (who, kind, why, status, ONE primary action), words behind MORE,
 *      overdue first; at 390 / 320 / 200% text nothing scrolls sideways, nothing hides under the tabs,
 *      every primary is thumb-sized; the scroll position survives a refresh of the list.
 *   4. The title picker: Mr. / Ms. / Not known on the order sheet, and the greeting it produces.
 *   5. Timing: tap -> rows on screen, with the server's own round-trip count.
 *
 *     node tests/browser/customer-messaging.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';

const D1_ROOT = process.env.HSF_D1_DIR || '.wrangler/state';
const DB_FILE = (() => {
  try { return globSync(D1_ROOT + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; }
  catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra).slice(0, 600) : '')); return false; }
  passes++; console.log('PASS ' + label); return true;
}
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  const j = await res.json().catch(() => null);
  return { status: res.status, data: j && (j.data || j) };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
/* the BUSINESS day (America/New_York), not the UTC date: after 8 PM Eastern the UTC date is already tomorrow's, and
   "tomorrow" below would be the server's day after tomorrow (the server judges due and waiting by the Georgia day) */
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const shift = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 86400000).toISOString().slice(0, 10);
const chrome = await Chrome.launch('tests/browser/artifacts');
const js = (e) => chrome.eval(e);
const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(expr)) return true; await wait(250); } return false; };

/* ------------------------------------------------------------------ the world */
const made = async (o) => (await api('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'cm-' + stamp + '-' + o.key,
  customer_name: o.name, title: o.title || null, phone: o.phone, address: o.key + ' Zz Msg Way, Cumming', service: 'STACKED',
  requested_date: o.date, items: [{ package: 'JUNIOR', quantity: 1 }] } })).data.order_id;
/* Three past paid customers due a reorder text (last season, in the app). */
for (const [i, first, last] of [[1, 'Rita', 'Cmreorder' + stamp], [2, 'Sam', 'Cmreordtwo' + stamp], [3, 'Tess', 'Cmreordthree' + stamp]]) {
  const ordered = shift(today, -362 + i), delivered = shift(today, -360 + i);
  const id = await made({ key: 'rr' + i, name: first + ' ' + last, title: i === 1 ? 'Ms.' : null, phone: '(678) 555-01' + (60 + i), date: delivered });
  sql(`UPDATE orders SET created_at = ${lit(ordered + 'T15:00:00.000Z')} WHERE id = ${lit(id)}`);
  sql(`UPDATE raw_order_sources SET source_timestamp = ${lit(ordered + 'T15:00:00.000Z')} WHERE canonical_order_id = ${lit(id)}`);
  await api('/api/operator/past-delivery', { body: { order_id: id, delivered_on: delivered, payment_state: 'PAID', payment_method: 'CASH',
    reason: 'customer-messaging fixture: last season' } });
}
/* Two active orders next week, and one tomorrow with no approved plan. */
const active1 = await made({ key: 'a1', name: 'Andy Cmactive' + stamp, phone: '(678) 555-0171', date: shift(today, 5) });
await made({ key: 'a2', name: 'Bea Cmactivetwo' + stamp, phone: '(678) 555-0172', date: shift(today, 5) });
const waiting = await made({ key: 'w1', name: 'Walt Cmwaiting' + stamp, title: 'Mr.', phone: '(678) 555-0173', date: shift(today, 1) });
/* Follow-ups: deliveries recorded 1 to 6 days ago, so the list has overdue and due-today rows. */
const follow = [];
for (const [i, first, title] of [[1, 'Nancy', null], [2, 'dave', 'Mr.'], [3, 'Olive', 'Ms.'], [4, 'Pete', null]]) {
  const d = shift(today, -i - (i > 2 ? 2 : 0));
  const id = await made({ key: 'f' + i, name: first + ' Cmfollow' + i + stamp, title, phone: '(678) 555-018' + i, date: d });
  await api('/api/operator/past-delivery', { body: { order_id: id, delivered_on: d, payment_state: 'PAID', payment_method: 'CASH',
    reason: 'customer-messaging fixture: a recent delivery' } });
  follow.push(id);
}
/* A customer who said STOP: suppressed, so no TEXT button anywhere (owner burden fix 2026-10-06). */
const stopped = await made({ key: 'stop1', name: 'Stu Cmstopped' + stamp, phone: '(678) 555-0191', date: shift(today, -2) });
await api('/api/operator/past-delivery', { body: { order_id: stopped, delivered_on: shift(today, -2), payment_state: 'PAID', payment_method: 'CASH',
  reason: 'customer-messaging fixture: a customer who said STOP' } });
await api('/api/operator/repeat-revenue', { body: { phone: '(678) 555-0191', action: 'STOP', text: 'STOP' } });
const q0 = await api('/api/operator/messages');
ok('the world: the queue has reorders, follow-ups and a day waiting on its plan',
  (q0.data.items || []).some((i) => i.type === 'REORDER') && (q0.data.items || []).some((i) => i.type === 'FOLLOW_UP') &&
  (q0.data.items || []).some((i) => i.order_id === waiting && i.status === 'WAITING_ON_PLAN'), q0.data && q0.data.counts);
ok('  and reports its own server cost', q0.data.perf && typeof q0.data.perf.d1_round_trips === 'number', q0.data.perf);

try {
  await chrome.setViewport(390, 844);
  /* An iPhone, so the TEXT link is built the way iOS Messages reads it (sms:<number>&body=...). */
  await chrome.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) ' +
    'AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){ var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = 'OPERATOR';
    document.getElementById('deviceLabel').value = 'Messaging ' + ${JSON.stringify(stamp)}; document.getElementById('newPin').value = '3131';
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)}; document.getElementById('enrollBtn').click(); return 1; })()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 30000));

  /* ---------------------------------------------------------- 1. ORDERS is active orders only */
  console.log('\n== 1. ORDERS shows active orders only (owner bug 2026-10-06) ==');
  for (const [w, h] of [[390, 844], [320, 568]]) {
    await chrome.setViewport(w, h);
    await js(`(function(){ var t = document.querySelector('#tabs [data-screen="orders"]'); if (t) t.click(); window.scrollTo(0, 0); return 1; })()`);
    await waitFor(`!!document.querySelector('#orderList .rowcard')`, 20000);
    await wait(600);
    const m = JSON.parse(await js(`(function(){
      var tabs = document.getElementById('tabs'); var tabTop = tabs ? tabs.getBoundingClientRect().top : innerHeight;
      var first = document.querySelector('#orderList .rowcard'); var f = first ? first.getBoundingClientRect() : null;
      return JSON.stringify({ reorderEl: !!document.querySelector('#reorderCard, #main [data-rr], #main [data-msgq], #main .rr-draft'),
        reorderWords: /reorder/i.test(document.getElementById('main').innerText),
        firstTop: f ? Math.round(f.top) : null, tabTop: Math.round(tabTop),
        sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth }); })()`));
    ok(w + 'px: no reorder element and no reorder words on ORDERS', !m.reorderEl && !m.reorderWords, m);
    ok(w + 'px: the first active order is on screen without scrolling (top ' + m.firstTop + ' < tab bar ' + m.tabTop + ')',
      m.firstTop !== null && m.firstTop < m.tabTop, m);
    ok(w + 'px: nothing scrolls sideways', !m.sideways, m);
    await chrome.screenshot('after-orders-' + w);
  }
  ok('ORDERS still lists our active order', await js(`/Cmactive${stamp}/.test(document.getElementById('orderList').innerText)`));
  await chrome.setViewport(390, 844);

  /* ---------------------------------------------------------- 2. the ways in */
  console.log('\n== 2. TODAY\'s card and the reminder link open the reorder rows ==');
  await js(`(function(){ var t = document.querySelector('#tabs [data-screen="today"]'); if (t) t.click(); return 1; })()`);
  const hasCard = await waitFor(`(function(){ var b = document.querySelector('[data-act="go-reorders"]');
    if (!b) { var d = document.querySelectorAll('#main details'); for (var i = 0; i < d.length; i++) d[i].open = true; b = document.querySelector('[data-act="go-reorders"]'); }
    return !!b; })()`, 30000);
  ok('TODAY carries the REORDERS_DUE card', hasCard);
  if (hasCard) {
    ok('  whose button says what it opens', await js(`/OPEN REORDER TEXTS/.test(document.querySelector('[data-act="go-reorders"]').textContent)`));
    await js(`document.querySelector('[data-act="go-reorders"]').click()`);
    ok('  and lands on the reorder rows of the customer messages, not ORDERS',
      await waitFor(`!!document.querySelector('.msgq-head') && !!document.querySelector('[data-msgq^="REORDER"][data-landed="1"]')`, 20000));
  }
  await js(`(function(){ var t = document.querySelector('#tabs [data-screen="today"]'); if (t) t.click(); return 1; })()`);
  await wait(1500);
  await js(`(function(){ location.hash = 'reorders'; return 1; })()`);
  ok('the evening reminder\'s link (#reorders) lands on the reorder rows',
    await waitFor(`!!document.querySelector('.msgq-head') && !!document.querySelector('[data-msgq^="REORDER"][data-landed="1"]')`, 20000));
  ok('  showing only reorder texts, with a way to see every message', await js(`/Showing reorder texts/.test(document.getElementById('main').innerText) &&
    !document.querySelector('[data-msgq^="FOLLOW_UP"]') && !!document.querySelector('[data-act="msgq-all"]')`));
  ok('  and ORDERS is not lit', await js(`!(document.querySelector('.tab--on') && document.querySelector('.tab--on').getAttribute('data-screen') === 'orders')`));
  await chrome.screenshot('messages-reorders-390');

  /* ---------------------------------------------------------- 3. the queue */
  console.log('\n== 3. one compact row per message, one action each ==');
  await js(`(function(){ location.hash = 'messages'; return 1; })()`);
  const t0 = Date.now();
  const rendered = await waitFor(`document.querySelectorAll('.msgq-row').length > 0`, 20000);
  const renderMs = Date.now() - t0;
  ok('the customer messages open', rendered);
  console.log('   tap -> rows on screen: ' + renderMs + ' ms locally (server round trips ' + (q0.data.perf && q0.data.perf.d1_round_trips) + ')');
  const shape = JSON.parse(await js(`(function(){
    var rows = Array.prototype.slice.call(document.querySelectorAll('.msgq-row'));
    var groups = Array.prototype.map.call(document.querySelectorAll('.msgq-group'), function (g) { return g.getAttribute('data-bucket'); });
    return JSON.stringify({ n: rows.length, groups: groups,
      onePrimary: rows.every(function (r) { return r.querySelectorAll('.msgq-act .btn--primary').length <= 1; }),
      wordsHidden: rows.every(function (r) { var m = r.querySelector('.msgq-more'); return !m || m.hidden; }),
      tallest: Math.max.apply(null, rows.map(function (r) { return Math.round(r.getBoundingClientRect().height); })),
      waiting: !!document.querySelector('[data-msgq-status="WAITING_ON_PLAN"]') && /WAITING ON APPROVED PLAN/.test(document.getElementById('main').innerText),
      follow: document.querySelectorAll('[data-followup]').length,
      firstFollowGreets: (function () { var r = document.querySelector('[data-followup]'); return r ? r.innerText : ''; })() }); })()`));
  ok('every row has at most ONE primary action', shape.onePrimary, shape);
  /* QUIET CARDS (release-c-1, owner 2026-10-16: the message cards "look a little busy"). On the card: the name and the
     number (tap to copy) on one line, then the kind of message and when it is due, in plain words; a status pill only
     when something is wrong; why it is due, behind MORE with everything else. */
  const quiet = JSON.parse(await js(`JSON.stringify((function(){
    var rows = Array.prototype.slice.call(document.querySelectorAll('.msgq-row'));
    var visiblePills = function (r) { return Array.prototype.filter.call(r.querySelectorAll('.pill'), function (p) { return !p.closest('.msgq-more'); }); };
    return {
      noReadyPill: rows.every(function (r) { return !visiblePills(r).some(function (p) { return /^(READY|NEEDS APPROVAL)$/.test(p.textContent.trim()); }); }),
      noTypePill: rows.every(function (r) { return !r.querySelector('.rowcard-top .pill'); }),
      kindPlain: rows.every(function (r) { var k = r.querySelector('.msgq-why .msgq-kind'); return !!k && !k.closest('.pill') && /^[A-Z][a-z]/.test(k.textContent); }),
      numberOnTop: rows.filter(function (r) { return !!r.querySelector('.msgq-num'); }).every(function (r) { return !!r.querySelector('.rowcard-top .msgq-num'); }),
      numbers: document.querySelectorAll('.msgq-row .rowcard-top .msgq-num').length,
      whyBehindMore: rows.every(function (r) { var d = r.querySelector('.msgq-due'); return !d || !!d.closest('.msgq-more'); }),
      whyKept: document.querySelectorAll('.msgq-row .msgq-more .msgq-due').length,
      wrongStillShown: !!document.querySelector('.msgq-row .msgq-why [data-status="WAITING_ON_PLAN"]'),
      visibleLines: Math.max.apply(null, rows.map(function (r) { return Array.prototype.filter.call(r.children, function (c) { return !c.hidden && !c.classList.contains('msgq-more'); }).length; }))
    }; })())`));
  ok('  quiet cards: no READY / NEEDS APPROVAL pill and no type pill on the card', quiet.noReadyPill && quiet.noTypePill, quiet);
  ok('  the kind of message in plain words ("Day-after check-in", "Day before")', quiet.kindPlain, quiet);
  ok('  the number on the name line, tap to copy, on every row that has one (' + quiet.numbers + ')', quiet.numberOnTop && quiet.numbers > 0, quiet);
  ok('  why it is due is kept, behind MORE (' + quiet.whyKept + ' rows)', quiet.whyBehindMore && quiet.whyKept > 0, quiet);
  ok('  what is wrong still shows on the card (WAITING ON APPROVED PLAN)', quiet.wrongStillShown, quiet);
  ok('  three things on a card: who, what and when, the actions', quiet.visibleLines <= 3, quiet);
  ok('  and the words are behind MORE, so rows stay compact', shape.wordsHidden, shape);
  ok('  no row is taller than a quarter of a 390 screen (' + shape.tallest + 'px)', shape.tallest <= 230, shape);
  /* owner 2026-10-06: what blocks today's deliveries first, then overdue, due today, upcoming. */
  ok('  blocking today first, then overdue, due today, upcoming', (function () {
    const r = { BLOCKING: -1, OVERDUE: 0, TODAY: 1, UPCOMING: 2 }; const g = shape.groups;
    return g.every((x, i) => i === 0 || r[g[i - 1]] <= r[x]); })(), shape.groups);
  ok('  tomorrow\'s unapproved delivery says WAITING ON APPROVED PLAN', shape.waiting, shape);
  ok('  and it sits in the blocking group, above every overdue follow-up', shape.groups[0] === 'BLOCKING' &&
    await js(`!!document.querySelector('[data-bucket="BLOCKING"] [data-msgq-status="WAITING_ON_PLAN"]')`), shape.groups);
  ok('  every follow-up we made is a row', shape.follow >= 4, shape);
  await chrome.screenshot('messages-390');

  /* ONE TEXT BUTTON, AND IT GOES OUT FROM GOOGLE VOICE (owner-review-train-3, owner 2026-10-08: "Lyle texts from the Google
     Voice iPhone app"). TEXT copies the drafted words and opens Google Voice (googlevoice://, else the web messages page);
     opening it records nothing; I SENT IT is asked afterwards; suppressed rows have none. Never sms:. */
  console.log('\n== 3b. TEXT copies the words and opens Google Voice ==');
  {
    const links = JSON.parse(await js(`JSON.stringify(Array.prototype.map.call(document.querySelectorAll('.msgq-row'), function (r) {
      var a = r.querySelector('.msgq-act .msgq-sms'); var t = r.querySelector('.msgq-text');
      return { key: r.getAttribute('data-msgq'), status: r.getAttribute('data-msgq-status'), tag: a ? a.tagName : null,
        href: a ? a.getAttribute('href') : null, label: a ? a.textContent : null, words: t ? t.value : null }; }))`));
    const draftOf = (k) => (links.find((l) => l.key === k) || {}).words;
    const texty = links.filter((l) => l.tag);
    ok('every sendable row has a TEXT button (' + texty.length + ' of ' + links.length + ')',
      texty.length >= 6 && links.every((l) => l.tag || l.status === 'WAITING_ON_PLAN' || l.status === 'STALE' || !draftOf(l.key)), links);
    ok('  a button, not an sms: link (Messages is never opened)', texty.every((l) => l.tag === 'BUTTON' && !l.href), texty.map((l) => [l.tag, l.href]));
    ok('  a row waiting on its plan has no TEXT (no words yet)', links.filter((l) => l.status === 'WAITING_ON_PLAN').every((l) => !l.tag));
    ok('a suppressed customer (STOP) has no row and no TEXT button', !links.some((l) => l.key === 'FOLLOW_UP:' + stopped) &&
      !(await js(`!!document.querySelector('a[href^="sms:"]')`)));
    /* operator-redesign-1 (owner 2026-10-18: the "Sent and Skipped" section "looks bad"): who asked HSF to stop is ONE row,
       "Don't text", at the end of Sent and skipped; it opens the names, words only, nothing to send. */
    await js(`(function(){ var d = document.getElementById('msgqHistory'); if (d) d.open = true; return 1; })()`);
    ok('  and is listed under Don\u2019t text, as words only', await waitFor(`!!document.getElementById('msgqDontText')`, 15000) &&
      await js(`(function(){ document.getElementById('msgqDontText').click(); var p = [].filter.call(document.querySelectorAll('.float-panel'), function (x) { return /Don\u2019t text/.test(x.textContent); })[0];
        var okk = !!p && /Cmstopped/.test(p.textContent) && !p.querySelector('.msgq-sms, [data-act="msgq-text"]'); if (p) p.querySelector('button').click(); return okk; })()`));
    await js(`(function(){ var d = document.getElementById('msgqHistory'); if (d) d.open = false; return 1; })()`);
    /* Tapping TEXT: the clipboard gets the words and the app is asked for Google Voice (a test has neither app; the page records where it would go). */
    await js(`(function(){ window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = null;
      try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied = t; return Promise.resolve(); } } }); } catch (e) {}
      return 1; })()`);
    const fkey = 'FOLLOW_UP:' + follow[0];
    await js(`(function(){ var r = document.querySelector('[data-msgq="${fkey}"]'); r.scrollIntoView({ block: 'center' }); r.querySelector('.msgq-sms').click(); return 1; })()`);
    /* TEXT is TWO STEPS (owner-review-train-3 C3): the number first, then the message. */
    ok('tapping TEXT opens step 1: the customer and the number, large, with COPY NUMBER', await waitFor(`!!document.querySelector('#gvSheet[data-gv-step="1"] #gvCopyNumber') && /\\d{3}-\\d{3}-\\d{4}/.test(document.getElementById('gvNumber').textContent)`, 5000), await js(`(document.getElementById('gvSheet')||{}).innerText`));
    ok('  and nothing has been copied or opened yet', (await js(`window.__copied`)) === null && (await js(`window.__hsfGvLog.length`)) === 0);
    await js(`document.getElementById('gvNext').click()`);
    ok('  step 2 shows exactly the drafted words', await waitFor(`!!document.getElementById('gvMsg') && document.getElementById('gvMsg').value === document.querySelector('[data-msgq="${fkey}"] .msgq-text').value`, 5000));
    await js(`document.getElementById('gvCopyOpen').click()`);
    ok('COPY MESSAGE & OPEN GOOGLE VOICE copies exactly the drafted words', await waitFor(`window.__copied && window.__copied === document.querySelector('[data-msgq="${fkey}"] .msgq-text').value`, 5000), await js(`window.__copied`));
    ok('  and opens the Google Voice app (googlevoice://), never sms:', await waitFor(`window.__hsfGvLog[0] === 'googlevoice://'`, 5000) && !(await js(`window.__hsfGvLog.some(function (u) { return /^sms:/.test(u); })`)), await js(`window.__hsfGvLog`));
    ok('  and when the app does not take over, the Google Voice web page is the fallback', await waitFor(`window.__hsfGvLog.indexOf('https://voice.google.com/u/0/messages') !== -1`, 5000), await js(`window.__hsfGvLog`));
    ok('  the sheet stays up with the number on it, and no "Did you send it?" yet', await js(`!!document.querySelector('#gvSheet[data-gv-step="done"] #gvNumber') && !/Did you send it/i.test(document.body.innerText)`));
    const ev0 = (await api('/api/operator/comms?order_id=' + follow[0])).data.events || [];
    ok('  and opening Google Voice recorded nothing', !ev0.some((e) => e.type === 'FOLLOW_UP_SENT'), ev0.map((e) => e.type));
    await js(`document.getElementById('gvDone').click()`);
    await wait(400);
    ok('  DONE, and only then, asks "Did you send it?"', await waitFor(`/Did you send it/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 5000));
    const ev = (await api('/api/operator/comms?order_id=' + follow[0])).data.events || [];
    ok('  and still nothing is recorded until he answers', !ev.some((e) => e.type === 'FOLLOW_UP_SENT'), ev.map((e) => e.type));
    await js(`(function(){ var c = document.querySelector('.float-panel [data-no]'); if (c) c.click(); return 1; })()`);
    await wait(400);
    /* A message that promises (or acknowledges) goes on to the send sheet, which records it with its window. */
    const ackKey = await js(`(function(){ var r = document.querySelector('[data-type="ACK"] .msgq-sms, [data-type="DAY_BEFORE"] .msgq-sms');
      return r ? r.getAttribute('data-key') : ''; })()`);
    if (ackKey) {
      await js(`(function(){ var a = document.querySelector('.msgq-sms[data-key="${ackKey}"]'); a.scrollIntoView({ block: 'center' }); a.click(); return 1; })()`);
      await waitFor(`!!document.getElementById('gvCopyNumber')`, 5000);
      await js(`document.getElementById('gvNext').click(); 1`);
      await waitFor(`!!document.getElementById('gvCopyOpen')`, 5000);
      await js(`document.getElementById('gvCopyOpen').click(); 1`);
      await waitFor(`!!document.getElementById('gvDone')`, 5000);
      await js(`document.getElementById('gvDone').click(); 1`);
      ok('TEXT on an acknowledgment / day-before row opens the send sheet that records I SENT IT', await waitFor(`!!document.getElementById('msgSheet')`, 5000), ackKey);
      await js(`(function(){ var c = document.getElementById('msgClose'); if (c) c.click(); return 1; })()`);
      await wait(400);
    } else ok('an acknowledgment or day-before row exists to check', false);
  }

  /* MORE shows the greeting and the words. */
  const daveKey = 'FOLLOW_UP:' + follow[1];
  await js(`(function(){ var r = document.querySelector('[data-msgq="${daveKey}"]'); r.scrollIntoView({ block: 'center' }); r.querySelector('[data-act="msgq-expand"]').click(); return 1; })()`);
  await wait(400);
  const dave = JSON.parse(await js(`(function(){ var r = document.querySelector('[data-msgq="${daveKey}"]');
    return JSON.stringify({ greet: (r.querySelector('.msgq-more .rowcard-meta strong') || {}).textContent || '',
      text: (r.querySelector('.msgq-text') || {}).value || '', name: (r.querySelector('.rowcard-top strong') || {}).textContent || '' }); })()`));
  ok('"dave" with Mr. recorded is greeted "Mr. Cmfollow2..." and capitalized in the list', /^Mr\. Cmfollow2/.test(dave.greet) && /^Dave Cmfollow2/.test(dave.name), dave);
  ok('  and the words open with that greeting, signed by Lyle', /^Hi Mr\. Cmfollow2\d+, this is Lyle with High School Firewood\. /.test(dave.text) && !/Thanks,/.test(dave.text), dave.text.slice(0, 80));
  await chrome.screenshot('messages-row-open-390');

  /* The owner's own words: saved for both, and the list keeps its place. */
  await js(`window.scrollTo(0, 0)`); await wait(200);
  await js(`(function(){ var r = document.querySelector('[data-msgq="${daveKey}"]'); r.scrollIntoView({ block: 'center' }); return 1; })()`);
  await wait(300);
  const yBefore = await js(`window.scrollY`);
  await js(`(function(){ var r = document.querySelector('[data-msgq="${daveKey}"]'); var t = r.querySelector('.msgq-text');
    t.value = 'Hi Mr. Cmfollow2, this is Lyle. How did the wood work out?'; r.querySelector('[data-act="msgq-save"]').click(); return 1; })()`);
  await wait(2500);
  const yAfter = await js(`window.scrollY`);
  ok('SAVE MY EDIT keeps the place in the list (scroll ' + yBefore + ' -> ' + yAfter + ')', Math.abs(yAfter - yBefore) <= 40, { yBefore, yAfter });
  const edited = (await api('/api/operator/messages')).data.items.find((i) => i.key === daveKey);
  ok('  and the edit is server truth, for Lyle and Bray both', edited && edited.owner_edit && /How did the wood work out/.test(edited.draft), edited);

  /* OPEN THE DAY and come back: the list is where it was (spec 10). */
  await js(`(function(){ var r = document.querySelector('[data-msgq-status="WAITING_ON_PLAN"]'); r.scrollIntoView({ block: 'center' }); return 1; })()`);
  await wait(300);
  const yLeave = await js(`window.scrollY`);
  await js(`document.querySelector('[data-msgq-status="WAITING_ON_PLAN"] [data-act="msgq-day"]').click()`);
  ok('OPEN THE DAY opens the day of a delivery waiting on its plan', await waitFor(`!document.querySelector('.msgq-head')`, 15000));
  await wait(1200);
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'messages-open');
    document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  await waitFor(`document.querySelectorAll('.msgq-row').length > 0`, 20000);
  await wait(800);
  const yBack = await js(`window.scrollY`);
  ok('  and coming back puts the list where it was (' + yLeave + ' -> ' + yBack + ')', Math.abs(yBack - yLeave) <= 60, { yLeave, yBack });

  /* Sizes: 390, 320, and 200% text. */
  for (const [w, h, px] of [[390, 844, null], [320, 568, null], [390, 844, 32], [320, 568, 32]]) {
    await chrome.setViewport(w, h);
    await js(`document.documentElement.style.fontSize = ${px ? `'${px}px'` : `''`}`);
    await wait(700);
    await js(`window.scrollTo(0, document.documentElement.scrollHeight)`);
    await wait(400);
    const m = JSON.parse(await js(`(function(){
      var tabs = document.getElementById('tabs'); var tabTop = tabs.getBoundingClientRect().top;
      var ctrls = Array.prototype.filter.call(document.querySelectorAll('#main button, #main summary, #main textarea'), function (b) {
        var r = b.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
      var last = ctrls[ctrls.length - 1]; var lr = last ? last.getBoundingClientRect() : null;
      var prim = Array.prototype.map.call(document.querySelectorAll('.msgq-act .btn--primary'), function (b) { return Math.round(b.getBoundingClientRect().height); });
      var off = ctrls.filter(function (b) { var r = b.getBoundingClientRect(); return r.right > document.documentElement.clientWidth + 1 || r.left < -1; }).length;
      return JSON.stringify({ sideways: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        lastBottom: lr ? Math.round(lr.bottom) : null, tabTop: Math.round(tabTop), minPrimary: Math.min.apply(null, prim.concat([999])), off: off }); })()`));
    const at = w + 'px' + (px ? ', 200% text' : '');
    ok(at + ': no horizontal scroll', !m.sideways, m);
    ok(at + ': nothing under the bottom tabs at the end of the list', m.lastBottom !== null && m.lastBottom <= m.tabTop + 1, m);
    ok(at + ': no control off the side', m.off === 0, m);
    ok(at + ': every primary action is thumb-sized (44px)', m.minPrimary >= 44, m);
    await chrome.screenshot('messages-' + w + (px ? '-200' : ''));
  }
  await js(`document.documentElement.style.fontSize = ''`);
  await chrome.setViewport(390, 844);

  /* History is deferred: only fetched when opened. */
  ok('history is not on the first read', await js(`/Loading/.test(document.getElementById('msgqHistoryBody').textContent)`));
  await js(`(function(){ var d = document.getElementById('msgqHistory'); d.open = true; return 1; })()`);
  ok('  and loads when opened', await waitFor(`!/Loading/.test(document.getElementById('msgqHistoryBody').textContent)`, 15000));

  /* ---------------------------------------------------------- 4. the title picker */
  console.log('\n== 4. the title picker: Mr. / Ms. / Not known ==');
  await js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'order-edit'); b.setAttribute('data-id', ${JSON.stringify(active1)});
    document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('the order sheet has the picker beside the name', await waitFor(`!!document.querySelector('#sheetBody #o_title')`, 20000));
  const opts = await js(`Array.prototype.map.call(document.querySelectorAll('#o_title option'), function (o) { return o.textContent; }).join('|')`);
  ok('  offering exactly Mr. / Ms. / Not known', opts === 'Not known|Mr.|Ms.', opts);
  ok('  and showing the greeting texts will use (no title: the first name)',
    await js(`/Texts greet them as: Andy/.test(document.querySelector('#sheetBody .name-greet').innerText)`));
  await js(`(function(){ var s = document.getElementById('o_title'); s.value = 'Mr.'; s.dispatchEvent(new Event('change', { bubbles: true })); return 1; })()`);
  await js(`document.querySelector('[data-sheet-ok]').click()`);
  await wait(2500);
  eq('  SAVE stores Mr.', sql(`SELECT title FROM orders WHERE id = ${lit(active1)}`), 'Mr.');
  eq('  and the name exactly as typed', sql(`SELECT customer_name FROM orders WHERE id = ${lit(active1)}`), 'Andy Cmactive' + stamp);
  const truth = (await api('/api/operator/orders/' + active1)).data.name_truth;
  ok('  the greeting is now Mr. + surname', truth && truth.greeting === 'Mr. Cmactive' + stamp, truth);
} finally {
  await chrome.close();
}

function eq(label, a, b) { return ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
