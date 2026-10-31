/* SATURDAY WILL NOT FIT. NOW WHAT.
 *
 * This turns "the solver could not place three orders" into the one decision
 * Harlan actually has to make, with the reasoning already done.
 *
 * ── WHAT COUNTS AS OVER-SUBSCRIBED ────────────────────────────────────────
 *
 * Exactly one thing: NO PLAN EXISTS that serves every eligible order while
 * respecting the customers' promised windows, the drivers who actually said
 * yes, what the trucks hold, the trips back to the barn, one truck loading at a
 * time, the roads, and how long a delivery takes.
 *
 * A day is NOT over-subscribed because it is expensive, or long, or awkward, or
 * because a driver would rather be home by two. Those are days that fit. If
 * every commitment can be served, every commitment IS served, and none of this
 * code runs at all — which is the single most important property here, because
 * a capacity screen that appears on an ordinary Saturday is a new chore, and
 * this product exists to remove chores.
 *
 * ── WHAT IT PRODUCES ──────────────────────────────────────────────────────
 *
 * A recommendation in plain business language: how many deliveries can be made
 * without breaking a promise, which customer to move, and why in one sentence.
 * When two answers are genuinely close it says so and offers both, because
 * pretending to mathematical certainty about which customer to disappoint is
 * worse than admitting the numbers are level and letting the person who knows
 * them decide.
 *
 * ── AND WHAT IT NEVER DOES ────────────────────────────────────────────────
 *
 * It never cancels anybody. A deferred customer is still a customer with a real
 * order; the only thing that has happened is that HSF has not yet agreed a new
 * date with them. Nothing here archives, deletes, marks delivered, or sends a
 * message. It produces a PROPOSAL and stops.
 */

import { TIER, compareSets, summariseSet, effectivelyTied, contributionCents,
         ECONOMIC_TIE_DOLLARS, OBJECTIVE, ECONOMIC_MEASURE,
         ECONOMIC_MEASURE_COMPONENTS } from './priority.mjs';

export const LABOR_RATE_CENTS_PER_HOUR = 1600;

export function laborCentsFor(paidMinutes) {
  if (paidMinutes === null || paidMinutes === undefined || !Number.isFinite(paidMinutes)) return null;
  return Math.round((paidMinutes / 60) * LABOR_RATE_CENTS_PER_HOUR);
}

const dollars = (cents) => '$' + (Math.round(cents || 0) / 100).toFixed(2);
const hours = (minutes) => (Math.round((minutes / 60) * 10) / 10) + ' hours';

/* ---------------------------------------------------------------------------
   THE STRUCTURAL GATE (5.0H.46)

   Everything downstream turns on one question, asked first and answered
   structurally rather than by arithmetic:

       DOES ANY PLAN SERVE EVERY ELIGIBLE CUSTOMER?

   If one does, that is the day. No customer-defer economics are consulted at
   all, no contribution figures are compared, and nobody is deferred because the
   numbers looked tidier without them. This replaces the old arrangement, where
   serving everybody was ENCOURAGED by a $400-per-customer term large enough to
   outweigh the economics — which worked, but only by asserting that a
   customer's existence was worth $400, which nobody had decided and no evidence
   supported.

   The difference matters beyond tidiness. A coefficient that is merely large
   enough today stops being large enough when prices or costs move, and it fails
   silently: a Freshman quietly stops being worth serving and nobody is told.
   A structural rule cannot drift.

   HONEST ABOUT ITS LIMIT. "No plan serves everyone" here means the planner
   could not find one while actively trying, not that none exists — proving
   infeasibility is a different and far more expensive question. The exact
   oracle in tests measures how often that best effort falls short; as of this
   pass it does not, across the randomised instances tested. A day wrongly
   called over-subscribed shows Harlan a decision he did not need to make, which
   is a chore rather than a broken promise, and it is visible: the customer he
   is asked about is right there on the screen.
   --------------------------------------------------------------------------- */
export function serveAllFeasible(plan) {
  return !!plan && (plan.unassigned || []).length === 0;
}

/* Which objective a day should be planned under. Exported so the planner, the
   endpoint and the tests cannot disagree about what mode they are in. */
export function objectiveFor(serveAllProbe) {
  return serveAllFeasible(serveAllProbe) ? OBJECTIVE.SERVE_ALL : OBJECTIVE.SHORTFALL;
}

export function isOverSubscribed(plan) {
  if (!plan) return false;
  return (plan.unassigned || []).length > 0;
}

/* ---------------------------------------------------------------------------
   THE INCREMENTAL FACTS

   What serving the deferred customers would actually have cost. Stated as
   CONTRIBUTION — revenue minus driver wages — and never as profit, because
   HSF's wood, fuel and equipment costs are not captured completely enough to
   subtract. Calling this profit would be stating a number the books cannot
   support.
   --------------------------------------------------------------------------- */
