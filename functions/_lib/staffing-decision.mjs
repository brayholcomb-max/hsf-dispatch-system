/* HOW MANY DRIVERS, AND WHO TO ASK (S5, owner rules of 2026-09-18).
 *
 * THE OWNER'S RULES, in the order they bind:
 *
 *   1. CUSTOMER WINDOWS ARE HARD. A window "10:00 AM – 2:00 PM" means arrive no earlier than 10:00 and be FINISHED
 *      by 2:00. The planner already enforces exactly that (schedule.ts fitIntoIntervals, since 5.0H.48B), so every
 *      plan compared here is judged by the same rule; a plan that breaks one is not "cheaper", it is not a plan.
 *   2. AMONG PLANS THAT KEEP EVERY PROMISE, THE MOST PROFITABLE WINS. Revenue is the same whoever drives the
 *      booked orders, so that means the lowest SUPPORTED fulfillment cost — the planner's own paid-time labor
 *      (paid minutes × the settled rate), which already includes barn, travel, service, loading, reloads and the
 *      final count. Nothing is invented: no fuel, mileage, risk or overtime figure HSF does not hold.
 *   3. TIES GO TO FEWER DRIVERS. No materiality threshold is invented; equal cents is a tie.
 *
 * THREE ANSWERS, and the difference between them is the point:
 *
 *   REQUIRED   the confirmed drivers cannot keep every promise; N more are the fewest that can.
 *   SUGGESTED  the confirmed drivers can do it, but N more are expected to cost less.
 *   ENOUGH     the confirmed drivers can do it and nothing cheaper exists.
 *
 * A long day is not a reason. If one driver is the cheapest way to keep every promise, the answer is one driver.
 *
 * HOW IT DECIDES. The day is assembled once (dayWorld: orders, roads, judgements) and solved several times by the
 * same planner for different rosters: the confirmed drivers; each of the best few people to ask added; and the best
 * pairs. The planner itself is free to leave an offered driver unused, so "offered but not used" is read, honestly,
 * as "not needed".
 *
 * A DRIVER WITH NO KNOWN TRUCK SIZE IS STILL A DRIVER. They are solved with a PROVISIONAL capacity from HSF's own
 * fleet evidence (same make and model first, then the truck's own model figure, then the fleet median), marked
 * ESTIMATED everywhere it appears, and Bray is asked to get the truck details. The real day keeps refusing to send a
 * route on an estimate — that guard (Stage K) is unchanged; this is only the question of who to ask.
 *
 * WHAT IT NEVER DOES: text a driver, record an answer for anyone, or change a plan. It says what a phone call would
 * be worth and to whom.
 */
import { dayWorld } from './day-inputs.mjs';
import { dayFeasibility } from './day-feasibility.mjs';
import { effectiveWindow, windowFlagWords } from './effective-window.mjs';
import { summarize } from './contingency.mjs';
/* ONE LINE OF `staffing-readiness.mjs` (P3, 2026-09-20). The staged branch kept this in a
   518-line module the rest of which live does not have and does not need. The predicate itself is
   three lines over two helpers live already owns, so it is stated here rather than dragging a
   module across to carry it: the only capacity a plan may be built from is approval's answer, in
   Juniors, or null. Null means "cannot be planned" — never 0, because 0 is a number and
   arithmetic carries it into a route.
   ONE FUNCTION, NOT A COPY (OS1 review S5): it is trucks.mjs's own planningCapacityOf, the one the
   planner and approval use, so the staffing answer cannot drift from them. */
import { planningCapacityOf } from './trucks.mjs';
import { raiseMany, dischargeMany } from './obligations.mjs';
import { absorptionScenarios, resilienceOption, PREMIUM_CEILING } from './staffing-tightness.mjs';

/* People solved for, before any solving: bounded because every one is a full solve, and one solve of a six-delivery
   Saturday costs about two seconds of Worker CPU in production (measured 2026-09-18). Four singles and one pair keep
   the whole decision to six solves. */
export const MAX_CANDIDATES = 4;
/* Of those, how many are paired to price a two-more roster (2 → one pair). */
export const PAIR_POOL = 2;
/* THE BOUNDED SEARCH (ST1). In solve units: one full-day solve is 1 (≈1.9 s of Worker CPU for a
   six-delivery Saturday, measured 2026-09-18); a residual solve (one candidate, only the left-over
   deliveries) about 0.15 of one. Kept in hundredths so the arithmetic is exact. */
export const STAFFING_SOLVE_BUDGET = 10;
export const RESIDUAL_UNIT_100 = 15;
export const RESIDUAL_MAX = 12;
export const FULL_TOP_K = 3;

const median = (xs) => {
  const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : Math.round(((a[m - 1] + a[m]) / 2) * 100) / 100;
};
const modelKey = (t) => (t && t.make && t.model) ? (String(t.make) + ' ' + String(t.model)).trim().toLowerCase() : null;

/* THE TRUCK A WHAT-IF MAY USE for one driver. Known → itself. Otherwise an ESTIMATED stand-in. */
export function provisionalTruckFor(driverId, ownTruck, fleet) {
  const known = ownTruck ? planningCapacityOf(ownTruck) : null;
  if (known !== null && known !== undefined) {
    return { truck: ownTruck, je: known, estimated: false, basis: 'RECORDED' };
  }
  const plannable = (fleet || []).map((t) => ({ t, je: planningCapacityOf(t) })).filter((x) => Number.isFinite(x.je));
  let je = null, basis = null;
  const key = modelKey(ownTruck);
  if (key) {
    je = median(plannable.filter((x) => modelKey(x.t) === key).map((x) => x.je));
    if (je !== null) basis = 'SAME_MODEL_IN_FLEET';
  }
  if (je === null && ownTruck && Number.isFinite(Number(ownTruck.model_planning_je)) && Number(ownTruck.model_planning_je) > 0) {
    je = Number(ownTruck.model_planning_je); basis = 'THIS_TRUCK_MODEL_FIGURE';
  }
  if (je === null) { je = median(plannable.map((x) => x.je)); basis = je === null ? null : 'FLEET_MEDIAN'; }
  if (je === null) return { truck: null, je: null, estimated: true, basis: 'NO_FLEET_EVIDENCE' };
  return {
    truck: {
      ...(ownTruck || {}),
      id: (ownTruck && ownTruck.id) || ('provisional:' + driverId),
      driver_id: driverId,
      active: 1,
      capacity_evidence: 'MODEL_ESTIMATE',
      capacity_juniors: 0,
      model_planning_je: je,
      observed_lower_je: null, observed_upper_je: null,
      name: (ownTruck && ownTruck.name) || 'Truck (size estimated)'
    },
    je, estimated: true, basis
  };
}

const keepsEveryPromise = (s) => !!(s && s.feasible && s.deferred === 0 && s.violations === 0);
const cents = (s) => (s && Number.isFinite(Number(s.labor_cents)) ? Number(s.labor_cents) : Infinity);
/* The resilience ceiling, in whole per cent, so the KEEP-versus-REPLACE comparison stays in integer cents. */
const CEILING_PCT = Math.round(PREMIUM_CEILING * 100);

/* WHO A PLAN ACTUALLY USES (ST1, 2026-09-27).
 *
 * "More drivers" is the ADDED drivers the plan puts to work — never `drivers_used − confirmed`. That
 * subtraction reads a SWAP (the plan uses Conrad and leaves Lowell home) as "0 more", and on 2026-09-25
 * it printed FIND 0 MORE DRIVERS on a day that needed a driver.
 *
 * The engine's own summaries carry `work_by_driver` (one key per driver who has stops), so who is used
 * is READ, not inferred. A summary without it (a hand-built one) is read conservatively: added drivers
 * count first (they are what differs from the crew), and when the confirmed crew alone could not keep
 * every promise, a plan that does keep them is using at least one added driver. */
export function optionShape(o, { confirmedIds = null, confirmedCount = 0, baseFeasible = false, baseUsed = null } = {}) {
  const s = (o && o.summary) || {};
  const added = (o && o.added) || [];
  const used = Math.max(0, Number(s.drivers_used) || 0);
  const nConfirmed = confirmedIds ? confirmedIds.length : (Number(confirmedCount) || 0);
  let addedUsed, dropped;
  if (s.work_by_driver && typeof s.work_by_driver === 'object') {
    const keys = new Set(Object.keys(s.work_by_driver));
    addedUsed = added.filter((id) => keys.has(id));
    /* Dropped = a confirmed driver the crew's own plan used and this one does not. One the crew's plan
       left home too was never going to work that day, and is not "replaced". */
    dropped = confirmedIds ? confirmedIds.filter((id) => !keys.has(id) && (!baseUsed || baseUsed.has(id)))
      : Math.max(0, nConfirmed - Math.max(0, keys.size - addedUsed.length));
  } else {
    let n = Math.min(added.length, Math.max(0, used - nConfirmed));
    if (n === 0 && !baseFeasible && keepsEveryPromise(s) && added.length && used > 0) n = Math.min(added.length, used);
    addedUsed = added.slice(0, n);
    dropped = Math.max(0, nConfirmed - Math.max(0, used - n));
  }
  const droppedN = Array.isArray(dropped) ? dropped.length : dropped;
  const mode = !addedUsed.length ? 'NONE' : (o && o.keep_for ? 'KEEP_ADD' : (droppedN > 0 ? 'REPLACE' : 'ADD'));
  return { added_used: addedUsed, confirmed_dropped: Array.isArray(dropped) ? dropped : null, dropped_n: droppedN, mode };
}
const optionKey = (added) => (added || []).slice().sort().join('+');

