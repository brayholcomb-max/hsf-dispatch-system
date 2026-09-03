/* PASS 5.0H.44 — does the plan notice that the day has gone sideways?
 *
 * The failure this exists to prevent is specific and it has a phone call in it.
 * The Millers are promised 2:15 on Thursday. On Saturday the first load takes
 * twenty minutes longer to stack, the second customer is not home, and by
 * eleven o'clock nothing about 2:15 is true any more. Nobody noticed, because
 * the only number in the system was the one written on Thursday. The first
 * person to find out was the customer, at 3:40, on the phone.
 *
 * So the tests here are mostly about a single question: at eleven o'clock, does
 * the system know?
 *
 * And a second question that matters just as much — does it know without
 * changing anything? A projection is not an approval. Nothing here may create a
 * route version, move a stop, or reassign a driver.
 *
 * No network, no database.
 *   node tests/backend/reprediction.test.mjs
 */

import { reproject, actualsFromEvents, eventMinutes, clockFromMinutes,
         minutesFromClock, BASIS, LATE_THRESHOLD_MINUTES, SERIOUS_LATE_MINUTES }
  from '../../functions/_lib/reprediction.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const M = (h, m) => h * 60 + (m || 0);

/* A four-stop Saturday, planned. 55 minutes a Junior, a little driving. */
const baseline = () => ([
  { route_stop_id: 's1', order_id: 'o1', name: 'Alvarez', stop_sequence: 1,
    status: 'PENDING', load_index: 1,
    planned_arrival_min: M(9, 0), planned_departure_min: M(9, 55) },
  { route_stop_id: 's2', order_id: 'o2', name: 'Boyd', stop_sequence: 2,
    status: 'PENDING', load_index: 1,
    planned_arrival_min: M(10, 10), planned_departure_min: M(11, 5) },
  { route_stop_id: 's3', order_id: 'o3', name: 'Chen', stop_sequence: 3,
    status: 'PENDING', load_index: 2,
    planned_arrival_min: M(12, 30), planned_departure_min: M(13, 25) },
  /* The Millers said 2-3 and the approved plan keeps that promise: arrive at
     2:00, finish at 2:55, entirely inside the hour. The promise is only broken
     later, by the day, which is the thing being tested.

     (An earlier version of this fixture had them planned 2:15-3:10 — which
     BREAKS 2-3 under the service-contained rule, because the driver is still
     unloading at 3:10. The checker was right and the fixture was wrong.) */
  { route_stop_id: 's4', order_id: 'o4', name: 'Miller', stop_sequence: 4,
    status: 'PENDING', load_index: 2, time_commitment: '2-3',
    planned_arrival_min: M(14, 0), planned_departure_min: M(14, 55) }
]);

const withActual = (stops, id, arrive, depart, status) => stops.map((s) =>
  s.route_stop_id === id
    ? { ...s, actual_arrival_min: arrive, actual_departure_min: depart,
        status: status || 'COMPLETE' }
    : s);

/* ======================================================================
   1. NOTHING HAS HAPPENED YET
   ====================================================================== */
console.log('\n== before the day starts, the plan is the projection ==');
{
  const r = reproject(baseline(), { nowMin: M(7, 30) });
  eq('every stop still reads as planned', r.stops.filter((s) => s.basis === BASIS.PLANNED).length, 4);
  eq('nothing is late', r.running_behind_minutes, 0);
  eq('the day is on track', r.running_state, 'ON_TRACK');
  eq('nobody is done', r.stops_done, 0);
  eq('the projected finish matches the planned finish', r.projected_finish, r.planned_finish);
  eq('and no promise is in danger', r.promises_at_risk.length, 0);
}

/* ======================================================================
   2. THE DAY IS RUNNING LATE — THE WHOLE POINT
   ====================================================================== */