export function economicsOf(plan, judgements) {
  const served = (plan.assignments || []).flatMap((a) => (a.stops || []).map((s) => s.order_id));
  const summary = summariseSet(served, judgements, {
    paid_minutes: plan.paid_minutes === undefined ? null : plan.paid_minutes,
    labor_cents: plan.labor_cents === undefined
      ? laborCentsFor(plan.paid_minutes) : plan.labor_cents,
    drivers_used: (plan.assignments || []).filter((a) => (a.stops || []).length).length,
    reloads: (plan.assignments || []).reduce((n, a) => n + Number(a.reloads || 0), 0)
  });
  return summary;
}

/* THE BETTER OF TWO SHORT DAYS (logistics-next-1, production Sun 2026-11-01).
 *
 * A day that does not fit is solved twice: the serve-all probe, then the shortfall re-solve. Each is a real,
 * feasible plan, and the search can stop in different valleys: on 11/1 the probe left out a $0 friend delivery
 * and the re-solve a $330 customer, and the re-solve always replaced the probe. Both are now compared on the
 * shortfall policy itself (compareSets: promises kept, stated urgency, then revenue less driver pay, then more
 * customers) and the better one is the day. A tie keeps the re-solve, which is what the day used to be.
 * Returns { plan, attempts } where attempts says what each one left out and earned, for the screen. */
export function betterShortDay(serveAllPlan, shortfallPlan, judgements) {
  const summary = (p) => {
    if (!p) return null;
    const paid = p.objective ? p.objective.paid_minutes : null;
    return economicsOf({ ...p, paid_minutes: paid, labor_cents: laborCentsFor(paid) }, judgements);
  };
  const usable = (p) => !!p && !!p.objective && p.objective.violations === 0;
  const a = usable(serveAllPlan) ? summary(serveAllPlan) : null;
  const b = usable(shortfallPlan) ? summary(shortfallPlan) : null;
  const say = (p, s, kept) => (s ? { kept, left_out: (p.unassigned || []).map((u) => u.order_id),
    revenue_cents: s.revenue_cents, labor_cents: s.labor_cents, contribution_cents: contributionCents(s) } : null);
  let keep = shortfallPlan;
  if (a && (!b || compareSets(a, b) < 0)) keep = serveAllPlan;
  return { plan: keep, attempts: { serve_all: say(serveAllPlan, a, keep === serveAllPlan),
    shortfall: say(shortfallPlan, b, keep === shortfallPlan) } };
}

/* Every customer left out who has a pin (logistics-next-1): `pin` on their unassigned entry, and the sentence after
   the why. `pins` are the live pins, `rp` is plan.route_pins, `drivers` the roster rows (for names). In place. */
export function pinsOnLeftOut(plan, pins, rp, drivers = []) {
  const name = (id) => ((drivers || []).find((d) => String(d.id) === String(id)) || {}).display_name || 'that driver';
  for (const u of (plan && plan.unassigned) || []) {
    const p = (pins || []).find((x) => String(x.order_id) === String(u.order_id));
    const note = ((rp && rp.referral_notes) || []).find((n) => String(n.order_id) === String(u.order_id));
    if (!p && !note) continue;
    const refused = rp && rp.refused && (rp.refused.order_ids || []).map(String).includes(String(u.order_id)) ? rp.refused : null;
    const conflict = ((rp && rp.conflicts) || []).find((c) => String(c.order_id) === String(u.order_id)) || null;
    const target = (p && p.target_driver_id) || (note && note.driver_id) || null;
    const why = note && note.says ? note.says
      : (refused && refused.says) || (conflict && conflict.why) || 'HSF could not keep it and still serve everybody else.';
    u.pin = { kind: p ? p.kind : 'REFERRAL', target_driver_id: target, target_driver_name: target ? name(target) : null,
      source: p ? (p.created_by || 'OPERATOR') : 'REFERRAL', kept: false, why };
    const said = 'Your pin' + (target ? ' to ' + String(name(target)).split(' ')[0] : '') + ' was not kept: ' +
      String(why).replace(/\.$/, '') + '.';
    u.reasons = (u.reasons || []).slice(0, 1).concat([said], (u.reasons || []).slice(1));
  }
  return plan;
}

/* ---------------------------------------------------------------------------
   THE RECOMMENDATION

   `candidates` are whole plans that were actually produced and evaluated — the
   production plan first, then any alternatives worth showing. Every one is a
   real schedule, so every number quoted is a number some driver would actually
   work.
   --------------------------------------------------------------------------- */
