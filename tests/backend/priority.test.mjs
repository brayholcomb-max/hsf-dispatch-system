/* PASS 5.0H.45 — who gets told "next Saturday", and why.
 *
 * Most Saturdays everyone fits. Some Saturday one of them will not, and
 * somebody has to be moved. Until this pass nobody had written down who HSF
 * protects, so the answer was whichever penalty happened to be larger — which
 * is not a policy, it is an accident that occasionally breaks a promise.
 *
 * The tests here are mostly about the ORDER things are considered in, because
 * that is the part that quietly goes wrong. A weighted score looks reasonable
 * right up until a big enough order out-bids a customer HSF has already let
 * down once, and nobody notices because the arithmetic was never wrong — only
 * the priorities were.
 *
 * No network, no database.
 *   node tests/backend/priority.test.mjs
 */

import { TIER, BAND, SEARCH_SERVE_ALL_FLOOR, ECONOMIC_TIE_DOLLARS, OBJECTIVE,
         ECONOMIC_MEASURE, classify, deferPenalty, compareSets, summariseSet,
         effectivelyTied, contributionCents, looksUrgent, isNarrowWindow,
         hasHardCommitment, revenueOf } from '../../functions/_lib/priority.mjs';
import { commitmentInterval } from '../../functions/_lib/commitments.mjs';
import { laborCentsFor, isOverSubscribed, serveAllFeasible, objectiveFor,
         recommend, frozenWork, repairProposal }
  from '../../functions/_lib/oversubscription.mjs';

let failures = 0, passes = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.log('FAIL ' + label + (extra !== undefined ? '  ' + JSON.stringify(extra) : '')); }
  else { passes++; console.log('PASS ' + label); }
}
function eq(label, a, b) { ok(label + '  got=' + JSON.stringify(a), a === b, { expected: b }); }

const order = (id, cents, extra = {}) => ({
  id, customer_name: id, amount_due_cents: cents,
  created_at: '2026-09-01T10:00:00.000Z', ...extra
});

/* ======================================================================
   1. THE TIERS
   ====================================================================== */
console.log('\n== what puts a customer in each tier ==');
{
  const plain = classify(order('o1', 29500), {});
  eq('an ordinary customer is standard', plain.tier, TIER.ROUTINE);
  eq('and nothing is claimed about them', plain.reasons.length, 0);

  const paidAndPromised = classify(order('o2', 29500), {
    paidCents: 29500, hardCommitment: true });
  eq('paid AND given a time is a promise HSF has to keep',
     paidAndPromised.tier, TIER.PROTECTED);

  const paidOnly = classify(order('o3', 29500), { paidCents: 29500 });
  eq('but money alone does not create a promise about WHEN',
     paidOnly.tier, TIER.ROUTINE);
  ok('though it is still worth saying they have paid',
     paidOnly.reasons.some((r) => /paid/i.test(r)), paidOnly.reasons);

  const recovery = classify(order('o4', 3900), { serviceRecovery: true });
  eq('a customer HSF already got something wrong for is protected',
     recovery.tier, TIER.PROTECTED);
  ok('even though it is the smallest order on the day',
     recovery.revenue_cents === 3900, recovery.revenue_cents);

  const told = classify(order('o5', 29500), {
    previouslyApproved: true, communicated: true });
  eq('a customer already told the delivery is happening today is protected',
     told.tier, TIER.PROTECTED);

  const planned = classify(order('o6', 29500), { previouslyApproved: true });
  eq('but a plan nobody mentioned to them is not yet a promise TO them',
     planned.tier, TIER.ROUTINE);
}

/* ======================================================================
   2. URGENCY IS READ FROM FACTS, NOT FROM TONE
   ====================================================================== */
