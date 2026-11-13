/* Pass 5.0B regression suite — every group named in the prompt's §16.
   FAKE DATA ONLY. Requires a running server:
     npx wrangler pages dev --port 8788
     node tests/backend/operator-core.test.mjs */

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const OP = process.env.TOKEN || 'local-dev-operator-token-abc123';

let failures = 0, passes = 0;
let approveSeq = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, actual, expected) { ok(label + '  got=' + JSON.stringify(actual), actual === expected, { expected }); }

/* Post a driver event as the driver who actually owns that stop. */
async function driverEvent(stopId, driverId, event) {
  const token = tokenFor[driverId];
  const res = await fetch(API + '/api/driver/events', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ route_stop_id: stopId, ...event })
  });
  return res.json().catch(() => null);
}

async function req(path, { method = 'GET', body, token = OP, headers = {} } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
}

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { ackDayWords } from '../../functions/_lib/acknowledgment.mjs';
const stamp = Date.now();

/* 5.0H.4: the single-route approve endpoint is closed — it bypassed the
   stale-input check, the idempotency key, the protected-work check and the
   transaction. Manual arrangement is approved through the SAME whole-day
   service, with ?source=MANUAL. Tests do not get a bypass either. */
async function approveArrangedDay(call, date, token) {
  const q = (p, o) => call(p, token ? { ...(o || {}), token } : (o || {}));
  const plan = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  if (!plan.data || !plan.data.plan) return { status: plan.status, data: plan.data, approved: false };
  /* 5.0H.5: a driver with no recorded YES is now a hard stop — placing a stop on
     somebody is not them agreeing to work. These suites create their own
     drivers, so the honest fix is to record the answer they would have given,
     not to reach around the rule. */
  for (const a of (plan.data.plan.assignments || [])) {
    await q('/api/operator/availability', {
      method: 'POST',
      body: { date, driver_id: a.driver_id, response: 'YES',
              requested_start: '08:00', estimated_end: '15:00' }
    });
  }
  const fresh = await q('/api/operator/plan?date=' + encodeURIComponent(date) + '&source=MANUAL');
  const p2 = (fresh.data && fresh.data.plan) ? fresh : plan;
  const res = await q('/api/operator/plan', {
    method: 'POST',
    body: {
      date, action: 'APPROVE_ALL', source: 'MANUAL',
      plan_id: p2.data.plan_id,
      input_hash: p2.data.input_hash,
      plan_fingerprint: p2.data.plan_fingerprint,
      server_plan_token: p2.data.server_plan_token,
      idempotency_key: 'arranged_' + date + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      assignments: p2.data.plan.assignments.map((a) => ({
        driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
      }))
    }
  });
  const route = (res.data && res.data.routes && res.data.routes[0]) || null;
  return { status: res.status, data: res.data, approved: res.status === 200,
           version: route && route.version };
}

const uniq = (s) => s + '-' + stamp;
/* Names are normalized for matching, which strips digits (correct for real
   names), so a unique test NAME must be built from letters. */
const letters = 'abcdefghijklmnopqrstuvwxyz';
const nameTag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
const isoDay = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

/* =========================================================================
   STANDARDS
   ========================================================================= */
console.log('\n== STANDARDS: one source of truth ==');
let baseRev;
{
  /* The suite is idempotent: it first writes a revision holding the shipped
     Driver defaults, so re-running against a database earlier runs edited still
     starts from a known baseline. */
  await req('/api/operator/standards', {
    method: 'POST',
    body: {
      FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
      JUNIOR: { count: 210, price: 295 }, dump_discount_percent: 2.5,
      better_value_percent: 85, recheck_tolerance_percent: 15,
      note: 'test baseline: shipped Driver defaults'
    }
  });
  const g = await req('/api/operator/standards');
  eq('standards readable', g.status, 200);
  const st = g.data.standards;
  baseRev = st.rev;
  eq('baseline holds the shipped Freshman count', st.inputs.FRESHMAN.count, 20);
  eq('baseline holds the shipped Junior price', st.inputs.JUNIOR.price, 295);

  const senior = st.derived.senior;
  eq('Senior count across its three deliveries is 3.1 × Junior (senior-3-1)', senior.total_count, 651);
  /* livefix-2: a fixed price, never derived from the Junior price ($1,299 from 2026-11-09, price-change-1). */
  eq('Senior price is the fixed $1,299', senior.price_display, '1299.00');
  const soph = st.derived.packages.find((p) => p.key === 'SOPHOMORE');
  eq('dumped Sophomore derived at 2.5%', soph.dumped_display, '106.27');
  const jun = st.derived.packages.find((p) => p.key === 'JUNIOR');
  eq('dumped Junior derived', jun.dumped_display, '287.62');
  ok('custom curve is derived, not entered', st.derived.custom_curve.length >= 5);
  ok('Better Value thresholds derived', st.derived.better_value.length === 3);
  const bvSoph = st.derived.better_value.find((b) => b.package === 'SOPHOMORE');
  eq('Better Value triggers at 85% of Sophomore', bvSoph.triggers_at_count, 60);
  ok('and suggests the pieces + dollars to add',
    bvSoph.suggestion && bvSoph.suggestion.add_pieces === 10 && bvSoph.suggestion.add_display === '14.00',
    bvSoph.suggestion);
}

