/* OCP1 — IS A CUSTOMER'S PROMISE GETTING TIGHT? (2026-09-22)
 *
 * The rules in promise-risk.mjs, as pure functions. Close slack is the promise's window end minus
 * the forecast FINISH; the window's start is only the earliest arrival (an early driver waits).
 * Thresholds are the owner's starting policy: >30 normal, ≤30 attention, ≤20 push, ≤5 urgent,
 * <0 projected miss; a customer update is prepared past 5 minutes over, never sent.
 *
 *   node tests/backend/promise-risk.test.mjs
 */
import { readFileSync } from 'node:fs';
import { closeSlack, rawLevel, nextLevel, customerUpdateDraft, PROMISE_POLICY, LEVELS, rankOf }
  from '../../functions/_lib/promise-risk.mjs';
import { reproject } from '../../functions/_lib/reprediction.mjs';

let failures = 0, passes = 0;
const ok = (l, c, x) => { if (!c) { failures++; console.log('FAIL ' + l + (x !== undefined ? '  ' + JSON.stringify(x) : '')); } else { passes++; console.log('PASS ' + l); } };
const eq = (l, a, b) => ok(l + '  got=' + JSON.stringify(a), JSON.stringify(a) === JSON.stringify(b), { expected: b });
const M = (h, m = 0) => h * 60 + m;

/* One stop promised 2–3, 45 minutes of work. Finishing at 3:00 exactly keeps it. */
const stop = { time_commitment: '2-3', planned_arrival_min: M(14), planned_departure_min: M(14, 45) };
const slackAt = (arrival) => closeSlack(stop, arrival).slack;

console.log('\n== the levels, from the owner’s starting policy ==');
eq('1. more than 30 minutes to spare is normal (promised 1-3, finishing 1:55)',
   rawLevel(closeSlack({ time_commitment: '1-3', planned_arrival_min: M(13), planned_departure_min: M(13, 45) }, M(13, 10)).slack), 'NORMAL');
eq('   (an early driver waits: arriving 1:50 finishes 2:45, 15 minutes to spare)', slackAt(M(13, 50)), 15);
eq('   40 minutes to spare → NORMAL', rawLevel(40), 'NORMAL');
eq('2. 25 minutes → ATTENTION', rawLevel(25), 'ATTENTION');
eq('3. 15 minutes → PUSH', rawLevel(15), 'PUSH');
eq('4. 3 minutes → URGENT', rawLevel(3), 'URGENT');
eq('5. negative slack → PROJECTED MISS', rawLevel(-2), 'MISS');
eq('   boundaries are inclusive where the owner said ≤', [rawLevel(30), rawLevel(20), rawLevel(5), rawLevel(0)],
   ['ATTENTION', 'PUSH', 'URGENT', 'URGENT']);
eq('   the thresholds live in one place', [PROMISE_POLICY.ATTENTION_AT_MIN, PROMISE_POLICY.PUSH_AT_MIN,
   PROMISE_POLICY.URGENT_AT_MIN, PROMISE_POLICY.CUSTOMER_UPDATE_OVER_MIN], [30, 20, 5, 5]);

console.log('\n== 6. a route that recovers clears the alert ==');
eq('URGENT, then 45 minutes to spare → NORMAL', nextLevel('URGENT', 45), 'NORMAL');
eq('MISS, then 12 minutes to spare → PUSH (eases one clear step at a time)', nextLevel('MISS', 12), 'PUSH');

console.log('\n== 7. threshold jitter is not a storm ==');
{
  let level = 'NORMAL';
  const seen = [];
  for (const s of [19, 21, 19, 22, 19, 21, 23, 19]) { level = nextLevel(level, s); seen.push(level); }
  eq('19 → 21 → 19 → 22 … stays one state', [...new Set(seen)], ['PUSH']);
  eq('  and eases only once clearly better (26 > 20 + 5)', nextLevel('PUSH', 26), 'ATTENTION');
  eq('  worse is immediate', nextLevel('ATTENTION', 19), 'PUSH');
}

