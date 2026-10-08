/* PASS 5.0H.43 — what a customer's time actually means.
 *
 * Three defects were found here, and all three broke a customer promise while
 * showing Harlan a green screen:
 *
 *   1. ARRIVAL-ONLY. "8-9" was satisfied by ARRIVING at 8:55. The driver was
 *      still unloading at 9:50, fifty minutes after the customer said they had
 *      to leave. When somebody says 8-9 they mean HSF is there AND FINISHED
 *      inside that hour.
 *
 *   2. ONLY THE FIRST WINDOW SURVIVED. "8-9 or 5-6" parsed to 8-9 and the
 *      alternative the customer volunteered was thrown away — so a day could be
 *      declared impossible while a window they had actually offered sat unused.
 *
 *   3. EXCLUSIONS WERE INVERTED. "anytime except 12-2" came back as ALLOWED
 *      12-2: the delivery was scheduled for precisely the two hours the
 *      customer had ruled out.
 *
 * The rule now, in one line:
 *
 *   arrival >= window.start   AND   arrival + service <= window.end
 *
 * No network, no database.
 *   node tests/backend/service-windows.test.mjs
 */

import { parseCommitment, commitmentInterval, checkCommitments, normalizeIntervals, invertIntervals,
         OPERATING_DAY_START, OPERATING_DAY_END } from '../../functions/_lib/commitments.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const hm = (h, m = 0) => h * 60 + m;
const iv = (c) => (c.intervals || []).map((x) => x.start + '-' + x.end).join(',');
const visit = (commitment, service, startMinutes) => {
  const r = checkCommitments(
    [{ id: 's', customer_name: 'A', service_minutes: service, time_commitment: commitment }],
    { startMinutes, firstLegMinutes: 0, betweenMinutes: 0 });
  return { verdict: r.rows[0].verdict, arrival: r.rows[0].estimated_arrival_minutes,
           conflict: r.conflicts[0] || null };
};

/* ======================================================================
   1. THE BOUNDARY — Part 29, exactly as specified
   ====================================================================== */
console.log('\n== an 8-9 window and a 55-minute delivery ==');
eq('arrive 8:05, finish 9:00 — fits exactly', visit('8-9', 55, hm(8, 5)).verdict, 'MET');
eq('arrive 8:06, finish 9:01 — one minute over is over',
   visit('8-9', 55, hm(8, 6)).verdict, 'LATE');
const early = visit('8-9', 55, hm(7, 59));
eq('arriving before the window means waiting, not turning up early', early.verdict, 'MET');
eq('  and the wait puts arrival at exactly 8:00', early.arrival, hm(8, 0));

/* The old bug, pinned so it cannot come back. */
eq('arriving at 8:55 no longer counts as meeting an 8-9 window',
   visit('8-9', 55, hm(8, 55)).verdict, 'LATE');

console.log('\n== a window shorter than the delivery ==');
const short = visit('8-8:30', 55, hm(8, 0));
eq('30 minutes offered for 55 minutes of work is not feasible', short.verdict, 'LATE');
ok('and it says so in the customer’s terms, not the solver’s',
   /takes about 55 minutes/i.test(String(short.conflict && short.conflict.what)),
   short.conflict && short.conflict.what);
ok('with a repair that does not change what the customer bought',
   /wider time|another day/i.test(String(short.conflict && short.conflict.fix)),
   short.conflict && short.conflict.fix);

console.log('\n== "before" means finished by, not still unloading ==');
eq('arrive 10:10, finish 11:05, promised before 11 — late',
   visit('before 11', 55, hm(10, 10)).verdict, 'LATE');
eq('arrive 10:00, finish 10:55 — met', visit('before 11', 55, hm(10, 0)).verdict, 'MET');

/* ======================================================================
   2. ANY NUMBER OF WINDOWS, NEVER MERGED
   ====================================================================== */
console.log('\n== a customer may offer more than one window ==');
const two = parseCommitment('8-9 or 5-6');
eq('two windows are kept as two', (two.intervals || []).length, 2);
eq('  and they are the two the customer said', iv(two), hm(8) + '-' + hm(9) + ',' + hm(17) + '-' + hm(18));
ok('  the afternoon one is not read as five in the morning',
   two.intervals[1].start === hm(17), two.intervals[1]);

const four = parseCommitment('8-9, 11-12, 2-3, or 5-6');
eq('four windows are kept as four', (four.intervals || []).length, 4);
ok('  there is no cap at any particular number', (four.intervals || []).length >= 4);

/* THE ONE THAT MATTERS MOST. */
console.log('\n== disjoint windows are never joined up ==');
const gap = parseCommitment('8-9 or 5-6');
const covered = (t) => (gap.intervals || []).some((x) => t >= x.start && t < x.end);
ok('one o’clock is NOT available just because 8-9 and 5-6 were offered',
   !covered(hm(13)), gap.intervals);