/* PURE: the answer from the solved options. `options` are { added: [driver ids], summary }, and an option
 * with `keep_for: <key of a REPLACE option's added>` is that option's KEEP_ADD twin: the same roster, with
 * each confirmed driver the REPLACE plan left home pinned to his own base-plan stops.
 *
 * `confirmed` is the confirmed count; `confirmed_ids` (the engine always passes them) lets a swap name who
 * would be left home; `accepted_ids` are confirmed drivers who accepted a work offer — a human commitment
 * that a sub-ceiling saving never overrides. `names` (id → display name) only feeds the words. */
export function decide({ confirmed, confirmed_ids = null, accepted_ids = [], names = null, base, options,
                         estimated_ids = null }) {
  const nConfirmed = confirmed_ids ? confirmed_ids.length : (Number(confirmed) || 0);
  const baseFeasible = keepsEveryPromise(base);
  const baseUsed = base && base.work_by_driver && typeof base.work_by_driver === 'object'
    ? new Set(Object.keys(base.work_by_driver)) : null;
  const all = [{ added: [], summary: base }, ...(options || [])].map((o) => ({ ...o,
    shape: optionShape(o, { confirmedIds: confirmed_ids, confirmedCount: nConfirmed, baseFeasible, baseUsed }) }));
  const baseOpt = all[0];
  baseOpt.shape = { added_used: [], confirmed_dropped: [], dropped_n: 0, mode: 'NONE' };
  const more = (o) => o.shape.added_used.length;

  /* A CONFIRMED DRIVER IS NEVER SILENTLY REPLACED (owner rule, 2026-09-27). A plan that leaves a confirmed
     driver home (REPLACE) is never the answer by itself, however much cheaper it is. His KEEP twin — the
     same roster, with him pinned to his own base-plan stops — is kept whenever it is feasible. When keeping
     him is infeasible, or costs more than the 7% ceiling over releasing him (the ceiling is only the
     economic comparison, never permission), the answer SURFACES that as a decision for a person: "keep or
     release?". Nobody is released by this function, ever. */
  const keepBy = new Map(all.filter((o) => o.keep_for).map((o) => [o.keep_for, o]));
  const superseded = new Set();
  const keepReplace = [];
  for (const r of all) {
    if (r.shape.mode !== 'REPLACE' || !keepsEveryPromise(r.summary)) continue;
    superseded.add(r);
    const k = keepBy.get(optionKey(r.added)) || null;
    const kFeasible = !!(k && keepsEveryPromise(k.summary));
    const droppedIds = r.shape.confirmed_dropped || [];
    const accepted = droppedIds.filter((id) => (accepted_ids || []).includes(id));
    const rc = cents(r.summary);
    /* What keeping him costs: his KEEP twin; on a day the crew already covers, the crew's own plan. */
    const keepCost = kFeasible ? cents(k.summary) : (baseFeasible ? cents(base) : null);
    let why;
    if (keepCost === null || keepCost === Infinity) why = k ? 'KEEP_NOT_FEASIBLE' : 'KEEP_NOT_SOLVED';
    else if (keepCost * 100 > rc * (100 + CEILING_PCT)) why = 'KEEP_COSTS_MORE';
    else why = accepted.length ? 'ACCEPTED_SHIFT' : 'WITHIN_CEILING';
    keepReplace.push({ added: r.added, adds: r.shape.added_used, dropped: droppedIds, accepted,
      chosen: why === 'KEEP_NOT_FEASIBLE' || why === 'KEEP_NOT_SOLVED' ? 'DECIDE' : 'KEEP', why,
      decision_needed: why === 'KEEP_NOT_FEASIBLE' || why === 'KEEP_NOT_SOLVED' || why === 'KEEP_COSTS_MORE',
      replace_cents: rc === Infinity ? null : rc,
      keep_cents: keepCost === null || keepCost === Infinity ? null : keepCost,
      extra_cents: keepCost !== null && keepCost !== Infinity && rc !== Infinity ? keepCost - rc : null,
      premium_pct: keepCost !== null && keepCost !== Infinity && rc > 0 && rc !== Infinity
        ? Math.round((keepCost - rc) / rc * 1000) / 10 : null,
      option: r });
  }
  /* The one decision put in front of a person: the cheapest swap that needs one. */
  const pending = keepReplace.filter((x) => x.decision_needed)
    .sort((x, y) => (x.replace_cents ?? Infinity) - (y.replace_cents ?? Infinity))[0] || null;
  const decisionNeeded = pending ? {
    kind: 'KEEP_OR_RELEASE', why: pending.why,
    keep: pending.dropped, keep_names: names ? pending.dropped.map((id) => names[id] || null) : null,
    instead: pending.adds, instead_names: names ? pending.adds.map((id) => names[id] || null) : null,
    extra_cents: pending.extra_cents, premium_pct: pending.premium_pct, accepted: pending.accepted
  } : null;
  const publicKeepReplace = keepReplace.map(({ option, ...x }) => x);

  const feasible = all.filter((o) => keepsEveryPromise(o.summary) && !superseded.has(o));
  /* A DRIVER WITH NO TRUCK HSF CAN PLAN IS NOT A READY ANSWER (DP1). He is solved on an estimated
     stand-in (the owner's rule: still a driver, still worth asking when nobody else will do), but the
     real plan refuses to route him until his truck is entered. So among plans that keep every promise,
     one that needs nobody on an estimate wins first; cost decides among equals. `estimated_ids` is who
     is on an estimate; without it (a hand-built call) the order is exactly as before. */
  const est = new Set(estimated_ids || []);
  const onEstimate = (o) => (est.size ? o.shape.added_used.filter((id) => est.has(id)).length : 0);
  const best = feasible.slice().sort((a, b) =>
    (onEstimate(a) - onEstimate(b)) ||
    (cents(a.summary) - cents(b.summary)) || (a.summary.drivers_used - b.summary.drivers_used) ||
    (more(a) - more(b)) || (a.added.length - b.added.length))[0] || null;
  const about = (o, extra, modeOverride = null) => ({ ...extra, mode: modeOverride || (o ? o.shape.mode : null),
    adds: o ? o.shape.added_used : [], replaces: o ? (o.shape.confirmed_dropped || []) : [],
    replaces_n: o ? o.shape.dropped_n : 0,
    swap: o && (o.shape.mode === 'REPLACE') ? {
      in: names ? o.shape.added_used.map((id) => names[id] || null) : null,
      out: names && o.shape.confirmed_dropped ? o.shape.confirmed_dropped.map((id) => names[id] || null) : null,
      in_n: more(o), out_n: o.shape.dropped_n } : null,
    kept: o && o.shape.mode === 'KEEP_ADD' && names
      ? keepReplace.filter((x) => !x.decision_needed || x.why === 'KEEP_COSTS_MORE').filter((x) => optionKey(x.added) === o.keep_for)
        .flatMap((x) => x.dropped.map((id) => names[id] || null)).filter(Boolean)
      : [],
    decision_needed: decisionNeeded,
    keep_replace: publicKeepReplace });

  if (baseFeasible) {
    if (!best || best === baseOpt || more(best) === 0 || cents(best.summary) >= cents(base)) {
      return about(null, { state: 'ENOUGH', confirmed: nConfirmed, required_more: 0, optimal_more: 0, best_option: baseOpt });
    }
    return about(best, { state: 'SUGGESTED', confirmed: nConfirmed, required_more: 0, optimal_more: more(best), best_option: best,
      saves_cents: cents(base) - cents(best.summary) });
  }
  if (!feasible.length) {
    /* ONLY A SWAP KEEPS EVERY PROMISE. That is a person's decision, said as one — never applied. */
    if (pending) {
      const r = pending.option;
      return about(r, { state: 'REQUIRED', confirmed: nConfirmed, required_more: more(r), optimal_more: more(r),
        best_option: r, fewest_option: r }, 'KEEP_OR_RELEASE');
    }
    return about(null, { state: 'REQUIRED', confirmed: nConfirmed, required_more: null, optimal_more: null, best_option: null,
      tried_up_to: Math.max(0, ...all.map((o) => o.added.length)) });
  }
  /* The crew alone was solved infeasible, yet a plan that uses nobody added keeps every promise: the base
     search missed. That plan IS the crew's plan — never "FIND 0 MORE". */
  const miss = feasible.filter((o) => more(o) === 0).sort((a, b) => cents(a.summary) - cents(b.summary))[0];
  if (miss) {
    return about(null, { state: 'ENOUGH', confirmed: nConfirmed, required_more: 0, optimal_more: 0, best_option: miss,
      base_search_miss: true });
  }
  const fewest = feasible.slice().sort((a, b) => more(a) - more(b) || onEstimate(a) - onEstimate(b) ||
    cents(a.summary) - cents(b.summary))[0];
  return about(fewest, { state: 'REQUIRED', confirmed: nConfirmed, required_more: more(fewest), optimal_more: more(best),
    best_option: best, fewest_option: fewest });
}

