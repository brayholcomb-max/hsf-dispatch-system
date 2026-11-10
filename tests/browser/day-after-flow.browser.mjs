/* THE DAY-AFTER TEXTS, ON A PHONE (day-after-1, 2026-10-11).
 *
 * Bray's TODAY carries one line, DAY-AFTER TEXTS: N; it opens ONE customer at a time. Each screen has the
 * customer, the driver who delivered, the day (and 1 DAY OVERDUE when it is), the finished words, and one
 * next action. TEXT IT is the existing two-step Google Voice sheet and records NOTHING; only I SENT IT
 * records a send. The check-in is followed, for the same customer, by the neutral review request; a
 * customer who has already reviewed gets a thank-you instead. Lyle does not carry the card but sends from
 * Customer messages, and a send by either clears it for both.
 *
 * Measured at 390, 320 and 200% text, with a hit-test on every button (nothing may sit on one, and nothing
 * may sit under the bottom tab bar).
 * THE CUSTOMER CARD (follow-up-card-1, owner 2026-10-19): the same day-after as two steps on one customer's card, with
 * the phone and Copy number: Step 1 of 3 (check in) -> Copy text -> Did you send it? -> I sent it; Step 2 of 3 asks
 * How did they answer? first; Happy brings up the review request (Google link), Problem opens a case, No answer yet
 * holds it until tomorrow. Measured at 390, 320 and 200% text.
 *
 *   node tests/browser/day-after-flow.browser.mjs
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

/* THE BUSINESS DAY, FROM THE SERVER (never the browser's UTC date). */
const BUSINESS_TODAY = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
const addDays = (d, n) => { const t = new Date(d + 'T12:00:00Z'); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const D1 = addDays(BUSINESS_TODAY, -1), D2 = addDays(BUSINESS_TODAY, -2);
const WEEKDAY2 = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(D2 + 'T12:00:00Z').getUTCDay()];

