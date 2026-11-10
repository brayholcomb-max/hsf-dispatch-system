/* YESTERDAY'S DELIVERIES: THE FOLLOW-UP TEXTS (followups-card-1, owner 2026-10-17; a TODAY path since operator-redesign-1).
 *
 * Lyle, Saturday 10/17: "I still do not have a way to know who got orders yesterday so I can send a follow up text to
 * get our five star reviews... I've been asking for this forever." The texts were owed; they lived behind Customer
 * messages, under its filters, on Bray's TODAY only.
 *
 * At 390 wide, as LYLE (OPERATOR) and as BRAY (operator-redesign-1, owner 2026-10-18: "Follow-up texts (ONE block to
 * click into, not per-customer cards)"):
 *   - TODAY carries ONE block, Follow-up texts, with the count of the ones from this week (today-truth-1: older ones stay on
 *     the path, uncounted) and "N from yesterday";
 *   - it opens one customer per page, newest first, "1 of 7" in the header, "<driver> delivered yesterday", the words;
 *   - Text is the existing two-step sheet (number, then words), then "Did you send it?"; I sent it records through the
 *     existing endpoint and the next customer slides in, for both owners (server truth);
 *   - SKIP ALL OLDER THAN 7 DAYS asks first and records skips (nothing is ever sent);
 *   - NOW does not repeat it.
 *   - THE CUSTOMER CARD (follow-up-card-1, owner 2026-10-19): the page carries the phone (big, tap to call) with Copy
 *     number, the address, what was delivered and when, the driver; "Step 1 of 3: check in"; and a step-2 page asks
 *     "How did they answer?" first, Happy bringing up the review request with the Google link.
 * Screenshots: followups-today-390, followups-page-390 (tests/browser/artifacts).
 *
 *   node tests/browser/followups-card.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 600) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);

const BUSINESS_TODAY = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const D1 = addDays(BUSINESS_TODAY, -1), D4 = addDays(BUSINESS_TODAY, -4), D10 = addDays(BUSINESS_TODAY, -10), D20 = addDays(BUSINESS_TODAY, -20);

/* ------------------------------------------------------------- fixtures */
/* Other suites' deliveries already owed a text are dealt with first (as day-after-flow does), so the card is ours. */
{
  const pre = (await call('/api/operator/messages?type=DAY_AFTER')).data.items || [];
  for (const it of pre) {
    for (const [type, status] of [['FOLLOW_UP_SKIPPED', 'SKIPPED'], ['REVIEW_REQUEST_SENT', 'SENT'], ['THANK_YOU_SENT', 'SENT'], ['REFERRAL_ASK_SENT', 'SENT']]) {
      sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
           VALUES (${lit('ce_fcpre_' + type + it.order_id)}, ${lit(it.order_id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(status)},
                   datetime('now'), datetime('now'));`);
    }
  }
}
const driverRow = (id, name) => sql(`INSERT OR IGNORE INTO drivers (id, display_name, active, training_status, driver_tier, role, created_at, updated_at)
  VALUES (${lit(id)}, ${lit(name)}, 1, 'READY', 1, 'DRIVER', datetime('now'), datetime('now'));`);
const SILAS = 'drv_fc_silas' + stamp, CONRAD = 'drv_fc_conn' + stamp;
driverRow(SILAS, 'Silas Cardcheck'); driverRow(CONRAD, 'Conrad Cardcheck');
let n = 0;
const fixture = (name, day, drv) => {
  const tag = String(++n);
  const oid = 'ord_fc_' + tag + '_' + stamp;
  sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status, requested_date, planned_date,
        amount_due_cents, created_at, updated_at, data_mode)
       VALUES (${lit(oid)}, ${lit('fck' + tag + stamp)}, ${lit(name)}, ${lit('(555) 017-' + String(1100 + n))},
               ${lit(tag + ' Cardcheck Rd, Cumming')}, 'SOPHOMORE', 'STACKED', 'COMPLETED', ${lit(day)}, ${lit(day)}, 10900, datetime('now'), datetime('now'), 'PRODUCTION');`);
  const rid = 'rte_fc_' + drv + day, sid = 'stp_fc_' + tag + stamp;
  sql(`INSERT OR IGNORE INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
       VALUES (${lit(rid)}, ${lit(day)}, ${lit(drv)}, 'APPROVED', 1, datetime('now'), datetime('now'));`);
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, created_at, updated_at)
       VALUES (${lit(sid)}, ${lit(rid)}, ${lit(oid)}, ${n}, 'COMPLETE', datetime('now'), datetime('now'));`);
  sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (${lit('ev_fc_' + tag + stamp)}, ${lit(sid)}, 'COMPLETE', '{"service":"STACKED"}', ${lit(day + 'T18:00:00.000Z')}, ${lit(day + 'T18:00:00.000Z')});`);
  return oid;
};
const LAST = 'Fcard' + stamp;
const ALICE = fixture('Alice ' + LAST, D1, SILAS), BOB = fixture('Bob ' + LAST, D1, SILAS), CARA = fixture('Cara ' + LAST, D1, CONRAD);
const DAN = fixture('Dan ' + LAST, D4, CONRAD);
const ERIN = fixture('Erin ' + LAST, D10, SILAS), FRED = fixture('Fred ' + LAST, D10, CONRAD), GINA = fixture('Gina ' + LAST, D20, SILAS);
const MINE = [ALICE, BOB, CARA, DAN, ERIN, FRED, GINA];
let LYLE_SENT = null, BRAY_KEY = null;
const events = async (id) => (await call('/api/operator/comms?order_id=' + id)).data.events || [];

