/* THE FOLLOW-UP SEQUENCE AND REFERRALS (referral-followup-1, owner 2026-10-20; followup-seq-2, Lyle 2026-10-21).
 *
 * As BRAY, at 320 wide and again at 200% text:
 *   - WAITING FOR THEIR ANSWER: after the check-in a customer stays on Follow-up texts, "Waiting for their answer",
 *     How did they answer? Happy / Problem / Already left a review. Days later, Happy brings the review text (Lyle's
 *     words, one link); Copy, Did you send it?, I sent it records REVIEW_REQUEST_SENT.
 *   - ALREADY LEFT A REVIEW: no text at all; the card says the share ask comes one week later, and when.
 *   - DAY 8 (seven days after the check-in): "Step 3 of 3: one week later, ask them to share", Lyle's words signed
 *     "it's Bray"; I sent it records REFERRAL_ASK_SENT. Then "Who did you share it with?" -> They gave us names ->
 *     TODAY's Referral leads, each with a first text; I sent it / Skip close them. The app never sends.
 *   - A PROBLEM case never gets day 8; the driver's door yes opens the names question at once and still gets day 8;
 *     a door no gets no day 8.
 * Screenshots: referral-waiting-320, referral-step3-320, referral-names-320-200, referral-lead-320-200.
 *
 *   node tests/browser/referral-followup.browser.mjs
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
/* Letters, not digits, in the names (the greeting reads the surname); one surname per run. */
const LAST = 'Rf' + stamp.split('').map((d) => 'abcdefghij'[Number(d)]).join('');
const PHONE_BASE = 2000 + (Number(stamp) % 7000);

const BUSINESS_TODAY = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const D1 = addDays(BUSINESS_TODAY, -1), D2 = addDays(BUSINESS_TODAY, -2), D3 = addDays(BUSINESS_TODAY, -3);
const D7 = addDays(BUSINESS_TODAY, -7), D8 = addDays(BUSINESS_TODAY, -8);

/* ------------------------------------------------------------- fixtures */
const DRV = 'drv_rf_' + stamp;
sql(`INSERT OR IGNORE INTO drivers (id, display_name, active, training_status, driver_tier, role, created_at, updated_at)
  VALUES (${lit(DRV)}, ${lit('Dex Referdriver')}, 1, 'READY', 1, 'DRIVER', datetime('now'), datetime('now'));`);
let n = 0;
const phoneOf = (i) => '(555) 041-' + String(PHONE_BASE + i).padStart(4, '0');
const fixture = (first, day = D1) => {
  const i = ++n;
  const oid = 'ord_rf_' + i + '_' + stamp, sid = 'stp_rf_' + i + '_' + stamp, rid = 'rte_rf_' + day + '_' + stamp;
  sql(`INSERT OR IGNORE INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
       VALUES (${lit(rid)}, ${lit(day)}, ${lit(DRV)}, 'APPROVED', 1, datetime('now'), datetime('now'));`);
  sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, package, service, order_status, requested_date, planned_date,
        amount_due_cents, created_at, updated_at, data_mode)
       VALUES (${lit(oid)}, ${lit('rfk' + i + stamp)}, ${lit(first + ' ' + LAST)}, ${lit(phoneOf(i))}, ${lit(i + ' Referral Rd, Cumming')},
               'SOPHOMORE', 'STACKED', 'COMPLETED', ${lit(day)}, ${lit(day)}, 10900, datetime('now'), datetime('now'), 'PRODUCTION');`);
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, created_at, updated_at)
       VALUES (${lit(sid)}, ${lit(rid)}, ${lit(oid)}, ${i}, 'COMPLETE', datetime('now'), datetime('now'));`);
  sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (${lit('ev_rf_' + i + stamp)}, ${lit(sid)}, 'COMPLETE', '{"service":"STACKED"}', ${lit(day + 'T18:00:00.000Z')}, ${lit(day + 'T18:00:00.000Z')});`);
  return { oid, sid };
};
/* Something said or sent on a given (earlier) day: the API would stamp it today. */
const said = (f, type, day, tag = '') => sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
  VALUES (${lit('ce_rf_' + type + tag + '_' + f.oid)}, ${lit(f.oid)}, ${lit(type)}, 'SMS', 'fixture', 'OPERATOR', 'BRAY', 'SENT', ${lit(day + 'T15:00:00.000Z')}, datetime('now'));`);