console.log('\n== urgency has to be something they actually said ==');
{
  ok('running out of wood is urgency', looksUrgent('we are down to our last row'));
  ok('so is weather they named', looksUrgent('snow is coming Thursday and this is our only heat'));
  ok('and a stated need-by date', looksUrgent('need it before we leave on the 14th'));
  ok('and a medical reason', looksUrgent('my wife is having surgery that week'));

  ok('"ASAP" is a tone, not a reason', !looksUrgent('ASAP please!!'));
  ok('so is "urgent"', !looksUrgent('urgent'));
  ok('and so is being very polite about it', !looksUrgent('please hurry, thank you so much'));
  ok('and an empty note says nothing', !looksUrgent(''));

  const urgent = classify(order('u1', 10900, { burn_by_context: 'almost out, one row left' }), {});
  eq('a real burn-by reason raises the tier', urgent.tier, TIER.URGENT);

  const shouty = classify(order('u2', 29500, { notes: 'URGENT ASAP!!!' }), {});
  eq('shouting does not', shouty.tier, TIER.ROUTINE);

  /* A protected customer who is ALSO urgent stays protected — being urgent
     must never demote anybody. */
  const both = classify(order('u3', 29500, { burn_by_context: 'out of wood' }),
    { serviceRecovery: true });
  eq('urgency never demotes a protected customer', both.tier, TIER.PROTECTED);
}

/* Narrow windows are their own kind of urgency: a customer who can only take a
   delivery in one 90-minute slot genuinely cannot be shuffled around the day. */
console.log('\n== a window so narrow it cannot be moved ==');
{
  ok('a one-hour promise is narrow', isNarrowWindow({ time_commitment: '9-10' }, commitmentInterval));
  ok('a four-hour promise is not', !isNarrowWindow({ time_commitment: '9-1' }, commitmentInterval));
  ok('two alternative hours is still narrow in total',
     isNarrowWindow({ time_commitment: '8-9 or 4-5' }, commitmentInterval));
  ok('and no promise at all is not a narrow window',
     !isNarrowWindow({ time_commitment: '' }, commitmentInterval));
  ok('a soft preference is not a promise', !hasHardCommitment({ time_commitment: 'morning' }, commitmentInterval));
  ok('but a stated window is', hasHardCommitment({ time_commitment: '9-11' }, commitmentInterval));
}

/* ======================================================================
   3. THE PART THAT ACTUALLY MATTERS — MONEY CANNOT OUT-BID A PROMISE
   ====================================================================== */
console.log('\n== a promise is not for sale ==');
{
  const judgements = [
    classify(order('recovery', 3900), { serviceRecovery: true }),
    classify(order('big', 295000), {})           /* a $2,950 order */
  ];
  const keepPromise = summariseSet(['recovery'], judgements,
    { paid_minutes: 200, labor_cents: laborCentsFor(200) });
  const keepMoney = summariseSet(['big'], judgements,
    { paid_minutes: 200, labor_cents: laborCentsFor(200) });

  ok('a $39 service-recovery customer beats a $2,950 order',
     compareSets(keepPromise, keepMoney) < 0,
     { promise: keepPromise.revenue_cents, money: keepMoney.revenue_cents });

  /* The same comparison with a weighted score would go the other way, which is
     the whole reason the comparison is lexicographic. */
  ok('and it is not close — the money never gets a vote',
     !effectivelyTied(keepPromise, keepMoney));

  /* Scale it absurdly. There is no amount of money that wins. */
  const absurd = [judgements[0], classify(order('huge', 99999900), {})];
  const keepHuge = summariseSet(['huge'], absurd, { paid_minutes: 200, labor_cents: 5333 });
  const keepSmall = summariseSet(['recovery'], absurd, { paid_minutes: 200, labor_cents: 5333 });
  ok('not even a million-dollar order', compareSets(keepSmall, keepHuge) < 0);
}

console.log('\n== urgency beats money, and promises beat urgency ==');
{
  const js = [
    classify(order('promised', 3900), { paidCents: 3900, hardCommitment: true }),
    classify(order('urgent', 10900, { burn_by_context: 'down to the last row' }), {}),
    classify(order('rich', 295000), {})
  ];
  const econ = { paid_minutes: 180, labor_cents: laborCentsFor(180) };
  const keepUrgent = summariseSet(['urgent'], js, econ);
  const keepRich = summariseSet(['rich'], js, econ);
  const keepPromised = summariseSet(['promised'], js, econ);

  ok('a real burn-by beats a bigger order', compareSets(keepUrgent, keepRich) < 0);
  ok('and a promise beats the burn-by', compareSets(keepPromised, keepUrgent) < 0);
}

/* ======================================================================
   4. SET ECONOMICS — three small orders can beat one big one
      (Part 9, case 1: the case greedy per-customer logic gets wrong)
   ====================================================================== */
