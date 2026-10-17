/* YESTERDAY'S DELIVERIES: THE FOLLOW-UP TEXTS, THE TOP CARD ON TODAY AND NOW (followups-card-1, owner 2026-10-17).
 *
 * Lyle, Saturday 10/17: "I still do not have a way to know who got orders yesterday so I can send a follow up text to
 * get our five star reviews... I've been asking for this forever." The texts were owed; they lived behind Customer
 * messages, under its filters, on Bray's TODAY only.
 *
 * At 390 wide, as LYLE (OPERATOR) and as BRAY:
 *   - TODAY's first card is "Yesterday's deliveries: N follow-up texts", visible without MORE or any filter;
 *   - each customer is a row with the driver's first name, the number, and ONE button, TEXT;
 *   - TEXT is the existing two-step Google Voice sheet (number, then words), then "Did you send it?"; I SENT IT records
 *     through the existing endpoint and the row leaves the card, for both owners (server truth);
 *   - "N older follow-ups" is one line: SEND opens its rows, SKIP ALL OLDER THAN 7 DAYS asks first and records skips
 *     (nothing is ever sent);
 *   - the same card is on NOW, on top.
 * Screenshots: followups-today-390, followups-now-390 (tests/browser/artifacts).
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
    for (const [type, status] of [['FOLLOW_UP_SKIPPED', 'SKIPPED'], ['REVIEW_REQUEST_SENT', 'SENT'], ['THANK_YOU_SENT', 'SENT']]) {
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
      document.getElementById('deviceLabel').value=${JSON.stringify(label)}+' '+Date.now();document.getElementById('newPin').value='3131';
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
/* The card as a person sees it: where it is, what it says, its rows. */
const CARD = (host) => `(function(){
  var c = document.querySelector('#${host} #fuCard'); if (!c) return JSON.stringify({ none: true });
  var r = c.getBoundingClientRect();
  var hidden = !!c.closest('.today-off') || r.height === 0;
  var first = (function(){ var m = document.getElementById('main'); var kids = [].filter.call(m.querySelectorAll('section.card, .exc, .dailyplan-bar'), function (x) {
    var b = x.getBoundingClientRect(); return b.height > 0 && !x.closest('.today-off') && !x.closest('[hidden]'); });
    return kids.length ? (kids[0].id || kids[0].className) : ''; })();
  var rows = [].map.call(c.querySelectorAll('.fu-rows > .fu-row'), function (x) {
    var b = x.getBoundingClientRect();
    return { key: x.getAttribute('data-fu-key'), name: (x.querySelector('.fu-name') || {}).textContent || '',
      driver: (x.querySelector('.fu-driver') || {}).textContent || '', num: (x.querySelector('.msgq-num') || {}).textContent || '',
      buttons: [].map.call(x.querySelectorAll('button.btn'), function (b) { return b.textContent.trim(); }),
      primaries: x.querySelectorAll('.btn--primary').length, l: b.left, r: b.right };
  });
  var older = c.querySelector('.fu-older');
  return JSON.stringify({ top: r.top, left: r.left, right: r.right, hidden: hidden, first: first, vw: window.innerWidth,
    sideways: document.documentElement.scrollWidth > window.innerWidth + 1,
    title: (c.querySelector('.fu-title') || {}).textContent || '', rows: rows,
    older: older ? (older.querySelector('.fu-older-what') || {}).textContent || '' : null,
    olderRows: [].map.call(c.querySelectorAll('.fu-older-rows .fu-row'), function (x) { return x.getAttribute('data-fu-key'); }),
    olderOpen: !!(c.querySelector('.fu-older-rows') && !c.querySelector('.fu-older-rows').hidden),
    skip: !!c.querySelector('[data-act="fu-older-skip"]'), send: !!c.querySelector('[data-act="fu-older-send"]') });
})()`;
/* Tap TEXT on a row, walk the two-step sheet, then answer "Did you send it?" with YES. */
const textAndSend = async ({ js, waitFor }, host, key) => {
  await js(`(function(){ var r = document.querySelector('#${host} [data-fu-key="${key}"]'); r.scrollIntoView({ block: 'center' }); r.querySelector('[data-act="msgq-text"]').click(); return 1; })()`);
  const step1 = await waitFor(`!!document.querySelector('#gvSheet[data-gv-step="1"] #gvCopyNumber') && /\\d{3}-\\d{4}/.test(document.getElementById('gvNumber').textContent)`, 8000);
  await js(`document.getElementById('gvNext').click(); 1`);
  const step2 = await waitFor(`!!document.getElementById('gvMsg')`, 5000);
  const words = await js(`(document.getElementById('gvMsg')||{}).value||''`);
  await js(`document.getElementById('gvCopyOpen').click(); 1`);
  await waitFor(`!!document.getElementById('gvDone')`, 5000);
  const nothingYet = !(await events(key.split(':')[1])).some((e) => /_SENT$/.test(e.type));
  await js(`document.getElementById('gvDone').click(); 1`);
  const asked = await waitFor(`/Did you send it/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 5000);
  await js(`(function(){ var y = document.querySelector('.float-panel [data-yes]'); if (y) y.click(); return 1; })()`);
  return { step1, step2, words, nothingYet, asked };
};

/* ================================================================== LYLE */
const lyle = await Chrome.launch('tests/browser/artifacts');
if (!lyle) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
{
  const t = tools(lyle); const { js, waitFor } = t;
  await enroll(lyle, 'OPERATOR', 'FC Lyle');
  ok('the Operator app opens as Lyle (OPERATOR)', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  await instrument(js);

  console.log('\n== Lyle\'s TODAY: the top card, no MORE, no filter ==');
  ok('the card is on TODAY', await waitFor(`!!document.querySelector('#fuTodayBody #fuCard .fu-row')`, 40000));
  let c = JSON.parse(await js(CARD('fuTodayBody')));
  eq('  it says whose deliveries and how many', c.title, 'Yesterday\'s deliveries: 3 follow-up texts');
  ok('  it is showing, at the top of the screen, the first card', !c.hidden && c.top < 300 && /fuCard|fu-card/.test(c.first), { top: c.top, first: c.first, hidden: c.hidden });
  ok('  inside the screen sideways at 390, the page does not scroll sideways', c.left >= -0.5 && c.right <= c.vw + 0.5 && !c.sideways && c.rows.every((r) => r.l >= c.left - 0.5 && r.r <= c.right + 0.5), c);
  eq('  one row each for yesterday\'s customers', c.rows.map((r) => r.key).sort(), ['FOLLOW_UP:' + ALICE, 'FOLLOW_UP:' + BOB, 'FOLLOW_UP:' + CARA].sort());
  const aliceRow = c.rows.find((r) => r.key === 'FOLLOW_UP:' + ALICE) || {};
  ok('  a row names the customer, the driver\'s first name and the number', /Alice/.test(aliceRow.name) && /Silas/.test(aliceRow.driver) && /555/.test(aliceRow.num), aliceRow);
  ok('  Cara\'s driver is Conrad', /Conrad/.test((c.rows.find((r) => r.key === 'FOLLOW_UP:' + CARA) || {}).driver || ''), c.rows);
  ok('  ONE button on each row, TEXT, and it is the only primary', c.rows.every((r) => r.buttons.length === 1 && r.buttons[0] === 'TEXT' && r.primaries === 1), c.rows.map((r) => r.buttons));
  eq('  the older ones are ONE line', c.older, '4 older follow-ups');
  ok('  with SEND and SKIP ALL OLDER THAN 7 DAYS, and its rows folded away', c.send && c.skip && !c.olderOpen, c);
  await js(`window.scrollTo(0,0); var t = document.getElementById('toast'); if (t) t.hidden = true; 1`);
  await lyle.screenshot('followups-today-390');

  console.log('\n== the number copies; TEXT is the existing two-step sheet; I SENT IT takes the row off ==');
  await js(`(function(){ document.querySelector('#fuTodayBody [data-fu-key="FOLLOW_UP:${ALICE}"] [data-act="msgq-copynum"]').click(); return 1; })()`);
  ok('tapping the number copies it, digits only', await waitFor(`window.__copied.some(function (t) { return /^5550171\\d{3}$/.test(t); })`, 5000), await js(`window.__copied`));
  const sent = await textAndSend(t, 'fuTodayBody', 'FOLLOW_UP:' + ALICE);
  ok('TEXT opens step 1: the number, with COPY NUMBER', sent.step1);
  ok('  step 2 is the check-in\'s own words, signed by Lyle, with no em dash', sent.step2 && /^Hi .*, this is Lyle with High School Firewood\. I wanted to check in after your delivery yesterday\./.test(sent.words) && !/—/.test(sent.words), sent.words);
  ok('  opening Google Voice recorded nothing', sent.nothingYet);
  ok('  DONE asks "Did you send it?"', sent.asked);
  ok('I SENT IT takes Alice\'s check-in off the card', await waitFor(`!document.querySelector('#fuTodayBody [data-fu-key="FOLLOW_UP:${ALICE}"]')`, 15000));
  const aliceSent = (await events(ALICE)).find((e) => e.type === 'FOLLOW_UP_SENT');
  ok('  recorded through the existing endpoint, as Lyle', !!aliceSent && aliceSent.actor_id === 'OPERATOR', aliceSent);

  console.log('\n== N older follow-ups: SEND opens them; SKIP ALL OLDER THAN 7 DAYS asks first and sends nothing ==');
  await js(`document.querySelector('#fuTodayBody [data-act="fu-older-send"]').click(); 1`);
  ok('SEND opens the older rows', await waitFor(`document.querySelectorAll('#fuTodayBody .fu-older-rows:not([hidden]) .fu-row').length === 4`, 5000), JSON.parse(await js(CARD('fuTodayBody'))).olderRows);
  c = JSON.parse(await js(CARD('fuTodayBody')));
  eq('  newest first, Dan (4 days) leading', c.olderRows[0], 'FOLLOW_UP:' + DAN);
  ok('  each with its own TEXT', await js(`[].every.call(document.querySelectorAll('#fuTodayBody .fu-older-rows .fu-row'), function (r) { return r.querySelectorAll('[data-act="msgq-text"]').length === 1; })`));
  await js(`document.querySelector('#fuTodayBody [data-act="fu-older-skip"]').click(); 1`);
  ok('SKIP ALL OLDER THAN 7 DAYS asks first, saying how many and that nothing is sent',
    await waitFor(`/3/.test((document.querySelector('.float-panel')||{}).innerText||'') && /nothing is sent/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 5000),
    await js(`(document.querySelector('.float-panel')||{}).innerText||''`));
  await js(`(function(){ var c = document.querySelector('.float-panel [data-no]'); if (c) c.click(); return 1; })()`);
  await wait(600);
  ok('  Cancel records nothing', !(await events(ERIN)).some((e) => e.type === 'FOLLOW_UP_SKIPPED'));
  await js(`document.querySelector('#fuTodayBody [data-act="fu-older-skip"]').click(); 1`);
  await waitFor(`!!document.querySelector('.float-panel [data-yes]')`, 5000);
  await js(`document.querySelector('.float-panel [data-yes]').click(); 1`);
  ok('  YES leaves one older follow-up (Dan, 4 days), and no skip button for it', await waitFor(`(function(){ var w = document.querySelector('#fuTodayBody .fu-older-what'); return w && w.textContent === '1 older follow-up' && !document.querySelector('#fuTodayBody [data-act="fu-older-skip"]'); })()`, 20000),
    JSON.parse(await js(CARD('fuTodayBody'))));
  for (const [nm, id] of [['Erin', ERIN], ['Fred', FRED], ['Gina', GINA]]) {
    const ev = await events(id);
    ok('  ' + nm + ': a skip is on the record, with its reason, and nothing was sent', ev.some((e) => e.type === 'FOLLOW_UP_SKIPPED' && e.body_text) && !ev.some((e) => /_SENT$/.test(e.type)), ev.map((e) => [e.type, e.status]));
  }
  ok('  and their review requests do not come back in their place', await js(`!document.querySelector('#fuTodayBody [data-fu-key$=":${ERIN}"], #fuTodayBody [data-fu-key$=":${FRED}"], #fuTodayBody [data-fu-key$=":${GINA}"]')`));
  ok('  Dan was never touched', !(await events(DAN)).length);

  console.log('\n== the same card, on top of NOW ==');
  await js(`document.querySelector('#tabs [data-screen="now"]').click(); 1`);
  ok('NOW carries the card', await waitFor(`!!document.querySelector('#nowFollowups #fuCard .fu-row')`, 30000));
  c = JSON.parse(await js(CARD('nowFollowups')));
  ok('  at the top of NOW', !c.hidden && c.top < 300, { top: c.top });
  ok('  with the same rows: Bob and Cara still owed their check-in', c.rows.some((r) => r.key === 'FOLLOW_UP:' + BOB) && c.rows.some((r) => r.key === 'FOLLOW_UP:' + CARA), c.rows.map((r) => r.key));
  ok('  inside the screen sideways', c.left >= -0.5 && c.right <= c.vw + 0.5 && !c.sideways, c);
  await js(`window.scrollTo(0,0); var t = document.getElementById('toast'); if (t) t.hidden = true; 1`);
  await lyle.screenshot('followups-now-390');
  const fromNow = await textAndSend(t, 'nowFollowups', 'FOLLOW_UP:' + CARA);
  ok('TEXT on NOW is the same sheet and question', fromNow.step1 && fromNow.step2 && fromNow.asked, fromNow);
  ok('  and I SENT IT takes Cara off the card on NOW', await waitFor(`!document.querySelector('#nowFollowups [data-fu-key="FOLLOW_UP:${CARA}"]')`, 15000));
  lyle.close();
}

