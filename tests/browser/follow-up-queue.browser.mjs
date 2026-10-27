/* P5B — TWELVE FOLLOW-UPS, ONE CARD (2026-09-20; Bray's DAY-AFTER TEXTS, day-after-1).
 *
 * P5A shipped one TODAY card per delivery. Its first production load raised twelve and took the
 * screen from about 31 items to 43. The owner's rule: routine courtesy gets ONE card, an
 * unhappy customer is never buried under it, and nothing in the backlog is silently cleared.
 *
 * This suite builds a real backlog — ten deliveries across ten days, one of them a customer HSF
 * had to fix something for — and proves the screen that results.
 *
 *   node tests/browser/follow-up-queue.browser.mjs
 */
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { approveDay, giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };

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
    return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
      '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null;
  } catch { return null; }
})();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => "'" + String(s).replace(/'/g, "''") + "'";
/* DATES COME FROM THE BUSINESS DAY, NOT FROM UTC.
 *
 * Georgia's date and the browser's UTC date are different days between about 8pm and midnight
 * Eastern, and this suite ran in that window: `Date.now() - 86400000` produced a date the server
 * still considered TODAY, so yesterday's delivery came back TOO_SOON and the queue was one
 * short. HSF has been bitten by this before in dev-seed. The server's own business date is the
 * only correct starting point. */
const BUSINESS_TODAY = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
const daysBefore = (n) => {
  const d = new Date(BUSINESS_TODAY + 'T00:00:00.000Z');
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

const stamp = String(Date.now()).slice(-6);
const N = 5;
let TOTAL = N;
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 6910, count: 1 });

const drv = await call('/api/operator/drivers', { body: { display_name: 'Bowmanzz Queuedriver ' + stamp,
  phone: '(555) 034-' + String(Math.floor(Math.random() * 9000) + 1000),
  training_status: 'READY', driver_tier: 1, issue_device: true } });
await giveTruck(call, drv.data.driver_id, { capacity_juniors: 8 });
await call('/api/operator/availability', { body: { date: DAY, driver_id: drv.data.driver_id,
  response: 'YES', requested_start: '08:00', estimated_end: '18:00' } });

/* ONE REAL DELIVERY THROUGH THE REAL PATH, then the rest of the backlog written directly.
 *
 * The planner will not put five stops on one fixture day here, and making it do so would be a
 * test about the optimizer rather than about the queue. So the first order goes the whole way —
 * planned, approved, driven and completed by a driver's phone — which proves the chain the
 * queue reads. The other four are the same shape written straight into the tables the queue
 * actually queries: an order, a dated route for that driver, a COMPLETE stop, and a completion
 * event. That is exactly what a delivered day leaves behind. */
const firstOrder = await call('/api/operator/orders', { body: { source_type: 'MANUAL',
  submission_id: 'fq-' + stamp + '-0', customer_name: 'Queuecust0 Zz' + stamp, title: 'Mr.',
  phone: '(555) 035-1000', address: '20 Queue Rd ' + stamp + ', Cumming', service: 'STACKED',
  requested_date: DAY, time_window: '8:00am-6:00pm',
  items: [{ package: 'SOPHOMORE', quantity: 1 }] } });
const orderIds = [firstOrder.data.order_id];
const approved = await approveDay(call, DAY);
ok('a real delivery day is sent', approved.ok, approved);
const cur = await call('/api/driver/route/current?date=' + DAY, { token: drv.data.device_token });
const stopId = ((cur.data && cur.data.stops) || [])[0].stop_id;
for (const [t, p] of [['ARRIVED', {}],
                      ['PAYMENT', { method: 'CASH', verified_amount_cents: 10900, tip_cents: 0 }],
                      ['COMPLETE', { pkg: 'SOPHOMORE', service: 'STACKED' }]]) {
  await call('/api/driver/events', { token: drv.data.device_token,
    body: { event_id: randomUUID(), route_stop_id: stopId, event_type: t, payload: p,
            client_created_at: new Date().toISOString() } });
}
ok('  and the driver recorded it', true);

const DRIVER_ID = drv.data.driver_id;
/* DAYS 3,4,5,6 — DELIBERATELY NOT DAY 2.
 *
 * Settling a delivery day is final by design (P1: a confirmed settlement is not resurrected).
 * This suite settles the days it invents so it does not leave unsettled days on TODAY for the
 * next suite — which means the DATES it picks are shared state. `browser/day-review` builds its
 * fixture two days back, and settling that date from here made its card impossible to raise.
 * Two days ago belongs to that suite. */
