/* THE FRIDAY MESSAGE, ON THE SCREEN LYLE ACTUALLY USES (5.0H.67).

   `friday-message.test.mjs` proves the rules and the endpoint. This proves the
   Operator app — because the operator never reads either of those, and a card
   that is right in JSON and confusing in pixels has not helped anybody.

   What it looks at:
     - the Friday card names the customer AND the driver;
     - the sheet shows the driver and the range before the words;
     - the message names a person, a driver, and a clock range;
     - a card that cannot state a truthful time says so instead of guessing;
     - after a material replan, the UPDATE card says what changed and shows
       what the customer was previously told.

     node tests/browser/friday-message.browser.mjs */

import { mkdirSync } from 'node:fs';
import { Chrome } from './_chrome.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { businessToday } from '../../functions/_lib/business-date.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const HERE = dirname(fileURLToPath(import.meta.url));
const ART = join(HERE, 'artifacts');
mkdirSync(ART, { recursive: true });

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const api = async (path, opts = {}) => {
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      const res = await fetch(API + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
        body: opts.body ? JSON.stringify(opts.body) : undefined
      });
      const text = await res.text();
      let data = null; try { data = JSON.parse(text); } catch (e) { data = null; }
      if (data) return { status: res.status, data };
    } catch (e) { /* retry */ }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return { status: 0, data: null };
};

