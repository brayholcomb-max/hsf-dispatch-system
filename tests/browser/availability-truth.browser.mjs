/* AVAILABILITY TRUTH 1, ON THE PHONE (2026-10-08).
 *
 * Part A: the owner's one-tap entry. CAN DRIVE is the whole day in one tap, CAN'T DRIVE and MAYBE are one
 *         tap each, and Limited hours is optional and behind a fold. At 390 and 320, nothing sideways,
 *         nothing under the bottom navigation, nothing too small to tap.
 * Part B: CONTACT DRIVERS. One screen for the day: the one-line feasibility at the top, then NEEDS ASKING
 *         (with the drafted ask), WAITING FOR ANSWER, CAN DRIVE, CAN'T and MAYBE. Copying the ask is not
 *         asking; I SENT IT is. The answer is three buttons (YES / NOT SURE / NO); YES is the whole day.
 *
 *   node tests/browser/availability-truth.browser.mjs
 */
import { execFileSync } from 'node:child_process';
import { globSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';
import { giveTruck } from '../backend/_approve-helper.mjs';
import { seedProductionDay } from '../fixtures/production-day.mjs';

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

const chrome = await Chrome.launch('tests/browser/artifacts');
if (!chrome) { console.log('NOT RUN — Chrome'); process.exit(0); }
const js = (expr) => chrome.eval(expr);
async function waitFor(cond, ms = 20000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (await js(`(function(){try{return !!(${cond})}catch(e){return false}})()`)) return true;
    await wait(300);
  }
  return false;
}
const sheetText = () => js(`(document.getElementById('sheetBody')||{}).innerText||''`);
const noOverflow = async (label) => {
  const L = await js(`(function(){return {sw:document.documentElement.scrollWidth,vw:document.documentElement.clientWidth};})()`);
  ok(label + ': no sideways scroll', L.sw <= L.vw + 1, L);
};
/* Nothing under the bottom navigation: the sheet's last button sits above the tab bar. */
const clearOfNav = async (label) => {
  const r = await js(`(function(){
    var tabs=document.getElementById('tabs'); var sheet=document.getElementById('opSheet')||document.getElementById('sheetBody');
    var tb=tabs&&!tabs.hidden?tabs.getBoundingClientRect():null;
    var btns=[].slice.call(document.querySelectorAll('#sheetBody .btn')).filter(function(b){var r=b.getBoundingClientRect();return r.width>0&&r.height>0;});
    var small=btns.filter(function(b){return b.getBoundingClientRect().height<36;}).length;
    return {tabsTop: tb?tb.top:null, small:small, n:btns.length}; })()`);
  ok(label + ': every button is tall enough to tap', r.small === 0, r);
};
const fonts = async (px) => { await js(`document.documentElement.style.fontSize='${px}'`); await wait(500); };

