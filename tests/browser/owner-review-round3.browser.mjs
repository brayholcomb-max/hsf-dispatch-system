/* OWNER REVIEW, ROUND 3 (owner-review-train-3, Operator 5.0H.119; Bray's review of 2026-10-08, items O7 to O21).
 *
 *   O13  DELETE for an order still being reviewed (the server's archive, with a confirm; never for a routed or paid order),
 *        and DISCARD THIS DRAFT for the new-order draft.
 *   O15  no "does not schedule anything" lump under ACKNOWLEDGE.
 *   O7/O11/O18  the Orders title row, and the text sheet: every action on its own row with room, no "not mentioned in this text".
 *   O8/O14  ONE acknowledgment draft; no variations; no time promised -> it asks the earliest and latest.
 *   O10  TEXT copies the words and opens Google Voice (googlevoice://, else the web page), never sms:.
 *
 *   node tests/browser/owner-review-round3.browser.mjs     (needs the dev server) */
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const ART = 'tests/browser/artifacts';
mkdirSync(ART, { recursive: true });
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + ADMIN, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};
if ((await api('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN: no dev server on ' + API); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') + '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => DB_FILE ? execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim() : '';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-5);
const [day] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7710, count: 1 });

const mkOrder = async (name, extra = {}) => {
  /* A stated short drive, so the order is LOCAL and its confirmation is the plain one (with the map off the order is UNCHECKED and asks for the address, which is a different text). */
  const o = await api('/api/operator/orders', { headers: { 'X-HSF-Test-Road-Minutes': '20', 'X-HSF-Test-Road-Miles': '12' }, body: { source_type: 'MANUAL', source_key: 'r3-' + name.replace(/\W/g, '') + stamp, customer_name: name,
    phone: '(555) 013-' + String(1000 + Math.floor(Math.random() * 8999)), address: '12 Hollow Creek Rd, Cumming', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString(), items: [{ package: 'JUNIOR', quantity: 1 }], ...extra } });
  return o.data.order_id;
};
const NAME_DEL = 'Nancy Ellison R3' + stamp, NAME_ROUTED = 'Mason Hill R3' + stamp, NAME_TIMED = 'Dave Smith R3' + stamp;
const DEL = await mkOrder(NAME_DEL);
const ROUTED = await mkOrder(NAME_ROUTED);
const TIMED = await mkOrder(NAME_TIMED, { time_commitment: 'between 9 and 11' });
const drv = await api('/api/operator/drivers', { body: { display_name: 'Jake Turner R3' + stamp, phone: '(555) 014-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: false } });
await api('/api/operator/trucks', { body: { driver_id: drv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 6, evidence_note: 'Round 3 fixture.' } });
await api('/api/operator/availability', { body: { date: day, driver_id: drv.data.driver_id, response: 'YES' } });
await api('/api/operator/assign', { body: { order_id: ROUTED, driver_id: drv.data.driver_id, date: day } });

const chrome = await Chrome.launch(ART);
if (!chrome) { console.log('\nNOT RUN: no Chrome'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0); }
const js = (e) => chrome.eval(e);
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await js(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true; await wait(300); }
  return false;
}
await chrome.setViewport(390, 844);
await chrome.goto(API + '/operator/'); await wait(1500);
await js(`(function(){var e=document.getElementById('enrollCard');
  if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
    document.getElementById('deviceLabel').value='R3 '+Date.now();
    document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
  return 1;})()`);
ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));
await wait(1500);
await js(`window.__hsfGvNoNav = true; window.__hsfGvLog = []; 1`);