ok('and neither is eleven', !covered(hm(11)), gap.intervals);
ok('but eight is', covered(hm(8, 30)));
ok('and half past five is', covered(hm(17, 30)));

console.log('\n== the planner uses whichever window works ==');
const late = visit('8-9 or 5-6', 55, hm(10, 0));
eq('missing the morning window is met by the evening one', late.verdict, 'MET');
eq('  arriving at five, which is what the customer offered', late.arrival, hm(17));
eq('a single-window customer in the same position is simply late',
   visit('8-9', 55, hm(10, 0)).verdict, 'LATE');

/* ======================================================================
   3. EXCLUSIONS
   ====================================================================== */
console.log('\n== "anytime except" is an exclusion, not a window ==');
const exc = parseCommitment('anytime except 12-2');
eq('it produces two allowed spans', (exc.intervals || []).length, 2);
eq('  the morning up to noon', exc.intervals[0].end, hm(12));
eq('  and from two to the end of the day', exc.intervals[1].start, hm(14));
ok('  and the excluded hours are NOT available',
   !(exc.intervals || []).some((x) => hm(13) >= x.start && hm(13) < x.end), exc.intervals);
ok('  what the customer ruled out is kept on the record',
   Array.isArray(exc.excluded) && exc.excluded.length === 1, exc.excluded);

eq('a delivery is not scheduled into the excluded hours',
   visit('anytime except 12-2', 55, hm(12, 30)).verdict, 'MET');
eq('  it waits until the exclusion ends',
   visit('anytime except 12-2', 55, hm(12, 30)).arrival, hm(14));

/* A WINDOW WITH A HOLE IN IT (10/8). "8:00am-6:00pm except 10:00am-11:00am" was read as
   excluding BOTH ranges, which lost the whole requested window. The exclusion is cut out of
   the window the customer asked for; with no window named it is cut out of the day. */
console.log('\n== a stated window with an exclusion cut out of it ==');
const span = (c) => (c.intervals || []).map((x) => x.start + '-' + x.end).join(',');
const EXCLUSION_TABLE = [
  ['8:00am-6:00pm except 10:00am-11:00am', hm(8) + '-' + hm(10) + ',' + hm(11) + '-' + hm(18)],
  ['8am-6pm except 12-1', hm(8) + '-' + hm(12) + ',' + hm(13) + '-' + hm(18)],
  ['8-6 except noon-1', hm(8) + '-' + hm(12) + ',' + hm(13) + '-' + hm(18)],
  ['except 10-11', OPERATING_DAY_START + '-' + hm(10) + ',' + hm(11) + '-' + OPERATING_DAY_END],
  ['anytime except 10-11', OPERATING_DAY_START + '-' + hm(10) + ',' + hm(11) + '-' + OPERATING_DAY_END],
  ['anytime except 12-2', OPERATING_DAY_START + '-' + hm(12) + ',' + hm(14) + '-' + OPERATING_DAY_END],
  ['8:00am-10:00am or 11:00am-6:00pm', hm(8) + '-' + hm(10) + ',' + hm(11) + '-' + hm(18)],
  ['8am-6pm except 7am-9am', hm(9) + '-' + hm(18)],
  ['8am-6pm except 5pm-7pm', hm(8) + '-' + hm(17)]
];
for (const [text, want] of EXCLUSION_TABLE) {
  const c = parseCommitment(text);
  eq('"' + text + '" is ' + want, span(c), want);
  eq('  and the planner is handed the same intervals', (commitmentInterval(text).intervals || []).map((x) => x.start + '-' + x.end).join(','), want);
}
eq('an exclusion that swallows the whole window is handed to a person', parseCommitment('8am-10am except 7am-11am').kind, 'UNKNOWN');
ok('the customer\'s own window stays inside the day they asked for',
   !parseCommitment('8:00am-6:00pm except 10:00am-11:00am').intervals.some((x) => x.start < hm(8) || x.end > hm(18)));

console.log('\n== interval arithmetic ==');
eq('overlapping windows with the same meaning are unioned',
   iv(parseCommitment('8-10 and 9-11')), hm(8) + '-' + hm(11));
eq('touching windows join up',
   normalizeIntervals([{ start: 480, end: 600 }, { start: 600, end: 720 }]).length, 1);
eq('a contained window disappears into its container',
   normalizeIntervals([{ start: 480, end: 720 }, { start: 540, end: 600 }]).length, 1);
eq('duplicates collapse',
   normalizeIntervals([{ start: 480, end: 540 }, { start: 480, end: 540 }]).length, 1);
eq('a zero-length window is not a window',
   normalizeIntervals([{ start: 480, end: 480 }]).length, 0);