const joinNames = (xs) => xs.length <= 1 ? (xs[0] || '') : xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
const firstName = (n) => String(n || '').split(' ')[0];
/* "Conrad instead of Lowell", from the decision alone. Without names it still says it is a swap. */
function swapWords(d) {
  const sw = d.swap || {};
  const ins = (sw.in || []).filter(Boolean).map(firstName), outs = (sw.out || []).filter(Boolean).map(firstName);
  const inN = sw.in_n || d.required_more || d.optimal_more || 1, outN = sw.out_n || 1;
  const inW = ins.length === inN ? joinNames(ins) : (inN === 1 ? 'a different driver' : inN + ' different drivers');
  const outW = outs.length === outN ? joinNames(outs) : (outN === 1 ? '1 confirmed driver' : outN + ' confirmed drivers');
  return { inW, outW, pair: inW + ' instead of ' + outW };
}
/* THE KEEP-OR-RELEASE QUESTION (owner rule 2026-09-27), in words, from the stored decision alone. */
export function keepOrReleaseWords(dn) {
  if (!dn) return null;
  const keep = (dn.keep_names || []).filter(Boolean).map(firstName);
  const inst = (dn.instead_names || []).filter(Boolean).map(firstName);
  const who = keep.length ? joinNames(keep) : (((dn.keep || []).length || 1) === 1 ? 'a confirmed driver' : 'confirmed drivers');
  const other = inst.length ? joinNames(inst) : 'a different driver';
  const him = keep.length === 1 || (dn.keep || []).length === 1 ? 'He stays' : 'They stay';
  const why = dn.why === 'KEEP_COSTS_MORE'
    ? 'costs $' + ((Number(dn.extra_cents) || 0) / 100).toFixed(2) + ' more' +
      (dn.premium_pct !== null && dn.premium_pct !== undefined ? ' (' + dn.premium_pct + '%)' : '') + ' than ' + other + ' instead'
    : (dn.why === 'KEEP_NOT_FEASIBLE' ? 'is not feasible: no plan with ' + (keep.length === 1 ? 'him' : 'them') + ' keeps every promise'
      : 'has not been shown to keep every promise');
  return 'Keeping ' + who + ' ' + why + '. Keep or release? ' + him + ' unless you decide.';
}

/* HOURS, NOT HEADS (money-texts-1, owner 2026-10-25: "two drivers who both stop at noon are not '2 confirmed' for an
 * all-day 7-Junior day"). The crew's own plan is read against the hours each driver gave (availability estimated_end,
 * or the must-be-done-by bound, through effectiveWindow): a soft end is an estimate the planner may run past, so a plan
 * that "keeps every promise" can still have both drivers working until 3 PM after both said noon. Pure.
 *
 *   crew      [{ driver_id, name, end_min }]   end_min null = no end given (as long as needed)
 *   work      work_by_driver of the crew's plan ({ ends_at: 'HH:MM' })
 *   deferred  deliveries the crew's plan could not take
 * Returns { gap, cover_end_min, cover_end, work_end, overflow_minutes, needs, words, headline, why } or { gap: false }. */
const clockMin = (t) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; };
export const twelveClock = (min) => {
  if (min === null || min === undefined || !Number.isFinite(Number(min))) return null;
  const h = Math.floor(min / 60) % 24, m = Math.round(min % 60);
  return (h % 12 === 0 ? 12 : h % 12) + ':' + String(m).padStart(2, '0') + ' ' + (h < 12 ? 'AM' : 'PM');
};
export const COVERAGE_GRACE_MIN = 30;
export const COVERAGE_EARLY_END_MIN = 15 * 60;
export function crewCoverage({ crew = [], work = {}, deferred = 0, requiredMore = null } = {}) {
  if (!crew.length) return { gap: false };
  if (crew.some((c) => c.end_min === null || c.end_min === undefined)) return { gap: false };
  const coverEnd = Math.max(...crew.map((c) => Number(c.end_min)));
  let overflow = 0, workEnd = null;
  const over = [];
  for (const c of crew) {
    const w = work && work[c.driver_id];
    /* day-recovery-1: an end is measured at his last delivery unless he must be back at the barn by it. */
    const e = w ? clockMin(c.end_measure === 'BACK_AT_BARN' ? w.ends_at : (w.last_delivery_at || w.ends_at)) : null;
    if (e === null) continue;
    if (workEnd === null || e > workEnd) workEnd = e;
    const o = Math.max(0, e - Number(c.end_min));
    if (o > 0) { overflow += o; over.push(c); }
  }
  const left = Math.max(0, Number(deferred) || 0);
  /* A GAP IN HOURS: the plan runs past the ends they gave, or deliveries are left over and the crew stops early (before
     3 PM). Deliveries left over by a crew that works until evening are a truck or promise problem, said as before. */
  const hoursShort = overflow >= COVERAGE_GRACE_MIN || (left > 0 && coverEnd < COVERAGE_EARLY_END_MIN);
  if (!hoursShort) return { gap: false, cover_end_min: coverEnd, cover_end: twelveClock(coverEnd) };
  const dayEnd = Math.max(workEnd || 0, 18 * 60);   /* late slots run to about 6 PM (owner 10/17) */
  const span = Math.max(120, dayEnd - coverEnd);
  const needs = Number(requiredMore) > 0 ? Number(requiredMore) : Math.max(1, Math.ceil(overflow / span));
  const part = coverEnd >= 11 * 60 && coverEnd < 17 * 60 ? 'afternoon' : 'the rest of the day';
  const n = needs === 1 ? '1 driver' : needs + ' drivers';
  const words = 'Covered until ' + twelveClock(coverEnd) + ' · ' + part + ' needs ' + n;
  const first = (x) => String(x || '').replace(/^ZZ\s+/i, '').split(' ')[0];
  const names = crew.map((c) => first(c.name)).filter(Boolean);
  const sameEnd = crew.every((c) => Number(c.end_min) === coverEnd);
  const said = names.length
    ? (names.length === 1 ? names[0] + ' stops by ' + twelveClock(coverEnd)
      : (sameEnd ? (names.length === 2 ? names.join(' and ') + ' both' : names.join(', ') + ' all') + ' stop by ' + twelveClock(coverEnd)
        : names.join(', ') + ' are done by ' + twelveClock(coverEnd) + ' at the latest'))
    : 'The crew stops by ' + twelveClock(coverEnd);
  const why = said + (left ? '; ' + left + (left === 1 ? ' delivery does' : ' deliveries do') + ' not fit before then'
    : (workEnd !== null ? '; the day’s work runs to about ' + twelveClock(workEnd) : '')) + '.';
  return { gap: true, cover_end_min: coverEnd, cover_end: twelveClock(coverEnd), work_end: twelveClock(workEnd),
    overflow_minutes: Math.round(overflow), deferred: left, needs, words, headline: words.toUpperCase(), why };
}

/* WHAT LYLE READS. The conclusion and the action; the comparison stays behind Details. A pure function of
   the (stored) decision. It never says FIND 0: a REQUIRED answer always names at least one driver to find.
   It never says a confirmed driver is replaced: a swap is only ever a keep-or-release question. */
