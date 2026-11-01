/* REORDER TEXTS, ONE CUSTOMER AT A TIME (reorder-easy-1, Lyle 2026-10-31: "it is really hard to send reorder texts in
 * the app").
 *
 * As LYLE (the OPERATOR identity), at 390 wide, then 320 wide and 200% text:
 *   - TODAY carries a "Reorder texts" path with the count; REORDERS_DUE is no longer a card in Other things.
 *   - One tap opens the first customer: the full name, "Last order <date> · <package>", the number (tap to call, Copy
 *     number), the suggested text (Mr. + last name, the website alone on the last line), ONE main button "Text Mr. X",
 *     and Copy text / Not now / Doesn't want more / Asked us to stop texting.
 *   - With Messages chosen on Help, Text opens Messages addressed to them with the words filled in (sms: ... body=),
 *     then "Did you send it?"; I sent it records exactly those words once and the next customer slides in.
 *   - Not now passes a customer over for today; Doesn't want more (confirmed) ends it for the season. Nothing is sent.
 *   - A customer who ordered this season is never on it.
 *   - Customer messages' reorder rows offer the same run (REORDER TEXTS: ONE AT A TIME).
 *   - Texted earlier and they answered?: the customers texted with no answer recorded; DOESN'T WANT MORE records it.
 * Screenshots: reorder-easy-01-today-390, -02-customer-390, -03-ask-390, -04-customer-320-200, -05-answers-390.
 *
 *   node tests/browser/reorder-easy.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => {
  try {
    return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite',
      { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
/* Letters, not digits, in the surnames (the greeting reads them); one set per run. */
const tag = stamp.split('').map((d) => 'abcdefghij'[Number(d)]).join('');
const PHONE_BASE = 3000 + (Number(stamp) % 6000);
const phoneOf = (i) => '(555) 016-' + String(PHONE_BASE + i).padStart(4, '0');

const TODAY = (await call('/api/operator/messages?view=reorder-texts')).data.today;
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const seasonOf = (d) => { const y = Number(d.slice(0, 4)), m = Number(d.slice(5, 7)); return m >= 7 ? y : y - 1; };

/* ------------------------------------------------------------- fixtures: made-up customers */
let n = 0;
const customer = (first, last, title, day, { pkg = 'JUNIOR', paid = 29500 } = {}) => {
  const i = ++n;
  const oid = 'ord_rez_' + i + '_' + stamp;
  sql(`INSERT INTO orders (id, canonical_key, customer_name, title, phone, address, package, service, order_status, requested_date, planned_date,
        amount_due_cents, created_at, updated_at, data_mode)
       VALUES (${lit(oid)}, ${lit('rezk' + i + stamp)}, ${lit(first + ' ' + last)}, ${lit(title)}, ${lit(phoneOf(i))}, ${lit((40 + i) + ' Reorder Ridge Rd, Cumming')},
               ${lit(pkg)}, 'STACKED', 'COMPLETED', ${lit(day)}, ${lit(day)}, ${paid}, ${lit(day + 'T15:00:00.000Z')}, ${lit(day + 'T15:00:00.000Z')}, 'PRODUCTION');`);
  sql(`INSERT INTO revenue_entries (id, occurred_date, customer_name, description, amount_cents, received_cents, status, source_type, order_id, data_mode, created_at, updated_at)
       VALUES (${lit('rev_' + oid)}, ${lit(day)}, ${lit(first + ' ' + last)}, 'fixture', ${paid}, ${paid}, 'RECEIVED', 'APP_DELIVERY', ${lit(oid)}, 'PRODUCTION', datetime('now'), datetime('now'));`);
  return { oid, name: first + ' ' + last, last, phone: phoneOf(i) };
};
const LAST_SEASON = addDays(TODAY, -358);
const WADE = customer('Wade', 'Hollister' + tag, 'Mr.', LAST_SEASON);
const RAY = customer('Ray', 'Dunmore' + tag, 'Mr.', addDays(TODAY, -355));
const PAUL = customer('Paul', 'Kesterson' + tag, 'Mr.', addDays(TODAY, -352));
/* Ms. Prewett ordered last season AND this season (a Freshman bundle more than 30 days ago, burned through): the reorder
   rules could ask her again; Lyle's Reorder texts never do. */