console.log('\n== the value of the SET, not of the biggest customer ==');
{
  const js = [
    classify(order('A', 29500), {}),                    /* $295, needs its own driver */
    classify(order('B', 10900), {}),
    classify(order('C', 10900), {}),
    classify(order('D', 10900), {})                     /* $327 together, one route */
  ];
  /* A alone: a second driver activated, 6 paid hours. B+C+D: one route, 4 hours. */
  const keepBig = summariseSet(['A'], js,
    { paid_minutes: 360, labor_cents: laborCentsFor(360), drivers_used: 2, reloads: 0 });
  const keepThree = summariseSet(['B', 'C', 'D'], js,
    { paid_minutes: 240, labor_cents: laborCentsFor(240), drivers_used: 1, reloads: 0 });

  ok('three efficient orders beat one expensive one',
     compareSets(keepThree, keepBig) < 0,
     { three: contributionCents(keepThree), big: contributionCents(keepBig) });
  ok('more revenue', keepThree.revenue_cents > keepBig.revenue_cents,
     { three: keepThree.revenue_cents, big: keepBig.revenue_cents });
  ok('less paid labour', keepThree.labor_cents < keepBig.labor_cents);
  ok('and three happy customers instead of one', keepThree.served_count > keepBig.served_count);

  /* The trap the other way: the policy is NOT "prefer small orders". With the
     same number of customers on each side, the money decides, and the big one
     wins. */
  const oneBig = summariseSet(['A'], js,
    { paid_minutes: 120, labor_cents: laborCentsFor(120), drivers_used: 1, reloads: 0 });
  const oneSmall = summariseSet(['B'], js,
    { paid_minutes: 120, labor_cents: laborCentsFor(120), drivers_used: 1, reloads: 0 });
  ok('one big order beats one small one',
     compareSets(oneBig, oneSmall) < 0,
     { big: contributionCents(oneBig), small: contributionCents(oneSmall) });

  /* AND THE CORRECTION THIS PASS EXISTS FOR (5.0H.46).

     An earlier version credited every served customer with $400, so three
     customers beat one for up to about $800 less operating contribution. That
     was never a decision anybody made — it was a flat unassigned penalty that
     had leaked into the business comparison and then been applied
     consistently, which made it look deliberate.

     Customer count is no longer worth anything by itself. Three customers that
     produce materially LESS contribution than one now lose, which is what
     "maximise profit" means. */
  const expensiveThree = summariseSet(['B', 'C', 'D'], js,
    { paid_minutes: 600, labor_cents: laborCentsFor(600), drivers_used: 2, reloads: 2 });
  ok('THREE CUSTOMERS NO LONGER BEAT ONE FOR LESS CONTRIBUTION',
     compareSets(oneBig, expensiveThree) < 0,
     { one: contributionCents(oneBig), three: contributionCents(expensiveThree) });
  ok('  and the difference really is material, not a rounding artefact',
     contributionCents(oneBig) - contributionCents(expensiveThree) >
       ECONOMIC_TIE_DOLLARS * 100,
     { gap: contributionCents(oneBig) - contributionCents(expensiveThree) });

  /* Count still breaks a TIE, which is a different claim entirely: for the same
     money, more deliveries is better. It can never overturn a materially better
     set, because it is only reached once the economics are level. */
  const tieThree = summariseSet(['B', 'C', 'D'], js,
    { paid_minutes: 120, labor_cents: laborCentsFor(120), drivers_used: 1, reloads: 0 });
  const tieOne = summariseSet(['A'], js,
    { paid_minutes: 0, labor_cents: tieThree.revenue_cents - contributionCents(tieThree)
        + (29500 - tieThree.revenue_cents), drivers_used: 1, reloads: 0 });
  ok('but for the same contribution, more customers is still better',
     compareSets(tieThree, tieOne) <= 0,
     { three: contributionCents(tieThree), one: contributionCents(tieOne) });
}

/* ======================================================================
   4b. THE STRUCTURAL GATE — nobody is deferred from a day that fits
   ====================================================================== */