export function staffingWords(d) {
  const drivers = (n) => n + (n === 1 ? ' driver' : ' drivers');
  if (d.state === 'NO_DELIVERIES') return { headline: null, detail: null };
  const ask = keepOrReleaseWords(d.decision_needed);
  const then = ask ? ' ' + ask : '';
  /* NEVER READY ON A TRUCK HSF CANNOT PLAN (DP1). */
  const noTruck = (d.crew_truck_needed || []).filter(Boolean);
  if ((d.state === 'ENOUGH' || d.state === 'SUGGESTED') && noTruck.length) {
    const who = joinNames(noTruck.map((x) => firstName(String(x.name || '').replace(/^ZZ\s+/i, ''))));
    return { headline: 'TRUCK NEEDED FOR ' + who.toUpperCase(),
      detail: drivers(d.confirmed) + ' confirmed · the plan needs ' + who + ', and HSF has no truck it can plan ' +
        (noTruck.length === 1 ? 'him' : 'them') + ' with. Add the truck, or ask a driver who has one.' };
  }
  /* HOURS, NOT HEADS (money-texts-1): a crew that stops before the day's work does is not "N confirmed". */
  if (d.state === 'REQUIRED' && d.coverage && d.coverage.gap && d.mode !== 'KEEP_OR_RELEASE') {
    const keptC = (d.kept || []).filter(Boolean).map(firstName);
    return { headline: d.coverage.headline,
      detail: d.coverage.words + '. ' + d.coverage.why +
        (keptC.length ? ' ' + joinNames(keptC) + (keptC.length === 1 ? ' keeps a confirmed shift.' : ' keep their confirmed shifts.') : '') + then };
  }
  if (d.state === 'ENOUGH') {
    return { headline: 'STAFFING READY', detail: drivers(d.confirmed) + ' confirmed · no one else needed.' + then };
  }
  const kept = (d.kept || []).filter(Boolean).map(firstName);
  const keptWords = kept.length ? ' ' + joinNames(kept) + (kept.length === 1 ? ' keeps a confirmed shift.' : ' keep their confirmed shifts.') : '';
  if (d.state === 'SUGGESTED') {
    const n = Math.max(1, Number(d.optimal_more) || 0);
    return { headline: (n === 1 ? '1 MORE DRIVER' : n + ' MORE DRIVERS') + ' SUGGESTED',
      detail: 'Both plans work, but ' + drivers(d.confirmed + n) + ' are expected to cost less.' + keptWords + then };
  }
  if (d.mode === 'KEEP_OR_RELEASE') {
    const dn = d.decision_needed || {};
    const keep = (dn.keep_names || []).filter(Boolean).map(firstName);
    const w = swapWords(d);
    return { headline: 'DECIDE: KEEP ' + (keep.length === 1 ? keep[0].toUpperCase() : 'A CONFIRMED DRIVER') + '?',
      detail: d.confirmed + ' confirmed · ' + w.pair + ' would keep every promise.' + then };
  }
  if (d.required_more === null || d.required_more === undefined || !(Number(d.required_more) > 0)) {
    return { headline: 'FIND MORE DRIVERS',
      detail: d.confirmed + ' confirmed · even ' + (d.confirmed + (d.tried_up_to || 0)) + ' could not keep every promise. ' +
        'Move a delivery or find more drivers.' };
  }
  const n = Number(d.required_more);
  return { headline: 'FIND ' + (n === 1 ? '1 MORE DRIVER' : n + ' MORE DRIVERS'),
    detail: d.confirmed + ' confirmed · ' + (d.confirmed + n) + ' required.' + keptWords + then };
}

/* Closest to a yes first (DO1): somebody who has said they COULD work, with hours, before somebody
   asked and silent, before somebody never asked. A soft "not sure" ranks with the silent. */
const ANSWER_RANK = { SOFT_AVAILABLE: -1, PENDING: 0, NOT_ASKED: 1 };

/**
 * THE STAFFING DECISION FOR ONE DAY. Read-only.
 */