console.log('\n== 8. the window start is an ARRIVAL bound: early is never a violation ==');
{
  const cs = closeSlack(stop, M(13, 20));   // forty minutes early
  eq('the driver waits until 2:00', cs.effective_arrival, M(14));
  eq('  and waits 40 minutes', cs.waits_minutes, 40);
  ok('  and it is not a risk at all', rawLevel(cs.slack) !== 'MISS', cs);
  /* And the live projection walks forward the same way: an early morning waits at the kerb. */
  const r = reproject([
    { route_stop_id: 'a', order_id: 'a', stop_sequence: 1, status: 'PENDING',
      planned_arrival_min: M(9), planned_departure_min: M(9, 45), actual_arrival_min: M(8, 20), actual_departure_min: M(9, 5) },
    { route_stop_id: 'b', order_id: 'b', stop_sequence: 2, status: 'PENDING', time_commitment: '10-11',
      planned_arrival_min: M(10), planned_departure_min: M(10, 45) }
  ], { nowMin: M(9, 6) });
  const b = r.stops.find((x) => x.route_stop_id === 'b');
  eq('  the projection waits for the window instead of arriving at 9:20', b.projected_arrival_min, M(10));
  eq('  so the promise is kept, not "too early"', b.promise_kept, true);
  ok('  while the driver is still reported as ahead of plan', r.running_behind_minutes < 0, r.running_behind_minutes);
}

console.log('\n== 9. finishing after the close is always a violation ==');
{
  const cs = closeSlack(stop, M(14, 20));          // arrives inside the window, finishes 3:05
  eq('arriving inside the window is not enough: finish 3:05 → 5 minutes over', cs.slack, -5);
  eq('  → PROJECTED MISS', rawLevel(cs.slack), 'MISS');
  eq('  a soft preference is not a promise and never measured', closeSlack({ ...stop, time_commitment: '' , time_window: 'AFTERNOON' }, M(19)), null);
}

console.log('\n== the customer update is prepared, never sent ==');
{
  eq('inside the promise: no update', customerUpdateDraft({ customerName: 'Pat Smith', forecastArrivalMin: M(14, 5), minutesOver: 0 }).needed, false);
  eq('a few minutes over: watched, not texted', customerUpdateDraft({ customerName: 'Pat Smith', forecastArrivalMin: M(14, 20), minutesOver: 4 }).reason, 'WATCHING');
  const d = customerUpdateDraft({ customerName: 'Pat Smith', customerTitle: 'Mr.', forecastArrivalMin: M(15, 17), minutesOver: 22, actor: 'OPERATOR' });
  ok('more than 5 minutes over: a draft', d.needed && typeof d.text === 'string', d);
  ok('  from the person who will send it', /this is Lyle with High School Firewood/.test(d.text), d.text);
  ok('  with an honest, rounded estimate — not an invented exact minute', /around 3:20 PM/.test(d.text), d.text);
  /* SUPERSEDED POLICY (owner rule 2026-09-25). This asserted "first name only: HSF never guesses a
     Mr. or Mrs." The owner has since ruled that every customer contact is addressed as Mr. + LAST
     name, never the first name, and never with an invented last name (customer-name.mjs). */
  ok('  a RECORDED Mr. + last name, never the first name', /^Hi Mr\. Smith, /.test(d.text) && !/\bPat\b/.test(d.text), d.text);
  const dNo = customerUpdateDraft({ customerName: 'Pat Smith', forecastArrivalMin: M(15, 17), minutesOver: 22, actor: 'OPERATOR' });
  ok('  with NO recorded title: the first name, never a guessed Mr.', /^Hi Pat, /.test(dNo.text) && !/Mr\.|Smith/.test(dNo.text), dNo.text);
  const noLast = customerUpdateDraft({ customerName: 'Pat', forecastArrivalMin: M(15, 17), minutesOver: 22, actor: 'OPERATOR' });
  /* owner rule 2026-10-05, first name only when no reliable title; matches live since 38ebb0a: a first name alone is a draft greeted by that first name. */
  ok('  first name only: a draft greeted by the first name, no title, no invented surname',
     noLast.needed && /^Hi Pat, this is Lyle with High School Firewood\. /.test(String(noLast.text)) && noLast.reason === 'OUTSIDE_PROMISE', noLast);
  ok('  and no "Mr."/"Ms." when no title is stored', !/\b(Mr|Ms|Mrs)\.|\bMiss\b/.test(String(noLast.text)), noLast.text);
  const noName = customerUpdateDraft({ customerName: '', forecastArrivalMin: M(15, 17), minutesOver: 22, actor: 'OPERATOR' });
  ok('  an empty name: no draft, and the card says CUSTOMER LAST NAME NEEDED',
     noName.needed && noName.text === null && noName.reason === 'LAST_NAME_NEEDED' &&
     noName.blocked_reason === 'CUSTOMER LAST NAME NEEDED', noName);
  eq('  a title recorded on the order is kept', /^Hi Mrs\. Smith, /.test(customerUpdateDraft({ customerName: 'Pat Smith',
     customerTitle: 'Mrs.', forecastArrivalMin: M(15, 17), minutesOver: 22, actor: 'OPERATOR' }).text), true);
  ok('  no em dash in a customer draft', !/—/.test(d.text), d.text);
  eq('  and it does not send itself', d.sends_itself, false);
  eq('Bray signs as Bray', /this is Bray with/.test(customerUpdateDraft({ customerName: 'Pat Smith', forecastArrivalMin: M(15), minutesOver: 9, actor: 'BRAY' }).text), true);
  const stale = customerUpdateDraft({ customerName: 'Pat', forecastArrivalMin: M(15), minutesOver: 30, stale: true });
  ok('a forecast resting on an old report gives the customer no time: call the driver first',
     stale.needed && stale.text === null && stale.reason === 'CALL_THE_DRIVER_FIRST', stale);
}

