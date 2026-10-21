/* Pass 5.0H.1 — the living review sheet, matching, and thank-yous.

   The sheet is EDITED, not appended: a row starts as a Google display name and
   gains the customer, the phone and the household context over time. So the
   things worth testing are the awkward ones — a row changing without becoming a
   second review, a person's decision surviving an automated re-run, and never
   texting a number nobody supplied.

   FAKE DATA ONLY.
     npx wrangler pages dev --port 8788
     node tests/backend/review-sync.test.mjs */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { emptyDays } from '../fixture-day.mjs';

const API = (process.env.API || 'http://127.0.0.1:8788').replace(/\/$/, '');
const ADMIN = process.env.TOKEN || 'local-dev-operator-token-abc123';
const BRIDGE = process.env.BRIDGE || 'local-dev-bridge-secret-change-me';
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const flat = (t) => t.replace(/\s+/g, ' ');

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const call = async (path, opts = {}) => {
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
const asBridge = (p, o = {}) => call(p, { ...o, token: BRIDGE });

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

const SHEET = '1PLACEHOLDERgoogleId2xxxxxxxxxxxxxxxxxxxxxxx';
const TAB = 'Reviewed Customers';
let rowSeq = Number(String(stamp).slice(-8));
/* normalizeName() strips digits — right for real names, fatal for test data
   built from a timestamp, because every run would normalise to the same
   string and every match would read AMBIGUOUS. Unique names are built from
   letters instead. */
const letters = 'abcdefghijklmnopqrstuvwxyz';
const tag = String(stamp).split('').map((d) => letters[Number(d)]).join('');
const nextRow = () => ++rowSeq;
/* Proved empty, not assumed (rc-opsint-2): a stamp-derived far-future day can still be one another
   suite already filled on the gate's shared database. Asked of the server first (tests/fixture-day.mjs). */
const [day] = await emptyDays((path) => call(path).then((r) => r.data), { seed: 10540 });


/* 5.0H.3: the bridge now requires a poll envelope — a poll id and a manifest of
   every "name|date" in the whole sheet read. That is what lets it spot two rows
   for the same reviewer when they land in different chunks, which the old
   per-request check could never do. Building the manifest here is what the
   Apps Script does for real. */
const manifestFor = (rows) => rows
  .map((r) => {
    const n = String((r.values || {})['Google Reviewer Name'] || '')
      .trim().toLowerCase().replace(/\s+/g, ' ');
    const d = String((r.values || {})['Review Confirmed Date'] || '').trim().toLowerCase();
    return n ? n + '|' + d : null;
  })
  .filter(Boolean);
let pollSeq = 0;
const pollEnvelope = (rows) => ({
  poll_id: 'poll_' + stamp + '_' + (++pollSeq),
  chunk_index: 0, chunk_count: 1, total_rows: rows.length,
  manifest: manifestFor(rows)
});

const post = (rows) => asBridge('/api/reviews/bridge', {
  body: { spreadsheet_id: SHEET, sheet_name: TAB, ...pollEnvelope(rows), rows }
});

/* ===================== THE SETUP GUIDE ===================== */
console.log('\n== the setup guide points at the secret that already exists ==');
const setup = read('apps-script/SETUP.md');
ok('it tells the owner to look at the existing file',
  /cat ~\/Desktop\/HSF_BRIDGE_SECRET\.txt/.test(setup));
ok('and says plainly not to make another', /Do not make a new one/i.test(setup));
const genLines = (setup.match(/openssl rand/g) || []).length;
eq('generating a secret appears exactly once', genLines, 1);
ok('and only inside the "if it is missing" branch',
  /Only if the file is missing[\s\S]{0,400}openssl rand/i.test(setup));
ok('one project covers all three sheets', /HSF Operations Bridge/.test(setup));
ok('the review sheet is part of the same setup', /Reviewed Customers/.test(setup));
ok('the guide does not name a stale build', !/4\.7\.1|5\.0D\b/.test(setup));

console.log('\n== one Apps Script project, three sources ==');
const gs = read('apps-script/Code.gs');
const gsFlat = gs.replace(/^\s*\*\s?/gm, '').replace(/\s+/g, ' ');
ok('the order sources are unchanged', /SOURCE_A/.test(gs) && /SOURCE_B/.test(gs));
ok('the review sheet is polled by the same trigger', /pollReviewSource/.test(gs));
ok('from inside pollAllSources', /pollAllSources[\s\S]{0,900}pollReviewSource\(\)/.test(gs));
ok('a review failure cannot break order intake',
  /a problem with it must never delay or break order intake/i.test(gsFlat));
ok('reviews re-send rows because the sheet is edited',
  /a row from March can gain a phone number in August/i.test(gsFlat));
ok('it still never writes to a sheet',
  !/setValue|deleteRow|appendRow/.test(gs.replace(/\/\*\*[\s\S]*?\*\//g, '')));
ok('the mirror has a reviews tab', /REVIEWS \/ THANK-YOUS/.test(read('apps-script/optional-mirror/Mirror.gs')));

/* ===================== IMPORT ONCE ===================== */
console.log('\n== a review row imports once ==');
const rowA = nextRow();
const reviewerA = 'ZZ Reviewer Alpha ' + tag;
const first = await post([{
  row_number: rowA,
  values: {
    'Google Reviewer Name': reviewerA,
    'Related Customer / Order Name': '',
    'Last Name': 'Alpha',
    'Phone': '',
    'Address / Household Context': '',
    'Review Confirmed Date': '2026-08-01',
    'Driver Credited': '',
    '5-Star Bonus Paid?': '',
    'Notes': ''
  }
}]);
eq('the bridge accepts it', first.status, 200);
eq('imported', first.data.imported, 1);
eq('and it cannot be matched yet', first.data.results[0].confidence, 'NO_CANDIDATE');

const again = await post([{
  row_number: rowA,
  values: {
    'Google Reviewer Name': reviewerA, 'Last Name': 'Alpha',
    'Review Confirmed Date': '2026-08-01',
    'Related Customer / Order Name': '', 'Phone': '', 'Address / Household Context': '',
    'Driver Credited': '', '5-Star Bonus Paid?': '', 'Notes': ''
  }
}]);
eq('re-polling an unchanged row imports nothing', again.data.imported, 0);
eq('and reports it unchanged', again.data.unchanged, 1);

/* ===================== A ROW THAT GAINS INFORMATION ===================== */
console.log('\n== a row that gains a phone updates, and does not duplicate ==');
/* Give the reviewer a real completed delivery to be matched against. */
const dv = await call('/api/operator/drivers', {
  body: { display_name: 'ZZ Review Driver ' + tag, training_status: 'READY', driver_tier: 1, issue_device: true }
});
/* 5.0H.12: a driver with no evidenced truck capacity can no longer be
   planned or approved. Real Saturdays record one; so does this fixture. */
await call('/api/operator/trucks', { method: 'POST', token: ADMIN, body: {
  driver_id: dv.data.driver_id, truck_type: 'PICKUP', truck_size: 'THREE_QUARTER',
  capacity_evidence: 'OBSERVED', capacity_juniors: 8,
  evidence_note: 'Test fixture capacity. Not a real measurement.' } });
const driverId = dv.data.driver_id, driverToken = dv.data.device_token;
const custPhone = '(555) 401-' + String(stamp).slice(-4);
const custName = 'ZZ Review Customer ' + tag;

await call('/api/operator/orders', {
  body: {
    source_key: 'rv-' + stamp, customer_name: custName, phone: custPhone,
    address: stamp + ' Review Ln', package: 'SOPHOMORE', service: 'STACKED',
    requested_date: day, source_timestamp: new Date().toISOString()
  }
});
/* The route is built explicitly rather than through the optimizer.

   Letting the planner decide meant another suite's driver could legitimately be
   given this order, and the test would then complete somebody else's delivery
   and be unable to explain why the matcher found no candidate. The planner has
   its own suite; what this one needs is a completed delivery it controls. */
let stopId = null;
const orderId = (await call('/api/operator/orders')).data.orders
  .filter((o) => o.customer_name === custName)[0].id;

const route = await call('/api/operator/routes', {
  body: { route_date: day, driver_id: driverId }
});
const routeId = route.data.route.id;
await call('/api/operator/routes/' + routeId + '/stops', {
  body: { order_id: orderId, stop_sequence: 1 }
});
await approveArrangedDay(call, day);

const detail = await call('/api/operator/routes/' + routeId);
const myStop = (detail.data.stops || []).find((x) => x.customer_name === custName);
stopId = myStop && myStop.id;

ok('the review customer has a delivery', !!stopId);

if (stopId) {
  await fetch(API + '/api/driver/events', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + driverToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ events: [
      { event_id: crypto.randomUUID(), route_stop_id: stopId, event_type: 'PAYMENT', payload: { method: 'CASH' }, occurred_at: new Date().toISOString() },
      { event_id: crypto.randomUUID(), route_stop_id: stopId, event_type: 'COMPLETE', payload: {}, occurred_at: new Date().toISOString() }
    ] })
  });
}

/* The matcher only considers COMPLETED deliveries, so the test must prove the
   completion landed rather than assume it. A silent failure here previously
   showed up much later as an unexplained NO_CANDIDATE. */
let completed = false;
if (stopId) {
  const check = await call('/api/operator/money?date=' + day);
  const all = [].concat(check.data.needs_action_now || [], check.data.reconciled || [],
    check.data.returning_with_driver || []);
  completed = all.some((r) => r.route_stop_id === stopId);
}
ok('and that delivery actually completed', completed, { stopId });

const rowB = nextRow();
const reviewerB = 'ZZ Reviewer Bravo ' + tag;
await post([{
  row_number: rowB,
  values: { 'Google Reviewer Name': reviewerB, 'Review Confirmed Date': '2026-08-02' }
}]);

/* Now the owner fills in the phone — the row changes, the review must not. */
const enriched = await post([{
  row_number: rowB,
  values: {
    'Google Reviewer Name': reviewerB,
    'Related Customer / Order Name': custName,
    'Phone': custPhone,
    'Review Confirmed Date': '2026-08-02'
  }
}]);
eq('the row is updated, not re-imported', enriched.data.updated, 1);
eq('nothing new was imported', enriched.data.imported, 0);
ok('and the match got stronger',
  ['RELATED_CUSTOMER', 'PHONE_EXACT'].includes(enriched.data.results[0].confidence),
  enriched.data.results[0].confidence);

const reviews = await call('/api/operator/reviews?status=ALL');
const forB = (reviews.data.matches || []).filter((r) => r.reviewer_name === reviewerB);
eq('there is exactly one review for that sheet row', forB.length, 1);

/* ===================== A PERSON'S DECISION WINS ===================== */
console.log('\n== an Operator decision survives an automated re-run ==');
const matchLib = read('functions/_lib/review-match.mjs');
ok('operator-confirmed is the top of the hierarchy',
  /1\. a decision an Operator already made\s+— never overridden/.test(flat(matchLib)) ||
  /a decision an Operator already made/.test(flat(matchLib)));
ok('and the code refuses to demote it',
  /An Operator already confirmed this match; automatic evidence cannot change it/.test(matchLib));
ok('a weaker guess can never replace a stronger one', /function isStronger/.test(matchLib));
/* 5.0H.2 restructured this from `if (!current.resolved_by)` into an explicit
   `else if (current.resolved_by)` branch that also surfaces a disagreement.
   The guard is the same promise; preauth-logistics.test.mjs proves it against
   the live endpoint rather than against the source text. */
ok('an operator-resolved match has its own branch',
  /else if \(current\.resolved_by\)/.test(read('functions/api/reviews/bridge.js')));
ok('and the automatic decision cannot move it',
  /A human decided this\. The automatic decision cannot move it/.test(read('functions/api/reviews/bridge.js')));

console.log('\n== the rules that protect people ==');
ok('a phone is never invented', /A PHONE IS NEVER INVENTED/.test(matchLib));
ok('a shared surname does not merge two adults',
  /A SHARED SURNAME OR ADDRESS DOES NOT MAKE TWO PEOPLE THE SAME PERSON/.test(matchLib));
ok('household context raises confidence but asks for confirmation',
  /a shared address and surname can still be a different adult/.test(flat(matchLib)));
ok('an ambiguous match never credits a bonus',
  /AN AMBIGUOUS MATCH NEVER CREDITS A BONUS/.test(matchLib));
ok('the household case is NEEDS_REVIEW, not auto-matched',
  /confidence = 'HOUSEHOLD_AND_NAME';[\s\S]{0,200}/.test(matchLib) &&
  !/AUTO_MATCH = new Set\(\[[^\]]*HOUSEHOLD_AND_NAME/.test(matchLib));

/* ===================== THANK-YOUS ===================== */
console.log('\n== thanking a reviewer ==');
const thanks = await call('/api/operator/thank-reviewer');
eq('the endpoint responds', thanks.status, 200);
const dueB = (thanks.data.due || []).find((t) => t.reviewer_name === reviewerB);
ok('a matched reviewer with a phone is offered', !!dueB,
  (thanks.data.due || []).map((t) => t.reviewer_name));
if (dueB) {
  ok('with the owner’s wording', /Thank you so much for taking the time to leave us a review/.test(dueB.suggested_text));
  ok('and the crew mention', /our high school crew/.test(dueB.suggested_text));
  /* OWNER RULE 2026-10-08: a reviewer has no recorded title, so HSF never guesses Mr./Ms.: the first
     name (the fixture's first word is the marker "ZZ"). */
  ok('addressed by first name, never a guessed Mr.', /^Hi ZZ, /.test(dueB.suggested_text) && !/Mr\.|Ms\./.test(dueB.suggested_text),
     dueB.suggested_text.slice(0, 20));
  eq('it is a thank-you, not a follow-up', dueB.kind, 'THANK_YOU');
}

const unmatched = (thanks.data.needs_match || []).find((t) => t.reviewer_name === reviewerA);
ok('an unmatched reviewer is listed as needing a match', !!unmatched);
ok('and is NOT offered a send action',
  !(thanks.data.due || []).some((t) => t.reviewer_name === reviewerA));

const todayR = await call('/api/operator/today');
/* day-after-1: a matched, good review's thank-you is a THANK-YOU step in the day-after queue (one item per delivery,
   Bray's DAY-AFTER TEXTS), not a TODAY card of its own, so it is never two tasks for one delivery. */
ok('TODAY raises no THANK_REVIEWER card for it any more',
  !(todayR.data.obligations || []).some((o) => o.type === 'THANK_REVIEWER' && dueB && o.entity_id === dueB.review_event_id),
  (todayR.data.obligations || []).map((o) => o.type));
const dayAfter = await call('/api/operator/messages?type=DAY_AFTER');
const thankItem = dueB && (dayAfter.data.items || []).find((i) => i.type === 'THANK_YOU' && i.review_event_id === dueB.review_event_id);
/* Step 3 (referral-followup-1): the first thank-you of the season is the owner's referral ask; a customer already asked
   this season gets the plain thank-you. Either is the owner's wording. */
ok('the thank-you is a day-after item instead, once, with the owner\u2019s wording', !!thankItem &&
  /Thank you so much for taking the time to leave us a review|Thank you so much for the review! Would you be willing to share our information/.test(thankItem.draft || ''),
  (dayAfter.data.items || []).map((i) => i.type));
const matchOb = (todayR.data.obligations || []).find((o) => o.type === 'MATCH_REVIEWER');
ok('and a MATCH_REVIEWER obligation for the unknown one', !!matchOb);

if (dueB) {
  const sent = await call('/api/operator/thank-reviewer', {
    body: { review_event_id: dueB.review_event_id, action: 'SENT', body_text: dueB.suggested_text }
  });
  eq('recording the send works', sent.data.recorded, true);
  const twice = await call('/api/operator/thank-reviewer', {
    body: { review_event_id: dueB.review_event_id, action: 'SENT' }
  });
  eq('recording it twice records once', twice.data.already, true);

  const after = await call('/api/operator/thank-reviewer');
  ok('and it stops being due', !(after.data.due || []).some((t) => t.review_event_id === dueB.review_event_id));
  const dayAfterAfter = await call('/api/operator/messages?type=DAY_AFTER');
  ok('the day-after queue stops offering it',
    !(dayAfterAfter.data.items || []).some((i) => i.type === 'THANK_YOU' && i.review_event_id === dueB.review_event_id));
}

console.log('\n== a poor review never gets the cheerful template ==');
const rowC = nextRow();
const reviewerC = 'ZZ Reviewer Critical ' + tag;
await post([{
  row_number: rowC,
  values: {
    'Google Reviewer Name': reviewerC,
    'Related Customer / Order Name': custName,
    'Phone': custPhone,
    'Rating': '2',
    'Review Confirmed Date': '2026-08-03'
  }
}]);
const thanks2 = await call('/api/operator/thank-reviewer');
const critical = (thanks2.data.due || []).find((t) => t.reviewer_name === reviewerC);
ok('a 2-star reviewer is surfaced', !!critical);
if (critical) {
  eq('as a service follow-up', critical.kind, 'SERVICE_FOLLOW_UP');
  ok('with different words', !/Thank you so much for taking the time/.test(critical.suggested_text));
  ok('that acknowledge the problem', /make it right/.test(critical.suggested_text));
}
const todayC = await call('/api/operator/today');
const critOb = (todayC.data.obligations || []).find(
  (o) => o.type === 'REVIEW_SERVICE_FOLLOW_UP');
ok('and it becomes a follow-up obligation, not a thank-you', !!critOb);

/* ===================== SOURCE HEALTH ===================== */
console.log('\n== the review source appears in source health ==');
const src = await call('/api/operator/sources');
const rev = src.data.sources.find((s) => s.id === 'REVIEW_SOURCE');
ok('REVIEWED CUSTOMERS is listed', !!rev);
eq('with its label', rev && rev.label, 'REVIEWED CUSTOMERS');
ok('and a health state', !!(rev && rev.state));
eq('a review stall is explicitly not blocking', rev && rev.blocking, false);
ok('review counts are reported', !!src.data.review_stats);
ok('the two order sources are still there',
  ['SOURCE_A', 'SOURCE_B'].every((id) => src.data.sources.some((s) => s.id === id)));

console.log('\n== the bonus rules are untouched ==');
const revLib = read('functions/api/operator/reviews.js');
ok('one bonus per delivery still holds', /one bonus per|already credited|route_stop_id/i.test(revLib));
ok('the review bridge needs the bridge secret',
  (await call('/api/reviews/bridge', { token: null, body: { spreadsheet_id: SHEET, rows: [] } })).status === 401);
ok('and the Operator token is not accepted there',
  (await call('/api/reviews/bridge', { body: { spreadsheet_id: SHEET, rows: [] } })).status === 401);

console.log('\n' + (failures
  ? 'REVIEW-SYNC FAILURES: ' + failures
  : 'REVIEW SYNC VERIFIED — ' + passes + ' assertions'));
process.exit(failures ? 1 : 0);
