/* DO1 — BRAY CONTACTS DRIVERS; LYLE SEES THE ANSWER (2026-09-22).
 *
 * Two real days on the dev server: one genuinely a driver short (REQUIRED → a work offer from the
 * plan) and one staffed but tight (GETTING TIGHT → a soft ask that promises nothing). Bray's sheet
 * is read and looked at: who to text, the words, recording YES / NO / MAYBE with hours, a confirmed
 * driver, a declined one, a shift that moved. Lyle's TODAY says where the day stands and whose move
 * it is. 320 / 375 / 390 / 430 and 200% text.
 *
 *   node tests/browser/driver-outreach.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); } else { passes++; console.log('PASS ' + l); } };
const call = async (p, o = {}) => {
  const r = await fetch(API + p, { method: o.method || (o.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (o.token || ADMIN), 'Content-Type': 'application/json', ...(o.headers || {}) },
    body: o.body ? JSON.stringify(o.body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
if ((await call('/api/health').catch(() => ({ status: 0 }))).status !== 200) {
  console.log('\nNOT RUN — no dev server'); console.log('\nPASSED 0   FAILED 0   NOT RUN 1'); process.exit(0);
}
const DB_FILE = (() => { try { return globSync((process.env.HSF_D1_DIR || '.wrangler/state') +
  '/v3/d1/miniflare-D1DatabaseObject/*.sqlite', { exclude: (f) => /metadata/.test(f) })[0] || null; } catch { return null; } })();
const sql = (q) => execFileSync('sqlite3', ['-cmd', '.timeout 10000', DB_FILE, q], { encoding: 'utf8' }).trim();
const lit = (s) => (s === null || s === undefined) ? 'NULL' : "'" + String(s).replace(/'/g, "''") + "'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = String(Date.now()).slice(-5);

const [REQ, TIGHT] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 8811, count: 2 });
const mkDriver = async (first, cap) => {
  const d = await call('/api/operator/drivers', { body: { display_name: first + ' Zzdo' + stamp,
    phone: '(555) 09' + String(first.length) + '-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = d.data.driver_id;
  await giveTruck(call, id, { capacity_juniors: cap });
  sql(`UPDATE drivers SET preferred_group = 1 WHERE id = ${lit(id)}`);
  return id;
};
const lowell = await mkDriver('Lowell', 4), bowman = await mkDriver('Bowman', 4), sawyer = await mkDriver('Sawyer', 4),
  colby = await mkDriver('Colby', 4), will = await mkDriver('Warrick', 2);
const mkOrder = async (day, i, window) => call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'do-' + stamp + '-' + day + i,
  customer_name: 'Outreachcust' + i + ' Zzdo' + stamp, phone: '(555) 082-1' + String(100 + i), address: (20 + i) + ' Outreach Rd, Cumming',
  service: 'STACKED', requested_date: day, time_window: window, items: [{ package: 'JUNIOR', quantity: 1 }] } });
/* REQUIRED: two customers, nobody available. Colby can only do one around 7 PM. */
await mkOrder(REQ, 1, '9:00am-1:00pm'); await mkOrder(REQ, 2, '9:00am-1:00pm');
await call('/api/operator/availability', { body: { date: REQ, driver_id: colby, response: 'MAYBE', requested_start: '18:30',
  estimated_end: '19:30', note: 'one delivery around 7 PM' } });
sql(`UPDATE driver_availability SET soft_level = 'AVAILABLE', end_is_hard = 1 WHERE driver_id = ${lit(colby)} AND delivery_date = ${lit(REQ)}`);
/* TIGHT: Warrick says yes; his truck holds two Juniors and two are booked. */
await call('/api/operator/availability', { body: { date: TIGHT, driver_id: will, response: 'YES', requested_start: '08:00', estimated_end: '17:00' } });
await mkOrder(TIGHT, 3, '9:00am-3:00pm'); await mkOrder(TIGHT, 4, '9:00am-3:00pm');

const solve = (day) => call('/api/operator/staffing-decision?date=' + day, { headers: { 'X-HSF-Test-Road': '1' } });
const req = (await solve(REQ)).data.staffing, tight = (await solve(TIGHT)).data.staffing;
ok('the short day is REQUIRED', req.state === 'REQUIRED', req.state);
ok('the tight day is staffed but tight', tight.state === 'ENOUGH' && tight.tightness && tight.tightness.tight, [tight.state, tight.tightness]);