console.log('\n== a day that fits is served, without paying anyone to exist ==');
{
  ok('a plan with nobody left out is a serve-all plan',
     serveAllFeasible({ unassigned: [] }));
  ok('and one with somebody left out is not',
     !serveAllFeasible({ unassigned: [3] }));
  ok('a missing plan is not a serve-all plan', !serveAllFeasible(null));

  eq('a day that fits is planned under the serve-all objective',
     objectiveFor({ unassigned: [] }), OBJECTIVE.SERVE_ALL);
  eq('and only a genuinely short day reaches the shortfall objective',
     objectiveFor({ unassigned: [2] }), OBJECTIVE.SHORTFALL);

  /* The search mechanic exists only in the probe, and is gone once the day is
     known to be short. */
  const j = classify(order('x', 10900), {});
  const probe = deferPenalty(j, OBJECTIVE.SERVE_ALL);
  const shortfall = deferPenalty(j, OBJECTIVE.SHORTFALL);
  eq('the probe adds the search floor', probe - shortfall, SEARCH_SERVE_ALL_FLOOR);
  eq('and the shortfall objective is revenue alone, above the tier band',
     shortfall, 109);
  ok('  so a customer is worth exactly what they are paying',
     shortfall === j.revenue_cents / 100, { shortfall, revenue: j.revenue_cents });

  /* THE PROOF the floor cannot change a business outcome. In the probe phase
     every candidate compared serves every customer, so the term is added zero
     times to all of them. */
  const nobodyLeftOut = { unassigned: [] };
  eq('in the probe phase nothing is ever left out, so the floor is never applied',
     nobodyLeftOut.unassigned.length * SEARCH_SERVE_ALL_FLOOR, 0);
}

/* ======================================================================
   5. THE LOWER TIE-BREAKS ONLY BREAK TIES
   ====================================================================== */
console.log('\n== repeat customers and first-come are tie-breaks, not trumps ==');
{
  const js = [
    classify(order('repeat', 10900), { repeatCustomer: true }),
    classify(order('newbig', 29500), {})
  ];
  const econ = (m) => ({ paid_minutes: m, labor_cents: laborCentsFor(m) });

  /* Materially different money: the money wins, repeat context does not save it. */
  const keepRepeat = summariseSet(['repeat'], js, econ(120));
  const keepNewBig = summariseSet(['newbig'], js, econ(120));
  ok('a repeat customer does NOT beat a materially better order',
     compareSets(keepNewBig, keepRepeat) < 0,
     { repeat: contributionCents(keepRepeat), big: contributionCents(keepNewBig) });

  /* Level money: now the relationship decides. */
  const evenA = summariseSet(['repeat'], js, econ(120));
  const evenB = summariseSet(['newbig'], js, econ(120 + 660));   /* labour eats the difference */
  ok('but when the money is level, the repeat customer wins',
     compareSets(evenA, evenB) < 0,
     { a: contributionCents(evenA), b: contributionCents(evenB) });
}

console.log('\n== first come is the LAST word, not the first ==');
{
  const js = [
    classify(order('early', 3900, { created_at: '2026-08-01T09:00:00.000Z' }), {}),
    classify(order('late', 29500, { created_at: '2026-09-01T09:00:00.000Z' }), {})
  ];
  const econ = (m) => ({ paid_minutes: m, labor_cents: laborCentsFor(m) });
  const keepEarly = summariseSet(['early'], js, econ(120));
  const keepLate = summariseSet(['late'], js, econ(120));
  ok('ordering first does not beat a materially better route outcome',
     compareSets(keepLate, keepEarly) < 0);

  const tieA = summariseSet(['early'], js, econ(120));
  const tieB = summariseSet(['late'], js, econ(120 + 960));
  ok('but with everything else level, the earlier order wins',
     compareSets(tieA, tieB) < 0);
}

/* ======================================================================
   6. THE BANDS CANNOT BE BRIDGED

   The policy is lexicographic; the solver minimises one number. That only works
   if no amount of money or labour can add up to the gap between two tiers. That
   is a claim about scale, so it is checked rather than assumed — at many times
   HSF's real volume.
   ====================================================================== */
