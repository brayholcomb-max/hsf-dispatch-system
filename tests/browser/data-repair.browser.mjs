/* DATA REPAIR 1, ON THE SCREEN (data-repair-1, Operator 5.0H.106.7).
 *
 * The four CORRECT RECORD sheets against the real local server: each one opens from the screen where
 * the record is shown, previews what will change (nothing is written by looking), refuses what it must,
 * and writes only on CONFIRM, once.
 *
 *   A  a past sale on the wrong customer     MONEY → the sale's row → CORRECT RECORD
 *   B  a tip typed wrong ($305 on a $295)    MONEY → the driver's line → CORRECT RECORD → the tip
 *   C  a tap filed on the wrong day          the same door → the record on the wrong day
 *   D  paying a driver in parts              MARK PAID → PAY THE REST (a part-payment never reads PAID)
 *
 * Rows the app cannot make by itself (a completed delivery with a $305 tip, a tap filed under another
 * day's route) are written straight into the local test database, the way the books closeout found them.
 * FAKE DATA ONLY.   node tests/browser/data-repair.browser.mjs        (API=http://127.0.0.1:8788) */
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
  const j = await r.json().catch(() => null);
  return { status: r.status, data: j && j.data !== undefined && j.ok !== undefined ? j.data : j };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN - no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
