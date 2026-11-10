/* THE ORDER CONFIRMATION CARRIES THE FEE, AND A DRIVER CAN BE RENAMED, ON A PHONE (operator-release-b-3).
 *
 * Owner 2026-10-12: Lyle sends the confirmation text; for an order that needs a long-distance fee the confirmation itself tells the
 * customer the fee (so there is one text and one card, not two); for an address nobody could measure it asks the customer to
 * confirm the address. This opens the real Operator app and holds, at 390 and 320 wide:
 *
 *   1. LYLE'S TODAY      Orders to answer (operator-redesign-1, O3): the far order's page is its confirmation, saying it carries the
 *                        $20 fee, and there is NO separate "Text X the fee" card; the unmeasured address's page asks them to confirm
 *                        it; the local one is a plain confirmation
 *   2. THE SHEET         the finished text with the fee sentence and the total in the box, a note above it saying what sending it
 *                        records, I SENT THIS TEXT as the primary action; nothing sideways, the box and the button on screen
 *   3. SENDING IT        from its page (Text, "Did you send it?", I sent it) records the confirmation AND the fee as texted: the
 *                        card becomes "Waiting on <name> about the $20 fee"
 *   4. BRAY'S TODAY      none of these customers' confirmation or fee cards (the confirmation is Lyle's)
 *   5. RENAME            Drivers & trucks has EDIT NAME on a driver row; the sheet saves a new name under the same id; a name another
 *                        active driver has is refused in the sheet
 *
 *   API=http://127.0.0.1:8788 node tests/browser/confirmation-with-fee.browser.mjs */
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 700) : '')); } else { passes++; console.log('PASS ' + l); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

if ((await fetch(API + '/api/health').then((r) => r.status).catch(() => 0)) !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
{
  const root = join(HERE, '..', '..');
  const stale = ['index.html', 'operator.js', 'operator.css'].filter((f) => {
    try { return readFileSync(join(root, 'operator', f), 'utf8') !== readFileSync(join(root, 'deploy/operator', f), 'utf8'); }
    catch { return true; }
  });
  if (stale.length) { console.log('REFUSING TO RUN: deploy/operator is behind the source for ' + stale.join(', ')); process.exit(1); }
}

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, { method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + OP, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const [DAY] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 7611, count: 1 });
const mk = async (label, first, headers, items = [{ package: 'JUNIOR', quantity: 1 }]) => {
  const r = await api('/api/operator/orders', {
    headers,
    body: { source_type: 'MANUAL', source_key: 'cwf-' + label + stamp,
      customer_name: first + ' Zzconf' + label + stamp, phone: '(555) 019-' + String(stamp).slice(-4),
      address: '7 Invented Confirm Ridge ' + label + stamp + ', Dawsonville', service: 'STACKED',
      requested_date: DAY, source_timestamp: new Date().toISOString(), items } });
  return { id: r.data && r.data.order_id, first, label };
};
const FAR = await mk('Far', 'Thaddeus', { 'X-HSF-Test-Road-Minutes': '51', 'X-HSF-Test-Road-Miles': '28' });
const ADDR = await mk('Addr', 'Rosalind', {});                       // no road stated: the map is off, the drive is not measured
const NEAR = await mk('Near', 'Barnaby', { 'X-HSF-Test-Road-Minutes': '20', 'X-HSF-Test-Road-Miles': '12' });
ok('fixtures: three new orders', [FAR, ADDR, NEAR].every((o) => !!o.id));
const farRow = ((await api('/api/operator/distance')).data.orders || []).find((o) => o.order_id === FAR.id);
ok('fixture: the far order waits on a $20 fee and its confirmation is unsent', !!farRow && farRow.recommended_fee_cents === 2000 && farRow.confirmation_unsent === true, farRow && { f: farRow.recommended_fee_cents, c: farRow.confirmation_unsent });
/* Two roster people for the rename half. */
const drvA = (await api('/api/operator/drivers', { body: { display_name: 'ZZ Rename Alpha ' + stamp, phone: '(555) 018-' + String(stamp).slice(-4), training_status: 'READY', driver_tier: 1 } })).data;
const drvB = (await api('/api/operator/drivers', { body: { display_name: 'ZZ Rename Bravo ' + stamp, phone: '(555) 018-' + String(stamp + 1).slice(-4), training_status: 'READY', driver_tier: 1 } })).data;
ok('fixtures: two drivers', !!(drvA && drvA.driver_id && drvB && drvB.driver_id), [drvA, drvB]);

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
const js = (s) => chrome.eval(s);
const waitFor = async (fn, n = 40) => { for (let i = 0; i < n; i++) { const v = await fn(); if (v) return v; await wait(250); } return null; };
const enroll = async (who) => {
  await chrome.goto(API + '/operator/');
  await js(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  return js(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var t = document.getElementById('bootstrapToggle'); if (t) t.click();
    var s = document.getElementById('identitySel'); if (s) s.value = ${JSON.stringify(who)};
    document.getElementById('deviceLabel').value = 'ZZ Confirm ' + ${stamp};
    document.getElementById('secretInput').value = ${JSON.stringify(OP)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){ r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3200); });
  })()`);
};
const openTab = (s) => js(`(function(){ var t = document.querySelector('#tabs [data-screen="${s}"]'); if (t) t.click(); window.scrollTo(0,0); return 1; })()`);
/* The TODAY cards that mention a customer, as text. */
const cardsAbout = (name) => js(`(function(){
  document.querySelectorAll('#main details').forEach(function (x) { x.open = true; });
  return JSON.stringify(Array.prototype.filter.call(document.querySelectorAll('.exc'), function (e) { return e.textContent.indexOf(${JSON.stringify(name)}) !== -1; })
    .map(function (e) { return e.textContent.replace(/\\s+/g, ' '); }));
})()`).then(JSON.parse);
const todayHas = (name) => waitFor(async () => (await cardsAbout(name)).length ? true : null, 40);
/* operator-redesign-1 (owner 2026-10-18, O3): the confirmations are TODAY's "Orders to answer" path, one order per page. */
const answerPage = async (orderId) => {
  await waitFor(() => js(`!!document.querySelector('#todayBlocks [data-path="answer"]')`), 60);
  await js(`window.__hsfOpenPath('answer', ${JSON.stringify(orderId)}); 1`);
  const v = await waitFor(() => js(`(function(){ var p = document.querySelector('#todayRunPg .run[data-run="answer"][data-phase="item"]');
    if (!p || p.getAttribute('data-order') !== ${JSON.stringify(orderId)}) return null;
    var fee = p.querySelector('[data-ack-fee]'); var r = p.getBoundingClientRect();
    return JSON.stringify({ name: (p.querySelector('.run-name')||{}).textContent, fee: fee ? fee.getAttribute('data-ack-fee') : null, feeText: fee ? fee.textContent : '',
      text: (document.getElementById('runText')||{}).textContent || '', main: (p.querySelector('.btn-main')||{}).textContent || '',
      docW: document.documentElement.scrollWidth, W: window.innerWidth }); })()`), 40);
  return v ? JSON.parse(v) : null;
};
/* The confirmation's send sheet, as an alert (open=ack) or the day card opens it: through the app's own handler. */
const openAckSheet = (orderId) => js(`(function(){ var b = document.createElement('button'); b.setAttribute('data-act', 'msg-open');
  b.setAttribute('data-id', ${JSON.stringify(orderId)}); b.setAttribute('data-mtype', 'ACK_SENT'); b.hidden = true;
  document.getElementById('main').appendChild(b); b.click(); b.remove(); return 'OK'; })()`);
const sheetInfo = () => js(`(function(){
  var s = document.getElementById('msgSheet'); if (!s) return null;
  var ta = document.getElementById('msgText'), sent = document.getElementById('msgSent');
  var note = s.querySelector('[data-ack-fee]');
  var r = s.getBoundingClientRect(), tr = ta ? ta.getBoundingClientRect() : null, br = sent ? sent.getBoundingClientRect() : null;
  return JSON.stringify({ text: ta ? ta.value : null, note: note ? note.getAttribute('data-ack-fee') : null, noteText: note ? note.innerText : '',
    sentLabel: sent ? sent.innerText.trim() : null, sentPrimary: sent ? sent.classList.contains('btn--ok') || sent.classList.contains('btn--primary') : null,
    W: window.innerWidth, H: window.innerHeight, docW: document.documentElement.scrollWidth, sw: s.scrollWidth, cw: s.clientWidth,
    taRight: tr ? tr.right : null, taLeft: tr ? tr.left : null, taFull: ta ? ta.scrollHeight <= ta.clientHeight + 2 : null, sentLeft: br ? br.left : null, sentRight: br ? br.right : null });
})()`).then((v) => (v ? JSON.parse(v) : null));

try {
  await chrome.setViewport(390, 844);
  const entry = await enroll('OPERATOR');
  ok('Lyle enrols and the Operator app opens', entry === 'UNLOCKED', { entry });

  for (const cfg of [{ w: 390, h: 844 }, { w: 320, h: 568 }]) {
    const tag = cfg.w + 'x' + cfg.h;
    console.log('\n######## ' + tag + ' ########');
    await chrome.setViewport(cfg.w, cfg.h);
    await openTab('today');
    await wait(500);

    /* ------------------------------------------------------------ LYLE'S TODAY: Orders to answer, one per page */
    ok(tag + ' TODAY has the Orders to answer path', !!(await waitFor(() => js(`!!document.querySelector('#todayBlocks [data-path="answer"]')`), 60)));
    const farPg = await answerPage(FAR.id);
    ok(tag + ' the far order\u2019s page is its confirmation, and it says the text also tells them the $20 fee',
      !!farPg && farPg.fee === 'FEE' && /\$20 long-distance fee/.test(farPg.feeText) && /records the fee as texted/.test(farPg.feeText), farPg);
    ok(tag + '   the words on the page carry the fee sentence and the total', !!farPg && /\$20 long-distance delivery fee, and your total would be \$315/.test(farPg.text) && !/—/.test(farPg.text), farPg && farPg.text);
    ok(tag + '   ONE main button, Text Thaddeus', !!farPg && farPg.main === 'Text Thaddeus', farPg && farPg.main);
    ok(tag + '   inside the screen', !!farPg && farPg.docW <= farPg.W + 1, farPg);
    await chrome.screenshot('cwf-today-' + tag);
    const far = await cardsAbout('Thaddeus');
    ok(tag + ' no separate "Text Thaddeus the long-distance fee" card in Other things', !far.some((c) => /Text Thaddeus/i.test(c)), far);
    const addrPg = await answerPage(ADDR.id);
    ok(tag + ' the unmeasured address: its confirmation asks them to confirm the address', !!addrPg && addrPg.fee === 'ADDRESS', addrPg);
    const nearPg = await answerPage(NEAR.id);
    ok(tag + ' the local order: a plain confirmation, no fee, no address question', !!nearPg && nearPg.fee === null && !/long-distance/i.test(nearPg.text), nearPg);
    await js(`(function(){ var b = document.getElementById('backBtn'); if (b && !b.hidden) b.click(); return 1; })()`);

    /* ------------------------------------------------------------ THE SHEET */
    const opened = await openAckSheet(FAR.id);
    ok(tag + ' the confirmation\u2019s send sheet opens (as an alert or the day card opens it)', opened === 'OK', opened);
    const sh = await waitFor(sheetInfo, 40);
    /* fee-text-1 (OWNER/LYLE 2026-11-03): ONE text in Lyle's shape, in paragraphs: First the thanks and the day, Second
       the fee sentence and the total, then the day-before line (walkthrough finding 14), cash and the thanks. */
    ok(tag + ' the box holds the finished text with the day, the owner’s fee sentence and the total, then the day-before line',
      !!sh && /^Hi Thaddeus, this is Bray with High School Firewood\. First, I want to thank you so much for your order of a Junior! Your delivery is on [A-Z][a-z]+day, [A-Z][a-z]+ \d{1,2}\.\n\nSecond, your address is about a 51-minute drive from where we store your firewood in Ball Ground\. Delivery is free within 45 minutes, so delivery to you has a \$20 long-distance delivery fee, and your total would be \$315\. Does that work for you\? Just reply YES and we will get you on the schedule\.\n\nWe'll text you the day before with your driver and arrival window/.test(sh.text) && !/—/.test(sh.text), sh && sh.text);
    ok(tag + '   a note above it says this text also tells them the fee and that sending it records the fee',
      !!sh && sh.note === 'FEE' && /ALSO TELLS THEM THE LONG-DISTANCE FEE: \$20 \(total \$315\)/.test(sh.noteText) && /records the fee as texted/.test(sh.noteText), sh && sh.noteText);
    ok(tag + '   I SENT THIS TEXT is there', !!sh && sh.sentLabel === 'I SENT THIS TEXT', sh);
    ok(tag + '   the page does not scroll sideways; the box and the button are inside the screen', !!sh && sh.docW <= sh.W + 1 && sh.taLeft >= -1 && sh.taRight <= sh.W + 1 && sh.sentLeft >= -1 && sh.sentRight <= sh.W + 1, sh);
    await chrome.screenshot('cwf-sheet-' + tag);

    /* The plain confirmation's sheet, as the yardstick: the fee note and the longer text must add no overflow of their own. */
    await js(`document.getElementById('msgClose').click()`);
    await wait(300);
    await openAckSheet(NEAR.id);
    const plain = await waitFor(sheetInfo, 40);
    ok(tag + '   (the plain confirmation\u2019s sheet opens too, as the yardstick)', !!plain && plain.note === null, plain && plain.note);
    ok(tag + '   the fee sheet is no wider than the plain one, and the page itself never scrolls sideways',
      !!sh && !!plain && (sh.sw - sh.cw) <= (plain.sw - plain.cw) + 1 && sh.docW <= sh.W + 1, { fee: sh && [sh.sw, sh.cw], plain: plain && [plain.sw, plain.cw] });
    await js(`document.getElementById('msgClose').click()`);
    await wait(300);
  }

  /* ------------------------------------------------------------ THE FEE ALERT OPENS THE CONFIRMATION */
  console.log('\n######## the alert\u2019s address ########');
  await chrome.setViewport(390, 844);
  await openTab('today');
  await wait(500);
  {
    const fee = await waitFor(async () => {
      const feed = (((await api('/api/operator/events?limit=200')).data || {}).events) || [];
      return feed.find((e) => e.event_type === 'LONG_DISTANCE_FEE_DECISION' && e.subject_id === FAR.id && e.active) || null;
    }, 40);
    ok('the "What changed" feed holds the fee alert for his order, and its address is the CONFIRMATION (open=ack) while it is unsent',
      !!fee && String(fee.url).indexOf('open=ack&order=' + FAR.id) !== -1, fee && fee.url);
    /* The server builds the address; the app opens it. Whichever alert the feed holds for this order, an unsent confirmation means open=ack. */
    const url = '/operator/#to=today&open=ack&order=' + encodeURIComponent(FAR.id);
    await js(`(function(){ location.hash = ${JSON.stringify(url.slice(url.indexOf('#')))}; return 1; })()`);
    const sheetOpen = await waitFor(sheetInfo, 40);
    ok('the address of the fee alert (open=ack) opens the CONFIRMATION sheet for that order, with the fee in the box',
      !!sheetOpen && /\$20 long-distance delivery fee/.test(sheetOpen.text) && sheetOpen.note === 'FEE', sheetOpen && sheetOpen.text);
    await js(`document.getElementById('msgClose').click()`);
    await wait(300);
  }

  /* ------------------------------------------------------------ SENDING IT (once, at 390) */
  console.log('\n######## sending it ########');
  await chrome.setViewport(390, 844);
  await openTab('today');
  await wait(800);
  {
    /* From Orders to answer (O3, O4): Text Thaddeus opens the texting app; back, "Did you send it?"; I sent it. */
    const pg = await answerPage(FAR.id);
    ok('the far order\u2019s page opens again for the send', !!pg && pg.main === 'Text Thaddeus', pg);
    await js(`(function(){ window.__hsfGvNoNav = true; try { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: function () { return Promise.resolve(); } } }); } catch (e) {} return 1; })()`);
    await js(`document.querySelector('#todayRunPg [data-act="run-text"]').click(); 1`);
    await waitFor(() => js(`!!document.getElementById('gvNext')`), 20);
    await js(`document.getElementById('gvNext').click(); 1`);
    await waitFor(() => js(`!!document.getElementById('gvCopyOpen')`), 20);
    await js(`document.getElementById('gvCopyOpen').click(); 1`);
    await waitFor(() => js(`!!document.getElementById('gvDone')`), 20);
    await js(`document.getElementById('gvDone').click(); 1`);
    ok('  "Did you send it?"', !!(await waitFor(() => js(`!!document.querySelector('#todayRunPg .run[data-phase="ask"]')`), 20)));
    await js(`document.querySelector('#todayRunPg [data-act="run-sent"]').click(); 1`);
    const rec = await waitFor(async () => {
      const row = ((await api('/api/operator/distance')).data.orders || []).find((o) => o.order_id === FAR.id);
      return row && row.phase === 'WAITING' ? row : null;
    }, 40);
    ok('I sent it records the fee as texted: the order now waits on their answer, at $20', !!rec && rec.fee_quote && rec.fee_quote.quoted_fee_cents === 2000, rec && rec.fee_quote);
    const ackSent = (await api('/api/operator/orders/' + FAR.id + '/acknowledge', { body: { preview: true } })).data;
    ok('  and the order is confirmed (the confirmation is recorded as sent)', ackSent.already_acknowledged === true, ackSent && ackSent.already_acknowledged);
    await wait(1500);
    await openTab('today');
    await wait(800);
    const after = await waitFor(async () => { const c = await cardsAbout('Thaddeus'); return c.some((t) => /Waiting on Thaddeus about the \$20 fee/.test(t)) ? c : null; }, 40);
    ok('  TODAY now says "Waiting on Thaddeus about the $20 fee", and there is still ONE card for him', !!after && after.length === 1,
      { after, screen: await cardsAbout('Thaddeus'), server: (((await api('/api/operator/today')).data || {}).needs_you || []).filter((n) => /Thaddeus/.test(n.title || '')).map((n) => [n.type, n.title, n.folded_under || null]) });
    await chrome.screenshot('cwf-waiting-390');
  }

  /* ------------------------------------------------------------ BRAY'S TODAY */
  console.log('\n######## Bray ########');
  const bray = await enroll('BRAY');
  ok('Bray enrols on the same phone and the app opens', bray === 'UNLOCKED', { bray });
  await chrome.setViewport(390, 844);
  await openTab('today');
  await wait(2500);
  const bt = await js(`document.getElementById('main') ? (document.querySelectorAll('#main details').forEach(function (x) { x.open = true; }), document.getElementById('main').innerText) : ''`);
  ok('Bray’s TODAY has none of these customers (not the confirmations, not the fee), because the confirmation is Lyle’s',
    !/Thaddeus|Rosalind|Barnaby/.test(bt) && !/ACKNOWLEDGE ORDER/.test(bt), bt.slice(0, 500));
  await chrome.screenshot('cwf-bray-today');

  /* ------------------------------------------------------------ RENAME */
  console.log('\n######## rename ########');
  let current = 'ZZ Rename Alpha ' + stamp;                    // the name the roster should be holding when the sheet opens
  for (const cfg of [{ w: 390, h: 844 }, { w: 320, h: 568 }]) {
    const tag = cfg.w + 'x' + cfg.h;
    await chrome.setViewport(cfg.w, cfg.h);
    await js(`(function(){ var b = document.getElementById('moreBtn'); if (b) b.click(); return 1; })()`);
    ok(tag + ' MORE has Drivers & trucks', !!(await waitFor(() => js(`!!document.querySelector('[data-act="more-open"][data-id="drivers"]')`), 40)));
    await js(`document.querySelector('[data-act="more-open"][data-id="drivers"]').click()`);
    ok(tag + ' the roster is on screen with an EDIT NAME on the driver’s row', !!(await waitFor(() => js(`!!document.querySelector('#rosterBody [data-act="rename-driver"][data-id="${drvA.driver_id}"]')`), 60)));
    await js(`(function(){ var b = document.querySelector('#rosterBody [data-act="rename-driver"][data-id="${drvA.driver_id}"]'); b.scrollIntoView({ block: 'center' }); b.click(); })()`);
    const sheet = await waitFor(() => js(`(function(){ var s = document.querySelector('#opSheet .sheet'); var i = document.getElementById('rename_name'); if (!s || !i) return null;
      var r = s.getBoundingClientRect(); return JSON.stringify({ value: i.value, title: s.querySelector('h2').innerText, ok: (s.querySelector('[data-sheet-ok]') || {}).innerText, right: r.right, W: window.innerWidth, docW: document.documentElement.scrollWidth }); })()`), 40);
    const sh = sheet ? JSON.parse(sheet) : null;
    ok(tag + ' the sheet is "Edit name" with one Name field holding the current name', !!sh && /^edit name$/i.test(sh.title) && sh.value === current && sh.ok === 'SAVE NAME', sh);
    ok(tag + '   it fits the screen', !!sh && sh.right <= sh.W + 1 && sh.docW <= sh.W + 1, sh);
    await chrome.screenshot('cwf-rename-' + tag);
    const setName = (v) => js(`(function(){ var i = document.getElementById('rename_name'); var set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      set.call(i, ${JSON.stringify(v)}); i.dispatchEvent(new Event('input', { bubbles: true })); return 1; })()`);
    /* a name another active driver has is refused, inside the sheet */
    await setName('zz rename bravo ' + stamp);
    await js(`document.querySelector('#opSheet [data-sheet-ok]').click()`);
    const err = await waitFor(() => js(`(function(){ var e = document.querySelector('#opSheet [data-sheet-err]'); return e && !e.hidden && e.textContent ? e.textContent : null; })()`), 40);
    ok(tag + ' a name another active driver has is refused in the sheet, saying who has it', !!err && /already called ZZ Rename Bravo/.test(err), err);
    ok(tag + '   and nothing changed', ((await api('/api/operator/roster')).data.drivers.find((d) => d.id === drvA.driver_id) || {}).display_name === current);
    /* a good one saves, under the same id */
    const newName = 'ZZ Rename Alpha Prime ' + cfg.w + ' ' + stamp;
    await setName(newName);
    await js(`document.querySelector('#opSheet [data-sheet-ok]').click()`);
    const shown = await waitFor(() => js(`(function(){ var b = document.querySelector('[data-driver-name="${drvA.driver_id}"]'); return b && b.innerText === ${JSON.stringify(newName)} ? 1 : 0; })()`), 60);
    ok(tag + ' saving shows the new name on the roster row', !!shown);
    const row = (await api('/api/operator/roster')).data.drivers.find((d) => d.id === drvA.driver_id);
    current = newName;
    ok(tag + '   same id, new name, nothing else moved', !!row && row.display_name === newName && row.training_status === 'READY' && row.driver_tier === 1, row);
    await js(`(function(){ var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
    await openTab('today');
  }
} catch (e) {
  failures++;
  console.log('FAIL suite threw: ' + (e && e.stack || e));
} finally {
  await chrome.close();
}
console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
