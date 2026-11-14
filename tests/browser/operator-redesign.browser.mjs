/* THE OPERATOR REDESIGN (operator-redesign-1, owner 2026-10-18; Claude Design "HSF Simplified Flows", Operator O1-O9).
 *
 * Bray, as Lyle: TODAY should be "a few clear PATHS he clicks into, each fast and smooth, one at a time / page by page",
 * in this order: Tomorrow's plan, Orders to acknowledge (with the count, one order per page), Follow-up texts (ONE block).
 * Keep "Skip all older than 7 days". NOW and TODAY must not repeat. The texting app is chosen in ONE place (Help) so it
 * can become Quo; no other screen names it. Texts are always sent by a person; I SENT IT is what records them.
 *
 * At 390 x 844, as LYLE (OPERATOR):
 *   O1  TODAY is a title and path blocks in the owner's order, each with its hint and count; no card list on sight;
 *       the quiet "Texts already sent" link at the bottom.
 *   O2  Tomorrow's plan: Day, Driver, Stops, At the barn, and Open the daily plan (PDF).
 *   O3  Orders to answer: one order per page, "1 of 3" in the header, the real draft, Already handled, Text <name>.
 *   O4  Text opens the texting app (the default two-step sheet); back, "Did you send it?"; I sent it records the
 *       confirmation through messages-due (with the fee for a far order) and the next order slides in ("2 of 3").
 *   O6  after the last: "All orders answered." and Next: Follow-up texts (N), one tap straight into it.
 *   O5  Follow-up texts: newest first, "<driver> delivered <day>", Skip (one tap, recorded with a reason, nothing sent),
 *       Skip all older than 7 days (asks; Keep them changes nothing; Skip them records skips).
 *   O7  Texts already sent: grouped by day, full names, one row per person per day; a tap shows the words.
 *   O8  NOW: "On the road", a road problem as a banner with Call <driver>, one row per truck "Stop n of N · name";
 *       no follow-up texts and no daily plan on NOW.
 *   O9  Help: Texting with (Messages / Google Voice / Quo), reorder texts a day, add an order, call Bray, how it works.
 *       With Messages chosen, Text opens sms: with the number and the words.
 * Screenshots (390 x 844): HSF_SHOTS (default tests/browser/artifacts), operator-redesign-O1 ... O9.
 *
 *   node tests/browser/operator-redesign.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync, readFileSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const SHOTS = process.env.HSF_SHOTS || 'tests/browser/artifacts';
mkdirSync(SHOTS, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  const j = await r.json().catch(() => null);
  return { status: r.status, data: j && j.data !== undefined ? j.data : j };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
{
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync('operator/' + f, 'utf8') !== readFileSync('deploy/operator/' + f, 'utf8'); } catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
const TS = new Date().toISOString();

const TODAY = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const D1 = addDays(TODAY, -1), D10 = addDays(TODAY, -10), TOMORROW = addDays(TODAY, 1);

/* ------------------------------------------------------------- fixtures */
/* Other suites' owed texts are dealt with first, so the paths are this suite's. */
{
  const pre = (await call('/api/operator/messages?type=DAY_AFTER')).data.items || [];
  for (const it of pre) {
    for (const [type, status] of [['FOLLOW_UP_SKIPPED', 'SKIPPED'], ['REVIEW_REQUEST_SENT', 'SENT'], ['THANK_YOU_SENT', 'SENT'], ['REFERRAL_ASK_SENT', 'SENT']]) {
      sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
           VALUES (${lit('ce_rdpre_' + type + it.order_id)}, ${lit(it.order_id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(status)},
                   datetime('now'), datetime('now'));`);
    }
  }
  /* A run before this one (same database) leaves its road day and its plan behind: put them away. */
  sql(`UPDATE routes SET status = 'CANCELED' WHERE id LIKE 'rte_rd_%' AND route_date >= date('now', '-1 day');`);
  sql(`UPDATE route_stops SET status = 'CANCELED' WHERE route_id IN (SELECT id FROM routes WHERE id LIKE 'rte_rd_%' AND status = 'CANCELED');`);
  sql(`UPDATE orders SET order_status = 'CANCELED', requested_date = ${lit(D10)}, planned_date = ${lit(D10)} WHERE id LIKE 'ord_rd_%' AND order_status IN ('NEW','ASSIGNED','CANCELED');`);
  const due = (await call('/api/operator/messages-due')).data.due || [];
  for (const m of due.filter((x) => x.kind === 'ACKNOWLEDGMENT' && x.due_status !== 'SENT')) {
    await call('/api/operator/messages-due', { body: { order_id: m.order_id, type: m.type, action: 'ALREADY_HANDLED', note: 'fixture cleanup' } });
  }
}
const driverRow = (id, name, phone) => sql(`INSERT OR IGNORE INTO drivers (id, display_name, phone, active, training_status, driver_tier, role, created_at, updated_at)
  VALUES (${lit(id)}, ${lit(name)}, ${lit(phone)}, 1, 'READY', 1, 'DRIVER', datetime('now'), datetime('now'));`);
const OWEN = 'drv_rd_owen' + stamp, LUKE = 'drv_rd_luke' + stamp;
driverRow(OWEN, 'Owen Redesign', '(555) 014-' + stamp.slice(-4));
driverRow(LUKE, 'Luke Redesign', '(555) 015-' + stamp.slice(-4));
let n = 0;
const LAST = 'Rdz' + stamp;
const order = (first, day, status, extra = {}) => {
  const tag = String(++n);
  const oid = 'ord_rd_' + tag + '_' + stamp;
  sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status, requested_date, planned_date,
        amount_due_cents, created_at, updated_at, data_mode)
       VALUES (${lit(oid)}, ${lit('rdk' + tag + stamp)}, ${lit(first + ' ' + LAST)}, ${lit('(555) 016-' + String((Number(stamp) + n * 37) % 10000).padStart(4, '0'))},
               ${lit(tag + ' Invented Redesign Rd, ' + (extra.town || 'Ball Ground') + ', GA 30107')}, 'JUNIOR', 'STACKED', ${lit(status)}, ${lit(day)}, ${lit(day)},
               19500, datetime('now'), datetime('now'), 'PRODUCTION');`);
  return oid;
};
const route = (drv, day, status, barn) => {
  const rid = 'rte_rd_' + drv + day;
  sql(`INSERT OR IGNORE INTO routes (id, route_date, driver_id, status, version, approved_at, planned_schedule_json, created_at, updated_at)
       VALUES (${lit(rid)}, ${lit(day)}, ${lit(drv)}, ${lit(status)}, 1, datetime('now'), ${lit(JSON.stringify({ starts_at_barn: barn || '3:00 PM' }))}, datetime('now'), datetime('now'));`);
  return rid;
};
const stop = (rid, oid, seq, status, done) => {
  const sid = 'stp_rd_' + seq + '_' + oid;
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, created_at, updated_at)
       VALUES (${lit(sid)}, ${lit(rid)}, ${lit(oid)}, ${seq}, ${lit(status)}, datetime('now'), datetime('now'));`);
  if (done) sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (${lit('ev_rd_' + sid)}, ${lit(sid)}, 'COMPLETE', '{"service":"STACKED"}', ${lit(done + 'T18:00:00.000Z')}, ${lit(done + 'T18:00:00.000Z')});`);
  return sid;
};
/* Follow-ups owed: two delivered yesterday (Owen), two delivered ten days ago (older, skippable). */
const FU = [['Lydia', D1, OWEN], ['Marcus', D1, OWEN], ['Nell', D10, LUKE], ['Opal', D10, LUKE]].map(([f, day, drv]) => {
  const oid = order(f, day, 'COMPLETED');
  stop(route(drv, day, 'APPROVED'), oid, n, 'COMPLETE', day);
  return oid;
});
/* Orders to answer: three new orders, the last one far away (its confirmation carries the long-distance fee). */
const ACK = [];
for (const [first, far] of [['Wade', false], ['Xena', false], ['Yuri', true]]) {
  const r = await call('/api/operator/orders', { headers: far ? { 'X-HSF-Test-Road-Minutes': '80', 'X-HSF-Test-Road-Miles': '64' } : {},
    body: { source_type: 'MANUAL', source_key: 'rd-' + first + stamp, customer_name: first + ' ' + LAST, phone: '(555) 01' + (7 + ACK.length) + '-' + stamp.slice(-4),
      address: stamp.slice(-3) + (ACK.length + 1) + ' Invented Answer Ln, Jasper, GA 30143', service: 'STACKED', requested_date: TOMORROW, source_timestamp: TS,
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
  ACK.push((r.data && r.data.order_id) || null);
  if (!(r.data && r.data.order_id)) console.log('order create said', r.status, JSON.stringify(r.data).slice(0, 300));
}
ok('fixtures: three new orders', ACK.every(Boolean), ACK);
/* On the road today: Owen, two stops, the first one unpaid (a road problem). */
const ROAD = route(OWEN, TODAY, 'APPROVED', '9:00 AM');
const CASSIUS = order('Cassius', TODAY, 'ASSIGNED', { town: 'Ball Ground' }), DORA = order('Dora', TODAY, 'ASSIGNED', { town: 'Jasper' });
const S1 = stop(ROAD, CASSIUS, 1, 'COMPLETE', TODAY), S2 = stop(ROAD, DORA, 2, 'PENDING');
const EXC = 'exc_rd_' + stamp;
sql(`INSERT INTO exceptions (id, route_stop_id, order_id, severity, type, message, resolved, created_at)
     VALUES (${lit(EXC)}, ${lit(S1)}, ${lit(CASSIUS)}, 'CRITICAL', 'UNPAID', 'Customer did not pay', 0, ${lit(new Date(Date.now() - 20 * 60000).toISOString())});`);

/* ------------------------------------------------------------- the browser */
const chrome = await Chrome.launch(SHOTS);
if (!chrome) { console.log('\nNOT RUN — no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
const waitFor = async (cond, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; };
const vis = (sel) => `(function(){var x=document.querySelector(${JSON.stringify(sel)}); if(!x) return false; var b=x.getBoundingClientRect(); return b.height>0 && b.width>0 && !x.closest('[hidden]');})()`;
const text = (sel) => js(`(function(){var x=document.querySelector(${JSON.stringify(sel)}); return x ? x.textContent.replace(/\\s+/g,' ').trim() : null;})()`);
const click = (sel) => js(`(function(){var x=document.querySelector(${JSON.stringify(sel)}); if(!x) return false; x.click(); return true;})()`);
/* A screenshot shows the screen, not a passing toast. */
const shot = async (name) => { await js(`(function(){ var t = document.getElementById('toast'); if (t) t.hidden = true; return 1; })()`); return chrome.screenshot('operator-redesign-' + name); };
const sideways = () => js(`document.documentElement.scrollWidth > window.innerWidth + 1`);

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='Redesign '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  ok('signed in as Lyle', await waitFor(`!document.getElementById('tabs').hidden && document.getElementById('todayLead')`, 40000));
  await js(`(function(){ window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = [];
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied.push(t); return Promise.resolve(); } } }); } catch (e) {}
    return 1; })()`);

  /* ---------------- O8 NOW first, while Owen is on the road ---------------- */
  await click('.tab[data-screen="now"]');
  ok('NOW: titled On the road', await waitFor(`(document.getElementById('nowTitle')||{}).textContent === 'On the road'`));
  ok('NOW: the unpaid stop is a road-problem banner', await waitFor(`!!document.querySelector('#nowProblems [data-problem="${EXC}"]')`, 20000));
  eq('  it says who did not pay', await text(`#nowProblems [data-problem="${EXC}"] .prob-title`), 'Cassius ' + LAST + ' didn\u2019t pay.');
  ok('  with when Owen marked it', /^Owen marked it at \d{1,2}:\d{2} (AM|PM)\.$/.test(await text(`#nowProblems [data-problem="${EXC}"] .prob-line`) || ''),
    await text(`#nowProblems [data-problem="${EXC}"] .prob-line`));
  ok('  and ONE button, Call Owen, to his phone', (await text(`#nowProblems [data-problem="${EXC}"] a.btn-main`)) === 'Call Owen' &&
    /^tel:/.test(await js(`document.querySelector('#nowProblems [data-problem="${EXC}"] a.btn-main').getAttribute('href')`)));
  ok('NOW: Owen is one row, where he is in his day', await waitFor(`!!document.querySelector('#nowList .trk--row[data-driver="${OWEN}"]')`, 20000));
  const where = await text(`#nowList .trk--row[data-driver="${OWEN}"] .trk-where`);
  ok('  "Stop 2 of 2 · <the customer as NOW names them>, Jasper"', /^Stop 2 of 2 · .*Rdz\d+, Jasper$/.test(where || ''), where);
  ok('  a tab has HSF on the left, no back button', !(await js(vis('#backBtn'))) && await js(vis('.bar-id')));
  ok('NOW repeats nothing from TODAY: no follow-up texts, no daily plan, no plan card',
    !(await js(`!!document.querySelector('#main #fuCard, #main .fu-card, #main #dailyPlanCard, #main [data-now-plan]')`)));
  ok('NOW at 390: no sideways scroll', !(await sideways()));
  await shot('O8-now');
  /* The road day is over for the rest of the suite: tomorrow is the plan. */
  sql(`UPDATE routes SET status = 'CANCELED' WHERE id = ${lit(ROAD)};`);
  sql(`UPDATE exceptions SET resolved = 1 WHERE id = ${lit(EXC)};`);
  sql(`UPDATE route_stops SET status = 'CANCELED' WHERE route_id = ${lit(ROAD)};`);
  sql(`UPDATE orders SET order_status = 'CANCELED', requested_date = ${lit(D10)}, planned_date = ${lit(D10)} WHERE id IN (${lit(CASSIUS)}, ${lit(DORA)});`);
  sql(`UPDATE routes SET route_date = ${lit(addDays(TODAY, -30))} WHERE id = ${lit(ROAD)};`);
  /* Tomorrow: Owen, approved, two stops, at the barn 3:00 PM. */
  const TR = route(OWEN, TOMORROW, 'APPROVED', '3:00 PM');
  stop(TR, order('Ezra', TOMORROW, 'ASSIGNED'), 1, 'PENDING'); stop(TR, order('Fay', TOMORROW, 'ASSIGNED'), 2, 'PENDING');

  /* ---------------- O1 TODAY ---------------- */
  await click('.tab[data-screen="today"]');
  ok('TODAY: titled Today', await waitFor(`(document.querySelector('#todayLead .pg-title')||{}).textContent === 'Today'`));
  ok('  the paths arrive', await waitFor(`/answer/.test(document.getElementById('todayBlocks').getAttribute('data-paths')||'') && /follow/.test(document.getElementById('todayBlocks').getAttribute('data-paths')||'')`, 30000));
  const paths = await js(`[].map.call(document.querySelectorAll('#todayBlocks .path'), function (p) { return p.getAttribute('data-path'); })`);
  /* Referral leads (referral-followup-1), Still owed (money-texts-1) and Reorder texts (reorder-easy-1), when any, follow
     these. Reorder texts is there whenever a last-season customer is due today (earlier suites' or the dev seed's), and
     under the weekly cadence (reorder-weekly-1) an unanswered customer stays due until texted. */
  const order3 = paths.filter((p) => p !== 'more' && p !== 'lead' && p !== 'owed' && p !== 'reorder');
  ok('  Reorder texts, when any are due, comes after the follow-up texts and before Other things',
    paths.indexOf('reorder') === -1 || (paths.indexOf('reorder') > paths.indexOf('follow') && (paths.indexOf('more') === -1 || paths.indexOf('reorder') < paths.indexOf('more'))), paths);
  ok('  Still owed, when a money text is due, comes after the follow-up texts and before Other things',
    paths.indexOf('owed') === -1 || (paths.indexOf('owed') > paths.indexOf('follow') && (paths.indexOf('more') === -1 || paths.indexOf('owed') < paths.indexOf('more'))), paths);
  eq('  in the owner\u2019s order: orders to answer first, then the plan, then follow-up texts (owner 2026-10-20)', order3, ['answer', 'plan', 'follow']);
  ok('  Other things, when there is any, comes last', paths.indexOf('more') === -1 || paths.indexOf('more') === paths.length - 1, paths);
  eq('  Orders to answer counts the three', await text('#todayBlocks [data-path="answer"] .path-count'), '3');
  eq('  and says who is first', await text('#todayBlocks [data-path="answer"] .path-hint'), 'Start with Wade');
  /* today-truth-1 (owner 2026-11-10): the count is what came due this week; Nell and Opal (10 days) stay on the path, uncounted. */
  eq('  Follow-up texts counts the two from this week (Nell and Opal, 10 days back, stay on the path uncounted)', await text('#todayBlocks [data-path="follow"] .path-count'), '2');
  eq('  "2 from yesterday"', await text('#todayBlocks [data-path="follow"] .path-hint'), '2 from yesterday');
  ok('  each block is ONE button (the whole block taps)', await js(`[].every.call(document.querySelectorAll('#todayBlocks .path'), function (p) { return p.tagName === 'BUTTON' && !p.querySelector('button'); })`));
  ok('  no customer card, no text and no I SENT IT on TODAY itself',
    !(await js(`[].some.call(document.querySelectorAll('#todayLead .exc, #todayLead .msgq-row, #todayLead .fu-row'), function (x) { return x.getBoundingClientRect().height > 0; })`)));
  ok('  the quiet link: Texts already sent', await js(vis('#todaySentLink')) && (await text('#todaySentLink')) === 'Texts already sent');
  ok('  the header says HSF and Help, no menu', await js(vis('.bar-id')) && (await text('.bar-id')) === 'HSF' && (await text('#menuBtn')) === 'Help' && !(await js(vis('#barMenu'))));
  ok('TODAY at 390: no sideways scroll', !(await sideways()));
  await shot('O1-today');

  /* ---------------- O2 the plan ---------------- */
  await click('#todayBlocks [data-path="plan"]');
  ok('O2: the plan page, Tomorrow\u2019s plan', await waitFor(`!document.getElementById('todayPlanPg').hidden && /plan$/.test(document.getElementById('planTitle').textContent)`));
  ok('  the back button says Today', (await text('#backBtn')) === '\u2039 Today' && await js(vis('#backBtn')));
  ok('  four rows: Day, Driver, Stops, At the barn', await waitFor(`document.querySelector('#planRows[data-state="SENT"]')`, 20000),
    await text('#planSummary'));
  const rows = await js(`[].map.call(document.querySelectorAll('#planRows .lrow'), function (r) { return [r.querySelector('.lrow-l').textContent, r.querySelector('.lrow-v').textContent]; })`);
  eq('  2 stops, and one row per driver: Owen, barn 3:00 PM, 2 stops', rows.filter((r) => r[0] !== 'Day'), [['Stops', '2'], ['Owen Redesign', 'Barn 3:00 PM \u00b7 2 stops']]);
  /* THE ROWS NEVER RUN INTO EACH OTHER (operator-parity-1, owner 2026-10-20 "sloppy and overlap"): at 390, 320 and 200% text
     no two rows of the plan page overlap and nothing in them is clipped. */
  for (const [w, px] of [[390, 16], [320, 16], [390, 32], [320, 32]]) {
    await chrome.setViewport(w, 844);
    await js(`document.documentElement.style.fontSize='${px}px'; window.dispatchEvent(new Event('resize')); 1`);
    await wait(400);
    const geo = JSON.parse(await js(`(function(){ var rs = [].map.call(document.querySelectorAll('#planRows .lrow'), function (r) { var b = r.getBoundingClientRect();
        var kids = [].map.call(r.children, function (k) { var c = k.getBoundingClientRect(); return { l: c.left, r: c.right, t: c.top, b: c.bottom }; });
        return { t: b.top, b: b.bottom, l: b.left, r: b.right, kids: kids, clip: [].some.call(r.querySelectorAll('*'), function (e) { return e.scrollWidth > e.clientWidth + 1; }) }; });
      var over = 0; for (var i = 1; i < rs.length; i++) if (rs[i].t < rs[i - 1].b - 1) over++;
      var inner = 0; rs.forEach(function (r) { var k = r.kids; for (var i = 0; i < k.length; i++) for (var j = i + 1; j < k.length; j++)
        if (k[i].l < k[j].r - 1 && k[j].l < k[i].r - 1 && k[i].t < k[j].b - 1 && k[j].t < k[i].b - 1) inner++; });
      return JSON.stringify({ n: rs.length, over: over, inner: inner, clip: rs.filter(function (r) { return r.clip; }).length,
        out: rs.filter(function (r) { return r.r > innerWidth + 1; }).length, sideways: document.documentElement.scrollWidth > innerWidth + 1 }); })()`));
    ok('  ' + w + ' wide at ' + (px === 16 ? '100' : '200') + '% text: the plan rows do not overlap, run into each other, or clip',
      geo.n >= 3 && geo.over === 0 && geo.inner === 0 && geo.clip === 0 && geo.out === 0 && !geo.sideways, geo);
    if (w === 320 && px === 32) await shot('O2-plan-320-200');
  }
  await js(`document.documentElement.style.fontSize=''; 1`);
  await chrome.setViewport(390, 844);
  await wait(300);
  ok('  Open the daily plan (PDF) opens tomorrow\u2019s packet', await waitFor(`(document.querySelector('#dailyPlanBody [data-act="daily-plan-open"]')||{}).textContent === 'Open the daily plan (PDF)'`, 15000) &&
    (await js(`document.querySelector('#dailyPlanBody [data-act="daily-plan-open"]').getAttribute('data-date')`)) === TOMORROW);
  await shot('O2-plan');
  await click('#backBtn');
  ok('  back goes to TODAY\u2019s paths', await waitFor(`!document.getElementById('todayLead').hidden`));

  /* ---------------- O3 / O4 / O6 orders to answer ---------------- */
  ok('  the Orders to answer block is there to tap', await click('#todayBlocks [data-path="answer"]'));
  ok('O3: one order on the page', await waitFor(`document.querySelector('#todayRunPg .run[data-run="answer"][data-phase="item"]')`, 20000),
    await js(`window.__hsfTodayPaths()`));
  eq('  the header counts it', await text('#barCount'), '1 of 3');
  eq('  the customer', await text('#todayRunPg .run-name'), 'Wade ' + LAST);
  ok('  what they ordered and for which day', /^1 Junior, stacked · \w+day, \w{3} \d+$/.test(await text('#todayRunPg .run-line') || ''), await text('#todayRunPg .run-line'));
  /* WHERE IT CAME FROM, AND WHEN (owner 2026-10-20). */
  ok('  says where the order came from and when', await waitFor(`/^(Came in from .+ · |Entered by hand · |Came in )[A-Z][a-z]{2} \\d{1,2}\\/\\d{1,2} \\d{1,2}:\\d{2} [AP]M$/.test((document.querySelector('#todayRunPg .run-from')||{}).textContent||'')`, 15000),
    await text('#todayRunPg .run-from'));
  const draft = await text('#runText');
  ok('  "The text" is the app\u2019s real draft for Wade (no barn, no em dash)', /Wade|Mr\.|Ms\./.test(draft || '') && !/barn/i.test(draft || '') && !/\u2014/.test(draft || ''), draft);
  ok('  Already handled and Text Wade', (await text('#todayRunPg [data-act="run-handled"]')) === 'Already handled' && (await text('#todayRunPg [data-act="run-text"]')) === 'Text Wade');
  ok('  the screen never names the texting app', !/Google Voice|Messages|Quo/.test(await text('#todayRunPg') || ''));
  ok('O3 at 390: no sideways scroll', !(await sideways()));
  await shot('O3-order');
  /* Text: the default app (Google Voice) is the two copy steps. Nothing is recorded by opening it. */
  await click('#todayRunPg [data-act="run-text"]');
  ok('  Text opens the texting sheet', await waitFor(`document.getElementById('gvSheet')`));
  await js(`document.getElementById('gvNext').click()`);
  await waitFor(`document.getElementById('gvCopyOpen')`);
  await js(`document.getElementById('gvCopyOpen').click()`);
  await waitFor(`document.getElementById('gvDone')`);
  ok('  nothing recorded by opening it', !(await call('/api/operator/messages-due')).data.due.some((x) => x.order_id === ACK[0] && x.due_status === 'SENT'));
  await js(`document.getElementById('gvDone').click()`);
  ok('O4: Did you send it?', await waitFor(`document.querySelector('#todayRunPg .run[data-phase="ask"]')`) && (await text('#todayRunPg .pg-title')) === 'Did you send it?');
  ok('  Open the text again, I sent it', (await text('#todayRunPg [data-act="run-text"]')) === 'Open the text again' && (await text('#todayRunPg [data-act="run-sent"]')) === 'I sent it');
  await shot('O4-did-you-send');
  await click('#todayRunPg [data-act="run-sent"]');
  ok('  I sent it slides straight to order 2 of 3', await waitFor(`(document.getElementById('barCount')||{}).textContent === '2 of 3'`, 20000));
  eq('  Xena is next', await text('#todayRunPg .run-name'), 'Xena ' + LAST);
  const ackEv = (await call('/api/operator/comms?order_id=' + ACK[0])).data;
  ok('  Wade\u2019s confirmation is recorded as SENT, with the words', (ackEv.events || []).some((e) => e.type === 'ACK_SENT' && e.status === 'SENT' && (e.body_text || '').length > 20), ackEv);
  /* Already handled on the second. */
  await click('#todayRunPg [data-act="run-handled"]');
  ok('  Already handled asks what happened', await waitFor(`document.getElementById('h_note')`));
  await js(`(function(){ document.getElementById('h_note').value = 'Called her'; var b = [].filter.call(document.querySelectorAll('button'), function (x) { return /MARK HANDLED/.test(x.textContent); })[0]; b.click(); return 1; })()`);
  ok('  and the run goes on: 3 of 3, Yuri', await waitFor(`(document.getElementById('barCount')||{}).textContent === '3 of 3'`, 20000) && (await text('#todayRunPg .run-name')) === 'Yuri ' + LAST);
  ok('  Yuri\u2019s text tells the long-distance fee, said above the words', await js(vis('#todayRunPg [data-ack-fee="FEE"]')), await text('#todayRunPg'));
  /* Messages, chosen on Help, takes the number and the words. */
  await js(`localStorage.setItem('hsf_operator_texting', 'MESSAGES'); window.__hsfGvLog = []; 1`);
  await click('#todayRunPg [data-act="run-text"]');
  ok('  with Messages chosen, Text opens sms: with the number and the words', await waitFor(`(window.__hsfGvLog||[]).some(function (u) { return /^sms:\\+155501\\d{5}[?&]body=/.test(u); })`),
    await js(`window.__hsfGvLog`));
  ok('  and asks Did you send it?', await waitFor(`document.querySelector('#todayRunPg .run[data-phase="ask"]')`));
  await click('#todayRunPg [data-act="run-sent"]');
  ok('O6: All orders answered.', await waitFor(`document.querySelector('#todayRunPg .run[data-phase="done"]')`, 20000) && (await text('#todayRunPg .done-title')) === 'All orders answered.');
  ok('  Next: Follow-up texts (2) (the count is this week\u2019s, today-truth-1)', (await text('#todayRunPg .btn-main')) === 'Next: Follow-up texts (2)', await text('#todayRunPg .btn-main'));
  const yuri = (await call('/api/operator/comms?order_id=' + ACK[2])).data;
  /* OWNER 11/10: Yuri's text was the FEE-ONLY text, so it is a FEE_TEXT_SENT row; her confirmation (ACK_SENT) waits for her yes. */
  ok('  Yuri’s fee text is recorded as SENT (fee only, not yet the confirmation)', (yuri.events || []).some((e) => e.type === 'FEE_TEXT_SENT' && e.status === 'SENT' && /Does that work for you\?/.test(e.body_text || ''))
    && !(yuri.events || []).some((e) => e.type === 'ACK_SENT' && e.status === 'SENT'), yuri);
  await shot('O6-done');
  await js(`localStorage.setItem('hsf_operator_texting', 'GOOGLE_VOICE'); 1`);

  /* ---------------- O5 follow-up texts ---------------- */
  await click('#todayRunPg .btn-main');
  ok('O5: straight into Follow-up texts, newest first', await waitFor(`document.querySelector('#todayRunPg .run[data-run="follow"][data-phase="item"]')`, 20000));
  eq('  1 of 4', await text('#barCount'), '1 of 4');
  ok('  Lydia or Marcus first, delivered yesterday by Owen', /^(Lydia|Marcus) /.test(await text('#todayRunPg .run-name') || '') && (await text('#todayRunPg .run-line')) === 'Owen delivered yesterday',
    [await text('#todayRunPg .run-name'), await text('#todayRunPg .run-line')]);
  ok('  Skip all older than 7 days (2), Skip, Text', /Skip all older than 7 days \(2\)/.test(await text('#todayRunPg [data-act="run-skip-older"]') || '') &&
    (await text('#todayRunPg [data-act="run-skip"]')) === 'Skip' && /^Text /.test(await text('#todayRunPg [data-act="run-text"]') || ''));
  ok('  the real draft is shown', ((await text('#runText')) || '').length > 20);
  /* THE CUSTOMER CARD (follow-up-card-1, owner 2026-10-19): the phone, Copy number, the facts, the step. */
  ok('  the phone is on the page, tap to call, with Copy number', await waitFor(`/^\\d{3}-\\d{3}-\\d{4}$/.test((document.getElementById('ccTel')||{}).textContent||'') &&
    /^tel:/.test(document.getElementById('ccTel').getAttribute('href')) && !!document.querySelector('#todayRunPg [data-act="cc-copy-num"]')`, 15000));
  ok('  Step 1 of 3: check in', await waitFor(`(document.getElementById('ccStep')||{}).textContent === 'Step 1 of 3: check in'`, 15000), await text('#ccStep'));
  ok('  the address and the driver are on it', await waitFor(`document.querySelectorAll('#todayRunPg .cc-fact').length >= 2`, 15000));
  await shot('O5-follow-up');
  const firstFu = await js(`document.querySelector('#todayRunPg .run').getAttribute('data-order')`);
  await click('#todayRunPg [data-act="run-skip"]');
  ok('  Skip is one tap: 2 of 4', await waitFor(`(document.getElementById('barCount')||{}).textContent === '2 of 4'`, 20000));
  const skEv = JSON.stringify((await call('/api/operator/comms?order_id=' + firstFu)).data || {});
  ok('  recorded as skipped, with the reason, nothing sent', /FOLLOW_UP_SKIPPED/.test(skEv) && /Skipped from Follow-up texts/.test(skEv) && !/FOLLOW_UP_SENT/.test(skEv));
  await click('#todayRunPg [data-act="run-skip-older"]');
  ok('  Skip all older asks first: Skip 2 older texts?', await waitFor(`[].some.call(document.querySelectorAll('.float-panel h2'), function (h) { return h.textContent === 'Skip 2 older texts?'; })`));
  ok('  with Skip them / Keep them', await js(`!!document.querySelector('.float-panel [data-yes]') && document.querySelector('.float-panel [data-yes]').textContent === 'Skip them' && document.querySelector('.float-panel [data-no]').textContent === 'Keep them'`));
  await js(`document.querySelector('.float-panel [data-no]').click()`);
  await wait(800);
  ok('  Keep them skips nothing', !/FOLLOW_UP_SKIPPED/.test(JSON.stringify((await call('/api/operator/comms?order_id=' + FU[2])).data || {})));
  await click('#todayRunPg [data-act="run-skip-older"]');
  await waitFor(`document.querySelector('.float-panel [data-yes]')`);
  await js(`document.querySelector('.float-panel [data-yes]').click()`);
  ok('  Skip them records both older ones as skipped', await waitFor(`!document.querySelector('#todayRunPg [data-act="run-skip-older"]')`, 20000) &&
    /FOLLOW_UP_SKIPPED/.test(JSON.stringify((await call('/api/operator/comms?order_id=' + FU[2])).data || {})) &&
    /FOLLOW_UP_SKIPPED/.test(JSON.stringify((await call('/api/operator/comms?order_id=' + FU[3])).data || {})));
  /* Text the one left, then I sent it. */
  const lastFu = await js(`document.querySelector('#todayRunPg .run').getAttribute('data-order')`);
  await click('#todayRunPg [data-act="run-text"]');
  await waitFor(`document.getElementById('gvSheet')`);
  await js(`document.getElementById('gvNext').click()`); await waitFor(`document.getElementById('gvCopyOpen')`);
  await js(`document.getElementById('gvCopyOpen').click()`); await waitFor(`document.getElementById('gvDone')`);
  await js(`document.getElementById('gvDone').click()`);
  await waitFor(`document.querySelector('#todayRunPg .run[data-phase="ask"]')`);
  await click('#todayRunPg [data-act="run-sent"]');
  ok('  I sent it records the check-in through comms', await waitFor(`document.querySelector('#todayRunPg .run[data-phase="done"]')`, 20000) &&
    /FOLLOW_UP_SENT/.test(JSON.stringify((await call('/api/operator/comms?order_id=' + lastFu)).data || {})));
  ok('  the end of the last path: You\u2019re done for today., Back to Today', (await text('#todayRunPg .run-line')) === 'You\u2019re done for today.' ||
    /* reorder-easy-1 (Lyle 10/31): Reorder texts is a TODAY path too, so when one is owed it can come next. */
    /^Next: (Other things|Reorder texts)/.test(await text('#todayRunPg .btn-main') || ''), await text('#todayRunPg'));

  /* ---------------- O7 texts already sent ---------------- */
  await click('#backBtn');
  await waitFor(`!document.getElementById('todayLead').hidden`);
  await click('#todaySentLink');
  ok('O7: Texts already sent, last 7 days', await waitFor(`!document.getElementById('todaySentPg').hidden && document.querySelector('#todaySentPg .lrow--tap[data-act="sent-row"]')`, 20000));
  const sent = await js(`[].map.call(document.querySelectorAll('#todaySentPg [data-act="sent-row"]'), function (r) { return r.querySelector('.lrow-l').textContent + '|' + r.querySelector('.lrow-v').textContent; })`);
  ok('  full names with what went out (Order text / Skipped)', sent.some((s) => s === 'Wade ' + LAST + '|Order text') && sent.some((s) => /\|Skipped$/.test(s)), sent);
  const perDay = await js(`[].map.call(document.querySelectorAll('#todaySentPg .lrows'), function (g) { return [].map.call(g.querySelectorAll('[data-act="sent-row"] .lrow-l'), function (x) { return x.textContent; }); }).filter(function (a) { return a.length; })`);
  ok('  one row per person per day', perDay.every((names) => new Set(names).size === names.length), perDay);
  ok('  no times, no ADMIN', !/\d:\d\d|ADMIN/.test(await text('#todaySentPg') || ''));
  await shot('O7-sent');
  await js(`(function(){ var r = [].filter.call(document.querySelectorAll('#todaySentPg [data-act="sent-row"]'), function (x) { return x.textContent.indexOf('Wade') === 0; })[0]; r.click(); return 1; })()`);
  /* follow-up-card-1: a row opens the customer card, the phone, and the words that were sent. */
  ok('  a tap opens the customer card, with the phone and the words that were sent', await waitFor(`!!document.getElementById('ccCard') && /^\\d{3}-\\d{3}-\\d{4}$/.test((document.getElementById('ccTel')||{}).textContent||'') &&
    [].some.call(document.querySelectorAll('#ccCard .msgcard--sent'), function (m) { return m.textContent.length > 20; })`, 15000));
  ok('  titled with Wade\u2019s full name', (await js(`(document.querySelector('#opSheet .sheet > h2')||{}).textContent`)) === 'Wade ' + LAST);
  await shot('O7-customer-card');
  await js(`(function(){ var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); return 1; })()`);
  /* ORDERS: the customer's name opens the same card. */
  await js(`document.querySelector('.tab[data-screen="orders"]').click(); 1`);
  ok('ORDERS: the name opens the same customer card', await waitFor(`[].some.call(document.querySelectorAll('#main .cc-name[data-act="cc-open"]'), function (b) { return b.textContent.indexOf('Wade') === 0; })`, 20000) &&
    await js(`(function(){ var b = [].filter.call(document.querySelectorAll('#main .cc-name[data-act="cc-open"]'), function (x) { return x.textContent.indexOf('Wade') === 0; })[0]; b.click(); return 1; })()`) &&
    await waitFor(`!!document.getElementById('ccCard') && (document.querySelector('#opSheet .sheet > h2')||{}).textContent === ${JSON.stringify('Wade ' + LAST)}`, 15000));
  await js(`(function(){ var b = document.querySelector('#opSheet [data-sheet-cancel]'); if (b) b.click(); return 1; })()`);
  await js(`document.querySelector('.tab[data-screen="today"]').click(); 1`);
  await waitFor(`!document.getElementById('todayLead').hidden`, 15000);

  /* ---------------- O9 help ---------------- */
  await click('#menuBtn');
  ok('O9: Help', await waitFor(`(document.querySelector('#main .pg-title')||{}).textContent === 'Help'`));
  const helpRows = await js(`[].map.call(document.querySelectorAll('#helpRows .lrow .lrow-l'), function (x) { return x.textContent; })`);
  eq('  the eight rows (Driver stats added by driver-stats-1, Quo by quo-send-1, Trip charge by trip-charge-1)', helpRows, ['Texting with', 'Quo', 'Reorder texts a day', 'Trip charge', 'Add an order by hand', 'Call Bray', 'How the app works', 'Driver stats']);
  eq('  Texting with says the app', await text('#helpTexting .lrow-v'), 'Google Voice');
  ok('  reorder texts a day shows the number', await waitFor(`/^\\d+$/.test((document.querySelector('#helpBatch .lrow-v')||{}).textContent||'')`, 15000));
  ok('  back says Back', (await text('#backBtn')) === '\u2039 Back');
  await shot('O9-help');
  await click('#helpTexting');
  ok('  Texting with opens a pick list: Messages, Google Voice, Quo', await waitFor(`document.querySelectorAll('input[name="txapp"]').length === 3`) &&
    (await js(`[].map.call(document.querySelectorAll('.choice span'), function (s) { return s.textContent; }).join(',')`)) === 'Messages,Google Voice,Quo');
  await js(`(function(){ document.querySelector('input[name="txapp"][value="QUO"]').checked = true;
    var b = [].filter.call(document.querySelectorAll('button'), function (x) { return x.textContent.trim() === 'SAVE'; })[0]; b.click(); return 1; })()`);
  ok('  choosing Quo is saved on this phone', await waitFor(`localStorage.getItem('hsf_operator_texting') === 'QUO' && (document.querySelector('#helpTexting .lrow-v')||{}).textContent === 'Quo'`));
  await js(`localStorage.setItem('hsf_operator_texting', 'GOOGLE_VOICE'); 1`);
  ok('Help at 390: no sideways scroll', !(await sideways()));
} finally {
  chrome.close();
}
/* Leave the database as it was found: this suite's days, drivers and day-after texts are finished. */
try {
  sql(`UPDATE route_stops SET status = 'CANCELED' WHERE route_id IN (SELECT id FROM routes WHERE id LIKE 'rte_rd_%' AND route_date >= ${lit(TODAY)});`);
  sql(`UPDATE routes SET status = 'CANCELED' WHERE id LIKE 'rte_rd_%' AND route_date >= ${lit(TODAY)};`);
  sql(`UPDATE orders SET order_status = 'CANCELED' WHERE id LIKE 'ord_rd_%' AND order_status IN ('NEW','ASSIGNED');`);
  sql(`UPDATE drivers SET active = 0 WHERE id IN (${lit(OWEN)}, ${lit(LUKE)});`);
  /* What this suite's drivers raised (no truck on file, gear, phones) is closed too, so no later suite reads it. */
  sql(`UPDATE operator_obligations SET completed_at = datetime('now'), completed_by = 'TEST_CLEANUP' WHERE completed_at IS NULL
       AND (entity_id IN (${lit(OWEN)}, ${lit(LUKE)}) OR entity_id LIKE ${lit(OWEN + ':%')} OR entity_id LIKE ${lit(LUKE + ':%')});`);
  for (const id of FU) {
    for (const [type, status] of [['FOLLOW_UP_SKIPPED', 'SKIPPED'], ['REVIEW_REQUEST_SENT', 'SENT'], ['THANK_YOU_SENT', 'SENT'], ['REFERRAL_ASK_SENT', 'SENT']]) {
      sql(`INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
           VALUES (${lit('ce_rdpost_' + type + id)}, ${lit(id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(status)}, datetime('now'), datetime('now'));`);
    }
  }
} catch (e) { console.log('   (cleanup: ' + String(e.message).slice(0, 120) + ')'); }
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
