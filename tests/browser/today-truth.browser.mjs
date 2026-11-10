/* TODAY'S TWO CARDS SAY WHAT IS TRUE (today-truth-1, owner 2026-11-10).
 *
 * Production, Tuesday 11/10: TODAY showed a RED "Still owed 26 · Money texts to send" while nobody owed HSF a cent (totals
 * 0 customers / $0); all 26 rows were "the driver said they want the review link texted". The owner read it as 26 people
 * owing money. And "Follow-up texts 34", where 33 were deliveries 10 to 23 days old.
 *
 * At 390 wide, as Lyle (OPERATOR), with the two answers the paths read (GET /api/operator/still-owed and
 * /api/operator/messages?view=followups) replaced by a test shim on fetch with production-shaped data (never product
 * code), this asserts:
 *   1. no debt + review links: NO red "Still owed"; a neutral "Review links to text" line counting this week's links,
 *      "Nobody owes money · N older"; it still opens the same Still owed page, where the links are under "Also to send";
 *   2. one real debt + review links: the red "Still owed" counts the debt only, "$345 from 1 customer";
 *   3. Follow-up texts counts what came due this week (the server's `badge`), says how many more are older, and still
 *      opens every one; with none this week it stays on TODAY with no count (demoted, never removed).
 *
 *   node tests/browser/today-truth.browser.mjs
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const health = await fetch(API + '/api/health').then((r) => r.status, () => 0);
if (health !== 200) { console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('NOT RUN — Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(150); } return false; }

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='TT '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as Lyle', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

  /* THE SHIM: the two answers, production-shaped, built from the phone's own business day. Nothing here writes. */
  await js(`(function(){ window.confirm=function(){return false;}; window.prompt=function(){return null;};
    if (window.__ttShim) return 1; window.__ttShim = true; var f = window.fetch;
    var T = HSFBusinessDate.today(), ago = function (n) { return HSFBusinessDate.addDays(T, -n); };
    function link(i, days) { var d = ago(days); return { key: 'REVIEW_LINK:ord_tt' + i, type: 'REVIEW_LINK', order_id: 'ord_tt' + i, revenue_id: null,
      customer: 'Mr. Tester' + i, customer_name: 'Tess Tester' + i, display_name: 'Tess Tester' + i, phone: '(555) 019-00' + (10 + i), delivery_date: d,
      due_date: d, status: 'READY', why_due: 'The driver said they want the review link texted', auto_draft: 'x', draft: 'x',
      primary: { act: 'msgq-text', label: 'TEXT' } }; }
    function owed(scn) {
      /* 11 links from this week (2 to 4 days back), 11 older (9 and 10 days back): production 11/10 after the fix. */
      var links = []; for (var i = 0; i < 22; i++) links.push(link(i, i < 11 ? 2 + (i % 3) : 9 + (i % 2)));
      if (scn === 'debt') {
        var d = ago(1), it = { key: 'UNPAID_AFTER_DELIVERY:rev_tt', type: 'UNPAID_AFTER_DELIVERY', order_id: 'ord_ttd', revenue_id: 'rev_tt',
          customer_name: 'Dana Debtor', display_name: 'Dana Debtor', phone: '(555) 019-0099', delivery_date: d, due_date: d, status: 'READY',
          auto_draft: 'x', draft: 'x', primary: { act: 'msgq-text', label: 'TEXT' } };
        return { ok: true, today: T, totals: { customers: 1, owed_cents: 34500, texts_due: 4, chase_due: 1 },
          owed: [{ revenue_id: 'rev_tt', order_id: 'ord_ttd', customer_name: 'Dana Debtor', delivery_date: d, state: 'UNPAID', state_words: 'not paid',
            owed_cents: 34500, due_cents: 34500, received_cents: 0, days_since: 1, last_text: null, next: { kind: 'UNPAID_AFTER_DELIVERY', due_now: true },
            next_item: it }], other_texts: links.slice(0, 3) };
      }
      return { ok: true, today: T, totals: { customers: 0, owed_cents: 0, texts_due: 22, chase_due: 0 }, owed: [], other_texts: links };
    }
    function row(i, type, days, due) { var d = ago(days); return { key: type + ':ord_tf' + i, type: type, order_id: 'ord_tf' + i, customer_name: 'Finn Follow' + i,
      display_name: 'Finn Follow' + i, phone: '(555) 019-01' + (10 + i), delivery_date: d, due_date: due === undefined ? HSFBusinessDate.addDays(d, 1) : ago(due),
      status: 'READY', days_ago: days, in_badge: false, primary: { act: 'msgq-text', label: 'TEXT' }, draft: 'x' }; }
    function follow(scn) {
      /* Production 11/10 after the fix: no newest-day rows; 28 older; 2 of them (share asks due 2 and 7 days ago) this week. */
      var older = []; for (var i = 0; i < 26; i++) older.push(row(i, i < 10 ? 'FOLLOW_UP' : 'REFERRAL_ASK', 10 + (i % 6), i < 10 ? undefined : 8));
      if (scn !== 'stale') { var a = row(90, 'REFERRAL_ASK', 10, 2), b = row(91, 'REFERRAL_ASK', 16, 7); a.in_badge = b.in_badge = true; older.unshift(a, b); }
      var badge = older.filter(function (r) { return r.in_badge; }).length;
      return { ok: true, today: T, owed: older.length, badge: badge, badge_days: 7, title: older.length + ' older follow-ups', latest_date: null, latest_words: null,
        rows: [], older: { count: older.length, words: older.length + ' older follow-ups', rows: older, skip_days: 7, skippable: [], not_counted: older.length - badge } };
    }
    window.fetch = function (u, o) {
      var s = String(u);
      if (/\\/api\\/operator\\/still-owed/.test(s)) return Promise.resolve(new Response(JSON.stringify(owed(window.__ttOwed)), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      if (/\\/api\\/operator\\/messages\\?view=followups/.test(s)) return Promise.resolve(new Response(JSON.stringify(follow(window.__ttFollow)), { status: 200, headers: { 'Content-Type': 'application/json' } }));
      return f.call(this, u, o);
    }; return 1; })()`);
  const goToday = async () => {
    await js(`(function(){ var c=document.getElementById('opSheet'); if(c) c.remove();
      document.querySelector('.tab[data-screen="money"]').click(); document.querySelector('.tab[data-screen="today"]').click(); return 1; })()`);
    await waitFor(`!!document.getElementById('todayBlocks')`, 20000);
  };
  const PATH = (id) => `(function(){ var b = document.querySelector('#todayBlocks [data-path="${id}"]'); if (!b) return JSON.stringify(null);
    var c = b.querySelector('.path-count');
    return JSON.stringify({ title: (b.querySelector('.path-title')||{}).textContent || '', hint: (b.querySelector('.path-hint')||{}).textContent || '',
      count: c ? c.textContent : null, red: !!(c && /path-count--red/.test(c.className)), dataCount: b.getAttribute('data-count') }); })()`;

  console.log('\n== 1. nobody owes, 22 review links waiting: no red Still owed ==');
  await js(`window.__ttOwed = 'links'; window.__ttFollow = 'week'; 1`);
  await goToday();
  ok('TODAY draws the line', await waitFor(`!!document.querySelector('#todayBlocks [data-path="owed"]')`, 30000));
  const p1 = JSON.parse(await js(PATH('owed')));
  ok('  it is never called Still owed and never red', p1 && p1.title !== 'Still owed' && !p1.red, p1);
  eq('  "Review links to text", counting this week\'s 11', [p1.title, p1.count], ['Review links to text', '11']);
  eq('  and it says nobody owes money, and how many are older', p1.hint, 'Nobody owes money · 11 older');
  await chrome.screenshot('today-truth-01-links-390');
  await js(`document.querySelector('#todayBlocks [data-path="owed"]').click(); 1`);
  ok('  it opens the same Still owed page', await waitFor(`!!document.getElementById('owedList') && !!document.querySelector('#owedList [data-bucket="MONEY_OTHER"]')`, 20000));
  ok('  which says nobody owes, with all 22 under "Also to send"', await waitFor(`/Nobody owes HSF/.test((document.getElementById('owedSummary')||{}).textContent||'') &&
    /Also to send · 22/.test((document.querySelector('#owedList [data-bucket="MONEY_OTHER"] h2')||{}).textContent||'')`, 10000),
    await js(`(document.getElementById('owedSummary')||{}).textContent + ' | ' + ((document.querySelector('#owedList [data-bucket="MONEY_OTHER"] h2')||{}).textContent||'')`));

  console.log('\n== 2. one real debt, 3 review links: red Still owed counts the debt only ==');
  await js(`window.__ttOwed = 'debt'; 1`);
  await goToday();
  ok('TODAY draws Still owed', await waitFor(`/Still owed/.test((document.querySelector('#todayBlocks [data-path="owed"] .path-title')||{}).textContent||'')`, 30000));
  const p2 = JSON.parse(await js(PATH('owed')));
  eq('  red, counting one (the debt), "$345 from 1 customer"', [p2.title, p2.red, p2.count, p2.hint], ['Still owed', true, '1', '$345 from 1 customer']);

  console.log('\n== 3. Follow-up texts counts what came due this week ==');
  const f1 = JSON.parse(await js(PATH('follow')));
  eq('the path counts the server\'s badge (2), not every one owed (28)', [f1.title, f1.count, f1.red], ['Follow-up texts', '2', false]);
  eq('  and says how many more are older', f1.hint, '2 this week · 26 older');
  await js(`window.__ttFollow = 'stale'; 1`);
  await goToday();
  await waitFor(`!document.querySelector('#todayBlocks [data-path="follow"] .path-count')`, 20000);
  const f2 = JSON.parse(await js(PATH('follow')));
  ok('with nothing this week the path stays on TODAY, quiet, with no count', f2 && f2.count === null && f2.dataCount === null && f2.hint === '26 older follow-ups', f2);
  await js(`document.querySelector('#todayBlocks [data-path="follow"]').click(); 1`);
  ok('  and it still opens every one, newest first ("1 of 26")', await waitFor(`(document.getElementById('barCount')||{}).textContent === '1 of 26'`, 20000),
    await js(`(document.getElementById('barCount')||{}).textContent`));
  ok('TODAY at 390: no sideways scroll', !(await js(`document.documentElement.scrollWidth > window.innerWidth + 1`)));
} finally {
  try { chrome.close(); } catch { /* gone */ }
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