export async function staffingDecision(db, env, date, { syntheticRoad = false, dataMode = 'PRODUCTION' } = {}) {
  const world = await dayWorld(db, env, date, { syntheticRoad });
  const { inputs } = world;
  const orders = inputs.orders || [];
  if (!orders.length) return { date, state: 'NO_DELIVERIES', confirmed: 0, words: { headline: null, detail: null } };

  const yes = inputs.availability || [];
  const answered = new Map((inputs.availAll || []).map((a) => [a.driver_id, String(a.response || '').toUpperCase()]));
  const drivers = inputs.drivers || [];
  const byId = new Map(drivers.map((d) => [d.id, d]));
  const fleet = [...(inputs.allTrucks ? [...inputs.allTrucks.values()].flat() : (inputs.trucks || []))]
    .filter((t) => t && (t.active === undefined || Number(t.active) === 1) && !t.practice_session_id);
  const dayTruck = inputs.dayTruck || new Map();

  /* THE CONFIRMED ROSTER, every YES — including a YES whose truck size is unknown, solved on an estimate. */
  const confirmedDrivers = yes.map((a) => byId.get(a.driver_id)).filter(Boolean);
  const estimates = new Map();
  const truckFor = (id) => {
    if (!estimates.has(id)) estimates.set(id, provisionalTruckFor(id, dayTruck.get(id) || null, fleet));
    return estimates.get(id);
  };
  const extraTrucksFor = (ids) => ids.map(truckFor).filter((p) => p.estimated && p.truck).map((p) => p.truck);
  /* Each solve also keeps every driver's own day from THAT plan: barn arrival, the end of paid time (return + closeout)
     and paid minutes at the plan's own rate — so "ask Colby" can say what Colby's day would be (S7, owner). */
  let solvesRun = 0;
  const solve = (roster, avail, keepPins = null) => {
    solvesRun++;
    const plan = world.planWith(roster, avail, undefined, { extraTrucks: extraTrucksFor(roster.map((d) => d.id)), keepPins });
    const sum = summarize(plan);
    if (sum && plan) {
      const rate = Number((plan.objective || {}).labor_rate_cents_per_hour) || null;
      /* Which deliveries each driver has, so a KEEP twin can pin a confirmed driver to his own. */
      sum.stops_by_driver = {};
      for (const a of (plan.assignments || [])) {
        if (a && a.driver_id && (a.stops || []).length) sum.stops_by_driver[a.driver_id] = a.stops.map((st) => st.order_id);
      }
      sum.work_by_driver = {};
      for (const a of (plan.assignments || [])) {
        if (!a || !a.driver_id || !(a.stops || []).length) continue;
        const paid = Number(a.paid_minutes);
        /* His last delivery done (day-recovery-1): what a stated end measures unless he must be back at the barn by it. */
        const lastDep = Math.max(...(a.stops || []).map((st) => Number(st.planned_departure_min)).filter(Number.isFinite));
        sum.work_by_driver[a.driver_id] = { starts_at: a.starts_at_barn || null, ends_at: a.finishes || null,
          last_delivery_at: Number.isFinite(lastDep) ? twelveClock(lastDep) : null,
          paid_minutes: Number.isFinite(paid) ? Math.round(paid) : null,
          pay_cents: Number.isFinite(paid) && rate ? Math.round(paid / 60 * rate) : null,
          deliveries: (a.stops || []).length, reloads: a.reloads || 0 };
      }
    }
    return sum;
  };
  const base = solve(confirmedDrivers, yes);

  /* WHO COULD BE ASKED. Active drivers (role DRIVER / BOTH), not already confirmed, and not somebody who
     has already said NO to this day — asking again is a person's call, not HSF's suggestion. Training is not a
     filter (owner 2026-10-17): a trained driver is only preferred between equals, below. */
  const confirmedIds = new Set(confirmedDrivers.map((d) => d.id));
  const eligible = drivers.filter((d) => !confirmedIds.has(d.id) &&
    (d.role === null || d.role === undefined || d.role === 'DRIVER' || d.role === 'BOTH') &&
    answered.get(d.id) !== 'NO' && answered.get(d.id) !== 'YES');
  const readinessOf = async (d) => {
    const routes = await db.prepare(`SELECT COUNT(*) AS n FROM routes WHERE driver_id = ? AND status IN ('APPROVED', 'COMPLETED')`).bind(d.id).first().catch(() => ({ n: 0 }));
    return { phone: Number(d.connected_devices || 0) > 0, past_routes: Number((routes && routes.n) || 0) };
  };
  const facts = new Map();
  for (const d of eligible) facts.set(d.id, await readinessOf(d));
  /* Ranked from facts in hand before any solve: preferred first, closest to a yes, a truck HSF knows, a phone that
     works, a route driven before. Then the solves decide. */
  const softLevel = new Map((inputs.availAll || []).map((a) => [a.driver_id, String(a.soft_level || '').toUpperCase()]));
  const rankKey = (id) => {
    const r = answered.get(id) || 'NOT_ASKED';
    return r === 'MAYBE' ? (softLevel.get(id) === 'AVAILABLE' ? 'SOFT_AVAILABLE' : 'PENDING') : r;
  };
  const pre = eligible.slice().sort((a, b) => {
    const k = (d) => [d.preferred_group ? 0 : 1, ANSWER_RANK[rankKey(d.id)] ?? 2,
      truckFor(d.id).estimated ? 1 : 0, facts.get(d.id).phone ? 0 : 1, -facts.get(d.id).past_routes,
      String(d.training_status || '').toUpperCase() === 'READY' ? 0 : 1, Number(d.driver_tier || 9)];
    const ka = k(a), kb = k(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
    return String(a.display_name || '').localeCompare(String(b.display_name || ''));
  }).filter((d) => truckFor(d.id).je !== null);
  /* A WHAT-IF USES THE HOURS THE PERSON ACTUALLY GAVE (P3, 2026-09-20).
   *
   * This used to hand every candidate the same invented 08:00–17:00 day. For somebody who has
   * said nothing that is a reasonable placeholder. For somebody who has TOLD HSF their hours it
   * is a lie with consequences: the owner's own example is a driver who can do one delivery
   * around seven in the evening. Planned as an eight-to-five driver he appears to solve a morning
   * shortage he cannot reach, HSF names him as the person to ask, and somebody rings a teenager
   * to offer him work he already said he could not do.
   *
   * So a candidate with a recorded availability row is solved inside THAT row's window, hard end
   * and all. Only a candidate who has never answered gets the placeholder, and the ask card says
   * which of the two it was, because "about 9–2" means something very different when HSF made the
   * hours up. */
  const availRow = new Map((inputs.availAll || []).map((a) => [a.driver_id, a]));
  const asCandidate = (d) => {
    const row = availRow.get(d.id);
    const start = row && row.requested_start ? row.requested_start : null;
    const end = row && row.estimated_end ? row.estimated_end : null;
    return {
      driver_id: d.id, delivery_date: date, response: 'YES',
      requested_start: start || '08:00',
      estimated_end: end || '17:00',
      /* A stated finish is honoured as a real limit; an assumed one never is. ST1: an end the person
         entered (end_basis STATED) is an exact bound, no grace (effective-window.mjs), so an offer can
         never run past what he said. */
      end_is_hard: end ? (row && row.end_is_hard ? 1 : 0) : 0,
      end_basis: end && row ? (row.end_basis || null) : null,
      __hours_stated: !!(start || end)
    };
  };
  const hoursStated = (d) => asCandidate(d).__hours_stated;

  /* ---- WHO GETS SOLVED: A BOUNDED SEARCH, EVIDENCE BEFORE PRUNING (ST1 / OS1 B4) ----
   *
   * This used to solve the top four by preferred / answer / known truck / phone / past routes, and
   * never asked whether a candidate could absorb the work nobody has. On 9/26 the one driver whose
   * 2.45 truck was the real answer ranked fifth and was never solved ("considered 4, not_considered 7").
   *
   * Now, when the crew leaves deliveries over:
   *   1. SCREEN (no solve). A candidate is dropped only when it is PROVABLY impossible for him to take
   *      any of the left-over deliveries — his truck is smaller than every one of them, or no single
   *      trip from the barn fits inside both his hours and any of their windows. Lenient on purpose
   *      (no loading time, travel at 90%): a necessary condition, never a ranking. Every drop has a reason.
   *   2. RESIDUAL SOLVES (cheap: him alone, only the left-over deliveries) for up to RESIDUAL_MAX, ranked
   *      by how much of the left-over work one load of his could carry, then how many of those deliveries
   *      he can reach — and always for everyone who has given hours.
   *   3. FULL-DAY SOLVES (the crew plus him) for the best FULL_TOP_K by residual; a pair only when no
   *      single person fixes the day. The KEEP twins (step 5) are full solves too.
   * Everything is counted against STAFFING_SOLVE_BUDGET, in solve units (a full solve is 1, a residual
   * 0.15), because a Worker's clock does not move during compute. Anything skipped is recorded. When the
   * crew already covers the day there is nothing left over: the top MAX_CANDIDATES are solved, as before. */
  const budget = { cap: STAFFING_SOLVE_BUDGET * 100, used: 100 /* the crew's own solve */, skipped: [] };
  const spend = (units100, what) => {
    if (budget.used + units100 > budget.cap) { budget.skipped.push(what); return false; }
    budget.used += units100; return true;
  };
  const evidence = { screened: 0, pruned: [], residual_solved: [], full_solved: [], pairs_solved: [] };
  const options = [];
  const uncovered = (base && base.deferred_ids) || [];
  let pool = [];
  const fullSingle = (d) => {
    if (!spend(100, { driver_id: d.id, step: 'FULL', reason: 'BUDGET' })) return null;
    evidence.full_solved.push(d.id);
    const o = { added: [d.id], summary: solve(confirmedDrivers.concat([d]), yes.concat([asCandidate(d)])) };
    options.push(o); pool.push(d);
    return o;
  };
  const fullPair = (x, y) => {
    if (!spend(100, { driver_ids: [x.id, y.id], step: 'FULL_PAIR', reason: 'BUDGET' })) return null;
    evidence.pairs_solved.push([x.id, y.id]);
    const o = { added: [x.id, y.id], summary: solve(confirmedDrivers.concat([x, y]), yes.concat([asCandidate(x), asCandidate(y)])) };
    options.push(o);
    return o;
  };

  if (!uncovered.length) {
    /* Nothing left over (SUGGESTED / ENOUGH): the cheapest-crew question, as before. */
    for (const d of pre.slice(0, MAX_CANDIDATES)) fullSingle(d);
    const singles = options.slice().sort((a, b) => (keepsEveryPromise(b.summary) - keepsEveryPromise(a.summary)) ||
      (cents(a.summary) - cents(b.summary)));
    const top = singles.slice(0, PAIR_POOL).map((o) => byId.get(o.added[0]));
    for (let i = 0; i < top.length; i++) for (let j = i + 1; j < top.length; j++) fullPair(top[i], top[j]);
  } else {
    /* 1. SCREEN. */
    const screenInput = world.buildFor(undefined, {});
    const stopBy = new Map(((screenInput && screenInput.stops) || []).map((st) => [st.orderId, st]));
    const mtx = screenInput && screenInput.matrix;
    const latestReturn = ((screenInput && screenInput.assumptions) || {}).dayLatestReturnMin || 19 * 60;
    const left = uncovered.map((id) => stopBy.get(id)).filter(Boolean);
    const screened = [];
    for (const d of pre) {
      evidence.screened++;
      const cap = truckFor(d.id).je;
      const win = effectiveWindow(asCandidate(d));
      const start = win.start_min !== null ? win.start_min : 8 * 60;
      const end = Math.min(win.end_is_hard && win.end_min !== null ? win.end_min : latestReturn, latestReturn);
      let tooBig = 0;
      const cover = [];
      for (const st of left) {
        if (Number(st.juniorEquivalent) > cap + 1e-9) { tooBig++; continue; }
        const out = mtx ? 0.9 * Number(mtx.minutes(0, st.pointIndex)) : 0;
        const back = mtx ? 0.9 * Number(mtx.minutes(st.pointIndex, 0)) : 0;
        const ivs = st.hardIntervals && st.hardIntervals.length ? st.hardIntervals : [{ start: 0, end: 24 * 60 }];
        const arrive = start + out;
        const fits = ivs.some((iv) => {
          const begin = Math.max(arrive, iv.start);
          return begin + st.serviceMinutes <= iv.end + 1e-9 && begin + st.serviceMinutes + back <= end + 1e-9;
        });
        if (fits) cover.push(st);
      }
      if (!cover.length) {
        evidence.pruned.push({ driver_id: d.id, name: d.display_name,
          reason: tooBig === left.length ? 'TRUCK_TOO_SMALL' : 'CANNOT_REACH_ANY',
          says: tooBig === left.length
            ? 'His truck (' + cap + ') is smaller than every delivery nobody has.'
            : 'No trip inside his hours' + (win.start ? ' (' + win.start + (win.end_is_hard && win.end ? '–' + win.end : '') + ')' : '') +
              ' reaches any delivery nobody has within its window.' });
        continue;
      }
      const je = cover.reduce((n, st) => n + Number(st.juniorEquivalent || 0), 0);
      /* What one load of his could carry of it: the truck is the limit a trip cannot escape. */
      screened.push({ d, cover: cover.length, je, oneTrip: Math.min(cap, je), rank: pre.indexOf(d) });
    }
    screened.sort((a, b) => (b.oneTrip - a.oneTrip) || (b.cover - a.cover) || (b.je - a.je) || (a.rank - b.rank) ||
      String(a.d.id).localeCompare(String(b.d.id)));

    /* 2. RESIDUAL SOLVES: him alone, only the deliveries nobody has. */
    const leftOrders = orders.filter((o) => uncovered.includes(o.id));
    const residual = [];
    screened.forEach((c, i) => {
      if (i >= RESIDUAL_MAX && !hoursStated(c.d)) return;
      if (!spend(RESIDUAL_UNIT_100, { driver_id: c.d.id, step: 'RESIDUAL', reason: 'BUDGET' })) return;
      solvesRun++;
      const plan = world.planWith([c.d], [asCandidate(c.d)], undefined,
        { extraTrucks: extraTrucksFor([c.d.id]), orders: leftOrders });
      const sum = summarize(plan) || { feasible: false, deferred: uncovered.length, deferred_ids: uncovered, labor_cents: null };
      const covered = uncovered.filter((id) => !(sum.deferred_ids || []).includes(id));
      evidence.residual_solved.push(c.d.id);
      residual.push({ d: c.d, covered, left: uncovered.length - covered.length, labor: cents(sum),
        feasible: keepsEveryPromise(sum) && covered.length === uncovered.length });
    });
    residual.sort((a, b) => (b.feasible - a.feasible) || (a.left - b.left) || (a.labor - b.labor) ||
      String(a.d.id).localeCompare(String(b.d.id)));

    /* 3. FULL-DAY SOLVES for the best few who took any of it. */
    const useful = residual.filter((r) => r.covered.length > 0);
    for (const r of useful.slice(0, FULL_TOP_K)) fullSingle(r.d);
    /* A PAIR only when no single person fixes the day: the best pair whose residual work covers it all. */
    if (!options.some((o) => keepsEveryPromise(o.summary)) && useful.length >= 2) {
      let pair = null;
      for (let i = 0; i < useful.length && !pair; i++) {
        for (let j = i + 1; j < useful.length && !pair; j++) {
          const union = new Set([...useful[i].covered, ...useful[j].covered]);
          if (uncovered.every((id) => union.has(id))) pair = [useful[i].d, useful[j].d];
        }
      }
      fullPair(...(pair || [useful[0].d, useful[1].d]));
    }
  }

  /* KEEP HIM (ST1, owner rule 2026-09-27). For every plan that would leave a confirmed driver home, one
     more solve: the same roster, with each such driver pinned to the deliveries the crew's own plan gave
     him. decide() keeps him whenever that twin is feasible, and asks a person when it is not or when it
     costs materially more. No twin: keeping him was not shown, which is itself a question. */
  const confirmedIdList = confirmedDrivers.map((d) => d.id);
  const baseUsedSet = base && base.work_by_driver ? new Set(Object.keys(base.work_by_driver)) : null;
  for (const o of options.slice()) {
    if (!keepsEveryPromise(o.summary)) continue;
    const shape = optionShape(o, { confirmedIds: confirmedIdList, baseFeasible: keepsEveryPromise(base), baseUsed: baseUsedSet });
    if (shape.mode !== 'REPLACE' || !shape.confirmed_dropped || !shape.confirmed_dropped.length) continue;
    const key = o.added.slice().sort().join('+');
    if (options.some((x) => x.keep_for === key)) continue;
    const keepPins = shape.confirmed_dropped.flatMap((id) => ((base && base.stops_by_driver) || {})[id] || [])
      .map((orderId) => ({ order_id: orderId, kind: 'DRIVER', target_driver_id:
        shape.confirmed_dropped.find((id) => (((base && base.stops_by_driver) || {})[id] || []).includes(orderId)) }));
    if (!keepPins.length) continue;
    const roster = confirmedDrivers.concat(o.added.map((id) => byId.get(id)).filter(Boolean));
    const avail = yes.concat(o.added.map((id) => byId.get(id)).filter(Boolean).map(asCandidate));
    if (!spend(100, { driver_ids: o.added, step: 'KEEP_TWIN', reason: 'BUDGET' })) continue;
    const twin = solve(roster, avail, keepPins);
    /* A twin that did not keep him (the pins were refused) is not keeping him. */
    const keptAll = twin && twin.work_by_driver && shape.confirmed_dropped.every((id) => twin.work_by_driver[id]);
    options.push({ added: o.added, keep_for: key,
      summary: keptAll ? twin : { ...(twin || {}), feasible: false, keep_refused: true } });
  }

  const names = Object.fromEntries(drivers.map((d) => [d.id, d.display_name || null]));
  const decision = decide({ confirmed: confirmedDrivers.length, confirmed_ids: confirmedDrivers.map((d) => d.id),
    accepted_ids: yes.filter((a) => a.commit_offer_id).map((a) => a.driver_id), names, base, options,
    estimated_ids: [...new Set([...pool.map((d) => d.id), ...options.flatMap((o) => o.added)])].filter((id) => truckFor(id).estimated) });

  /* HOURS, NOT HEADS (money-texts-1). The crew's plan against the hours each confirmed driver gave. A day the crew
     "covers" only by working past the ends they gave is not covered: it needs somebody for the rest of the day. */
  const coverage = crewCoverage({
    crew: confirmedDrivers.map((d) => {
      const row = yes.find((a) => a.driver_id === d.id) || {};
      const w = effectiveWindow(row);
      return { driver_id: d.id, name: d.display_name, end_min: w && w.end_min !== undefined ? w.end_min : null,
        end_measure: w ? w.end_measure : 'LAST_DELIVERY' };
    }),
    work: (base && base.work_by_driver) || {}, deferred: base ? base.deferred : 0,
    requiredMore: decision.state === 'REQUIRED' ? decision.required_more : null
  });
  decision.coverage = coverage;
  if (coverage.gap && decision.state === 'ENOUGH' && !decision.decision_needed) {
    decision.state = 'REQUIRED';
    decision.required_more = coverage.needs;
    decision.optimal_more = coverage.needs;
    decision.coverage_gap = true;
  }

  /* The drivers each plan actually USES (ST1): an offered driver the planner left home is not asked for. */
  const usedAdded = (o) => (o && o.shape ? o.shape.added_used : (o && o.added)) || [];
  /* WHO TO ASK, best first — only when somebody is needed. A person whose call would not help is not on the list. */
  const singleFor = new Map(options.filter((o) => o.added.length === 1).map((o) => [o.added[0], o.summary]));
  const helps = (s) => keepsEveryPromise(s) && (!keepsEveryPromise(base) || cents(s) < cents(base));
  let ask = [];
  if (decision.state === 'REQUIRED' || decision.state === 'SUGGESTED') {
    const inBest = new Set(usedAdded(decision.best_option));
    /* A truck HSF can plan first (DP1: somebody on an estimate is never offered as the ready answer
       while a driver with a truck would do); then the cheapest plan; then the order facts gave them. */
    ask = pool.filter((d) => helps(singleFor.get(d.id)) || inBest.has(d.id)).sort((a, b) =>
      ((truckFor(a.id).estimated ? 1 : 0) - (truckFor(b.id).estimated ? 1 : 0)) ||
      (cents(singleFor.get(a.id)) - cents(singleFor.get(b.id))) || (pool.indexOf(a) - pool.indexOf(b)))
      .map((d) => {
        const t = truckFor(d.id);
        return { driver_id: d.id, name: d.display_name, answer: answered.get(d.id) || 'NOT_ASKED',
          truck_estimated: t.estimated, truck_basis: t.basis, capacity_je: t.je,
          phone_ready: facts.get(d.id).phone, past_routes: facts.get(d.id).past_routes,
          plan_labor_cents: cents(singleFor.get(d.id)) === Infinity ? null : cents(singleFor.get(d.id)),
          /* THEIR day, from THEIR best plan — never a generic shift. */
          work: ((singleFor.get(d.id) || {}).work_by_driver || {})[d.id] || null,
          /* Whether those hours came from the person or from HSF's placeholder. A screen that
             cannot tell the difference will quote invented hours down a phone. */
          hours_stated: hoursStated(d),
          stated_window: hoursStated(d)
            ? { start: asCandidate(d).requested_start, end: asCandidate(d).estimated_end,
                hard_end: !!asCandidate(d).end_is_hard,
                note: (availRow.get(d.id) || {}).note || null }
            : null,
          soft: String(answered.get(d.id) || '').toUpperCase() === 'MAYBE',
          says: 'Ask ' + String(d.display_name || '').split(' ')[0] };
      });
    /* When no single person fixes it but a pair does, the pair is the ask. */
    if (!ask.length && decision.best_option) {
      ask = usedAdded(decision.best_option).map((id) => byId.get(id)).filter(Boolean).map((d) => ({
        driver_id: d.id, name: d.display_name, answer: answered.get(d.id) || 'NOT_ASKED',
        truck_estimated: truckFor(d.id).estimated, truck_basis: truckFor(d.id).basis, capacity_je: truckFor(d.id).je,
        phone_ready: facts.get(d.id).phone, past_routes: facts.get(d.id).past_routes,
        says: 'Ask ' + String(d.display_name || '').split(' ')[0] }));
    }
  }

  /* NOBODY'S PLAN "HELPS" A DAY THE CREW ONLY COVERS BY OVERRUNNING (money-texts-1): the people to ask are the ones whose
     hours reach past the crew's, in the usual order. */
  if (decision.coverage_gap && !ask.length) {
    const reach = (d) => { const c = asCandidate(d); const e = clockMin(c.estimated_end); return e === null || e > coverage.cover_end_min + 60; };
    ask = pre.filter(reach).slice(0, 3).map((d) => ({
      driver_id: d.id, name: d.display_name, answer: answered.get(d.id) || 'NOT_ASKED',
      truck_estimated: truckFor(d.id).estimated, truck_basis: truckFor(d.id).basis, capacity_je: truckFor(d.id).je,
      phone_ready: facts.get(d.id).phone, past_routes: facts.get(d.id).past_routes, hours_stated: hoursStated(d),
      says: 'Ask ' + String(d.display_name || '').split(' ')[0] }));
  }

  /* TRUCK DETAILS BRAY SHOULD GET: every confirmed driver on an estimate, and the people Lyle is told to ask. */
  /* A CONFIRMED driver on an estimate is a YES the real plan cannot use (logistics-next-1, production: Warrick Cleland
     said YES for Sunday 11/1 on 10/22, his truck had no size, and for nine days the day plan left him out while this
     card said "HSF is planning Warrick on an estimated truck size", NORMAL, never notified). `confirmed` and the truck in
     words travel so the card can say what is true and how to fix it in one step. */
  const confirmedIdSet = new Set(confirmedDrivers.map((d) => d.id));
  const truckInfoNeeded = [...confirmedDrivers, ...ask.slice(0, 3).map((a) => byId.get(a.driver_id))]
    .filter((d, i, arr) => d && truckFor(d.id).estimated && arr.findIndex((x) => x && x.id === d.id) === i)
    .map((d) => { const own = dayTruck.get(d.id) || null;
      return { driver_id: d.id, name: d.display_name, basis: truckFor(d.id).basis, estimate_je: truckFor(d.id).je,
        confirmed: confirmedIdSet.has(d.id), date,
        truck_words: own ? [own.year, own.make, own.model].filter(Boolean).join(' ') || own.name || null : null }; });

  /* BRAY'S DETAILS: the best plan for each crew OFFERED (confirmed + asked), in the numbers that decided it. The
     planner may leave an offered driver home; that is shown as used < offered, never folded into a smaller crew. */
  const bySize = new Map();
  for (const o of [{ added: [], summary: base }, ...options]) {
    const s = o.summary; if (!s) continue;
    const n = confirmedDrivers.length + o.added.length;
    const cur = bySize.get(n);
    const better = !cur || (keepsEveryPromise(s) && !keepsEveryPromise(cur.summary)) ||
      (keepsEveryPromise(s) === keepsEveryPromise(cur.summary) && cents(s) < cents(cur.summary));
    if (better) bySize.set(n, o);
  }
  const comparison = [...bySize.entries()].sort((a, b) => a[0] - b[0]).map(([n, o]) => ({
    drivers: n, used: o.summary.drivers_used, keeps_every_promise: keepsEveryPromise(o.summary), deliveries_left_over: o.summary.deferred,
    paid_minutes: o.summary.paid_minutes === null ? null : Math.round(o.summary.paid_minutes),
    labor_cents: o.summary.labor_cents, finish_at: o.summary.finish_at,
    with: o.added.map((id) => (byId.get(id) || {}).display_name).filter(Boolean),
    estimated_trucks: o.added.concat([...confirmedIds]).filter((id) => truckFor(id).estimated).length }));

  /* ---- HOW MUCH MORE COULD THIS DAY TAKE? (P3) ----
   *
   * Asked only of the CONFIRMED crew, and only when they can already serve what is booked: a day
   * that is short of drivers has a REQUIRED answer, and telling Lyle it is also "getting tight"
   * would be two headlines for one problem. Every solve here is a what-if against orders that do
   * not exist; nothing is written and no hypothetical order ever reaches a route. */
  let tightness = null;
  if (keepsEveryPromise(base) && confirmedDrivers.length) {
    try {
      tightness = await absorptionScenarios({
        orders, standards: inputs.std || inputs.standards || null,
        solveWith: async (withExtra) => {
          if (!spend(100, { step: 'TIGHTNESS', reason: 'BUDGET' })) throw new Error('STAFFING_BUDGET');
          solvesRun++;
          const plan = world.planWith(confirmedDrivers, yes,
            undefined, { extraTrucks: extraTrucksFor(confirmedDrivers.map((d) => d.id)), orders: withExtra });
          return summarize(plan);
        }
      });
    } catch { tightness = null; }
  }

  /* ---- CHEAPEST versus BETTER PREPARED (P3) ----
   *
   * The cheapest feasible plan is and stays the baseline. An alternative is offered beside it only
   * when it costs no more than the owner's ceiling AND buys something nameable — and the naming is
   * done from what the solve actually shows, never from a general belief that more drivers are
   * safer. */
  let resilience = null;
  if (keepsEveryPromise(base)) {
    const alts = [];
    for (const o of options) {
      if (!o.added.length || !keepsEveryPromise(o.summary)) continue;
      const names = o.added.map((id) => (byId.get(id) || {}).display_name).filter(Boolean);
      const benefits = [];
      /* A benefit has to be visible in the numbers. */
      const fewerReloads = (base.reloads || 0) - (o.summary.reloads || 0);
      if (fewerReloads > 0) {
        benefits.push('removes ' + fewerReloads + ' reload' + (fewerReloads === 1 ? '' : 's'));
      }
      for (const id of o.added) {
        if ((facts.get(id) || {}).past_routes === 0) {
          benefits.push('gives ' + String((byId.get(id) || {}).display_name || 'a trained driver').split(' ')[0] +
            ' their first route');
        }
      }
      if (tightness && tightness.tight) {
        benefits.push('room for another ' + String(tightness.tightest).toLowerCase());
      }
      alts.push({ key: names.join(' + '), summary: o.summary, benefits, added: o.added });
    }
    resilience = resilienceOption({ cheapest: base, alternatives: alts });
  }

  /* THE CREW'S OWN TRUCKS (DP1). A confirmed driver the crew's plan puts to work, on an estimated
     stand-in because HSF has no truck it can plan him with, is not a ready day: the real plan will not
     route him. Named here so the day card, the outreach line and Lyle's words all stop saying READY. */
  const crewPlan = decision.base_search_miss && decision.best_option ? decision.best_option.summary : base;
  const crewUses = new Set(Object.keys((crewPlan && crewPlan.work_by_driver) || {}));
  const crewTruckNeeded = confirmedDrivers
    .filter((d) => truckFor(d.id).estimated && crewUses.has(d.id))
    .map((d) => ({ driver_id: d.id, name: d.display_name, basis: truckFor(d.id).basis, has_truck: !!dayTruck.get(d.id) }));
  const words = staffingWords({ ...decision, crew_truck_needed: crewTruckNeeded });
  /* HOURS A PERSON SHOULD CHECK (ST1). An odd time (01:28, an end before the start) is planned exactly as
     entered — never cleared or "corrected" — and named here so Bray can ask. */
  const hoursFlags = [];
  for (const a of (inputs.availAll || [])) {
    const r = String(a.response || '').toUpperCase();
    if (r !== 'YES' && r !== 'MAYBE') continue;
    const name = (byId.get(a.driver_id) || {}).display_name || null;
    for (const f of effectiveWindow(a).flags) {
      hoursFlags.push({ driver_id: a.driver_id, name, flag: f, says: windowFlagWords(f, name, a) });
    }
  }
  /* WHAT OUTREACH NEEDS (DO1), all of it already worked out above — nothing extra is solved:
     the ranked bench (who to ask when nobody is needed YET), each plan's own shifts for the people
     it adds, and the confirmed crew's shifts in the cheapest plan, so a driver who accepted real
     work can be told when that work moved. */
  const workOf = (summary, ids) => Object.fromEntries((ids || []).map((id) => [id,
    ((summary || {}).work_by_driver || {})[id] || null]));
  const bench = pre.slice(0, 6).map((d) => {
    const t = truckFor(d.id);
    return { driver_id: d.id, name: d.display_name, answer: answered.get(d.id) || 'NOT_ASKED',
      soft_level: softLevel.get(d.id) || null, preferred: !!d.preferred_group,
      truck_estimated: t.estimated, truck_basis: t.basis, capacity_je: t.je,
      phone_ready: facts.get(d.id).phone, past_routes: facts.get(d.id).past_routes,
      hours_stated: hoursStated(d), solved: pool.includes(d),
      work: pool.includes(d) ? ((singleFor.get(d.id) || {}).work_by_driver || {})[d.id] || null : null,
      keeps_every_promise_with: pool.includes(d) ? keepsEveryPromise(singleFor.get(d.id)) : null };
  });
  const bestAdded = usedAdded(decision.best_option);
  const fewestAdded = decision.fewest_option ? usedAdded(decision.fewest_option) : bestAdded;
  if (resilience && resilience.recommended) {
    const alt = options.find((o) => o.added.length && o.added.map((id) => (byId.get(id) || {}).display_name).filter(Boolean).join(' + ') === resilience.recommended.key);
    if (alt) { resilience.recommended.added = alt.added; resilience.recommended.work = workOf(alt.summary, alt.added); }
  }
  /* THE CHEAP FLOOR UNDER ALL OF THE ABOVE (availability-truth-1): from the same inputs, no solve. */
  const feasibility = await dayFeasibility(db, date, { inputs }).catch(() => null);
  return {
    date, state: decision.state, confirmed: decision.confirmed, feasibility,
    /* Hours, not heads (money-texts-1): until when the crew's stated hours cover the day, and what the rest needs. */
    coverage: decision.coverage || null,
    bench,
    best_added: bestAdded, fewest_added: fewestAdded,
    best_work: decision.best_option ? workOf(decision.best_option.summary, bestAdded) : {},
    fewest_work: (decision.fewest_option || decision.best_option) ? workOf((decision.fewest_option || decision.best_option).summary, fewestAdded) : {},
    crew_work: workOf(decision.base_search_miss && decision.best_option ? decision.best_option.summary : base,
      confirmedDrivers.map((d) => d.id)),
    tightness, resilience,
    required_more: decision.required_more, optimal_more: decision.optimal_more,
    saves_cents: decision.saves_cents || null,
    /* ADD, KEEP_ADD or REPLACE — and for a swap, who would be left home. Nobody is released by this. */
    mode: decision.mode, adds: decision.adds, replaces: decision.replaces, swap: decision.swap, kept: decision.kept,
    decision_needed: decision.decision_needed || null,
    keep_replace: decision.keep_replace, base_search_miss: !!decision.base_search_miss,
    hours_flags: hoursFlags,
    /* THE DELIVERIES THE CONFIRMED CREW CANNOT TAKE (ST1): the preflight checks its own plan left the
       same ones over, and says so when it did not, instead of answering the question a second way. */
    uncovered: decision.base_search_miss ? [] : ((base && base.deferred_ids) || []),
    words, ask, truck_info_needed: truckInfoNeeded, crew_truck_needed: crewTruckNeeded, comparison,
    base: { keeps_every_promise: keepsEveryPromise(base), deliveries_left_over: base ? base.deferred : null,
      labor_cents: base ? base.labor_cents : null, finish_at: base ? base.finish_at : null,
      estimated_trucks: [...confirmedIds].filter((id) => truckFor(id).estimated).length },
    solves: solvesRun, considered: pool.length, not_considered: Math.max(0, pre.length - pool.length),
    /* WHAT THE SEARCH DID, and what it cost (ST1): measurable per refresh, and never a silent cut. */
    evidence: { ...evidence, not_solved: pre.filter((d) => !pool.includes(d)).map((d) => ({ driver_id: d.id, name: d.display_name,
      why: (evidence.pruned.find((x) => x.driver_id === d.id) || {}).reason ||
        (evidence.residual_solved.includes(d.id) ? 'RESIDUAL_ONLY' : 'NOT_REACHED') })) },
    budget: { units_used: Math.round(budget.used) / 100, cap: budget.cap / 100, solves_run: solvesRun, skipped: budget.skipped },
    rules: 'Arrive no earlier than a window opens and finish before it closes; lowest paid-time cost among plans that keep every promise; ties go to fewer drivers.'
  };
}

/* THE TRUCK QUESTION, IN WORDS THAT ARE TRUE (logistics-next-1).
 *
 * Staffing plans an unknown truck on a PROVISIONAL size so it can answer "would it help if he came?"; the real day
 * plan never does (CLAUDE.md: UNKNOWN capacity means no work). So for a driver who has said YES the old words, "HSF
 * is planning Warrick on an estimated truck size", were the opposite of the truth: the plan was leaving him out. A
 * confirmed driver's card is HIGH (it reaches the owner's phone), names the day, says he gets no deliveries, and
 * offers the one-step fix the fleet already knows: the size another truck of the same make and model is planned at.
 * A driver HSF is only thinking of asking keeps the slack NORMAL card. */
const dayWords = (date) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ''));
  if (!m) return 'a day he said yes for';
  const wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay()];
  return wd + ' ' + Number(m[2]) + '/' + Number(m[3]);
};
export function truckInfoCard(t, date = null) {
  const first = String(t.name || '').split(' ')[0] || 'He';
  const fix = 'Enter the truck and how much it really carries (MORE \u2192 Drivers & trucks), and the plan recomputes on its own.';
  if (!t.confirmed) {
    return { type: 'GET_TRUCK_INFO', entityType: 'driver', entityId: t.driver_id, urgency: 'NORMAL',
      summary: 'Get truck info \u2014 ' + t.name,
      detail: 'If HSF asks ' + first + ', his truck size is only estimated. ' + fix };
  }
  const truck = t.truck_words ? 'His truck (' + t.truck_words + ')' : 'His truck';
  const je = Number.isFinite(Number(t.estimate_je)) ? Number(t.estimate_je).toFixed(2) : null;
  const same = t.basis === 'SAME_MODEL_IN_FLEET' && je
    ? ' Another ' + (t.truck_words ? String(t.truck_words).replace(/^\d{4}\s+/, '') : 'truck of the same model') +
      ' in the fleet is planned at ' + je + ' Juniors: enter that if it is the same bed.'
    : (je ? ' HSF\u2019s rough guess is about ' + je + ' Juniors, but the plan never uses a guess.' : '');
  return { type: 'GET_TRUCK_INFO', entityType: 'driver', entityId: t.driver_id, urgency: 'HIGH',
    summary: t.name + ' said YES for ' + dayWords(t.date || date) + ' \u2014 the plan cannot use him yet',
    detail: truck + ' has no size HSF can plan with, so the plan gives him no deliveries.' + same + ' ' + fix };
}