console.log('\n== ORDERS: the title row, ACKNOWLEDGE with no lump, and DELETE ==');
{
  await js(`document.querySelector('.tab[data-screen="orders"]').click()`);
  ok('the order is on ORDERS', await waitFor(`document.querySelector('[data-act="order-edit"][data-id="${DEL}"]')`, 30000));
  const g = await js(`(function(){ var tb=document.querySelector('.orders-titlebar'), a=document.querySelector('.addbyhand'), s=document.querySelector('.segmented'), f=document.getElementById('feeChips');
    var r=function(n){ var b=n.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), h: Math.round(b.height) }; };
    return JSON.stringify({ add: r(a), seg: r(s), chips: f ? r(f) : null, bar: r(tb), sw: document.documentElement.scrollWidth, vw: document.documentElement.clientWidth }); })()`).then(JSON.parse);
  ok('+ Add by hand has its own space: at least 16px below the filters, 44px tall, inside the screen', g.add.top - g.seg.bottom >= 16 && g.add.h >= 44 && g.add.right <= g.vw && g.sw <= g.vw + 1, g);
  const row = await js(`(function(){ var b=document.querySelector('[data-act="order-edit"][data-id="${DEL}"]'); var r=b.closest('.rowcard'); return JSON.stringify({ text: r.innerText.replace(/\\s+/g,' '), ack: !!r.querySelector('[data-act="ack"]') }); })()`).then(JSON.parse);
  /* orders-condensed-1 (5.0H.106.14, on main) made the ORDERS row one compact line, "Confirmation text to send" with its button ACKNOWLEDGE;
   the TODAY card's title is still ACKNOWLEDGE ORDER. The row is read for the button and the line. */
ok('ACKNOWLEDGE is there, and nothing under it says "does not schedule anything"', row.ack && !/does not schedule/i.test(row.text) && /Confirmation text to send/.test(row.text) && /ACKNOWLEDGE/.test(row.text), row);
  await js(`document.querySelector('[data-act="order-edit"][data-id="${DEL}"]').click()`);
  ok('the order sheet opens', await waitFor(`document.querySelector('#opSheet [data-act="delete-order"]')`, 15000));
  ok('an order still being reviewed offers DELETE THIS ORDER', true);
  await js(`document.querySelector('#opSheet [data-sheet-cancel]').click()`);
  await wait(500);
  await js(`document.querySelector('[data-act="order-edit"][data-id="${ROUTED}"]').click()`);
  ok('an order that is on a route offers no DELETE (only the cancel path)', await waitFor(`document.querySelector('#opSheet [data-act="cancel-order"]')`, 15000) &&
    !(await js(`!!document.querySelector('#opSheet [data-act="delete-order"]')`)));
  await js(`document.querySelector('#opSheet [data-sheet-cancel]').click()`);
  await wait(500);
  const refused = await api('/api/operator/orders/' + ROUTED + '/archive', { body: { reason: 'test' } });
  ok('  and the server refuses to archive a routed order, in words', refused.status === 400 && /route|money|assigned/i.test(JSON.stringify(refused.data)), refused);
  await js(`document.querySelector('[data-act="order-edit"][data-id="${DEL}"]').click()`);
  await waitFor(`document.querySelector('#opSheet [data-act="delete-order"]')`, 15000);
  await js(`document.querySelector('#opSheet [data-act="delete-order"]').click()`);
  ok('DELETE asks first, in words, and says it is kept', await waitFor(`/delete this order\\?/i.test((document.querySelector('.float-panel')||{}).innerText||'') && /kept in the history/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 8000),
    await js(`JSON.stringify({ panels: [].map.call(document.querySelectorAll('.float-panel'), function(p){ return p.innerText.slice(0,120); }), sheet: !!document.getElementById('opSheet') })`));
  await js(`(function(){ var n=document.querySelector('.float-panel [data-no]'); if(n) n.click(); return 1; })()`);
  await wait(1200);   /* the app disables a tapped button for 900 ms */
  ok('  saying no deletes nothing', sql(`SELECT archived_at IS NULL FROM orders WHERE id = '${DEL}'`) === '1');
  await js(`document.querySelector('#opSheet [data-act="delete-order"]').click()`);
  await waitFor(`/delete this order\\?/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 8000);
  await js(`document.querySelector('.float-panel [data-yes]').click()`);
  ok('  yes takes it off the list', await waitFor(`!document.querySelector('[data-act="order-edit"][data-id="${DEL}"]')`, 15000));
  ok('  and it is archived, not destroyed: still in the database, with a reason', sql(`SELECT archived_at IS NOT NULL AND archive_reason LIKE 'Deleted by the owner%' FROM orders WHERE id = '${DEL}'`) === '1');
}

console.log('\n== the new-order draft can be thrown away ==');
{
  await js(`document.querySelector('[data-act="new-order"]').click()`);
  await waitFor(`document.getElementById('n_name')`, 10000);
  await js(`(function(){ var n=document.getElementById('n_name'); n.value='Half Typed'; n.dispatchEvent(new Event('input',{bubbles:true})); return 1; })()`);
  await wait(300);
  await js(`document.querySelector('#opSheet [data-sheet-cancel]').click()`);
  await wait(1200);   /* the app disables a tapped button for 900 ms */
  await js(`document.querySelector('[data-act="new-order"]').click()`);
  ok('the half-typed order comes back labelled, with DISCARD THIS DRAFT', await waitFor(`/UNSAVED DRAFT/.test(document.getElementById('opSheet').innerText) && document.querySelector('#opSheet [data-act="discard-draft"]')`, 10000),
    await js(`JSON.stringify({ sheet: (document.getElementById('opSheet')||{}).innerText && document.getElementById('opSheet').innerText.slice(0,200), draft: localStorage.getItem('hsfOperatorDraft_v1') })`));
  await js(`document.querySelector('#opSheet [data-act="discard-draft"]').click()`);
  ok('  it asks first', await waitFor(`/throw this draft away\\?/i.test((document.querySelector('.float-panel')||{}).innerText||'')`, 8000));
  await js(`document.querySelector('.float-panel [data-yes]').click()`);
  await wait(1200);
  await js(`document.querySelector('[data-act="new-order"]').click()`);
  await waitFor(`document.getElementById('n_name')`, 10000);
  ok('  and the next new order starts empty', await js(`document.getElementById('n_name').value === '' && !/UNSAVED DRAFT/.test(document.getElementById('opSheet').innerText)`));
  await js(`document.querySelector('#opSheet [data-sheet-cancel]').click()`);
}

console.log('\n== the text sheet: ONE draft, the question, Google Voice, room between the buttons ==');
{
  /* the acknowledgment as the server drafts it: one text, no variations */
  const prev = await api('/api/operator/orders/' + TIMED + '/acknowledge', { body: { preview: true } });
  const card = prev.data && prev.data.card;
  ok('there is exactly one acknowledgment draft, with a time promised: no question', !!card && (card.variants || []).length === 1 &&
    !/earliest and latest/.test(card.variants[0].text) && /We'll text you the day before with your driver and arrival window/.test(card.variants[0].text), card && card.variants && card.variants[0].text);
  const noTime = await api('/api/operator/orders/' + ROUTED + '/acknowledge', { body: { preview: true } });
  const t2 = noTime.data && noTime.data.card && noTime.data.card.variants && noTime.data.card.variants[0] && noTime.data.card.variants[0].text;
  ok('  with no time promised the first text asks the earliest and latest before the final thanks (owner 2026-10-12)', /What's the earliest and latest time that works for you\?\n\nZelle: highschool\.firewood@gmail\.com \(our phone number can\u2019t receive Zelle\)\n\nThanks again for choosing High School Firewood!$/.test(t2 || ''), t2);  /* pay-wood-1: where Zelle goes, before the final thanks */
  ok('  no recorded title, an obvious first name: "Hi Mr. <last name>" (owner 2026-10-12)', /^Hi Mr\. \w+, /.test(t2 || ''), t2);

  await js(`(function(){ var b=document.createElement('button'); b.setAttribute('data-act','ack'); b.setAttribute('data-id','${TIMED}'); document.getElementById('main').appendChild(b); b.click(); return 1; })()`);
  ok('the text sheet opens', await waitFor(`document.getElementById('msgSheet') && document.getElementById('msgText')`, 15000));
  const sh = await js(`(function(){ var s=document.getElementById('msgSheet'); var r=function(id){ var n=document.getElementById(id); if(!n) return null; var b=n.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; };
    return JSON.stringify({ text: s.innerText.replace(/\\s+/g,' '), variants: s.querySelectorAll('[data-variant]').length, copy: r('msgCopy'), sent: r('msgSent'), close: r('msgClose'), send2: r('msgText2') }); })()`).then(JSON.parse);
  ok('  there is no variation picker, and no "not mentioned in this text"', sh.variants === 0 && !/not mentioned in this text/.test(sh.text), sh);
  ok('  I SENT IT and Not now are apart: at least 16px between them, and the sheet names Google Voice', sh.close.top - sh.sent.bottom >= 16 && /Google Voice/.test(sh.text) && !/or Messages/.test(sh.text), sh);
  await js(`document.getElementById('msgSheet').scrollTop = 0; 1`);
  await chrome.screenshot('r3-text-sheet-390');
  /* TEXT CUSTOMER copies and opens Google Voice (the page records where it would go on a laptop) */
  await js(`(function(){ window.__copied = null; try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied = t; return Promise.resolve(); } } }); } catch (e) {} return 1; })()`);
  const has2 = await js(`!!document.getElementById('msgText2')`);
  if (has2) {
    await js(`document.getElementById('msgText2').click()`);
    ok('TEXT CUSTOMER opens the two-step sheet: the number first', await waitFor(`!!document.querySelector('#gvSheet[data-gv-step="1"] #gvCopyNumber')`, 5000));
    await js(`document.getElementById('gvNext').click()`);
    await js(`document.getElementById('gvCopyOpen').click()`);
    ok('COPY MESSAGE & OPEN GOOGLE VOICE copies the words', await waitFor(`window.__copied && window.__copied === document.getElementById('msgText').value`, 5000));
    ok('  and opens Google Voice, never Messages', await waitFor(`window.__hsfGvLog[0] === 'googlevoice://'`, 5000) && !(await js(`window.__hsfGvLog.some(function(u){ return /^sms:/.test(u); })`)));
    ok('  and falls back to the Google Voice web page when the app does not take over', await waitFor(`window.__hsfGvLog.indexOf('https://voice.google.com/u/0/messages') !== -1`, 5000));
    ok('  the text is not marked sent by opening Google Voice (I SENT IT is still the only way)', await js(`!!document.getElementById('msgSent') && !document.getElementById('msgSent').disabled && !/RECORDED/.test(document.getElementById('msgSent').textContent)`));
    await js(`(function(){ var d = document.getElementById('gvDone'); if (d) d.click(); return 1; })()`);
  } else ok('TEXT CUSTOMER is offered (the order has a usable number)', false);
  await js(`(function(){ var c=document.getElementById('msgClose'); if(c) c.click(); return 1; })()`);
}

chrome.close();
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
