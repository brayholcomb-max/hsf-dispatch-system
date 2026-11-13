/* Pass 5.0D — durability, training control, and TODAY.

   The claims this pass makes are the kind that must not be taken on trust:
   "your progress survives a crash", "the software never decides who is
   trained", "money that needs you shows up". Each one is asserted against a
   running server here.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/durable-state.test.mjs */

import './_dev-write.mjs';   // a write the dev proxy dropped is resent only when it provably did not land
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

let failures = 0, passes = 0;
let approveSeq = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const req = async (path, opts = {}) => {
  const res = await fetch(API + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.token === null ? {} : { Authorization: 'Bearer ' + (opts.token || ADMIN) }),
      'Content-Type': 'application/json'
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => null) };
};

const stamp = Date.now();
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => req(path).then((r) => r.data), { seed: 10534 });

/* ===================== STATIC GATES ON THE SHIPPED FILES ===================== */
console.log('\n== the Driver app saves without being asked ==');
const appJs = read('app.js');
const shared = read('driver-shared.mjs');
const queue = read('event-queue.mjs');
const opJs = read('operator/operator.js');

ok('every action saves, not just the ones that remembered to',
  /fn\(d\);[\s\S]{0,400}try \{ saveShift\(\); \}/.test(appJs));
ok('a half-typed load count is saved too', /data-loaddraft/.test(appJs) && /loadDrafts/.test(appJs));
ok('and is saved without re-rendering the number pad',
  /draftKey\) \{ setLoadDraft\(draftKey, t\.value\); return; \}/.test(appJs));
ok('the phone records when its progress last changed', /shift\.lastProgressAt = new Date/.test(appJs));
ok('progress is backed up to the server as well', /sharedCheckpoint/.test(appJs));
ok('recovery can put progress back onto a stop', /restoreProgress: function/.test(appJs));
ok('recovery never restores a completed status',
  /status is never restored from a backup/.test(appJs));
ok('a storage failure warns instead of white-screening',
  /Could not save to this phone’s storage/.test(appJs));