/* ONE DAY-LEVEL CARD, AND BRAY'S TRUCK QUESTIONS. Raised, updated and discharged here only. */
export function staffingObligations(decision) {
  const raise = [], keepTypes = ['DAY_STAFFING', 'GET_TRUCK_INFO'];
  if (decision && (decision.state === 'REQUIRED' || decision.state === 'SUGGESTED')) {
    raise.push({ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: decision.date,
      urgency: decision.state === 'REQUIRED' ? 'HIGH' : 'NORMAL',
      summary: decision.words.headline + ' — ' + decision.date,
      /* WHO TO ASK IS BRAY'S (DO1): he sends driver outreach, from his own card. Lyle's card says
         where the day stands; the names stay on the outreach card. */
      detail: decision.words.detail + ' Ask them from the driver list.' +
        (decision.feasibility && decision.feasibility.state === 'NOT_ENOUGH_CAPACITY' && decision.feasibility.short[0]
          ? ' ' + decision.feasibility.short[0].says : '') });
  } else if (decision && decision.state === 'ENOUGH' && (decision.crew_truck_needed || []).length) {
    /* STAFFED ON PAPER, NOT PLANNABLE (DP1): a confirmed driver the plan needs has no truck HSF can plan
       with. Never "STAFFING READY"; it blocks the plan, so it is said at the level of the day. */
    raise.push({ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: decision.date,
      urgency: 'HIGH',
      summary: (decision.words.headline || 'TRUCK NEEDED') + ' — ' + decision.date,
      detail: decision.words.detail || '' });
  } else if (decision && decision.state === 'ENOUGH' && decision.decision_needed) {
    /* STAFFED, BUT A PERSON HAS A CHOICE TO MAKE (owner rule 2026-09-27): releasing a confirmed driver
       would cost materially less. Never done for him — asked, NORMAL, and closed when it no longer applies. */
    raise.push({ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: decision.date,
      urgency: 'NORMAL',
      summary: 'STAFFING READY — KEEP OR RELEASE? — ' + decision.date,
      detail: decision.words.detail || '' });
  } else if (decision && decision.state === 'ENOUGH' && decision.tightness && decision.tightness.tight) {
    /* GETTING TIGHT (CR1): staffed for today's orders, but one more order of something HSF
       routinely sells would not fit. A heads-up, not an emergency — NORMAL, never notified —
       and it closes itself the moment the day has room again. READY with room raises nothing. */
    raise.push({ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: decision.date,
      urgency: 'NORMAL',
      summary: 'STAFFING READY — GETTING TIGHT — ' + decision.date,
      detail: (decision.words.detail || '') + ' ' + (decision.tightness.says || '') });
  }
  for (const t of (decision && decision.truck_info_needed) || []) {
    raise.push(truckInfoCard(t, decision && decision.date));
  }
  return { raise, keepTypes };
}