const thisSeasonDay = seasonOf(addDays(TODAY, -35)) === seasonOf(TODAY) ? addDays(TODAY, -35) : TODAY;
const CARLA = customer('Carla', 'Prewett' + tag, 'Ms.', addDays(TODAY, -350));
sql(`INSERT INTO orders (id, canonical_key, customer_name, title, phone, address, package, service, order_status, requested_date, planned_date,
      amount_due_cents, created_at, updated_at, data_mode)
     VALUES (${lit(CARLA.oid + '_b')}, ${lit('rezkb' + stamp)}, ${lit(CARLA.name)}, 'Ms.', ${lit(CARLA.phone)}, '44 Reorder Ridge Rd, Cumming',
             'FRESHMAN', 'STACKED', 'COMPLETED', ${lit(thisSeasonDay)}, ${lit(thisSeasonDay)}, 3900, ${lit(thisSeasonDay + 'T15:00:00.000Z')}, ${lit(thisSeasonDay + 'T15:00:00.000Z')}, 'PRODUCTION');`);
/* One more, kept for the 320 / 200% measurement, so the suite never depends on what else is due (a last-season order
   inside the reorder window, like the three above), whatever the dev seed or the hour leaves. Made after
   Ms. Prewett so the fixture numbering (her 44 Reorder Ridge Rd) is unchanged. */
const GLEN = customer('Glen', 'Ashworth' + tag, 'Mr.', addDays(TODAY, -356));
/* Today's batch is wide enough that this run's customers are in it, whatever else the dev seed holds. */
const wide = await call('/api/operator/settings', { body: { key: 'reorder', value: { daily_batch: 200 } } });
eq('the daily batch is the owner\'s setting', wide.status, 200);

const view = (await call('/api/operator/messages?view=reorder-texts')).data;
const inRun = (c) => view.items.concat(view.rest).find((i) => i.order_id === c.oid);
ok('server: last season\'s customers are on Lyle\'s Reorder texts', !!inRun(WADE) && !!inRun(RAY) && !!inRun(PAUL), view.items.map((i) => i.display_name).slice(0, 10));
ok('server: never a customer who ordered this season', !view.items.concat(view.rest).some((i) => i.display_name === CARLA.name));
const wadeRow = inRun(WADE);

/* ------------------------------------------------------------- the browser */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
const waitFor = async (cond, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; };
const PAGE = `(function(){ var p = document.querySelector('#todayRunPg .run'); if (!p) return JSON.stringify({ none: true });
  return JSON.stringify({ kind: p.getAttribute('data-run'), phase: p.getAttribute('data-phase'), order: p.getAttribute('data-order'),
    name: (p.querySelector('.run-name')||{}).textContent || '', last: (document.getElementById('rrLast')||{}).textContent || '',
    tel: (p.querySelector('#ccTel')||{}).textContent || '', words: (document.getElementById('runText')||{}).textContent || '',
    label: (p.querySelector('.run-label')||{}).textContent || '',
    buttons: [].map.call(p.querySelectorAll('.pg-actions button'), function (b) { return b.textContent.trim(); }),
    main: (p.querySelector('.btn-main')||{}).textContent || '', mains: p.querySelectorAll('.btn-main').length }); })()`;