{
  const t = (await call('/api/operator/today')).data;
  ok('TODAY (all owners) no longer carries the old DAY-AFTER TEXTS line', !(t.needs_you || []).some((x) => x.obligation_type === 'CUSTOMER_FOLLOW_UP'),
    (t.needs_you || []).filter((x) => x.obligation_type === 'CUSTOMER_FOLLOW_UP').map((x) => x.title));
}

/* ------------------------------------------------------------- the browser */
const enroll = async (chrome, who, label) => {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await chrome.eval(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(who)};
      document.getElementById('deviceLabel').value=${JSON.stringify(label)}+' '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
};
const tools = (chrome) => {
  const js = (e) => chrome.eval(e);
  const waitFor = async (cond, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) {
    if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; };
  return { js, waitFor };
};
const instrument = (js) => js(`(function(){
  window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = [];
  try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied.push(t); return Promise.resolve(); } } }); } catch (e) {}
  return 1; })()`);
/* THE PATH AS A PERSON SEES IT (operator-redesign-1): the Follow-up texts block on TODAY, then one customer per page. */
const BLOCK = `(function(){ var b = document.querySelector('#todayBlocks [data-path="follow"]'); if (!b) return JSON.stringify({ none: true });
  var r = b.getBoundingClientRect();
  return JSON.stringify({ title: (b.querySelector('.path-title')||{}).textContent, hint: (b.querySelector('.path-hint')||{}).textContent,
    count: (b.querySelector('.path-count')||{}).textContent, top: r.top, left: r.left, right: r.right, vw: window.innerWidth,
    sideways: document.documentElement.scrollWidth > window.innerWidth + 1, oldCard: !!document.getElementById('fuCard') }); })()`;
const PAGE = `(function(){ var p = document.querySelector('#todayRunPg .run'); if (!p) return JSON.stringify({ none: true });
  return JSON.stringify({ kind: p.getAttribute('data-run'), phase: p.getAttribute('data-phase'), order: p.getAttribute('data-order'), key: p.getAttribute('data-key'),
    name: (p.querySelector('.run-name')||{}).textContent || '', line: (p.querySelector('.run-line')||{}).textContent || '',
    count: (document.getElementById('barCount')||{}).textContent || '', words: (document.getElementById('runText')||{}).textContent || '',
    buttons: [].map.call(p.querySelectorAll('.pg-actions button'), function (b) { return b.textContent.trim(); }),
    mains: p.querySelectorAll('.btn-main').length, sideways: document.documentElement.scrollWidth > window.innerWidth + 1 }); })()`;