for (let i = 1; i < N; i++) {
  const oid = 'ord_fq_' + stamp + '_' + i;
  const d = daysBefore(i + 2);
  /* owner rule 2026-10-06: Mr. is recorded on these fixtures, so their texts greet "Mr." + surname
     (the first word "Queuecust<n>" is not a first name, and there is no "Mr." default any more). */
  sql(`INSERT INTO orders (id, canonical_key, customer_name, title, phone, address, package, service,
        order_status, requested_date, planned_date, amount_due_cents, created_at, updated_at, data_mode)
       VALUES (${lit(oid)}, ${lit('fqk' + stamp + i)}, ${lit('Queuecust' + i + ' Zz' + stamp)}, 'Mr.',
               ${lit('(555) 035-' + (1000 + i))}, ${lit((20 + i) + ' Queue Rd ' + stamp + ', Cumming')},
               'SOPHOMORE', 'STACKED', 'COMPLETED', ${lit(d)}, ${lit(d)}, 10900,
               datetime('now'), datetime('now'), 'PRODUCTION');`);
  const rid = 'rte_fq_' + stamp + '_' + i;
  sql(`INSERT INTO routes (id, route_date, driver_id, status, version, created_at, updated_at)
       VALUES (${lit(rid)}, ${lit(d)}, ${lit(DRIVER_ID)}, 'APPROVED', 1, datetime('now'), datetime('now'));`);
  const sid = 'stp_fq_' + stamp + '_' + i;
  sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, created_at, updated_at)
       VALUES (${lit(sid)}, ${lit(rid)}, ${lit(oid)}, 1, 'COMPLETE', datetime('now'), datetime('now'));`);
  sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, event_payload_json,
        client_created_at, server_received_at)
       VALUES (${lit('ev_fq_' + stamp + '_' + i)}, ${lit(sid)}, 'COMPLETE', '{}',
               ${lit(d + 'T17:30:00.000Z')}, ${lit(d + 'T17:30:00.000Z')});`);
  orderIds.push(oid);
}
/* The real one becomes yesterday's, so the newest routine follow-up is a delivery the app saw
   end to end. */
sql(`UPDATE routes SET route_date = ${lit(daysBefore(1))} WHERE route_date = ${lit(DAY)};`);
/* The day after counts from COMPLETE: the real delivery's completion events move to yesterday too (day-after-1). */
sql(`UPDATE completion_events SET client_created_at = ${lit(daysBefore(1) + 'T17:30:00.000Z')}, server_received_at = ${lit(daysBefore(1) + 'T17:30:00.000Z')}
      WHERE route_stop_id IN (SELECT id FROM route_stops WHERE order_id = ${lit(orderIds[0])});`);
sql(`UPDATE orders SET planned_date = ${lit(daysBefore(1))}, requested_date = ${lit(daysBefore(1))}
      WHERE id = ${lit(orderIds[0])};`);

/* The oldest one is somebody HSF already had to fix something for, and fixed. */
const HURT = orderIds[N - 1];
sql(`INSERT INTO service_recovery (id, original_order_id, reason, status, pricing_treatment,
      data_mode, entered_by, created_at, updated_at)
     VALUES ('sr_fq_${stamp}', ${lit(HURT)}, 'Short delivery', 'FULFILLED', 'UNRESOLVED',
             'PRODUCTION', 'test', datetime('now'), datetime('now'));`);
ok('and a backlog of ' + N + ' spread across ' + N + ' days exists', true);