/* Change ONLY the Freshman count → every dependent number must move. */
{
  const before = (await req('/api/operator/standards')).data.standards;
  const beforeCustom20 = before.derived.custom_curve.find((c) => c.count === 20);
  const save = await req('/api/operator/standards', {
    method: 'POST', body: { FRESHMAN: { count: 24 }, note: uniq('test: F count only') }
  });
  eq('saving creates a new revision', save.data.standards.rev, before.rev + 1);
  const after = save.data.standards;
  eq('Freshman target updated', after.inputs.FRESHMAN.count, 24);
  eq('Freshman price untouched', after.inputs.FRESHMAN.price, before.inputs.FRESHMAN.price);
  const bvF = after.derived.better_value.find((b) => b.package === 'FRESHMAN');
  eq('Better Value trigger for Freshman recomputed from 24', bvF.triggers_at_count, Math.ceil(24 * 0.85));
  eq('custom boundaries follow the new count', after.derived.custom_boundaries[0], 24);
  const afterCustom20 = after.derived.custom_curve.find((c) => c.count === 24);
  ok('custom rate at the Freshman boundary changed with the count',
    !!afterCustom20 && afterCustom20.total_display === '39.00', afterCustom20);
  ok('Senior stays 3.1 Juniors and $1,299 (untouched by a Freshman change)', after.derived.senior.total_count === 651 && after.derived.senior.price_cents === 129900);
}

/* Change Sophomore + Junior counts and prices → Senior and custom must move. */
let newRev;
{
  const save = await req('/api/operator/standards', {
    method: 'POST',
    body: { SOPHOMORE: { count: 75, price: 115 }, JUNIOR: { count: 220, price: 305 }, note: uniq('test: S/J') }
  });
  eq('another revision created', save.status, 200);
  newRev = save.data.standards.rev;
  const st = save.data.standards;
  eq('Senior count follows the new Junior count (3.1 x 220)', st.derived.senior.total_count, 682);
  /* livefix-2: Senior is a fixed price ($1,299); a new Junior price must NOT move it. */
  eq('Senior price does NOT follow the new Junior price', st.derived.senior.price_display, '1299.00');
  const jun = st.derived.packages.find((p) => p.key === 'JUNIOR');
  eq('Junior price updated', jun.price_display, '305.00');
  eq('and its dumped total recomputed', jun.dumped_display, '297.37');
  const bvJ = st.derived.better_value.find((b) => b.package === 'JUNIOR');
  eq('Better Value for Junior uses the new target', bvJ.target_count, 220);
}

/* Validation: nonsense is rejected rather than stored. */
{
  const bad = await req('/api/operator/standards', { method: 'POST', body: { FRESHMAN: { count: 500 } } });
  eq('non-increasing counts rejected', bad.status, 400);
  const bad2 = await req('/api/operator/standards', { method: 'POST', body: { JUNIOR: { price: 1 } } });
  eq('non-increasing prices rejected', bad2.status, 400);
}

/* =========================================================================
   ORDERS / COMMUNICATION
   ========================================================================= */
console.log('\n== ORDERS + COMMUNICATION ==');
let orderA, orderB, orderC;
{
  const mk = (over) => ({
    source_type: 'WEBSITE', customer_name: 'Fake Comms', phone: '(555) 020-0001',
    address: uniq('11 Ack Ln') + ', Cumming, GA 30040', package: 'SOPHOMORE', service: 'STACKED',
    expected_home: 'YES', review_status: 'ASK', time_window: 'MORNING',
    /* 0018: an order plans on its EFFECTIVE date. These fixtures predate that
       contract and carried no date at all, which used to mean "competes for
       every day" and now correctly means DATE NEEDED — so the suite's own
       planning sections found no orders. The fixtures now say which day they
       are for, like every real order does. */
    requested_date: isoDay(400 + (stamp % 4000)),
    source_timestamp: new Date().toISOString(), ...over
  });
  /* A LOCAL order (20 minutes stated): the confirmation this section is about is the plain one. A dev server has no map, so an order with
     no road stated reads UNCHECKED and its confirmation asks for the address instead (operator-release-b-3; confirmation-with-fee.test.mjs). */
  const first = await req('/api/operator/orders', { method: 'POST', headers: { 'X-HSF-Test-Road-Minutes': '20', 'X-HSF-Test-Road-Miles': '12' }, body: mk({ source_key: uniq('w1') }) });
  eq('website order imported', first.data.decision, 'NEW');
  orderA = first.data.order_id;

  /* The two-output website problem: a partial row then the complete row. */
  const partial = await req('/api/operator/orders', {
    method: 'POST',
    body: { source_type: 'WEBSITE', source_key: uniq('w1-partial'), customer_name: 'Fake Comms',
      phone: '(555) 020-0001', address: uniq('11 Ack Ln') + ', Cumming, GA 30040', source_timestamp: new Date().toISOString() }
  });
  eq('partial second output collapses into the same order', partial.data.decision, 'DUPLICATE');
  eq('and points at the one canonical delivery', partial.data.order_id, orderA);

  const raw = await req('/api/operator/export?entity=raw_order_sources');
  const mine = raw.data.rows.filter((r) => r.canonical_order_id === orderA);
  ok('every raw row is preserved', mine.length >= 2, { rows: mine.length });

  /* ACK gating. */
  const list = await req('/api/operator/orders?status=NEW');
  const found = list.data.orders.find((o) => o.id === orderA);
  eq('order starts NEW (not confirmed)', found.order_status, 'NEW');

  const preview = await req('/api/operator/orders/' + orderA + '/acknowledge', { method: 'POST', body: { preview: true } });
  /* 5.0H.3 — the wording changed, and the change is the point.

     The old draft named a date, asked "Does Saturday work for you?", promised a
     text the day before and promised an ETA. Four commitments made before
     anybody had looked at the day. The owner rejected it. An acknowledgment
     confirms RECEIPT and nothing else. */
  const draft = preview.data.suggested_text || '';
  ok('a draft is offered for review', /High School Firewood/.test(draft));
  ok('it thanks them for the order, at the start and again at the end (owner 2026-10-12)',
    /Thank you so much for your order/.test(draft) && /Thanks again for choosing High School Firewood!$/.test(draft), draft);
  /* THE CONFIRMATION NAMES THE ORDER'S OWN DAY (walkthrough 2026-10-22, finding 14; operator-walkthrough-fixes-1), and
     no other. This asserted "names no day" by refusing the words Saturday and Sunday, which passed whenever the fixture's
     random far-future date fell on a weekday and failed whenever it fell on a weekend (release gate 2026-10-23,
     "Your delivery is on Saturday, August 23."). It now holds the rule itself: exactly the order's day, no other
     weekday, no time, and only the approved promise. */
  const ackDay = String((found && (found.planned_date || found.requested_date)) || '').slice(0, 10);
  const dayLine = 'Your delivery is on ' + ackDayWords(ackDay) + '.';
  const weekdays = (draft.match(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/ig) || []);
  ok('and it names the order\'s own day, no other, and promises only the approved sentences',
    !!ackDay && draft.includes(dayLine) && weekdays.length === 1 && !/\d{1,2}(:\d{2})?\s*(am|pm)\b/i.test(draft) &&
    /We'll text you the day before with your driver and arrival window, and your driver will text you an exact arrival time when he leaves the day of\./.test(draft),
    { ackDay, dayLine, draft });
  /* Owner 2026-10-08 (owner-review-train-3): "ONE version only, no variations". The three wordings are gone; the one
     draft that is offered is RECOMMENDED (acknowledgment.test.mjs holds the same rule). */
  const ackVariants = (preview.data.card && preview.data.card.variants) || [];
  ok('exactly one acknowledgment wording is offered, RECOMMENDED', ackVariants.length === 1 && ackVariants[0].id === 'RECOMMENDED', ackVariants.map((v) => v.id));
  eq('and it is labelled a draft, not a message',
    preview.data.card && preview.data.card.heading, 'SUGGESTED DRAFT');

  const stillNew = await req('/api/operator/orders?status=NEW');
  ok('previewing does NOT acknowledge the order', !!stillNew.data.orders.find((o) => o.id === orderA));

  const confirmed = await req('/api/operator/orders/' + orderA + '/acknowledge', {
    method: 'POST', body: { confirm_sent: true, body_text: 'fake sent text', channel: 'SMS' }
  });
  eq('confirming a real send acknowledges it', confirmed.data.order_status, 'ACKNOWLEDGED');

  const events = await req('/api/operator/comms?order_id=' + orderA);
  ok('an append-only ACK_SENT event exists', events.data.events.some((e) => e.type === 'ACK_SENT' && e.status === 'SENT'));

  orderB = (await req('/api/operator/orders', {
    method: 'POST', body: mk({ source_key: uniq('w2'), customer_name: 'Fake DayBefore', phone: '(555) 020-0002', address: uniq('22 Day Ct') })
  })).data.order_id;
  orderC = (await req('/api/operator/orders', {
    method: 'POST', body: mk({ source_key: uniq('w3'), customer_name: 'Fake Third', phone: '(555) 020-0003', address: uniq('33 Third St'), package: 'JUNIOR', service: 'DUMPED' })
  })).data.order_id;
}