console.log('\n== identity survives, and says so when it does not ==');
ok('the device token lives in localStorage, never sessionStorage',
  /localStorage\.setItem\(TOKEN_KEY/.test(shared) && !/sessionStorage/.test(shared));
ok('a revoked phone gets a repair state, not silence',
  /THIS PHONE WAS DISCONNECTED/.test(shared));
ok('  and the repair is to ask again, not to type a code',
  /shared-reconnect/.test(shared) && !/pairCode/.test(shared));
ok('and the downloaded route is NOT wiped when that happens',
  /leave the downloaded route in place/.test(shared));
ok('the queue reports an unauthorized device', /unauthorized: true/.test(queue));
ok('persistent storage is requested at pairing', /requestPersistentStorage\(\)/.test(shared));
/* The wording moved into a fold in 5.0H.36 — it is reference, not instruction,
   and it was competing with the button a driver came to press. What must
   survive is the MEANING: that the route lives on this phone, and that the
   phone can clear it. Asserting the old shouty literal would have pinned the
   typography rather than the promise. */
ok('and the driver is told, in plain words, that the route lives on this phone',
  /saved on this phone/i.test(shared));
ok('and warned that the phone can clear it',
  /may clear it if storage runs low/i.test(shared));
ok('and told how to stop that happening',
  /Keep the app installed from the Home Screen/i.test(shared));
ok('checkpoints are coalesced rather than queued one per tap',
  /latest-wins state, so it is coalesced/.test(shared));

console.log('\n== the Operator app ==');
ok('TODAY is the default screen', /screen: 'today'/.test(opJs));
ok('there is no LOCK NOW: no PIN to lock behind (5.0H.134)', !/data-act="lock-now"/.test(opJs));
ok('SIGN OUT OF THIS PHONE revokes on the server first', /Revoke this phone's own record first/.test(opJs));
ok('an unsent order is kept and labelled', /UNSAVED DRAFT/.test(opJs));
ok('an offline write is refused, not faked', /the order was NOT sent/.test(opJs));
ok('a repeated tap on any action is dropped', /lastOpTap/.test(opJs));
ok('destructive actions confirm once', /function openConfirm/.test(opJs));
ok('approving a plan confirms', /Approve and send all routes\?/.test(opJs));
ok('training is marked by hand, not concluded', /mark-needs-training/.test(opJs) && /mark-trained/.test(opJs));

/* ===================== TRAINING IS THE OWNER'S CALL ===================== */
console.log('\n== training status is a decision, never an inference ==');
const mk = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Trainee ' + stamp, training_status: 'NEEDS_TRAINING', driver_tier: 3, issue_device: true }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await req('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: mk.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const traineeId = mk.data.driver_id;
const traineeToken = mk.data.device_token;
eq('a driver starts where the operator put them', mk.status, 200);

const passed = await req('/api/operator/roster', {
  body: { driver_id: traineeId, training_result: 'PASS', note: 'supervised delivery went fine' }
});
eq('a supervised PASS is accepted', passed.status, 200);
eq('and changes NOTHING about training status', passed.data.training_status, 'NEEDS_TRAINING');
eq('and says so explicitly', passed.data.status_changed, false);

const rosterAfter = await req('/api/operator/roster');
const stillNeeds = rosterAfter.data.drivers.find((d) => d.id === traineeId);
eq('the roster agrees', stillNeeds.training_status, 'NEEDS_TRAINING');

const marked = await req('/api/operator/roster', {
  body: { driver_id: traineeId, training_status: 'READY', note: 'Owner confirmed trained' }
});
eq('MARK TRAINED works', marked.status, 200);
const rosterReady = await req('/api/operator/roster');
eq('and takes effect immediately',
  rosterReady.data.drivers.find((d) => d.id === traineeId).training_status, 'READY');

const history = await req('/api/operator/export?entity=training_events');
const mine = history.data.rows.filter((r) => r.driver_id === traineeId);
ok('the supervised result is kept as history', mine.some((r) => r.event_type === 'RESULT_PASS'), mine.length);
ok('and so is the owner decision, with an actor',
  mine.some((r) => r.event_type === 'STATUS_CHANGE' && r.to_status === 'READY' && !!r.created_by));

const demoted = await req('/api/operator/roster', {
  body: { driver_id: traineeId, training_status: 'NEEDS_TRAINING', note: 'changed my mind' }
});
eq('MARK NEEDS TRAINING works too', demoted.status, 200);
ok('and reports which assigned routes now need review',
  Array.isArray(demoted.data.routes_needing_review));

/* TRAINING IS A PREFERENCE, NEVER AN EXCLUSION (owner 2026-10-17: "That clear shouldn't exist"). A driver not
   marked trained is never called "not for a solo route"; if he has not delivered yet his first routes are said. */
await req('/api/operator/availability', { body: { confirm_unusual_day: true, /* LC1.1: a fixture Saturday is years out on purpose. */  date: day, ask_all: true, requested_start: '08:00', estimated_end: '15:00' } });
await req('/api/operator/availability', { body: { date: day, driver_id: traineeId, response: 'YES' } });
const plan = await req('/api/operator/plan?date=' + day);
const top = (plan.data.top_drivers || []).find((t) => t.driver_id === traineeId);
if (top) {
  ok('an untrained driver is offered, never flagged "not for a solo route"',
    !/solo route/i.test(top.reason + ' ' + (top.all_reasons || []).join(' ')), top.reason);
  ok('  and his first routes are said: ride-along with Lyle',
    /first routes: ride-along with Lyle/.test((top.all_reasons || []).join(' ')), top.all_reasons);
} else {
  ok('an untrained driver is not pushed out by a penalty (others simply rank higher)',
    !(plan.data.top_drivers || []).some((t) => /solo route/i.test((t.all_reasons || []).join(' '))), plan.data.top_drivers);
}

/* ===================== CHECKPOINTS ===================== */
console.log('\n== server checkpoints ==');
const dv = await req('/api/operator/drivers', {
  body: { display_name: 'Fake Ckpt Driver ' + stamp, training_status: 'READY', driver_tier: 1, issue_device: true }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await req('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const driverId = dv.data.driver_id, driverToken = dv.data.device_token;

await req('/api/operator/orders', {
  body: {
    source_key: 'ck-' + stamp, customer_name: 'Fake Checkpoint ' + stamp,
    phone: '(555) 077-' + String(stamp).slice(-4), address: stamp + ' Checkpoint Way',
    package: 'SOPHOMORE', service: 'STACKED', requested_date: day,
    source_timestamp: new Date().toISOString()
  }
});
await req('/api/operator/availability', { body: { date: day, driver_id: driverId, response: 'YES' } });
const g = await req('/api/operator/plan?date=' + day);
ok('a plan is produced for the checkpoint day', !!g.data.plan, g.data.reason);

let routeId = null, stopId = null;
if (g.data.plan) {
  await req('/api/operator/plan', {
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
        driver_id: a.driver_id, stops: a.stops.map((x) => ({ order_id: x.order_id }))
      })),
      objective: g.data.plan.objective, engine: g.data.plan.engine
    }
  });
  const routes = await req('/api/operator/routes?date=' + day);
  const mineRoute = routes.data.routes.find((r) => r.driver_id === driverId);
  if (mineRoute) {
    routeId = mineRoute.id;
    const detail = await req('/api/operator/routes/' + routeId);
    stopId = (detail.data.stops[0] || {}).id;
  }
}
ok('the checkpoint driver has a route to work', !!routeId);

if (routeId) {
  const ck = (seq, extra) => req('/api/driver/checkpoint', {
    token: driverToken,
    body: {
      route_id: routeId, route_stop_id: stopId, checkpoint_type: 'COUNT', sequence: seq,
      client_updated_at: new Date(stamp + seq * 1000).toISOString(),
      state: { step: 'count', pieces_total: 40 + seq, loads: [20, 20 + seq], ...(extra || {}) }
    }
  });

  const first = await ck(1);
  eq('a checkpoint is stored', first.data.stored, true);
  const replay = await ck(1);
  eq('replaying the same sequence stores nothing new', replay.data.stored, false);
  eq('and is reported as a duplicate rather than an error', replay.data.duplicate, true);

  await ck(2);
  const latest = await req('/api/driver/checkpoint', { token: driverToken });
  eq('the latest checkpoint is the newest sequence', latest.data.checkpoint.sequence, 2);
  eq('the count survived the round trip', latest.data.checkpoint.state.pieces_total, 42);

  /* Privacy: a checkpoint is not a side door around the route contract. */
  const leaky = await req('/api/driver/checkpoint', {
    token: driverToken,
    body: {
      route_id: routeId, route_stop_id: stopId, checkpoint_type: 'STEP', sequence: 3,
      client_updated_at: new Date().toISOString(),
      state: {
        step: 'navigate',
        future_customer_name: 'Should Not Persist',
        future_phone: '5551234567',
        upcoming_stops: [{ name: 'Nor This', address: '9 Secret Ln' }]
      }
    }
  });
  eq('an over-sharing checkpoint is still accepted', leaky.status, 200);
  const after = await req('/api/driver/checkpoint', { token: driverToken });
  const st = after.data.checkpoint.state;
  ok('but future-customer detail is dropped, not stored',
    !st.future_customer_name && !st.future_phone && !st.upcoming_stops, Object.keys(st));

  /* Another driver's route is not a place to write. */
  const other = await req('/api/operator/drivers', {
    body: { display_name: 'Fake Other ' + stamp, training_status: 'READY', driver_tier: 2, issue_device: true }
  });
  /* 5.0H.12: a driver with no evidenced truck capacity can no longer be
     planned or approved. Real Saturdays record one; so does this fixture. */
  await req('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
    driver_id: other.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
    capacity_evidence: 'OBSERVED', capacity_juniors: 8,
    evidence_note: 'Test fixture capacity. Not a real measurement.' } });
  const intruder = await req('/api/driver/checkpoint', {
    token: other.data.device_token,
    body: {
      route_id: routeId, route_stop_id: stopId, checkpoint_type: 'STEP', sequence: 99,
      client_updated_at: new Date().toISOString(), state: { step: 'navigate' }
    }
  });
  eq('a different driver cannot checkpoint onto this route', intruder.status, 400);

  const noAuth = await req('/api/driver/checkpoint', {
    token: null,
    body: { route_id: routeId, checkpoint_type: 'STEP', sequence: 5, client_updated_at: new Date().toISOString(), state: {} }
  });
  eq('and an unpaired phone cannot either', noAuth.status, 401);
}

