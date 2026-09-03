/* AN EXACT ANSWER, FOR SMALL DAYS. TEST CODE ONLY — never shipped.
 *
 * The production planner is a heuristic. It has always been a heuristic, and
 * nobody has ever known how good it is. "It produces sensible plans" is a
 * feeling, not a measurement, and the honest answer to "how much driver labour
 * does it waste" has been: we do not know.
 *
 * This finds the true best plan for a small day by enumerating every one of
 * them, so that question gets a number.
 *
 * HOW IT STAYS AN HONEST ORACLE.
 *
 * It never calls solve(). If it did, it would be marking the production
 * heuristic's homework with the production heuristic and every gap would come
 * out as zero. What it does share is the SCORER — scoreSolution(), the same
 * objective, the same scheduler, the same barn simulation, the same
 * whole-service-inside-the-window rule. That is the point: two independent
 * searches over one agreed definition of "better". If they disagree, the
 * disagreement is real.
 *
 * WHAT IT ENUMERATES
 *
 *   every assignment of every stop to a driver, or to nobody
 *   every order those stops could be visited in
 *   every way of splitting that order into barn loads
 *
 * which is (drivers+1)^stops assignments, times permutations, times
 * compositions. It is exponential and it is meant to be: correctness matters
 * here and speed does not. Six stops and three drivers is the practical
 * ceiling, which is comfortably larger than the cases where a heuristic's
 * weaknesses show up.
 */

import { evaluate, scoreSolution } from '../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';
import { INFEASIBLE_SCORE } from '../../functions/_lib/optimizer/vendor/optimizer/evaluate.ts';
import { summariseSet, compareSets } from '../../functions/_lib/priority.mjs';
import { laborCentsFor } from '../../functions/_lib/oversubscription.mjs';

/* Every ordering of a list. */
function permutations(items) {
  if (items.length <= 1) return [items.slice()];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = items.slice(0, i).concat(items.slice(i + 1));
    for (const p of permutations(rest)) out.push([items[i], ...p]);
  }
  return out;
}

/* Every way of cutting an ordered list into consecutive non-empty runs. Each
   run becomes one barn load, so this enumerates "when does he go back". */
function compositions(seq) {
  const n = seq.length;
  if (!n) return [[]];
  const out = [];
  for (let mask = 0; mask < (1 << (n - 1)); mask++) {
    const parts = [];
    let cur = [seq[0]];
    for (let i = 1; i < n; i++) {
      if (mask & (1 << (i - 1))) { parts.push(cur); cur = [seq[i]]; }
      else cur.push(seq[i]);
    }
    parts.push(cur);
    out.push(parts);
  }
  return out;
}

/* Every load-shaped plan for ONE driver's set of stops. */
function driverPlans(stopIndices, loadPointId) {
  if (!stopIndices.length) return [[]];
  const plans = [];
  for (const order of permutations(stopIndices)) {
    for (const parts of compositions(order)) {
      plans.push(parts.map((stops) => ({ loadPointId, stops, pinned: [] })));
    }
  }
  return plans;
}

/* THE ORACLE.
 *
 * Returns the best feasible solution under the production objective, plus how
 * much of the space it had to look at — reported so a case that silently got
 * too big to enumerate cannot be mistaken for a case that was searched. */