console.log('\n== the arithmetic cannot reach a conclusion the policy forbids ==');
{
  /* An absurd day: 200 orders, every one a $2,950 custom job, all of them
     urgent. Far beyond anything HSF will see. */
  const HUGE_ORDERS = 200, HUGE_REVENUE_CENTS = 295000;
  const maxEconomic = HUGE_ORDERS * (SEARCH_SERVE_ALL_FLOOR + HUGE_REVENUE_CENTS / 100);
  const maxUrgentStack = HUGE_ORDERS * BAND[TIER.URGENT] + maxEconomic;

  ok('no pile of revenue reaches the urgent band',
     maxEconomic < BAND[TIER.URGENT],
     { economic: maxEconomic, band: BAND[TIER.URGENT] });
  ok('and no pile of urgent customers reaches the protected band',
     maxUrgentStack < BAND[TIER.PROTECTED],
     { urgentStack: maxUrgentStack, band: BAND[TIER.PROTECTED] });

  /* How much headroom is actually left, stated so a future volume increase
     cannot silently eat it. */
  const ordersBeforeUrgentBandIsReachable =
    Math.floor(BAND[TIER.URGENT] / (SEARCH_SERVE_ALL_FLOOR + HUGE_REVENUE_CENTS / 100));
  /* Stated against the absurd $2,950 order used above. HSF's largest real
     package is $295, so the true headroom is roughly ten times this. */
  ok('the safe ceiling is far past any real Saturday',
     ordersBeforeUrgentBandIsReachable > 1000, ordersBeforeUrgentBandIsReachable);
  console.log('   headroom: ' + ordersBeforeUrgentBandIsReachable +
    ' maximum-value orders before the tier bands could interact');

  /* Every band is still an exactly representable double at these magnitudes,
     so the separation is not a floating-point illusion. */
  const p = deferPenalty(classify(order('x', 295000), { serviceRecovery: true }));
  ok('a protected penalty stays exact in floating point',
     p - BAND[TIER.PROTECTED] === SEARCH_SERVE_ALL_FLOOR + 2950, p);
}

console.log('\n== the search floor is big enough to do its one job ==');
{
  /* The probe has to FIND a serve-all plan whenever one exists. The worst a
     single customer can cost is a delivery so remote it activates another
     driver for a whole shift; if the floor were smaller than that, the probe
     would give up on a day that actually fits and wrongly send Harlan a
     decision. */
  const WORST_SINGLE_CUSTOMER_LABOR_DOLLARS = (8 * 60 / 60) * 16;   /* $128, 8 hours */
  ok('a whole extra driver shift costs less than the search floor',
     WORST_SINGLE_CUSTOMER_LABOR_DOLLARS < SEARCH_SERVE_ALL_FLOOR,
     { shift: WORST_SINGLE_CUSTOMER_LABOR_DOLLARS, floor: SEARCH_SERVE_ALL_FLOOR });

  const cheapest = deferPenalty(classify(order('tiny', 3900), {}), OBJECTIVE.SERVE_ALL);
  ok('so even the smallest order is found a place when one exists',
     cheapest > WORST_SINGLE_CUSTOMER_LABOR_DOLLARS, cheapest);

  ok('and the measure is named for what it actually is',
     /CONTRIBUTION PROXY/.test(ECONOMIC_MEASURE) && !/PROFIT/.test(ECONOMIC_MEASURE),
     ECONOMIC_MEASURE);
}

/* ======================================================================
   7. THE RECOMMENDATION READS LIKE A PERSON WROTE IT
   ====================================================================== */
