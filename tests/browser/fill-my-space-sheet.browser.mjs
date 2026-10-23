/* FILL MY SPACE, MOVED ON THE OPERATOR'S PHONE (sat-casey P0, 2026-09-29)
 *
 * A real "Just fill my space" order could not be moved to Saturday: the order sheet opened with
 * its CUSTOM line and an empty count, and SAVE said "A CUSTOM line needs a piece count." — so the
 * date, the phone number, anything, could not be saved. This drives the real Operator at 390px on
 * a LOCAL database: open the unmeasured order from ORDERS, change its date, SAVE, and the order is
 * on Saturday still FILL MY SPACE with no invented count or price, while the day asks for its
 * PLANNING QUANTITY.
 *   node tests/browser/fill-my-space-sheet.browser.mjs
 * Invented ZZ customers, 555 numbers and invented streets only. */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const DB = (() => { try { return globSync('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB, q], { encoding: 'utf8' }).trim();
const lit = (v) => "'" + String(v).replace(/'/g, "''") + "'";
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const api = async (p, o = {}) => { const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
  headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json' }, body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) }; };
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200 || !DB) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}

const SAT = (await api('/api/operator/today')).data.saturday.date;
const WED = new Date(Date.parse(SAT + 'T12:00:00Z') - 3 * 86400000).toISOString().slice(0, 10);
const stamp = String(Date.now()).slice(-5);
const NAME = 'ZZ Fillsheet ' + stamp;
await api('/api/intake/bridge', { token: BRIDGE, body: { source_id: 'SOURCE_A', spreadsheet_id: 'zz-fsh-' + stamp,
  sheet_name: 'Orders', rows: [{ row_number: 8300, values: {
    'Submitted At': '2026-09-28 18:12:00', 'Customer Name': NAME, 'Phone': '(555) 017-2300',
    'Delivery Address': '730 Zzfill Hollow Rd, Cumming', 'Preferred Date': WED, 'Stacking': 'Stack neatly',
    'Stack Location': 'Left of the garage',
    'Line Items': 'Custom — Fill the space shown on arrival — measured and priced on delivery',
    'Has Custom': 'Yes — Fill the space shown on arrival — measured and priced on delivery' } }] } });
const OID = sql(`SELECT id FROM orders WHERE customer_name = ${lit(NAME)}`);
/* ITS OWN DRIVER (release-l-1). This suite used to lean on the dev seed's demo route for the "somebody said YES" half of the
   preflight: the seed's driver said YES for TODAY's Saturday, so the only blocker left was this order's planning quantity.
   On a Friday the seed now books the Saturday after (scripts/seed-day.mjs), TODAY's Saturday had no YES driver, and the
   preflight correctly stopped at NO_DRIVER first. The suite records its own YES driver with a truck on that Saturday. */
{
  const call = (p, o = {}) => api(p, { method: o.method, body: o.body });
  const drv = await api('/api/operator/drivers', { body: { display_name: 'ZZ Fillsheet Driver ' + stamp, phone: '(555) 017-2301',
    training_status: 'READY', driver_tier: 1 } });
  const did = drv.data && (drv.data.driver_id || (drv.data.data && drv.data.data.driver_id));
  await giveTruck(call, did, { evidence_note: 'fill-my-space-sheet fixture. Not a real measurement.' });
  const yes = await api('/api/operator/availability', { body: { date: SAT, driver_id: did, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
  ok('setup: a driver of its own said YES for Saturday', !!did && yes.status === 200, [did, yes.status]);
}
const lines = () => sql(`SELECT COALESCE(group_concat(package||':'||quantity||':'||COALESCE(custom_pieces,'-'), ','), '') FROM order_items WHERE order_id=${lit(OID)}`);
ok('the unmeasured fill-my-space order exists', !!OID);
eq('  one CUSTOM line, no count, $0, for the Wednesday',
  [lines(), sql(`SELECT amount_due_cents||'|'||requested_date FROM orders WHERE id=${lit(OID)}`)], ['CUSTOM:1:-', '0|' + WED]);

const chrome = await Chrome.launch('tests/browser/artifacts');
const shots = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 25000) { const t0 = Date.now(); while (Date.now() - t0 < ms) {
  if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/');
await wait(1800);
await js(`(function(){var pc=document.getElementById('pinCard');
  if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
  var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
    document.getElementById('deviceLabel').value='FS '+Date.now();
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
await wait(3500);
await js(`(function(){var t=document.querySelector('.tab[data-screen="orders"]');if(t)t.click();return 1;})()`);
ok('ORDERS lists the order', await waitFor(`document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]')`, 20000));
await js(`(function(){var b=document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]');if(b)b.click();return 1;})()`);
ok('OPEN opens the order sheet', await waitFor(`document.querySelector('#opSheet #o_lines select')`, 15000));
await wait(1200);
const line = await js(`(function(){var s=document.querySelector('#o_lines select[data-line-field="package"]');
  var p=document.querySelector('#o_lines input[data-line-field="custom_pieces"]');
  return {pkg:s?s.value:null, pieces:p?p.value:null, hint:((document.querySelector('#o_lines .pkgline-tbd')||{}).innerText||''),
    head:((document.getElementById('priceBox')||{}).innerText||''),
    totals:((document.querySelector('#o_lines [data-totals]')||{}).innerText||'')};})()`);
eq('the line is Custom with an empty count', [line.pkg, line.pieces], ['CUSTOM', '']);
ok('the sheet says FILL MY SPACE, quantity TBD', /FILL MY SPACE, quantity TBD/i.test(line.hint), line.hint);
ok('the price box says not priced yet, never $0.00', /Not priced yet/.test(line.head) && !/\$0\.00/.test(line.head), line.head);
ok('the totals say TBD, never $0.00', /TBD/.test(line.totals) && !/\$0\.00/.test(line.totals), line.totals);
shots.push(await chrome.screenshot('fill-my-space-sheet-open-390'));

/* Move it to Saturday, the way Bray does: the date boxes, then SAVE. */
await js(`(function(){['o_requested','o_planned'].forEach(function(id){var i=document.getElementById(id);if(!i)return;
  i.focus();i.value=${JSON.stringify(SAT)};i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}));});return 1;})()`);
await wait(400);
await js(`(function(){var b=document.querySelector('#opSheet [data-sheet-ok]');if(b)b.click();return 1;})()`);
/* THE BUG: on the old sheet this never closes — "A CUSTOM line needs a piece count." sits under the line. */
const closed = await waitFor(`!document.getElementById('opSheet')`, 15000);
ok('SAVE closes the sheet (the move is saved)', closed,
  await js(`(document.getElementById('opSheet')||{}).innerText`));
if (!closed) shots.push(await chrome.screenshot('fill-my-space-sheet-refused-390'));
eq('the order is on Saturday', sql(`SELECT requested_date||'|'||COALESCE(planned_date,'') FROM orders WHERE id=${lit(OID)}`), SAT + '|' + SAT);
eq('still FILL MY SPACE: one CUSTOM line, count TBD', lines(), 'CUSTOM:1:-');
eq('no invented price', Number(sql(`SELECT amount_due_cents FROM orders WHERE id=${lit(OID)}`)), 0);
eq('stack location kept', sql(`SELECT COALESCE(placement_access,'') FROM orders WHERE id=${lit(OID)}`) !== '', true);

const pf = (await api('/api/operator/saturday-preflight?date=' + SAT)).data.preflight;
const blk = (pf.blockers || []).find((b) => (b.order_ids || []).includes(OID));
ok('Saturday now asks for its PLANNING QUANTITY', !!blk && /PLANNING QUANTITY NEEDED/.test(blk.says), pf.blockers);

await js(`(function(){var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 1;})()`);
await wait(3500);
const card = await js(`(document.querySelector('.card--preflight')||{}).innerText||''`);
console.log('  TODAY card: ' + JSON.stringify(card.slice(0, 400)));
ok('TODAY holds Saturday and shows no internal code', /cannot be sent/i.test(card) && !/CUSTOM_NEEDS_PIECES|ORDER_NOT_PRICED/.test(card), card);
shots.push(await chrome.screenshot('fill-my-space-today-390'));

/* Re-open at 390: the saved order still reads fill my space and nothing overflows. */
await js(`(function(){var t=document.querySelector('.tab[data-screen="orders"]');if(t)t.click();return 1;})()`);
await waitFor(`document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]')`, 15000);
await js(`(function(){var b=document.querySelector('[data-act="order-edit"][data-id=${JSON.stringify(OID)}]');if(b)b.click();return 1;})()`);
await waitFor(`document.querySelector('#opSheet #o_lines')`, 10000); await wait(900);
const L = await js(`(function(){var vw=document.documentElement.clientWidth,over=[];
  var sh=document.querySelector('#opSheet .sheet');if(!sh)return {vw:vw,over:['no sheet']};
  [].slice.call(sh.querySelectorAll('input,select,button,p,span,strong')).forEach(function(e){if(e.offsetParent===null)return;
    var r=e.getBoundingClientRect();if(r.width>1&&(r.right>vw+1||r.left<-1))over.push((e.textContent||e.value||e.tagName).toString().trim().slice(0,30));});
  var p=document.querySelector('#o_lines input[data-line-field="custom_pieces"]');
  return {vw:vw,sw:document.documentElement.scrollWidth,over:over.slice(0,4),pieces:p?p.value:null,
    planned:(document.getElementById('o_planned')||{}).value, text:(sh.innerText||'')};})()`);
eq('re-opened: Saturday, count still empty', [L.planned, L.pieces], [SAT, '']);
eq('  nothing on the sheet overflows at 390', L.over, []);
eq('  no sideways scroll', L.sw <= L.vw + 1, true);
ok('  no raw id or internal code', !/ord_[0-9a-f]{6}|CUSTOM_NEEDS|ORDER_NOT_PRICED/.test(L.text));
shots.push(await chrome.screenshot('fill-my-space-sheet-saved-390'));
await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();return 1;})()`);
await chrome.close();
/* LEAVE THE SHARED SATURDAY AS WE FOUND IT. This order sits on the Saturday TODAY shows, and later
   suites open that Saturday's first blocker; an unmeasured fixture left there becomes theirs. */
{
  const o = (await api('/api/operator/orders/' + OID)).data.order;
  const gone = await api('/api/operator/orders/' + OID, { method: 'PATCH', body: { expected_revision: o.revision,
    order_status: 'CANCELED' } });
  eq('fixture cleared off the shared Saturday (canceled)', gone.status, 200);
}
console.log('\nartifacts: ' + shots.join(', '));
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