eq('a backwards window is not a window',
   normalizeIntervals([{ start: 600, end: 480 }]).length, 0);
eq('windows come back in time order',
   normalizeIntervals([{ start: 900, end: 960 }, { start: 480, end: 540 }])[0].start, 480);

eq('inverting nothing gives the whole operating day',
   invertIntervals([]).length, 1);
eq('inverting the whole day gives nothing',
   invertIntervals([{ start: OPERATING_DAY_START, end: OPERATING_DAY_END }]).length, 0);

/* ======================================================================
   4. AMBIGUITY FAILS TO CLARIFICATION, NOT TO A GUESS
   ====================================================================== */
console.log('\n== what the app refuses to guess ==');
for (const phrase of ['around 2', '10ish', 'after church', 'before dark',
                      'when I get home', 'sometime early-ish']) {
  const c = parseCommitment(phrase);
  ok('“' + phrase + '” is not silently turned into a promise',
     c.kind === 'UNKNOWN' || c.kind === 'PREFERENCE',
     { kind: c.kind, intervals: c.intervals });
}
eq('a time of day is a preference, not a promise', parseCommitment('morning').kind, 'PREFERENCE');
eq('and it never blocks a day', parseCommitment('afternoon').kind, 'PREFERENCE');
eq('"anytime" means the customer does not mind', parseCommitment('anytime').kind, 'NONE');

/* Nonsense must not become a deadline nobody can miss. */
eq('25:99 is not a time', parseCommitment('before 25:99').kind, 'UNKNOWN');

console.log('\n== a preference is honoured, never enforced ==');
const pref = visit('morning', 55, hm(14, 0));
ok('an afternoon arrival for a morning preference is reported, not blocked',
   pref.verdict === 'PREFERENCE_MISSED' || pref.verdict === 'MET', pref.verdict);
ok('  and it is not a conflict that stops the day', !pref.conflict);


/* ======================================================================
   5. THE BARN IS PREDICTED, NOT GUESSED AT (Part 12)

   The scheduler already worked out when a driver gets back and when he can
   load again; those numbers were computed and thrown away, so the plan could
   say a driver reloads without ever saying when. The barn return is the one
   that matters, because it decides when he can reach the next customer.
   ====================================================================== */
console.log('\n== when does he get back, and when can he load again ==');
const { buildOptInput, defaultAssumptions, recommendPlan, clockFromMinutes } =
  await import('../../functions/_lib/optimizer/adapter.mjs');

const STD = { rev: 1,
  packages: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
              JUNIOR: { count: 210, price: 295 } },
  inputs: { FRESHMAN: { count: 20, price: 39 }, SOPHOMORE: { count: 70, price: 109 },
            JUNIOR: { count: 210, price: 295 } } };
const cust = (i) => ({ id: 'o' + i, customer_name: 'C' + i, address: i + ' Way',
  service: 'STACKED', package: 'JUNIOR', order_status: 'ASSIGNED',
  amount_due_cents: 29500, items: [{ package: 'JUNIOR', quantity: 1 }] });

const plan = recommendPlan(buildOptInput({
  drivers: [{ id: 'd1', display_name: 'D1', training_status: 'READY' }],
  trucks: [{ id: 't1', driver_id: 'd1', capacity_evidence: 'OBSERVED', capacity_juniors: 2 }],
  availability: [{ driver_id: 'd1', response: 'YES' }],
  standards: STD, loadPoint: { id: 'barn', name: 'The barn' },
  assumptions: defaultAssumptions(),
  orders: [cust(1), cust(2), cust(3), cust(4)]
}));

const a = plan.assignments[0];
ok('four Juniors in a two-Junior truck needs a reload', a.reloads >= 1, { loads: a.loads });
ok('the driver has a predicted start at the barn', !!a.starts_at_barn, a.starts_at_barn);
ok('and a predicted finish', !!a.finishes, a.finishes);
ok('and predicted paid minutes', Number(a.paid_minutes) > 0, a.paid_minutes);

const [first, second] = a.load_segments;
ok('load 1 predicts when loading starts', !!first.loading_starts, first.loading_starts);
ok('load 1 predicts when he leaves the barn', !!first.leaves_barn, first.leaves_barn);
ok('load 1 predicts WHEN HE IS BACK AT THE BARN', !!first.back_at_barn, first.back_at_barn);
ok('the reload predicts when loading can start again',
   !!(second && second.loading_starts), second && second.loading_starts);
ok('and when he leaves again', !!(second && second.leaves_barn), second && second.leaves_barn);

/* The property that makes a prediction worth having: it PROPAGATES. */
const mins = (t) => {
  const m = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(String(t || ''));
  if (!m) return null;
  let h = Number(m[1]) % 12;
  if (m[3] === 'PM') h += 12;
  return h * 60 + Number(m[2]);
};
ok('he cannot leave before he has loaded',
   mins(first.leaves_barn) >= mins(first.loading_starts),
   { load: first.loading_starts, leave: first.leaves_barn });