/* ===================== TODAY ===================== */
console.log('\n== TODAY only shows what actually needs a human ==');
const today = await req('/api/operator/today?date=' + day);
eq('TODAY responds', today.status, 200);
ok('it returns a needs-you list', Array.isArray(today.data.needs_you));
ok('the daily text reminder is there',
  today.data.needs_you.some((n) => n.type === 'CHECK_TEXTS'));
/* The badge counts real work only. The list itself is capped, so the badge is
   (shown actionable + hidden actionable) and never includes a standing
   reminder. */
const shownActionable = today.data.needs_you.filter((n) => n.severity !== 'INFO').length;
/* Every band overflows separately (5.0H.2), and under date-scoped orders
   (0018) the APPROVALS band can genuinely overflow too — one pending day per
   distinct effective date. The badge = shown + hidden actionable + hidden
   approvals; the reminder band still never counts. */
eq('a reminder never inflates the badge',
  today.data.needs_count,
  shownActionable + (today.data.needs_more || 0) + (today.data.needs_more_approvals || 0));
ok('and the standing reminder is never truncated away',
  today.data.needs_you.some((n) => n.severity === 'INFO'));
ok('no card is raised for a delivery that simply completed',
  !today.data.needs_you.some((n) => /COMPLETE|ETA_SENT|ROUTE_SYNC/.test(n.type)),
  today.data.needs_you.map((n) => n.type));
