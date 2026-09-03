/* Pass 5.0H.20 Part 14 — unknown truck capacity, through the REAL Operator app.

   THE PRODUCT STANDARD THIS PROVES. The system must never confuse

     WE DON'T KNOW YET

   with

     THIS CANNOT BE ASSIGNED.

   Until this pass an unmeasured truck made its driver disappear from the
   assignment sheet, made SUGGEST ASSIGNMENTS place nothing, and left a Saturday
   looking broken — on a roster where nobody has recorded a truck, which is
   production today. Harlan could not build the day at all.

   Now he can build the whole day first and repair the trucks afterwards. What
   this suite proves, by clicking the buttons a person clicks:

     A. unknown truck + manual assignment — it works, and says CAPACITY NOT YET
        VERIFIED with a repair beside it
     B. unknown truck + draft — no order disappears
     C. unknown truck + approval — APPROVE refuses, naming the driver and the
        missing input
     D. repair — entering the truck clears the blocker without rebuilding the day
     E. insufficient capacity — a known truck that is too small says so
     G. a driver drops out — SUGGEST REASSIGNMENT repairs only their work
     H. known trucks are preferred over unknown ones

   PRACTICE-SAFE FIXTURE DATA ONLY.

     npx wrangler pages dev --port 8788
     node tests/browser/operator-capacity.browser.mjs */

import { Chrome } from './_chrome.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0, skipped = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
const eq = (label, a, b) => ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b });

const api = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { Authorization: 'Bearer ' + (opts.token || ADMIN), 'Content-Type': 'application/json' },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
const tail = String(stamp).slice(-4);
const RUN_BLOCK = (((stamp % 100000) * 7919) % 4000);
const dateFor = (n) =>
  new Date(stamp + 86400000 * (4600 + n + 16 * RUN_BLOCK)).toISOString().slice(0, 10);

let phoneSeq = 0;
const phone = () => '(555) 1' + String(100 + (++phoneSeq)).slice(-2) + '-' + tail;

async function makeDriver(name, opts = {}) {
  const made = await api('/api/operator/drivers', { body: {
    display_name: name + ' ' + stamp, phone: phone(),
    training_status: 'READY', driver_tier: 1, issue_device: true } });
  const id = made.data.driver_id;
  if (opts.capacity !== null && opts.capacity !== undefined) {
    await api('/api/operator/trucks', { body: { driver_id: id,
      truck_type: 'PICKUP', truck_size: 'THREE_QUARTER', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: opts.capacity,
      evidence_note: 'Capacity UI fixture. Not a real measurement.' } });
  }
  if (opts.date) {
    await api('/api/operator/availability', { body: {
      date: opts.date, driver_id: id, response: opts.response || 'YES' } });
  }
  return { id, name };
}

async function makeOrder(date, label, items, extra = {}) {
  const r = await api('/api/operator/orders', { body: {
    source_type: 'MANUAL', source_key: 'uicap-' + stamp + '-' + label,
    customer_name: 'ZZ Cap ' + label + ' ' + stamp,
    phone: phone(), address: label + ' Cap Way, Cumming', service: 'STACKED',
    requested_date: date, source_timestamp: new Date().toISOString(),
    items, ...extra } });
  return r.data && r.data.order_id;
}

const chrome = await Chrome.launch('tests/browser/artifacts');
const artifacts = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function openOperator() {
  await chrome.goto(API + '/operator/');
  await wait(1800);
  const entered = await chrome.eval(`(function(){
    var pc = document.getElementById('pinCard');
    if (pc && !pc.hidden) {
      document.getElementById('pinInput').value = '3131';
      document.getElementById('pinBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('PIN'); }, 2200); });
    }
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) {
      var toggle = document.getElementById('bootstrapToggle');
      if (toggle) toggle.click();
      document.getElementById('deviceLabel').value = 'Cap Flow ' + Date.now();
      document.getElementById('newPin').value = '3131';
      document.getElementById('secretInput').value = ${JSON.stringify(ADMIN)};
      document.getElementById('enrollBtn').click();
      return new Promise(function(r){ setTimeout(function(){ r('ENROLLED'); }, 3200); });
    }
    return 'ALREADY_OPEN'; })()`);
  await wait(1200);
  return entered;
}

/* THE DAY IS REACHED FROM TODAY NOW (5.0H.36).

   ROUTES stopped being a tab, because a tab is a standing job. The delivery day
   is one card on TODAY, and its button opens the full day view — so that is the
   path this walks, rather than a selector that no longer exists. */