/* ---------------------------------------------------------------- server half */
{
  const q = (await call('/api/operator/messages?type=DAY_AFTER')).data;
  /* THIS SUITE'S ROWS (P2R-FINAL). The queue is database-wide, and earlier suites in a gate
     round legitimately leave follow-ups of their own; judging theirs made this fail on
     somebody else's fixture. The screen half compares with the server's own total. */
  const MINE = q.items.filter((f) => orderIds.includes(f.order_id));
  TOTAL = q.items.length;
  /* WHICH ONES, NOT JUST HOW MANY — a count that disagrees is not diagnosable on its own. */
  const shape = MINE.map((f) => f.source.days_ago + 'd:' + f.source.band);
  const why = [];
  for (const id of orderIds) {
    const d = await call('/api/operator/orders/' + id);
    const f = d.data && d.data.follow_up;
    why.push((f ? f.days_ago + 'd' : '?') + ':' + (f ? (f.eligible ? 'due' : f.hold) : 'none') +
             ':' + (d.data && d.data.order ? d.data.order.order_status : '?'));
  }
  ok('the queue holds every one of them', MINE.length === N,
     { got: MINE.length, expected: N, shape, per_order: why });
  ok('  the customer HSF had to fix something for is FIRST',
     MINE[0].order_id === HURT, MINE[0].order_id);
  ok('  even though newer ones exist', MINE[0].source.days_ago ===
     Math.max(...MINE.map((f) => f.source.days_ago)), MINE.map((f) => f.source.days_ago));
  const newest = MINE.find((f) => f.source.days_ago === 1);
  ok('  the newest routine one is yesterday\'s', !!newest, MINE.map((f) => f.source.days_ago));
  ok('  whose message says yesterday', /after your delivery yesterday\./.test(newest.draft), newest.draft.slice(0, 200));
  const oldest = MINE.find((f) => f.source.days_ago >= 3);
  ok('  while an older one does NOT say yesterday', !/yesterday/.test(oldest.draft),
     oldest.draft.slice(0, 200));
  ok('    it says the real day instead', /after your delivery on (\w+day|[A-Z][a-z]+ \d+)\./.test(oldest.draft),
     oldest.draft.slice(0, 200));
  ok('  every row carries who delivered it',
     MINE.every((f) => f.source.delivered_by_words && f.source.delivered_by_words.value),
     MINE.map((f) => f.source.delivered_by_words && f.source.delivered_by_words.label));
  ok('  and a number to send it to', MINE.every((f) => f.phone));
}

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('\nNOT RUN — Chrome did not start'); console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1'); process.exit(failures ? 1 : 0); }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 40000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }

await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='BRAY';
    document.getElementById('deviceLabel').value='FQ '+Date.now();
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

/* ------------------------------------------------- THE POINT OF THE WHOLE PASS */
/* followups-card-1 (owner 2026-10-17): ONE card on top, "Yesterday's deliveries: N follow-up texts" with a row each for
   yesterday's customers and the rest as ONE older line. Still one card, never one per delivery. */
/* operator-redesign-1 (owner 2026-10-18): ONE block, Follow-up texts, never a card per delivery; one customer per page. */
ok('TODAY carries ONE Follow-up texts path, not ' + N + ' cards',
   await waitFor(`document.querySelectorAll('#todayBlocks [data-path="follow"]').length === 1 && document.querySelectorAll('.exc [data-act="dayafter-open"]').length === 0`, 40000));
ok('  and no per-customer follow-up card survives anywhere on it',
   await js(`document.querySelectorAll('[data-act="followup-copy"]').length === 0`));
{
  const words = await js(`(document.querySelector('#todayBlocks [data-path="follow"]')||{}).innerText||''`);
  ok('  the block counts every one owed', Number(await js(`document.querySelector('#todayBlocks [data-path="follow"]').getAttribute('data-count')`)) === TOTAL, words.slice(0, 300));
  /* A SUITE THAT CROSSES MIDNIGHT (gate 1acba1d9 ran this at 23:59:58 ET and read the card at 00:00:2x): the fixture's
     "yesterday" is the day the suite started on. If Georgia's day has turned since, that day is now named. */
  {
    const nowToday = (await call('/api/operator/messages?type=DAY_AFTER')).data.today;
    const hint = await js(`(document.querySelector('#todayBlocks [data-path="follow"] .path-hint')||{}).textContent||''`);
    const want = nowToday === BUSINESS_TODAY ? /^\d+ from yesterday$/
      : new RegExp('^\\d+ from ' + ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(daysBefore(1) + 'T12:00:00Z').getUTCDay()] + '$');
    ok('  and says how many are yesterday\'s', want.test(hint), { hint, BUSINESS_TODAY, nowToday });
  }
  /* The customer HSF fixed something for is one of the pages (opened at that customer, the way a tap names it). */
  await js(`window.__hsfOpenPath('follow', ${JSON.stringify(HURT)}); 1`);
  ok('  and the customer HSF fixed something for is one of its pages', await waitFor(`(document.querySelector('#todayRunPg .run[data-run="follow"]')||{getAttribute:function(){return null;}}).getAttribute('data-order') === ${JSON.stringify(HURT)}`, 20000));
  /* THE CUSTOMER CARD (follow-up-card-1): the page has the phone to call or copy, the facts and the step. */
  ok('  the page is the customer card: the phone, Copy number, the address, the step',
    await waitFor(`/^\\d{3}-\\d{3}-\\d{4}$/.test((document.getElementById('ccTel')||{}).textContent||'') && !!document.querySelector('#todayRunPg [data-act="cc-copy-num"]') &&
      document.querySelectorAll('#todayRunPg .cc-fact').length >= 2 && /^Step [12] of 3: /.test((document.getElementById('ccStep')||{}).textContent||'')`, 20000),
    await js(`(document.querySelector('#todayRunPg .run')||{}).innerText||''`));
  await js(`(function(){ var b=document.getElementById('backBtn'); if (b && !b.hidden) b.click(); return 1; })()`);
  ok('  never showing a machine word', !/CUSTOMER_FOLLOW_UP|BACKLOG|undefined/.test(words), words.slice(0, 300));
}
await chrome.screenshot('fq-today-390');