console.log('\n== an hour behind at the second stop ==');
{
  /* Left the barn late and the first stop overran: arrived 9:40, left 10:50. */
  const stops = withActual(baseline(), 's1', M(9, 40), M(10, 50));
  const r = reproject(stops, { nowMin: M(10, 55) });

  const s1 = r.stops.find((s) => s.route_stop_id === 's1');
  eq('a reported stop reads as fact, not a guess', s1.basis, BASIS.ACTUAL);
  eq('and its lateness is measured against the plan', s1.delta_minutes, 40);

  const s2 = r.stops.find((s) => s.route_stop_id === 's2');
  eq('the next stop is projected, not planned', s2.basis, BASIS.PROJECTED);
  ok('and it has moved later than the plan said',
     s2.projected_arrival_min > s2.planned_arrival_min,
     { planned: s2.planned_arrival, projected: s2.projected_arrival });

  const s4 = r.stops.find((s) => s.route_stop_id === 's4');
  ok('THE LATENESS REACHES THE LAST CUSTOMER OF THE DAY',
     s4.projected_arrival_min > s4.planned_arrival_min,
     { planned: s4.planned_arrival, projected: s4.projected_arrival });

  ok('the day reports itself as behind', r.running_behind_minutes >= LATE_THRESHOLD_MINUTES,
     r.running_behind_minutes);
  ok('and says so in a word a person can act on',
     r.running_state === 'BEHIND' || r.running_state === 'SERIOUSLY_BEHIND', r.running_state);
}

/* ======================================================================
   3. THE MILLERS. The promise that gets broken, found at eleven instead of
      at 3:40 on the phone.
   ====================================================================== */
console.log('\n== whose promise is now at risk ==');
{
  /* Badly behind: first stop ran two hours long. */
  const stops = withActual(baseline(), 's1', M(9, 30), M(12, 0));
  const r = reproject(stops, { nowMin: M(12, 5) });

  const miller = r.stops.find((s) => s.order_id === 'o4');
  eq('the Millers promised 2-3', miller.promise, '2-3');
  eq('and that promise is now projected to be broken', miller.promise_kept, false);
  ok('by an amount somebody can decide about',
     miller.promise_risk && miller.promise_risk.minutes_over > 0, miller.promise_risk);

  ok('the day surfaces them by name, not as a count',
     r.promises_at_risk.some((p) => p.name === 'Miller'), r.promises_at_risk);
  ok('while there is still time to make the call',
     r.now_min < M(14, 0), r.now_min);
}

/* ======================================================================
   4. RE-PREDICT IS NOT RE-PLAN — the constraint the pass was explicit about
   ====================================================================== */
console.log('\n== a projection changes nothing ==');
{
  const before = baseline();
  const frozen = JSON.stringify(before);
  const stops = withActual(before, 's1', M(9, 40), M(11, 30));
  const r = reproject(stops, { nowMin: M(11, 35) });

  eq('the projection says outright that it creates no route version',
     r.creates_route_version, false);
  eq('the baseline it was given is untouched', JSON.stringify(before), frozen);

  const seqBefore = before.map((s) => s.order_id).join(',');
  const seqAfter = r.stops.map((s) => s.order_id).join(',');
  eq('the stops are in the same order they were approved in', seqAfter, seqBefore);
  eq('and every stop still belongs to the load it was approved into',
     r.stops.map((s) => s.load_index).join(','),
     before.map((s) => s.load_index).join(','));
  eq('nobody was dropped to make the numbers work', r.stops.length, before.length);

  /* The planned times must still be readable AFTER re-prediction. If the
     projection overwrote the baseline, then by five o'clock the day would look
     like it went exactly to plan no matter what happened. */
  const s4 = r.stops.find((s) => s.route_stop_id === 's4');
  eq('the approved time is still there beside the projected one',
     s4.planned_arrival_min, M(14, 0));
  ok('and the two are different, which is the whole point',
     s4.projected_arrival_min !== s4.planned_arrival_min,
     { planned: s4.planned_arrival, projected: s4.projected_arrival });
}