ok('he cannot be back before he left',
   mins(first.back_at_barn) > mins(first.leaves_barn),
   { leave: first.leaves_barn, back: first.back_at_barn });
ok('THE RELOAD CANNOT START BEFORE HE IS BACK',
   mins(second.loading_starts) >= mins(first.back_at_barn),
   { back: first.back_at_barn, reload: second.loading_starts });
ok('and the second trip leaves after the reload',
   mins(second.leaves_barn) >= mins(second.loading_starts),
   { reload: second.loading_starts, leave: second.leaves_barn });
ok('waiting for a loading position is its own number, in minutes',
   second.barn_wait_minutes !== undefined, second.barn_wait_minutes);

eq('times read the way a person reads them', clockFromMinutes(8 * 60 + 5), '8:05 AM');
eq('  including noon', clockFromMinutes(12 * 60), '12:00 PM');
eq('  and midnight', clockFromMinutes(0), '12:00 AM');

/* ======================================================================
   THE FIX ABOVE HAD TO REACH THE PLANNER, AND DID NOT (5.0H.44)

   Everything up to here tests parseCommitment() and checkCommitments(), and
   all of it passed. The planner still put a customer inside the hours they
   ruled out — because the code that builds what the SOLVER is given calls
   neither of those. It calls commitmentInterval(), which returned only the
   OUTER BOUNDS of the promise:

     "anytime except 11-1"  ->  6:00-20:00, the excluded block swallowed
     "8-9 or 4-5"           ->  8:00-17:00, noon looks acceptable

   So the day was planned against an envelope, and a customer who said
   "anytime except 11-1" was scheduled for 12:02 PM. The parser was right and
   the checker was right and the route was still wrong.

   These tests go through recommendPlan() — the real planning path — because
   that is the only place the defect was visible.
   ====================================================================== */
console.log('\n== the promise reaches the solver, not just the parser ==');
{
  const { commitmentInterval } = await import('../../functions/_lib/commitments.mjs');

  const excl = commitmentInterval('anytime except 11-1');
  eq('an exclusion is two acceptable intervals, not one long one',
     excl.intervals.length, 2);
  ok('and the excluded hours are in neither of them',
     !excl.intervals.some((iv) => iv.start < 13 * 60 && iv.end > 11 * 60),
     excl.intervals);
  eq('the envelope is still available for anything that wants a display range',
     excl.start + '-' + excl.end, (6 * 60) + '-' + (20 * 60));

  const alts = commitmentInterval('8-9 or 4-5');
  eq('alternative windows survive as alternatives', alts.intervals.length, 2);
  ok('and the hours between them are not acceptable',
     !alts.intervals.some((iv) => iv.start <= 12 * 60 && iv.end >= 12 * 60),
     alts.intervals);

  /* The end-to-end case. The morning is committed to other customers, so the
     planner would very much like to use the middle of the day. */
  const withCommit = (i, commitment) => ({ ...cust(i), time_commitment: commitment });
  const planned = recommendPlan(buildOptInput({
    drivers: [{ id: 'd1', display_name: 'D1', training_status: 'READY' }],
    trucks: [{ id: 't1', driver_id: 'd1', capacity_evidence: 'OBSERVED', capacity_juniors: 4 }],
    availability: [{ driver_id: 'd1', response: 'YES' }],
    standards: STD, loadPoint: { id: 'barn', name: 'The barn' },
    assumptions: defaultAssumptions(),
    orders: [withCommit(1, '8-9'), withCommit(2, '9-10'),
             withCommit(3, 'anytime except 11-1'), withCommit(4, '2-4')]
  }));

  const stopOf = (orderId) => {
    for (const asg of planned.assignments || []) {
      for (const seg of asg.load_segments || []) {
        const hit = (seg.orders || []).find((o) => o.order_id === orderId);
        if (hit) return seg;
      }
    }
    return null;
  };
  const seg = stopOf('o3');
  const mins = (clock) => {
    const m = String(clock || '').match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
    if (!m) return null;
    let h = Number(m[1]) % 12;
    if (/pm/i.test(m[3])) h += 12;
    return h * 60 + Number(m[2]);
  };

  ok('the excluded customer is still on the route', !!seg, seg);
  if (seg) {
    const arrive = mins(seg.first_arrival);
    ok('and is NOT delivered to inside the hours they ruled out',
       arrive !== null && !(arrive >= 11 * 60 && arrive < 13 * 60),
       { first_arrival: seg.first_arrival, arrive });
    ok('the planner waits for the window to reopen instead',
       arrive !== null && arrive >= 13 * 60,
       { first_arrival: seg.first_arrival });
  }
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