/* ================================================================== BRAY */
console.log('\n== Bray\'s TODAY: the same card, the same server truth ==');
{
  const bray = await Chrome.launch('tests/browser/artifacts');
  if (!bray) ok('Chrome for Bray started', false);
  else {
    const t = tools(bray); const { js, waitFor } = t;
    await enroll(bray, 'BRAY', 'FC Bray');
    ok('the Operator app opens as Bray', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
    await instrument(js);
    ok('Bray\'s TODAY carries the card', await waitFor(`!!document.querySelector('#fuTodayBody #fuCard .fu-row')`, 40000));
    const c = JSON.parse(await js(CARD('fuTodayBody')));
    ok('  showing, as the first card', !c.hidden && /fuCard|fu-card/.test(c.first), { first: c.first, hidden: c.hidden });
    ok('  Lyle\'s sends are gone for Bray too (Alice\'s and Cara\'s check-ins)', !c.rows.some((r) => r.key === 'FOLLOW_UP:' + ALICE || r.key === 'FOLLOW_UP:' + CARA), c.rows.map((r) => r.key));
    ok('  Bob is still owed his check-in', c.rows.some((r) => r.key === 'FOLLOW_UP:' + BOB), c.rows.map((r) => r.key));
    const b = await textAndSend(t, 'fuTodayBody', 'FOLLOW_UP:' + BOB);
    ok('  Bray\'s TEXT is the same sheet, signed by Bray', b.step1 && /this is Bray with High School Firewood/.test(b.words), b.words);
    ok('  I SENT IT takes Bob off', await waitFor(`!document.querySelector('#fuTodayBody [data-fu-key="FOLLOW_UP:${BOB}"]')`, 15000));
    const bobSent = (await events(BOB)).find((e) => e.type === 'FOLLOW_UP_SENT');
    ok('  recorded as Bray', !!bobSent && bobSent.actor_id === 'BRAY', bobSent);
    bray.close();
  }
}
{
  const q = (await call('/api/operator/messages?type=DAY_AFTER')).data.items || [];
  ok('server truth: no check-in left for Alice, Bob or Cara', !q.some((i) => i.type === 'FOLLOW_UP' && [ALICE, BOB, CARA].includes(i.order_id)), q.filter((i) => MINE.includes(i.order_id)).map((i) => i.key));
}

/* leave the database as it was found: this suite's deliveries are finished */
for (const id of MINE) {
  for (const type of ['FOLLOW_UP_SKIPPED', 'REVIEW_REQUEST_SENT']) {
    sql(`INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
         VALUES (${lit('ce_fcpost_' + type + id)}, ${lit(id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(type === 'FOLLOW_UP_SKIPPED' ? 'SKIPPED' : 'SENT')}, datetime('now'), datetime('now'));`);
  }
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