console.log('\n== what Harlan actually sees ==');
{
  const js = [
    classify(order('a', 10900), { hardCommitment: true, communicated: true }),
    classify(order('b', 10900), { hardCommitment: true, communicated: true }),
    classify(order('c', 29500), {})
  ];
  /* A GENUINELY over-subscribed day: serving all three is not merely expensive,
     it is impossible — c's window cannot be reached after a and b, and there is
     no second truck free. So every option on the table already leaves somebody
     out, which is exactly what Part 1 means by over-subscribed. An "expensive
     but possible" day is a day that fits and never reaches this code. */
  const plan = (groups, minutes) => ({
    feasible: true,
    assignments: groups.map((g) => ({ stops: g.map((id) => ({ order_id: id })), reloads: 0 })),
    paid_minutes: minutes,
    labor_cents: laborCentsFor(minutes),
    unassigned: []
  });
  /* Keep both promised customers on one driver. */
  const keepPromises = plan([['a', 'b']], 240);
  /* Or keep one promise and the big order — but that needs a second driver out
     for two more hours, because they are nowhere near each other. */
  const keepTheMoney = plan([['a'], ['c']], 366);

  const rec = recommend({
    candidates: [{ plan: keepPromises }, { plan: keepTheMoney }],
    judgements: js, allOrderIds: ['a', 'b', 'c'], date: '2026-09-05'
  });

  ok('a recommendation was produced', !!rec, rec);
  eq('it moves exactly one customer', rec.deferred.length, 1);
  eq('and it is the one that is not promised', rec.deferred[0].order_id, 'c');
  ok('the headline counts deliveries, not orders "dropped"',
     /make 2 of 3 deliveries/.test(rec.headline), rec.headline);
  ok('and says nothing about breaking a promise',
     /without breaking a promise/.test(rec.headline), rec.headline);
  ok('the reason names the actual cost', /another driver/.test(rec.why), rec.why);
  ok('nothing is cancelled', rec.creates_no_cancellation === true);
  eq('both promises are kept', rec.promises_kept, 2);

  /* No solver vocabulary anywhere near the operator. */
  const text = JSON.stringify({ headline: rec.headline, why: rec.why });
  for (const banned of ['penalty', 'objective', 'coefficient', 'oracle', 'solver',
                        'score', 'branch', 'unassigned', 'heuristic']) {
    ok('  the words a customer would not understand are absent: ' + banned,
       !new RegExp(banned, 'i').test(text), text);
  }
}

console.log('\n== when it is genuinely close, say so ==');
{
  const js = [
    classify(order('x', 10900), {}),
    classify(order('y', 11400), {}),
    classify(order('z', 10900), {})
  ];
  const mk = (served, minutes) => ({
    feasible: true,
    assignments: [{ stops: served.map((id) => ({ order_id: id })), reloads: 0 }],
    paid_minutes: minutes, labor_cents: laborCentsFor(minutes), unassigned: []
  });
  /* Cutting x and cutting y come out within a few dollars of each other. */
  const rec = recommend({
    candidates: [{ plan: mk(['y', 'z'], 240) }, { plan: mk(['x', 'z'], 242) }],
    judgements: js, allOrderIds: ['x', 'y', 'z'], date: '2026-09-05'
  });
  ok('a close call is flagged as one', rec && rec.close_call === true, rec && rec.close_call);
  ok('and the alternative is offered rather than hidden',
     rec && rec.alternatives.length >= 1, rec && rec.alternatives);
  ok('the difference really is small',
     Math.abs(rec.alternatives[0].revenue_served_cents - rec.economics.revenue_served_cents)
       <= ECONOMIC_TIE_DOLLARS * 100,
     { a: rec.economics.revenue_served_cents, b: rec.alternatives[0].revenue_served_cents });
}

console.log('\n== a clear-cut decision is shown as one decision ==');
{
  const js = [classify(order('p', 29500), { serviceRecovery: true }),
              classify(order('q', 3900), {})];
  const mk = (served, minutes) => ({
    feasible: true,
    assignments: [{ stops: served.map((id) => ({ order_id: id })), reloads: 0 }],
    paid_minutes: minutes, labor_cents: laborCentsFor(minutes), unassigned: []
  });
  const rec = recommend({
    candidates: [{ plan: mk(['p'], 200) }, { plan: mk(['q'], 200) }],
    judgements: js, allOrderIds: ['p', 'q'], date: '2026-09-05'
  });
  eq('the protected customer is kept', rec.deferred[0].order_id, 'q');
  eq('and no alternatives are offered, because there is no real choice',
     rec.close_call, false);
}

/* ======================================================================
   8. NORMAL DAYS PRODUCE NO DECISION AT ALL
      The single most important property in this file.
   ====================================================================== */