const view = async (day) => (await call('/api/operator/outreach?date=' + day)).data;
let v = await view(REQ);
const offer = v.candidates.find((c) => c.outreach_type === 'WORK_OFFER');
ok('REQUIRED: a work offer from the plan', !!offer && /barn around/.test(offer.message) && /Can you confirm/.test(offer.message), v.candidates.map((c) => [c.name, c.outreach_type]));
const coop = v.candidates.find((c) => c.driver_id === colby);
ok('Colby: not usable, and why (7 PM barn rule)', coop && coop.usable === false && /7:00 PM/.test(coop.unusable), coop);
const vt = await view(TIGHT);
const soft = vt.candidates.find((c) => c.outreach_type === 'SOFT_ASK');
ok('GETTING TIGHT: an ask that promises nothing', !!soft && /can you drive/.test(soft.message) && /Reply YES \(all day\), YES with your hours, or NO\./.test(soft.message) && !/barn around/.test(soft.message), vt.candidates.map((c) => [c.name, c.outreach_type]));

/* ------------------------------------------------------------ the screens */
const launch = async (identity) => {
  const chrome = await Chrome.launch('tests/browser/artifacts');
  if (!chrome) return null;
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await chrome.eval(`(function(){var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value=${JSON.stringify(identity)};
      document.getElementById('deviceLabel').value='DO '+Date.now();document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();}
    return 1;})()`);
  return chrome;
};
const fitsAll = async (chrome, name, extra) => {
  for (const w of [320, 375, 390, 430]) {
    await chrome.setViewport(w, 844); await wait(500);
    const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
    ok(name + ' ' + w + 'px: no sideways scroll', L.sw <= L.vw + 1, L);
    if (extra) ok(name + ' ' + w + 'px: ' + extra.label, await chrome.eval(extra.expr));
    await chrome.screenshot('do1-' + name + '-' + w);
  }
  await chrome.setViewport(390, 844);
  await chrome.eval(`document.documentElement.style.fontSize='32px'`); await wait(700);
  const L = await chrome.eval(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(name + ' 200% text: still fits', L.sw <= L.vw + 1, L);
  if (extra) ok(name + ' 200% text: ' + extra.label, await chrome.eval(extra.expr));
  await chrome.screenshot('do1-' + name + '-390-200');
  await chrome.eval(`document.documentElement.style.fontSize=''`); await wait(300);
};
async function waitFor(chrome, cond, ms = 30000) { const t = Date.now(); while (Date.now() - t < ms) {
  if (await chrome.eval(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true; await wait(300); } return false; }
const sheetText = (chrome) => chrome.eval(`(document.getElementById('sheetBody')||{}).innerText||''`);
const noJargon = (t) => !/\d{4}-\d{2}-\d{2}|_[A-Z]{3,}|undefined|NaN|WORK_OFFER|SOFT_ASK/.test(t);

console.log('\n== LYLE: the answer, and whose move it is ==');
{
  const lyle = await launch('BRAY');   /* the asker: Bray (owner rule 2026-10-11; the variable keeps its old name) */
  if (!lyle) { console.log('NOT RUN — Chrome'); process.exit(0); }
  ok('Lyle\u2019s app opens', await waitFor(lyle, `!document.getElementById('tabs').hidden`, 60000));
  await waitFor(lyle, `document.querySelectorAll('#needsBody .exc').length > 0`, 30000);
  await lyle.eval(`document.querySelectorAll('details').forEach(function(d){d.open=true;});1`);
  /* The finder runs in the page, inside a template literal: a bare \d there reaches the browser as
     "d" (/Asking d+ driver/ matches nothing), so it is written \\d to arrive as \d. */
  const card = await lyle.eval(`(function(){var c=Array.prototype.find.call(document.querySelectorAll('#needsBody .exc'),function(x){return /Zzdo/.test(x.innerText)||/Asking \\d+ driver|Bray is contacting|waiting on Bray/.test(x.innerText);});
    if(!c)return null; c.scrollIntoView({block:'center'}); return c.innerText;})()`);
  ok('Bray\u2019s staffing card says how many, how many confirmed, and that asking is under way', card && /needed/.test(card) && /Asking \d+ driver/.test(card), card);
  ok('  no driver names to text one by one', card && !/Lowell|Bowman|Sawyer|Colby/.test(card), card);
  /* OS1 owner decision: Lyle asks drivers, so CONTACT DRIVERS is his (G). */
  ok('  and Bray is handed CONTACT DRIVERS', await waitFor(lyle, `document.querySelectorAll('[data-act="outreach-open"]').length > 0`, 30000));
  await wait(300); await lyle.screenshot('do1-lyle-needs-one-driver-390');
  lyle.close();
}

console.log('\n== LYLE asks: who to text, and what to say ==');
/* Since 2026-10-11 the person who asks the drivers is Bray (it was Lyle under OS1). */
const bray = await launch('BRAY');
ok('Bray\u2019s app opens', await waitFor(bray, `!document.getElementById('tabs').hidden`, 60000));
ok('Bray\u2019s TODAY carries CONTACT DRIVERS', await waitFor(bray, `document.querySelectorAll('[data-act="outreach-open"]').length > 0`, 30000));
await bray.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','outreach-open');b.setAttribute('data-date',${JSON.stringify(REQ)});
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
ok('the sheet lists the drivers', await waitFor(bray, `document.querySelectorAll('#sheetBody .dro').length > 1`, 20000));
{
  const t = await sheetText(bray);
  ok('Bray knows what to do first: one red TEXT THE TEAM button (one group text, no text per person)', await bray.eval(`document.querySelectorAll('#sheetBody .btn--primary').length === 1 &&
    /^TEXT THE (TEAM|REST)$/.test(document.querySelector('#sheetBody .btn--primary').textContent) &&
    !document.querySelector('[data-oc] [data-act="outreach-text"], [data-oc] [data-act="outreach-copy"], [data-oc] [data-act="outreach-sent"]')`));
  ok('  the work, paid time and pay are there, labelled as estimates', /\(estimate\)/.test(t) && /about \d+h/.test(t) && /about \$\d+/.test(t), t.slice(0, 500));
  ok('  a WORK OFFER is marked as real work', /WORK OFFER/.test(t));
  ok('  Colby is shown as not usable, with the 7 PM reason', /back at the barn by 7:00 PM/.test(t));
  ok('  no dates as database strings, no optimizer words', noJargon(t), t.slice(0, 600));
  ok('  and HSF says it does not send', /HSF does not send these/.test(t));
}
await fitsAll(bray, 'bray-candidates');

/* Copy is not send. */
await call('/api/operator/outreach', { body: { date: REQ, driver_id: offer.driver_id, action: 'copied', kind: 'WORK_OFFER', text: offer.message } });
await bray.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','outreach-open');b.setAttribute('data-date',${JSON.stringify(REQ)});
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
await waitFor(bray, `document.querySelectorAll('#sheetBody .dro').length > 1`, 20000);
ok('a copied work offer is COPIED, not sent: nothing counts as asked until Bray says so (H)', sql(`SELECT state FROM driver_outreach WHERE driver_id = ${lit(offer.driver_id)} AND delivery_date = ${lit(REQ)}`) === 'COPIED');
await bray.screenshot('do1-work-offer-message-390');

/* Recording the answer (owner-review-train-3): THREE QUICK BUTTONS, no free-text box, no hours to type. */
await bray.eval(`(function(){var c=document.querySelector('[data-oc="${offer.driver_id}"]'); c.scrollIntoView({block:'center'}); return 1;})()`);
await wait(400);
ok('the answer is three buttons (YES / NOT SURE / NO) on the card, with no text box and no RECORD ANSWER step', await bray.eval(`(function(){var c=document.querySelector('[data-oc="${offer.driver_id}"]');
  var bs=[].slice.call(c.querySelectorAll('[data-act="outreach-answer"]')).map(function(b){return b.textContent.trim();});
  return JSON.stringify(bs)===JSON.stringify(['YES','NOT SURE','NO']) && !c.querySelector('input[type="text"]') && !c.querySelector('[data-act="outreach-answer-open"]');})()`));
await fitsAll(bray, 'record-response');
await bray.eval(`(function(){
  document.querySelector('[data-act="outreach-answer"][data-id="${offer.driver_id}"][data-answer="YES"]').click(); return 1;})()`);
ok('YES to the offer: WORK CONFIRMED on that shift', await waitFor(bray, `/WORK CONFIRMED/.test(document.getElementById('sheetBody').innerText)`, 20000));
{
  const av = sql(`SELECT response || '|' || requested_start || '|' || (commit_offer_id IS NOT NULL) FROM driver_availability WHERE driver_id = ${lit(offer.driver_id)} AND delivery_date = ${lit(REQ)}`);
  ok('  recorded as the offer\u2019s own barn time, tied to the offer (C)', /^YES\|\d\d:\d\d\|1$/.test(av), av);
  ok('  and the driver shows a green YES label', await bray.eval(`!!document.querySelector('[data-oc="${offer.driver_id}"] .ans-label.ans-yes')`));
}
await bray.eval(`(function(){var c=document.querySelector('[data-oc="${offer.driver_id}"]'); c.scrollIntoView({block:'start'}); window.scrollBy(0,-8); return 1;})()`);
await bray.screenshot('do1-driver-confirmed-390');

/* A shift that moved under a confirmed driver: he accepted a day that ended 90 minutes earlier. */
sql(`UPDATE driver_outreach SET window_end = printf('%02d:%02d', (CAST(substr(window_end,1,2) AS INT)*60 + CAST(substr(window_end,4,2) AS INT) - 90)/60,
       (CAST(substr(window_end,1,2) AS INT)*60 + CAST(substr(window_end,4,2) AS INT) - 90)%60)
     WHERE driver_id = ${lit(offer.driver_id)} AND delivery_date = ${lit(REQ)} AND answer = 'YES'`);
await solve(REQ);
await bray.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','outreach-open');b.setAttribute('data-date',${JSON.stringify(REQ)});
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
ok('a confirmed shift that moved is shown to Bray to reconfirm', await waitFor(bray, `/Shift changed/.test(document.getElementById('sheetBody').innerText)`, 20000),
   await sheetText(bray));
ok('  his answer is untouched', sql(`SELECT response FROM driver_availability WHERE driver_id = ${lit(offer.driver_id)} AND delivery_date = ${lit(REQ)}`) === 'YES');
await bray.eval(`(function(){var c=document.querySelector('[data-oc="${offer.driver_id}"]'); if(c){c.scrollIntoView({block:'start'}); window.scrollBy(0,-8);} return 1;})()`);
await fitsAll(bray, 'shift-changed');

console.log('\n== the soft ask, and hours in their own words ==');
await bray.eval(`(function(){var b=document.createElement('button');b.setAttribute('data-act','outreach-open');b.setAttribute('data-date',${JSON.stringify(TIGHT)});
  document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
ok('the tight day\u2019s sheet opens', await waitFor(bray, `/Reply YES \\(all day\\), YES with your hours, or NO/.test(document.getElementById('sheetBody').innerText)`, 20000), await sheetText(bray));
{
  const t = await sheetText(bray);
  ok('the ask gives three ways to answer and promises no work', /can you drive/.test(t) && /Reply YES \(all day\), YES with your hours, or NO\./.test(t) && !/we have work/i.test(t));
  ok('  the day is split into the five rows, NEEDS ASKING first', /NEEDS ASKING \(\d+\)/.test(t) && t.indexOf('NEEDS ASKING') < (t.indexOf('CAN DRIVE (') === -1 ? 1e9 : t.indexOf('CAN DRIVE (')));
  ok('  one line at the top says whether the day can be driven', await bray.eval(`!!document.querySelector('#sheetBody [data-feasibility]')`));
  ok('  and quotes no shift', !/barn around/.test(t));
}
await fitsAll(bray, 'soft-ask-message');
/* THE BUTTON: YES with no hours at all is "could work", the whole day, and needs nothing typed. */
await bray.eval(`(function(){
  document.querySelector('[data-act="outreach-answer"][data-id="${soft.driver_id}"][data-answer="YES"]').click(); return 1;})()`);
ok('soft YES (one tap, no hours): CAN DRIVE, the whole day, in the YES group', await waitFor(bray, `(function(){var c=document.querySelector('[data-oc="${soft.driver_id}"]');return !!c && c.getAttribute('data-group')==='CAN_DRIVE' && !!c.querySelector('.ans-label.ans-yes');})()`, 20000));
{
  const av = sql(`SELECT response || '|' || COALESCE(soft_level,'') || '|' || IFNULL(requested_start,'') || '|' || IFNULL(commit_offer_id,'') FROM driver_availability WHERE driver_id = ${lit(soft.driver_id)} AND delivery_date = ${lit(TIGHT)}`);
  ok('  stored as the planner\u2019s YES with no hours (the whole day) and no accepted offer behind it, never a MAYBE (availability-truth-1)', av === 'YES|||', av);
  ok('  shown as a green YES label (owner-review-train-3), with no free-text box on the screen', await bray.eval(`!!document.querySelector('[data-oc="${soft.driver_id}"] .ans-label.ans-yes') && !document.querySelector('[data-oc="${soft.driver_id}"] input[type="text"]')`));
}
/* The server's free-text reader is still there for messages that are IMPORTED (never typed on this screen). */
{
  const imp = await call('/api/operator/outreach', { body: { date: TIGHT, driver_id: soft.driver_id, action: 'answer', answer: 'YES', said: 'one around 7' } });
  ok('an imported "one around 7" still asks morning or evening instead of guessing', imp.status === 400 && /NEEDS_AM_PM/.test(JSON.stringify(imp.data)), imp);
  const imp2 = await call('/api/operator/outreach', { body: { date: TIGHT, driver_id: soft.driver_id, action: 'answer', answer: 'YES', said: 'yes, 7-12' } });
  const av2 = sql(`SELECT response || '|' || COALESCE(soft_level,'') || '|' || requested_start || '|' || estimated_end || '|' || COALESCE(commit_offer_id,'') FROM driver_availability WHERE driver_id = ${lit(soft.driver_id)} AND delivery_date = ${lit(TIGHT)}`);
  ok('  and an imported "yes, 7-12" is the planner\u2019s YES with the hours he gave, and no accepted offer behind it', imp2.status === 200 && av2 === 'YES||07:00|12:00|', { s: imp2.status, av2 });
}
/* A bench, not a blast: with one soft yes in hand, at most one more soft ask is suggested. Any other
   bench driver can still be recorded, whatever the ask was. */
const vt2 = await view(TIGHT);
ok('a bench, not a blast: at most two asks are suggested', vt2.candidates.filter((c) => c.outreach_type === 'SOFT_ASK').length <= 2,
   vt2.candidates.map((c) => [c.first, c.status, c.outreach_type]));
const other = vt2.candidates.find((c) => c.driver_id !== soft.driver_id && c.driver_id !== will && c.driver_id !== colby &&
  (c.status === 'NOT_ASKED' || c.status === 'ASKED'));
if (other) {
  await bray.eval(`(function(){
    document.querySelector('[data-act="outreach-answer"][data-id="${other.driver_id}"][data-answer="NO"]').click(); return 1;})()`);
  ok('a NO moves him to the CAN\u2019T row, with a red NO label', await waitFor(bray, `(function(){var c=document.querySelector('[data-oc="${other.driver_id}"]');return !!c && c.getAttribute('data-group')==='CANNOT' && !!c.querySelector('.ans-label.ans-no');})()`, 20000));
  await bray.eval(`(function(){var c=document.querySelector('[data-oc="${other.driver_id}"]'); if(c){c.scrollIntoView({block:'start'}); window.scrollBy(0,-8);} return 1;})()`);
  await bray.screenshot('do1-driver-declined-390');
} else ok('a second soft candidate exists to decline', false);
bray.close();

console.log('\n== LYLE: staffing ready ==');
{
  const lyle = await launch('BRAY');   /* the asker: Bray (owner rule 2026-10-11; the variable keeps its old name) */
  await waitFor(lyle, `!document.getElementById('tabs').hidden`, 60000);
  await waitFor(lyle, `document.querySelectorAll('#needsBody .exc').length > 0`, 30000);
  await lyle.eval(`document.querySelectorAll('details').forEach(function(d){d.open=true;});1`);
  const card = await lyle.eval(`(function(){var c=Array.prototype.find.call(document.querySelectorAll('#needsBody .exc'),function(x){return /Staffing ready/.test(x.innerText);});
    if(!c)return null; c.scrollIntoView({block:'center'}); return c.innerText;})()`);
  ok('Bray: the tight day reads "Staffing ready", with Bray lining up a backup', card && /Staffing ready · \d+ confirmed/.test(card) && /line up a backup/.test(card), card);
  ok('  and no names to text', card && !/Lowell|Bowman|Sawyer/.test(card), card);
  await wait(300); await lyle.screenshot('do1-lyle-staffing-ready-390');
  lyle.close();
}

/* Leave nothing behind for later suites: their cards and their days. */
sql(`UPDATE orders SET order_status = 'CANCELED' WHERE customer_name LIKE '%Zzdo${stamp}'`);
sql(`UPDATE operator_obligations SET completed_at = ${lit(new Date().toISOString())}, completed_by = 'TEST_CLEANUP'
      WHERE completed_at IS NULL AND (entity_id IN (${lit(REQ)}, ${lit(TIGHT)}) OR entity_id LIKE ${lit(REQ + '|%')} OR entity_id LIKE ${lit(TIGHT + '|%')})`);

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