export function exactBest(input, opts = {}) {
  const stopCount = input.stops.length;
  const driverCount = input.drivers.length;
  const loadPointId = (input.loadPoints && input.loadPoints[0] && input.loadPoints[0].id) ||
                      input.homeBaseId || 'barn';
  const limit = opts.maxCandidates || 4_000_000;

  if (stopCount > 7 || driverCount > 3) {
    throw new Error('The oracle is for small days: <= 7 stops and <= 3 drivers, got ' +
      stopCount + ' and ' + driverCount + '.');
  }

  let best = null, bestScore = INFEASIBLE_SCORE, considered = 0, feasibleSeen = 0;

  /* Assignment of each stop to a driver index, or -1 for nobody. Leaving a
     customer unserved is a legitimate (heavily penalised) option and the
     objective already prices it, so it must be in the space rather than
     assumed away. */
  const assignment = new Array(stopCount).fill(-1);

  const walk = (i) => {
    if (considered > limit) return;
    if (i === stopCount) {
      const perDriver = Array.from({ length: driverCount }, () => []);
      const unassigned = [];
      for (let s = 0; s < stopCount; s++) {
        if (assignment[s] < 0) unassigned.push(s);
        else perDriver[assignment[s]].push(s);
      }

      /* Cartesian product of each driver's own load-shaped plans. */
      const optionsPerDriver = perDriver.map((stops) => driverPlans(stops, loadPointId));
      const idx = new Array(driverCount).fill(0);
      for (;;) {
        const driverLoads = optionsPerDriver.map((opts2, d) => opts2[idx[d]]);
        const sol = { driverLoads, unassigned: unassigned.slice() };
        considered++;
        const score = scoreSolution(sol, input);
        if (score < bestScore) {
          bestScore = score;
          best = JSON.parse(JSON.stringify(sol));
        }
        if (score < INFEASIBLE_SCORE) feasibleSeen++;
        if (considered > limit) return;

        let carry = driverCount - 1;
        while (carry >= 0) {
          idx[carry]++;
          if (idx[carry] < optionsPerDriver[carry].length) break;
          idx[carry] = 0; carry--;
        }
        if (carry < 0) break;
      }
      return;
    }
    for (let d = -1; d < driverCount; d++) {
      assignment[i] = d;
      walk(i + 1);
    }
    assignment[i] = -1;
  };

  walk(0);

  const evaluation = best ? evaluate(best, input, true) : null;
  return {
    solution: best,
    score: bestScore,
    evaluation,
    feasible: !!(evaluation && evaluation.feasible),
    paidMinutes: evaluation ? evaluation.paidMinutes : null,
    laborDollars: evaluation ? evaluation.laborDollars : null,
    candidatesConsidered: considered,
    feasibleFound: feasibleSeen,
    exhausted: considered <= limit
  };
}

/* What the production heuristic produces for the same input, measured the same
   way, so the two numbers are comparable rather than merely adjacent. */
export function productionResult(input, solve) {
  /* Only the seed is pinned, because that is all recommendPlan() pins. Passing
     a restart count here would measure a solver configuration that production
     never runs — and would have hidden the restart-budget defect this file was
     written to find. */
  const result = solve(input, { seed: input.assumptions.optimizerSeed });
  const evaluation = result.evaluation || evaluate(result.solution, input, true);
  return {
    solution: result.solution,
    score: scoreSolution(result.solution, input),
    evaluation,
    feasible: !!evaluation.feasible,
    paidMinutes: evaluation.paidMinutes,
    laborDollars: evaluation.laborDollars
  };
}

/* The comparison, in the units the business cares about. */
export function compare(input, solve) {
  const exact = exactBest(input);
  const prod = productionResult(input, solve);
  const gapMinutes = (exact.feasible && prod.feasible)
    ? Math.round((prod.paidMinutes - exact.paidMinutes) * 10) / 10 : null;
  return {
    exact, production: prod,
    gapMinutes,
    gapDollars: gapMinutes === null ? null : Math.round((gapMinutes / 60) * 16 * 100) / 100,
    /* A feasibility disagreement is far more serious than a few minutes: it
       means one of them broke a customer promise the other kept. */
    feasibilityDisagreement: exact.feasible !== prod.feasible
  };
}

/* ===========================================================================
   THE OVER-SUBSCRIBED ORACLE (5.0H.45)

   When a day cannot fit everyone, "best" stops being a number and becomes a
   policy question: which customers should be served. exactBest() above already
   enumerates every solution INCLUDING the ones that leave people out — the
   assignment walk gives every stop the option of -1, nobody — so the served set
   is already part of the space it searches.

   What it cannot do is rank two served sets the way HSF's policy ranks them,
   because the production objective is one scalar and the policy is
   lexicographic on purpose: a promise must not be purchasable with revenue, and
   any single number can be out-bid.

   So this enumerates the same space and ranks with compareSets() — the same
   authority the production recommendation uses. Two independent searches over
   one written-down policy, which is what makes a disagreement mean something.
   =========================================================================== */