/* The Driver app's record of its own ask at the door (driver-fixes-2): a NOTE { kind: 'REFERRAL_ASK' }. */
const doorAsk = (f, answer) => sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
  VALUES (${lit('ev_rfnote_' + f.sid)}, ${lit(f.sid)}, 'NOTE', ${lit(JSON.stringify({ kind: 'REFERRAL_ASK', answer, sent: answer === 'YES', asked: true, at: D1 + 'T18:05:00.000Z' }))},
          ${lit(D1 + 'T18:05:00.000Z')}, ${lit(D1 + 'T18:05:00.000Z')});`);

/* Wes: delivered three days ago, checked in two days ago, has not answered yet. */
const WES = fixture('Wes', D3); said(WES, 'FOLLOW_UP_SENT', D2);
/* Kim: delivered yesterday, checked in today; she has already left a review. */
const KIM = fixture('Kim', D1);
await call('/api/operator/comms', { body: { order_id: KIM.oid, type: 'FOLLOW_UP_SENT', body_text: 'fixture check-in', confirm_sent: true, channel: 'SMS' } });
/* Mary: delivered eight days ago, checked in seven days ago, answered happily, review ask sent: today is her day 8. */
const MARY = fixture('Mary', D8); said(MARY, 'FOLLOW_UP_SENT', D7); said(MARY, 'FOLLOW_UP_ALL_GOOD', D7); said(MARY, 'REVIEW_REQUEST_SENT', D7);
/* Pam: the same dates, but she reported a problem first (fixed since, and happy after). */
const PAM = fixture('Pam', D8); said(PAM, 'FOLLOW_UP_SENT', D7); said(PAM, 'FOLLOW_UP_PROBLEM', D7);
sql(`INSERT INTO service_recovery (id, original_order_id, original_date, reason, status, pricing_treatment, data_mode, entered_by, created_at, updated_at)
     VALUES (${lit('sr_rf_' + stamp)}, ${lit(PAM.oid)}, ${lit(D8)}, 'Short load', 'FULFILLED', 'UNRESOLVED', 'PRODUCTION', 'BRAY', datetime('now'), datetime('now'));`);
said(PAM, 'FOLLOW_UP_ALL_GOOD', D2, '_later'); said(PAM, 'REVIEW_REQUEST_SENT', D2);
/* Dora and Nora: delivered yesterday; the driver asked at the door (yes / no). */
const DORA = fixture('Dora', D1), NORA = fixture('Nora', D1);
doorAsk(DORA, 'YES'); doorAsk(NORA, 'NO');
const MINE = [WES.oid, KIM.oid, MARY.oid, PAM.oid, DORA.oid, NORA.oid];
const events = async (id) => (((await call('/api/operator/comms?order_id=' + id)).data || {}).events || []);
const typesOf = async (id) => (await events(id)).map((e) => e.type);
const REVIEW_WORDS = "Thank you so much! Our goal this year is to be the top-rated firewood company in Georgia, and reviews make a huge difference for our high school crew.\n\nIf you have a minute, would you leave us a quick review? Thank you!\n\nhttps://g.page/r/CfjM3MezTkQxEBM/review";
const SHARE_WORDS = (greeting, sender) => 'Hi ' + greeting + ", it's " + sender + " with High School Firewood. Hope you've been enjoying your firewood this past week!\n\nIf you have a friend or neighbor who could use some, we'd be grateful if you passed along our info. A quick post in your neighborhood Nextdoor or Facebook group helps a lot too.\n\nThanks for supporting our students!\n\n(404) 698-1463\n\nhighschoolfirewood.com";

/* ------------------------------------------------------------- the browser */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
const waitFor = async (cond, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; };
const bigText = (on) => js(`document.documentElement.style.fontSize = ${on ? "'32px'" : "''"}; 1`);
/* The mechanical faults at this width and text size: sideways scroll, a control under 44 points, clipped leaf text. */
const MEASURE = `(function(){ var vis = function (e) { var s = getComputedStyle(e); if (s.display === 'none' || s.visibility === 'hidden') return false;
    var r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  var small = [], clipped = [];
  [].forEach.call(document.querySelectorAll('#todayRunPg button, #todayRunPg input, #opSheet button, #opSheet input'), function (b) {
    if (!vis(b)) return; var r = b.getBoundingClientRect(); if (r.width < 44 || r.height < 44) small.push({ t: (b.textContent || b.className).trim().slice(0, 30), w: Math.round(r.width), h: Math.round(r.height) }); });
  [].forEach.call(document.querySelectorAll('#todayRunPg p, #todayRunPg li, #opSheet p, #opSheet li'), function (e) {
    if (!vis(e) || e.children.length) return; if (e.scrollWidth > e.clientWidth + 2) clipped.push((e.textContent || '').slice(0, 40)); });
  return JSON.stringify({ sideways: document.documentElement.scrollWidth > window.innerWidth + 1, small: small, clipped: clipped }); })()`;
const PAGE = `(function(){ var p = document.querySelector('#todayRunPg .run'); if (!p) return JSON.stringify({ none: true });
  return JSON.stringify({ kind: p.getAttribute('data-run'), phase: p.getAttribute('data-phase'), order: p.getAttribute('data-order'),
    step: p.getAttribute('data-step'), label: (document.getElementById('ccStep')||{}).textContent || '',
    name: (p.querySelector('.run-name')||{}).textContent || '', line: (p.querySelector('.run-line')||{}).textContent || '',
    from: (document.getElementById('leadFrom')||{}).textContent || '', tel: (p.querySelector('#ccTel')||{}).textContent || '',
    words: (document.getElementById('runText')||{}).textContent || '',
    buttons: [].map.call(p.querySelectorAll('.pg-actions button'), function (b) { return b.textContent.trim(); }),
    mains: p.querySelectorAll('.btn-main').length }); })()`;
/* The sheet's card only: the run page behind it can carry the same ids for another customer. */
const CARD = `(function(){ var c = document.querySelector('#opSheet #ccCard'); if (!c) return JSON.stringify({ none: true });
  var q = function (sel) { return (c.querySelector(sel)||{}).textContent || ''; };
  return JSON.stringify({ order: c.getAttribute('data-order'), kind: c.getAttribute('data-kind'), step: c.getAttribute('data-step'), phase: c.getAttribute('data-phase'),
    label: q('#ccStep'), door: q('#ccDoor'), namesQ: q('#ccNamesQ'), namesBtn: !!c.querySelector('[data-act="cc-names"]'),
    rows: c.querySelectorAll('.cc-nm-row').length, leads: [].map.call(c.querySelectorAll('.cc-lead'), function (l) { return [l.textContent, l.getAttribute('data-status')]; }),
    text: q('#ccText') }); })()`;
const openCard = async (id) => {
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); window.__hsfOpenCustomer(${JSON.stringify(id)}); return 1; })()`);
  return waitFor(`(document.querySelector('#opSheet #ccCard')||{getAttribute:function(){return null;}}).getAttribute('data-order') === ${JSON.stringify(id)}`, 20000);
};
const closeCard = () => js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);