/* KEEP THE CARDS TRUE. The day's staffing card is raised or updated while someone is needed and closed the moment
   nobody is; a truck question is closed once that driver's truck can be planned. Evidence closes them, not a button. */
export async function syncStaffingObligations(db, decision) {
  const { raise } = staffingObligations(decision);
  const close = [];
  if (!raise.some((r) => r.type === 'DAY_STAFFING')) {
    close.push({ type: 'DAY_STAFFING', entityType: 'delivery_day', entityId: decision.date,
      evidence: 'STAFFING_' + decision.state });
  }
  const { results: truckQs = [] } = await db.prepare(
    `SELECT entity_id FROM operator_obligations WHERE type = 'GET_TRUCK_INFO' AND completed_at IS NULL`).all();
  for (const q of truckQs) {
    const t = await db.prepare(`SELECT * FROM trucks WHERE driver_id = ? AND active = 1`).bind(q.entity_id).all()
      .then((r) => r.results || []).catch(() => []);
    if (t.some((x) => planningCapacityOf(x) !== null && planningCapacityOf(x) !== undefined)) {
      close.push({ type: 'GET_TRUCK_INFO', entityType: 'driver', entityId: q.entity_id, evidence: 'TRUCK_NOW_PLANNABLE' });
    }
  }
  if (close.length) await dischargeMany(db, close);
  if (raise.length) await raiseMany(db, raise.filter((r) => !close.some((c) => c.type === r.type && c.entityId === r.entityId)));
  return { raised: raise.length, closed: close.length };
}