/* Every subset of stops that COULD be served, each with its own best schedule.
   Exponential twice over and entirely deliberate: correctness here, speed
   never. */
export function exactBestServedSet(input, judgements, opts = {}) {
  const stopCount = input.stops.length;
  const driverCount = input.drivers.length;
  if (stopCount > 7 || driverCount > 3) {
    throw new Error('The served-set oracle is for small days: <= 7 stops and <= 3 drivers, got ' +
      stopCount + ' and ' + driverCount + '.');
  }

  const loadPointId = (input.loadPoints && input.loadPoints[0] && input.loadPoints[0].id) ||
                      input.homeBaseId || 'barn';
  const orderIdOf = (i) => input.stops[i].orderId;

  /* For each subset, the cheapest FEASIBLE schedule that serves exactly it.
     Subsets with no feasible schedule are simply not options — a set nobody
     could actually drive is not a business choice. */
  const bySubset = new Map();
  let consideredCount = 0;

  const assignment = new Array(stopCount).fill(-1);
  const walk = (i) => {
    if (i === stopCount) {
      const perDriver = Array.from({ length: driverCount }, () => []);
      const unassigned = [];
      for (let s = 0; s < stopCount; s++) {
        if (assignment[s] < 0) unassigned.push(s); else perDriver[assignment[s]].push(s);
      }
      const key = perDriver.flat().sort((x, y) => x - y).join(',');

      const optionsPerDriver = perDriver.map((stops) => driverPlans(stops, loadPointId));
      const idx = new Array(driverCount).fill(0);
      for (;;) {
        const sol = {
          driverLoads: optionsPerDriver.map((o, d) => o[idx[d]]),
          unassigned: unassigned.slice()
        };
        consideredCount++;
        const ev = evaluate(sol, input, true);
        if (ev.feasible) {
          const prev = bySubset.get(key);
          /* Within one served set, cheaper labour is simply better — the policy
             has nothing to say about how a fixed set of customers is routed. */
          if (!prev || ev.paidMinutes < prev.evaluation.paidMinutes) {
            bySubset.set(key, {
              solution: JSON.parse(JSON.stringify(sol)),
              evaluation: ev,
              servedIndices: perDriver.flat()
            });
          }
        }

        let carry = driverCount - 1;
        while (carry >= 0) {
          idx[carry]++;
          if (idx[carry] < optionsPerDriver[carry].length) break;
          idx[carry] = 0; carry--;
        }
        if (carry < 0) break;
      }
      return;
    }
    for (let d = -1; d < driverCount; d++) { assignment[i] = d; walk(i + 1); }
    assignment[i] = -1;
  };
  walk(0);

  /* THE STRUCTURAL GATE, ORACLE SIDE (5.0H.46).

     If ANY feasible schedule serves every customer, those are the only options
     worth ranking — the same rule production follows, applied here so the two
     are answering the same question. Without it the oracle would happily
     declare that a day everybody fits into is better off without a $39
     Freshman, and then mark production wrong for serving them. */
  const everyone = input.stops.length;
  const allEntries = [...bySubset.values()];
  const serveAll = allEntries.filter((e) => e.servedIndices.length === everyone);
  const considered = serveAll.length ? serveAll : allEntries;

  /* Now rank by POLICY, not by score. */
  const options = considered.map((entry) => {
    const served = entry.servedIndices.map(orderIdOf);
    const driversUsed = entry.solution.driverLoads
      .filter((loads) => loads.some((l) => l.stops.length)).length;
    const reloads = entry.solution.driverLoads
      .reduce((n, loads) => n + Math.max(0, loads.filter((l) => l.stops.length).length - 1), 0);
    const summary = summariseSet(served, judgements, {
      paid_minutes: entry.evaluation.paidMinutes,
      labor_cents: laborCentsFor(entry.evaluation.paidMinutes),
      drivers_used: driversUsed,
      reloads
    });
    return { ...entry, served, summary };
  }).sort((a, b) => compareSets(a.summary, b.summary));

  return {
    best: options[0] || null,
    options,
    /* Every feasible set, gate or no gate — the caller needs this to tell a
       day that FITS from a day that merely got planned. */
    allOptions: allEntries.map((e) => e.servedIndices.map(orderIdOf)),
    serveAllExists: serveAll.length > 0,
    candidatesConsidered: consideredCount,
    feasibleSets: options.length
  };
}