/* ======================================================================
   5. IT MUST NOT CLAIM A DATA SOURCE HSF DOES NOT HAVE
   ====================================================================== */
console.log('\n== honest about what it is ==');
{
  const r = reproject(withActual(baseline(), 's1', M(9, 40), M(10, 50)), { nowMin: M(11, 0) });
  /* The disclosure itself contains the phrase, in order to DENY it. So the
     check is on everything except the disclosure: no stop, label, or state may
     call itself a traffic ETA. */
  const withoutDisclosure = JSON.stringify({ ...r, disclosure: undefined }).toLowerCase();
  ok('no stop, label or state is called a live traffic ETA',
     !withoutDisclosure.includes('traffic'), null);
  ok('nor an ETA at all, which would imply a source', !withoutDisclosure.includes('eta'), null);
  ok('the disclosure names its real source', /reported driver progress/.test(r.disclosure),
     r.disclosure);
  ok('and denies the one it does not have', /not a live traffic eta/i.test(r.disclosure),
     r.disclosure);
  ok('every projected stop is labelled as projected',
     r.stops.filter((s) => s.basis === BASIS.PROJECTED)
            .every((s) => s.basis_label && !/eta|traffic/i.test(s.basis_label)),
     r.stops.map((s) => s.basis_label));
}

/* ======================================================================
   6. ADVERSARIAL — the things a real Saturday does
   ====================================================================== */
console.log('\n== a real Saturday is messier than that ==');

/* 6a. A driver who is ahead of schedule. */
{
  const r = reproject(withActual(baseline(), 's1', M(8, 40), M(9, 20)), { nowMin: M(9, 25) });
  ok('running early is reported as early, not as a problem',
     r.running_behind_minutes < 0, r.running_behind_minutes);
  eq('and named as such', r.running_state, 'AHEAD');
}

/* 6b. A projection may never be in the past. */
{
  const r = reproject(withActual(baseline(), 's1', M(9, 0), M(9, 55)), { nowMin: M(13, 0) });
  const pending = r.stops.filter((s) => s.projected_arrival_min !== null &&
                                        s.basis !== BASIS.ACTUAL);
  ok('no remaining stop is projected for a time that has already passed',
     pending.every((s) => s.projected_arrival_min >= M(13, 0)),
     pending.map((s) => s.projected_arrival));
}

/* 6c. Late to start, before anything is reported at all. This is the case the
   anchor cannot see: no events, but the clock has moved past the first stop. */
{
  const r = reproject(baseline(), { nowMin: M(10, 30) });
  const s1 = r.stops.find((s) => s.route_stop_id === 's1');
  ok('a driver who has not started by 10:30 is not still projected for 9:00',
     s1.projected_arrival_min >= M(10, 30),
     { projected: s1.projected_arrival });
  ok('and the day knows it is behind before a single tap',
     r.running_behind_minutes > 0, r.running_behind_minutes);
}

/* 6d. A skipped stop — an event never arrives for one customer. */
{
  let stops = withActual(baseline(), 's1', M(9, 0), M(9, 55));
  stops = withActual(stops, 's3', M(12, 40), M(13, 35));
  const r = reproject(stops, { nowMin: M(13, 40) });
  const s2 = r.stops.find((s) => s.route_stop_id === 's2');
  eq('a stop with no report gets NO invented arrival time',
     s2.projected_arrival_min, null);
  ok('and no invented basis either', s2.basis === null, s2.basis);
  const s4 = r.stops.find((s) => s.route_stop_id === 's4');
  ok('the rest of the day still projects from the most recent real fact',
     s4.projected_arrival_min !== null && s4.projected_arrival_min >= M(13, 40),
     { projected: s4.projected_arrival });
}