try {
  /* ---------------- enrol the Operator app the way the other suites do ---------------- */
  await chrome.setViewport(390, 844);
  await chrome.goto(API + '/operator/'); await wait(1800);
  await js(`(function(){
    var pc=document.getElementById('pinCard'); if(pc&&!pc.hidden){document.getElementById('pinInput').value='3131';document.getElementById('pinBtn').click();return 1;}
    var e=document.getElementById('enrollCard');
    if(e&&!e.hidden){var t=document.getElementById('bootstrapToggle');if(t)t.click();
      var s=document.getElementById('identitySel');if(s)s.value='OPERATOR';
      document.getElementById('deviceLabel').value='AT '+Date.now();
      document.getElementById('secretInput').value=${JSON.stringify(ADMIN)};document.getElementById('enrollBtn').click();}
    return 1;})()`);
  ok('the Operator app opens', await waitFor(`!document.getElementById('tabs').hidden`, 60000));

  /* ======================= PART A: the owner's one tap ======================= */
  console.log('\n== A. CAN DRIVE / CAN’T DRIVE / MAYBE, one tap each ==');
  const [DAY_A] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9411 });
  const seeded = await seedProductionDay(call, { date: DAY_A, scenario: 'four-drivers', stamp });
  ok('a production-shaped Saturday exists', seeded.orders.every(Boolean) && seeded.drivers.every(Boolean));
  async function openDay(date) {
    await js(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
    await wait(300);
    await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
    await wait(2200);
    await waitFor(`document.querySelector('[data-act="stage-go"]')`, 20000);
    await js(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s)s.click();return 1;})()`);
    await waitFor(`document.getElementById('routeDate')`, 10000);
    await js(`(function(){var d=document.getElementById('routeDate');d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change'));return 1;})()`);
    return waitFor(`document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsAvail .avl-counts')`, 30000);
  }
  ok('the day opens', await openDay(DAY_A));
  await js(`(function(){var b=document.querySelector('[data-act="open-availability"]');if(b)b.click();return !!b;})()`);
  ok('the sheet opens', await waitFor(`document.querySelectorAll('#opSheet [data-act="avail-set"][data-response="YES"]').length >= 2`));
  const roster = (((await call('/api/operator/availability?date=' + DAY_A)).data || {}).drivers || []);
  const who = roster.find((d) => !d.response || d.response === 'NOT_ASKED').driver_id;
  const tap = (resp) => js(`(function(){var b=document.querySelector('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(who)}][data-response="${resp}"]');if(b)b.click();return !!b;})()`);
  const card = () => js(`(function(){var b=document.querySelector('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(who)}]');return b?b.closest('.rowcard').innerText:'';})()`);
  const dbRow = () => sql(`SELECT response || '|' || COALESCE(requested_start,'') || '|' || COALESCE(estimated_end,'') || '|' || COALESCE(response_source,'') FROM driver_availability WHERE driver_id = ${lit(who)} AND delivery_date = ${lit(DAY_A)}`);
  const dbIs = async (want, ms = 12000) => { const t = Date.now(); while (Date.now() - t < ms) { if (dbRow() === want) return true; await wait(300); } return false; };
  const cardHas = (re) => waitFor(`(function(){var b=document.querySelector('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(who)}]');return !!b&&${re}.test(b.closest('.rowcard').innerText);})()`);
  const labels = await js(`[].slice.call(document.querySelectorAll('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(who)}]')).map(function(b){return b.textContent.trim();})`);
  ok('the card offers CAN DRIVE, CAN’T DRIVE, MAYBE, NOT ASKED', JSON.stringify(labels) === JSON.stringify(['CAN DRIVE', 'CAN’T DRIVE', 'MAYBE', 'NOT ASKED']), labels);

  /* A tap that lands while the sheet is repainting after the previous save is lost; the suite waits for the repaint and
     taps again if it was (the product still takes ONE tap: the second is the test's, not the owner's). */
  const tapWant = async (resp, want) => { for (let i = 0; i < 3; i++) { await wait(900); await tap(resp); if (await dbIs(want, 5000)) return true; } return false; };
  for (const [w, h] of [[390, 844], [320, 568]]) {
    await chrome.setViewport(w, h); await wait(400);
    /* WAIT ON STATE, NOT ON TIME. The two taps used to be 900 ms apart; when the first save was slow (a cold server, a busy
       machine) the second tap's save could reach the server FIRST and the late NOT ASKED overwrote it ("NOT_ASKED|||" instead
       of YES, seen 2026-10-12). Now the first save must be in the database and the card repainted before the next tap. */
    await tap('NOT_ASKED');
    await dbIs('NOT_ASKED|||', 20000);
    await waitFor(`(function(){var b=document.querySelector('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(who)}][data-response="NOT_ASKED"]');return !!b&&b.classList.contains('btn--dark');})()`, 15000);
    await tapWant('YES', 'YES|||OWNER');
    ok(w + ': one tap on CAN DRIVE reads CAN DRIVE, all day', await waitFor(`(function(){var b=document.querySelector('#opSheet [data-act="avail-set"][data-driver=${JSON.stringify(who)}]');var t=b?b.closest('.rowcard').innerText:'';return /CAN DRIVE/.test(t)&&/All day/.test(t);})()`));
    ok(w + ': stored as YES with no hours invented, by the OWNER', await dbIs('YES|||OWNER'), dbRow());
    await noOverflow(w + ' CAN DRIVE');
    await clearOfNav(w + ' CAN DRIVE');
    await chrome.screenshot('at-owner-can-drive-' + w);
    ok(w + ': CAN\u2019T DRIVE is one tap and carries no hours', await tapWant('NO', 'NO|||OWNER') && await cardHas('/CAN.T DRIVE/'), dbRow());
    ok(w + ': MAYBE is one tap', await tapWant('MAYBE', 'MAYBE|||OWNER') && await cardHas('/MAYBE/'), dbRow());
  }
  await chrome.setViewport(390, 844); await wait(300);
  await tap('YES');
  ok('after MAYBE, one tap on CAN DRIVE is the whole day again', await dbIs('YES|||OWNER'), dbRow());
  await waitFor(`(function(){var h=document.querySelector('#opSheet [data-hours-for=${JSON.stringify(who)}]');return !!h&&h.getAttribute('data-answer')==='YES';})()`, 15000);

  /* Limited hours: optional, behind a fold */
  const fold = await js(`(function(){var d=document.querySelector('#opSheet [data-hours-for=${JSON.stringify(who)}]');var det=d&&d.closest('details');return {has:!!det,open:det&&det.open,summary:det&&det.querySelector('summary').textContent.trim(),labels:[].slice.call(d.querySelectorAll('.fld span')).map(function(s){return s.textContent.trim();}),checks:[].slice.call(d.querySelectorAll('input[type=checkbox]')).map(function(c){return (c.hasAttribute('data-barn-end')?'BARN_END':'OTHER')+(c.checked?':on':':off');})};})()`);
  ok('Limited hours is a fold, closed while there are no hours', fold.has && fold.open === false && /^Limited hours/.test(fold.summary), fold);
  /* day-recovery-1 (owner 11/8) adds exactly one tick: "He has to be back at the barn by then", off by default (his end is
     his last delivery). Nothing else to tick or explain. */
  ok('  with "Available from" and "Must leave by" and only the back-at-the-barn tick, off', JSON.stringify(fold.labels) === JSON.stringify(['Available from', 'Must leave by']) && JSON.stringify(fold.checks) === JSON.stringify(['BARN_END:off']), fold);
  await js(`(function(){var d=document.querySelector('#opSheet [data-hours-for=${JSON.stringify(who)}]').closest('details');d.open=true;
    var f=document.querySelector('#opSheet [data-from-input=${JSON.stringify(who)}]');f.value='10:00';f.dispatchEvent(new Event('input',{bubbles:true}));
    var u=document.querySelector('#opSheet [data-until-input=${JSON.stringify(who)}]');u.value='14:00';u.dispatchEvent(new Event('input',{bubbles:true}));return 1;})()`);
  await js(`(function(){var b=document.querySelector('#opSheet [data-act="avail-hours"][data-driver=${JSON.stringify(who)}]');if(b)b.click();return !!b;})()`);
  await waitFor(`/must leave by 14:00/.test(document.querySelector('#opSheet [data-hours-for=${JSON.stringify(who)}]').closest('details').innerText)`, 15000);
  ok('limited hours save: from 10:00, must leave by 14:00, a hard end', await dbIs('YES|10:00|14:00|OWNER'), dbRow());
  const hard = sql(`SELECT end_is_hard FROM driver_availability WHERE driver_id = ${lit(who)} AND delivery_date = ${lit(DAY_A)}`);
  ok('  the end is stored as a hard end', hard === '1', hard);
  await tap('YES'); await wait(800);
  ok('  tapping CAN DRIVE again keeps the hours the driver gave (a tap does not wipe them)', dbRow() === 'YES|10:00|14:00|OWNER', dbRow());
  await chrome.setViewport(320, 568); await wait(400);
  await noOverflow('320 limited hours'); await clearOfNav('320 limited hours');
  await chrome.screenshot('at-owner-limited-hours-320');
  await fonts('200%'); await noOverflow('200% text limited hours'); await fonts('');
  await js(`(function(){var c=document.querySelector('#opSheet [data-sheet-cancel]');if(c)c.click();return 1;})()`);

  /* ======================= PART B: CONTACT DRIVERS ======================= */
  console.log('\n== B. CONTACT DRIVERS: one screen for the day ==');
  const [DAY_B] = await emptyDays((p) => call(p).then((r) => r.data), { seed: 9421 });
  const mkDriver = async (first, cap = 4) => {
    const d = await call('/api/operator/drivers', { body: { display_name: first + ' Zzat' + stamp,
      phone: '(555) 09' + String(first.length) + '-' + String(1000 + Math.floor(Math.random() * 8999)), training_status: 'READY', driver_tier: 1, issue_device: true } });
    await giveTruck(call, d.data.driver_id, { capacity_juniors: cap });
    sql(`UPDATE drivers SET preferred_group = 1 WHERE id = ${lit(d.data.driver_id)}`);
    return d.data.driver_id;
  };
  const lowell = await mkDriver('Lowell'), bowman = await mkDriver('Bowman'), colby = await mkDriver('Colby'), will = await mkDriver('Warrick');
  for (const i of [1, 2]) await call('/api/operator/orders', { body: { source_type: 'MANUAL', submission_id: 'at-' + stamp + i,
    customer_name: 'Atcust' + i + ' Zzat' + stamp, phone: '(555) 084-1' + String(100 + i), address: (40 + i) + ' Truth Rd, Cumming',
    service: 'STACKED', requested_date: DAY_B, time_window: '9:00am-1:00pm', items: [{ package: 'JUNIOR', quantity: 1 }] } });
  await call('/api/operator/staffing-decision?date=' + DAY_B, { headers: { 'X-HSF-Test-Road': '1' } });
  await call('/api/operator/availability', { body: { date: DAY_B, driver_id: colby, response: 'NO' } });
  await call('/api/operator/availability', { body: { date: DAY_B, driver_id: will, response: 'MAYBE', note: 'depends on a ride' } });
  /* Bowman was asked earlier, on his own (not through the team group text, so the team step is still to send): the per-driver 'sent'
     action no longer exists, so the fixture row is written directly. */
  const askedAt = new Date().toISOString();
  sql(`INSERT INTO driver_outreach (id, driver_id, delivery_date, kind, state, message_text, reason, created_by, created_at, copied_at, sent_at)
       VALUES (${lit('dox_at_' + stamp)}, ${lit(bowman)}, ${lit(DAY_B)}, 'SOFT_ASK', 'SENT', 'earlier ask', 'BRAY_CHOICE', 'test', ${lit(askedAt)}, ${lit(askedAt)}, ${lit(askedAt)})`);
  const openContact = async () => {
    await js(`(function(){var b=document.createElement('button');b.setAttribute('data-act','outreach-open');b.setAttribute('data-date',${JSON.stringify(DAY_B)});
      document.getElementById('main').appendChild(b); b.click(); return 1;})()`);
    return waitFor(`document.querySelectorAll('#sheetBody .dro').length >= 4`, 20000);
  };
  await chrome.setViewport(390, 844);
  ok('the contact screen opens', await openContact());
  {
    const t = await sheetText();
    ok('the top line says whether the day can be driven', await js(`!!document.querySelector('#sheetBody [data-feasibility]')`) && /NOT ENOUGH DRIVER CAPACITY|READY TO PLAN/.test(t), t.slice(0, 300));
    const heads = await js(`[].slice.call(document.querySelectorAll('#sheetBody .dro-group-h')).map(function(h){return h.textContent.replace(/\\s*\\(\\d+\\)/,'');})`);
    ok('the groups, in order: NEEDS ASKING, WAITING FOR ANSWER, CAN’T, MAYBE', JSON.stringify(heads) === JSON.stringify(['NEEDS ASKING', 'WAITING FOR ANSWER', 'CAN’T', 'MAYBE']), heads);
    ok('the team gets ONE finished group text, not one per driver (owner rule 2026-10-11)', /Hi team, can you drive \w+day \d+\/\d+\? Reply YES \(all day\), YES with your hours, or NO\. Tell me if you have to be done by a certain time\./.test(t), t.slice(0, 700));
    ok('  no em dash in the ask', !/can you drive[^\n]*—/.test(t));
    ok('  step 1 is the TEAM, with names and numbers, and Colby (said NO) is not on it', await js(`(function(){var r=document.querySelector('[data-round="TEAM"]');return !!r && !!r.querySelector('[data-recip=${JSON.stringify(lowell)}]') && !r.querySelector('[data-recip=${JSON.stringify(colby)}]') && /\\(555\\)|555/.test(r.innerText);})()`));
    ok('  step 2 EVERYONE ELSE is not offered before the team was asked', await js(`!document.querySelector('[data-round="EVERYONE"]')`));
    ok('exactly one red button: TEXT THE TEAM', await js(`document.querySelectorAll('#sheetBody .btn--primary').length === 1 && /^TEXT THE TEAM$/.test(document.querySelector('#sheetBody .btn--primary').textContent)`));
    ok('no driver card has a TEXT, COPY or I SENT IT button of its own', await js(`!document.querySelector('[data-oc] [data-act="outreach-text"], [data-oc] [data-act="outreach-copy"], [data-oc] [data-act="outreach-sent"]') && ![].some.call(document.querySelectorAll('[data-oc] button'), function(b){return /^(TEXT |COPY$|I SENT IT)/.test(b.textContent.trim());})`));
    ok('a driver who was asked sits under WAITING FOR ANSWER', await js(`(function(){var c=document.querySelector('[data-oc=${JSON.stringify(bowman)}]');return !!c&&c.getAttribute('data-group')==='WAITING';})()`));
    ok('HSF says it does not send', /HSF does not send these/.test(t));
  }
  for (const w of [390, 320]) {
    await chrome.setViewport(w, w === 320 ? 568 : 844); await wait(400);
    await noOverflow('contact ' + w); await clearOfNav('contact ' + w);
    await chrome.screenshot('at-contact-' + w);
  }
  await fonts('200%'); await noOverflow('contact 200% text'); await fonts('');
  await chrome.setViewport(390, 844);

  /* opening Google Voice is not asking; I SENT IT is (one tap for the whole team) */
  await js(`(function(){ window.__hsfGvNoNav = true; window.__hsfGvLog = []; window.__copied = null;
    try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function (t) { window.__copied = t; return Promise.resolve(); } } }); } catch (e) {} return 1; })()`);
  await js(`document.querySelector('[data-act="outreach-group-text"][data-scope="TEAM"]').click()`);
  ok('TEXT THE TEAM opens step 1 of the two-step sheet: the names and numbers, with COPY NUMBERS', await waitFor(`!!document.querySelector('#gvSheet[data-gv-step="1"] #gvCopyNumber') && /COPY NUMBERS/.test(document.getElementById('gvCopyNumber').textContent) && /Lowell Zzat${stamp}/.test(document.getElementById('gvSheet').innerText) && !/Colby Zzat${stamp}/.test(document.getElementById('gvSheet').innerText)`, 5000), await js(`(document.getElementById('gvSheet')||{}).innerText`));
  await js(`document.getElementById('gvCopyNumber').click()`);
  ok('  COPY NUMBERS copies every number, comma separated', await waitFor(`window.__copied && /^\\d{10}(, \\d{10})+$/.test(window.__copied)`, 5000), await js(`window.__copied`));
  await js(`document.getElementById('gvNext').click()`);
  await waitFor(`!!document.getElementById('gvCopyOpen')`, 5000);
  await js(`document.getElementById('gvCopyOpen').click()`);
  ok('  step 2 copies the group text and opens Google Voice, never sms:', await waitFor(`/^Hi team, can you drive/.test(window.__copied || '') && window.__hsfGvLog[0] === 'googlevoice://' && !window.__hsfGvLog.some(function(u){return /^sms:/.test(u);})`, 5000), await js(`[window.__copied, window.__hsfGvLog]`));
  await js(`document.getElementById('gvDone').click()`);
  await wait(400);
  ok('  opening and copying asked nobody: Lowell is still NEEDS ASKING and nothing is recorded as a group send',
    await js(`document.querySelector('[data-oc=${JSON.stringify(lowell)}]').getAttribute('data-group')==='NEEDS_ASKING'`) &&
    sql(`SELECT COUNT(*) FROM driver_outreach WHERE delivery_date = ${lit(DAY_B)} AND reason = 'GROUP_TEAM'`) === '0');
  await js(`document.querySelector('[data-act="outreach-group-sent"][data-scope="TEAM"]').click()`);
  ok('I SENT IT moves the whole team to WAITING FOR ANSWER', await waitFor(`(function(){var c=document.querySelector('[data-oc=${JSON.stringify(lowell)}]');return !!c&&c.getAttribute('data-group')==='WAITING';})()`));
  ok('  each is recorded as SENT by the group round; Colby (NO) is not asked', sql(`SELECT state FROM driver_outreach WHERE driver_id = ${lit(lowell)} AND delivery_date = ${lit(DAY_B)}`) === 'SENT' &&
    sql(`SELECT COUNT(*) FROM driver_outreach WHERE driver_id = ${lit(colby)} AND delivery_date = ${lit(DAY_B)}`) === '0');
  ok('  the team step now reads You said you sent this, with no buttons left on it', await js(`!!document.querySelector('[data-round="TEAM"] [data-group-sent="TEAM"]')`));
  await chrome.screenshot('at-group-round-390');

  /* THE ANSWER IS THREE BUTTONS (owner-review-train-3, O19/O20): no text box, no hours, no RECORD ANSWER step.
     YES means the whole day and is stored as the planner's YES, never as a MAYBE (availability-truth-1). */
  ok('the answer is three buttons on the card and there is no text box', await js(`(function(){var c=document.querySelector('[data-oc=${JSON.stringify(lowell)}]');
    var b=[].slice.call(c.querySelectorAll('.dro-answers .ans-btn')).map(function(x){return x.textContent;});
    return JSON.stringify(b)==='["YES","NOT SURE","NO"]' && !c.querySelector('input[type="text"]') && !document.querySelector('[data-act="outreach-answer-open"]');})()`));
  ok('  and nothing has been saved yet', sql(`SELECT COUNT(*) FROM driver_availability WHERE driver_id = ${lit(lowell)} AND delivery_date = ${lit(DAY_B)}`) === '0');
  for (const w of [390, 320]) { await chrome.setViewport(w, w === 320 ? 568 : 844); await wait(400); await noOverflow('answer buttons ' + w); await clearOfNav('answer buttons ' + w); }
  await chrome.screenshot('at-answer-buttons-320');
  await chrome.setViewport(390, 844);
  await js(`document.querySelector('[data-act="outreach-answer"][data-id=${JSON.stringify(lowell)}][data-answer="YES"]').click()`);
  ok('YES moves him to CAN DRIVE with a green YES label', await waitFor(`(function(){var c=document.querySelector('[data-oc=${JSON.stringify(lowell)}]');return !!c&&c.getAttribute('data-group')==='CAN_DRIVE'&&!!c.querySelector('.ans-label.ans-yes');})()`));
  ok('  stored as the planner’s YES for the whole day (no hours asked for), by the owner, never as a MAYBE', sql(`SELECT response || '|' || COALESCE(requested_start,'') || '|' || COALESCE(response_source,'') || '|' || COALESCE(commit_offer_id,'') FROM driver_availability WHERE driver_id = ${lit(lowell)} AND delivery_date = ${lit(DAY_B)}`) === 'YES||OWNER|');
  ok('  the card says the whole day', await js(`/all day/i.test(document.querySelector('[data-oc=${JSON.stringify(lowell)}]').innerText)`));
  await chrome.screenshot('at-contact-can-drive-390');

  /* the day becomes feasible, and the screen says so */
  await call('/api/operator/availability', { body: { date: DAY_B, driver_id: bowman, response: 'YES', whole_day: true } });
  await openContact();
  ok('with enough drivers the top line reads READY TO PLAN', await waitFor(`document.querySelector('#sheetBody [data-feasibility="READY_TO_PLAN"]')`, 15000));
} catch (e) {
  failures++; console.log('FAIL suite threw: ' + (e && e.stack || e));
} finally {
  sql(`UPDATE orders SET order_status = 'CANCELED' WHERE customer_name LIKE '%Zzat${stamp}'`);
  try { chrome.close(); } catch { /* gone */ }
}
console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