const MEASURE = `(function(){ var vis = function (e) { var s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden') return false;
    var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  var small = [], clipped = [];
  [].forEach.call(document.querySelectorAll('#todayRunPg button, #todayRunPg a'), function (b) {
    if (!vis(b)) return; var r = b.getBoundingClientRect(); if (r.width < 44 || r.height < 44) small.push({ t: (b.textContent || '').trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }); });
  [].forEach.call(document.querySelectorAll('#todayRunPg p, #todayRunPg h1, #todayRunPg .msgcard'), function (e) {
    if (!vis(e)) return; if (e.scrollWidth > e.clientWidth + 2) clipped.push((e.textContent || '').slice(0, 40)); });
  return JSON.stringify({ sideways: document.documentElement.scrollWidth > window.innerWidth + 1, small: small, clipped: clipped }); })()`;
const openAt = async (c) => {
  await js(`window.__hsfOpenPath('reorder', ${JSON.stringify(c.oid)}); 1`);
  return waitFor(`(document.querySelector('#todayRunPg .run[data-run="reorder"][data-phase="item"]')||{getAttribute:function(){}}).getAttribute('data-order') === ${JSON.stringify(c.oid)}`, 30000);
};
const comms = (c, type) => Number(sql(`SELECT COUNT(*) FROM communication_events WHERE type = ${lit(type)} AND idempotency_key LIKE 'repeat:%'
  AND idempotency_key IN (SELECT 'repeat:' || id FROM reorder_opportunities WHERE anchor_order_id = ${lit(c.oid)})`));
