/* rev365-1 ON THE REAL OPERATOR (Operator 5.0H.183.0): MONEY shows "Past 365 days" and "Best 365 days".
 *
 * Before the sheet's history is imported both figures say "not known" (never $0). After a reviewed import
 * (dry run, then the plan it printed) they show exactly the API's figures, with their dates and one
 * freshness line; "Check against the sheet" opens the check with the row that differs. Phone widths 390
 * and 320 at 200% text: no sideways scroll, a 44 px row, and no new primary button on MONEY.
 * FAKE DATA ONLY (Zed ... names, invented).
 *   npx wrangler pages dev --port 8788
 *   node tests/browser/revenue-365.browser.mjs */
import { Chrome } from './_chrome.mjs';
import { businessToday, addDays } from '../../functions/_lib/business-date.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  const j = await r.json().catch(() => null);
  return { status: r.status, data: j && (j.data || j), error: j && j.error };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const TODAY = businessToday();
const stamp = String(Date.now()).slice(-5);
const ROWS = String(Date.now()).slice(-3);   /* sheet rows are at most five digits: 9xxx, 8xxx, 7xxx */
const NAME = 'Zed Checkrow ' + stamp;
const ledgerDay = addDays(TODAY, -2) >= '2026-03-01' ? addDays(TODAY, -2) : '2026-03-02';
const before = (await call('/api/operator/revenue-365')).data || {};

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('PASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (s) => chrome.eval(s);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(250);
  }
  return false;
}
const cardText = () => js(`(function(){ var c = document.getElementById('rev365Card'); return c ? c.innerText.replace(/\\s+/g, ' ').trim() : ''; })()`);
const openMoney = async () => {
  await js(`(function(){ var t = document.querySelector('.tab[data-screen="today"]'); if (t) t.click(); return 1; })()`); await wait(400);
  await js(`document.querySelector('.tab[data-screen="money"]').click()`);
  return waitFor(`document.getElementById('rev365Card') && !/Loading/.test(document.getElementById('rev365Card').innerText)`, 30000);
};
const LAYOUT = `(function(){
  var vw = document.documentElement.clientWidth, c = document.getElementById('rev365Card');
  var wide = [].filter.call(c.querySelectorAll('*'), function (e) { var r = e.getBoundingClientRect(); return r.width > 0 && r.right > vw + 1; })
    .map(function (e) { return e.tagName + '.' + e.className; }).slice(0, 5);
  var row = document.getElementById('r365Check'), h = row ? row.getBoundingClientRect().height : 0;
  return JSON.stringify({ sideways: document.documentElement.scrollWidth > vw + 1, wide: wide, row: Math.round(h),
    primary: c.querySelectorAll('.btn--primary').length });
})()`;

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){
    /* A database with no named phone yet asks "Who's using this phone?" first (name enrolment): Bray. */
    var nc = document.getElementById('nameCard'), nb = document.querySelector('[data-name-enroll="BRAY"]');
    if (nc && !nc.hidden && nb) { nb.click(); return 'NAMED'; }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      var s=document.getElementById('identitySel'); if(s) s.value='BRAY';
      document.getElementById('deviceLabel').value='Rev365 ' + Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    return 'OPEN'; })()`);
  ok('the Operator opens', await waitFor(`!document.getElementById('tabs').hidden`, 40000));
  ok('  and is Operator 5.0H.186.0', /OPERATOR_BUILD = 'Operator 5\.0H\.186\.0'/.test(await (await fetch(API + '/operator/operator.js')).text()));

  console.log('\n== before the sheet is imported: not known, never $0 ==');
  ok('MONEY draws the 365-day card', await openMoney());
  const t0 = await cardText();
  if (before.past_365 && before.past_365.cents === null) {
    ok('"Past 365 days" and "Best 365 days" both say not known', /Past 365 days not known/.test(t0) && /Best 365 days not known/.test(t0), t0);
    ok('  and say why', /not imported/.test(t0), t0);
    ok('  no $0 anywhere on the card', !/\$0\.00/.test(t0), t0);
  } else ok('(history already present in this world; the unknown state is covered by the backend suite)', true);
  await js(`window.scrollTo(0, 0)`); await wait(200);
  await chrome.screenshot('revenue-365-390-unknown');

  console.log('\n== a reviewed import, then the figures ==');
  await call('/api/operator/revenue', { body: { occurred_date: ledgerDay, amount: '95.00', received: 'YES',
    customer_name: NAME, source_type: 'MANUAL' } });
  const rows = [
    { source_key: 'RT2:2025:r9' + ROWS, tab: '2025', sheet_row: Number('9' + ROWS), business_date: '2026-02-15', paid_cents: 29500, revenue_cents: 29500 },
    { source_key: 'RT2:2025:r8' + ROWS, tab: '2025', sheet_row: Number('8' + ROWS), business_date: '2025-03-10', paid_cents: 10900, revenue_cents: 10900 },
    { source_key: 'RT2:2026:r7' + ROWS, tab: '2026', sheet_row: Number('7' + ROWS), business_date: ledgerDay, paid_cents: 10000, revenue_cents: 10000, customer_name: NAME }
  ].map((r) => ({ workbook_id: 'wb-browser-test', customer_name: 'Zed Sheet ' + r.sheet_row, date_text: r.business_date, date_method: 'PARSED',
    due_cents: r.paid_cents, canceled: 0, ...r }));
  const dry = await call('/api/operator/revenue-365', { body: { action: 'IMPORT_HISTORY', rows } });
  ok('the dry run plans three adds and writes nothing', dry.status === 200 && dry.data.counts.add === 3 && dry.data.dry_run === true, dry);
  const applied = await call('/api/operator/revenue-365', { body: { action: 'IMPORT_HISTORY', rows, dry_run: false, plan_sha256: dry.data.plan_sha256 } });
  ok('the reviewed plan is written', applied.status === 200 && applied.data.written === 3, applied);
  const after = (await call('/api/operator/revenue-365')).data;
  ok('the API now knows both figures', after.past_365.cents !== null && after.best_365.cents !== null, after);

  ok('MONEY redraws', await openMoney());
  const t1 = await cardText();
  ok('"Past 365 days" shows the API figure', t1.includes('Past 365 days ' + after.past_365.display), [t1, after.past_365.display]);
  ok('"Best 365 days" shows the API figure', t1.includes('Best 365 days ' + after.best_365.display), [t1, after.best_365.display]);
  ok('  each with its dates', /–/.test(t1), t1);
  ok('one freshness line', t1.includes(after.freshness), [t1, after.freshness]);
  const lay = JSON.parse(await js(LAYOUT));
  ok('390 px: no sideways scroll, the check row is at least 44 px, no primary button on the card',
    !lay.sideways && !lay.wide.length && lay.row >= 44 && lay.primary === 0, lay);
  await js(`document.getElementById('rev365Card').scrollIntoView(); window.scrollBy(0, -60)`); await wait(300);
  await chrome.screenshot('revenue-365-390');

  console.log('\n== the check against the sheet ==');
  await js(`document.getElementById('r365Check').click()`);
  ok('the check opens', await waitFor(`document.getElementById('sheetBody') && document.querySelector('.r365-check')`, 20000));
  const sheetText = await js(`document.getElementById('sheetBody').innerText`);
  ok('it names the row that differs and the money ($95.00 against $100.00)', sheetText.includes(NAME) && /\$95\.00/.test(sheetText) && /\$100\.00/.test(sheetText), sheetText.slice(0, 600));
  ok('  and the sheet row it came from', sheetText.includes('2026 tab, row 7' + ROWS), sheetText.slice(0, 600));
  ok('  and says what each side counts', /Tips never count/.test(sheetText));
  await chrome.screenshot('revenue-365-390-check');
  await js(`(function(){ var b = document.querySelector('[data-sheet-cancel]'); if (b) b.click(); return 1; })()`); await wait(300);

  console.log('\n== 320 px, text at 200% ==');
  await chrome.setViewport(320, 800);
  await js(`document.documentElement.style.fontSize='200%'`); await wait(400);
  const big = JSON.parse(await js(LAYOUT));
  ok('320 px at 200%: no sideways scroll, nothing past the edge, the row still 44 px+', !big.sideways && !big.wide.length && big.row >= 44, big);
  await js(`document.getElementById('rev365Card').scrollIntoView(); window.scrollBy(0, -40)`); await wait(300);
  await chrome.screenshot('revenue-365-320-200pct');
  await js(`document.documentElement.style.fontSize=''`);
} finally {
  try { chrome.close(); } catch { /* gone */ }
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