export function recommend({ candidates, judgements, allOrderIds, date }) {
  const usable = (candidates || []).filter((c) => c && c.plan && c.plan.feasible !== false);
  if (!usable.length) return null;

  const scored = usable.map((c) => {
    const summary = economicsOf(c.plan, judgements);
    return { ...c, summary };
  }).sort((a, b) => compareSets(a.summary, b.summary));

  const best = scored[0];
  const all = new Set(allOrderIds || []);
  const servedBest = new Set(best.summary.order_ids);
  const deferred = [...all].filter((id) => !servedBest.has(id));

  if (!deferred.length) return null;   /* everybody fits after all */

  const byId = new Map(judgements.map((j) => [j.order_id, j]));
  const deferredRows = deferred.map((id) => byId.get(id)).filter(Boolean);

  /* Anything materially close to the winner is worth showing rather than
     hiding, but only when it defers DIFFERENT customers — two plans that cut
     the same person are the same decision to Harlan however they route. */
  const alternatives = [];
  for (const c of scored.slice(1)) {
    if (!effectivelyTied(best.summary, c.summary)) continue;
    const servedHere = new Set(c.summary.order_ids);
    const cut = [...all].filter((id) => !servedHere.has(id));
    if (cut.join(',') === deferred.join(',')) continue;
    alternatives.push({ candidate: c, deferred: cut });
    if (alternatives.length >= 2) break;
  }

  return {
    date,
    over_capacity: true,
    total_orders: all.size,
    served_count: best.summary.served_count,
    /* Never "dropped", never "cancelled". They are moving to another day. */
    deferred: deferredRows.map((j) => ({
      order_id: j.order_id,
      tier: j.tier,
      tier_label: j.tier_label,
      revenue_cents: j.revenue_cents,
      reasons: j.reasons
    })),
    headline: headlineFor(best.summary, deferredRows, all.size),
    why: whyFor(best, scored, deferredRows, judgements),
    economics: {
      revenue_served_cents: best.summary.revenue_cents,
      revenue_deferred_cents: deferredRows.reduce((n, j) => n + j.revenue_cents, 0),
      paid_minutes: best.summary.paid_minutes,
      labor_cents: best.summary.labor_cents,
      contribution_cents: contributionCents(best.summary),
      drivers_used: best.summary.drivers_used,
      reloads: best.summary.reloads,
      /* Named on every response so no screen and no future reader can quietly
         start calling it profit. HSF's wood, fuel and equipment costs are not
         captured well enough to subtract, and the difference is real money. */
      /* Named on every response so no screen and no future reader can quietly
         start calling this profit. HSF's wood, fuel and equipment costs are not
         captured well enough to subtract, and the difference is real money.
         The name carries the caveat; there is deliberately no field with the
         word "profit" in it, so a search for that word across an API response
         finds nothing at all. */
      measure: ECONOMIC_MEASURE,
      measure_components: ECONOMIC_MEASURE_COMPONENTS
    },
    /* What choosing this actually saves, in the terms Harlan thinks in. Only
       present when there is a runner-up to measure against — otherwise there is
       no "instead of" and quoting a saving would be inventing a comparison. */
    expected_effect: effectOf(best, scored),
    promises_kept: best.summary.protected_served,
    urgent_kept: best.summary.urgent_served,
    /* Shown only when the choice is genuinely close. */
    alternatives: alternatives.map((alt) => ({
      defers: alt.deferred.map((id) => {
        const j = byId.get(id);
        return { order_id: id, revenue_cents: j ? j.revenue_cents : null };
      }),
      served_count: alt.candidate.summary.served_count,
      revenue_served_cents: alt.candidate.summary.revenue_cents,
      paid_minutes: alt.candidate.summary.paid_minutes,
      labor_cents: alt.candidate.summary.labor_cents
    })),
    close_call: alternatives.length > 0,
    /* Stated on every recommendation so no screen can imply otherwise. */
    creates_no_cancellation: true
  };
}

/* The difference between the recommendation and the next-best alternative,
   stated as facts rather than as a score. Every number here is one a driver
   would actually work or HSF would actually bank. */
function effectOf(best, scored) {
  const runnerUp = scored.find((c) => c !== best);
  if (!runnerUp) return null;
  const b = best.summary, r = runnerUp.summary;
  const minutesSaved = (r.paid_minutes || 0) - (b.paid_minutes || 0);
  const laborSaved = (r.labor_cents || 0) - (b.labor_cents || 0);
  const cb = contributionCents(b), cr = contributionCents(r);
  return {
    fewer_paid_minutes: Math.round(minutesSaved),
    less_driver_labor_cents: Math.round(laborSaved),
    more_contribution_cents: (cb !== null && cr !== null) ? cb - cr : null,
    one_fewer_driver: (r.drivers_used || 0) > (b.drivers_used || 0),
    one_fewer_reload: (r.reloads || 0) > (b.reloads || 0),
    measure: ECONOMIC_MEASURE
  };
}