/* 6e. A day with no baseline at all — a route approved before the baseline
   existed. It must degrade to "unknown", never to midnight. */
{
  const noPlan = baseline().map((s) => ({
    ...s, planned_arrival_min: null, planned_departure_min: null }));
  const r = reproject(noPlan, { nowMin: M(11, 0) });
  ok('with no plan there is nothing to be late against',
     r.stops.every((s) => s.delta_minutes === null), r.stops.map((s) => s.delta_minutes));
  ok('and no stop is projected for midnight',
     r.stops.every((s) => s.projected_arrival_min === null || s.projected_arrival_min > 0),
     r.stops.map((s) => s.projected_arrival));
  eq('the day reports on track rather than inventing a crisis', r.running_state, 'ON_TRACK');
}

/* 6f. Everything is finished. */
{
  let stops = baseline();
  stops = withActual(stops, 's1', M(9, 0), M(9, 55));
  stops = withActual(stops, 's2', M(10, 10), M(11, 5));
  stops = withActual(stops, 's3', M(12, 30), M(13, 25));
  stops = withActual(stops, 's4', M(14, 15), M(15, 10));
  const r = reproject(stops, { nowMin: M(15, 30) });
  eq('a finished day reports every stop done', r.stops_done, 4);
  eq('with nothing remaining', r.stops_remaining, 0);
  eq('every time is a fact', r.stops.filter((s) => s.basis === BASIS.ACTUAL).length, 4);
  eq('and no promise is at risk once they are all kept', r.promises_at_risk.length, 0);
}

/* ======================================================================
   7. THE PHONE WAS DOWN — timestamps arrive late, or out of order
   ====================================================================== */
console.log('\n== the phone was in a dead zone all morning ==');
{
  /* Everything reported at once at 2pm, but the phone recorded the real times.
     The driver was NOT late; only his uploads were. */
  const events = [
    { route_stop_id: 's1', event_type: 'ARRIVED',
      client_created_at: '2026-09-05T13:02:00.000Z', server_received_at: '2026-09-05T18:00:00.000Z' },
    { route_stop_id: 's1', event_type: 'COMPLETE',
      client_created_at: '2026-09-05T13:58:00.000Z', server_received_at: '2026-09-05T18:00:01.000Z' },
    { route_stop_id: 's2', event_type: 'ARRIVED',
      client_created_at: '2026-09-05T14:12:00.000Z', server_received_at: '2026-09-05T18:00:02.000Z' }
  ];
  const actuals = actualsFromEvents(events, '2026-09-05');
  eq('the time the DRIVER recorded is what counts, not when it uploaded',
     actuals.get('s1').arrival, M(9, 2));
  eq('and his finish likewise', actuals.get('s1').departure, M(9, 58));

  const stops = baseline().map((s) => {
    const a = actuals.get(s.route_stop_id);
    return a ? { ...s, actual_arrival_min: a.arrival, actual_departure_min: a.departure,
                 status: a.departure !== null ? 'COMPLETE' : 'PENDING' } : s;
  });
  /* Judged at 10:30, shortly after the last thing he reported. He is on time. */
  const r = reproject(stops, { nowMin: M(10, 30) });
  ok('a driver whose phone was offline is not reported as running late',
     r.running_behind_minutes < LATE_THRESHOLD_MINUTES, r.running_behind_minutes);
  eq('and the day reads as on track', r.running_state, 'ON_TRACK');
  eq('with the last thing anybody heard named', r.last_report, '10:12');
}