const rrState = (c) => sql(`SELECT state || '|' || COALESCE(blocker, '') FROM reorder_opportunities WHERE anchor_order_id = ${lit(c.oid)} ORDER BY created_at DESC LIMIT 1`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='RE Lyle '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as Lyle, at 390 wide', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  /* Nothing leaves this browser: navigation to Messages is logged, the clipboard is captured. Help says Messages. */
  await js(`(function(){ window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = [];
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied.push(t); return Promise.resolve(); } } }); } catch (e) {}
    localStorage.setItem('hsf_operator_texting', 'MESSAGES'); return 1; })()`);

  console.log('\n== TODAY: one path, one tap ==');
  ok('TODAY has a Reorder texts path with a count', await waitFor(`!!document.querySelector('#todayBlocks [data-path="reorder"][data-count]')`, 40000),
    await js(`(document.getElementById('todayBlocks')||{}).getAttribute ? document.getElementById('todayBlocks').getAttribute('data-paths') : null`));
  ok('  and no REORDERS_DUE card in Other things as well', await js(`!document.querySelector('#needsBody [data-act="go-reorders"]')`));
  await chrome.screenshot('reorder-easy-01-today-390');

  console.log('\n== one customer per page ==');
  ok('the path opens at Mr. Hollister', await openAt(WADE), JSON.parse(await js(PAGE)));
  let pg = JSON.parse(await js(PAGE));
  eq('  his full name', pg.name, WADE.name);
  ok('  when he last ordered and what: "Last order <Mon D, YYYY> · Junior"', /^Last order [A-Z][a-z]{2} \d{1,2}, \d{4} · Junior$/.test(pg.last), pg.last);
  ok('  his number, to tap or copy', pg.tel === WADE.phone.replace(/[^0-9]/g, '').replace(/^(\d{3})(\d{3})(\d{4})$/, '$1-$2-$3') &&
    /* Copy number sits beside the number (ccFactsHtml .cc-phone), not in the page's action row. */
    await js(`!!document.querySelector('#todayRunPg .cc-phone [data-act="cc-copy-num"]')`), pg);
  ok('  the suggested text: "Hi Mr. Hollister...", the website alone on the last line', pg.label === 'Suggested text' &&
    /* the server row's words, but for who signs (the suite's API token may not be Lyle's once earlier suites ran) */
    pg.words.replace('this is Lyle with High School', 'this is High School') === wadeRow.draft.replace('this is Lyle with High School', 'this is High School') && new RegExp('^Hi Mr\\. ' + WADE.last + ', this is Lyle with High School Firewood\\.').test(pg.words) &&
    /\n\nhighschoolfirewood\.com$/.test(pg.words), pg.words);
  eq('  ONE main button, "Text Mr. Hollister", and the quiet choices', [pg.mains, pg.main,
    ['Copy text', 'Not now', 'Doesn’t want more', 'Asked us to stop texting'].every((b) => pg.buttons.includes(b))],
    [1, 'Text Mr. ' + WADE.last, true]);
  let m = JSON.parse(await js(MEASURE));
  ok('  at 390: no sideways scroll, nothing under 44 points, nothing clipped', !m.sideways && !m.small.length && !m.clipped.length, m);
  await chrome.screenshot('reorder-easy-02-customer-390');

  await js(`window.__hsfGvLog = []; document.querySelector('#todayRunPg [data-act="run-text"]').click(); 1`);
  ok('Text opens Messages addressed to him with the words filled in', await waitFor(`(window.__hsfGvLog || []).some(function (u) { return /^sms:\\+1\\d{10}[?&]body=/.test(u); })`, 8000),
    await js(`window.__hsfGvLog`));
  const smsUrl = await js(`(window.__hsfGvLog || []).filter(function (u) { return /^sms:/.test(u); })[0] || ''`);
  /* The words on the screen are Lyle's (the browser is enrolled as OPERATOR). The suite's own API token may be another
     identity once earlier suites have run, so the server row's draft can lack "Lyle with"; the screen is the truth here. */
  const wadeWords = pg.words;
  eq('  the link carries exactly the words on the screen', decodeURIComponent(smsUrl.replace(/^sms:\+1\d{10}[?&]body=/, '')), wadeWords);
  ok('  then: Did you send it? (nothing recorded yet)', await waitFor(`!!document.querySelector('#todayRunPg .run[data-run="reorder"][data-phase="ask"]')`, 8000) &&
    comms(WADE, 'REORDER_ASK_SENT') === 0);
  await chrome.screenshot('reorder-easy-03-ask-390');
  await js(`document.querySelector('#todayRunPg [data-act="run-sent"]').click(); 1`);
  let sentN = 0;
  for (let i = 0; i < 60; i++) { sentN = comms(WADE, 'REORDER_ASK_SENT'); if (sentN) break; await wait(300); }
  eq('I sent it records the reorder text once', sentN, 1);
  eq('  with exactly the words he was sent', sql(`SELECT body_text FROM communication_events WHERE idempotency_key = 'repeat:' ||
    (SELECT id FROM reorder_opportunities WHERE anchor_order_id = ${lit(WADE.oid)} ORDER BY created_at DESC LIMIT 1)`), wadeWords);
  ok('  and the next customer slides in', await waitFor(`(function(){ var p = document.querySelector('#todayRunPg .run'); return p && p.getAttribute('data-phase') !== 'ask' && p.getAttribute('data-order') !== ${JSON.stringify(WADE.oid)}; })()`, 15000),
    JSON.parse(await js(PAGE)));

  console.log('\n== Not now, Doesn\'t want more ==');
  ok('Mr. Dunmore\'s page', await openAt(RAY));
  await js(`document.querySelector('#todayRunPg [data-act="run-rr-notnow"]').click(); 1`);
  let st = '';
  for (let i = 0; i < 40; i++) { st = rrState(RAY); if (/NOT_NOW:/.test(st)) break; await wait(300); }
  ok('Not now passes him over for today, nothing sent', st === 'ELIGIBLE|NOT_NOW:' + TODAY && comms(RAY, 'REORDER_ASK_SENT') === 0, st);
  ok('  and he is off today\'s list', await waitFor(`!document.querySelector('#todayRunPg .run[data-order="${RAY.oid}"]')`, 10000) &&
    !(await call('/api/operator/messages?view=reorder-texts')).data.items.some((i) => i.order_id === RAY.oid));

  ok('Mr. Kesterson\'s page', await openAt(PAUL));
  await js(`document.querySelector('#todayRunPg [data-act="run-rr-nomore"]').click(); 1`);
  ok('  Doesn\'t want more asks first', await waitFor(`!!document.querySelector('.float-panel [data-yes]')`, 8000) &&
    /doesn’t want more\?/.test(await js(`document.querySelector('.float-panel').textContent`)));
  await js(`document.querySelector('.float-panel [data-yes]').click(); 1`);
  for (let i = 0; i < 40; i++) { st = rrState(PAUL); if (/^SKIPPED/.test(st)) break; await wait(300); }
  ok('  and ends it for the season, nothing sent', /^SKIPPED/.test(st) && comms(PAUL, 'REORDER_ASK_SENT') === 0, st);

  console.log('\n== they answered an earlier text ==');
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
  await js(`window.__hsfOpenPath('reorder', null); 1`);
  ok('a reorder page offers "Texted earlier and they answered?"', await waitFor(`!!document.querySelector('#todayRunPg [data-act="run-rrw-open"]')`, 20000));
  await js(`document.querySelector('#todayRunPg [data-act="run-rrw-open"]').click(); 1`);
  ok('  which lists Mr. Hollister (texted today, no answer yet)', await waitFor(`!!document.querySelector('#opSheet [data-rrw]') &&
    /${WADE.name}/.test(document.getElementById('opSheet').textContent)`, 10000));
  await js(`(function(){ var row = [].filter.call(document.querySelectorAll('#opSheet [data-rrw]'), function (r) { return r.textContent.indexOf(${JSON.stringify(WADE.name)}) !== -1; })[0];
    row.querySelector('[data-answer="NOT_NOW"]').click(); return 1; })()`);
  for (let i = 0; i < 40; i++) { st = sql(`SELECT state || '|' || COALESCE(response, '') FROM reorder_opportunities WHERE anchor_order_id = ${lit(WADE.oid)} ORDER BY created_at DESC LIMIT 1`); if (/NOT_NOW/.test(st)) break; await wait(300); }
  eq('  DOESN\u2019T WANT MORE records his answer: no more reorder texts this season', st, 'SKIPPED|NOT_NOW');
  await chrome.screenshot('reorder-easy-05-answers-390');
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);

  console.log('\n== phone width and large text ==');
  /* Mr. Ashworth may be in today's batch or in the rest (a batch made earlier today by another suite keeps its size);
     the path opens either, as it opened Mr. Hollister. */
  const rv = (await call('/api/operator/messages?view=reorder-texts')).data;
  const other = rv.items.concat(rv.rest || []).find((i) => i.order_id === GLEN.oid) || rv.items[0] || null;
  if (other) {
    await chrome.setViewport(320, 760);
    await js(`window.__hsfOpenPath('reorder', ${JSON.stringify(other.order_id)}); 1`);
    await waitFor(`!!document.querySelector('#todayRunPg .run[data-run="reorder"][data-phase="item"]')`, 20000);
    await js(`document.documentElement.style.fontSize = '32px'; 1`); await wait(400);
    m = JSON.parse(await js(MEASURE));
    ok('a customer page at 320 wide and 200% text: no sideways scroll, nothing under 44 points, nothing clipped', !m.sideways && !m.small.length && !m.clipped.length, m);
    await chrome.screenshot('reorder-easy-04-customer-320-200');
    await js(`document.documentElement.style.fontSize = ''; 1`);
    await chrome.setViewport(390, 844);
  } else ok('another reorder customer to measure at 320 and 200% text', false, 'none left');

  console.log('\n== Customer messages opens the same run ==');
  await js(`(function(){ location.hash = 'reorders'; return 1; })()`);
  ok('the reorder rows offer REORDER TEXTS: ONE AT A TIME', await waitFor(`!!document.getElementById('msgqRrRun')`, 20000));
  await js(`document.getElementById('msgqRrRun').click(); 1`);
  ok('  which opens one customer per page on TODAY', await waitFor(`!!document.querySelector('#todayRunPg .run[data-run="reorder"]') && !document.getElementById('todayRunPg').hidden`, 20000));
} catch (e) {
  failures++; console.log('FAIL the suite threw: ' + (e && e.stack || e));
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
if (failures) process.exit(1);