/* WORST FIRST — WITHIN EACH BAND.

   The list is deliberately banded: approvals and customer messages first
   (somebody is standing still waiting for one), then everything else worst
   first, then standing reminders. A flat severity sort across the whole list
   was the old assumption, and it only held while approvals happened to be the
   highest-severity things on the screen. The promise the screen actually makes
   is that nothing urgent hides below something routine IN THE SAME BAND. */
const bandOf = (n) => {
  const approval = ['DRIVER_PHONE_NEEDS_APPROVAL', 'OPERATOR_PHONE_NEEDS_APPROVAL',
                    'CUSTOMER_MESSAGE_ACK', 'CUSTOMER_MESSAGE_DAY_BEFORE'];
  if (approval.indexOf(n.type) !== -1) return 0;
  return n.severity === 'INFO' ? 2 : 1;
};
ok('the bands stay in order', today.data.needs_you.every((n, i, arr) =>
  i === 0 || bandOf(arr[i - 1]) <= bandOf(n)),
  today.data.needs_you.map((n) => n.type + ':' + bandOf(n)));
/* THE APPROVALS BAND ORDERS BY KIND, NOT BY SEVERITY — DELIBERATELY.

   This asserted that severity never increases within a band, which is right for
   the actionable band and wrong for the approvals one. `today.js` sorts
   approvals by APPROVAL_PRIORITY: an operator phone waiting to be approved
   comes first because it stops somebody working, ahead of a day-before customer
   message that happens to be tagged CRITICAL.

   The old assertion therefore failed only when both kinds were present at once
   — intermittently, on data, which is why it read like pollution. The screen's
   real promise is that each band has ONE deliberate order and nothing urgent
   hides below something routine; that is what is checked now, per band. */
const APPROVAL_ORDER = {
  DRIVER_PHONE_NEEDS_APPROVAL: 0, OPERATOR_PHONE_NEEDS_APPROVAL: 0,
  CUSTOMER_MESSAGE_DAY_BEFORE: 1, CUSTOMER_MESSAGE_ACK: 2
};
ok('approvals are ordered by what blocks work, not by tag',
  today.data.needs_you.every((n, i, arr) => {
    if (i === 0 || bandOf(n) !== 0 || bandOf(arr[i - 1]) !== 0) return true;
    const rank = (x) => APPROVAL_ORDER[x.type] === undefined ? 3 : APPROVAL_ORDER[x.type];
    return rank(arr[i - 1]) <= rank(n);
  }),
  today.data.needs_you.filter((n) => bandOf(n) === 0).map((n) => n.type).slice(0, 6));

ok('and elsewhere the hardest items sort first inside each band',
  today.data.needs_you.every((n, i, arr) => {
    const rank = { CRITICAL: 0, HARD: 1, WARN: 2, INFO: 3 };
    if (i === 0) return true;
    if (bandOf(arr[i - 1]) !== bandOf(n)) return true;
    if (bandOf(n) === 0) return true;           // ordered by kind, checked above
    return rank[arr[i - 1].severity] <= rank[n.severity];
  }),
  today.data.needs_you.map((n) => n.type + ':' + n.severity).slice(0, 8));
ok('it reports the day’s routes and progress',
  Array.isArray(today.data.routes) && !!today.data.progress);

const todayNoAuth = await fetch(API + '/api/operator/today');
eq('TODAY is not readable without a credential', todayNoAuth.status, 401);