/* 7a-ii. SILENCE IS NOT LATENESS.

   Same driver, same last report at 10:12, but now it is two o'clock. Nothing
   has come in for nearly four hours. The truck might be an hour behind, or the
   phone might have been in a dead zone since eleven — and the honest answer is
   that nobody knows which. Printing "90 MINUTES BEHIND" would state a guess as
   a measurement, and would send Harlan to warn customers when what he actually
   needs to do is ring the driver. */
{
  const events = [
    { route_stop_id: 's1', event_type: 'ARRIVED',
      client_created_at: '2026-09-05T13:02:00.000Z', server_received_at: '2026-09-05T13:02:00.000Z' },
    { route_stop_id: 's1', event_type: 'COMPLETE',
      client_created_at: '2026-09-05T13:58:00.000Z', server_received_at: '2026-09-05T13:58:00.000Z' },
    { route_stop_id: 's2', event_type: 'ARRIVED',
      client_created_at: '2026-09-05T14:12:00.000Z', server_received_at: '2026-09-05T14:12:00.000Z' }
  ];
  const actuals = actualsFromEvents(events, '2026-09-05');
  const stops = baseline().map((s) => {
    const a = actuals.get(s.route_stop_id);
    return a ? { ...s, actual_arrival_min: a.arrival, actual_departure_min: a.departure,
                 status: a.departure !== null ? 'COMPLETE' : 'PENDING' } : s;
  });
  const r = reproject(stops, { nowMin: M(14, 0) });

  eq('four hours of silence is reported as silence, not as lateness',
     r.running_state, 'NO_RECENT_REPORT');
  eq('the projection admits it is extrapolating over that gap',
     r.projection_is_stale, true);
  eq('and says exactly when anybody last heard anything', r.last_report, '10:12');
  eq('and how long ago that was', r.minutes_since_report, M(14, 0) - M(10, 12));

  /* A finished day is silent for a good reason and must not be flagged. */
  let done = baseline();
  done = withActual(done, 's1', M(9, 0), M(9, 55));
  done = withActual(done, 's2', M(10, 10), M(11, 5));
  done = withActual(done, 's3', M(12, 30), M(13, 25));
  done = withActual(done, 's4', M(14, 0), M(14, 55));
  eq('but a day with nothing left to do is not "missing"',
     reproject(done, { nowMin: M(18, 0) }).running_state !== 'NO_RECENT_REPORT', true);
}

/* 7b. An event stamped on the wrong day is not usable as a position in today. */
{
  const events = [{ route_stop_id: 's1', event_type: 'ARRIVED',
    client_created_at: '2026-09-04T13:02:00.000Z', server_received_at: '2026-09-05T13:02:00.000Z' }];
  const actuals = actualsFromEvents(events, '2026-09-05');
  ok('yesterday’s timestamp is not treated as today’s progress',
     !actuals.has('s1') || actuals.get('s1').arrival === null,
     actuals.get('s1'));
}

/* 7c. DELIVERED without ARRIVED. Using the delivery time as the arrival would
   make an on-time driver look an hour late. */
{
  const events = [{ route_stop_id: 's1', event_type: 'DELIVERED',
    client_created_at: '2026-09-05T13:58:00.000Z', server_received_at: '2026-09-05T13:58:00.000Z' }];
  const a = actualsFromEvents(events, '2026-09-05').get('s1');
  eq('a delivery with no arrival sets the finish', a.departure, M(9, 58));
  eq('and leaves the arrival unknown rather than guessing it', a.arrival, null);
}

/* ======================================================================
   8. THE PROMISE READER IS THE SHARED ONE
   A customer who offered two windows must not be called late for being in the
   second one. This is the same envelope-vs-intervals distinction that let the
   planner schedule an "anytime except 11-1" customer at noon.
   ====================================================================== */