console.log('\n== no stale "last told" dependency ==');
{
  const src = readFileSync(new URL('../../functions/_lib/promise-risk.mjs', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  ok('promise-risk reads no last-told field', !/last_?told|lastToldEta|customer_message_snapshots/i.test(src));
  const ev = readFileSync(new URL('../../functions/_lib/operator-events.mjs', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  ok('  and neither does the event engine', !/last_?told|lastToldEta/i.test(ev));
  /* THE DAY-BEFORE PROMISE IS NOT "LAST TOLD" (CUSTOMER PROMISE 2, 2026-09-25). The owner's rule:
     once Lyle sends the day-before text, the window in it is the customer's promise and the day
     is measured against it; "what they were last told" (a driver's ETA text, a typed time) must
     never decide anything. So the event engine may read the day-before snapshot, and only the
     promised window in it — never the message text and never an ETA. One query, these columns. */
  const snapReads = ev.match(/FROM customer_message_snapshots[\s\S]{0,400}?`/g) || [];
  const snapSelects = ev.match(/SELECT[^`]*?FROM customer_message_snapshots/g) || [];
  ok('  the event engine reads the day-before promise in one place only', snapReads.length === 1, snapReads.length);
  ok('  and only the promised window from it', snapSelects.length > 0 &&
     snapSelects.some((q) => /range_start_min/.test(q) && /range_end_min/.test(q)) &&
     snapSelects.every((q) => !/body_text|estimate|told|planned_arrival/i.test(q)), snapSelects);
  ok('  and neither sends a customer message', !/sendSms|twilio/i.test(src + ev));
  /* CL1 CHANGED WHAT THE ENGINE MAY READ, AND WHAT IT STILL MAY NOT.
   *
   * The engine now reads one thing out of `communication_events`: whether a person confirmed
   * sending this customer the running-late text, so the same draft is not offered again on every
   * refresh. That is dedupe and a record, and it is the whole reason the loop can close.
   *
   * The invariant that matters is unchanged and is asserted directly: the RISK ITSELF — the
   * slack, the level, the decision to raise a card — is computed only from the approved promise
   * and the current forecast. `promise-risk.mjs` still touches no message history at all, and the
   * engine reads it only for CUSTOMER_UPDATE_SENT. */
  ok('  the risk math itself reads no message history',
     !/communication_events|customer_message_snapshots/i.test(src));
  const commReads = (ev.match(/communication_events/g) || []).length;
  const updateReads = (ev.match(/CUSTOMER_UPDATE_SENT/g) || []).length;
  ok('  and the engine reads message history only to know the customer was already told',
     commReads > 0 && updateReads > 0 && commReads <= updateReads, { commReads, updateReads });
  /* The two calls that decide a risk, read literally: neither is handed anything about a
     message. `closeSlack` gets the promise and the forecast; `nextLevel` gets the previous level
     and the slack. */
  const calls = (ev.match(/(closeSlack|nextLevel)\([^)]*\)/g) || []);
  ok('  the calls that decide a risk take the promise and the forecast, nothing else',
     calls.length >= 2 && calls.every((c) => !/told|sent|communication/i.test(c)), calls);
}
eq('levels are ordered worst last', LEVELS.map(rankOf), [0, 1, 2, 3, 4]);

console.log(`\nPASSED ${passes}   FAILED ${failures}`);
process.exit(failures ? 1 : 0);