/* The production side of the same question: what does the real planner choose
   to serve, judged by the same authority? */
export function productionServedSet(input, judgements, solve) {
  const result = solve(input, { seed: input.assumptions.optimizerSeed });
  const ev = result.evaluation || evaluate(result.solution, input, true);
  const servedIdx = result.solution.driverLoads.flatMap((loads) =>
    loads.flatMap((l) => l.stops));
  const served = servedIdx.map((i) => input.stops[i].orderId);
  const driversUsed = result.solution.driverLoads
    .filter((loads) => loads.some((l) => l.stops.length)).length;
  const reloads = result.solution.driverLoads
    .reduce((n, loads) => n + Math.max(0, loads.filter((l) => l.stops.length).length - 1), 0);
  return {
    solution: result.solution,
    evaluation: ev,
    served,
    summary: summariseSet(served, judgements, {
      paid_minutes: ev.paidMinutes,
      labor_cents: laborCentsFor(ev.paidMinutes),
      drivers_used: driversUsed,
      reloads
    })
  };
}

/* The comparison, in the terms the policy is written in. A production set that
   serves FEWER protected customers is a policy violation and is reported as
   one — separately from merely leaving money on the table, because they are
   different kinds of wrong. */
/* The whole comparison, run the way production runs it (5.0H.46).
 *
 * Production plans in TWO phases: probe for a plan that serves everybody, and
 * only if none is found re-plan under the shortfall objective. A comparison
 * that skipped the probe would be judging production against a question it does
 * not ask, so `buildFor` lets the caller rebuild the input under each
 * objective exactly as the endpoint does.
 *
 * Given only one input, the objective it was built with is used for both
 * phases — fine for a case that is over-subscribed either way, and the reason
 * `serveAllExists` is reported so a test can tell the difference. */
export function compareServedSets(input, judgements, solve, buildFor) {
  const exact = exactBestServedSet(input, judgements);

  const serveAllInput = buildFor ? buildFor('SERVE_ALL') : input;
  let prod = productionServedSet(serveAllInput, judgements, solve);
  let objectiveUsed = 'SERVE_ALL';
  if (prod.served.length !== input.stops.length) {
    objectiveUsed = 'SHORTFALL';
    prod = productionServedSet(buildFor ? buildFor('SHORTFALL') : input, judgements, solve);
  }

  if (!exact.best) {
    return { exact, production: prod, comparable: false, objectiveUsed };
  }

  const e = exact.best.summary, p = prod.summary;
  const sameSet = e.order_ids.slice().sort().join(',') === p.order_ids.slice().sort().join(',');

  return {
    exact, production: prod, comparable: true, objectiveUsed,
    /* True when a plan serving EVERY customer exists — the question the
       structural gate turns on. */
    serve_all_exists: exact.serveAllExists,
    exact_match: sameSet,
    policy_violation:
      p.protected_served < e.protected_served ||
      (p.protected_served === e.protected_served && p.urgent_served < e.urgent_served),
    protected_gap: e.protected_served - p.protected_served,
    urgent_gap: e.urgent_served - p.urgent_served,
    /* Positive means production left contribution on the table. */
    economic_gap_cents:
      (e.revenue_cents - (e.labor_cents || 0)) - (p.revenue_cents - (p.labor_cents || 0)),
    labor_gap_minutes: Math.round(((p.paid_minutes || 0) - (e.paid_minutes || 0)) * 10) / 10,
    served_gap: e.served_count - p.served_count
  };
}