console.log('\n== alternative windows are not a single long window ==');
{
  const stops = [
    { route_stop_id: 'x1', order_id: 'p1', name: 'Nakamura', stop_sequence: 1,
      status: 'PENDING', time_commitment: '8-9 or 4-5',
      planned_arrival_min: M(8, 5), planned_departure_min: M(8, 50) }
  ];
  /* Projected into the SECOND window the customer offered. Kept, not broken. */
  const late = [{ ...stops[0], actual_arrival_min: null,
                  planned_arrival_min: M(16, 5), planned_departure_min: M(16, 50) }];
  const rLate = reproject(late, { nowMin: M(15, 0) });
  eq('arriving inside the second offered window keeps the promise',
     rLate.stops[0].promise_kept, true);

  /* Projected into the gap BETWEEN the two windows. Broken. */
  const gap = [{ ...stops[0], planned_arrival_min: M(12, 0), planned_departure_min: M(12, 45) }];
  const rGap = reproject(gap, { nowMin: M(11, 0) });
  eq('but the hours between them are not a window the customer offered',
     rGap.stops[0].promise_kept, false);

  /* An exclusion. Noon is exactly what they ruled out. */
  const excl = [{ route_stop_id: 'x2', order_id: 'p2', name: 'Okafor', stop_sequence: 1,
    status: 'PENDING', time_commitment: 'anytime except 11-1',
    planned_arrival_min: M(12, 0), planned_departure_min: M(12, 45) }];
  eq('and an exclusion is honoured, not inverted',
     reproject(excl, { nowMin: M(11, 0) }).stops[0].promise_kept, false);

  /* A soft preference is not a promise and must never raise an alarm. */
  const soft = [{ route_stop_id: 'x3', order_id: 'p3', name: 'Pratt', stop_sequence: 1,
    status: 'PENDING', time_window: 'MORNING',
    planned_arrival_min: M(16, 0), planned_departure_min: M(16, 45) }];
  const rSoft = reproject(soft, { nowMin: M(15, 0) });
  eq('a preference is not a broken promise', rSoft.stops[0].promise_kept, null);
  eq('and does not appear in the at-risk list', rSoft.promises_at_risk.length, 0);
}

/* ======================================================================
   9. THE SMALL PRINT
   ====================================================================== */
/* ======================================================================
   9b. THE CLOCK THE STAMPS ARE IN

   Every planned time in this system is local wall-clock — 9:00 means nine in
   the morning in Ball Ground. Every stored timestamp is UTC, because the
   Driver app stamps events with new Date().toISOString() and a Worker runs in
   UTC. Reading the hour out of the ISO string directly is wrong by the whole
   offset, and wrong in the expensive direction: it would report every on-time
   driver as four hours late.
   ====================================================================== */
console.log('\n== the stamps are UTC and the promises are not ==');
{
  const ev = (iso) => ({ route_stop_id: 's1', event_type: 'ARRIVED', client_created_at: iso });
  eq('a 13:02Z stamp is a 9:02 delivery in summer',
     eventMinutes(ev('2026-09-05T13:02:00.000Z'), '2026-09-05'), M(9, 2));
  eq('and in winter the offset is an hour different, which is handled',
     eventMinutes(ev('2026-01-10T14:02:00.000Z'), '2026-01-10'), M(9, 2));
  eq('a Saturday-evening delivery is still Saturday, though UTC calls it Sunday',
     eventMinutes(ev('2026-09-06T00:02:00.000Z'), '2026-09-05'), M(20, 2));
  eq('but a genuinely different day is still refused',
     eventMinutes(ev('2026-09-06T16:02:00.000Z'), '2026-09-05'), null);
  eq('and nonsense is refused rather than guessed',
     eventMinutes(ev('not a timestamp'), '2026-09-05'), null);
}

console.log('\n== clocks ==');
eq('minutes to a clock', clockFromMinutes(M(14, 5)), '14:05');
eq('  midnight', clockFromMinutes(0), '00:00');
eq('  and back again', minutesFromClock('14:05'), M(14, 5));
eq('nonsense is null, not zero', minutesFromClock('half past four'), null);
eq('  and so is nothing at all', minutesFromClock(null), null);
eq('an event with no timestamp has no time',
   eventMinutes({ event_type: 'ARRIVED' }, '2026-09-05'), null);

ok('the late threshold is under the promise window a customer was given',
   LATE_THRESHOLD_MINUTES <= 30, LATE_THRESHOLD_MINUTES);
ok('and the serious threshold is meaningfully worse than merely late',
   SERIOUS_LATE_MINUTES > LATE_THRESHOLD_MINUTES * 2, SERIOUS_LATE_MINUTES);

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