/* ------------------------------------------------------------- fixtures */
/* Other suites leave their own deliveries owed a text. This one judges its own: everything already in the
   queue is dealt with first (a skipped check-in and a sent request), so the sheet starts at ours. */
{
  const pre = (await call('/api/operator/messages?type=DAY_AFTER')).data.items || [];
  for (const it of pre) {
    for (const [type, status] of [['FOLLOW_UP_SKIPPED', 'SKIPPED'], ['REVIEW_REQUEST_SENT', 'SENT'], ['THANK_YOU_SENT', 'SENT'], ['REFERRAL_ASK_SENT', 'SENT']]) {
      sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
           VALUES (${lit('ce_pre_' + type + it.order_id)}, ${lit(it.order_id)}, ${lit(type)}, 'NONE', 'fixture cleanup', 'OPERATOR', 'test', ${lit(status)},
                   datetime('now'), datetime('now'));`);
    }
  }
}
const driverRow = (id, name) => sql(`INSERT OR IGNORE INTO drivers (id, display_name, active, training_status, driver_tier, role, created_at, updated_at)
  VALUES (${lit(id)}, ${lit(name)}, 1, 'READY', 1, 'DRIVER', datetime('now'), datetime('now'));`);
driverRow('drv_da_silas' + stamp, 'Silas Daytest'); driverRow('drv_da_other' + stamp, 'Conrad Daytest');
const fixture = (tag, { name, day, service = 'STACKED', driver = 'silas', complete = true, title = null, phone }) => {
  const oid = 'ord_da_' + tag + stamp;
  const did = driver === 'silas' ? 'drv_da_silas' + stamp : 'drv_da_other' + stamp;
  sql(`INSERT INTO orders (id, canonical_key, customer_name, title, phone, address, package, service, order_status, requested_date, planned_date,
        amount_due_cents, created_at, updated_at, data_mode)
       VALUES (${lit(oid)}, ${lit('dak' + tag + stamp)}, ${lit(name)}, ${title ? lit(title) : 'NULL'}, ${lit(phone || '(555) 036-' + String(1000 + tag.charCodeAt(0)))},
               ${lit(tag + ' Dayafter Rd, Cumming')}, 'SOPHOMORE', ${lit(service)}, 'COMPLETED', ${lit(day)}, ${lit(day)}, 10900, datetime('now'), datetime('now'), 'PRODUCTION');`);
  const rid = 'rte_da_' + driver + day + stamp, sid = 'stp_da_' + tag + stamp;
  sql(`INSERT OR IGNORE INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
       VALUES (${lit(rid)}, ${lit(day)}, ${lit(did)}, 'APPROVED', 1, datetime('now'), datetime('now'));`);
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, created_at, updated_at)
       VALUES (${lit(sid)}, ${lit(rid)}, ${lit(oid)}, 1, 'COMPLETE', datetime('now'), datetime('now'));`);
  if (complete) {
    sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
         VALUES (${lit('ev_da_' + tag + stamp)}, ${lit(sid)}, 'COMPLETE', ${lit(JSON.stringify({ service }))}, ${lit(day + 'T19:00:00.000Z')}, ${lit(day + 'T19:00:00.000Z')});`);
  }
  return oid;
};
const NANCY = fixture('A', { name: 'Nancy Fields', day: D2 });
const PAT = fixture('B', { name: 'Pat Dumped', day: D1, service: 'DUMPED' });
const IVY = fixture('C', { name: 'Ivy Issue', day: D1 });
const UNA = fixture('D', { name: 'Una Unknown', day: D1, driver: 'other', complete: false });
const WALT = fixture('E', { name: 'Walt Whitson', day: D1 });
const MINE = [NANCY, PAT, IVY, UNA, WALT];
const CARD_FIX = [];
const comm = async (id) => (await call('/api/operator/comms?order_id=' + id)).data.events || [];
const typesOf = async (id) => (await comm(id)).map((e) => e.type);

{
  const q = (await call('/api/operator/messages?type=DAY_AFTER')).data;
  eq('the queue is exactly the five fixtures, Nancy (overdue) first', [q.items.length, q.items[0].order_id], [5, NANCY]);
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
/* Everything a person on a phone would trip over, measured on the open day-after sheet. */
const MEASURE = `(function(){
  var sh = document.querySelector('#opSheet .sheet'); if (!sh) return JSON.stringify({ none: true });
  var vw = window.innerWidth, vh = window.innerHeight;
  var tabs = document.getElementById('tabs'); var tb = tabs && !tabs.hidden ? tabs.getBoundingClientRect() : null;
  var box = sh.getBoundingClientRect();
  var els = Array.prototype.slice.call(sh.querySelectorAll('#daBody button, #daBody a'));
  /* positions inside the sheet's own scrolling content, so two buttons are compared where they really are */
  var buttons = els.map(function (b) {
    var r = b.getBoundingClientRect();
    return { act: b.getAttribute('data-act'), text: b.textContent.trim(), l: r.left, r: r.right, t: r.top - box.top + sh.scrollTop,
      b: r.bottom - box.top + sh.scrollTop, h: r.height, clipped: b.scrollWidth > b.clientWidth + 1, covered: false };
  });
  els.forEach(function (b, i) {
    b.scrollIntoView({ block: 'center' });
    var r = b.getBoundingClientRect();
    var hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    buttons[i].covered = !(hit && (hit === b || b.contains(hit)));
  });
  var over = [];
  for (var i = 0; i < buttons.length; i++) for (var j = i + 1; j < buttons.length; j++) {
    var a = buttons[i], c = buttons[j];
    if (a.l < c.r - 1 && c.l < a.r - 1 && a.t < c.b - 1 && c.t < a.b - 1) over.push([a.act, c.act]);
  }
  var tx = document.getElementById('daText');
  var clip = [];
  Array.prototype.forEach.call(sh.querySelectorAll('#daBody p, #daBody h3'), function (n) { if (n.scrollWidth > n.clientWidth + 1) clip.push(n.id || n.className || n.tagName); });
  return JSON.stringify({ vw: vw, vh: vh, root: parseFloat(getComputedStyle(document.documentElement).fontSize),
    sheet: { l: box.left, r: box.right, t: box.top, b: box.bottom }, sideways: document.documentElement.scrollWidth > vw + 1,
    bar: tb ? { t: tb.top, b: tb.bottom, h: tb.height } : null,
    buttons: buttons, overlap: over, clip: clip,
    textWhole: tx ? tx.scrollHeight <= tx.clientHeight + 2 : null,
    head: (document.getElementById('daHead') || {}).innerText || '', text: tx ? tx.innerText : '' });
})()`;
const GEOMETRY = (m, at) => {
  ok(at + ': inside the screen sideways, page does not scroll sideways', m.sheet.l >= -0.5 && m.sheet.r <= m.vw + 0.5 && !m.sideways, { sheet: m.sheet, vw: m.vw, sideways: m.sideways });
  ok(at + ': nothing clipped, no two buttons overlap, the words are shown whole', m.clip.length === 0 && m.overlap.length === 0 && m.textWhole !== false && m.buttons.every((b) => !b.clipped), { clip: m.clip, overlap: m.overlap, whole: m.textWhole });
  ok(at + ': every button is thumb-sized and inside the sheet', m.buttons.length > 0 && m.buttons.every((b) => b.h >= 43.5 && b.l >= m.sheet.l - 0.5 && b.r <= m.sheet.r + 0.5), m.buttons.map((b) => [b.act, Math.round(b.h)]));
  ok(at + ': nothing sits on any button, and none sits under the bottom tab bar', m.buttons.every((b) => !b.covered), m.buttons.filter((b) => b.covered).map((b) => b.act));
};

/* ================================================================== BRAY */
const bray = await Chrome.launch('tests/browser/artifacts');
if (!bray) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
{
  const { js, waitFor } = tools(bray);
  await enroll(bray, 'BRAY', 'DA Bray');
  ok('the Operator app opens as Bray', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  /* A clipboard that records, a page that stays put, and a recorder for every request that changes anything. */
  const instrument = () => js(`(function(){
    window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = []; window.__writes = [];
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied.push(t); return Promise.resolve(); } } }); } catch (e) {}
    if (!window.__fetchWrapped) { window.__fetchWrapped = true; var f = window.fetch; window.fetch = function (u, o) { var m = String((o && o.method) || 'GET').toUpperCase(); if (m !== 'GET') window.__writes.push(m + ' ' + String(u) + ' ' + String((o && o.body) || '').slice(0, 160)); return f.apply(this, arguments); }; }
    return 1; })()`);
  await instrument();

  /* followups-card-1 (owner 2026-10-17): TODAY's top card is "Yesterday's deliveries: N follow-up texts", one row per
     customer; its "One at a time" opens this sheet. (It replaced the one-line DAY-AFTER TEXTS: N card.) */
  console.log('\n== TODAY: the top card, yesterday\'s deliveries, and One at a time ==');
  /* operator-redesign-1: ONE block, Follow-up texts, with the count and "N from yesterday"; one customer per page. */
  ok('Bray\'s TODAY carries the Follow-up texts path', await waitFor(`document.querySelector('#todayBlocks [data-path="follow"]')`, 40000));
  {
    const words = await js(`(document.querySelector('#todayBlocks [data-path="follow"]')||{}).innerText||''`);
    eq('  it counts five owed', await js(`((document.querySelector('#todayBlocks [data-path="follow"] .path-count')||{}).textContent||'').trim()`), '5');
    eq('  and says four are yesterday\'s', await js(`((document.querySelector('#todayBlocks [data-path="follow"] .path-hint')||{}).textContent||'').trim()`), '4 from yesterday');
    ok('  never a machine word, and ONE block', !/CUSTOMER_FOLLOW_UP|undefined/.test(words) && (await js(`document.querySelectorAll('#todayBlocks [data-path="follow"]').length`)) === 1);
    ok('  and the old follow-up controls are gone from the app', (await js(`document.querySelectorAll('[data-act="followup-queue"],[data-act="followup-copy"],[data-act="followup-text"],[data-act="review-step"]').length`)) === 0);
  }
  ok('  and it can actually be seen and tapped, without opening anything', await js(`(function(){ var b=document.querySelector('#todayBlocks [data-path="follow"]'); if(!b || b.closest('[hidden]')) return false; var r=b.getBoundingClientRect(); return r.width>0 && r.height>0; })()`));
  await bray.screenshot('da-today-390');

  console.log('\n== the sheet: Nancy, the overdue check-in ==');
  /* The one-at-a-time sheet, from Customer messages (each Follow-up texts page also opens it, at its customer: More choices). */
  await js(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','more-open'); b.setAttribute('data-id','messages'); b.hidden = true; document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  await waitFor(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]')`, 20000);
  await js(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]').click()`);
  ok('one tap opens the day-after sheet on the first customer', await waitFor(`document.querySelector('#daBody[data-da-step="FOLLOW_UP"]')`, 20000));
  let m = JSON.parse(await js(MEASURE));
  eq('the header: customer, driver, day', m.head.replace(/\s+/g, ' ').replace(/\s*1 DAY OVERDUE/, ''), 'Customer: Nancy · Delivered by Silas · ' + WEEKDAY2);
  ok('  with 1 DAY OVERDUE on it', /1 DAY OVERDUE/.test(m.head) && (await js(`(document.getElementById('daOverdue')||{}).textContent`)) === '1 DAY OVERDUE', m.head);
  ok('  position 1 of 5', /^1 of 5$/.test(await js(`(document.querySelector('.da-pos')||{}).textContent`)));
  eq('  the step is TEXT 1 · CHECK-IN', await js(`(document.querySelector('.da-step')||{}).textContent`), 'TEXT 1 · CHECK-IN');
  eq('  the finished words, whole', m.text,
    'Hi Ms. Fields, this is Bray with High School Firewood. I wanted to check in after your delivery on ' + WEEKDAY2 + '. How did everything go with the firewood, the stacking, and your experience with Silas? Is there anything we could have done better?');
  ok('  no placeholder, bracket or em dash', !/[{}\[\]<>]|undefined|null|NaN|—/.test(m.text), m.text);
  const labels = m.buttons.map((b) => b.text);
  eq('  the actions, in order', labels.slice(0, 5), ['TEXT IT', 'I SENT IT', 'SKIP', 'SNOOZE', 'CUSTOMER HAS AN ISSUE']);
  ok('  and a VIEW ALL link', labels.indexOf('VIEW ALL') !== -1, labels);
  GEOMETRY(m, '390px');
  await bray.screenshot('da-sheet-checkin-390');

  console.log('\n== TEXT IT is the Google Voice sheet and records NOTHING ==');
  await instrument();
  await js(`document.querySelector('#daBody [data-act="da-text"]').click()`);
  ok('TEXT IT opens the two-step sheet: the customer, the number', await waitFor(`document.getElementById('gvSheet') && document.getElementById('gvSheet').getAttribute('data-gv-step') === '1'`, 10000));
  {
    const t = await js(`document.getElementById('gvSheet').innerText.replace(/\\s+/g,' ')`);
    ok('  step 1 shows the name and a large number', /Nancy Fields/i.test(t) && /\d{3}-\d{3}-\d{4}/.test(t), t);
    await js(`document.getElementById('gvCopyNumber').click()`);
    await wait(400);
    await js(`document.getElementById('gvNext').click()`);
    await wait(300);
    const msg = await js(`document.getElementById('gvMsg').value`);
    ok('  step 2 shows the same finished words', msg === m.text, msg);
    await js(`document.getElementById('gvCopyOpen').click()`);
    ok('  COPY MESSAGE & OPEN GOOGLE VOICE copies exactly them', await waitFor(`window.__copied.indexOf(${JSON.stringify(m.text)}) !== -1`, 8000), await js('window.__copied'));
    ok('  Google Voice is opened, never an sms: link', await waitFor(`window.__hsfGvLog[0] === 'googlevoice://'`, 8000));
    ok('  and the number stays up until dismissed', await js(`document.getElementById('gvSheet').getAttribute('data-gv-step') === 'done' && /\\d{3}-\\d{3}-\\d{4}/.test(document.getElementById('gvSheet').innerText)`));
    eq('  NO request that changes anything was made', await js('window.__writes.length'), 0);
    eq('  and nothing is recorded on the server', (await typesOf(NANCY)).filter((x) => /_SENT$/.test(x)).length, 0);
    await js(`document.getElementById('gvDone').click()`);
    await wait(500);
    eq('  DONE only closes it: still nothing recorded', (await typesOf(NANCY)).filter((x) => /_SENT$/.test(x)).length, 0);
    ok('  and I SENT IT is now the main button', await js(`document.querySelector('#daBody [data-act="da-sent"]').classList.contains('btn--primary')`));
  }

  console.log('\n== I SENT IT records the send, and the same customer\'s review request is next ==');
  await js(`document.querySelector('#daBody [data-act="da-sent"]').click()`);
  ok('the next screen is Nancy\'s review request', await waitFor(`document.querySelector('#daBody[data-da-step="REVIEW_REQUEST"][data-da-order="${NANCY}"]')`, 20000));
  {
    const sent = (await comm(NANCY)).filter((e) => e.type === 'FOLLOW_UP_SENT');
    eq('  the check-in is recorded once, by Bray, with the words exactly as sent', [sent.length, sent[0] && sent[0].actor_id, sent[0] && sent[0].body_text], [1, 'BRAY', m.text]);
    /* followup-seq-2 (Lyle 2026-10-21): waiting for their answer first; the review words only after Happy. */
    m = JSON.parse(await js(MEASURE));
    eq('  waiting for their answer: How did they answer?, no words yet', [m.buttons.map((b) => b.text).slice(0, 3), !!m.text],
      [['HAPPY', 'PROBLEM', 'ALREADY LEFT A REVIEW'], false]);
    ok('  nothing recorded by looking', !(await typesOf(NANCY)).includes('FOLLOW_UP_ALL_GOOD'));
    await js(`document.querySelector('#daBody [data-act="da-happy"]').click()`);
    ok('  Happy is recorded and the review ask is the same customer\'s next screen', await waitFor(`!!document.getElementById('daText') && document.querySelector('#daBody[data-da-order="${NANCY}"]')`, 20000) &&
      (await typesOf(NANCY)).includes('FOLLOW_UP_ALL_GOOD'));
    m = JSON.parse(await js(MEASURE));
    eq('  the review request text is Lyle\'s, with the one link', m.text,
      "Thank you so much! Our goal this year is to be the top-rated firewood company in Georgia, and reviews make a huge difference for our high school crew.\n\nIf you have a minute, would you leave us a quick review? Thank you!\n\nhttps://g.page/r/CfjM3MezTkQxEBM/review");
    eq('  the actions', m.buttons.map((b) => b.text).slice(0, 4), ['TEXT IT', 'I SENT IT', 'ALREADY REVIEWED', 'NOT NOW']);
    ok('  no star request, no incentive, no content request', !/star|rating|discount|free|bonus|\$|mention|driver/i.test(m.text.replace('https://g.page/r/CfjM3MezTkQxEBM/review', '')));
    ok('  the header is still Nancy', /^Customer: Nancy/.test(m.head), m.head);
    GEOMETRY(m, '390px review request');
    await bray.screenshot('da-sheet-review-390');
    ok('  the review request has not been recorded yet', !(await typesOf(NANCY)).includes('REVIEW_REQUEST_SENT'));
  }
  await js(`document.querySelector('#daBody [data-act="da-notnow"]').click()`);
  ok('NOT NOW holds it and moves to the next customer', await waitFor(`document.querySelector('#daBody[data-da-order]') && document.querySelector('#daBody').getAttribute('data-da-order') !== "${NANCY}"`, 20000));
  {
    const ev = (await comm(NANCY)).find((e) => e.type === 'REVIEW_NOT_NOW');
    ok('  recorded as held until tomorrow, never as sent', !!ev && ev.body_text === addDays(BUSINESS_TODAY, 1) && !(await typesOf(NANCY)).includes('REVIEW_REQUEST_SENT'), ev);
  }

  /* ---- the rest, in whatever order the server sends them ---- */
  const header = () => js(`(document.getElementById('daHead')||{}).innerText||''`);
  const step = () => js(`(document.getElementById('daBody')||{}).getAttribute && document.getElementById('daBody').getAttribute('data-da-step')`);
  const done = new Set([NANCY]);
  const handled = {};
  for (let guard = 0; guard < 14; guard++) {
    await wait(500);   /* a person reads the next screen; the app also ignores an identical tap inside 350 ms */
    const h = (await header()).replace(/\s+/g, ' ');
    const s = await step();
    const text = await js(`(document.getElementById('daText')||{}).innerText||''`);
    const order = await js(`document.getElementById('daBody').getAttribute('data-da-order')`);
    if (!order) break;
    const name = (/^Customer: (\w+)/.exec(h) || [])[1];
    const click = (act) => js(`document.querySelector('#daBody [data-act="${act}"]').click()`);
    const advanced = (from) => waitFor(`(function(){ var b=document.getElementById('daBody'); return !b || b.getAttribute('data-da-empty') || b.getAttribute('data-da-order') !== ${JSON.stringify(from.order)} || b.getAttribute('data-da-step') !== ${JSON.stringify(from.step)}; })()`, 20000);
    handled[name + ':' + s] = { text, h };

    if (name === 'Pat' && s === 'FOLLOW_UP') {
      eq('Pat (a dump): no stacking anywhere, the driver is Silas', text,
        'Hi Pat, this is Bray with High School Firewood. I wanted to check in after your delivery yesterday. How did everything go with the firewood and your experience with Silas? Is there anything we could have done better?');
      await click('da-skip');
      ok('SKIP asks why, inline', await waitFor(`document.getElementById('daSkipWhy')`, 8000));
      await click('da-skip-go');
      await wait(1100);
      ok('  and refuses an empty reason', (await js(`!!document.getElementById('daSkipWhy')`)) && !(await typesOf(PAT)).includes('FOLLOW_UP_SKIPPED'));
      await js(`document.getElementById('daSkipWhy').value='Spoke to him at the barn'`);
      await click('da-skip-go');
      ok('  with a reason it is kept as a decision, never as a send', await waitFor(`document.querySelector('#daBody[data-da-step="REVIEW_REQUEST"][data-da-order="${PAT}"]')`, 20000));
      const sk = (await comm(PAT)).find((e) => e.type === 'FOLLOW_UP_SKIPPED');
      ok('  the reason is on the record', !!sk && /barn/.test(sk.body_text) && !(await typesOf(PAT)).includes('FOLLOW_UP_SENT'), sk);
    } else if (name === 'Pat' && s === 'REVIEW_REQUEST') {
      ok('Pat waits for his answer: no review words yet', !text && await js(`!!document.querySelector('#daBody [data-da-waiting]')`));
      await bray.screenshot('da-sheet-waiting-390');
      await click('da-reviewed');
      /* followup-seq-2: Already left a review sends NOTHING (Lyle thanks them in his Google reply); step 3 comes a week later. */
      ok('ALREADY LEFT A REVIEW: no text at all, and Pat leaves the list for now', await advanced({ order: PAT, step: 'REVIEW_REQUEST' }) &&
        !(await call('/api/operator/messages?type=DAY_AFTER')).data.items.some((i) => i.order_id === PAT));
      eq('  recorded the existing way (it feeds the driver\'s review bonus), and no thank-you or review request',
        [(await typesOf(PAT)).includes('REVIEW_ALREADY_REVIEWED'), (await typesOf(PAT)).filter((x) => /THANK_YOU_SENT|REVIEW_REQUEST_SENT/.test(x)).length], [true, 0]);
      done.add(PAT);
    } else if (name === 'Ivy' && s === 'FOLLOW_UP') {
      await click('da-issue');
      ok('CUSTOMER HAS AN ISSUE records it and moves to the next customer', await advanced({ order: IVY, step: 'FOLLOW_UP' }));
      const cases = JSON.parse(sql(`SELECT json_group_array(json_object('status', status, 'treat', pricing_treatment)) FROM service_recovery WHERE original_order_id = ${lit(IVY)};`) || '[]');
      eq('  exactly one OPEN case, money unresolved', cases, [{ status: 'OPEN', treat: 'UNRESOLVED' }]);
      ok('  and that customer is not offered a review request', !(await call('/api/operator/messages?type=DAY_AFTER')).data.items.some((i) => i.order_id === IVY));
      done.add(IVY);
    } else if (name === 'Una' && s === 'FOLLOW_UP') {
      eq('Una (only assigned, never seen delivering): the driver is not named', text,
        'Hi Una, this is Bray with High School Firewood. I wanted to check in after your delivery yesterday. How did everything go with the firewood, the stacking, and your delivery? Is there anything we could have done better?');
      await click('da-snooze');
      ok('SNOOZE holds the whole delivery until tomorrow', await advanced({ order: UNA, step: 'FOLLOW_UP' }));
      const sn = (await comm(UNA)).find((e) => e.type === 'FOLLOW_UP_SNOOZED');
      ok('  recorded with the day it comes back', !!sn && sn.body_text === addDays(BUSINESS_TODAY, 1), sn);
      done.add(UNA);
    } else if (name === 'Walt' && s === 'FOLLOW_UP') {
      await click('da-sent');
      ok('Walt\'s check-in is sent; his review request is next', await waitFor(`document.querySelector('#daBody[data-da-step="REVIEW_REQUEST"][data-da-order="${WALT}"]')`, 20000));
    } else if (name === 'Walt' && s === 'REVIEW_REQUEST' && await js(`!!document.querySelector('#daBody [data-da-waiting]')`)) {
      await click('da-happy');
      ok('Walt answered happily: his review ask is next', await waitFor(`!!document.getElementById('daText') && document.querySelector('#daBody[data-da-order="${WALT}"]')`, 20000));
    } else if (name === 'Walt' && s === 'REVIEW_REQUEST') {
      await click('da-sent');
      const adv = await advanced({ order: WALT, step: 'REVIEW_REQUEST' });
      const wt = await typesOf(WALT);
      ok('Walt\'s review request is recorded as sent and he is finished', adv && wt.includes('REVIEW_REQUEST_SENT'), { adv, wt, writes: await js('window.__writes') });
      done.add(WALT);
    } else {
      ok('an unexpected screen: ' + h + ' / ' + s, false, text);
      break;
    }
  }
  ok('every fixture customer was worked through', MINE.every((id) => id === NANCY || done.has(id)), [...done]);
  ok('the sheet ends on an honest empty state with VIEW ALL', await waitFor(`document.querySelector('#daBody[data-da-empty="1"]')`, 20000) &&
    /Nobody is owed a day-after text right now/.test(await js(`document.getElementById('daBody').innerText`)));
  await bray.screenshot('da-sheet-empty-390');

  console.log('\n== VIEW ALL opens the existing Messages list ==');
  await js(`document.querySelector('#daBody [data-act="da-viewall"]').click()`);
  ok('it closes the sheet and shows Customer messages', await waitFor(`!document.getElementById('opSheet') && document.querySelector('.msgq-head')`, 15000));
  await bray.screenshot('da-messages-390');

  /* ---- the same screens at 320 and 200% text: re-owe one delivery, open it, measure ---- */
  console.log('\n== 320px and 200% text ==');
  const LONG = fixture('F', { name: 'Bartholomew Featherstonehaugh', day: D1, phone: '(555) 036-9999' });
  sql(`UPDATE drivers SET display_name = 'Maximilian Featherstonehaugh' WHERE id = ${lit('drv_da_silas' + stamp)};`);
  await js(`document.querySelector('[data-act="go-today"]').click()`);
  await wait(800);
  for (const [w, px, label] of [[320, 16, '320px'], [390, 32, '390px at 200% text'], [320, 32, '320px at 200% text']]) {
    await bray.setViewport(w, 844);
    await js(`document.documentElement.style.fontSize='${px}px'; window.dispatchEvent(new Event('resize')); 1`);
    await wait(500);
    await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); var b=document.createElement('button'); b.setAttribute('data-act','dayafter-open'); b.setAttribute('data-id', ${JSON.stringify(LONG)}); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
    ok(label + ': the long-named customer opens', await waitFor(`document.querySelector('#daBody[data-da-order="${LONG}"]')`, 20000));
    const mm = JSON.parse(await js(MEASURE));
    ok(label + ': the root text size is ' + px + 'px', mm.root === px, mm.root);
    GEOMETRY(mm, label + ' check-in');
    ok(label + ': the header names them and the long driver, wrapped (not clipped)', /Bartholomew/.test(mm.head) && /Maximilian/.test(mm.head), mm.head);
    await bray.screenshot('da-sheet-' + w + '-' + px);
    ok(label + ': the Google Voice sheet is usable over it', await (async () => {
      await js(`window.__hsfGvNoNav = true; document.querySelector('#daBody [data-act="da-text"]').click()`);
      const up = await waitFor(`document.getElementById('gvSheet')`, 8000);
      const r = JSON.parse(await js(`(function(){ var g=document.getElementById('gvSheet'); var b=g.getBoundingClientRect(); return JSON.stringify({ l:b.left, r:b.right, sw: document.documentElement.scrollWidth, vw: innerWidth, n: !!document.getElementById('gvNumber') }); })()`));
      await js(`(function(){ var c=document.getElementById('gvCancel'); if (c) c.click(); return 1; })()`);
      return up && r.l >= -0.5 && r.r <= r.vw + 0.5 && r.sw <= r.vw + 1 && r.n;
    })());
  }
  await js(`document.documentElement.style.fontSize=''; 1`);
  await bray.setViewport(390, 844);
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);

  /* ---- THE DRIVER ALREADY TEXTED THE REVIEW LINK (S-12): no second ask, only ALREADY REVIEWED / NOT NOW ---- */
  console.log('\n== the driver already sent the review link: context, and only ALREADY REVIEWED / NOT NOW ==');
  const LINK = fixture('G', { name: 'Lena Linksent', day: D2 });
  sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json, client_created_at, server_received_at)
       VALUES (${lit('ev_da_rv_G' + stamp)}, ${lit('stp_da_G' + stamp)}, 'REVIEW_STATUS', ${lit(JSON.stringify({ outcome: 'ASKED', detail: 'NEEDS_LINK' }))},
               ${lit(D2 + 'T19:05:00.000Z')}, ${lit(D2 + 'T19:05:00.000Z')});`);
  sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
       VALUES (${lit('ce_da_fu_G' + stamp)}, ${lit(LINK)}, 'FOLLOW_UP_SENT', 'SMS', 'x', 'OPERATOR', 'BRAY', 'SENT', datetime('now'), datetime('now'));`);
  {
    const q = (await call('/api/operator/messages?type=DAY_AFTER')).data;
    const it = q.items.find((i) => i.order_id === LINK);
    ok('the server lists the review step with no words, flagged as already sent', !!it && it.type === 'REVIEW_REQUEST' && it.link_already_sent === true && !it.draft, it);
    eq('  the context names Silas and the day', it && it.in_person_says, 'Review link already sent by Maximilian on ' + WEEKDAY2 + '.');
  }
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); var b=document.createElement('button'); b.setAttribute('data-act','dayafter-open'); b.setAttribute('data-id', ${JSON.stringify(LINK)}); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('Lena\u2019s review step opens', await waitFor(`document.querySelector('#daBody[data-da-step="REVIEW_REQUEST"][data-da-order="${LINK}"]')`, 20000));
  {
    const mm = JSON.parse(await js(MEASURE));
    /* followup-seq-2: still waiting for her answer; the driver's link means there is never a second ask to send. */
    eq('  the only buttons are the four answers (no TEXT IT, no I SENT IT; no-reply-1 adds DID NOT RESPOND)', mm.buttons.filter((b) => b.act !== 'da-viewall').map((b) => b.text), ['HAPPY', 'PROBLEM', 'ALREADY LEFT A REVIEW', 'DID NOT RESPOND']);
    eq('  the context line is on the screen', await js(`(document.getElementById('daCtx')||{}).innerText||''`), 'Review link already sent by Maximilian on ' + WEEKDAY2 + '.');
    ok('  and no words to send are shown', (await js(`!document.getElementById('daText')`)) === true);
    GEOMETRY(mm, '390px review link already sent');
    await bray.screenshot('da-sheet-link-sent-390');
  }
  await js(`document.querySelector('#daBody [data-act="da-happy"]').click()`);
  await wait(1500);
  {
    const t = await typesOf(LINK);
    ok('Happy: recorded, no second review ask (the driver sent the link), and she leaves the list until day 8',
      t.includes('FOLLOW_UP_ALL_GOOD') && !t.includes('REVIEW_REQUEST_SENT') &&
      !(await call('/api/operator/messages?type=DAY_AFTER')).data.items.some((i) => i.order_id === LINK), t);
  }

  /* ---- THE CUSTOMER CARD (follow-up-card-1): the two steps on one customer's card ---- */
  console.log('\n== the customer card: Step 1 of 3, then How did they answer?, Happy -> the review ask ==');
  const HANK = fixture('H', { name: 'Hank Cardfield', day: D1 });
  const JUNE = fixture('J', { name: 'June Noanswer', day: D1 });
  const KIT = fixture('K', { name: 'Kit Problemson', day: D1 });
  CARD_FIX.push(HANK, JUNE, KIT);
  for (const id of [JUNE, KIT]) {
    sql(`INSERT INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
         VALUES (${lit('ce_da_fu_' + id)}, ${lit(id)}, 'FOLLOW_UP_SENT', 'SMS', 'x', 'OPERATOR', 'BRAY', 'SENT', datetime('now'), datetime('now'));`);
  }
  const CARD = `(function(){ var c = document.getElementById('ccCard'); if (!c) return JSON.stringify({ none: true });
    var sh = document.querySelector('#opSheet .sheet'), box = sh.getBoundingClientRect();
    var els = [].slice.call(c.querySelectorAll('button, a'));
    var bs = els.map(function (b) { var r = b.getBoundingClientRect(); return { act: b.getAttribute('data-act') || b.id || b.className, text: b.textContent.trim(),
      l: r.left, r: r.right, t: r.top, b: r.bottom, h: r.height, clipped: b.scrollWidth > b.clientWidth + 1 }; });
    var over = [];
    for (var i = 0; i < bs.length; i++) for (var j = i + 1; j < bs.length; j++) { var a = bs[i], d = bs[j];
      if (a.l < d.r - 1 && d.l < a.r - 1 && a.t < d.b - 1 && d.t < a.b - 1) over.push([a.act, d.act]); }
    return JSON.stringify({ kind: c.getAttribute('data-kind'), step: c.getAttribute('data-step'), phase: c.getAttribute('data-phase'),
      title: (sh.querySelector('h2')||{}).textContent || '', tel: (document.getElementById('ccTel')||{}).textContent || null,
      label: (document.getElementById('ccStep')||{}).textContent || '', q: !!document.getElementById('ccQuestion'),
      text: (document.getElementById('ccText')||{}).textContent || '', reviewed: !!document.getElementById('ccReviewed'),
      buttons: bs, overlap: over, vw: innerWidth, sheet: { l: box.left, r: box.right }, sideways: document.documentElement.scrollWidth > innerWidth + 1,
      root: parseFloat(getComputedStyle(document.documentElement).fontSize) }); })()`;
  const openCard = async (id) => {
    await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); window.__hsfOpenCustomer(${JSON.stringify(id)}); return 1; })()`);
    return waitFor(`(document.getElementById('ccCard')||{getAttribute:function(){return null;}}).getAttribute('data-order') === ${JSON.stringify(id)}`, 20000);
  };
  const tapCard = (act) => js(`document.querySelector('#ccCard [data-act="${act}"]').click(); 1`);
  await instrument();
  ok('Hank’s card opens', await openCard(HANK));
  let cc = JSON.parse(await js(CARD));
  eq('  the sheet is titled with the full name', cc.title, 'Hank Cardfield');
  eq('  the phone, big', cc.tel, '555-036-1072');
  eq('  Step 1 of 3: check in', [cc.step, cc.label], ['FOLLOW_UP', 'Step 1 of 3: check in']);
  ok('  the suggested text is the check-in, signed by Bray', /^Hi (Mr\. Cardfield|Hank), this is Bray with High School Firewood\. I wanted to check in after your delivery yesterday\./.test(cc.text), cc.text);
  ok('  Copy number, Copy text and Text Hank are there', ['Copy number', 'Copy text', 'Text Hank'].every((w) => cc.buttons.some((b) => b.text === w)), cc.buttons.map((b) => b.text));
  await tapCard('cc-copy-num');
  ok('  Copy number copies the number', await waitFor(`window.__copied.indexOf('555-036-1072') !== -1`, 5000));
  await bray.screenshot('cc-step1-390');
  await tapCard('cc-copy-text');
  ok('Copy text copies the words and asks Did you send it?', await waitFor(`window.__copied.indexOf(${JSON.stringify(cc.text)}) !== -1 && document.getElementById('ccCard').getAttribute('data-phase') === 'ask'`, 5000));
  eq('  nothing was recorded by copying', (await typesOf(HANK)).filter((x) => /_SENT$/.test(x)).length, 0);
  await tapCard('cc-sent');
  ok('I sent it records the check-in and the card moves to Step 2 of 3, asking how they answered first',
    await waitFor(`(function(){ var c=document.getElementById('ccCard'); return c && c.getAttribute('data-kind') === 'answer' && (document.getElementById('ccStep')||{}).textContent === 'Step 2 of 3: ask for a review' && !!document.getElementById('ccQuestion'); })()`, 20000),
    JSON.parse(await js(CARD)));
  {
    const sent = (await comm(HANK)).filter((e) => e.type === 'FOLLOW_UP_SENT');
    eq('  recorded once, as Bray, with the words', [sent.length, sent[0] && sent[0].actor_id, sent[0] && sent[0].body_text], [1, 'BRAY', cc.text]);
  }
  cc = JSON.parse(await js(CARD));
  ok('  no review words and no Text until they answer', !cc.text && !cc.buttons.some((b) => /^Text /.test(b.text)), cc.buttons.map((b) => b.text));
  eq('  Happy, Problem, Already left a review (followup-seq-2)', cc.buttons.filter((b) => /^cc-(happy|problem|reviewed)$/.test(b.act)).map((b) => b.text), ['Happy', 'Problem', 'Already left a review']);
  ok('  Check Google reviews is there to look', cc.buttons.some((b) => b.text === 'Check Google reviews'));
  await bray.screenshot('cc-step2-390');
  await tapCard('cc-happy');
  ok('Happy brings up the review request with the Google link', await waitFor(`((document.getElementById('ccText')||{}).textContent||'').indexOf('https://g.page/r/CfjM3MezTkQxEBM/review') !== -1 && document.getElementById('ccCard').getAttribute('data-kind') === 'send'`, 20000),
    JSON.parse(await js(CARD)));
  ok('  what they said is recorded (ALL_GOOD), nothing sent', (await typesOf(HANK)).includes('FOLLOW_UP_ALL_GOOD') && !(await typesOf(HANK)).includes('REVIEW_REQUEST_SENT'), await typesOf(HANK));
  eq('  still Step 2 of 3', await js(`(document.getElementById('ccStep')||{}).textContent`), 'Step 2 of 3: ask for a review');
  await bray.screenshot('cc-review-ask-390');
  await tapCard('cc-copy-text');
  await waitFor(`document.getElementById('ccCard').getAttribute('data-phase') === 'ask'`, 5000);
  await tapCard('cc-sent');
  ok('I sent it records the review request', await waitFor(`!!document.getElementById('ccHold')`, 20000) && (await typesOf(HANK)).includes('REVIEW_REQUEST_SENT'), await typesOf(HANK));
  ok('  and the card says what is next: the share ask one week later', /^Next: one week later, ask them to share \(/.test(await js(`document.getElementById('ccHold').textContent`)),
    await js(`document.getElementById('ccHold').textContent`));

  console.log('\n== Problem and Already left a review ==');
  ok('Kit’s card opens at step 2', await openCard(KIT) && await waitFor(`!!document.getElementById('ccQuestion')`, 15000));
  await tapCard('cc-problem');
  ok('Problem records it and opens a case; the ask waits', await waitFor(`!!document.getElementById('ccHold') && /reported a problem/.test(document.getElementById('ccHold').textContent)`, 20000) &&
    (await typesOf(KIT)).includes('FOLLOW_UP_PROBLEM'), await typesOf(KIT));
  eq('  one OPEN case', JSON.parse(sql(`SELECT json_group_array(status) FROM service_recovery WHERE original_order_id = ${lit(KIT)};`) || '[]'), ['OPEN']);
  ok('June’s card opens at step 2', await openCard(JUNE) && await waitFor(`!!document.getElementById('ccQuestion')`, 15000));
  await tapCard('cc-reviewed');
  ok('Already left a review: no text, nothing sent; the share ask comes a week later', await waitFor(`!!document.getElementById('ccHold') && /^Next: one week later, ask them to share/.test(document.getElementById('ccHold').textContent) && !document.getElementById('ccText')`, 20000) &&
    (await typesOf(JUNE)).includes('REVIEW_ALREADY_REVIEWED') && !(await typesOf(JUNE)).some((x) => /_SENT$/.test(x) && x !== 'FOLLOW_UP_SENT'), await typesOf(JUNE));

  console.log('\n== the card at 320 and 200% text ==');
  for (const [w, px, label] of [[390, 16, '390px'], [320, 16, '320px'], [390, 32, '390px at 200% text'], [320, 32, '320px at 200% text']]) {
    await bray.setViewport(w, 844);
    await js(`document.documentElement.style.fontSize='${px}px'; window.dispatchEvent(new Event('resize')); 1`);
    await wait(400);
    ok(label + ': the card opens', await openCard(HANK));
    const m2 = JSON.parse(await js(CARD));
    ok(label + ': inside the screen, no sideways scroll, nothing clipped, no two controls overlap',
      m2.sheet.l >= -0.5 && m2.sheet.r <= m2.vw + 0.5 && !m2.sideways && m2.overlap.length === 0 && m2.buttons.every((b) => !b.clipped && b.r <= m2.vw + 0.5),
      { sheet: m2.sheet, vw: m2.vw, overlap: m2.overlap, clipped: m2.buttons.filter((b) => b.clipped || b.r > m2.vw + 0.5).map((b) => b.act) });
    ok(label + ': every control is thumb-sized', m2.buttons.every((b) => b.h >= 43.5), m2.buttons.map((b) => [b.act, Math.round(b.h)]));
    if (px === 32) await bray.screenshot('cc-' + w + '-200');
  }
  await js(`document.documentElement.style.fontSize=''; 1`);
  await bray.setViewport(390, 844);
  await js(`(function(){ var s=document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
}
bray.close();

/* ================================================================== LYLE */
console.log('\n== Lyle: the same card on his TODAY (followups-card-1), and he can send; one truth for both ==');
{
  const lyle = await Chrome.launch('tests/browser/artifacts');
  if (!lyle) { ok('Chrome for Lyle started', false); }
  else {
    const { js, waitFor } = tools(lyle);
    await enroll(lyle, 'OPERATOR', 'DA Lyle');
    ok('the Operator app opens as Lyle', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
    ok('his TODAY carries the same Follow-up texts path, and no old DAY-AFTER TEXTS line', await waitFor(`!!document.querySelector('#todayBlocks [data-path="follow"]')`, 30000) &&
      (await js(`document.querySelectorAll('.exc [data-act="dayafter-open"]').length`)) === 0);
    await js(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','more-open'); b.setAttribute('data-id','messages'); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
    ok('he can open Customer messages, where LONG is owed a check-in', await waitFor(`document.querySelector('.msgq-head') && document.querySelector('[data-followup]')`, 20000));
    ok('  and the one-at-a-time button is there for him too', await waitFor(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]')`, 10000));
    await js(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]').click()`);
    ok('  it opens the same sheet', await waitFor(`document.querySelector('#daBody[data-da-step="FOLLOW_UP"]')`, 20000));
    const m = JSON.parse(await js(MEASURE));
    ok('  signed as Bray (owner 11/10: every customer text signs as Bray)', /this is Bray with High School Firewood\./.test(m.text), m.text);
    const order = await js(`document.getElementById('daBody').getAttribute('data-da-order')`);
    await js(`document.querySelector('#daBody [data-act="da-sent"]').click()`);
    await wait(2000);
    const lyleSent = (await comm(order)).find((e) => e.type === 'FOLLOW_UP_SENT');
    ok('  his I SENT IT records it as Lyle', !!lyleSent && lyleSent.actor_id === 'OPERATOR', lyleSent);
    const q = (await call('/api/operator/messages?type=DAY_AFTER')).data;
    ok('  and it is gone for Bray too: that delivery now owes only its review request', q.items.filter((i) => i.order_id === order).every((i) => i.type === 'REVIEW_REQUEST'), q.items.filter((i) => i.order_id === order).map((i) => i.type));
    await lyle.screenshot('da-lyle-messages-390');
    lyle.close();
  }
}

/* leave the database as it was found: this suite's deliveries are finished or held */
for (const id of [...MINE, 'ord_da_F' + stamp, 'ord_da_G' + stamp, ...CARD_FIX]) {
  sql(`INSERT OR IGNORE INTO communication_events (id, order_id, type, channel, body_text, actor_type, actor_id, status, occurred_at, created_at)
       VALUES (${lit('ce_post_' + id)}, ${lit(id)}, 'FOLLOW_UP_SKIPPED', 'NONE', 'fixture cleanup', 'OPERATOR', 'test', 'SKIPPED', datetime('now'), datetime('now'));`);
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