try {
  await chrome.setViewport(320, 760);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await js(`(function(){var pc=document.getElementById('pinCard');
    if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='BRAY';
      document.getElementById('deviceLabel').value='RF Bray '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as Bray, at 320 wide', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  await js(`(function(){ window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = [];
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied.push(t); return Promise.resolve(); } } }); } catch (e) {}
    localStorage.setItem('hsf_operator_texting', 'GOOGLE_VOICE'); return 1; })()`);

  const openFollow = async (f) => {
    await js(`window.__hsfOpenPath('follow', ${JSON.stringify(f.oid)}); 1`);
    return waitFor(`(document.querySelector('#todayRunPg .run[data-run="follow"][data-phase="item"]')||{getAttribute:function(){}}).getAttribute('data-order') === ${JSON.stringify(f.oid)}`, 30000);
  };
  const measureBoth = async (label) => {
    let m = JSON.parse(await js(MEASURE));
    ok('  ' + label + ' at 320: no sideways scroll, nothing under 44 points, nothing clipped', !m.sideways && !m.small.length && !m.clipped.length, m);
    await bigText(true); await wait(300);
    m = JSON.parse(await js(MEASURE));
    ok('  ' + label + ' at 320 and 200% text: the same', !m.sideways && !m.small.length && !m.clipped.length, m);
    await bigText(false);
  };
  const quietToast = `var t = document.getElementById('toast'); if (t) t.hidden = true;`;

  console.log('\n== step 2: waiting for their answer, then Happy, and the review text is right there days later ==');
  ok('Wes (checked in two days ago, no answer yet) is on Follow-up texts', await openFollow(WES));
  ok('  "Step 2 of 3: ask for a review", Waiting for their answer, How did they answer?', await waitFor(`(function(){ var p = document.querySelector('#todayRunPg .run');
    return p.getAttribute('data-kind') === 'answer' && (document.getElementById('ccStep')||{}).textContent === 'Step 2 of 3: ask for a review' &&
      /^Waiting for their answer \\(check-in sent /.test((document.getElementById('ccWaiting')||{}).textContent||'') && !!document.getElementById('ccQuestion'); })()`, 20000),
    JSON.parse(await js(PAGE)));
  let pg = JSON.parse(await js(PAGE));
  eq('  the four answers (no-reply-1 adds Did not respond), and Next customer as the one main button', [await js(`[].map.call(document.querySelectorAll('#todayRunPg .cc-answers button'), function (b) { return b.textContent; })`), pg.mains, pg.buttons[pg.buttons.length - 1]],
    [['Happy', 'Problem', 'Already left a review', 'Did not respond'], 1, 'Next customer']);
  eq('  no review words yet', pg.words, '');
  await measureBoth('the waiting page');
  await js(`(function(){ ${quietToast} window.scrollTo(0,0); return 1; })()`);
  await chrome.screenshot('referral-waiting-320');
  await js(`document.querySelector('#todayRunPg [data-act="cc-happy"]').click(); 1`);
  ok('Happy: the review ask, Lyle\u2019s words, on the same page', await waitFor(`(document.getElementById('runText')||{}).textContent === ${JSON.stringify(REVIEW_WORDS)} &&
    (document.getElementById('ccStep')||{}).textContent === 'Step 2 of 3: ask for a review'`, 20000), JSON.parse(await js(PAGE)));
  ok('  Happy is on the record', (await typesOf(WES.oid)).includes('FOLLOW_UP_ALL_GOOD'));
  pg = JSON.parse(await js(PAGE));
  ok('  Copy text, and Text Wes as the main button', pg.buttons.includes('Copy text') && pg.buttons[pg.buttons.length - 1] === 'Text Wes', pg.buttons);
  await js(`window.__copied = []; document.querySelector('#todayRunPg [data-act="run-copy"]').click(); 1`);
  ok('  Copy text copies the words and asks Did you send it?', await waitFor(`!!document.querySelector('#todayRunPg .run[data-phase="ask"]')`, 8000) && (await js(`window.__copied[0] || ''`)) === REVIEW_WORDS);
  await js(`document.querySelector('#todayRunPg [data-act="run-sent"]').click(); 1`);
  let types = [];
  for (let i = 0; i < 60; i++) { types = await typesOf(WES.oid); if (types.includes('REVIEW_REQUEST_SENT')) break; await wait(300); }
  ok('I sent it records the review ask, once', types.filter((t) => t === 'REVIEW_REQUEST_SENT').length === 1, types);
  const wes = ((await call('/api/operator/orders/' + WES.oid)).data || {}).follow_up || {};
  eq('  and the share ask is next, a week after the check-in', [wes.step, wes.hold, wes.referral && wes.referral.share_due], [null, 'SHARE_LATER', addDays(D2, 7)]);

  console.log('\n== Already left a review: no text, then day 8 ==');
  ok('Kim\u2019s card opens', await openCard(KIM.oid));
  let c = JSON.parse(await js(CARD));
  eq('  waiting for her answer', c.kind, 'answer');
  await js(`document.querySelector('#opSheet #ccCard [data-act="cc-reviewed"]').click(); 1`);
  ok('  Already left a review: no text at all, and the card says the share ask comes in a week, on which day',
    await waitFor(`(function(){ var c = document.querySelector('#opSheet #ccCard'); return c && c.getAttribute('data-kind') === 'hold' && !c.querySelector('#ccText') &&
      /^Next: one week later, ask them to share \\(/.test((c.querySelector('#ccHold')||{}).textContent||''); })()`, 20000), JSON.parse(await js(CARD)));
  types = await typesOf(KIM.oid);
  ok('  recorded the existing way (it feeds the driver\u2019s review bonus), and no thank-you', types.includes('REVIEW_ALREADY_REVIEWED') && !types.includes('THANK_YOU_SENT'), types);
  const kim = ((await call('/api/operator/orders/' + KIM.oid)).data || {}).follow_up || {};
  eq('  day 8 is seven days after today\u2019s check-in', kim.referral && kim.referral.share_due, addDays(BUSINESS_TODAY, 7));
  await closeCard();

  console.log('\n== day 8: one week later, ask them to share ==');
  ok('Mary (checked in seven days ago, happy, review ask sent) is on Follow-up texts today', await openFollow(MARY));
  ok('  "Step 3 of 3: one week later, ask them to share"', await waitFor(`(document.getElementById('ccStep')||{}).textContent === 'Step 3 of 3: one week later, ask them to share'`, 20000), JSON.parse(await js(PAGE)));
  pg = JSON.parse(await js(PAGE));
  eq('  Lyle\u2019s words, signed "it\u2019s Bray"', pg.words, SHARE_WORDS('Ms. ' + LAST, 'Bray'));
  ok('  no discount and nothing about the driver', !/discount|free|\$|driver|Dex/i.test(pg.words), pg.words);
  ok('  one main button, Text Mary; Copy text beside it', pg.mains === 1 && pg.buttons.includes('Copy text') && pg.buttons[pg.buttons.length - 1] === 'Text Mary', pg.buttons);
  ok('  no names question before the ask goes out', !(await js(`!!document.getElementById('ccNamesQ')`)));
  await measureBoth('the day-8 page');
  await js(`(function(){ ${quietToast} var w = document.getElementById('runText'); if (w) w.scrollIntoView({ block: 'center' }); return 1; })()`);
  await chrome.screenshot('referral-step3-320');
  await js(`window.__copied = []; document.querySelector('#todayRunPg [data-act="run-copy"]').click(); 1`);
  ok('  Copy text copies the exact words and asks Did you send it?, still saying step 3',
    await waitFor(`!!document.querySelector('#todayRunPg .run[data-phase="ask"]') && (document.getElementById('ccStep')||{}).textContent === 'Step 3 of 3: one week later, ask them to share'`, 8000) &&
    (await js(`window.__copied[0] || ''`)) === pg.words);
  ok('  nothing is recorded by copying', !(await typesOf(MARY.oid)).includes('REFERRAL_ASK_SENT'));
  await js(`document.querySelector('#todayRunPg [data-act="run-sent"]').click(); 1`);
  types = [];
  for (let i = 0; i < 60; i++) { types = await typesOf(MARY.oid); if (types.includes('REFERRAL_ASK_SENT')) break; await wait(300); }
  ok('I sent it records the share ask, once, and no thank-you', types.filter((t) => t === 'REFERRAL_ASK_SENT').length === 1 && !types.includes('THANK_YOU_SENT'), types);
  ok('  and Mary leaves Follow-up texts', await waitFor(`(document.querySelector('#todayRunPg .run')||{getAttribute:function(){}}).getAttribute('data-order') !== ${JSON.stringify(MARY.oid)}`, 15000));
  const shared = (await events(MARY.oid)).find((e) => e.type === 'REFERRAL_ASK_SENT');
  eq('  the words she was sent are on the record', shared && shared.body_text, pg.words);

  console.log('\n== a problem case never gets day 8 ==');
  const pam = ((await call('/api/operator/orders/' + PAM.oid)).data || {}).follow_up || {};
  ok('Pam (a problem, fixed, then happy, same dates as Mary): no share ask, and the card says why',
    pam.step !== 'REFERRAL_ASK' && !(pam.referral && pam.referral.share_due) && pam.hold === 'PROBLEM', [pam.step, pam.hold, pam.referral]);
  ok('  and she is not on the queue', !(((await call('/api/operator/messages?type=DAY_AFTER')).data || {}).items || []).some((i) => i.order_id === PAM.oid));

  console.log('\n== Who did you share it with? ==');
  ok('Mary\u2019s card opens', await openCard(MARY.oid));
  c = JSON.parse(await js(CARD));
  ok('  it asks Who did you share it with?, with They gave us names', c.namesQ === 'Who did you share it with?' && c.namesBtn && !c.label, c);
  await js(`document.querySelector('#opSheet #ccCard [data-act="cc-names"]').click(); 1`);
  ok('  They gave us names opens one name and phone', await waitFor(`document.querySelectorAll('#opSheet #ccNames .cc-nm-row').length === 1`, 5000));
  const fill = (i, name, phone) => js(`(function(){ var r = document.querySelectorAll('#opSheet #ccNames .cc-nm-row')[${i}];
    r.querySelector('.cc-nm-name').value = ${JSON.stringify(name)}; r.querySelector('.cc-nm-phone').value = ${JSON.stringify(phone)}; return 1; })()`);
  const GINA = 'Gina ' + LAST + 'fr', HAL = 'Hal ' + LAST + 'fr';
  await fill(0, GINA, '12');
  await js(`document.querySelector('#opSheet #ccNames [data-act="cc-names-save"]').click(); 1`);
  await wait(500);
  ok('  a number that is not 10 digits is refused before anything is saved', (await js(`document.querySelectorAll('#opSheet #ccNames .cc-nm-row').length`)) === 1 &&
    !(((await call('/api/operator/referral-leads')).data || {}).leads || []).some((l) => l.referred_by_order_id === MARY.oid));
  await fill(0, GINA, phoneOf(51));
  await js(`document.querySelector('#opSheet #ccNames [data-act="cc-names-add"]').click(); 1`);
  ok('  Add another keeps what was typed and adds a row', await waitFor(`document.querySelectorAll('#opSheet #ccNames .cc-nm-row').length === 2 && document.querySelector('#opSheet #ccNames .cc-nm-name').value === ${JSON.stringify(GINA)}`, 5000));
  await fill(1, HAL, phoneOf(52));
  await bigText(true); await wait(300);
  let m = JSON.parse(await js(MEASURE));
  ok('  the form at 320 and 200% text: no sideways scroll, inputs and buttons 44 points or more, nothing clipped', !m.sideways && !m.small.length && !m.clipped.length, m);
  await js(`(function(){ var t = document.getElementById('toast'); if (t) t.hidden = true; var n = document.querySelector('#opSheet #ccNames'); if (n) n.scrollIntoView({ block: 'start' }); return 1; })()`);
  await chrome.screenshot('referral-names-320-200');
  await bigText(false);
  await js(`document.querySelector('#opSheet #ccNames [data-act="cc-names-save"]').click(); 1`);
  ok('  Save names lists both on her card, waiting on Referral leads', await waitFor(`document.querySelectorAll('#opSheet #ccLeads .cc-lead[data-status="OPEN"]').length === 2 && !document.querySelector('#opSheet #ccNames .cc-nm-row')`, 20000),
    JSON.parse(await js(CARD)));
  c = JSON.parse(await js(CARD));
  ok('  each with its number', c.leads.some((l) => l[0].indexOf(GINA) === 0 && /555-041-/.test(l[0])) && c.leads.some((l) => l[0].indexOf(HAL) === 0), c.leads);
  ok('  and They gave us more names, for later', await js(`/They gave us more names/.test((document.querySelector('#opSheet #ccCard [data-act="cc-names"]')||{}).textContent||'')`));
  await closeCard();

  console.log('\n== the driver asked at the door ==');
  ok('Dora (said yes at the door): her card opens', await openCard(DORA.oid));
  c = JSON.parse(await js(CARD));
  eq('  "Asked at the door: said yes", and straight to Who did you share it with?', [c.door, c.namesQ, c.namesBtn], ['Asked at the door: said yes.', 'Who did you share it with?', true]);
  ok('  her step is still the check-in, with no share ask in it', c.step === 'FOLLOW_UP' && c.label === 'Step 1 of 3: check in' && !/passed along our info/.test(c.text), c);
  await closeCard();
  /* She answers happily later: the day-8 card still comes (the door ask does not use up the season). */
  await call('/api/operator/comms', { body: { order_id: DORA.oid, type: 'FOLLOW_UP_SENT', body_text: 'fixture check-in', confirm_sent: true, channel: 'SMS' } });
  await call('/api/operator/comms', { body: { order_id: DORA.oid, outcome: 'ALL_GOOD' } });
  await call('/api/operator/comms', { body: { order_id: DORA.oid, type: 'REVIEW_REQUEST_SENT', body_text: 'fixture', confirm_sent: true, channel: 'SMS' } });
  const fd = ((await call('/api/operator/orders/' + DORA.oid)).data || {}).follow_up || {};
  eq('  happy after a door yes: the share ask is still due, a week after the check-in', [fd.hold, fd.referral && fd.referral.share_due], ['SHARE_LATER', addDays(BUSINESS_TODAY, 7)]);
  ok('Nora (said no at the door): her card opens', await openCard(NORA.oid));
  c = JSON.parse(await js(CARD));
  eq('  "Asked at the door: said no", and no names question', [c.door, c.namesQ, c.namesBtn], ['Asked at the door: said no.', '', false]);
  await closeCard();
  /* Nora leaves a review later: no text, and no day-8 share ask after a door no. */
  await call('/api/operator/comms', { body: { order_id: NORA.oid, type: 'FOLLOW_UP_SENT', body_text: 'fixture check-in', confirm_sent: true, channel: 'SMS' } });
  await call('/api/operator/comms', { body: { order_id: NORA.oid, review: 'ALREADY_REVIEWED' } });
  const fn = ((await call('/api/operator/orders/' + NORA.oid)).data || {}).follow_up || {};
  ok('  when she reviews: no text, and no share ask (she said no at the door)', !fn.step && !fn.text && !(fn.referral && fn.referral.share_due), fn);

  console.log('\n== Referral leads on TODAY ==');
  await js(`(function(){ document.querySelector('.tab[data-screen="money"]').click(); document.querySelector('.tab[data-screen="today"]').click(); return 1; })()`);
  ok('TODAY has a Referral leads path', await waitFor(`!!document.querySelector('#todayBlocks [data-path="lead"]')`, 40000));
  const paths = await js(`[].map.call(document.querySelectorAll('#todayBlocks .path'), function (p) { return p.getAttribute('data-path'); })`);
  ok('  after Follow-up texts, before Other things', (paths.indexOf('follow') === -1 || paths.indexOf('follow') < paths.indexOf('lead')) &&
    (paths.indexOf('more') === -1 || paths.indexOf('lead') < paths.indexOf('more')), paths);
  ok('  its count includes Mary’s two', Number(await js(`(document.querySelector('#todayBlocks [data-path="lead"] .path-count')||{}).textContent||0`)) >= 2);
  await js(`window.__hsfOpenPath('lead', ${JSON.stringify(MARY.oid)}); 1`);
  ok('the path opens one lead per page', await waitFor(`(document.querySelector('#todayRunPg .run[data-run="lead"][data-phase="item"]')||{getAttribute:function(){}}).getAttribute('data-order') === ${JSON.stringify(MARY.oid)}`, 20000));
  pg = JSON.parse(await js(PAGE));
  const firstName = pg.name.split(' ')[0];
  ok('  the friend’s name, who referred them, and the number', [GINA, HAL].includes(pg.name) && pg.from === 'Referred by Mary ' + LAST && /^555-041-/.test(pg.tel), pg);
  eq('  the first text, signed by Bray', pg.words, 'Hi ' + firstName + ', this is Bray with High School Firewood. Mary ' + LAST +
    ' thought you might be interested in firewood.\n\nWe are a local high school crew that delivers and stacks firewood. Call or text (404) 698-1463, or order online:\n\nhighschoolfirewood.com');
  ok('  Copy text, Skip, and one main button: Text ' + firstName, pg.mains === 1 && pg.buttons.includes('Copy text') && pg.buttons.includes('Skip') && pg.buttons[pg.buttons.length - 1] === 'Text ' + firstName, pg.buttons);
  m = JSON.parse(await js(MEASURE));
  ok('  at 320: no sideways scroll, nothing under 44 points, nothing clipped', !m.sideways && !m.small.length && !m.clipped.length, m);
  await bigText(true); await wait(300);
  m = JSON.parse(await js(MEASURE));
  ok('  at 320 and 200% text: the same', !m.sideways && !m.small.length && !m.clipped.length, m);
  await js(`(function(){ var t = document.getElementById('toast'); if (t) t.hidden = true; window.scrollTo(0,0); return 1; })()`);
  await chrome.screenshot('referral-lead-320-200');
  await bigText(false);

  await js(`window.__copied = []; document.querySelector('#todayRunPg [data-act="run-copy"]').click(); 1`);
  ok('  Copy text copies the words and asks Did you send it?', await waitFor(`!!document.querySelector('#todayRunPg .run[data-run="lead"][data-phase="ask"]')`, 8000) &&
    (await js(`window.__copied[0] || ''`)) === pg.words);
  const firstLead = ((((await call('/api/operator/referral-leads')).data || {}).leads) || []).find((l) => l.name === pg.name && l.referred_by_order_id === MARY.oid);
  ok('  and nothing is recorded by copying', !!firstLead);
  await js(`document.querySelector('#todayRunPg [data-act="run-sent"]').click(); 1`);
  ok('I sent it closes the lead and the next one slides in', await waitFor(`(function(){ var p = document.querySelector('#todayRunPg .run[data-run="lead"]'); return p && p.getAttribute('data-phase') !== 'ask' && (document.querySelector('#todayRunPg .run-name')||{}).textContent !== ${JSON.stringify(pg.name)}; })()`, 15000));
  const after = ((((await call('/api/operator/referral-leads')).data || {}).leads) || []);
  ok('  the lead is no longer owed, for anyone', !after.some((l) => firstLead && l.id === firstLead.id));
  const second = JSON.parse(await js(PAGE));
  if (second.kind === 'lead' && second.phase === 'item' && [GINA, HAL].includes(second.name)) {
    await js(`document.querySelector('#todayRunPg [data-act="run-skip"]').click(); 1`);
    await wait(800);
    ok('Skip passes the other lead over, nothing sent', !((((await call('/api/operator/referral-leads')).data || {}).leads) || []).some((l) => l.referred_by_order_id === MARY.oid));
  } else ok('the second lead followed (' + JSON.stringify(second) + ')', false);
  ok('nothing was ever sent by the app: no texting link was opened', (await js(`(window.__hsfGvLog||[]).length`)) === 0);
  ok('  and Mary’s card now shows both leads closed', await openCard(MARY.oid) &&
    await waitFor(`document.querySelectorAll('#opSheet #ccLeads .cc-lead[data-status="TEXTED"]').length === 1 && document.querySelectorAll('#opSheet #ccLeads .cc-lead[data-status="SKIPPED"]').length === 1`, 15000),
    JSON.parse(await js(CARD)).leads);
  await closeCard();
} finally {
  await chrome.close();
  /* Leave the database finished: no lead or follow-up of ours left for a later suite. */
  try {
    for (const l of ((((await call('/api/operator/referral-leads')).data || {}).leads) || []).filter((x) => MINE.includes(x.referred_by_order_id))) {
      await call('/api/operator/referral-leads', { body: { lead_id: l.id, action: 'SKIP' } });
    }
    for (const id of MINE) {
      for (const [type, status] of [['FOLLOW_UP_SKIPPED', 'SKIPPED'], ['REVIEW_REQUEST_SENT', 'SENT'], ['THANK_YOU_SENT', 'SENT'], ['REFERRAL_ASK_SENT', 'SENT']]) {
        sql(`INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
             VALUES (${lit('ce_rfpost_' + type + id)}, ${lit(id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(status)}, datetime('now'), datetime('now'));`);
      }
    }
    sql(`UPDATE drivers SET active = 0 WHERE id = ${lit(DRV)};`);
  } catch (e) { console.log('   (cleanup: ' + String(e.message).slice(0, 120) + ')'); }
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