function headlineFor(summary, deferredRows, total) {
  const made = summary.served_count;
  return 'We can make ' + made + ' of ' + total + ' deliveries without breaking a promise.';
}

/* One sentence a person can act on. Reaches for the reason that actually
   decided it rather than listing everything that was true. */
function whyFor(best, scored, deferredRows, judgements) {
  const runnerUp = scored.find((c) => c !== best);

  /* The most common real reason, and the most convincing one: serving them
     would have meant putting another driver on the road. */
  if (runnerUp && runnerUp.summary.drivers_used > best.summary.drivers_used) {
    const extraMin = (runnerUp.summary.paid_minutes || 0) - (best.summary.paid_minutes || 0);
    return 'Serving ' + (deferredRows.length === 1 ? 'it' : 'them') +
      ' would need another driver and about ' + hours(Math.max(0, extraMin)) + ' of paid time.';
  }
  if (runnerUp && runnerUp.summary.reloads > best.summary.reloads) {
    return 'Serving ' + (deferredRows.length === 1 ? 'it' : 'them') +
      ' would need another trip back to the barn, which pushes everyone else later.';
  }

  const protectedCut = deferredRows.filter((j) => j.tier === TIER.PROTECTED).length;
  if (protectedCut) {
    /* This should be rare and it should read as uncomfortable, because it is. */
    return 'There is no way to fit everyone, and this one still has to move even ' +
      'though HSF has already promised it. Worth a call rather than a text.';
  }

  const kept = best.summary.protected_served + best.summary.urgent_served;
  if (kept) {
    return 'The other ' + best.summary.served_count + ' all have times they were promised ' +
      'or told us they need it by a date.';
  }
  return 'The other ' + best.summary.served_count + ' fit the day without extra driver time.';
}

/* ---------------------------------------------------------------------------
   THE PLAIN-ENGLISH SUMMARY the Operator screen renders.

   No score, no penalty, no objective coefficient, no mention of a solver. If a
   sentence here would not survive being read aloud to a customer, it does not
   belong on the screen.
   --------------------------------------------------------------------------- */
export function operatorMessage(rec, nameOf) {
  if (!rec) return null;
  const name = (id) => (nameOf && nameOf(id)) || 'A customer';
  const lines = [];
  lines.push(rec.headline);
  lines.push('');
  lines.push(rec.deferred.length === 1 ? 'Recommended to move:' : 'Recommended to move:');
  for (const d of rec.deferred) {
    lines.push('  ' + name(d.order_id) +
      (d.revenue_cents ? ' — ' + dollars(d.revenue_cents) : ''));
  }
  lines.push('');
  lines.push('Why: ' + rec.why);
  return lines.join('\n');
}

/* ---------------------------------------------------------------------------
   MIDDAY: THE DAY WAS FINE UNTIL IT WASN'T

   A driver drops out at eleven. What was a feasible Saturday is now not one,
   and the question is the same question — who moves — with two extra rules that
   are not negotiable:

     Work already DONE is history and is never reconsidered.
     Work already STARTED belongs to the driver standing in the driveway.

   Everything else is chosen by the same policy, so a disruption produces the
   same kind of decision as a busy morning rather than a different one Harlan has
   to learn separately.
   --------------------------------------------------------------------------- */
export function frozenWork(stops) {
  const done = [], started = [], open = [];
  for (const s of stops || []) {
    const st = String(s.status || 'PENDING').toUpperCase();
    if (st === 'COMPLETE' || st === 'SKIPPED' || st === 'CANCELED') done.push(s);
    else if (s.actual_arrival_min !== null && s.actual_arrival_min !== undefined) started.push(s);
    else open.push(s);
  }
  return { done, started, open };
}

/* Nothing here writes. A repair is a proposal, exactly like the plan it
   repairs, and it becomes real only when the Operator approves it. */
export function repairProposal({ stops, candidates, judgements, date }) {
  const { done, started } = frozenWork(stops);
  const frozenIds = new Set([...done, ...started].map((s) => s.order_id));

  const rec = recommend({
    candidates,
    judgements,
    allOrderIds: (stops || []).map((s) => s.order_id),
    date
  });
  if (!rec) return null;

  /* A repair that proposes moving somebody who has already been delivered to,
     or whose driver is at their house right now, is not a repair. This is the
     assertion, not a filter: if it ever fires, something upstream is wrong and
     the proposal must not be shown. */
  const touchesFrozen = rec.deferred.filter((d) => frozenIds.has(d.order_id));
  if (touchesFrozen.length) {
    return {
      ...rec,
      invalid: true,
      invalid_reason: 'A repair tried to move work that is already done or already started.'
    };
  }

  return {
    ...rec,
    repair: true,
    completed_frozen: done.length,
    in_progress_frozen: started.length
  };
}