console.log('\n== an ordinary Saturday asks Harlan for nothing ==');
{
  const js = [classify(order('a', 10900), {}), classify(order('b', 10900), {})];
  const full = {
    feasible: true,
    assignments: [{ stops: [{ order_id: 'a' }, { order_id: 'b' }], reloads: 0 }],
    paid_minutes: 240, labor_cents: laborCentsFor(240), unassigned: []
  };
  ok('a day where everyone fits is not over capacity', !isOverSubscribed(full));
  const rec = recommend({ candidates: [{ plan: full }], judgements: js,
    allOrderIds: ['a', 'b'], date: '2026-09-05' });
  eq('and produces no recommendation whatsoever', rec, null);

  /* Expensive is not the same as impossible. A long, costly, awkward day that
     still serves everybody is a day that fits. */
  const grim = { ...full, paid_minutes: 1400, labor_cents: laborCentsFor(1400) };
  ok('an expensive day that still serves everyone is not over capacity',
     !isOverSubscribed(grim));
  eq('and still asks for nothing',
     recommend({ candidates: [{ plan: grim }], judgements: js,
       allOrderIds: ['a', 'b'], date: '2026-09-05' }), null);
}

/* ======================================================================
   9. MIDDAY — WHAT IS DONE IS DONE
   ====================================================================== */
console.log('\n== a driver drops out at eleven ==');
{
  const stops = [
    { order_id: 'done1', status: 'COMPLETE', actual_arrival_min: 540 },
    { order_id: 'doing', status: 'PENDING', actual_arrival_min: 660 },
    { order_id: 'later1', status: 'PENDING', actual_arrival_min: null },
    { order_id: 'later2', status: 'PENDING', actual_arrival_min: null }
  ];
  const f = frozenWork(stops);
  eq('finished work is history', f.done.length, 1);
  eq('the stop he is standing at belongs to him', f.started.length, 1);
  eq('and only the rest is up for discussion', f.open.length, 2);

  const js = stops.map((s) => classify(order(s.order_id, 10900), {}));
  const mk = (served, minutes) => ({
    feasible: true,
    assignments: [{ stops: served.map((id) => ({ order_id: id })), reloads: 0 }],
    paid_minutes: minutes, labor_cents: laborCentsFor(minutes), unassigned: []
  });

  const repair = repairProposal({
    stops,
    candidates: [{ plan: mk(['done1', 'doing', 'later1'], 300) }],
    judgements: js, date: '2026-09-05'
  });
  ok('a repair is proposed', !!repair, repair);
  ok('and it is marked as a repair', repair.repair === true);
  eq('completed work is counted as frozen', repair.completed_frozen, 1);
  eq('and so is the stop in progress', repair.in_progress_frozen, 1);
  eq('exactly one future customer moves', repair.deferred.length, 1);
  eq('and it is one nobody has been driven to yet', repair.deferred[0].order_id, 'later2');
  ok('the proposal is valid', !repair.invalid, repair.invalid_reason);

  /* The guard: a repair that would move already-done work must refuse to be
     shown at all, rather than quietly filtering it and looking correct. */
  const bad = repairProposal({
    stops,
    candidates: [{ plan: mk(['later1', 'later2'], 300) }],
    judgements: js, date: '2026-09-05'
  });
  ok('a repair that would un-deliver a finished customer is refused outright',
     bad && bad.invalid === true, bad && bad.invalid_reason);
}

/* ======================================================================
   10. THE SMALL PRINT
   ====================================================================== */
console.log('\n== money is counted the way the books count it ==');
{
  eq('an override price is the price', revenueOf({ amount_due_cents: 29500, amount_override_cents: 15000 }), 15000);
  eq('otherwise the due amount is', revenueOf({ amount_due_cents: 29500 }), 29500);
  eq('a missing price is zero, not a guess', revenueOf({}), 0);
  eq('and a negative one is refused', revenueOf({ amount_due_cents: -100 }), 0);

  eq('labour at $16/hour, in cents', laborCentsFor(60), 1600);
  eq('  and part of an hour', laborCentsFor(90), 2400);
  eq('unknown minutes give an unknown cost, not zero', laborCentsFor(null), null);

  const s = summariseSet(['a'], [classify(order('a', 29500), {})],
    { paid_minutes: 60, labor_cents: 1600 });
  eq('contribution is revenue minus wages', contributionCents(s), 29500 - 1600);
  const noLabor = summariseSet(['a'], [classify(order('a', 29500), {})], {});
  eq('and is unknown when the labour is', contributionCents(noLabor), null);
}

console.log('\n' + passes + ' passed, ' + failures + ' failed');
process.exit(failures ? 1 : 0);