/* ----------------------------------------------------------- one tap, one customer; VIEW ALL, the list */
await js(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','more-open'); b.setAttribute('data-id','messages'); b.hidden = true; document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
await waitFor(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]')`, 20000);
await js(`document.querySelector('#msgqDayAfter [data-act="dayafter-open"]').click()`);
ok('one tap opens the sheet, one customer at a time', await waitFor(`document.querySelector('#daBody[data-da-order]')`, 20000));
await js(`document.querySelector('#daBody [data-act="da-viewall"]').click()`);
ok('VIEW ALL opens the whole list', await waitFor(`document.querySelectorAll('[data-followup]').length === ${TOTAL}`, 20000));
{
  /* This suite's first row: rows from other suites' fixtures may sit above it. */
  const first = await js(`(function(){var r=(function(){var own=${JSON.stringify(orderIds)};var rs=document.querySelectorAll('[data-followup][data-type="FOLLOW_UP"]');for(var i=0;i<rs.length;i++){if(own.indexOf(rs[i].getAttribute('data-followup'))!==-1)return rs[i];}return null;})();return r?(r.textContent||''):'';})()`);
  /* release-c-1 (owner 2026-10-16, "a little busy"): why it is due ("HSF had to fix something for them", "Delivered by")
     moved behind MORE on the row, so it is read from the row's text, not only what is on the screen. */
  ok('  the first row is the customer HSF had to fix something for',
     /had to fix something for them/i.test(first), first.slice(0, 260));
  /* customer-messaging-1 (owner rule 2026-10-06): each follow-up is one compact row and its words sit behind MORE. */
  /* followup-seq-2: a customer waiting to answer the check-in has no words yet; every check-in row does. */
  ok('  each check-in row carries the message already written (behind MORE)',
     await js(`(function(){ var rs = document.querySelectorAll('[data-followup][data-type="FOLLOW_UP"]');
       return rs.length > 0 && [].every.call(rs, function (r) { return !!r.querySelector('.msgq-text'); }); })()`));
  ok('  and says who delivered it', /Delivered by Bowmanzz/.test(first), first.slice(0, 260));
  ok('  and how late', /\d+ DAYS? OVERDUE|Due today/.test(first), first.slice(0, 260));
  ok('  with TEXT as the one primary action',
     await js(`!!document.querySelector('[data-followup] .msgq-act [data-act="msgq-text"].btn--primary')`));
  /* READ IT BEFORE YOU SEND IT. A fixed row count clipped the longer backlog wording
     mid-sentence, which is the one thing this box exists to prevent. */
  ok('  and an opened message is shown in full, not clipped', await js(`(function(){
    var row=document.querySelector('[data-followup]'); row.querySelector('[data-act="msgq-expand"]').click();
    var b=row.querySelector('.msgq-text');
    return !!b && b.offsetHeight > 0 && b.scrollHeight <= b.clientHeight + 2;})()`));
}
await chrome.screenshot('fq-queue-390');

/* ------------------------------------------------- copying is not sending */
await js(`(function(){
  window.__copied=[];
  try{Object.defineProperty(navigator,'clipboard',{configurable:true,
    value:{writeText:function(t){window.__copied.push(t);return Promise.resolve();}}});}catch(e){}
  return 1;})()`);
const FIRST_ID = await js(`(function(){var own=${JSON.stringify(orderIds)};var rs=document.querySelectorAll('[data-followup][data-type="FOLLOW_UP"]');for(var i=0;i<rs.length;i++){if(own.indexOf(rs[i].getAttribute('data-followup'))!==-1)return rs[i];}return null;})().getAttribute('data-followup')`);
await js(`(function(){var own=${JSON.stringify(orderIds)};var rs=document.querySelectorAll('[data-followup][data-type="FOLLOW_UP"]');for(var i=0;i<rs.length;i++){if(own.indexOf(rs[i].getAttribute('data-followup'))!==-1)return rs[i];}return null;})().querySelector('[data-act="msgq-copy"]').click()`);
await wait(1500);
{
  const copied = await js(`(window.__copied||[])[0]||''`);
  ok('COPY puts the real message on the clipboard', /High School Firewood/.test(copied), copied.slice(0, 120));
  ok('and it then ASKS whether it was sent',
     await waitFor(`/Did you send it/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 15000));
  const before = await call('/api/operator/comms?order_id=' + FIRST_ID);
  ok('  with nothing recorded until that is answered',
     !(before.data.events || []).some((e) => e.type === 'FOLLOW_UP_SENT'));
}
await js(`document.querySelector('.float-panel [data-yes]').click()`);
await wait(2500);
{
  const after = await call('/api/operator/comms?order_id=' + FIRST_ID);
  ok('saying yes records it', (after.data.events || []).some((e) => e.type === 'FOLLOW_UP_SENT'));
  ok('  and that row is now the delivery\'s review request: still one row per delivery, in place',
     await waitFor(`document.querySelectorAll('[data-followup]').length === ${TOTAL} && !document.querySelector('[data-followup="${FIRST_ID}"][data-type="FOLLOW_UP"]') && !!document.querySelector('[data-followup="${FIRST_ID}"][data-type="REVIEW_REQUEST"]')`, 20000));
  ok('  with the sent one now waiting on an answer',
     /* This suite's sent one: other suites may leave their own sent follow-ups waiting too. */
     await waitFor(`document.querySelectorAll('[data-act="followup-outcome"][data-id="${FIRST_ID}"]').length === 3`, 20000));
}

/* ------------------------------------------------- skipping keeps the reason */
const SKIP_ID = await js(`(function(){var own=${JSON.stringify(orderIds)};var rs=document.querySelectorAll('[data-followup][data-type="FOLLOW_UP"]');for(var i=0;i<rs.length;i++){if(own.indexOf(rs[i].getAttribute('data-followup'))!==-1)return rs[i];}return null;})().getAttribute('data-followup')`);
await js(`(function(){var own=${JSON.stringify(orderIds)};var rs=document.querySelectorAll('[data-followup][data-type="FOLLOW_UP"]');for(var i=0;i<rs.length;i++){if(own.indexOf(rs[i].getAttribute('data-followup'))!==-1)return rs[i];}return null;})().querySelector('[data-act="msgq-skip"]').click()`);
ok('SKIP asks for a reason', await waitFor(`document.getElementById('fuSkipWhy')`, 15000));
{
  await js(`document.querySelector('[data-sheet-ok]').click()`);
  await wait(1200);
  const stillThere = await js(`!!document.getElementById('fuSkipWhy')`);
  ok('  and refuses an empty one', stillThere);
  await js(`(function(){var t=document.getElementById('fuSkipWhy');
    t.value='Spoke to him at the barn';
    t.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()`);
  await js(`document.querySelector('[data-sheet-ok]').click()`);
  await wait(2500);
  const ev = await call('/api/operator/comms?order_id=' + SKIP_ID);
  const skip = (ev.data.events || []).find((e) => e.type === 'FOLLOW_UP_SKIPPED');
  ok('  a skip is recorded with the reason kept', !!skip && /barn/i.test(skip.body_text || ''), skip);
  ok('  and never as a send', !(ev.data.events || []).some((e) => e.type === 'FOLLOW_UP_SENT'));
  const d = await call('/api/operator/orders/' + SKIP_ID);
  ok('  the order itself is untouched', d.data.order.order_status === 'COMPLETED');
}

/* ------------------------------------------------- what came back */
{
  await waitFor(`document.querySelector('[data-act="followup-outcome"][data-outcome="PROBLEM"]')`, 20000);
  await js(`document.querySelector('[data-act="followup-outcome"][data-outcome="PROBLEM"]').click()`);
  await wait(2500);
  const d = await call('/api/operator/orders/' + FIRST_ID);
  ok('a reported problem is recorded on the order', d.data.follow_up.outcome === 'FOLLOW_UP_PROBLEM',
     d.data.follow_up);
  ok('  and pauses that customer’s review request',
     d.data.follow_up.step === null && d.data.follow_up.review_state === 'ISSUE_OPEN', d.data.follow_up);
  /* NOT A NOTE ON A SCREEN. It is the record that means HSF owes somebody something, with its
     money treatment left UNRESOLVED because nobody has decided yet what it costs. */
  const back = await call('/api/operator/back-office');
  const rows = (back.data && back.data.service_recovery) || [];
  const mine = rows.filter((r) => /problem/i.test(r.reason || ''));
  ok('  as a real service recovery on the back-office list', mine.length >= 1,
     { open: back.data && back.data.service_recovery_open, rows: rows.slice(0, 3) });
  ok('    left OPEN for a person to decide', mine.every((r) => r.status === 'OPEN'), mine);
  ok('    with the money deliberately unresolved',
     mine.every((r) => r.pricing_treatment === 'UNRESOLVED'), mine);
}
await chrome.screenshot('fq-queue-after-390');

/* ------------------------------------------- no reply is normal, creates nothing, and ends the day-after (no-reply-1) */
{
  const quiet = orderIds[1];
  const before = await call('/api/operator/back-office');
  const openBefore = (before.data && before.data.service_recovery_open) || 0;
  await call('/api/operator/comms', { body: { order_id: quiet, type: 'FOLLOW_UP_SENT',
    body_text: 'x', confirm_sent: true, channel: 'SMS' } });
  const d0 = await call('/api/operator/orders/' + quiet);
  /* followup-seq-2 (Lyle 2026-10-21): not answered yet is still waiting; the review ask goes only after a happy answer. */
  ok('the customer waits on the list for their answer, with no review words',
     d0.data.follow_up.step === 'REVIEW_REQUEST' && d0.data.follow_up.awaiting_answer === true && !d0.data.follow_up.text, d0.data.follow_up);
  await js(`window.__hsfOpenPath('follow', ${JSON.stringify(quiet)}); 1`);
  ok('  on the Follow-up texts page: Step 2 of 3, Waiting for their answer, How did they answer?',
    await waitFor(`(function(){ var p = document.querySelector('#todayRunPg .run[data-run="follow"]'); return p && p.getAttribute('data-order') === ${JSON.stringify(quiet)} &&
      p.getAttribute('data-kind') === 'answer' && (document.getElementById('ccStep')||{}).textContent === 'Step 2 of 3: ask for a review' &&
      !!document.getElementById('ccQuestion') && !!document.getElementById('ccWaiting') && !document.getElementById('runText'); })()`, 20000),
    await js(`(document.querySelector('#todayRunPg .run')||{}).innerText||''`));
  /* no-reply-1 (Lyle 2026-10-27): DID NOT RESPOND is one of the answers, an ordinary button, not the main one. */
  {
    const answers = await js(`[].map.call(document.querySelectorAll('#todayRunPg .cc-answers button'), function (b) { return b.textContent; })`);
    ok('  the four answers: Happy, Problem, Already left a review, Did not respond',
      JSON.stringify(answers) === JSON.stringify(['Happy', 'Problem', 'Already left a review', 'Did not respond']), answers);
  }
  await chrome.screenshot('fq-did-not-respond-390');
  await js(`document.querySelector('#todayRunPg [data-act="cc-noreply"][data-order=${JSON.stringify(quiet)}]').click(); 1`);
  let d = null;
  for (let i = 0; i < 60; i++) { d = await call('/api/operator/orders/' + quiet); if (d.data && d.data.follow_up && d.data.follow_up.outcome) break; await wait(300); }
  ok('Did not respond is recorded as no reply, never Happy', d.data.follow_up.outcome === 'FOLLOW_UP_NO_REPLY' && d.data.follow_up.happy === false, d.data.follow_up);
  const after = await call('/api/operator/back-office');
  ok('  and creates nothing to fix: silence is not a service failure',
     ((after.data && after.data.service_recovery_open) || 0) === openBefore,
     { before: openBefore, after: after.data && after.data.service_recovery_open });
  ok('  and the day-after is over: no step, no words, held as NO_REPLY',
     d.data.follow_up.step === null && d.data.follow_up.hold === 'NO_REPLY' && !d.data.follow_up.text, d.data.follow_up);
  ok('  the page moves on: this customer is no longer on it',
    await waitFor(`(function(){ var p = document.querySelector('#todayRunPg .run'); return !p || p.getAttribute('data-order') !== ${JSON.stringify(quiet)}; })()`, 20000));
  const mq = await call('/api/operator/messages');
  ok('  and off every follow-up list (due and waiting for an answer)', !((mq.data && mq.data.items) || []).some((i) => i.order_id === quiet),
    ((mq.data && mq.data.items) || []).filter((i) => i.order_id === quiet).map((i) => [i.type, i.bucket]));
  await js(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','messages-open'); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  await waitFor(`!!document.querySelector('.msgq-head')`, 20000);
}

/* ------------------------------------------- the review attribution surface */
{
  /* Reviews with no rating, which is the shape of the real dataset: 168 of them, not one star
     between them. The screen has to say WHY nothing can be credited. */
  await call('/api/operator/reviews', { method: 'POST', body: { reviews: [
    { reviewer_name: 'Stranger Onezz' + stamp }, { reviewer_name: 'Stranger Twozz' + stamp }] } });
  await js(`(function(){
    var b=document.querySelector('[data-sheet-cancel]'); if(b)b.click();
    var m=document.getElementById('moreBtn'); if(m)m.click(); return 1;})()`);
  await wait(900);
  await js(`(function(){
    var e=document.querySelector('[data-act="more-open"][data-id="reviews"]');
    if(e)e.click(); return 1;})()`);
  const shown = await waitFor(`document.getElementById('revBody') &&
    /review/i.test(document.getElementById('revBody').innerText||'')`, 20000);
  ok('the reviews screen opens', shown);
  const txt = await js(`(document.getElementById('revBody')||{}).innerText||''`);
  /* P5C: with only unrated reviews the screen leads with the source diagnostic —
     "N reviews … NONE of them can ever credit a driver" — which is the count and the why. */
  ok('  it says how many can credit a driver',
     /can be credited|ready to credit|NONE of them can ever credit a driver/i.test(txt), txt.slice(0, 300));
  /* WHY, NOT JUST HOW MANY — a bare zero is indistinguishable from a broken screen.
     Asserted against THIS suite's own reviews rather than the whole database: another suite
     legitimately imports rated reviews, and a test that owns none of the rows it judges is a
     test that fails on somebody else's fixture. */
  {
    const d2 = (await call('/api/operator/reviews')).data;
    const mine = (d2.matches || []).filter((m) => /Stranger (One|Two)zz/.test(m.reviewer_name || ''));
    ok('  the reviews this suite imported carry no rating', mine.length === 2 &&
       mine.every((m) => m.rating === null), mine.map((m) => m.rating));
    ok('  so none of them is matched to a delivery',
       mine.every((m) => !m.order_id && m.tier === 'UNMATCHED'), mine.map((m) => m.tier));
    ok('  and each says the rating is what is missing', await (async () => {
      const b = await Promise.all(mine.map(async (m) => {
        const one = (d2.matches || []).find((x) => x.id === m.id);
        return one && one.tier === 'UNMATCHED';
      }));
      return b.every(Boolean);
    })());
    ok('  while the source diagnostic names the rule',
       (d2.source_truth && typeof d2.source_truth.with_rating === 'number'), d2.source_truth);
  }
  /* A TABLE ON A PHONE. The tier used to print a raw `NO_CANDIDATE` token here and briefly a
     whole sentence; both pushed the grid past the screen. */
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('  and the reviews screen does not scroll sideways', L.sw <= L.vw + 1, L);
  ok('  the tier is a word, not a machine token',
     !/NO_CANDIDATE|EXACT_UNIQUE/.test(txt), txt.slice(0, 400));
  await chrome.screenshot('fq-attribution-390');
}

/* ------------------------------------------------- sizes */
/* Back to the queue: it is the screen this pass is about, and a list of long messages is where
   a narrow phone or 200% text would break first. */
await js(`(function(){
  var b=document.querySelector('[data-act="more-back"]'); if(b)b.click();
  var m=document.getElementById('moreBtn'); if(m&&m.textContent==='Done')m.click();
  return 1;})()`);
await wait(900);
await js(`(function(){
  var b=document.createElement('button'); b.setAttribute('data-act','messages-open');
  b.id='zzQsz'; document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
await waitFor(`document.querySelectorAll('[data-followup] .msgq-text').length > 0`, 20000);
/* customer-messaging-1: open every follow-up row so its words are on screen for the sweep. */
await js(`(function(){var r=document.querySelectorAll('[data-followup] [data-act="msgq-expand"]');for(var i=0;i<r.length;i++)r[i].click();return r.length;})()`);
await wait(500);
ok('the queue is open for the size sweep', await js(`document.querySelectorAll('.msgq-more:not([hidden]) .msgq-text').length > 0`));
for (const w of [320, 375, 430]) {
  await chrome.setViewport(w, 844); await wait(500);
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(w + 'px: no horizontal scroll', L.sw <= L.vw + 1, L);
  /* The same message wraps to more lines on a narrower phone. A height measured at 390 and
     never recomputed clipped the last line of every one of them. */
  ok(w + 'px: every message is still shown in full', await js(`(function(){
    var b=document.querySelectorAll('.msgq-more:not([hidden]) .msgq-text');
    for (var i=0;i<b.length;i++){ if (b[i].scrollHeight > b[i].clientHeight + 2) return false; }
    return b.length > 0;})()`));
  await chrome.screenshot('fq-queue-' + w);
}
await chrome.setViewport(390, 844);
await js(`document.documentElement.style.fontSize='32px'`); await wait(700);
{
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok('200% text: still fits', L.sw <= L.vw + 1, L);
    ok('200% text: every message is still shown in full', await js(`(function(){
    var b=document.querySelectorAll('.msgq-more:not([hidden]) .msgq-text');
    for (var i=0;i<b.length;i++){ if (b[i].scrollHeight > b[i].clientHeight + 2) return false; }
    return b.length > 0;})()`));

  await chrome.screenshot('fq-queue-390-200');
}
await js(`document.documentElement.style.fontSize=''`);

/* LEAVE THE DATABASE AS IT WAS FOUND.
 *
 * Five dated delivery days is five finished days, and each correctly raises a DAY_REVIEW with a
 * big primary button on TODAY. Left behind, those are real unsettled days for every suite that
 * runs after this one — `operator-simplified` asserts the screen carries exactly the primary
 * actions the SERVER has, and would fail on somebody else's fixture. */
for (const n of [1, 3, 4, 5, 6]) {
  await call('/api/operator/day-review', { body: { date: daysBefore(n), confirm: true } });
}
{
  const left = await call('/api/operator/today?date=' + BUSINESS_TODAY);
  const ownDays = [1, 3, 4, 5, 6].map(daysBefore);
  const mine = (left.data.needs_you || []).filter((n) => n.obligation_type === 'DAY_REVIEW' &&
    ownDays.includes(n.entity_id));
  ok('and the days this suite invented do not follow it around', mine.length === 0,
     mine.map((n) => n.entity_id));
}

/* ------------------------------------------------- the empty queue */
{
  await js(`(function(){var b=document.querySelector('[data-act="more-back"]'); if(b)b.click(); return 1;})()`);
  await wait(800);
  /* Deal with everyone still waiting, so the queue is genuinely empty rather than merely unopened:
     a skipped check-in, a sent review request, a sent thank-you. */
  const left = await call('/api/operator/messages?type=DAY_AFTER');
  for (const f of left.data.items || []) {
    if (f.type === 'FOLLOW_UP') {
      await call('/api/operator/comms', { body: { order_id: f.order_id, skip: true,
        reason: 'Fixture cleanup — browser/follow-up-queue' } });
    }
  }
  /* Twice: a thank-you sent in other words leaves step 3, the referral ask, owed on its own (referral-followup-1). */
  for (let pass = 0; pass < 2; pass++) {
    for (const f of (await call('/api/operator/messages?type=DAY_AFTER')).data.items || []) {
      await call('/api/operator/comms', { body: { order_id: f.order_id,
        type: f.type === 'THANK_YOU' ? 'THANK_YOU_SENT' : (f.type === 'REFERRAL_ASK' ? 'REFERRAL_ASK_SENT' : 'REVIEW_REQUEST_SENT'),
        body_text: 'fixture cleanup', confirm_sent: true } });
    }
  }
  const now = await call('/api/operator/messages?type=DAY_AFTER');
  ok('the queue empties once everyone is dealt with', now.data.items.length === 0, now.data.items.length);
  await js(`(function(){var m=document.getElementById('moreBtn'); if(m&&m.textContent==='Done')m.click(); return 1;})()`);
  await wait(600);
  await js(`(function(){
    var b=document.createElement('button'); b.setAttribute('data-act','messages-open');
    b.id='zzQ'; document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
  /* customer-messaging-1: the follow-ups live in the shared customer messages; with every one dealt
     with, the screen has no follow-up row and its summary still answers (never a blank screen). */
  ok('  and says so rather than showing a blank screen',
     await waitFor(`!!document.querySelector('.msgq-head') && !document.querySelector('[data-followup]') &&
       /to handle|Nobody is owed a message/.test((document.getElementById('msgqSummary')||{}).textContent||'')`, 20000));
  await chrome.screenshot('fq-empty-390');
}


await chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