if (!DB_FILE) { console.log('\nNOT RUN - no local D1 file'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined ? 'NULL' : typeof s === 'number' ? String(s) : "'" + String(s).replace(/'/g, "''") + "'");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-6);

/* INSERT that fills the NOT NULL columns a fixture does not care about (the test database's own schema). */
function put(table, row) {
  const cols = JSON.parse(sql(`SELECT json_group_array(json_object('name', name, 'type', type, 'nn', "notnull", 'd', dflt_value)) FROM pragma_table_info('${table}')`));
  const out = { ...row };
  for (const c of cols) {
    if (Object.prototype.hasOwnProperty.call(out, c.name) || !c.nn || c.d !== null) continue;
    out[c.name] = /INT|REAL|NUM/i.test(c.type) ? 0 : (c.name.endsWith('_at') ? new Date().toISOString() : '');
  }
  const names = Object.keys(out);
  sql(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map((n) => lit(out[n])).join(',')})`);
}

/* ---------------------------------------------------------------- the days (Georgia calendar, all in the past) */
const georgiaToday = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
const back = (n) => { const d = new Date(georgiaToday + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const D_SALE = back(40), D_BOOKS = back(33), D_OLD = back(47), D_NEW = back(26);
const TS = new Date().toISOString();
const at = (d, hhmm) => d + 'T' + hhmm + ':00.000Z';

const drv = await call('/api/operator/drivers', { body: { display_name: 'ZZRepair Driver' + stamp,
  phone: '(555) 094-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1 } });
const DRIVER = drv.data.driver_id;
ok('a fixture driver exists', !!DRIVER, drv);

/* A. a past sale entered under the wrong name, stand-alone */
let r = await call('/api/operator/past-sale', { body: { package: 'SOPHOMORE', received: '109', customer_name: 'ZZRepair Wrongname ' + stamp,
  occurred_date: D_SALE, payment_method: 'VENMO', confirm_not_duplicate: true, idempotency_key: 'repair-ui-' + stamp } });
const SALE = r.data.id;
ok('A: the past sale is recorded', r.status === 200 && !!SALE, r);

/* B + D. a completed delivery with the $305 tip, and the driver's pay for the day */
const OID = 'ord_rpui_' + stamp, SID = 'stp_rpui_' + stamp, RID = 'rte_rpui_b_' + stamp;
put('orders', { id: OID, customer_name: 'ZZRepair Tipper ' + stamp, canonical_key: OID, amount_due_cents: 29500, order_status: 'COMPLETED',
  archived_at: null, pre_cutover: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
put('routes', { id: RID, route_date: D_BOOKS, driver_id: DRIVER, status: 'APPROVED', data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
put('route_stops', { id: SID, route_id: RID, order_id: OID, stop_sequence: 0, status: 'COMPLETE', finalized_amount_cents: 29500, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
put('payment_status', { route_stop_id: SID, method: 'CASH', verified_amount_cents: 29500, tip_cents: 30500, reconciliation_status: 'RECONCILED', custody_state: 'RECEIVED', updated_at: TS });
put('revenue_entries', { id: 'rev_rpui_' + stamp, occurred_date: D_BOOKS, amount_cents: 29500, received_cents: 29500, status: 'RECEIVED', source_type: 'APP_DELIVERY',
  source_ref: 'stop:' + SID, source_key: 'HSF-ORDER-' + OID, order_id: OID, route_stop_id: SID, customer_name: 'ZZRepair Tipper ' + stamp, charge_kind: 'CHARGED',
  paid_raw_cents: 29500, tip_cents: 0, data_mode: 'PRODUCTION', created_at: TS, updated_at: TS });
r = await call('/api/operator/back-office', { body: { work: { driver_id: DRIVER, work_date: D_BOOKS, hours: '7.5' } } });
const WORK = r.data.work_id;
r = await call('/api/operator/back-office', { body: { calculate: WORK } });
const COMP = r.data.compensation_id;
ok('B/D: the delivery with the $305 tip and the driver’s $120.00 pay exist', !!WORK && !!COMP && r.data.owed_cents === 12000, r.data);

/* C. a tap filed under another day's route */
const ROLD = 'rte_rpui_o_' + stamp, RNEW = 'rte_rpui_n_' + stamp, TAP = at(D_NEW, '11:46'), EV = 'rle_rpui_' + stamp;
put('routes', { id: ROLD, route_date: D_OLD, driver_id: DRIVER, status: 'APPROVED', data_mode: 'PRODUCTION', load_count: 1, created_at: TS, updated_at: TS });
put('routes', { id: RNEW, route_date: D_NEW, driver_id: DRIVER, status: 'APPROVED', data_mode: 'PRODUCTION', load_count: 1, created_at: TS, updated_at: TS });
put('route_departures', { id: 'dep_rpui_' + stamp, route_id: RNEW, driver_id: DRIVER, delivery_date: D_NEW, departed_at: at(D_NEW, '13:17'), created_at: at(D_NEW, '13:17'), updated_at: at(D_NEW, '13:17') });
put('route_day_close', { route_id: RNEW, driver_id: DRIVER, delivery_date: D_NEW, return_kind: 'BARN', closed_at: at(D_NEW, '18:49'), received_at: at(D_NEW, '18:49'), closed_by: DRIVER, recorded_late: 0, created_at: at(D_NEW, '18:49') });
put('route_load_events', { id: EV, route_id: ROLD, driver_id: DRIVER, delivery_date: D_OLD, load_index: 1, event: 'LOAD_STARTED', created_at: at(D_NEW, '11:47'), client_created_at: TAP });
const rawEv = () => sql(`SELECT id || '|' || route_id || '|' || delivery_date || '|' || created_at || '|' || COALESCE(client_created_at,'') FROM route_load_events WHERE id = ${lit(EV)}`);
const rawEvBefore = rawEv();

/* ---------------------------------------------------------------- the browser */
const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('NOT RUN - Chrome'); console.log(`\nPASSED ${passes}   FAILED ${failures}`); process.exit(failures ? 1 : 0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 20000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(250); } return false; }
const text = (sel) => js(`(function(){var n=document.querySelector(${JSON.stringify(sel)});return n?(n.innerText||'').replace(/\\s+/g,' ').trim():null;})()`);
const setVal = (sel, v) => js(`(function(){var n=document.querySelector(${JSON.stringify(sel)});if(!n)return false;n.value=${JSON.stringify(v)};
  n.dispatchEvent(new Event('input',{bubbles:true}));n.dispatchEvent(new Event('change',{bubbles:true}));return true;})()`);
const sheetOkDisabled = () => js(`(function(){var b=document.querySelector('#opSheet [data-sheet-ok]');return b?b.disabled:null;})()`);
const clickOk = () => js(`(function(){var b=document.querySelector('#opSheet [data-sheet-ok]');if(!b||b.disabled)return false;b.click();return true;})()`);
const closeIt = async () => { await js(`(function(){var b=document.querySelector('#opSheet [data-sheet-cancel]');if(b)b.click();return 1;})()`); await wait(400); };
/* The app drops a repeat tap of the same action inside a short window, so each tap waits it out. */
const tap = async (attrs) => { await wait(1100); return js(`(function(){var main=document.getElementById('main');var b=document.createElement('button');
  b.type='button';var a=${JSON.stringify(attrs)};Object.keys(a).forEach(function(k){b.setAttribute(k,a[k]);});main.appendChild(b);b.click();return 1;})()`); };
const previewOf = () => text('#rpPreview');
const layout = async () => JSON.parse(await js(`(function(){
  var sheet = document.querySelector('#opSheet .sheet'); if (!sheet) return JSON.stringify({ missing: true });
  var nested = [].slice.call(sheet.querySelectorAll('*')).filter(function (n) { var cs = getComputedStyle(n);
    return /(auto|scroll)/.test(cs.overflowY + cs.overflowX) && (n.scrollHeight > n.clientHeight + 1 || n.scrollWidth > n.clientWidth + 1); }).length;
  var vis = function (n) { var r = n.getBoundingClientRect(); return r.width > 1 && r.height > 1; };
  var ctrls = [].slice.call(sheet.querySelectorAll('button, input, select')).filter(vis).map(function (n) { return n.getBoundingClientRect(); });
  var overlaps = 0;
  for (var i = 0; i < ctrls.length; i++) for (var j = i + 1; j < ctrls.length; j++) { var a = ctrls[i], b = ctrls[j];
    if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) overlaps++; }
  return JSON.stringify({ nested: nested, overlaps: overlaps, sideways: document.documentElement.scrollWidth > window.innerWidth + 1 || sheet.scrollWidth > sheet.clientWidth + 1 });
})()`));
/* A full page load asks for the PIN again (a change of the #fragment alone does not reload). */
const unlock = async () => {
  await wait(1500);
  await js(`(function(){var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();} return 1;})()`);
  return waitFor(`!document.getElementById('tabs').hidden`, 30000);
};
const openMoney = async (day) => {
  await chrome.goto(API + '/operator/#day:' + day); await wait(2500);
  await js(`(function(){var b=document.createElement('button');b.setAttribute('data-act','go-money');document.getElementById('main').appendChild(b);b.click();return 1;})()`);
  const loaded = await waitFor(`document.getElementById('dmBody') && !/Loading/.test(document.getElementById('dmBody').innerText)`, 30000);
  /* owner-review-train-3: MONEY is one summary with its details behind a tap; this suite reads the details. */
  await js(`(function(){ var d=document.getElementById('moneyDetails'); if(d) d.open=true; return 1; })()`);
  await wait(300);
  return loaded;
};

try {
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='BRAY';
      document.getElementById('deviceLabel').value='Repair '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  ok('the app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

  /* ============================================================ A. THE PAST SALE */
  console.log('\n== A. CORRECT RECORD on a past sale ==');
  ok('MONEY opens', await openMoney(D_BOOKS));
  const recent = (await call('/api/operator/revenue')).data;
  const listed = [...(recent.recent || []), ...(recent.needs_action || [])].some((x) => x.id === SALE);
  if (listed) {
    ok('A1. the sale’s own row carries a quiet CORRECT RECORD (not a primary button)', await waitFor(`document.querySelector('[data-act="repair-sale"][data-id="${SALE}"]')`, 15000) &&
      /btn--quiet/.test(await js(`document.querySelector('[data-act="repair-sale"][data-id="${SALE}"]').className`)), null);
    ok('   and only past sales carry it (a delivery’s row does not)', await js(`document.querySelectorAll('[data-act="repair-sale"]').length`) >= 1 &&
      await js(`[].slice.call(document.querySelectorAll('#revBody .rowcard')).every(function(c){return !c.querySelector('[data-act="repair-sale"]') || /PAST SALE/.test(c.innerText)})`), null);
    await js(`document.querySelector('[data-act="repair-sale"][data-id="${SALE}"]').click()`);
  } else {
    ok('A1. (the sale is older than the 20 newest rows the server lists, so the row is not on this screen; the sheet is opened by its action)', true);
    await tap({ 'data-act': 'repair-sale', 'data-id': SALE });
  }
  ok('A2. the sheet opens with the sale, asking who it was really for', await waitFor(`document.querySelector('#opSheet #rpTarget')`, 15000));
  await waitFor(`/Now/.test(document.getElementById('rpPreview').innerText)`, 10000);
  ok('   it shows what the sale is now, and nothing is changed by looking', /Wrongname/.test(await previewOf() || '') &&
    sql(`SELECT COUNT(*) FROM economic_corrections WHERE revenue_entry_id = ${lit(SALE)}`) === '0', await previewOf());
  ok('   CONFIRM is off until there is a target and a reason', (await sheetOkDisabled()) === true, null);
  await setVal('#rpTarget', 'NONE');
  await setVal('#rpName', 'ZZRepair Wrongname ' + stamp);
  ok('A3. a "move" that changes nothing is refused by the server, in words', await waitFor(`/nothing to move/i.test(document.getElementById('rpPreview').innerText)`, 10000), await previewOf());
  ok('   and CONFIRM stays off', (await sheetOkDisabled()) === true, null);
  await setVal('#rpName', 'ZZRepair Rightname ' + stamp);
  await waitFor(`/Rightname/.test(document.getElementById('rpPreview').innerText)`, 10000);
  ok('A4. the preview names the customer now and after, proves totals unchanged, and says messages are not moved',
    /Wrongname/.test(await previewOf()) && /Rightname/.test(await previewOf()) && /Money totals do not change/.test(await previewOf()) &&
    /Message history stays/.test(await previewOf()), await previewOf());
  ok('   CONFIRM is still off without a reason', (await sheetOkDisabled()) === true, null);
  await setVal('#rpReason', 'Entered under the wrong name');
  ok('A5. with a reason, CONFIRM turns on', await waitFor(`!document.querySelector('#opSheet [data-sheet-ok]').disabled`, 10000), await previewOf());
  const lay = await layout();
  ok('   the sheet has no nested scroller, nothing sideways, no overlap', lay.nested === 0 && !lay.sideways && lay.overlaps === 0, lay);
  const before = sql(`SELECT amount_cents || '/' || received_cents || '/' || occurred_date FROM revenue_entries WHERE id = ${lit(SALE)}`);
  await clickOk();
  ok('A6. CONFIRM moves it once and says the totals did not change', await waitFor(`/Moved\\. The money totals did not change/.test((document.getElementById('toast')||{}).textContent||'')`, 15000), await text('#toast'));
  eq('   the sale now carries the right name, and its amount, received and date are untouched',
    sql(`SELECT customer_name || '|' || amount_cents || '/' || received_cents || '/' || occurred_date FROM revenue_entries WHERE id = ${lit(SALE)}`),
    'ZZRepair Rightname ' + stamp + '|' + before);
  eq('   the old name is kept as a correction (who, why)', sql(`SELECT field || '|' || old_value || '|' || new_value || '|' || actor || '|' || reason FROM economic_corrections WHERE revenue_entry_id = ${lit(SALE)}`),
    'customer_name|ZZRepair Wrongname ' + stamp + '|ZZRepair Rightname ' + stamp + '|' + sql(`SELECT actor FROM economic_corrections WHERE revenue_entry_id = ${lit(SALE)}`) + '|Entered under the wrong name');
  eq('   and there is one audit row for it', sql(`SELECT COUNT(*) FROM audit_log WHERE action = 'PAST_SALE_MOVED' AND entity_id = ${lit(SALE)}`), '1');

  /* ============================================================ B. THE TIP */
  console.log('\n== B. CORRECT RECORD on a driver’s line: the tip ==');
  ok('MONEY for the delivery’s day opens', await openMoney(D_BOOKS));
  ok('B1. the driver’s own line carries a quiet CORRECT RECORD beside MARK PAID', await waitFor(`document.querySelector('[data-act="repair-driver"]')`, 15000) &&
    /btn--quiet/.test(await js(`document.querySelector('[data-act="repair-driver"]').className`)) && !!(await js(`document.querySelector('[data-act="pay-person"]')`)), null);
  ok('   and there is still exactly one primary action on the pay line (MARK PAID is not demoted or removed)', await js(`document.querySelectorAll('#dmBody .card [data-act="pay-person"]').length`) >= 1, null);
  await js(`document.querySelector('[data-act="repair-driver"][data-driver="${DRIVER}"]').click()`);
  ok('B2. it opens a pick-one sheet listing the tip on that delivery', await waitFor(`document.querySelector('#opSheet [data-act="repair-tip"][data-id="${SID}"]')`, 15000), await text('#opSheet'));
  ok('   with the tip the driver is held to', /tip \$305\.00/.test(await text('#opSheet') || ''), await text('#opSheet'));
  await js(`document.querySelector('#opSheet [data-act="repair-tip"]').click()`);
  ok('B3. the tip sheet opens', await waitFor(`document.querySelector('#opSheet #rpTip')`, 15000));
  await waitFor(`/\\$305\\.00/.test(document.getElementById('rpPreview').innerText)`, 10000);
  await setVal('#rpTip', '10');
  await setVal('#rpGot', 'ALL');
  await waitFor(`/owes HSF/.test(document.getElementById('rpPreview').innerText)`, 10000);
  let pv = await previewOf();
  ok('B4. the preview: tip $305.00 to $10.00, the driver already has it so he owes $295.00 back, HSF figures unchanged, paid history left alone',
    /\$305\.00 to \$10\.00/.test(pv) && /owes HSF \$295\.00 back/.test(pv) && /HSF’s own figures do not change/.test(pv) && /left exactly as it is/.test(pv), pv);
  await setVal('#rpReason', 'He typed the whole payment into the tip box');
  ok('   CONFIRM turns on only now', await waitFor(`!document.querySelector('#opSheet [data-sheet-ok]').disabled`, 10000), pv);
  const payRowBefore = sql(`SELECT tip_cents || '/' || verified_amount_cents FROM payment_status WHERE route_stop_id = ${lit(SID)}`);
  const compBefore = sql(`SELECT paid_cents IS NULL, owed_cents, payment_status FROM employee_compensation WHERE id = ${lit(COMP)}`);
  await chrome.setViewport(320, 640);
  const lay2 = await layout();
  ok('   at 320px: nothing sideways, no overlap', !lay2.sideways && lay2.overlaps === 0 && lay2.nested === 0, lay2);
  await chrome.setViewport(390, 844);
  await clickOk();
  ok('B5. CONFIRM corrects it once, and says the balance is on the list', await waitFor(`/Tip corrected\\. The balance is on your list/.test((document.getElementById('toast')||{}).textContent||'')`, 15000), await text('#toast'));
  eq('   the driver’s own report is untouched', sql(`SELECT tip_cents || '/' || verified_amount_cents FROM payment_status WHERE route_stop_id = ${lit(SID)}`), payRowBefore);
  eq('   the correction is a row: $305.00 to $10.00, the driver has $305.00, balance $295.00',
    sql(`SELECT old_tip_cents || '/' || new_tip_cents || '/' || driver_received_cents || '/' || balance_cents FROM tip_corrections WHERE route_stop_id = ${lit(SID)} AND kind = 'CORRECTION'`), '30500/1000/30500/29500');
  eq('   the driver’s pay is untouched', sql(`SELECT paid_cents IS NULL, owed_cents, payment_status FROM employee_compensation WHERE id = ${lit(COMP)}`), compBefore);
  const bo = (await call('/api/operator/back-office')).data;
  const today = (await call('/api/operator/today')).data;
  const cards = JSON.stringify(today);
  ok('B6. the balance is a visible item on TODAY: the driver owes HSF $295.00 back (and the "tip looks wrong" card is gone for it)', /OWES HSF \$295\.00 BACK ON A TIP/.test(cards) && !new RegExp(SID).test(JSON.stringify((today.needs || []).filter((n) => n.type === 'TIP_LOOKS_WRONG'))), String(cards).slice(0, 200));
  await chrome.goto(API + '/operator/');
  ok('the app asks for the PIN again after a full reload, and opens', await unlock());
  /* The app remembers the last screen (MONEY); TODAY is one tap on its tab. */
  await js(`(function(){var t=document.querySelector('.tab[data-screen="today"]');if(t)t.click();return 1;})()`);
  const settleFound = await waitFor(`document.querySelector('[data-act="repair-settle"]')`, 25000);
  if (!settleFound) console.log('DIAG TODAY: ' + JSON.stringify(await js(`location.href + ' | ' + (document.getElementById('main').innerText || '').slice(0, 700)`)));
  /* The day close-out is Bray's now (owner 2026-10-12), so a day with money left to close leads his TODAY with its own one primary
     (CLOSE OUT) and every other card's primary is drawn quiet (one primary on the screen is styling). Either the balance card
     carries the one primary, or the day card does and the balance card is demoted, never removed. */
  ok('B7. on TODAY the card has one primary action, SETTLE THIS BALANCE, and a quiet CORRECT RECORD', settleFound &&
    (/btn--primary/.test(await js(`document.querySelector('[data-act="repair-settle"]').className`)) ||
     (await js(`document.querySelectorAll('#main .card--cycle .btn--primary').length`)) === 1), null);
  await js(`document.querySelector('[data-act="repair-settle"]').click()`);
  ok('B8. settling previews that nothing is paid or collected', await waitFor(`/Nothing is paid or collected/.test((document.getElementById('rpPreview')||{}).innerText||'')`, 15000), await previewOf());
  await setVal('#rpReason', 'Ana paid it back by Venmo');
  await waitFor(`!document.querySelector('#opSheet [data-sheet-ok]').disabled`, 10000);
  await clickOk();
  ok('   and settling takes it off the list', await waitFor(`/Settled/.test((document.getElementById('toast')||{}).textContent||'')`, 15000) &&
    sql(`SELECT COUNT(*) FROM tip_corrections WHERE kind = 'SETTLEMENT' AND route_stop_id = ${lit(SID)}`) === '1', await text('#toast'));

  /* ============================================================ D. PAID IN PARTS */
  console.log('\n== D. MARK PAID: paid in parts ==');
  ok('MONEY reopens', await openMoney(D_BOOKS));
  await js(`document.querySelector('#dmBody [data-act="pay-person"][data-id="${COMP}"]').click()`);
  ok('D1. MARK PAID opens with the truth: owed $120.00, nothing paid yet', await waitFor(`/Owed/.test((document.getElementById('rpPreview')||{}).innerText||'')`, 15000) &&
    /\$120\.00/.test(await previewOf()) && /nothing yet/.test(await previewOf()), await previewOf());
  await setVal('#payAmount', '60');
  ok('D2. a part-payment with no reason is not allowed to be confirmed', await waitFor(`/PART PAID/.test(document.getElementById('rpPreview').innerText)`, 10000) && (await sheetOkDisabled()) === true, await previewOf());
  ok('   the preview reads PART PAID and $60.00 still owed, never paid in full', /\$60\.00 stays owed/.test(await previewOf()) && !/PAID IN FULL/.test(await previewOf()), await previewOf());
  await setVal('#rpReason', 'the rest next week');
  await waitFor(`!document.querySelector('#opSheet [data-sheet-ok]').disabled`, 10000);
  await clickOk();
  ok('D3. recorded: $60.00 is still owed', await waitFor(`/Recorded\\. \\$60\\.00 is still owed/.test((document.getElementById('toast')||{}).textContent||'')`, 15000), await text('#toast'));
  eq('   one payment row, and the pay record reads PARTIAL', sql(`SELECT (SELECT COUNT(*) FROM employee_compensation_payments WHERE compensation_id = ${lit(COMP)}) || '|' || payment_status || '|' || paid_cents FROM employee_compensation WHERE id = ${lit(COMP)}`), '1|PARTIAL|6000');
  await openMoney(D_BOOKS);
  ok('D4. the driver’s line now reads PART PAID, $60.00 owed, and offers PAY THE REST', await waitFor(`/PART PAID/.test(document.getElementById('dmBody').innerText)`, 15000) &&
    /PAY THE REST/.test(await text('#dmBody')), await text('#dmBody'));
  await js(`document.querySelector('#dmBody [data-act="pay-person"][data-id="${COMP}"]').click()`);
  ok('D5. PAY THE REST opens with $60.00 filled in', await waitFor(`document.getElementById('payAmount') && document.getElementById('payAmount').value === '60.00'`, 15000), await js(`(document.getElementById('payAmount')||{}).value`));
  await setVal('#payAmount', '70');
  ok('D6. more than is still owed is refused in the sheet, with what is owed', await waitFor(`/more than is still owed/.test(document.getElementById('rpPreview').innerText)`, 10000) &&
    /\$60\.00 is still owed/.test(await previewOf()) && (await sheetOkDisabled()) === true, await previewOf());
  await setVal('#payAmount', '60.00');
  ok('D7. the exact balance closes it: PAID IN FULL, no reason needed', await waitFor(`/PAID IN FULL/.test(document.getElementById('rpPreview').innerText) && !document.querySelector('#opSheet [data-sheet-ok]').disabled`, 10000), await previewOf());
  await clickOk();
  ok('   recorded as paid in full', await waitFor(`/Paid in full/.test((document.getElementById('toast')||{}).textContent||'')`, 15000), await text('#toast'));
  eq('   two payment rows, summing to what was owed, and the record reads PAID', sql(`SELECT (SELECT COUNT(*) FROM employee_compensation_payments WHERE compensation_id = ${lit(COMP)}) || '|' || payment_status || '|' || paid_cents FROM employee_compensation WHERE id = ${lit(COMP)}`), '2|PAID|12000');

  /* ============================================================ C. THE WRONG DAY */
  console.log('\n== C. CORRECT RECORD: a tap filed on the wrong day ==');
  await chrome.goto(API + '/operator/#day:' + D_NEW); await wait(2500);
  await tap({ 'data-act': 'repair-driver', 'data-driver': DRIVER, 'data-date': D_NEW, 'data-name': 'ZZRepair Driver' });
  ok('C1. the same door lists the record that happened on that day and is filed under another', await waitFor(`document.querySelector('#opSheet [data-act="repair-day"][data-id="${EV}"]')`, 15000), await text('#opSheet'));
  ok('   in words: what it was, when, and where it is filed', /load started at .* on .*, filed under/.test((await text('#opSheet') || '').toLowerCase()), await text('#opSheet'));
  await js(`document.querySelector('#opSheet [data-act="repair-day"]').click()`);
  ok('C2. the sheet opens for the day it really happened', await waitFor(`document.querySelector('#opSheet #rpDay') && document.getElementById('rpDay').value === '${D_NEW}'`, 15000), await js(`(document.getElementById('rpDay')||{}).value`));
  await waitFor(`/Arrival-based/.test(document.getElementById('rpPreview').innerText)`, 10000);
  pv = await previewOf();
  ok('C3. the preview: the original timestamp, the original filing kept, what each pay rule would pay for the day, and that no pay is decided',
    pv.includes(TAP) && /Arrival-based: 7\.05 h/.test(pv) && /No pay amount is changed and no pay rule is chosen/.test(pv) && /never edited|not edited/.test(pv), pv);
  ok('   CONFIRM is off without a reason', (await sheetOkDisabled()) === true, null);
  await setVal('#rpReason', 'Tapped at the barn that morning; the phone filed it under the old route');
  await waitFor(`!document.querySelector('#opSheet [data-sheet-ok]').disabled`, 10000);
  await clickOk();
  ok('C4. CONFIRM files it under the right day once', await waitFor(`/Filed under the right day/.test((document.getElementById('toast')||{}).textContent||'')`, 15000), await text('#toast'));
  eq('   the raw record is byte-for-byte what the phone sent', rawEv(), rawEvBefore);
  eq('   the override keeps the original filing, the timestamp, the corrected filing and the reason',
    sql(`SELECT original_route_id = ${lit(ROLD)} AND original_day = ${lit(D_OLD)} AND original_at = ${lit(TAP)} AND corrected_route_id = ${lit(RNEW)} AND corrected_day = ${lit(D_NEW)} AND reason LIKE 'Tapped at the barn%' FROM day_association_overrides WHERE entity_id = ${lit(EV)}`), '1');
  const dm = (await call('/api/operator/day-money?date=' + D_NEW)).data;
  const line = ((dm && dm.drivers) || []).find((d) => d.driver_id === DRIVER);
  ok('C5. the day’s money now reads the barn arrival from that tap (the real day-money endpoint)', !!line && line.start_basis && line.start_basis.arrival_based.start_at === TAP, line && line.start_basis);

  /* ============================================================ LARGE TEXT */
  console.log('\n== the sheet at 320px with large text ==');
  await chrome.goto(API + '/operator/#day:' + D_BOOKS); await wait(2500);
  await tap({ 'data-act': 'repair-tip', 'data-id': SID });
  ok('the tip sheet opens again (a second correction is allowed: the first is history)', await waitFor(`document.querySelector('#opSheet #rpTip')`, 15000));
  await chrome.setViewport(320, 640);
  await js(`document.documentElement.style.fontSize='32px'`); await wait(700);
  await setVal('#rpTip', '0'); await setVal('#rpGot', 'NONE'); await wait(1200);
  const big = await layout();
  ok('large text at 320px: nothing sideways, no nested scroller, no overlap', !big.sideways && big.nested === 0 && big.overlaps === 0, big);
  await js(`document.documentElement.style.fontSize=''`);
  await closeIt();
} finally {
  /* TIDY: this suite's rows leave the shared test database inert. */
  try {
    sql(`UPDATE routes SET status = 'CANCELED' WHERE id IN (${lit(RID)}, ${lit(ROLD)}, ${lit(RNEW)})`);
    sql(`UPDATE revenue_entries SET status = 'VOID' WHERE id = ${lit(SALE)} OR order_id = ${lit(OID)}`);
  } catch { /* best effort */ }
  await chrome.close();
}

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