async function openDay(date) {
  const tab = await chrome.eval(`(function(){
    var s = document.querySelector('[data-act="stage-go"]');
    if (s) { s.click(); return 'OK'; }
    var home = document.querySelector('.tab[data-screen="today"]');
    if (!home) return 'NO_TAB';
    home.click(); return 'WENT_HOME'; })()`);
  if (tab === 'WENT_HOME') {
    await wait(2600);
    const second = await chrome.eval(`(function(){
      var s = document.querySelector('[data-act="stage-go"]');
      if (!s) return 'NO_STAGE_CARD';
      s.click(); return 'OK'; })()`);
    if (second !== 'OK') return second;
  } else if (tab !== 'OK') return tab;
  await wait(1800);
  const set = await chrome.eval(`(function(){
    var d = document.getElementById('routeDate');
    if (!d) return 'NO_DATE';
    d.value = ${JSON.stringify(date)};
    d.dispatchEvent(new Event('change'));
    return 'OK'; })()`);
  await wait(4500);
  return set;
}

try {
  const entered = await openOperator();
  ok('the Operator app opens', ['PIN', 'ENROLLED', 'ALREADY_OPEN'].includes(entered),
    { entered });

  /* ======================================================================
     A + B — UNKNOWN TRUCK, MANUAL ASSIGNMENT, NOTHING DISAPPEARS
     ====================================================================== */
  console.log('\n== A/B: an unmeasured truck does not stop Harlan building the day ==');
  const dateA = dateFor(1);
  let unknownDriver = null;
  {
    unknownDriver = await makeDriver('ZZ Cap Unknown', { capacity: null, date: dateA });
    for (const l of ['A1', 'A2', 'A3']) {
      await makeOrder(dateA, l, [{ package: 'JUNIOR', quantity: 1 }]);
    }
    eq('the day opens', await openDay(dateA), 'OK');

    const before = JSON.parse(await chrome.eval(`(function(){
      return JSON.stringify({
        cards: document.querySelectorAll('.ordercard[data-order]').length }); })()`));
    eq('all three customers are on screen', before.cards, 3);

    /* TAP 1 */
    await chrome.eval(`(function(){
      document.querySelector('.ordercard[data-order] [data-act="assign-driver"]').click();
      return 1; })()`);
    await wait(2800);

    const sheet = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.textContent : '';
      var pick = document.querySelector('[data-act="assign-pick"][data-driver=' +
        JSON.stringify(${JSON.stringify(unknownDriver.id)}) + ']');
      return JSON.stringify({
        open: !!body,
        driverOffered: !!pick,
        /* Offered, but never behind "why not the others". */
        insideBlocked: !!(pick && pick.closest('details.blockeddrivers')),
        saysUnverified: /CAPACITY NOT YET VERIFIED/i.test(text),
        saysWhat: /does not know how much this truck safely carries/i.test(text),
        neverSaysFits: !/Fits the current load/i.test(text)
      });
    })()`));
    ok('the driver sheet opens', sheet.open, sheet);
    ok('  the unmeasured driver IS offered', sheet.driverOffered, sheet);
    eq('  and is not hidden behind the blocked list', sheet.insideBlocked, false);
    ok('  the row says the capacity is not verified', sheet.saysUnverified, sheet);
    ok('  in words a person understands', sheet.saysWhat, sheet);
    ok('  and never claims the load fits', sheet.neverSaysFits, sheet);
    artifacts.push(await chrome.screenshot('cap-a-unverified-driver'));

    /* TAP 2 — the assignment must actually happen. */
    await chrome.eval(`(function(){
      var pick = document.querySelector('[data-act="assign-pick"][data-driver=' +
        JSON.stringify(${JSON.stringify(unknownDriver.id)}) + ']');
      if (pick) pick.click();
      return 1; })()`);
    await wait(4200);

    const board = await api('/api/operator/assignment-board?date=' + dateA);
    const assigned = (board.data.orders || [])
      .filter((o) => o.assigned_driver_id === unknownDriver.id);
    eq('the customer really is on the unmeasured driver', assigned.length, 1);
    eq('  and no order vanished from the day', board.data.day.orders, 3);

    /* The blocker is loud, named, and one tap from its repair. */
    const card = JSON.parse(await chrome.eval(`(function(){
      var t = (document.getElementById('saturdayBody')||{}).textContent || '';
      return JSON.stringify({
        needsCapacity: /needs? capacity/i.test(t),
        namesDriver: t.indexOf(${JSON.stringify('ZZ Cap Unknown ' + stamp)}) !== -1,
        saysMoney: /needs capacity confirmation/i.test(t),
        /* The rule is that the money is never described as LOST — not that the
           word cannot appear. "Nothing is lost" is the opposite of the claim
           being guarded against, and a blunt /lost/ match failed on it. */
        neverSaysLost: !/\\$[\\d,.]+\\s*(is\\s+)?lost|revenue lost|lost revenue/i.test(t),
        repairButton: !!document.querySelector('#saturdayBody [data-act="fix-truck"]')
      });
    })()`));
    ok('the Saturday card raises the capacity blocker', card.needsCapacity, card);
    ok('  naming the driver', card.namesDriver, card);
    ok('  with the money phrased as needing confirmation', card.saysMoney, card);
    ok('  and never as lost', card.neverSaysLost, card);
    ok('  and one tap opens the repair', card.repairButton, card);
    artifacts.push(await chrome.screenshot('cap-b-capacity-blocker'));

    /* THE ANSWER IS ON THE BLOCKER, NOT BEHIND IT (5.0H.22, Part 11).

       The blocker used to offer one button that opened a truck research form —
       type, size, bed dimensions, an evidence dropdown — while the thing
       standing between Harlan and sending Saturday was one number he already
       knew. */
    const quick = JSON.parse(await chrome.eval(`(function(){
      var btns = Array.prototype.slice.call(
        document.querySelectorAll('#saturdayBody [data-act="quick-cap"]'));
      var text = (document.getElementById('saturdayBody') || {}).textContent || '';
      return JSON.stringify({
        count: btns.length,
        labels: btns.map(function(b){ return (b.textContent || '').trim(); }),
        drivers: btns.map(function(b){ return b.getAttribute('data-driver') || ''; }),
        juniors: btns.map(function(b){ return b.getAttribute('data-juniors') || ''; }),
        asksPlainly: /say what you know it can carry/i.test(text),
        fullSetupStillThere: !!document.querySelector(
          '#saturdayBody [data-act="fix-truck"]')
      });
    })()`));
    ok('the blocker offers the answer directly', quick.count >= 3, quick);
    ok('  in Junior language, not junior-equivalents',
      quick.labels.some((l) => /^ABOUT 1 JUNIOR$/.test(l)), quick.labels);
    ok('  asking the question in plain words', quick.asksPlainly, quick);
    ok('  each naming the driver it acts on',
      quick.drivers.every((d) => d && d.length > 3), quick.drivers);
    ok('  and full setup is still available for the real details',
      quick.fullSetupStillThere, quick);

    /* Pressing it for real is proved in its own section at the end of this
       suite — doing it here would fix the very blocker the sections below are
       written to observe. */
  }

  /* ======================================================================
     C — APPROVAL REFUSES, NAMING THE EXACT MISSING INPUT
     ====================================================================== */
  console.log('\n== C: the day cannot be sent until the truck is known ==');
  {
    const board = await api('/api/operator/assignment-board?date=' + dateA);
    eq('the day knows it cannot be approved', board.data.day.can_approve, false);
    ok('  and says which truck', (board.data.day.needs_capacity || []).length >= 1,
      board.data.day.needs_capacity);
    const entry = (board.data.day.needs_capacity || [])[0];
    ok('  with the driver named', /ZZ Cap Unknown/.test(entry && entry.driver_name), entry);
    ok('  what they are carrying', entry && entry.stops >= 1, entry);
    ok('  what it is worth', entry && entry.amount_cents > 0, entry && entry.amount_display);
    ok('  and one action', /ENTER/.test(entry && entry.action), entry && entry.action);

    /* And the server refuses, not just the screen. */
    const manual = await api('/api/operator/plan?date=' + dateA + '&source=MANUAL');
    if (manual.data && manual.data.plan && manual.data.plan_fingerprint) {
      const res = await api('/api/operator/plan', { method: 'POST', body: {
        date: dateA, action: 'APPROVE_ALL', plan_id: manual.data.plan_id,
        server_plan_token: manual.data.server_plan_token,
        input_hash: manual.data.input_hash, plan_fingerprint: manual.data.plan_fingerprint,
        idempotency_key: 'uicap-' + stamp,
        assignments: manual.data.plan.assignments.map((a) => ({
          driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id })) })) } });
      ok('the server refuses to approve it', res.status >= 400, res.status);
      ok('  naming capacity as the reason',
        /CAPACITY|truck/i.test(JSON.stringify(res.data)),
        JSON.stringify(res.data).slice(0, 250));
    }
  }

  /* ======================================================================
     D — THE REPAIR, THROUGH THE REAL FORM
     ====================================================================== */
  console.log('\n== D: entering the truck clears the blocker ==');
  {
    await chrome.eval(`(function(){
      var b = document.querySelector('#saturdayBody [data-act="fix-truck"]');
      if (b) b.click();
      return 1; })()`);
    await wait(3000);

    const form = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.textContent : '';
      return JSON.stringify({
        open: !!body,
        /* Part 6/8: the words a driver actually says, phone-first. */
        year: !!document.getElementById('t_year'),
        make: !!document.getElementById('t_make'),
        model: !!document.getElementById('t_model'),
        bed: !!document.getElementById('t_bed'),
        evidence: !!document.getElementById('t_ev'),
        capacity: !!document.getElementById('t_cap'),
        askButton: !!document.querySelector('[data-act="ask-truck"]'),
        /* Part 6: identity must never become capacity. */
        saysNotCapacity: /never used to work out how much fits|never become a capacity|describe the truck/i.test(text),
        checklist: /biggest HSF load/i.test(text)
      });
    })()`));
    ok('the truck form opens', form.open, form);
    ok('  asking year, make, model and bed', form.year && form.make && form.model && form.bed, form);
    ok('  and the capacity evidence separately', form.evidence && form.capacity, form);
    ok('  with WHAT DO I ASK HIM', form.askButton, form);
    ok('  a checklist of what is worth asking about a load', form.checklist, form);
    ok('  and it says identity is not capacity', form.saysNotCapacity, form);
    artifacts.push(await chrome.screenshot('cap-d-truck-form'));

    /* The copyable prompt. */
    await chrome.eval(`(function(){
      document.querySelector('[data-act="ask-truck"]').click(); return 1; })()`);
    await wait(2000);
    const ask = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.textContent : '';
      return JSON.stringify({
        hasText: !!document.getElementById('askTruckText'),
        asksIdentity: /year, make and model/i.test(text),
        asksLoad: /biggest HSF load/i.test(text),
        saysNothingSent: /Nothing is sent from here/i.test(text),
        claimsToSend: /\\bsending\\b|\\bwill send\\b|\\bsent to\\b/i.test(text)
      });
    })()`));
    ok('WHAT DO I ASK HIM writes the message', ask.hasText, ask);
    ok('  asking for the truck identity', ask.asksIdentity, ask);
    ok('  and for a load actually carried', ask.asksLoad, ask);
    ok('  saying plainly nothing is sent from here', ask.saysNothingSent, ask);
    eq('  and never claiming it sent anything', ask.claimsToSend, false);
    artifacts.push(await chrome.screenshot('cap-d-ask-prompt'));

    await chrome.eval(`(function(){
      var s = document.getElementById('opSheet'); if (s) s.remove(); return 1; })()`);
    await wait(500);

    /* Record what fits, the way Harlan would after the driver answers. */
    await api('/api/operator/trucks', { body: {
      driver_id: unknownDriver.id, year: '2015', make: 'Ford', model: 'F-150',
      bed_description: "6.5' bed",
      truck_type: 'PICKUP', truck_size: 'HALF_TON', stacking_method: 'STACKED',
      capacity_evidence: 'OBSERVED', capacity_juniors: 4,
      evidence_note: 'Driver reported four Juniors carried and stacked. Fixture.' } });

    await openDay(dateA);
    const after = await api('/api/operator/assignment-board?date=' + dateA);
    eq('the capacity blocker is gone', (after.data.day.needs_capacity || []).length, 0);
    /* The day still has two customers nobody has been given — which is
       correct, and is a DIFFERENT repair. Asserting `can_approve` here would
       have been asserting that fixing a truck also assigns the rest of the
       Saturday. What must be true is that CAPACITY no longer blocks it. */
    eq('  and no capacity blocker remains on the day',
      (after.data.day.blocker_list || [])
        .filter((b) => b.kind === 'CAPACITY_UNKNOWN').length, 0);
    ok('  the only thing left is the customers still to assign',
      after.data.day.unassigned >= 1, after.data.day.unassigned);
    const shown = JSON.parse(await chrome.eval(`(function(){
      var t = (document.getElementById('saturdayBody')||{}).textContent || '';
      return JSON.stringify({ stillWarns: /needs? capacity/i.test(t) }); })()`));
    eq('  and the screen stopped warning about it', shown.stillWarns, false);
    artifacts.push(await chrome.screenshot('cap-d-repaired'));
  }

  /* ======================================================================
     E — A KNOWN TRUCK THAT IS TOO SMALL
     ====================================================================== */
  console.log('\n== E: known capacity, load too big, exact overage ==');
  {
    const date = dateFor(2);
    const small = await makeDriver('ZZ Cap Small', { capacity: 2, date });
    for (const l of ['E1', 'E2', 'E3']) {
      const id = await makeOrder(date, l, [{ package: 'JUNIOR', quantity: 1 }]);
      await api('/api/operator/assign', { body: { order_id: id, driver_id: small.id, date } });
    }
    eq('the day opens', await openDay(date), 'OK');

    const board = await api('/api/operator/assignment-board?date=' + date);
    const row = (board.data.drivers || []).find((d) => d.driver_id === small.id);
    ok('the driver is shown carrying more than one load', row && row.loads_needed >= 2,
      row && { je: row.assigned_je, cap: row.capacity_juniors, loads: row.loads_needed });
    eq('  and the day reports the barn reload', board.data.day.reloads >= 1, true);

    const view = JSON.parse(await chrome.eval(`(function(){
      var t = (document.getElementById('byDriverBody')||{}).textContent || '';
      return JSON.stringify({
        /* THE WORDING CHANGED IN 5.0H.48B, AND ONE OF THESE WAS WRONG TO ASK
           FOR. The card used to print "2 truckloads." in a warning panel and to
           spell out "Junior-equivalents", which is the optimizer's unit and not
           a phrase anybody at HSF says out loud. The route card states the same
           two facts — how many loads, and what the truck holds in Juniors — in
           business language, which is what these assertions were always for. */
        /* BACKSLASHES ARE DOUBLED BECAUSE THIS IS A TEMPLATE LITERAL.
           Everything in this block is a JavaScript string in THIS file before
           it is JavaScript in the browser, and a template literal eats one
           level of escape: a backslash-d regex arrives in the page as /d+/,
           and backslash-s arrives as /s+/ — which matches the letter s and
           replaced every one
           of them with a space, turning "2 loads" into "2 load ". Every earlier
           check here happened to use plain words, so nothing had caught it. */
        saysLoads: /\\d+ loads?\\b/i.test(t),
        drawsReload: /BARN RELOAD/.test(t),
        showsNumbers: /Truck holds about [\\d.]+ Juniors/i.test(t),
        noInternalUnits: !/Junior-equivalent|\\bJE\\b/i.test(t),
        /* A FAILURE HAS TO BE DIAGNOSABLE FROM ITS OWN OUTPUT. Three booleans
           tell you the card is wrong and nothing about how. */
        sample: t.replace(/\\s+/g, ' ').trim().slice(0, 400)
      });
    })()`));
    ok('the day-by-driver view says how many loads', view.saysLoads, view);
    ok('  draws the barn reload where it happens', view.drawsReload, view);
    ok('  and shows what the truck holds rather than making Harlan divide',
      view.showsNumbers, view);
    ok('  in Juniors, not in the optimizer\'s own unit', view.noInternalUnits, view);
    artifacts.push(await chrome.screenshot('cap-e-too-small'));
  }

  /* ======================================================================
     G — A DRIVER DROPS OUT AFTER THE DRAFT
     ====================================================================== */
  console.log('\n== G: SUGGEST REASSIGNMENT repairs only the affected work ==');
  {
    const date = dateFor(3);
    const dropout = await makeDriver('ZZ Cap Drop', { capacity: 6, date });
    const keeper = await makeDriver('ZZ Cap Keep', { capacity: 6, date });
    const moving = [];
    for (const l of ['G1', 'G2']) {
      const id = await makeOrder(date, l, [{ package: 'JUNIOR', quantity: 1 }]);
      moving.push(id);
      await api('/api/operator/assign', { body: { order_id: id, driver_id: dropout.id, date } });
    }
    const staying = [];
    for (const l of ['G3', 'G4']) {
      const id = await makeOrder(date, l, [{ package: 'JUNIOR', quantity: 1 }]);
      staying.push(id);
      await api('/api/operator/assign', { body: { order_id: id, driver_id: keeper.id, date } });
    }
    await api('/api/operator/availability', { body: {
      date, driver_id: dropout.id, response: 'NO' } });

    eq('the day opens', await openDay(date), 'OK');
    const shown = JSON.parse(await chrome.eval(`(function(){
      var t = (document.getElementById('saturdayBody')||{}).textContent || '';
      return JSON.stringify({
        namesThem: t.indexOf(${JSON.stringify('ZZ Cap Drop ' + stamp)}) !== -1,
        hasButton: !!document.querySelector('[data-act="suggest-reassignment"]')
      });
    })()`));
    ok('the day names the driver who dropped out', shown.namesThem, shown);
    ok('  and offers SUGGEST REASSIGNMENT', shown.hasButton, shown);

    await chrome.eval(`(function(){
      document.querySelector('[data-act="suggest-reassignment"]').click(); return 1; })()`);
    await wait(3200);
    const proposal = JSON.parse(await chrome.eval(`(function(){
      var body = document.getElementById('sheetBody');
      var text = body ? body.textContent : '';
      return JSON.stringify({
        open: !!body,
        showsMoves: /What moves/i.test(text),
        saysUnchanged: /Everyone else is unchanged|Unchanged:/i.test(text),
        applyButton: !!document.querySelector('[data-act="apply-reassignment"]'),
        saysDraft: /writes a DRAFT/i.test(text)
      });
    })()`));
    ok('the repair proposal opens', proposal.open, proposal);
    ok('  showing what moves', proposal.showsMoves, proposal);
    ok('  and that everybody else is unchanged', proposal.saysUnchanged, proposal);
    ok('  with an APPLY REPAIR button', proposal.applyButton, proposal);
    ok('  that says it writes a draft', proposal.saysDraft, proposal);
    artifacts.push(await chrome.screenshot('cap-g-repair-proposal'));

    const beforeBoard = await api('/api/operator/assignment-board?date=' + date);
    const beforeSeq = new Map((beforeBoard.data.orders || [])
      .map((o) => [o.order_id, o.stop_sequence]));

    await chrome.eval(`(function(){
      document.querySelector('[data-act="apply-reassignment"]').click(); return 1; })()`);
    await wait(5000);

    const afterBoard = await api('/api/operator/assignment-board?date=' + date);
    const byOrder = new Map((afterBoard.data.orders || [])
      .map((o) => [o.order_id, o]));
    ok('both orphaned customers moved off the driver who dropped out',
      moving.every((id) => byOrder.get(id).assigned_driver_id !== dropout.id),
      moving.map((id) => byOrder.get(id).assigned_driver_name));
    ok('  and the unaffected driver kept their customers',
      staying.every((id) => byOrder.get(id).assigned_driver_id === keeper.id),
      staying.map((id) => byOrder.get(id).assigned_driver_name));
    ok('  in the same order',
      staying.every((id) => byOrder.get(id).stop_sequence === beforeSeq.get(id)),
      staying.map((id) => [beforeSeq.get(id), byOrder.get(id).stop_sequence]));
    eq('  and nothing is unassigned', afterBoard.data.day.unassigned, 0);
    artifacts.push(await chrome.screenshot('cap-g-after-repair'));
  }

  /* ======================================================================
     H — KNOWN CAPACITY IS PREFERRED OVER UNKNOWN
     ====================================================================== */
  console.log('\n== H: a measured truck outranks an unmeasured one ==');
  {
    const date = dateFor(4);
    /* Named so alphabetical order and correct order are OPPOSITE. */
    const known = await makeDriver('ZZ Cap Zed Known', { capacity: 6, date });
    const unknown = await makeDriver('ZZ Cap Aaron Unknown', { capacity: null, date });
    const id = await makeOrder(date, 'H1', [{ package: 'JUNIOR', quantity: 1 }]);
    eq('the day opens', await openDay(date), 'OK');

    const opts = await api('/api/operator/assignment-options?date=' + date +
      '&order_id=' + id);
    const rec = (opts.data.recommended || []).map((o) => o.driver_id);
    const other = (opts.data.other_available || []).map((o) => o.driver_id);
    ok('the measured truck is RECOMMENDED', rec.includes(known.id),
      (opts.data.recommended || []).map((o) => o.driver_name));
    ok('  and the unmeasured one is not', !rec.includes(unknown.id),
      (opts.data.recommended || []).map((o) => o.driver_name));
    ok('  but is still offered', other.includes(unknown.id),
      (opts.data.other_available || []).map((o) => o.driver_name));

    /* And SUGGEST ASSIGNMENTS puts it on the measured truck. */
    const sug = await api('/api/operator/suggest-assignments', { body: {
      date, write_key: 'uicap-h-' + stamp } });
    eq('the suggestion places it', sug.data.placed, 1);
    const placedOn = (sug.data.drivers || []).find((d) => d.stops > 0);
    eq('  on the driver whose truck is measured', placedOn && placedOn.driver_id, known.id);
    eq('  with nothing provisional', (sug.data.provisional || []).length, 0);
  }

  /* ======================================================================
     H — THE QUICK ANSWER ACTUALLY UNBLOCKS THE DAY (5.0H.22, Parts 9 & 11)

     Its own driver, its own order, its own date. An earlier version of this ran
     inside section B and fixed the very blocker sections C through G are
     written to observe — every one of them failed, and the cause looked like a
     product regression rather than a test that had moved the furniture.

     What is proved here: Harlan taps a number he already knows, it is recorded
     as HIS estimate rather than as a measurement, and the day he could not send
     a moment ago can now be sent.
     ====================================================================== */
  console.log('\n== H: one tap on a number Harlan knows sends the day ==');
  {
    const dateH = dateFor(8);
    const drvH = await makeDriver('ZZ Cap Quick', { capacity: null, date: dateH });
    const orderHId = await makeOrder(dateH, 'QCAP1', [{ package: 'JUNIOR', quantity: 1 }]);
    ok('the order was created', !!orderHId, orderHId);

    /* Assigned BEFORE the day is opened on screen. Opening it first builds a
       draft, which already places the order — and the explicit assign then
       came back 400 because the customer was on a route. */
    const assigned = await api('/api/operator/assign', { body: {
      order_id: orderHId, driver_id: drvH.id, date: dateH } });
    ok('the customer is put on that driver', assigned.status === 200,
      { status: assigned.status, body: JSON.stringify(assigned.data).slice(0, 300) });

    const blocked = await api('/api/operator/assignment-board?date=' + dateH);
    eq('the day cannot be sent while the truck is unknown',
      blocked.data.day.can_approve, false);
    ok('  and capacity is why', (blocked.data.day.needs_capacity || []).length > 0,
      (blocked.data.day.blocker_list || []).map((b) => b.kind));

    /* Now open the day on screen, so the blocker card is rendered. */
    eq('the day is on screen', await openDay(dateH), 'OK');
    const pressed = await chrome.eval(`(function(){
      var b = document.querySelector(
        '#saturdayBody [data-act="quick-cap"][data-driver="' +
        ${JSON.stringify(drvH.id)} + '"][data-juniors="2"]');
      if (!b) return 'NO_BUTTON';
      b.click();
      return new Promise(function(r){ setTimeout(function(){ r('CLICKED'); }, 3500); });
    })()`);
    eq('the answer is on the blocker itself', pressed, 'CLICKED');

    const truckH = await api('/api/operator/trucks');
    const mineH = (truckH.data.drivers || []).find((r) => r.driver_id === drvH.id);
    eq('the truck now has a capacity',
      Number(mineH.profile.capacity_juniors), 2);
    eq('  recorded as an estimate, NOT as something measured',
      mineH.profile.capacity_evidence, 'ESTIMATED');
    ok('  and the note says whose estimate it is',
      /operator estimate/i.test(String(mineH.profile.evidence_note || '')),
      mineH.profile.evidence_note);

    const sendable = await api('/api/operator/assignment-board?date=' + dateH);
    eq('and the day can now be sent', sendable.data.day.can_approve, true);
    eq('  with no capacity blocker left',
      (sendable.data.day.needs_capacity || []).length, 0);
    artifacts.push(await chrome.screenshot('cap-h-quick-capacity-sent'));
  }

} catch (err) {
  failures++;
  console.log('FAIL the run threw  ' + String((err && err.stack) || err));
} finally {
  try { await chrome.close(); } catch { /* already gone */ }
}

console.log('\n---------------------------------------------');
if (artifacts.length) console.log('screenshots: ' + artifacts.filter(Boolean).join(', '));
console.log('PASSED ' + passes + '   FAILED ' + failures + '   SKIPPED ' + skipped);
process.exit(failures ? 1 : 0);
