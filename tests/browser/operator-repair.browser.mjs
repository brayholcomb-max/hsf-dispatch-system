/* CHANGING A DAY THAT HAS BEEN SENT — through the real buttons (5.0H.51).
 *
 * The committed-plan work made a sent day immovable, which is right, and left
 * one hole: nothing on the Operator screen offered the deliberate change. The
 * repair door existed at the API and no person could reach it. A door nobody
 * can open is not a feature — it is the same class of defect as the approve
 * button that shipped for four passes with forty-three passing assertions and
 * never worked in a browser.
 *
 * So this suite drives it the way Harlan does: open the day, see that something
 * changed, press the button, read what moves, send it — and then check the
 * server agrees, the version went up, and the completed work is untouched.
 */

import { Chrome } from './_chrome.mjs';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const runStamp = 5217 * 100000 + (Date.now() % 100000) + Math.floor(Math.random() * 90000);
const stamp = String(runStamp).slice(-6);

async function req(path, { method = 'GET', token = OP, body = null } = {}) {
  const res = await fetch(API + path, {
    method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { status: res.status, data };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(label, check, { budgetMs = 20000, every = 400 } = {}) {
  const deadline = Date.now() + budgetMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last && last.ok !== false) return last;
    await wait(every);
  }
  throw new Error('waited for ' + label + ': ' + JSON.stringify(last));
}

const health = await fetch(API + '/api/health').then((r) => r.status).catch(() => 0);
if (health !== 200) {
  console.log('\nNOT RUN — no dev server on ' + API);
  console.log('\nPASSED 0   FAILED 0   NOT RUN 1');
  process.exit(0);
}

/* 5.0H.81D: the Saturday is proved empty by tests/fixture-day.mjs rather than
   picked with a hand-rolled RUN_BLOCK offset. */
const [DAY] = await emptyDays((p) => req(p).then((r) => r.data), { seed: 5217 });

const AREA = [
  '215 Valley St, Ball Ground, GA 30107',
  '110 Academy St, Canton, GA 30114',
  '3237 Holly Springs Pkwy, Holly Springs, GA 30115',
  '12453 Highway 92, Woodstock, GA 30188',
  '116 Brown Industrial Pkwy, Canton, GA 30114',
  '7735 Main St, Woodstock, GA 30188'
];

console.log('\n== a Saturday, sent ==');
const drivers = [];
{
  /* THREE DRIVERS SAY YES, TWO ARE USED. The third is the spare a real
     Saturday has — without one, a dropout leaves work nobody can carry and the
     approval correctly refuses the whole day, which is a different (and also
     correct) behaviour tested at the end of this suite. */
  /* FOUR DRIVERS SAY YES, TWO ARE USED. The spares are what a real Saturday
     has, and this suite spends one on each of its two dropouts. Without them a
     dropout leaves work nobody can carry — which is also correct behaviour, and
     is asserted by the "will not fit" path rather than by running out here. */
  for (let i = 0; i < 4; i++) {
    const d = await req('/api/operator/drivers', { method: 'POST', body: {
      display_name: 'ZZ Repair Driver ' + i + ' ' + stamp,
      phone: '(555) 041-' + String(runStamp + i).slice(-4),
      training_status: 'READY', driver_tier: 1, issue_device: true } });
    await req('/api/operator/trucks', { method: 'POST', body: {
      driver_id: d.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
      /* 5.0H.81E: 3.2, not 3. A driver's last load is counted with 5% extra, so
         three Juniors need 3.15 of truck; on 3.0 trucks the repaired day is
         arranged differently (in the 81E gate it put all future work on one
         driver, and this suite needs a second driver to withdraw). 3.2 keeps the
         two-driver repaired day the protected-work section depends on. */
      stacking_method: 'STACKED', capacity_evidence: 'OBSERVED', capacity_juniors: 3.2,
      evidence_note: 'Test fixture capacity. Not a real measurement.' } });
    await req('/api/operator/availability', { method: 'POST', body: {
      date: DAY, driver_id: d.data.driver_id, response: 'YES' } });
    drivers.push({ id: d.data.driver_id, token: d.data.device_token,
                   name: 'ZZ Repair Driver ' + i + ' ' + stamp });
  }
  /* EIGHT CUSTOMERS ACROSS THE SERVICE AREA. */
  for (let i = 0; i < 8; i++) {
    await req('/api/operator/orders', { method: 'POST', body: {
      source_type: 'MANUAL', source_key: 'rep-' + stamp + '-' + i,
      customer_name: 'ZZ Repair Customer ' + i + ' ' + stamp,
      phone: '(555) 042-' + String(runStamp + i * 11).slice(-4),
      address: AREA[i % AREA.length], service: 'STACKED', requested_date: DAY,
      expected_home: 'YES', source_timestamp: new Date().toISOString(),
      items: [{ package: 'JUNIOR', quantity: 1 }] } });
  }
  /* SPLIT BY HAND, so the day genuinely has two drivers on it and the whole
     day is assigned. Forcing two drivers through capacity or windows either
     leaves an order unplaceable (which the approval correctly refuses) or lets
     a reload absorb the pressure — neither of which is what this suite is
     about. The optimizer still decides the ORDER of each driver's stops, which
     is the part a repair has to preserve. */
  await req('/api/operator/suggest-assignments', { method: 'POST',
    body: { date: DAY, write_key: 'rep_' + stamp } });
  const board = await req('/api/operator/assignment-board?date=' + DAY);
  const rows = (board.data && board.data.orders) || [];
  for (let i = 0; i < rows.length; i++) {
    await req('/api/operator/assign', { method: 'POST',
      body: { order_id: rows[i].order_id, driver_id: drivers[i % 2].id, date: DAY } });
  }
  const offered = await req('/api/operator/plan?date=' + DAY);
  ok('the day has a plan to send', !!(offered.data && offered.data.plan),
     offered.data && offered.data.reason);
  if (!(offered.data && offered.data.plan)) {
    console.log('\nPASSED ' + passes + '   FAILED ' + failures);
    process.exit(1);
  }
  const approved = await req('/api/operator/plan', { method: 'POST', body: {
    date: DAY, action: 'APPROVE_ALL', plan_id: offered.data.plan_id,
    server_plan_token: offered.data.server_plan_token, input_hash: offered.data.input_hash,
    plan_fingerprint: offered.data.plan_fingerprint, idempotency_key: 'rep_ap_' + stamp,
    assignments: offered.data.plan.assignments || [] } });
  ok('the day sends', approved.status === 200,
     { status: approved.status,
       why: approved.data && approved.data.error && approved.data.error.message });
}

const shapeOf = (plan) => ((plan && plan.assignments) || []).slice()
  .sort((a, b) => String(a.driver_id).localeCompare(String(b.driver_id)))
  .map((a) => a.driver_id + '=' + (a.stops || []).map((s) => s.order_id).sort().join(','))
  .join(' | ');

console.log('\n== a delivery happens, and then a driver drops out ==');
let sentShape = null, completedOrder = null, versionBefore = null;
{
  const before = await req('/api/operator/plan?date=' + DAY);
  sentShape = shapeOf(before.data.plan);
  versionBefore = before.data.last_commit && before.data.last_commit.plan_version;
  eq('nothing has changed yet', before.data.repair.needed, false);

  /* THE THING THAT ACTUALLY CHANGES A SATURDAY — and it has to be a driver who
     is ACTUALLY ON the day. Withdrawing somebody the optimizer never used is
     not a change to this Saturday, and the server is right to stay quiet about
     it. Pick the one carrying work that is not yet done. */
  const onDay = (before.data.plan.assignments || []).map((a) => a.driver_id);
  ok('the day uses more than one driver', onDay.length >= 2, { onDay: onDay.length });
  const withdrawing = onDay.find((id) => id !== drivers[0].id) || onDay[0];
  drivers.withdrawn = withdrawing;

  /* 5.0H.81D audit: completedOrder was never assigned, so "the completed delivery is still on the day" never ran.
     A real COMPLETE, through the driver events API, by a driver who stays on the day. */
  {
    const staying = drivers.find((d) => d.id !== withdrawing && onDay.includes(d.id));
    let completeStatus = null;
    if (staying && staying.token) {
      const route = await req('/api/driver/route/current?date=' + DAY, { token: staying.token });
      const first = ((route.data && route.data.stops) || []).find((s) => s.status === 'PENDING');
      if (first) {
        const id = first.stop_id || first.route_stop_id || first.id;
        const ev = await req('/api/driver/events', { method: 'POST', token: staying.token, body: {
          event_id: 'rep_first_' + stamp + '_' + id, route_stop_id: id, event_type: 'COMPLETE',
          client_created_at: new Date().toISOString(), payload: { method: 'CASH' } } });
        completeStatus = ev.status;
        if (ev.status === 200) completedOrder = first.order_id || null;
      }
    }
    ok('a delivery is made before the dropout', !!completedOrder, { staying: staying && staying.id, completeStatus });
    const done = ((await req('/api/operator/plan?date=' + DAY)).data.plan.assignments || [])
      .flatMap((a) => a.stops || []).find((s) => s.order_id === completedOrder);
    ok('  and the server records it as delivered', !!done && done.status === 'COMPLETE', done);
  }
  await req('/api/operator/availability', { method: 'POST', body: {
    date: DAY, driver_id: withdrawing, response: 'NO' } });

  const after = await req('/api/operator/plan?date=' + DAY);
  eq('the server notices the driver withdrew', after.data.repair.needed, true);
  ok('  and names them', (after.data.repair.reasons || [])
     .some((r) => r.kind === 'DRIVER_WITHDREW'), after.data.repair.reasons);
  /* AND STILL DOES NOT MOVE ANYBODY. Noticing is not repairing. */
  eq('  but the day it sent is still the day it shows', shapeOf(after.data.plan), sentShape);
}

console.log('\n== Harlan changes the day, through the buttons ==');
const chrome = await Chrome.launch('/tmp');
if (!chrome) {
  console.log('\nNOT RUN — no Chrome on this machine');
  console.log('\nPASSED ' + passes + '   FAILED ' + failures + '   NOT RUN 1');
  process.exit(failures ? 1 : 0);
}
/* THE DAY WORKSPACE (5.0H.81D) — the helpers of
   tests/browser/day-workspace.browser.mjs. */
async function waitFor(cond, ms = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (await chrome.eval(`(function(){ try { return !!(${cond}); } catch (e) { return false; } })()`)) return true;
    await wait(300);
  }
  return false;
}
async function openDay(date) {
  await chrome.eval(`(function(){var s=document.querySelector('[data-act="close-review"]');if(s)s.click();return 1;})()`);
  await wait(300);
  /* Navigate without depending on the stage button alone, which a Saturday
     with nothing booked does not draw (5.0H.52, Part 8). */
  await chrome.eval(`(function(){var s=document.querySelector('[data-act="stage-go"]');if(s){s.click();return 1}
    var h=document.querySelector('.tab[data-screen="today"]');if(h)h.click();return 2;})()`);
  await wait(2200);
  await chrome.eval(`(function(){if(document.getElementById('routeDate'))return 0;
    var s=document.querySelector('[data-act="stage-go"]')||document.querySelector('[data-act="go-routes"]');if(s)s.click();return 1;})()`);
  await waitFor(`document.getElementById('routeDate')`, 10000);
  await chrome.eval(`(function(){var d=document.getElementById('routeDate');if(!d)return 0;
    d.value=${JSON.stringify(date)};d.dispatchEvent(new Event('change',{bubbles:true}));return 1;})()`);
  /* THIS DAY'S OWN ANSWER: the previous day's plan stays on screen for a moment after the
     date changes, so waiting for "a plan" can act on the wrong day (screenshot loop 1). */
  return waitFor(`document.getElementById('planRegion') && document.getElementById('planRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.getElementById('availRegion') && document.getElementById('availRegion').getAttribute('data-for-date') === ${JSON.stringify(date)} && document.querySelector('#wsPlan .plan-driver, #wsPlan .plan-big') && document.querySelector('#wsAvail .avl-counts')`, 30000);
}
{
  await chrome.goto(API + '/operator/');
  await wait(2000);
  await chrome.eval(`(function(){
    var e = document.getElementById('enrollCard');
    if (e && !e.hidden) { var t=document.getElementById('bootstrapToggle'); if(t)t.click();
      document.getElementById('deviceLabel').value='Repair ' + Date.now();
      document.getElementById('newPin').value='3131';
      document.getElementById('secretInput').value=${JSON.stringify(OP)};
      document.getElementById('enrollBtn').click(); return 'ENROLLED'; }
    var p = document.getElementById('pinCard');
    if (p && !p.hidden) { document.getElementById('pinInput').value='3131';
      document.getElementById('pinBtn').click(); return 'PIN'; }
    return 'OPEN'; })()`);
  await wait(3200);
  ok('the sent day opens on the workspace', await openDay(DAY));

  const card = await until('the change offer to be on screen', async () => {
    /* 5.0H.81D: the planning card's #planBody became the workspace plan region #wsPlan, which draws "SATURDAY CHANGED · …" plus the server's repair reasons when repair.needed. */
    const t = String(await chrome.eval(`(function(){var b=document.getElementById('wsPlan');return b?b.innerText:'';})()`));
    /* The heading became "Saturday changed" in 5.0H.57, when the card stopped
       offering to BUILD a change and started showing one it had already worked
       out. Matched on either, because what this suite is about is that the
       screen tells Harlan the day moved — not which words it chose this year. */
    if (/Saturday changed|Something changed after this day went out/i.test(t)) return { ok: true, t };
    /* Say what the screen IS showing, so a navigation failure does not read as
       a missing feature. */
    const where = String(await chrome.eval(`(function(){
      return JSON.stringify({ screen: (document.querySelector('main')||{}).innerText ?
        (document.querySelector('main').innerText.slice(0,80)) : 'no main',
        hasPlanRegion: !!document.getElementById('planRegion'),
        heading: (document.getElementById('planH')||{}).textContent || null,
        hasDate: !!document.getElementById('routeDate'),
        dateValue: (document.getElementById('routeDate')||{}).value || null }); })()`));
    return { ok: false, t: t.slice(0, 80), where };
  }, { budgetMs: 25000 });
  ok('the screen says the day changed',
     /Saturday changed|Something changed/i.test(card.t), card.t.slice(0, 120));
  ok('  and names the driver who withdrew',
     /can no longer drive this day/i.test(card.t), card.t.slice(0, 200));
  /* 5.0H.81D: "one button" is now checked as the ONE primary action — exactly one visible .btn--primary on the workspace, and it is [data-act="plan-repair"] REVIEW REPAIR (was UPDATE PLAN) inside #wsPlan — while the server still reports repair.needed. */
  const offer = JSON.parse(String(await chrome.eval(`(function(){
    var vis=function(n){ var r=n.getBoundingClientRect(); return n.offsetParent!==null && r.width>2 && r.height>2; };
    var prim=[].slice.call(document.querySelectorAll('#main .btn--primary')).filter(vis);
    return JSON.stringify({
      primary: prim.map(function(b){ return { act: b.getAttribute('data-act'), text: (b.textContent||'').replace(/\\s+/g,' ').trim() }; }),
      inPlan: document.querySelectorAll('#wsPlan [data-act="plan-repair"]').length }); })()`)));
  const repairNow = (await req('/api/operator/plan?date=' + DAY)).data.repair;
  ok('  and offers one button, not a rebuild by default',
     !!repairNow && repairNow.needed === true && offer.inPlan === 1 && offer.primary.length === 1 &&
       offer.primary[0].act === 'plan-repair' && offer.primary[0].text === 'REVIEW REPAIR',
     { offer, repairNeeded: repairNow && repairNow.needed });

  /* NOTHING HAS CHANGED YET. */
  eq('opening the day changed nothing',
     shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan), sentShape);

  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="plan-repair"]'); if(b)b.click(); return 1; })()`);
  const sheet = await until('the change to be worked out', async () => {
    const t = String(await chrome.eval(`(function(){var s=document.getElementById('sheetBody');return s?s.innerText:'';})()`));
    return /What changes|Nobody moves/i.test(t) ? { ok: true, t } : { ok: false, t: t.slice(0, 100) };
  }, { budgetMs: 30000 });
  ok('the sheet shows what would change', /What changes|Nobody moves/i.test(sheet.t), sheet.t.slice(0, 200));
  ok('  and promises the finished work is safe',
     /already made stay made/i.test(sheet.t), sheet.t.slice(0, 260));

  /* STILL NOTHING. Looking at a proposal is not accepting one. */
  eq('reading the proposal changed nothing',
     shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan), sentShape);

  await chrome.eval(`(function(){ var b=document.querySelector('[data-act="repair-approve"]'); if(b)b.click(); return 1; })()`);
  const settled = await until('the change to land', async () => {
    const p = await req('/api/operator/plan?date=' + DAY);
    const v = p.data.last_commit && p.data.last_commit.plan_version;
    return v && v !== versionBefore ? { ok: true, v, plan: p.data } : { ok: false, v };
  }, { budgetMs: 40000 });

  ok('the day is now a new version', settled.v > versionBefore, { was: versionBefore, now: settled.v });
  ok('  and the withdrawn driver is off the day',
     !(settled.plan.plan.assignments || []).some((a) => a.driver_id === drivers.withdrawn),
     (settled.plan.plan.assignments || []).map((a) => a.driver_name));
  eq('  and it is still read as committed, not as a draft', settled.plan.source, 'COMMITTED');

  /* THE ASSERTION THIS SUITE EXISTS FOR: a repair may move future work and may
     never touch work that is done. */
  ok('there is a completed delivery to protect through the repair', !!completedOrder); /* 5.0H.81D audit: the guard below must not skip silently. */
  if (completedOrder) {
    const still = (settled.plan.plan.assignments || []).flatMap((a) => a.stops || [])
      .find((s) => s.order_id === completedOrder);
    ok('the completed delivery is still on the day', !!still, { completedOrder });
    if (still) eq('  and still shows as delivered', still.status, 'COMPLETE');
  }

  /* AND THE NEW DAY IS STABLE IN ITS TURN. */
  const newShape = shapeOf(settled.plan.plan);
  let drift = null;
  for (let i = 0; i < 20; i++) {
    const s2 = shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan);
    if (s2 !== newShape) { drift = { at: i, s2 }; break; }
  }
  ok('the repaired day is itself immovable', drift === null, drift || {});

  /* ==================================================================
     AND THE CASE THAT MUST NOT BE SENDABLE (Part 7).

     A delivery happens. Then another driver withdraws, and the re-plan wants to
     hand that finished customer to somebody else. The server refuses such an
     approval — PROTECTED_WORK_MOVED — and the screen must say so BEFORE
     offering a button, or the owner taps SEND and is told no.
     ================================================================== */
  console.log('\n== finished work cannot be moved ==');
  {
    const now = await req('/api/operator/plan?date=' + DAY);
    const stable = shapeOf(now.data.plan);
    const working = (now.data.plan.assignments || [])[0];
    const token = (drivers.find((d) => d.id === working.driver_id) || {}).token;

    let didComplete = false;
    if (token) {
      const route = await req('/api/driver/route/current?date=' + DAY, { token });
      const first = ((route.data && route.data.stops) || [])[0];
      if (first) {
        const id = first.stop_id || first.route_stop_id || first.id;
        const ev = await req('/api/driver/events', { method: 'POST', token, body: {
          event_id: 'rep_done_' + stamp + '_' + id, route_stop_id: id, event_type: 'COMPLETE',
          client_created_at: new Date().toISOString(), payload: { method: 'CASH' } } });
        didComplete = ev.status === 200;
      }
    }
    ok('a delivery is made on the repaired day', didComplete);
    eq('  and it does not move anybody',
       shapeOf((await req('/api/operator/plan?date=' + DAY)).data.plan), stable);

    /* Now take away the OTHER driver, so a re-plan has to reshuffle. */
    const other = (now.data.plan.assignments || [])
      .map((a) => a.driver_id).find((id) => id !== working.driver_id);
    ok('a second driver is on the repaired day', !!other, (now.data.plan.assignments || []).map((a) => a.driver_id)); /* 5.0H.81D audit: the section below must not skip silently. */
    if (other) {
      const withdrew = await req('/api/operator/availability', { method: 'POST', body: {
        date: DAY, driver_id: other, response: 'NO' } });
      /* 5.0H.71: this response used to be ignored. A withdrawal the server
         never recorded makes every assertion below meaningless, so it is now
         a stated fact rather than an assumption. */
      ok('the second driver\'s withdrawal was recorded', withdrew.status === 200,
         { status: withdrew.status, driver: other });

      ok('the day reopens on the workspace', await openDay(DAY));
      /* 5.0H.81D: UPDATE PLAN is drawn only once the server reports this second change, so wait for it in #wsPlan instead of a fixed 2.5 s. */
      await waitFor(`document.querySelector('#wsPlan [data-act="plan-repair"]')`, 25000);
      await chrome.eval(`(function(){ var b=document.querySelector('#wsPlan [data-act="plan-repair"]'); if(b)b.click(); return 1; })()`);
      const sheet2 = await until('the second proposal', async () => {
        const t = String(await chrome.eval(`(function(){var s=document.getElementById('sheetBody');return s?s.innerText:'';})()`));
        return /cannot be sent|What changes|Nobody moves|will not fit/i.test(t)
          ? { ok: true, t } : { ok: false, t: t.slice(0, 100) };
      }, { budgetMs: 30000 });

      /* EITHER the proposal leaves the finished customer alone (and is
         sendable), OR it wants to move them and the screen refuses. Both are
         correct; what must never happen is a SEND button that the server will
         reject. */
      /* THE POINT OF 5.0H.52: a dropout AFTER a delivery is a repairable
         Saturday, not a dead end. The finished customer stays with the driver
         who delivered them, and only the untouched work moves. */
      const offers = Number(await chrome.eval(`document.querySelectorAll('[data-act="repair-approve"]').length`));
      ok('a dropout after a delivery is still repairable', offers === 1,
         { offers, t: sheet2.t.slice(0, 220) });

      const beforeSend = await req('/api/operator/plan?date=' + DAY);
      const doneNow = (beforeSend.data.plan.assignments || []).flatMap((a) =>
        (a.stops || []).filter((st) => st.status === 'COMPLETE')
          .map((st) => ({ order: st.order_id, driver: a.driver_id })));
      ok('there is finished work to protect', doneNow.length > 0, { done: doneNow.length });

      if (offers === 1) {
        const v0 = beforeSend.data.last_commit && beforeSend.data.last_commit.plan_version;
        await chrome.eval(`(function(){ var b=document.querySelector('[data-act="repair-approve"]'); if(b)b.click(); return 1; })()`);
        /* WAIT FOR THE CONDITION UNDER TEST, NOT FOR A VERSION NUMBER.

           This waited only for the committed version to change and then read
           the PROPOSAL in that same response. Under a loaded gate the proposal
           can still be the one computed before the repair committed, so a
           correct product failed here while passing standalone. It now waits
           for what it is about to assert — the day has been re-committed AND
           the withdrawn driver carries nothing — and still fails honestly if
           that never becomes true inside the budget. */
        let lastSeen = null;
        const after = await until('the repair to land', async () => {
          const p = await req('/api/operator/plan?date=' + DAY);
          const v = p.data.last_commit && p.data.last_commit.plan_version;
          lastSeen = p.data;
          const settled = v && v !== v0 &&
            !(p.data.plan.assignments || []).some((a) => a.driver_id === other);
          return settled ? { ok: true, p: p.data } : { ok: false, v };
        }, { budgetMs: 40000 }).catch(() => ({ p: lastSeen }));

        /* THE ASSERTION THIS WHOLE PASS EXISTS FOR. */
        for (const d of doneNow) {
          const nowWith = (after.p.plan.assignments || [])
            .find((a) => (a.stops || []).some((st) => st.order_id === d.order));
          ok('  a delivered customer is still with the driver who delivered them',
             nowWith && nowWith.driver_id === d.driver,
             { order: d.order, was: d.driver, now: nowWith && nowWith.driver_id });
          const st = nowWith && (nowWith.stops || []).find((x) => x.order_id === d.order);
          ok('  and is still delivered', st && st.status === 'COMPLETE', st);
        }
        ok('  the withdrawn driver carries nothing',
           !(after.p.plan.assignments || []).some((a) => a.driver_id === other),
           { withdrew: other, v0, vNow: after.p.last_commit && after.p.last_commit.plan_version,
             carrying: (after.p.plan.assignments || []).map((a) => ({
               id: a.driver_id, name: a.driver_name, stops: (a.stops || []).length })) });
        ok('  and everybody is still on somebody\'s route',
           (after.p.plan.assignments || []).flatMap((a) => a.stops).length ===
           (beforeSend.data.plan.assignments || []).flatMap((a) => a.stops).length,
           { before: (beforeSend.data.plan.assignments || []).flatMap((a) => a.stops).length,
             after: (after.p.plan.assignments || []).flatMap((a) => a.stops).length });
      }
    }
  }

  chrome.close();
}

console.log('\nPASSED ' + passes + '   FAILED ' + failures);
process.exit(failures ? 1 : 0);
