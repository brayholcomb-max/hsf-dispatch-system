/* DP1 — THE OPERATOR HALF, ON THE SCREEN (2026-09-30).
 *
 *   1.  A staffing answer is recorded in the drivers sheet, the sheet closes, and TODAY shows the
 *       server's new answer by itself — nobody taps the Today tab.
 *   12. I HAVE IT is one tap and it counts the payment in (the day's money is back).
 *   16. HOURS NEEDED on the day card opens the hours input itself.
 *   15. A confirmed driver with no truck: the day card says so, with ADD HIS TRUCK.
 *   20-22. Those screens and sheets at 320 px and at 200% text: no sideways scroll, no overlap
 *       inside the card or sheet, and the primary action is on screen and not covered.
 *
 * Two fixture days: a far-future Saturday (emptyDays) for staffing, and a past day, proved empty,
 * written straight into the local database (a delivered, driver-closed day with cash still out and
 * no departure recorded). TODAY is pinned to a fixture day with the server's own `?focus=` — a test
 * shim on fetch, never product code. The past day's rows are removed at the end.
 *
 *   node tests/browser/dp1-operator.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync, mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
mkdirSync('tests/browser/artifacts', { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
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
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);
const TS = new Date().toISOString();

/* ------------------------------------------------------------ the staffing day (future) */
const [DAY] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9551, count: 1 });
const mkDriver = async (name, truck) => {
  const d = await call('/api/operator/drivers', { body: { display_name: name + ' ' + stamp,
    phone: '(555) 017-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: false } });
  if (truck) await giveTruck(call, d.data.driver_id, { capacity_juniors: 4, evidence_note: 'DP1 fixture. Not a real measurement.' });
  return d.data.driver_id;
};
await mkDriver('ZZ Dpone Trucked', true);
const NOCAR = await mkDriver('ZZ Dpone Nocar', false);
for (const i of [0, 1]) {
  await call('/api/operator/orders', { body: { source_type: 'MANUAL', source_key: 'dp1b-' + stamp + '-' + i,
    customer_name: 'ZZ Dpone Customer' + i + ' ' + stamp, phone: '(555) 018-' + String(1000 + i + Number(stamp.slice(-3))).slice(-4),
    address: (520 + i) + ' Invented Dpone Ln, Cumming', service: 'STACKED', requested_date: DAY,
    source_timestamp: TS, items: [{ package: 'JUNIOR', quantity: 1 }] } });
}
for (const m of (((await call('/api/operator/messages-due')).data || {}).due || []).filter((x) => x.kind === 'ACKNOWLEDGMENT' && x.delivery_date === DAY)) {
  await call('/api/operator/messages-due', { body: { order_id: m.order_id, type: m.type, body_text: m.suggested_text, idempotency_key: 'dp1b-ack-' + m.order_id } });
}
const decide = () => call('/api/operator/staffing-decision?date=' + DAY, { headers: { 'X-HSF-Test-Road': '1' } });
await decide();

/* ------------------------------------------------------------ the past day (money, hours) */
let PAST = null;
for (let k = 0; k < 40 && !PAST; k++) {
  const d = new Date(Date.UTC(2012, 0, 1) + ((Number(stamp) * 7 + k * 37) % 2500) * 86400000).toISOString().slice(0, 10);
  if (Number(sql(`SELECT (SELECT COUNT(*) FROM routes WHERE route_date = ${lit(d)}) + (SELECT COUNT(*) FROM orders WHERE requested_date = ${lit(d)} OR planned_date = ${lit(d)})`)) === 0) PAST = d;
}
const P = 'dp1p' + stamp;
const CASH = [['a', 29500], ['b', 10900], ['c', 10900]];   // c: the driver said "cash" and no figure
const pastRows = { orders: [], stops: [], custody: [] };
{
  sql(`INSERT INTO drivers (id, display_name, phone, active, role, training_status, created_at, updated_at)
       VALUES (${lit(P + '_drv')}, ${lit('ZZ Dpone Pastdriver ' + stamp)}, '(555) 019-0101', 1, 'DRIVER', 'READY', ${lit(TS)}, ${lit(TS)})`);
  sql(`INSERT INTO routes (id, route_date, driver_id, status, version, approved_at, data_mode, created_at, updated_at)
       VALUES (${lit(P + '_rte')}, ${lit(PAST)}, ${lit(P + '_drv')}, 'APPROVED', 1, ${lit(TS)}, 'PRODUCTION', ${lit(TS)}, ${lit(TS)})`);
  for (const [i, [k, due]] of CASH.entries()) {
    const o = P + '_ord_' + k, s = P + '_stp_' + k;
    pastRows.orders.push(o); pastRows.stops.push(s);
    sql(`INSERT INTO orders (id, canonical_key, customer_name, phone, address, amount_due_cents, package, service, order_status,
           requested_date, planned_date, pre_cutover, data_mode, created_at, updated_at)
         VALUES (${lit(o)}, ${lit(o)}, ${lit('ZZ Dpone Past' + k + ' ' + stamp)}, '(555) 019-02${i}0', ${lit((600 + i) + ' Invented Past Rd')},
           ${due}, 'JUNIOR', 'STACKED', 'COMPLETED', ${lit(PAST)}, ${lit(PAST)}, 0, 'PRODUCTION', ${lit(TS)}, ${lit(TS)})`);
    sql(`INSERT INTO route_stops (id, route_id, order_id, stop_sequence, status, finalized_amount_cents, data_mode, created_at, updated_at)
         VALUES (${lit(s)}, ${lit(P + '_rte')}, ${lit(o)}, ${i + 1}, 'COMPLETE', ${due}, 'PRODUCTION', ${lit(TS)}, ${lit(TS)})`);
    sql(`INSERT INTO completion_events (event_id, route_stop_id, event_type, client_created_at, server_received_at)
         VALUES (${lit(s + '_ce')}, ${lit(s)}, 'COMPLETE', ${lit(TS)}, ${lit(TS)})`);
    const reported = k === 'c' ? null : due;
    sql(`INSERT INTO payment_status (route_stop_id, method, verified_amount_cents, tip_cents, reconciliation_status, custody_state, updated_at)
         VALUES (${lit(s)}, 'CASH', ${reported === null ? 'NULL' : reported}, 0, 'PENDING', NULL, ${lit(TS)})`);
    const c = P + '_csh_' + k;
    pastRows.custody.push(c);
    sql(`INSERT INTO cash_custody (id, amount_cents, expected_cents, amount_source, instrument, route_stop_id, order_id, held_by_kind,
           held_by_driver_id, source, status, notes, data_mode, entered_by, created_at, updated_at)
         VALUES (${lit(c)}, ${due}, ${due}, ${lit(reported === null ? 'EXPECTED_ONLY' : 'VERIFIED')}, 'CASH', ${lit(s)}, ${lit(o)}, 'DRIVER',
           ${lit(P + '_drv')}, 'APP_DERIVED', 'OPEN', 'DP1 fixture.', 'PRODUCTION', 'DRIVER_PAYMENT', ${lit(TS)}, ${lit(TS)})`);
  }
  sql(`INSERT INTO route_day_close (route_id, driver_id, delivery_date, return_kind, return_at, closed_at, received_at, closed_by,
         recorded_late, stops_total, stops_settled, money_handoff, created_at)
       VALUES (${lit(P + '_rte')}, ${lit(P + '_drv')}, ${lit(PAST)}, 'BARN', ${lit(TS)}, ${lit(TS)}, ${lit(TS)}, ${lit(P + '_drv')}, 0, 3, 3, 'DONE', ${lit(TS)})`);
}
ok('setup: a far-future staffing day and a delivered past day with cash still out', !!DAY && !!PAST, { DAY, PAST });

/* ------------------------------------------------------------ the phone */
let chrome = null;
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(150); } return false; }
async function openAs(identity) {
  if (chrome) { try { chrome.close(); } catch { /* gone */ } }
  chrome = await Chrome.launch('tests/browser/artifacts');
  if (!chrome) { console.log('NOT RUN — Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}   NOT RUN 1`); process.exit(failures ? 1 : 0); }
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1500);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value='DP1 '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the Operator app opens as ' + identity, await waitFor(`!document.getElementById('tabs').hidden`, 60000));
  /* THE PIN (test shim): TODAY asks the server for one day with its own ?focus=. */
  await js(`(function(){ if (window.__dp1Pinned) return 1; window.__dp1Pinned = true; var f = window.fetch;
    window.fetch = function (u, o) { if (window.__dp1Focus && /\\/api\\/operator\\/today\\?/.test(String(u))) u = String(u) + '&focus=' + window.__dp1Focus;
      window.__dp1Today = (window.__dp1Today || 0) + (/\\/api\\/operator\\/today\\?/.test(String(u)) ? 1 : 0); return f.call(this, u, o); };
    return 1; })()`);
}
/* Asking drivers and the staffing step are Bray's (owner 2026-10-11, ASKS_AND_TEXTS; release B), so sections 1 and 15 run as Bray. */
await openAs('BRAY');
const goToday = async (focus) => {
  await js(`(function(){ window.__dp1Focus = ${JSON.stringify(focus || '')}; document.querySelector('.tab[data-screen="money"]').click();
    document.querySelector('.tab[data-screen="today"]').click(); return 1; })()`);
  return waitFor(`!!document.querySelector('#cycleBody .card--cycle') && !/Loading/.test(document.getElementById('needsBody').innerText)`, 30000);
};

/* THE LAYOUT CHECK: no sideways scroll; the primary is present, on screen once scrolled to, and not
   covered; siblings inside its card or sheet do not overlap. */
const layout = async (name, primarySel, scopeSel) => {
  const variants = [[320, 700, ''], [320, 700, '32px'], [390, 844, '32px']];
  for (const [w, h, fs] of variants) {
    await chrome.setViewport(w, h);
    await js(`document.documentElement.style.fontSize=${JSON.stringify(fs)}`); await wait(500);
    /* A toast is a message that goes away by itself, not a layout fault: wait it out. */
    await waitFor(`![].slice.call(document.querySelectorAll('.toast')).some(function(t){var r=t.getBoundingClientRect(); return r.width>0&&r.height>0&&getComputedStyle(t).opacity>0.05&&getComputedStyle(t).visibility!=='hidden';})`, 8000);
    /* owner-review-train-3: TODAY shows one item; a card that is not it is on the "N more things" page */
    /* operator-redesign-1: a card is on its own page of TODAY (Other things, one per page, or the plan); open it there. */
    await js(`(function(){ var b=document.querySelector(${JSON.stringify(primarySel)}); if (b && (b.closest('.today-off') || b.closest('[hidden]'))) window.__hsfShowCard(${JSON.stringify(primarySel)}); return 1; })()`); await wait(300);
    const m = await js(`(function(){
      var b=document.querySelector(${JSON.stringify(primarySel)}); if(!b) return {missing:true};
      b.scrollIntoView({block:'center'});
      var r=b.getBoundingClientRect(), cx=r.left+r.width/2, cy=r.top+r.height/2;
      var at=document.elementFromPoint(cx, cy);
      var scope=b.closest(${JSON.stringify(scopeSel)})||b.parentElement;
      var kids=[].slice.call(scope.children).filter(function(k){var q=k.getBoundingClientRect(); var cs=getComputedStyle(k);
        return q.width>0&&q.height>0&&cs.position!=='absolute'&&cs.position!=='fixed'&&cs.position!=='sticky';});
      var over=[]; for(var i=0;i<kids.length;i++) for(var j=i+1;j<kids.length;j++){ var a=kids[i].getBoundingClientRect(), c=kids[j].getBoundingClientRect();
        var ox=Math.min(a.right,c.right)-Math.max(a.left,c.left), oy=Math.min(a.bottom,c.bottom)-Math.max(a.top,c.top);
        if(ox>3&&oy>3) over.push(String(kids[i].className||kids[i].tagName)+' x '+String(kids[j].className||kids[j].tagName)); }
      return { sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth,
        w: Math.round(r.width), h: Math.round(r.height), inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
        hit: !!at && (at===b || b.contains(at)), at: at ? String(at.className||at.tagName).slice(0,40) + ':' + String(at.textContent||'').slice(0,30) : null, over: over };
    })()`);
    const tag = name + ' @' + w + (fs ? ' 200%' : '');
    ok('20-22. ' + tag + ': no sideways scroll', m && !m.missing && m.sw <= m.vw + 1, m);
    ok('       ' + tag + ': the primary action is on screen and nothing covers it', m && !m.missing && m.w > 0 && m.h > 0 && m.inView && m.hit, m);
    ok('       ' + tag + ': nothing overlaps inside it', m && !m.missing && m.over.length === 0, m && m.over);
    await chrome.screenshot('dp1-' + name + '-' + w + (fs ? '-200' : ''));
  }
  await js(`document.documentElement.style.fontSize=''`); await chrome.setViewport(390, 844); await wait(300);
};

/* ======================================================= 1. TODAY is current after a sheet closes */
console.log('\n== 1. a staffing answer, the sheet closes, TODAY follows by itself ==');
const offerFor = (t) => (t.needs_you || []).find((n) => n.obligation_type === 'DRIVER_OUTREACH' && String(n.entity_id) === DAY);
const tBefore = (await call('/api/operator/today')).data || {};
const cardBefore = offerFor(tBefore);
ok('setup: the server has an outreach card for the staffing day', !!cardBefore, (tBefore.needs_you || []).map((n) => n.type + ':' + (n.entity_id || '')));
ok('TODAY opens', await goToday(''));
const title = cardBefore ? cardBefore.title : '@@none@@';
const listText = `((document.getElementById('needsBody')||{}).textContent||'') + ((document.getElementById('cycleBody')||{}).textContent||'') + ((document.getElementById('urgentBody')||{}).textContent||'')`;
ok('   and it shows that card', await js(`(${listText}).indexOf(${JSON.stringify(title)}) >= 0`), title);
await js(`(function(){var b=document.createElement('button'); b.setAttribute('data-act','outreach-open'); b.setAttribute('data-date',${JSON.stringify(DAY)});
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
ok('the drivers sheet opens', await waitFor(`!!document.querySelector('#opSheet .dro[data-oc]')`, 20000));
const lead = await js(`(function(){var c=[].slice.call(document.querySelectorAll('#opSheet .dro[data-oc]')).find(function(x){return /WORK OFFER/.test(x.innerText)}); return c?c.getAttribute('data-oc'):null;})()`);
ok('   with a work offer', !!lead, lead);
const leadTruck = Number(sql(`SELECT COUNT(*) FROM trucks WHERE driver_id = ${lit(lead)} AND active = 1
  AND (capacity_juniors > 0 OR observed_lower_je > 0 OR model_planning_je > 0)`));
ok('   to a driver with a truck HSF can plan — never the one it has no truck for (15)', lead !== NOCAR && leadTruck > 0, { lead, NOCAR, leadTruck });
await layout('drivers-sheet', `#opSheet [data-act="outreach-group-text"], #opSheet [data-act="outreach-answer"]`, '.dro');
await js(`document.querySelector('[data-act="outreach-answer"][data-id=${JSON.stringify(lead)}][data-answer="YES"]').click()`);
ok('YES is recorded in the sheet', await waitFor(`/work confirmed/i.test((document.querySelector('#opSheet [data-oc=${JSON.stringify(lead)}] .dro-status')||{}).textContent||'')`, 20000));
const todayCallsBefore = await js('window.__dp1Today || 0');
const t0 = Date.now();
await js(`document.querySelector('#opSheet [data-sheet-cancel]').click()`);
const followed = await waitFor(`(window.__dp1Today||0) > ${todayCallsBefore} && (function(){var f=window.__hsfTodayFreshness&&window.__hsfTodayFreshness(); return !!f && f.today_gen >= f.write_gen;})()`, 5000);
const ms = Date.now() - t0;
const tAfter = (await call('/api/operator/today')).data || {};
const stillOnServer = !!offerFor(tAfter) && offerFor(tAfter).title === title;
const stillOnScreen = await js(`(${listText}).indexOf(${JSON.stringify(title)}) >= 0`);
ok('1. after Done, TODAY re-read itself — no tab tapped (' + ms + ' ms)', followed, { ms, calls: await js('window.__dp1Today'), fresh: await js('window.__hsfTodayFreshness && window.__hsfTodayFreshness()') });
ok('   and the screen now agrees with the server: the old offer card is gone from both', !stillOnServer && !stillOnScreen, { stillOnServer, stillOnScreen, title });
ok('   within one second of the sheet closing', followed && ms <= 1000, ms);

/* ======================================================= 15. the truck concern on the day card */
console.log('\n== 15. a confirmed driver with no truck ==');
await call('/api/operator/availability', { body: { date: DAY, driver_id: lead, response: 'NO' } });
await call('/api/operator/availability', { body: { date: DAY, driver_id: NOCAR, response: 'YES' } });
const sd = await decide();
const crew = ((sd.data || {}).staffing || {}).crew_truck_needed || [];
ok('setup: the answer counts the truckless driver as needed by the crew’s plan', crew.some((x) => x.driver_id === NOCAR), crew);
ok('TODAY pinned to the staffing day (Bray: drivers are his step)', await goToday(DAY));
const truckCard = await js(`(function(){var c=document.querySelector('#cycleBody .card--cycle'); var b=c&&c.querySelector('button.btn--primary');
  return { head: (c.querySelector('.cycle-head')||{}).textContent, btn: b && b.textContent, act: b && b.getAttribute('data-act'), id: b && b.getAttribute('data-id') }; })()`);
ok('15. the day card says he has no truck to plan with, and offers to add it (not READY)',
  /NO TRUCK TO PLAN WITH/.test(truckCard.head) && truckCard.act === 'fix-truck' && truckCard.id === NOCAR && !/READY/.test(truckCard.head), truckCard);
await layout('truck-card', '#cycleBody .card--cycle button.btn--primary', '.card--cycle');

await openAs('BRAY');

/* ======================================================= 12. I HAVE IT, once */
console.log('\n== 12. I HAVE IT is one tap and counts the money in ==');
await js(`window.__dp1Focus=''; document.querySelector('.tab[data-screen="money"]').click(); 1`);
await waitFor(`document.getElementById('moneyDetails')`, 20000); await js(`document.getElementById('moneyDetails').open = true; 1`);   /* owner-review-train-3: the details are behind one tap */
ok('the money screen lists the fixture cash', await waitFor(`document.querySelectorAll('[data-act="cash-received"][data-id^="${P}_csh_"]').length === 3`, 30000));
await layout('money-i-have-it', `[data-act="cash-received"][data-id="${P}_csh_a"]`, '.rowcard');
const pay = (k) => sql(`SELECT COALESCE(custody_state,'-') || '|' || COALESCE(reconciliation_status,'-') FROM payment_status WHERE route_stop_id = ${lit(P + '_stp_' + k)}`);
for (const k of ['a', 'b']) {
  await js(`document.querySelector('[data-act="cash-received"][data-id="${P}_csh_${k}"]').click()`);
  await waitFor(`!document.querySelector('[data-act="cash-received"][data-id="${P}_csh_${k}"]')`, 20000);
}
ok('12. one tap each: both payments are RECEIVED and RECONCILED (no second, typed entry)', pay('a') === 'RECEIVED|RECONCILED' && pay('b') === 'RECEIVED|RECONCILED', [pay('a'), pay('b')]);
ok('    the house holds each once', Number(sql(`SELECT COUNT(*) FROM cash_custody WHERE held_by_kind = 'OWNER' AND status = 'OPEN' AND route_stop_id IN (${lit(P + '_stp_a')}, ${lit(P + '_stp_b')})`)) === 2);
await js(`document.querySelector('[data-act="cash-received"][data-id="${P}_csh_c"]').click()`);
ok('14. no figure from the driver: the sheet asks how much, filled in with what was owed', await waitFor(`!!document.getElementById('cashAmt') && document.getElementById('cashAmt').value === '109.00'`, 20000));
await layout('money-how-much', '#opSheet [data-sheet-ok]', '.sheet');
await js(`document.querySelector('#opSheet [data-sheet-ok]').click()`);
ok('    SAVE counts it in at that amount', await waitFor(`!document.querySelector('#opSheet')`, 20000) && pay('c') === 'RECEIVED|RECONCILED', pay('c'));
const dm = (await call('/api/operator/day-money?date=' + PAST)).data || {};
ok('    and the day’s money is back', dm.closeout && dm.closeout.money_back === true, dm.closeout && dm.closeout.words);

/* ======================================================= 16. HOURS NEEDED opens the hours */
console.log('\n== 16. HOURS NEEDED opens the hours input ==');
ok('TODAY pinned to the past day', await goToday(PAST));
const hoursCard = await js(`(function(){var c=document.querySelector('#cycleBody .card--cycle'); var b=c&&c.querySelector('button.btn--primary');
  return { head: (c.querySelector('.cycle-head')||{}).textContent, btn: b && b.textContent }; })()`);
ok('setup: the day card is HOURS NEEDED', /HOURS NEEDED/.test(hoursCard.head), hoursCard);
await layout('hours-card', '#cycleBody .card--cycle button.btn--primary', '.card--cycle');
await js(`document.querySelector('#cycleBody .card--cycle button.btn--primary').click()`);
ok('16. its button opens a sheet with the hours input in it', await waitFor(`!!document.querySelector('#opSheet') && !!document.getElementById('dmHours')`, 10000),
  await js(`((document.querySelector('#opSheet')||{}).innerText||'').slice(0,200)`));
await layout('hours-sheet', '#opSheet [data-act="dm-hours-save"]', '.sheet');
const h0 = Date.now();
await js(`(function(){document.getElementById('dmHours').value='5.5'; document.querySelector('[data-act="dm-hours-save"]').click(); return 1;})()`);
const moved = await waitFor(`!document.querySelector('#opSheet') && !/HOURS NEEDED/.test((document.querySelector('#cycleBody .cycle-head')||{}).textContent||'')`, 8000);
ok('    RECORD: the sheet closes and the day card moves on by itself (' + (Date.now() - h0) + ' ms)', moved,
  await js(`(document.querySelector('#cycleBody .cycle-head')||{}).textContent`));

try { chrome.close(); } catch { /* gone */ }

/* ------------------------------------------------------------ tidy the past day away
   Nothing here can be deleted (the schema refuses, rightly), so the fixture is taken out of
   production: its rows become TEST data, its pay records VOID, its driver inactive. Each statement
   stands alone; one refusal does not stop the rest. */
{
  const ids = (a) => a.map(lit).join(',');
  const tidy = [
    `UPDATE cash_custody SET data_mode = 'TEST' WHERE route_stop_id IN (${ids(pastRows.stops)})`,
    `UPDATE revenue_entries SET data_mode = 'TEST' WHERE order_id IN (${ids(pastRows.orders)})`,
    `UPDATE employee_compensation SET status = 'VOID' WHERE work_id IN (SELECT id FROM employee_work WHERE driver_id = ${lit(P + '_drv')})`,
    `UPDATE employee_work SET status = 'VOID' WHERE driver_id = ${lit(P + '_drv')}`,
    `UPDATE operator_obligations SET completed_at = ${lit(TS)} WHERE completed_at IS NULL AND (entity_id IN (${ids(pastRows.orders)}) OR entity_id = ${lit(PAST)}
       OR entity_id IN (SELECT id FROM revenue_entries WHERE order_id IN (${ids(pastRows.orders)})))`,
    `UPDATE route_stops SET data_mode = 'TEST' WHERE id IN (${ids(pastRows.stops)})`,
    `UPDATE routes SET data_mode = 'TEST' WHERE id = ${lit(P + '_rte')}`,
    `UPDATE orders SET data_mode = 'TEST' WHERE id IN (${ids(pastRows.orders)})`,
    `UPDATE drivers SET active = 0 WHERE id = ${lit(P + '_drv')}`
  ];
  const refused = [];
  for (const q of tidy) { try { sql(q); } catch (e) { refused.push(q.slice(0, 40)); } }
  if (refused.length) console.log('note: tidy-up refused: ' + refused.join(' | '));
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