/* Text the customer on the page: the two-step sheet, DONE, then "Did you send it?" and I sent it. */
const textAndSend = async ({ js, waitFor }, orderId) => {
  await js(`document.querySelector('#todayRunPg [data-act="run-text"]').click(); 1`);
  const step1 = await waitFor(`!!document.querySelector('#gvSheet[data-gv-step="1"] #gvCopyNumber') && /\\d{3}-\\d{4}/.test(document.getElementById('gvNumber').textContent)`, 8000);
  await js(`document.getElementById('gvNext').click(); 1`);
  const step2 = await waitFor(`!!document.getElementById('gvMsg')`, 5000);
  const words = await js(`(document.getElementById('gvMsg')||{}).value||''`);
  await js(`document.getElementById('gvCopyOpen').click(); 1`);
  await waitFor(`!!document.getElementById('gvDone')`, 5000);
  const nothingYet = !(await events(orderId)).some((e) => /_SENT$/.test(e.type));
  await js(`document.getElementById('gvDone').click(); 1`);
  const asked = await waitFor(`!!document.querySelector('#todayRunPg .run[data-phase="ask"]') && /Did you send it/.test(document.querySelector('#todayRunPg .pg-title').textContent)`, 5000);
  await js(`document.querySelector('#todayRunPg [data-act="run-sent"]').click(); 1`);
  return { step1, step2, words, nothingYet, asked };
};
const openFollow = async ({ js, waitFor }) => {
  await js(`(function(){ document.querySelector('.tab[data-screen="money"]').click(); document.querySelector('.tab[data-screen="today"]').click(); return 1; })()`);
  await waitFor(`!!document.querySelector('#todayBlocks [data-path="follow"]')`, 40000);
  await wait(400);
  await js(`document.querySelector('#todayBlocks [data-path="follow"]').click(); 1`);
  return waitFor(`!!document.querySelector('#todayRunPg .run[data-run="follow"][data-phase="item"]')`, 15000);
};