/* =========================================================================
   AVAILABILITY
   ========================================================================= */
console.log('\n== AVAILABILITY ==');
/* Each run gets its OWN delivery date, spread widely enough that two local runs
   effectively never collide. Sharing a date meant a previous run's drivers had
   already accepted that day, so the optimizer spread THIS run's orders across
   THEIR routes — leaving this run's drivers with a single stop and no PENDING
   stop for the blocks below. */
const day = isoDay(400 + (stamp % 4000));
let driverX, driverY, tokenX, tokenY;
const tokenFor = {};
{
  const dx = await req('/api/operator/drivers', {
    method: 'POST', body: { display_name: uniq('Plan Driver X'), training_status: 'READY', driver_tier: 1, issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await req('/api/operator/trucks', { method: 'POST', token: OP, body: {
    driver_id: dx.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  driverX = dx.data.driver_id; tokenX = dx.data.device_token; tokenFor[driverX] = tokenX;
  const dy = await req('/api/operator/drivers', {
    method: 'POST', body: { display_name: uniq('Plan Driver Y'), training_status: 'READY', driver_tier: 2, issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await req('/api/operator/trucks', { method: 'POST', token: OP, body: {
    driver_id: dy.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  driverY = dy.data.driver_id; tokenY = dy.data.device_token; tokenFor[driverY] = tokenY;

  const g0 = await req('/api/operator/availability?date=' + day);
  /* 5.0C: the owner changed this rule — a driver who cannot make the window
     sends the times that DO work, instead of a forced YES/NO. */
  ok('group message uses the owner’s current wording',
    /Can you be at the barn .*please send me the times that do work\.$/.test(g0.data.group_message),
    g0.data.group_message);
  ok('and says the end time is an estimate', /estimate/i.test(g0.data.note_for_operator));

  await req('/api/operator/availability', { method: 'POST', body: { confirm_unusual_day: true, /* LC1.1: a fixture Saturday is years out on purpose. */  date: day, ask_all: true, requested_start: '08:00', estimated_end: '15:00' } });
  const asked = await req('/api/operator/availability?date=' + day);
  ok('everyone is PENDING after the round opens', asked.data.pending >= 2, { pending: asked.data.pending });

  await req('/api/operator/availability', { method: 'POST', body: { date: day, driver_id: driverX, response: 'YES' } });
  await req('/api/operator/availability', { method: 'POST', body: { date: day, driver_id: driverY, response: 'NO' } });
  const answered = await req('/api/operator/availability?date=' + day);
  const rowX = answered.data.drivers.find((d) => d.driver_id === driverX);
  eq('YES recorded with the window', rowX.response, 'YES');
  eq('requested start stored', rowX.requested_start, '08:00');
  eq('estimated end stored', rowX.estimated_end, '15:00');
  ok('and a response timestamp is kept', !!rowX.responded_at);

  /* An alternate window must stay pending until the driver accepts. */
  await req('/api/operator/availability', { method: 'POST', body: { date: day, driver_id: driverY, alt_start: '09:30', alt_end: '16:30' } });
  const proposed = await req('/api/operator/availability?date=' + day);
  const rowY = proposed.data.drivers.find((d) => d.driver_id === driverY);
  eq('alternate window is PROPOSED, not accepted', rowY.alt_status, 'PROPOSED');
  eq('the driver’s answer is still NO', rowY.response, 'NO');
  ok('a one-tap draft message is offered', /Could you instead be at the barn/.test(rowY.alternate_message));

  await req('/api/operator/availability', { method: 'POST', body: { date: day, driver_id: driverY, accept_alt: true } });
  const accepted = await req('/api/operator/availability?date=' + day);
  const rowY2 = accepted.data.drivers.find((d) => d.driver_id === driverY);
  eq('only after acceptance does it become YES', rowY2.response, 'YES');
  eq('and the window moves to the accepted one', rowY2.requested_start, '09:30');
}

/* =========================================================================
   PLAN: one recommendation, top three, one approval
   ========================================================================= */
console.log('\n== PLAN + TOP THREE DRIVERS ==');
let planRoutes = [];
{
  /* Trucks so the engine has capacity to reason about. */
  await req('/api/operator/drivers');   // touch
  const g = await req('/api/operator/plan?date=' + day);
  eq('plan endpoint responds', g.status, 200);
  ok('top-three driver recommendations are returned', Array.isArray(g.data.top_drivers));
  ok('at most three', g.data.top_drivers.length <= 3);
  if (g.data.top_drivers.length) {
    const t = g.data.top_drivers[0];
    ok('each has one short reason', typeof t.reason === 'string' && t.reason.length > 10, t.reason);
    ok('and states its data confidence honestly',
      ['GOOD_HISTORY', 'SOME_HISTORY', 'LIMITED_HISTORY'].includes(t.data_confidence), t.data_confidence);
  }

  if (g.data.plan) {
    ok('the plan names the reused engine', /hsf-dispatch/.test(g.data.plan.engine), g.data.plan.engine);
    ok('travel basis is labelled, not implied', !!g.data.plan.travel_basis);
    ok('one recommended plan, not a wall of options', !Array.isArray(g.data.plan.alternatives));

    const approve = await req('/api/operator/plan', {
      method: 'POST',
      body: {
        date: day, action: 'APPROVE_ALL',
        /* 5.0H.3: the whole-day commit now needs the plan it was built from
           (plan_id + input_hash, so a stale plan is caught) and an idempotency
           key (so a retry cannot approve the day twice). */
        plan_id: g.data.plan_id, input_hash: g.data.input_hash,
        plan_fingerprint: g.data.plan_fingerprint,
        server_plan_token: g.data.server_plan_token,
        idempotency_key: 'legacy_' + stamp + '_' + (++approveSeq),
        assignments: g.data.plan.assignments.map((a) => ({
          driver_id: a.driver_id, stops: a.stops.map((s) => ({ order_id: s.order_id }))
        })),
        objective: g.data.plan.objective, engine: g.data.plan.engine
      }
    });
    eq('APPROVE & SEND ALL ROUTES works in one action', approve.status, 200);
    ok('a plan version is recorded', approve.data.plan_version >= 1);
    planRoutes = approve.data.routes || [];
    ok('every route came back approved', planRoutes.every((r) => r.ok), planRoutes);

    const pv = await req('/api/operator/export?entity=plan_versions');
    ok('the plan version is append-only history', pv.data.rows.some((r) => r.delivery_date === day));
  } else {
    console.log('  (no plan produced: ' + g.data.reason + ')');
  }
}

/* Stops now exist; grab one for the money/problem/review tests. */
let stopId, stopOrderId, stopDriverId;
{
  const routes = await req('/api/operator/routes?date=' + day);
  /* Only consider routes belonging to THIS run's drivers — the local database
     also holds rows from the 5.0A demo, which predate migration 0002. */
  for (const r of routes.data.routes) {
    if (r.driver_id !== driverX && r.driver_id !== driverY) continue;
    const detail = await req('/api/operator/routes/' + r.id);
    const pending = detail.data.stops.find((s) => s.status === 'PENDING');
    if (pending) {
      stopId = pending.id;
      stopOrderId = pending.order_id;
      stopDriverId = detail.data.route.driver_id;
      eq('approved stop is stamped with a standards revision', typeof pending.standards_rev, 'number');
      break;
    }
  }
  ok('an approved stop exists for the remaining tests', !!stopId);
}

/* Old approved stop keeps its revision when standards change again. */
{
  const revBefore = (await req('/api/operator/routes?date=' + day)).data.routes.length ? newRev : newRev;
  await req('/api/operator/standards', { method: 'POST', body: { SOPHOMORE: { price: 119 }, note: uniq('after approval') } });
  /* THE STOP WE ALREADY FOUND, not routes[0]: under date-scoped planning the
     day can produce fewer routes than before, and an empty manually-created
     route can sort first — routes[0] then has no stops at all, which crashed
     this block rather than testing it. */
  const routes = await req('/api/operator/routes?date=' + day);
  const mineForStop = routes.data.routes.find((r) => r.driver_id === stopDriverId);
  const detail = await req('/api/operator/routes/' + mineForStop.id);
  const stop = detail.data.stops.find((s2) => s2.id === stopId) || detail.data.stops[0];
  const active = (await req('/api/operator/standards')).data.standards.rev;
  ok('the approved stop stays on its OLD revision', stop.standards_rev < active,
    { stop_rev: stop.standards_rev, active_rev: active });
}

/* =========================================================================
   DRIVER PRIVACY
   ========================================================================= */
console.log('\n== DRIVER ROUTE PRIVACY ==');
{
  const privToken = tokenFor[stopDriverId] || tokenX;
  const mine = await req('/api/driver/route/current?date=' + day, { token: privToken });
  if (mine.status === 200) {
    ok('driver receives their route', mine.data.stops.length >= 1);
    const view = await fetch(API + '/api/driver/route/current?view=list&date=' + day, {
      headers: { Authorization: 'Bearer ' + privToken }
    }).then((r) => r.json());
    const future = (view.stops || []).find((s) => s.detail_withheld);
    /* Withholding is only meaningful when a stop after the current one is still
       pending. Assert that precondition explicitly rather than skipping in
       silence — a silent skip is what let the assertion count drift. */
    const pendingAhead = (view.stops || []).filter((s) => !s.is_current && s.status === 'PENDING').length;
    ok('privacy is exercised whenever there is a stop ahead',
      pendingAhead === 0 || !!future, { pending_ahead: pendingAhead });
    if (future) {
      const snap = future.snapshot || {};
      ok('future stop withholds the customer name', !snap.name, snap);
      ok('future stop withholds the phone', !snap.phone);
      ok('future stop withholds placement/access', !snap.placement_access);
      ok('future stop withholds notes and review context', !snap.notes && !snap.review_status);
      /* The address is what makes the route legible before a stop becomes
         current. An order genuinely taken without one (a phone order still
         waiting on details) shows nothing rather than something invented — so
         the gate is "the address is not withheld", not "an address exists". */
      const futureOrder = await req('/api/operator/orders');
      const src = (futureOrder.data.orders || []).find((o) => o.id === future.order_id);
      const orderHasAddress = !!(src && String(src.address || '').trim());
      ok('the ADDRESS is shown for a future stop when the order has one',
        orderHasAddress ? !!future.address : future.address === '' || future.address === null || future.address === undefined,
        { order_has_address: orderHasAddress, shown: future.address });
      const current = (view.stops || []).find((s) => s.is_current);
      ok('the current/next stop still has full detail', !!(current && current.snapshot && current.snapshot.name));
    } else {
      console.log('  (route had no future PENDING stop to withhold)');
    }
    const full = await fetch(API + '/api/driver/route/current?view=full&date=' + day, {
      headers: { Authorization: 'Bearer ' + privToken }
    }).then((r) => r.json());
    ok('view=full still returns detail for the working driver',
      (full.stops || []).every((s) => !s.detail_withheld));
  } else {
    console.log('  (driver X has no approved route: ' + mine.status + ')');
  }
}

/* =========================================================================
   COMPLETION / PROBLEMS
   ========================================================================= */
console.log('\n== COMPLETION: quiet normal, loud problems ==');
{
  const before = await req('/api/operator/problems?status=OPEN');
  const beforeCount = before.data.open_count;

  /* A normal, clean completion. */
  const payRes = await driverEvent(stopId, stopDriverId, {
    event_id: 'ev-pay-clean-' + stamp, event_type: 'PAYMENT',
    payload: { method: 'CASH', verified_amount_cents: null }
  });
  eq('the driver event was accepted', payRes.results[0].status, 'RECORDED');
  await driverEvent(stopId, stopDriverId, {
    event_id: 'ev-done-' + stamp, event_type: 'COMPLETE', payload: { review: 'ASKED' }
  });
  const afterNormal = await req('/api/operator/problems?status=OPEN');
  eq('a normal CASH completion creates NO problem', afterNormal.data.open_count, beforeCount);

  const routesNow = await req('/api/operator/routes?date=' + day);
  let done = null;
  for (const r of routesNow.data.routes) {
    const d = await req('/api/operator/routes/' + r.id);
    const hit = d.data.stops.find((s) => s.id === stopId);
    if (hit) { done = hit; break; }
  }
  eq('but the stop is quietly COMPLETE', done && done.status, 'COMPLETE');
}

let unpaidStopId, unpaidDriverId;
{
  /* Set up a second stop to make problems on — one owned by a driver we hold a
     token for, so the event is actually accepted. */
  const routes = await req('/api/operator/routes?date=' + day);
  let target = null;
  for (const r of routes.data.routes) {
    if (!tokenFor[r.driver_id]) continue;
    const d = await req('/api/operator/routes/' + r.id);
    const pending = d.data.stops.find((s) => s.status === 'PENDING');
    if (pending) { target = { stop: pending, driver: r.driver_id }; break; }
  }
  if (!target) {
    /* Make one: new order → route for driver X → approve. */
    const o = await req('/api/operator/orders', {
      method: 'POST',
      body: { source_type: 'MANUAL', customer_name: 'Fake Unpaid', phone: '(555) 020-0009',
        address: uniq('99 Unpaid Way'), package: 'FRESHMAN', service: 'STACKED',
        expected_home: 'YES', review_status: 'ASK', source_timestamp: new Date().toISOString() }
    });
    const rt = await req('/api/operator/routes', { method: 'POST', body: { route_date: day, driver_id: driverX } });
    await req('/api/operator/routes/' + rt.data.route.id + '/stops', { method: 'POST', body: { order_id: o.data.order_id, stop_sequence: 99 } });
    await approveArrangedDay(req, day);
    const d2 = await req('/api/operator/routes/' + rt.data.route.id);
    const pending = d2.data.stops.find((s) => s.status === 'PENDING');
    target = { stop: pending, driver: driverX };
  }
  unpaidStopId = target.stop.id;
  unpaidDriverId = target.driver;

  const unpaidRes = await driverEvent(unpaidStopId, unpaidDriverId, {
    event_id: 'ev-unpaid-' + stamp, event_type: 'PAYMENT', payload: { method: 'UNPAID' }
  });
  eq('UNPAID event accepted', unpaidRes.results[0].status, 'RECORDED');
  /* The delivery still happened — the customer just did not pay. */
  await driverEvent(unpaidStopId, unpaidDriverId, {
    event_id: 'ev-unpaid-done-' + stamp, event_type: 'COMPLETE', payload: {}
  });
  const probs = await req('/api/operator/problems?status=OPEN');
  const unpaidProb = probs.data.problems.find((p) => p.type === 'UNPAID' && p.route_stop_id === unpaidStopId);
  ok('UNPAID creates a problem', !!unpaidProb);
  eq('and it is CRITICAL', unpaidProb && unpaidProb.severity, 'CRITICAL');

  /* Replaying the same event must not create a second problem. */
  await driverEvent(unpaidStopId, unpaidDriverId, {
    event_id: 'ev-unpaid-' + stamp, event_type: 'PAYMENT', payload: { method: 'UNPAID' }
  });
  const probs2 = await req('/api/operator/problems?status=OPEN');
  eq('a replayed event does not duplicate the problem',
    probs2.data.problems.filter((p) => p.type === 'UNPAID' && p.route_stop_id === unpaidStopId).length, 1);

  /* RELOAD is loud. */
  await driverEvent(unpaidStopId, unpaidDriverId, {
    event_id: 'ev-reload-' + stamp, event_type: 'RELOAD', payload: { message: 'ran short (fake)' }
  });
  const probs3 = await req('/api/operator/problems?status=OPEN');
  ok('a reload creates a problem', probs3.data.problems.some((p) => p.type === 'RELOAD'));

  /* An order change that does NOT affect logistics stays informational. */
  await driverEvent(unpaidStopId, unpaidDriverId, {
    event_id: 'ev-chg-quiet-' + stamp, event_type: 'ORDER_CHANGE',
    payload: { message: 'upgrade handled', affects_logistics: false }
  });
  const probs4 = await req('/api/operator/problems?status=OPEN');
  ok('a non-route-affecting change creates no problem for this stop',
    !probs4.data.problems.some((p) => p.type === 'ORDER_CHANGE_AFFECTS_PLAN' && p.route_stop_id === unpaidStopId));

  /* One that does affect logistics is loud. */
  await driverEvent(unpaidStopId, unpaidDriverId, {
    event_id: 'ev-chg-loud-' + stamp, event_type: 'ORDER_CHANGE',
    payload: { message: 'doubled the order', affects_logistics: true }
  });
  const probs5 = await req('/api/operator/problems?status=OPEN');
  ok('a route-affecting change creates a problem for this stop',
    probs5.data.problems.some((p) => p.type === 'ORDER_CHANGE_AFFECTS_PLAN' && p.route_stop_id === unpaidStopId));

  /* Resolving works and the original event survives. */
  const toResolve = probs5.data.problems.find((p) => p.type === 'RELOAD');
  await req('/api/operator/problems', { method: 'POST', body: { exception_id: toResolve.id, action: 'RESOLVE', note: 'fake resolution' } });
  const openAfter = await req('/api/operator/problems?status=OPEN');
  ok('resolved problems leave the open queue', !openAfter.data.problems.some((p) => p.id === toResolve.id));
  const evs = await req('/api/operator/export?entity=completion_events');
  ok('the original driver events are preserved', evs.data.rows.some((e) => e.event_id === 'ev-reload-' + stamp));
}

/* =========================================================================
   MONEY
   ========================================================================= */
console.log('\n== MONEY ==');
{
  const m = await req('/api/operator/money?date=' + day);
  eq('money screen responds', m.status, 200);
  ok('summary has the three headline numbers',
    m.data.summary.expected_display !== undefined && m.data.summary.reconciled_display !== undefined &&
    m.data.summary.needs_attention_display !== undefined);

  const unpaidRow = m.data.needs_action_now.find((r) => r.route_stop_id === unpaidStopId);
  ok('UNPAID lands in NEEDS ACTION NOW', !!unpaidRow, m.data.needs_action_now.map((r) => r.reason));

  const cashRow = m.data.returning_with_driver.find((r) => r.route_stop_id === stopId);
  ok('cash reported but not handed in → RETURNING WITH DRIVER', !!cashRow,
    { returning: m.data.returning_with_driver.length, reconciled: m.data.reconciled.length });

  /* Physically received → reconciled. */
  await req('/api/operator/money', { method: 'POST', body: { route_stop_id: stopId, action: 'CASH_RECEIVED' } });
  const m2 = await req('/api/operator/money?date=' + day);
  ok('after MARK CASH RECEIVED it is reconciled', m2.data.reconciled.some((r) => r.route_stop_id === stopId));
  ok('and it left the returning bucket', !m2.data.returning_with_driver.some((r) => r.route_stop_id === stopId));

  /* Electronic with no amount → needs action, then verified → reconciled. */
  const routes = await req('/api/operator/routes?date=' + day);
  let elecStop = null, elecDriver = null;
  for (const r of routes.data.routes) {
    if (!tokenFor[r.driver_id]) continue;
    const d = await req('/api/operator/routes/' + r.id);
    const p = d.data.stops.find((s) => s.status === 'PENDING');
    if (p) { elecStop = p.id; elecDriver = r.driver_id; break; }
  }
  /* This block used to be silently skipped when no candidate stop was found,
     which made the suite's assertion count wobble between runs and hid a real
     failure. It is now a hard requirement. */
  ok('a pending stop is available for the electronic-payment path', !!elecStop);
  if (elecStop) {
    await driverEvent(elecStop, elecDriver, { event_id: 'ev-venmo-' + stamp, event_type: 'PAYMENT', payload: { method: 'VENMO' } });
    await driverEvent(elecStop, elecDriver, { event_id: 'ev-venmo-done-' + stamp, event_type: 'COMPLETE', payload: {} });
    const m3 = await req('/api/operator/money?date=' + day);
    const row = m3.data.needs_action_now.find((r) => r.route_stop_id === elecStop);
    ok('unverified electronic → NEEDS ACTION', !!row, row && row.reason);
    eq('and the amount is not invented', row && row.verified_amount_cents, null);

    /* Verify with what is actually due for THAT stop — a wrong number should
       (correctly) land in NEEDS ACTION as a mismatch instead. */
    const dueCents = row ? row.due_cents : 0;
    await req('/api/operator/money', { method: 'POST', body: { route_stop_id: elecStop, action: 'ELECTRONIC_VERIFIED', amount_cents: dueCents } });
    const m4 = await req('/api/operator/money?date=' + day);
    ok('verifying the correct amount moves it to reconciled',
      m4.data.reconciled.some((r) => r.route_stop_id === elecStop),
      { due: dueCents, needs_action: m4.data.needs_action_now.map((r) => r.reason) });

    /* And a wrong amount is caught rather than accepted. */
    await req('/api/operator/money', { method: 'POST', body: { route_stop_id: elecStop, action: 'ELECTRONIC_VERIFIED', amount_cents: dueCents + 1000 } });
    const m5 = await req('/api/operator/money?date=' + day);
    /* Either reason is correct and both mean "a human must look": AMOUNT
       MISMATCH when the price was known, AMOUNT DUE UNKNOWN when it was not
       (a CUSTOM order before the pieces are counted). The gate is that the
       money is flagged, not which sentence explains it. */
    ok('a mismatched verified amount goes back to NEEDS ACTION',
      m5.data.needs_action_now.some((r) => r.route_stop_id === elecStop &&
        /AMOUNT MISMATCH|AMOUNT DUE UNKNOWN/.test(r.reason || '')),
      m5.data.needs_action_now.filter((r) => r.route_stop_id === elecStop).map((r) => r.reason));
    await req('/api/operator/money', { method: 'POST', body: { route_stop_id: elecStop, action: 'ELECTRONIC_VERIFIED', amount_cents: dueCents } });
  }

  /* Money history is append-only. */
  const recon = await req('/api/operator/export?entity=reconciliation_events');
  ok('every reconciliation step is kept as history', recon.data.rows.length >= 2, { rows: recon.data.rows.length });

  /* A replayed payment event must not double-count. */
  const before = await req('/api/operator/money?date=' + day);
  await driverEvent(stopId, stopDriverId, { event_id: 'ev-pay-clean-' + stamp, event_type: 'PAYMENT', payload: { method: 'CASH' } });
  const after = await req('/api/operator/money?date=' + day);
  eq('replaying a payment event does not change the totals',
    after.data.summary.expected_cents, before.data.summary.expected_cents);
}

/* =========================================================================
   REVIEWS → $5 CREDIT
   ========================================================================= */
console.log('\n== REVIEWS → DRIVER CREDIT ==');
{
  /* A delivery unique to THIS run, so the assertions cannot collide with rows
     an earlier run left behind. */
  const reviewerName = 'Fake Reviewer ' + nameTag;
  const o = await req('/api/operator/orders', {
    method: 'POST',
    body: { source_type: 'MANUAL', customer_name: reviewerName, phone: '(555) 020-7777',
      address: uniq('77 Review Rd'), package: 'FRESHMAN', service: 'STACKED',
      expected_home: 'YES', review_status: 'ASK', source_timestamp: new Date().toISOString() }
  });
  const rt = await req('/api/operator/routes', { method: 'POST', body: { route_date: day, driver_id: driverX } });
  await req('/api/operator/routes/' + rt.data.route.id + '/stops', { method: 'POST', body: { order_id: o.data.order_id, stop_sequence: 50 } });
  await approveArrangedDay(req, day);
  const detail = await req('/api/operator/routes/' + rt.data.route.id);
  const myStop = detail.data.stops.find((s) => s.order_id === o.data.order_id);
  await driverEvent(myStop.id, driverX, { event_id: 'ev-rev-pay-' + stamp, event_type: 'PAYMENT', payload: { method: 'CASH', verified_amount_cents: 3900 } });
  await driverEvent(myStop.id, driverX, { event_id: 'ev-rev-done-' + stamp, event_type: 'COMPLETE', payload: { review: 'ASKED' } });

  const ext = 'fake-review-' + stamp;
  const imp = await req('/api/operator/reviews', {
    method: 'POST',
    body: { reviews: [{ reviewer_name: reviewerName, rating: 5, review_date: day, external_id: ext, source: 'MANUAL' }] }
  });
  eq('review imported', imp.data.imported, 1);
  const res = imp.data.results[0];
  eq('exact unique reviewer matched the delivery', res.status, 'MATCHED');
  /* Owner 2026-10-22 (operator-walkthrough-fixes-1): an EXACT full name within 30 days of that customer's delivery is a
     confident match on its own (it was only POSSIBLE since 2026-10-11), so the driver who confirmed the delivery in the app
     earns the $5 once. A name match outside the 30 days still waits for a person (driver-pay-rules). */
  eq('with its confidence recorded', res.confidence, 'NAME_AND_DELIVERY_WINDOW');
  ok('an exact full name on the review day pays the delivering driver once', !!res.bonus_id && res.bonus_created === true, res);
  eq('and the match names the RIGHT driver', res.driver_id, driverX);
  const confirmedBonus = await req('/api/operator/reviews', { method: 'POST',
    body: { review_match_id: res.match_id, route_stop_id: myStop.id, confirm_bonus: true } });
  ok('when a person confirms the match the $5 credit is created, for the driver who completed it',
    !!confirmedBonus.data.bonus_id && confirmedBonus.data.driver_id === driverX, confirmedBonus.data);

  /* Replay must not double-credit. */
  const again = await req('/api/operator/reviews', {
    method: 'POST',
    body: { reviews: [{ reviewer_name: reviewerName, rating: 5, review_date: day, external_id: ext, source: 'MANUAL' }] }
  });
  eq('re-importing the same review is a no-op', again.data.results[0].status, 'ALREADY_IMPORTED');

  /* The audit found one display name on two DISTINCT review entries. A second
     review pointing at the same delivery must not pay $5 twice. */
  const second = await req('/api/operator/reviews', {
    method: 'POST',
    body: { reviews: [{ reviewer_name: reviewerName, rating: 5, review_date: day, external_id: 'fake-review-2-' + stamp, source: 'MANUAL' }] }
  });
  const secondRes = second.data.results[0];
  eq('a second distinct review still matches the delivery', secondRes.status, 'MATCHED');
  eq('but it does NOT pay a second $5 for the same delivery', secondRes.bonus_id, null);

  const bonusRows = await req('/api/operator/export?entity=driver_bonuses');
  const matchRows = await req('/api/operator/export?entity=review_matches');
  const idsForStop = matchRows.data.rows.filter((m) => m.route_stop_id === myStop.id).map((m) => m.id);
  const bonusesForStop = bonusRows.data.rows.filter((b) => idsForStop.includes(b.review_match_id));
  eq('exactly one bonus exists for that delivery', bonusesForStop.length, 1);
  eq('and it is $5.00', bonusesForStop[0].amount_cents, 500);

  /* Awarding is based on the confirmed review, not on who asked. */
  const unknown = await req('/api/operator/reviews', {
    method: 'POST',
    body: { reviews: [{ reviewer_name: 'Totally Unknown Person ' + nameTag, rating: 5, source: 'MANUAL' }] }
  });
  eq('an unmatched reviewer needs review', unknown.data.results[0].status, 'NEEDS_REVIEW');
  eq('and gets no bonus', unknown.data.results[0].bonus_id, null);

  /* An ambiguous name (two completed deliveries, same name) must not guess. */
  const ambName = 'Fake Twin ' + nameTag;
  for (const suffix of ['A', 'B']) {
    const oo = await req('/api/operator/orders', {
      method: 'POST',
      body: { source_type: 'MANUAL', customer_name: ambName, phone: '(555) 020-88' + (suffix === 'A' ? '11' : '22'),
        address: uniq('88 Twin ' + suffix), package: 'FRESHMAN', service: 'STACKED',
        expected_home: 'YES', review_status: 'ASK', source_timestamp: new Date().toISOString() }
    });
    await req('/api/operator/routes/' + rt.data.route.id + '/stops', { method: 'POST', body: { order_id: oo.data.order_id, stop_sequence: suffix === 'A' ? 60 : 61 } });
  }
  await approveArrangedDay(req, day);
  const d2 = await req('/api/operator/routes/' + rt.data.route.id);
  for (const st of d2.data.stops.filter((s) => s.customer_name === ambName)) {
    await driverEvent(st.id, driverX, { event_id: 'ev-twin-' + st.id, event_type: 'COMPLETE', payload: {} });
  }
  const amb = await req('/api/operator/reviews', {
    method: 'POST',
    body: { reviews: [{ reviewer_name: ambName, rating: 5, external_id: 'fake-amb-' + stamp, source: 'MANUAL' }] }
  });
  eq('an ambiguous reviewer does NOT auto-credit', amb.data.results[0].status, 'NEEDS_REVIEW');
  eq('and says why', amb.data.results[0].confidence, 'AMBIGUOUS');
  eq('with no bonus', amb.data.results[0].bonus_id, null);

  /* The operator resolves it by naming the real delivery. */
  const twinStop = d2.data.stops.find((s) => s.customer_name === ambName);
  const resolved = await req('/api/operator/reviews', {
    method: 'POST', body: { review_match_id: amb.data.results[0].match_id, route_stop_id: twinStop.id }
  });
  eq('resolving matches it', resolved.data.status, 'MATCHED');
  /* P5C: a review with no known date is ADVISORY — matching it never pays by
     itself; a person confirms the bonus, and only then is the credit created. */
  ok('and matching alone does not pay a review with no known date',
     !resolved.data.bonus_id && resolved.data.bonus_advisory === true, resolved.data);
  const paid = await req('/api/operator/reviews', {
    method: 'POST', body: { review_match_id: amb.data.results[0].match_id, route_stop_id: twinStop.id, confirm_bonus: true }
  });
  ok('and only when a person confirms it is the credit created', !!paid.data.bonus_id, paid.data);
}

/* =========================================================================
   PHOTOS
   ========================================================================= */
console.log('\n== PHOTOS ==');
{
  const reg = await req('/api/operator/photos', {
    method: 'POST',
    body: { object_key: 'fake/' + stamp + '.jpg', route_stop_id: stopId, content_type: 'image/jpeg', bytes: 12345 }
  });
  eq('photo metadata registered', reg.status, 200);
  const list = await req('/api/operator/photos?date=' + day);
  const mine = list.data.photos.find((p) => p.id === reg.data.photo_id);
  ok('metadata joins the photo to its stop', !!mine && mine.route_stop_id === stopId);
  ok('and to the driver and date', !!mine.driver_id && !!mine.delivery_date);
  ok('the gallery is honest about storage', typeof list.data.storage_bound === 'boolean');

  /* A driver token must never reach the operator gallery. */
  const asDriver = await req('/api/operator/photos', { token: tokenX });
  eq('a driver token cannot read the gallery', asDriver.status, 401);
}

/* =========================================================================
   EXPORT + AUTH
   ========================================================================= */
console.log('\n== RAW EXPORT + AUTH ==');
{
  const manifest = await req('/api/operator/export?entity=ALL');
  ok('export manifest lists the entities', manifest.data.available_entities.length >= 15);
  const csv = await fetch(API + '/api/operator/export?entity=communication_events&format=csv', {
    headers: { Authorization: 'Bearer ' + OP }
  });
  eq('CSV export works', csv.status, 200);
  const text = await csv.text();
  ok('and has a header row', /order_id/.test(text.split('\n')[0]), text.slice(0, 80));

  for (const path of ['/api/operator/standards', '/api/operator/money', '/api/operator/problems',
    '/api/operator/availability?date=' + day, '/api/operator/reviews', '/api/operator/photos',
    '/api/operator/export?entity=orders', '/api/operator/plan?date=' + day]) {
    const noTok = await req(path, { token: null });
    eq('unauthenticated ' + path.split('?')[0], noTok.status, 401);
  }
}

console.log('\n' + (failures ? 'FAILURES: ' + failures + ' (passes: ' + passes + ')' : 'ALL ' + passes + ' OPERATOR-CORE ASSERTIONS PASS'));
process.exit(failures ? 1 : 0);