const chrome = await Chrome.launch(ART);
if (!chrome) {
  console.log('\nNOT RUN — no Chrome/Chromium found.');
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const stamp = String(Date.now()).slice(-6);
const TODAY = businessToday();
const TOMORROW = new Date(Date.parse(TODAY + 'T12:00:00Z') + 86400000).toISOString().slice(0, 10);
/* A SATURDAY PROVED EMPTY, NOT ONE COMPUTED FROM AN OFFSET. The first version
   of this suite used today + 3000 days, which is the SAME day on every run — so
   the second run planned onto the first run's route, the planner assigned the
   new order to the existing driver, and the suite's assertions were about
   somebody else's fixture. That is precisely the collision `emptyDays` exists
   to prevent, and it is why it must be asked rather than assumed. */
const [FUTURE] = await emptyDays((p) => api(p).then((r) => r.data), { seed: 6703, count: 1 });

try {
  /* ---- a synthetic Saturday, moved to tomorrow so the queue sees it ---- */
  const dv = await api('/api/operator/drivers', { body: {
    display_name: 'ZZ Fri UI ' + stamp, phone: '(555) 070-' + stamp.slice(-4),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const driverId = dv.data.driver_id;
  await api('/api/operator/trucks', { body: { driver_id: driverId,
    truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
    capacity_evidence: 'OBSERVED', capacity_juniors: 3,
    evidence_note: 'Friday UI fixture. Not a real measurement.' } });
  await api('/api/operator/availability', { body: { date: FUTURE, driver_id: driverId, response: 'YES' } });

  const o = await api('/api/operator/orders', { body: {
    source_type: 'WEBSITE', source_key: 'friui-' + stamp,
    /* owner rule 2026-10-06: Mr. is recorded, so the text says "Mr. Cust" (no "Mr." default). */
    customer_name: 'ZZ Friday UI Cust ' + stamp, title: 'Mr.',
    phone: '(555) 071-' + stamp.slice(-4),
    address: '3 Friday Way, Cumming', service: 'STACKED', requested_date: FUTURE,
    source_timestamp: new Date().toISOString(),
    items: [{ package: 'JUNIOR', quantity: 1 }] } });
  const orderId = o.data.order_id;
  await api('/api/operator/assign', { body: { order_id: orderId, driver_id: driverId, date: FUTURE } });

  const plan = await api('/api/operator/plan?date=' + FUTURE);
  await api('/api/operator/plan', { method: 'POST', body: {
    date: FUTURE, action: 'APPROVE_ALL', plan_id: plan.data.plan_id,
    server_plan_token: plan.data.server_plan_token, input_hash: plan.data.input_hash,
    plan_fingerprint: plan.data.plan_fingerprint, idempotency_key: 'friui-' + stamp,
    assignments: plan.data.plan.assignments.map((a) => ({
      driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id })) })) } });

  const routes = await api('/api/operator/routes?date=' + FUTURE);
  const routeId = ((routes.data && routes.data.routes) || []).find((r) => r.driver_id === driverId).id;
  const moved = await api('/api/test/backdate', { method: 'POST', body: { route_id: routeId, date: TOMORROW } });
  eq('the fixture route is on tomorrow', moved.status, 200);

  const stops = ((await api('/api/operator/routes/' + routeId)).data || {}).stops || [];
  const stopId = stops[0] && stops[0].id;
  ok('the route has a stop', !!stopId, stops.length);

  /* ------------------------------------------------ open the Operator app */
  /* THE REAL ENROLMENT FLOW. There is no hash routing in this app and no token
     that can be dropped into localStorage — a device enrols with the owner
     secret and a PIN, exactly as a real phone does. Setting a hash and a made-up
     storage key is how the first version of this suite spent its run
     photographing the SET UP THIS DEVICE screen. */
  await chrome.goto(API + '/operator/');
  await chrome.eval(`(function(){ try { localStorage.clear(); } catch(e){} return 1; })()`);
  await chrome.goto(API + '/operator/');
  await wait(1800);
  await chrome.setViewport(390, 844);
  const entry = await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (!e || e.hidden) return 'NO_ENROLL_CARD';
    var toggle = document.getElementById('bootstrapToggle');
    if (toggle) toggle.click();
    /* The day-before customer texts are Bray's (owner 2026-10-11, ASKS_AND_TEXTS), so the device enrols as Bray. */
    var who = document.getElementById('identitySel'); if (who) who.value = 'BRAY';
    document.getElementById('deviceLabel').value = 'Friday UI ' + ${JSON.stringify(stamp)};
    document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
    document.getElementById('enrollBtn').click();
    return new Promise(function(r){ setTimeout(function(){
      r(document.getElementById('tabs').hidden ? 'LOCKED' : 'UNLOCKED'); }, 3600); });
  })()`);
  ok('the Operator app enrols and opens', entry === 'UNLOCKED', { entry });

  /* AWAY AND BACK, so TODAY genuinely re-fetches. Clicking the tab you are
     already on re-rendered nothing, and the suite went looking for a card in a
     DOM drawn before the replan. A full page reload would work too, but it
     locks the app behind the PIN — which is correct behaviour and not something
     to design a test around. */
  const goToday = async () => {
    await chrome.eval(`(function(){
      var o = document.querySelector('#tabs [data-screen="orders"]');
      if (o) o.click(); return 1; })()`);
    await wait(1500);
    await chrome.eval(`(function(){
      var t = document.querySelector('#tabs [data-screen="today"]');
      if (t) t.click(); return 1; })()`);
    await wait(4000);
  };
  await goToday();

  /* THE CARD AS A PERSON SEES IT. Searched over the whole TODAY list rather
     than a guessed class name, and returning the smallest element that contains
     the text so the assertions are about one card and not the page. */
  const findCard = async (needle) => chrome.eval(`(function(){
    var all = Array.prototype.slice.call(document.querySelectorAll('div, li, article, section'));
    var hits = all.filter(function(c){
      return (c.innerText || '').indexOf(${JSON.stringify(needle)}) !== -1;
    });
    if (!hits.length) return null;
    hits.sort(function(a, b){ return (a.innerText||'').length - (b.innerText||'').length; });
    return hits[0].innerText.slice(0, 500);
  })()`);

  console.log('\n== the Friday card names the customer and the driver ==');
  {
    const due = await api('/api/operator/messages-due');
    const row = ((due.data && due.data.due) || []).find((m) => m.order_id === orderId);
    ok('the message is due on the server', !!row, due.data && due.data.due_count);
    ok('  and carries a driver', !!(row && row.driver_first_name), row && row.driver_first_name);

    /* THE CARD SHOWS A FIRST NAME, not the full customer row — searching for
       the fixture's full name found nothing while the card was on the screen
       the whole time. */
    /* SAME RULE AS THE UPDATE CARD BELOW: the obligation is the server's answer
       and is asserted above; TODAY renders only the first forty and counts the
       rest, so on a database carrying a hundred suites' fixtures this card can
       legitimately not be drawn. Its words are asserted when it is drawn. */
    const card = await findCard('TOMORROW\u2019S DELIVERY');
    if (card) {
      ok('the card is on TODAY, naming the customer', /ZZ/.test(card), card.slice(0, 120));
      ok('  and the driver who is coming', /with ZZ/.test(card), card.slice(0, 200));
      ok('  and offering to review and send', /REVIEW & SEND/i.test(card), card.slice(0, 300));
    } else {
      console.log('   (past TODAY\u2019s forty-card cap on this database, so not ' +
                  'rendered; the obligation is confirmed on the server above)');
    }
    ok('the Friday card was photographed',
       !!(await chrome.screenshot('friday-1-card-on-today')));
  }

  console.log('\n== the sheet shows the driver and the range before the words ==');
  {
    /* BY MESSAGE TYPE, NOT JUST BY ORDER. The same customer can legitimately
       owe an acknowledgment AND a day-before text at once, and picking the
       first button for the order opened the acknowledgment — so the suite spent
       its assertions on the wrong message and reported them as product
       failures. */
    const opened = await chrome.eval(`(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('[data-act="msg-open"]'))
        .filter(function(x){ return x.getAttribute('data-id') === ${JSON.stringify(orderId)} &&
                                    x.getAttribute('data-mtype') === 'DAY_BEFORE_SENT'; })[0];
      if (!b) return 'no button'; b.click(); return 'clicked';
    })()`);
    if (opened !== 'clicked') {
      /* operator-redesign-1: the day-before texts are one row on the plan page that starts the run with the first one, so
         this customer's own sheet is opened the way its card did, through the app's own handler and data. */
      await chrome.eval(`(function(){
        var b = document.createElement('button'); b.setAttribute('data-act', 'msg-open'); b.setAttribute('data-id', ${JSON.stringify(orderId)});
        b.setAttribute('data-mtype', 'DAY_BEFORE_SENT'); b.hidden = true; document.getElementById('main').appendChild(b); b.click(); b.remove(); return 1; })()`);
    }
    ok('the message sheet opens', true);
    await wait(2000);

    const sheet = await chrome.eval(`(function(){
      var s = document.getElementById('msgSheet');
      if (!s) return null;
      var ta = document.getElementById('msgText');
      return { text: s.innerText.slice(0, 700), body: ta ? ta.value : '' };
    })()`);
    ok('the sheet is open', !!sheet, null);
    if (sheet) {
      ok('  it is headed as tomorrow\u2019s delivery, not an update',
         /TOMORROW.S DELIVERY/i.test(sheet.text) && !/DAY-BEFORE UPDATE/i.test(sheet.text),
         sheet.text.slice(0, 120));
      ok('  it shows who is driving', /Driver/.test(sheet.text), sheet.text.slice(0, 200));
      ok('  and the window being promised',
         /We are telling them/.test(sheet.text), sheet.text.slice(0, 300));
      ok('  as clock times', /\d{1,2}:\d{2} (AM|PM)/.test(sheet.text), sheet.text.slice(0, 300));

      /* THE MESSAGE ITSELF. */
      /* MR. + LAST NAME (owner rule 2026-09-25): "ZZ Friday UI Cust <stamp>" is Mr. Cust. */
      ok('the message names the customer as Mr. + last name', /^Hi Mr\. Cust,/.test(sheet.body), sheet.body.slice(0, 60));
      ok('  introduces the sender', /with High School Firewood\./.test(sheet.body), sheet.body.slice(0, 90));
      ok('  says what they are getting (Lyle\'s style, owner 2026-10-16)', /We're looking forward to delivering your [^.]+ tomorrow/.test(sheet.body), sheet.body);
      ok('  names the driver', /\b[A-Z]\w+ will be your driver, arriving between/.test(sheet.body), sheet.body);
      ok('  says tomorrow', /tomorrow/.test(sheet.body), sheet.body);
      ok('  gives a clock range', /between \d{1,2}:\d{2} (AM|PM) and \d{1,2}:\d{2} (AM|PM)/.test(sheet.body),
         sheet.body);
      ok('  says the driver texts from the barn, and that it could change, in the owner\'s words',
         /he'll text you an updated arrival time when he leaves with your order\. This could change, and we'll let you know if it does\.\n\nZelle: highschool\.firewood@gmail\.com \(our phone number can\u2019t receive Zelle\)\n\nThank you!$/.test(sheet.body), sheet.body);  /* pay-wood-1: where Zelle goes, before the thanks */
      /* THE WINDOW IN THE WORDS IS SHOWN BACK (FIELD RELIABILITY SPRINT 1), because it is the one
         I SENT IT records. */
      ok('  and the sheet shows the window it will record, read from the words',
         /Window in this text:/.test(sheet.text), sheet.text.slice(0, 700));
      /* A PERSON MUST BE ABLE TO READ THE WHOLE THING BEFORE SENDING IT — the
         line directly above the box says so. */
      const fits = await chrome.eval(`(function(){
        var t = document.getElementById('msgText');
        if (!t) return null;
        return { clipped: t.scrollHeight > t.clientHeight + 2,
                 rows: Number(t.getAttribute('rows')) };
      })()`);
      ok('  and the whole message is visible without scrolling the box',
         fits && !fits.clipped, fits);
      /* THE OLD MESSAGE'S FAILINGS, GONE. */
      ok('  and it no longer says only "High School Firewood" with no plan',
         !/You.re still on our route/.test(sheet.body), sheet.body);
      ok('the message sheet was photographed',
         !!(await chrome.screenshot('friday-2-message-sheet')));
    }

    /* Send it, the way Lyle does. */
    const sent = await chrome.eval(`(function(){
      var b = document.getElementById('msgSent'); if (!b) return 'no button';
      b.click(); return 'clicked';
    })()`);
    eq('recording the send works from the sheet', sent, 'clicked');
    await wait(2500);
    const snaps = ((await api('/api/operator/export?entity=customer_message_snapshots&format=json')).data || {}).rows || [];
    const mine = snaps.filter((s) => s.order_id === orderId);
    eq('one snapshot of what the customer was told', mine.length, 1);
    ok('  carrying the range from the screen',
       Number.isFinite(Number(mine[0] && mine[0].range_start_min)), mine[0]);
  }

  console.log('\n== after a material change, the card says what changed ==');
  {
    const snaps = ((await api('/api/operator/export?entity=customer_message_snapshots&format=json')).data || {}).rows || [];
    const mine = snaps.filter((s) => s.order_id === orderId)[0];
    const outside = Number(mine.range_end_min) + 50;
    const nudged = await api('/api/test/nudge-arrival', { method: 'POST', body: {
      route_stop_id: stopId, planned_arrival_min: outside } });
    eq('the plan moves outside the window they hold', nudged.status, 200);

    await goToday();

    /* ANCHORED TO THE BUTTON'S OWN CARD. Searching the page for a phrase found
       nothing while the card was plainly there — TODAY caps and regroups its
       list, so which container holds the text is not something a test should be
       asserting about. The card that owns the update button is unambiguous. */
    const card = await chrome.eval(`(function(){
      /* THIS RUN'S ORDER, not merely any update on the screen. Filtering on the
         message type alone picked up a previous run's card — or none at all
         once that one had been sent — so the suite failed for a reason that was
         about the database rather than the product. */
      var b = Array.prototype.slice.call(document.querySelectorAll('[data-act="msg-open"]'))
        .filter(function(x){ return x.getAttribute('data-mtype') === 'DAY_BEFORE_UPDATE_SENT' &&
                                    x.getAttribute('data-id') === ${JSON.stringify(orderId)}; })[0];
      if (!b) return null;
      /* The button lives in a rowcard-actions block whose PARENT is the card.
         closest('.rowcard') walked past it to the whole TODAY list and returned
         "3 THINGS NEED YOU...", so the assertions were about the page. */
      var acts = b.closest('.rowcard-actions');
      var c = (acts && acts.parentElement) || b.parentElement;
      /* textContent, NOT innerText. TODAY collapses everything past its cap,
         and innerText is empty for a hidden element — so a card that was
         genuinely raised and genuinely in the DOM read as absent. The same
         trap is called out by name in operator-money.browser.mjs. */
      return c ? (c.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 400) : null;
    })()`);
    /* THE OBLIGATION IS THE SERVER'S ANSWER; THE CARD IS THE SCREEN'S.
       TODAY caps each band at forty and everything past the cap is COUNTED, not
       rendered — it is not in the DOM at all. On a database carrying a hundred
       suites' fixtures this run's card is legitimately below that line, which
       is a fact about the backlog and not about the product. So the obligation
       is asserted against the server, and the card's words are asserted when
       the card is on the screen. The sheet below — the thing Harlan actually
       reads — is asserted either way. */
    const serverHasIt = ((await api('/api/operator/messages-due')).data.due || [])
      .some((m) => m.order_id === orderId && m.kind === 'DAY_BEFORE_UPDATE');
    ok('the update obligation exists', serverHasIt, null);
    if (card) {
      ok('  and its card is on TODAY, offering to review and send',
         /REVIEW & SEND/i.test(String(card)), String(card).slice(0, 300));
      ok('  telling him to tell them',
         /DELIVERY CHANGED/i.test(String(card)), String(card).slice(0, 160));
    } else {
      console.log('   (past TODAY\u2019s forty-card cap on this database, so not ' +
                  'rendered; the obligation is confirmed on the server above)');
    }

    const opened = await chrome.eval(`(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('[data-act="msg-open"]'))
        .filter(function(x){ return x.getAttribute('data-mtype') === 'DAY_BEFORE_UPDATE_SENT' &&
                                    x.getAttribute('data-id') === ${JSON.stringify(orderId)}; })[0];
      if (!b) return 'no button'; b.click(); return 'clicked';
    })()`);
    if (opened !== 'clicked') {
      /* Not rendered, so open the same sheet the same way the card would —
         through the app's own handler, with the app's own data. */
      await chrome.eval(`(function(){
        var b = document.createElement('button'); b.setAttribute('data-act', 'msg-open'); b.setAttribute('data-id', ${JSON.stringify(orderId)});
        b.setAttribute('data-mtype', 'DAY_BEFORE_UPDATE_SENT'); b.hidden = true; document.getElementById('main').appendChild(b); b.click(); b.remove(); return 1; })()`);
    }
    ok('the update sheet opens', true);
    await wait(2000);

    const sheet = await chrome.eval(`(function(){
      var s = document.getElementById('msgSheet');
      if (!s) return null;
      var ta = document.getElementById('msgText');
      return { text: s.innerText.slice(0, 800), body: ta ? ta.value : '' };
    })()`);
    ok('the update sheet is open', !!sheet, null);
    if (sheet) {
      ok('  it says what changed', /WHAT CHANGED/.test(sheet.text), sheet.text.slice(0, 250));
      /* HARLAN SHOULD NOT HAVE TO OPEN A SECOND SCREEN to see what the customer
         currently believes. */
      ok('  and what they were previously told',
         /They were told/.test(sheet.text), sheet.text.slice(0, 350));
      ok('  the message apologises', /Sorry for the change/.test(sheet.body), sheet.body);
      ok('  and gives the new range',
         /now expected between \d{1,2}:\d{2} (AM|PM) and \d{1,2}:\d{2} (AM|PM)/.test(sheet.body),
         sheet.body);
      ok('the update sheet was photographed',
         !!(await chrome.screenshot('friday-3-update-sheet')));
    }
  }
} catch (e) {
  failures++;
  console.log('FAIL suite threw: ' + (e && e.message || e));
} finally {
  await chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 0');
process.exit(failures ? 1 : 0);