/* ================================================================== LYLE */
const lyle = await Chrome.launch('tests/browser/artifacts');
if (!lyle) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
{
  const t = tools(lyle); const { js, waitFor } = t;
  await enroll(lyle, 'OPERATOR', 'FC Lyle');
  ok('the Operator app opens as Lyle (OPERATOR)', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  await instrument(js);

  console.log('\n== Lyle\'s TODAY: ONE block, Follow-up texts, no MORE, no filter (operator-redesign-1) ==');
  ok('the Follow-up texts path is on TODAY', await waitFor(`!!document.querySelector('#todayBlocks [data-path="follow"]')`, 40000));
  let c = JSON.parse(await js(BLOCK));
  /* today-truth-1 (owner 2026-11-10): the count is what came due this week; Erin, Fred (10 days) and Gina (20) stay on the
     path (1 of 7 below) but stop counting. */
  eq('  it counts the ones from this week (yesterday\'s three and Dan), not the 10- and 20-day-old ones', c.count, '4');
  eq('  and says how many are yesterday\'s', c.hint, '3 from yesterday');
  ok('  one block, not a card per customer (the old card is gone)', !c.oldCard && !(await js(`!!document.querySelector('#main .fu-row')`)), c);
  ok('  inside the screen sideways at 390, the page does not scroll sideways', c.left >= -0.5 && c.right <= c.vw + 0.5 && !c.sideways, c);
  await js(`window.scrollTo(0,0); var t = document.getElementById('toast'); if (t) t.hidden = true; 1`);
  await lyle.screenshot('followups-today-390');

  console.log('\n== one customer per page, newest first; Text is the existing two-step sheet; I sent it records it ==');
  ok('the block opens the first customer', await openFollow(t));
  let pg = JSON.parse(await js(PAGE));
  eq('  1 of 7 in the header', pg.count, '1 of 7');
  ok('  yesterday\'s first: one of Alice, Bob or Cara, and who delivered', [ALICE, BOB, CARA].includes(pg.order) && /^(Silas|Conrad) delivered yesterday$/.test(pg.line), pg);
  ok('  ONE main button, Text <first name>; Skip and Skip all older than 7 days (3) beside it',
    pg.mains === 1 && /^Text \w+/.test(pg.buttons[pg.buttons.length - 1]) && pg.buttons.includes('Skip') && pg.buttons.includes('Skip all older than 7 days (3)'), pg.buttons);
  ok('  the words are on the page, signed as Bray (owner 11/10: every customer text)', /this is Bray with High School Firewood/.test(pg.words), pg.words);
  ok('  inside the screen at 390', !pg.sideways);

  console.log('\n== the customer card: the phone, Copy number, the facts, the step (follow-up-card-1) ==');
  ok('the order is read: the address is on the page', await waitFor(`[].some.call(document.querySelectorAll('#todayRunPg .cc-fact dd'), function (d) { return /Cardcheck Rd/.test(d.textContent); })`, 15000));
  const card = JSON.parse(await js(`(function(){ var p = document.querySelector('#todayRunPg .run'); var tel = document.getElementById('ccTel');
    var facts = {}; [].forEach.call(p.querySelectorAll('.cc-fact'), function (f) { facts[f.querySelector('dt').textContent] = f.querySelector('dd').textContent; });
    var r = tel ? tel.getBoundingClientRect() : null;
    return JSON.stringify({ tel: tel ? tel.textContent : null, href: tel ? tel.getAttribute('href') : null, telH: r ? r.height : 0,
      fontPx: tel ? parseFloat(getComputedStyle(tel).fontSize) : 0, copy: !!p.querySelector('[data-act="cc-copy-num"]'),
      step: (document.getElementById('ccStep')||{}).textContent || '', facts: facts, label: (p.querySelector('.run-label')||{}).textContent || '' }); })()`));
  ok('  the phone is on the page, big, as a tap-to-call link', /^555-017-11\d\d$/.test(card.tel || '') && /^tel:5550171/.test(card.href || '') && card.fontPx >= 24 && card.telH >= 40, card);
  await js(`window.__copied = []; document.querySelector('#todayRunPg [data-act="cc-copy-num"]').click(); 1`);
  ok('  Copy number copies it', await waitFor(`(window.__copied||[]).indexOf(${JSON.stringify(card.tel)}) !== -1`, 5000), await js(`JSON.stringify(window.__copied)`));
  ok('  the facts: address, delivered (what and when), driver', /Cardcheck Rd, Cumming/.test(card.facts.Address || '') && /Sophomore|SOPHOMORE/i.test(card.facts.Delivered || '') &&
    /^(Silas|Conrad) Cardcheck/.test(card.facts.Driver || ''), card.facts);
  eq('  the step label', card.step, 'Step 1 of 3: check in');
  eq('  the words are the suggested text', card.label, 'Suggested text');
  ok('  Copy text is beside Text', await js(`!!document.querySelector('#todayRunPg .pg-actions [data-act="run-copy"]')`));
  await lyle.screenshot('followups-page-390');
  const first = pg.order;
  LYLE_SENT = first;
  const sent = await textAndSend(t, first);
  ok('Text opens step 1: the number, with COPY NUMBER', sent.step1);
  ok('  step 2 is the check-in\'s own words, signed as Bray (owner 11/10: every customer text), with no em dash', sent.step2 && /^Hi .*, this is Bray with High School Firewood\. I wanted to check in after your delivery yesterday\./.test(sent.words) && !/—/.test(sent.words), sent.words);
  ok('  opening the texting app recorded nothing', sent.nothingYet);
  ok('  DONE asks "Did you send it?"', sent.asked);
  ok('I sent it slides straight to the next customer (2 of 7)', await waitFor(`(document.getElementById('barCount')||{}).textContent === '2 of 7'`, 15000));
  const firstSent = (await events(first)).find((e) => e.type === 'FOLLOW_UP_SENT');
  ok('  recorded through the existing endpoint, as Lyle', !!firstSent && firstSent.actor_id === 'OPERATOR', firstSent);

  console.log('\n== SKIP ALL OLDER THAN 7 DAYS asks first and sends nothing ==');
  await js(`document.querySelector('#todayRunPg [data-act="run-skip-older"]').click(); 1`);
  ok('it asks first, saying how many and that nothing is sent',
    await waitFor(`/Skip 3 older texts\\?/i.test((document.querySelector('.float-panel')||{}).textContent||'') && /nothing is sent/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 5000),
    await js(`(document.querySelector('.float-panel')||{}).innerText||''`));
  await js(`(function(){ var c = document.querySelector('.float-panel [data-no]'); if (c) c.click(); return 1; })()`);
  await wait(600);
  ok('  Keep them records nothing', !(await events(ERIN)).some((e) => e.type === 'FOLLOW_UP_SKIPPED'));
  await js(`document.querySelector('#todayRunPg [data-act="run-skip-older"]').click(); 1`);
  await waitFor(`!!document.querySelector('.float-panel [data-yes]')`, 5000);
  await js(`document.querySelector('.float-panel [data-yes]').click(); 1`);
  ok('  Skip them leaves Dan (4 days) as the only older one, and no skip-older button', await waitFor(`!document.querySelector('#todayRunPg [data-act="run-skip-older"]') && !!document.querySelector('#todayRunPg .run[data-phase="item"]')`, 20000),
    JSON.parse(await js(PAGE)));
  for (const [nm, id] of [['Erin', ERIN], ['Fred', FRED], ['Gina', GINA]]) {
    const ev = await events(id);
    ok('  ' + nm + ': a skip is on the record, with its reason, and nothing was sent', ev.some((e) => e.type === 'FOLLOW_UP_SKIPPED' && e.body_text) && !ev.some((e) => /_SENT$/.test(e.type)), ev.map((e) => [e.type, e.status]));
  }
  ok('  Dan was never touched', !(await events(DAN)).length);

  console.log('\n== NOW does not repeat it ==');
  await js(`document.querySelector('#tabs [data-screen="now"]').click(); 1`);
  await waitFor(`!!document.getElementById('nowList')`, 15000); await wait(1500);
  ok('NOW carries no follow-up texts (they are TODAY\'s path)', !(await js(`!!document.querySelector('#main #fuCard, #main .fu-row, #main .run')`)));
  lyle.close();
}

/* ================================================================== BRAY */
console.log('\n== Bray\'s TODAY: the same path, the same server truth ==');
{
  const bray = await Chrome.launch('tests/browser/artifacts');
  if (!bray) ok('Chrome for Bray started', false);
  else {
    const t = tools(bray); const { js, waitFor } = t;
    await enroll(bray, 'BRAY', 'FC Bray');
    ok('the Operator app opens as Bray', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
    await instrument(js);
    ok('Bray\'s TODAY carries the path, and it opens', await openFollow(t));
    const p = JSON.parse(await js(PAGE));
    /* The delivery Lyle checked in on moves to its next step (a review request) only when the queue says so; its check-in is gone. */
    ok('  Lyle\'s send is gone for Bray too: no check-in for that delivery, and the first page is one of yesterday\'s', [ALICE, BOB, CARA].includes(p.order) && p.key !== 'FOLLOW_UP:' + LYLE_SENT, { p, LYLE_SENT });
    ok('  and the three skipped are gone too (1 of 3 or 1 of 4)', /^1 of [34]$/.test(p.count), p.count);
    /* A STEP-2 PAGE ASKS FIRST (follow-up-card-1): the check-in went out, so how did they answer? Happy brings up the review request. */
    await waitFor(`(document.querySelector('#todayRunPg .run')||{getAttribute:function(){return 'loading';}}).getAttribute('data-kind') !== 'loading'`, 15000);
    if (/^REVIEW_REQUEST:/.test(p.key || '')) {
      ok('  a step-2 page: "Step 2 of 3: ask for a review", How did they answer?, no Text yet',
        await waitFor(`(document.getElementById('ccStep')||{}).textContent === 'Step 2 of 3: ask for a review' && !!document.getElementById('ccQuestion') && !document.querySelector('#todayRunPg [data-act="run-text"]')`, 15000),
        await js(`document.querySelector('#todayRunPg .run').outerHTML.slice(0, 900)`));
      await js(`document.querySelector('#todayRunPg [data-act="cc-happy"]').click(); 1`);
      ok('  Happy brings up the review request, with the Google link', await waitFor(`((document.getElementById('runText')||{}).textContent||'').indexOf('https://g.page/r/') !== -1 && !!document.querySelector('#todayRunPg [data-act="run-text"]')`, 15000));
      ok('  and records what they said (ALL_GOOD), nothing sent', (await events(p.order)).some((e) => /ALL_GOOD/.test(e.type)) && !(await events(p.order)).some((e) => e.type === 'REVIEW_REQUEST_SENT'),
        (await events(p.order)).map((e) => e.type));
    }
    const b = await textAndSend(t, p.order);
    /* Whatever the first page is (a check-in, or the review request that follows Lyle's check-in), it is signed and recorded as Bray. */
    if (/^FOLLOW_UP:/.test(p.key || '')) ok('  Bray\'s Text is the same sheet, signed by Bray', b.step1 && /this is Bray with High School Firewood/.test(b.words), b.words);
    else ok('  Bray\'s Text is the same sheet, with the next step\'s words', b.step1 && b.step2 && b.words.length > 20, b.words);
    /* MOVED ON MEANS PAST "Did you send it?" TOO (gate a17baa5e): the ask page carries no data-key, so the old check passed
       the moment it appeared, before I sent it was recorded, and the record was read too early on a loaded machine. */
    ok('  I sent it moves on', await waitFor(`(function(){ var r = document.querySelector('#todayRunPg .run'); return !r || (r.getAttribute('data-phase') !== 'ask' && r.getAttribute('data-key') !== ${JSON.stringify(p.key)}); })()`, 20000));
    const want = /^REVIEW_REQUEST:/.test(p.key || '') ? 'REVIEW_REQUEST_SENT' : (/^THANK_YOU:/.test(p.key || '') ? 'THANK_YOU_SENT' : 'FOLLOW_UP_SENT');
    let bSent = null;
    for (let i = 0; i < 40 && !bSent; i++) {
      bSent = (await events(p.order)).find((e) => e.type === want && e.actor_id === 'BRAY') || null;
      if (!bSent) await wait(250);
    }
    ok('  recorded as Bray', !!bSent, (await events(p.order)).map((e) => [e.type, e.actor_id]));
    BRAY_KEY = p.key;
    bray.close();
  }
}
{
  const q = (await call('/api/operator/messages?type=DAY_AFTER')).data.items || [];
  ok('server truth: Lyle\'s check-in and Bray\'s text are gone for both', !q.some((i) => i.key === 'FOLLOW_UP:' + LYLE_SENT || i.key === BRAY_KEY), q.filter((i) => MINE.includes(i.order_id)).map((i) => i.key));
}

/* THE SEQUENCE ON THE CARD (followup-seq-2, Lyle 2026-10-21): the card is what Follow-up texts reads. */
{
  const card = async () => { const c = (await call('/api/operator/messages?view=followups')).data; return (c.rows || []).concat((c.older && c.older.rows) || []); };
  const rowOf = async (id) => (await card()).filter((r) => r.order_id === id);
  const said = (id, type, day, tag = '') => sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
    VALUES (${lit('ce_fcseq_' + type + tag + id)}, ${lit(id)}, ${lit(type)}, 'SMS', 'fixture', 'OPERATOR', 'BRAY', 'SENT', ${lit(day + 'T15:00:00.000Z')}, datetime('now'));`);
  const D2 = addDays(BUSINESS_TODAY, -2), D6 = addDays(BUSINESS_TODAY, -6), D7 = addDays(BUSINESS_TODAY, -7), D8 = addDays(BUSINESS_TODAY, -8);
  console.log('\n== the sequence on the card: waiting, Happy, the review text later; already reviewed; day 8; a problem ==');
  const HAL = fixture('Hal ' + LAST, D4, SILAS); said(HAL, 'FOLLOW_UP_SENT', D2);
  let r = (await rowOf(HAL))[0];
  ok('checked in two days ago, no answer: still on the card, "Waiting for their answer", no words', !!r && r.type === 'REVIEW_REQUEST' && r.awaiting_answer === true && !r.draft &&
    /^Waiting for their answer/.test(r.why_due || ''), r);
  await call('/api/operator/comms', { body: { order_id: HAL, outcome: 'ALL_GOOD' } });
  r = (await rowOf(HAL))[0];
  ok('  Happy (two days later): the review text is right there on the same row', !!r && r.type === 'REVIEW_REQUEST' && !r.awaiting_answer &&
    /would you leave us a quick review\? Thank you!\n\nhttps:\/\/g\.page\/r\/\S+$/.test(r.draft || ''), r);
  const IDA = fixture('Ida ' + LAST, D4, SILAS); said(IDA, 'FOLLOW_UP_SENT', D2);
  await call('/api/operator/comms', { body: { order_id: IDA, review: 'ALREADY_REVIEWED' } });
  eq('Already left a review: off the card, no text', (await rowOf(IDA)).length, 0);
  const ida = (await call('/api/operator/orders/' + IDA)).data.follow_up;
  eq('  until day 8, seven days after the check-in', [ida.hold, ida.referral.share_due], ['SHARE_LATER', addDays(D2, 7)]);
  const JO = fixture('Jo ' + LAST, D8, SILAS); said(JO, 'FOLLOW_UP_SENT', D7); said(JO, 'FOLLOW_UP_ALL_GOOD', D7); said(JO, 'REVIEW_REQUEST_SENT', D7);
  const KAY = fixture('Kay ' + LAST, D8, SILAS); said(KAY, 'FOLLOW_UP_SENT', D6); said(KAY, 'FOLLOW_UP_ALL_GOOD', D6); said(KAY, 'REVIEW_REQUEST_SENT', D6);
  r = (await rowOf(JO))[0];
  ok('day 8 exactly seven days after the check-in: "Ask them to share", Lyle\'s words', !!r && r.type === 'REFERRAL_ASK' && r.step_words === 'Ask them to share' &&
    /it's (Lyle|Bray|High School)|this is High School Firewood\. Hope you've been enjoying your firewood this past week!/.test(r.draft || ''), r);
  eq('  six days after the check-in: not yet', (await rowOf(KAY)).length, 0);
  ok('  and Skip all older never takes it', !((((await call('/api/operator/messages?view=followups')).data.older || {}).skippable) || []).some((x) => x.order_id === JO));
  const LOU = fixture('Lou ' + LAST, D8, SILAS); said(LOU, 'FOLLOW_UP_SENT', D7); said(LOU, 'FOLLOW_UP_PROBLEM', D7);
  sql(`INSERT INTO service_recovery (id, original_order_id, original_date, reason, status, pricing_treatment, data_mode, entered_by, created_at, updated_at)
       VALUES (${lit('sr_fcseq_' + stamp)}, ${lit(LOU)}, ${lit(D8)}, 'Short load', 'FULFILLED', 'UNRESOLVED', 'PRODUCTION', 'BRAY', datetime('now'), datetime('now'));`);
  said(LOU, 'FOLLOW_UP_ALL_GOOD', D7, '_later'); said(LOU, 'REVIEW_REQUEST_SENT', D7);
  ok('a problem case (fixed, then happy) never gets day 8', !(await rowOf(LOU)).some((x) => x.type === 'REFERRAL_ASK'));
  MINE.push(HAL, IDA, JO, KAY, LOU);
}

/* leave the database as it was found: this suite's deliveries are finished */
for (const id of MINE) {
  for (const type of ['FOLLOW_UP_SKIPPED', 'REVIEW_REQUEST_SENT', 'REFERRAL_ASK_SENT']) {
    sql(`INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
         VALUES (${lit('ce_fcpost_' + type + id)}, ${lit(id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(type === 'FOLLOW_UP_SKIPPED' ? 'SKIPPED' : 'SENT')}, datetime('now'), datetime('now'));`);
  }
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