/* ===================== PUSH: FOUNDATION, HONESTLY LABELLED ===================== */
console.log('\n== push notifications are stored but not promised ==');
const sub = await req('/api/operator/push-subscription', {
  body: {
    endpoint: 'https://example.invalid/push/' + stamp,
    keys: { p256dh: 'fake-public-key', auth: 'fake-auth-secret' },
    categories: ['UNPAID_OR_MISMATCH', 'NOT_A_REAL_CATEGORY']
  }
});
eq('a subscription can be stored', sub.status, 200);
/* 5.0H.64 — ONE CATEGORY IS NOW ACTUALLY DELIVERED.
   This asserted NOT_YET_IMPLEMENTED, which was the right thing to assert while
   nothing was delivered: an enable button that produces no alerts teaches the
   owner to distrust the app. `CUSTOMER_FOLLOW_UP_DUE` now arrives, so the
   endpoint says what it delivers rather than what it does not. */
/* notify-lyle-1 / ops-lane-1 (owner 2026-10-05): what a phone hears is no longer one fixed category
   but the OWNER'S RULES (notify-rules.mjs: each kind on/off, to whom, quiet hours). The follow-up
   push itself was retired in OCP1. The endpoint still names what it delivers, and now that is the
   rule set; a fixed category name here would be the untrue answer. */
eq('the API names what it actually delivers: the owner\'s rules', sub.data.delivery, 'OWNER_RULES');
ok('an unknown category is dropped rather than stored',
  !sub.data.categories.includes('NOT_A_REAL_CATEGORY'), sub.data.categories);
ok('a real category is kept', sub.data.categories.includes('UNPAID_OR_MISMATCH'));

const again = await req('/api/operator/push-subscription', {
  body: {
    endpoint: 'https://example.invalid/push/' + stamp,
    keys: { p256dh: 'fake-public-key-2', auth: 'fake-auth-2' }
  }
});
eq('re-subscribing the same phone updates rather than stacking', again.data.updated, true);

const list = await req('/api/operator/push-subscription');
const row = list.data.subscriptions.find((r) => r.id === sub.data.subscription_id);
ok('the subscription is listed', !!row);
ok('but the phone keys are never handed back',
  row && row.p256dh === undefined && row.auth === undefined, Object.keys(row || {}));

const off = await req('/api/operator/push-subscription?endpoint=' +
  encodeURIComponent('https://example.invalid/push/' + stamp), { method: 'DELETE' });
eq('and it can be turned off', off.data.unsubscribed, true);

/* AND THE ENABLE CONTROL EXISTS — but the rules it must obey do not change.
   The reason this test used to forbid the button was that promising alerts that
   never arrive is worse than having none. Now they arrive, so what matters is
   HOW it asks. */
/* P4 renamed the button to what it does on THIS phone; the rule is unchanged. */
/* notify-lyle-1 renamed it again, to the words the owner's setup steps use (TURN ON NOTIFICATIONS),
   and put it one tap from anywhere (the header Alerts button). Same control, id notifOn. */
ok('the Operator app offers an enable-notifications control',
  /id="notifOn">'[\s\S]{0,80}'TURN ON NOTIFICATIONS'/.test(opJs) && /id="alertsBtn"/.test(read('operator/index.html')));
ok('  and only asks for permission on an explicit tap',
  /onBtn = el\('notifOn'\)[\s\S]{0,200}addEventListener\('click'[\s\S]{0,900}requestPermission/.test(opJs),
  'permission is requested outside a click handler');
ok('  never on page load',
  !/^\s*Notification\.requestPermission\(\)/m.test(opJs), 'a bare requestPermission call exists');
ok('  it explains the iPhone Home Screen requirement rather than failing silently',
  /Home Screen app/.test(opJs), null);
/* notify-deeplink-1 (owner 2026-10-11) changed this on purpose: the notification says who it is about by FIRST name (or the
   recorded Mr./Ms. + last name), because a lock screen that says "something needs you" is not a task. What it never carries is
   the sensitive detail: no phone number, no address, no amount. */
ok('  and says what the notification carries: a first name, and never a number, an address or an amount',
  /names the driver or the customer by first name[\s\S]{0,160}never a phone number, an address or an amount/.test(opJs), null);
ok('  while making clear the work stays on TODAY either way',
  /stays on TODAY/.test(opJs), null);

console.log('\n' + (failures
  ? 'DURABLE-STATE FAILURES: ' + failures
  : 'DURABLE STATE VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
