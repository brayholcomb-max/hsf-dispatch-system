/* WHO DO I ASK? (5.0H.78)
 *
 * HSF has always been able to say that a Saturday does not fit. It has never
 * been able to say what to do about it. The Operator screen would report that
 * one customer could not be served and then stop, which leaves Lyle holding the
 * one question the software was supposed to remove: is this a day I can rescue
 * by making a phone call, and if so, whose?
 *
 * The honest way to answer that is not a rule of thumb. It is to plan the day
 * again as if the call had already been made, on the same roads, with the same
 * orders, by the same solver — and to report the difference. A scenario that
 * changes nothing is worth saying out loud too, because "asking Cole will not
 * help" is exactly as useful to a person with a phone in their hand as "ask
 * Cole".
 *
 * THREE KINDS OF CALL, because there are three kinds of person on the list:
 *
 *   ADD_DRIVER   somebody who has not said yes. What if they did?
 *   EXTEND_END   somebody who said yes but has to stop early. What if they
 *                could give another hour?
 *   REMOVE_DRIVER  somebody who HAS said yes. What if they fall through?
 *                This one is not a rescue; it is the risk the day is carrying,
 *                and Lyle should know it before Saturday morning rather than at
 *                7:40 on Saturday morning.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. It does not text anybody, and it does not
 * record a driver as available. It produces the sentence a person then says on
 * the phone. Availability is a thing a driver states; this file has no standing
 * to state it for them.
 */

import { effectiveWindow } from './effective-window.mjs';
import { dayWorld } from './day-inputs.mjs';

/* One extra solve is cheap next to the matrix request; twenty is not, and no
   Operator reads twenty options anyway. The list is ordered by how much each
   scenario is worth before it is cut, so the cut keeps the useful ones. */
export const MAX_SCENARIOS = 6;

/* HOW MANY PEOPLE ARE WORTH ASKING ABOUT, and this is a HARD limit before any
   solving happens rather than a trim afterwards.
 *
 * The first version of this filtered the scenario list at the end. That is
 * correct for the display and useless for the cost: HSF's roster is not a
 * handful of teenagers, it is every driver ever added, and asking "what if this
 * person said yes" about each of them means solving the same Saturday two
 * hundred and fifty times. The screen would have looked fine and the request
 * would never have come back.
 *
 * Four is the number a person actually makes phone calls to on a Friday
 * evening. Which four is decided below by facts already in hand — no solving
 * required to rank them — and the answer says when the list was cut. */
export const MAX_ADD_CANDIDATES = 4;

/* An hour is the unit people actually negotiate in ("can you stay till five?"),
   and it is long enough to change a plan when anything can. */
export const EXTEND_MINUTES = 60;

function hhmm(min) {
  if (!Number.isFinite(min)) return null;
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), r = m % 60;
  const ampm = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + ':' + String(r).padStart(2, '0') + ' ' + ampm;
}

function toMinutes(text, fallback) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(text || ''));
  if (!m) return fallback;
  return Number(m[1]) * 60 + Number(m[2]);
}

function addMinutesText(text, add, fallback) {
  const base = toMinutes(text, fallback);
  const out = Math.min(23 * 60 + 59, base + add);
  return String(Math.floor(out / 60)).padStart(2, '0') + ':' +
         String(out % 60).padStart(2, '0');
}

/* WHAT A PLAN IS WORTH, IN THE THREE NUMBERS A PERSON COMPARES.
 *
 * Not the objective score. The solver's score is a weighted sum tuned for
 * search, and two plans a person would call identical can differ in it — so
 * ranking rescues by score would recommend a phone call that changes nothing
 * anybody can see. Served, finish time and paid hours are the things Lyle would
 * name if you asked him what changed. */
export function summarize(plan) {
  if (!plan) return null;
  const served = (plan.assignments || [])
    .reduce((n, a) => n + (a.stops ? a.stops.length : 0), 0);
  /* WHEN THE LAST TRUCK IS HOME.
   *
   * THE BUG THIS REPLACES (found in production, 5.0H.78). This read
   * `a.segments`. The optimizer adapter emits `load_segments`, so the loop
   * never ran, `finish_at` was null for every plan, and half this engine was
   * silently dead: the HELPS verdict, the "everyone served but two hours
   * later" risk, and the whole one-driver-versus-two frontier all depend on a
   * finish time. Served-count changes still worked, which is why the real
   * Saturday answer looked right.
   *
   * `finishes` is the driver's own end clock and is what the Saturday preflight
   * already trusts, so it is preferred here — two screens describing the same
   * day must not read different fields. `load_segments` is the fallback for a
   * plan shape that carries segments but no per-driver clock. */
  let finish = null;
  const consider = (t) => {
    const mins = clockToMinutes(t);
    if (mins !== null && (finish === null || mins > finish)) finish = mins;
  };
  for (const a of (plan.assignments || [])) {
    if (a && a.finishes) { consider(a.finishes); continue; }
    for (const seg of (a.load_segments || a.segments || [])) {
      if (seg && seg.last_finish) consider(seg.last_finish);
    }
  }
  const obj = plan.objective || {};
  return {
    served,
    deferred: (plan.unassigned || []).length,
    deferred_names: (plan.unassigned || []).map((u) => u.customer_name || '').filter(Boolean),
    /* Which deliveries, by id (ST1): the staffing answer stores them as `uncovered`, so the preflight
       can check its own plan left the same ones over. */
    deferred_ids: (plan.unassigned || []).map((u) => u.order_id || u.id || null).filter(Boolean),
    drivers_used: obj.drivers_used === undefined ? (plan.assignments || []).length : obj.drivers_used,
    paid_minutes: obj.paid_minutes === undefined ? null : obj.paid_minutes,
    labor_cents: obj.labor_cents === undefined ? null : obj.labor_cents,
    violations: obj.violations || 0,
    feasible: !!obj.feasible,
    finish_minutes: finish,
    finish_at: finish === null ? null : hhmm(finish)
  };
}

/* The plan prints clock text ("5:22 PM"); comparisons need minutes. */
function clockToMinutes(text) {
  const m = /^(\d{1,2}):(\d{2})\s*(AM|PM)?$/i.exec(String(text || '').trim());
  if (!m) return null;
  let h = Number(m[1]);
  const r = Number(m[2]);
  const ap = (m[3] || '').toUpperCase();
  if (ap === 'PM' && h !== 12) h += 12;
  if (ap === 'AM' && h === 12) h = 0;
  return h * 60 + r;
}

/* IS THIS CALL WORTH MAKING? Stated as the sentence, not as a number.

   The order of these tests is the order a person cares about them. Serving one
   more customer beats finishing earlier, and finishing earlier beats a cheaper
   day, because a customer left out is the only one of the three that is a
   promise broken. */
export function verdictFor(kind, base, alt, name) {
  if (!alt || !base) return { verdict: 'UNKNOWN', says: 'Could not plan this.', rank: 0 };

  const moreServed = alt.served - base.served;
  const earlier = (base.finish_minutes !== null && alt.finish_minutes !== null)
    ? base.finish_minutes - alt.finish_minutes : 0;

  if (kind === 'REMOVE_DRIVER') {
    const lost = base.served - alt.served;
    if (lost > 0) {
      return { verdict: 'AT_RISK', rank: 1000 + lost,
               says: 'If ' + name + ' cannot make it, ' + lost +
                     (lost === 1 ? ' customer does not get wood.' : ' customers do not get wood.') };
    }
    const later = (alt.finish_minutes !== null && base.finish_minutes !== null)
      ? alt.finish_minutes - base.finish_minutes : 0;
    if (later >= 30) {
      return { verdict: 'AT_RISK', rank: 500 + later,
               says: 'If ' + name + ' cannot make it, everyone still gets wood, but the day ends at ' +
                     alt.finish_at + ' instead of ' + base.finish_at + '.' };
    }
    return { verdict: 'COVERED', rank: 1,
             says: 'If ' + name + ' cannot make it, the day still works.' };
  }

  if (moreServed > 0) {
    return { verdict: 'FIXES_IT', rank: 2000 + moreServed * 100 + Math.max(0, earlier),
             says: moreServed === 1
               ? 'One more customer gets wood.'
               : moreServed + ' more customers get wood.' };
  }
  if (earlier >= 30) {
    return { verdict: 'HELPS', rank: 100 + earlier,
             says: 'Everyone already gets wood. The day would end at ' + alt.finish_at +
                   ' instead of ' + base.finish_at + '.' };
  }
  return { verdict: 'NO_CHANGE', rank: 0,
           says: 'This would not change the day.' };
}

/**
 * THE CONTINGENCIES FOR ONE DATE.
 *
 * `roster` is every active driver, so the engine can ask about people who have
 * not answered — the whole point is the person who is NOT on the day yet.
 */
export async function contingenciesFor(db, env, date, { syntheticRoad = false, staffing = null } = {}) {
  const world = await dayWorld(db, env, date, { syntheticRoad });
  const { inputs } = world;
  const yes = inputs.availability || [];
  const availAll = inputs.availAll || [];
  const answered = new Map(availAll.map((a) => [a.driver_id, a]));
  const planning = inputs.planDrivers || [];
  const planningIds = new Set(planning.map((d) => d.id));

  const base = summarize(world.planWith(planning, yes));

  /* WHO COULD BE ASKED. Everybody active who drives and is not already on the
     day — whether they said no, or were never asked at all. A driver who said
     NO is still on this list on purpose: "he said no on Tuesday" is not the
     same fact as "he cannot do it", and Lyle is the one who knows which. The
     scenario says what the call would be worth; it does not say to make it. */
  const eligible = (inputs.drivers || []).filter((d) =>
    !planningIds.has(d.id) &&
    (d.role === null || d.role === undefined || d.role === 'DRIVER' || d.role === 'BOTH'));

  /* NO TRUCK, NO CAPACITY, NO POINT SOLVING (5.0H.78).
   *
   * The optimizer removes a driver it cannot answer for, so adding one with no
   * resolved truck produces a plan identical to the baseline — and the
   * scenario would then say "this would not change the day", which is true and
   * profoundly misleading. The reason is not that the person cannot help; it is
   * that HSF does not know what they would be driving.
   *
   * So they are reported without being solved for, which is both more honest
   * and free. */
  const withTruck = [], withoutTruck = [];
  for (const d of eligible) {
    ((inputs.dayTruck && inputs.dayTruck.has(d.id)) ? withTruck : withoutTruck).push(d);
  }

  /* WHICH FOUR TO ASK ABOUT, decided from facts already in hand so the ranking
     itself costs nothing. Preferred drivers first, because that list exists to
     say who gets asked first. Then by how close they already are to a yes: a
     driver still thinking about it is a shorter conversation than one who has
     said no, and one who has said no is still a shorter conversation than
     somebody who has not heard about Saturday at all. */
  const closeness = (d) => {
    const prior = answered.get(d.id);
    const r = prior ? String(prior.response || '').toUpperCase() : '';
    if (r === 'PENDING') return 0;
    if (!prior) return 1;
    if (r === 'NO') return 2;
    return 3;
  };
  withTruck.sort((a, b) => {
    const pa = a.preferred_group ? 0 : 1, pb = b.preferred_group ? 0 : 1;
    if (pa !== pb) return pa - pb;
    const ca = closeness(a), cb = closeness(b);
    if (ca !== cb) return ca - cb;
    return String(a.display_name || '').localeCompare(String(b.display_name || ''));
  });
  /* ONE STAFFING ANSWER (ST1). WHO could take the extra work is the stored answer of staffingDecision()
     — the same people TODAY's staffing card and Bray's outreach card name — never a second ranking of
     its own. The ranking above is only the fallback while that answer is being worked out, and the
     result says which it was. */
  const stored = staffing && staffing.fresh && staffing.decision && Array.isArray(staffing.decision.ask)
    ? staffing.decision : null;
  const storedIds = stored ? stored.ask.map((a) => a.driver_id) : null;
  const candidates = stored
    ? storedIds.map((id) => withTruck.find((d) => d.id === id)).filter(Boolean).slice(0, MAX_ADD_CANDIDATES)
    : withTruck.slice(0, MAX_ADD_CANDIDATES);
  const notAskedAbout = withTruck.length - candidates.length;

  const scenarios = [];

  for (const d of candidates) {
    const prior = answered.get(d.id);
    const row = {
      driver_id: d.id,
      delivery_date: date,
      response: 'YES',
      requested_start: (prior && prior.requested_start) || '08:00',
      estimated_end: (prior && prior.estimated_end) || '17:00',
      /* The hours he gave bind the what-if exactly as they bind the staffing answer (ST1). */
      end_is_hard: prior && prior.estimated_end && prior.end_is_hard ? 1 : 0,
      end_basis: prior && prior.estimated_end ? (prior.end_basis || null) : null
    };
    const alt = summarize(world.planWith(planning.concat([d]), yes.concat([row])));
    const v = verdictFor('ADD_DRIVER', base, alt, d.display_name);
    scenarios.push({
      kind: 'ADD_DRIVER',
      driver_id: d.id,
      driver_name: d.display_name,
      /* WHY THIS PERSON IS NOT ON THE DAY, in the words that decide whether the
         call is even reasonable. Never asked is a different call from said no. */
      current_answer: prior ? String(prior.response || '').toUpperCase() : 'NOT_ASKED',
      question: 'Can you drive Saturday?',
      ...v, base, alt
    });
  }

  /* SOMEBODY WHO SAID YES BUT HAS TO STOP EARLY. `end_is_hard` is the only
     thing that makes a finish time a constraint rather than an estimate, so a
     driver without it is not being held to anything and there is nothing to
     ask for. */
  for (const a of yes) {
    /* ST1: every limit the planner keeps (a hard tick, an accepted offer, an end he entered). */
    const win = effectiveWindow(a);
    if (!win.end_is_hard || !win.end) continue;
    const d = planning.find((x) => x.id === a.driver_id);
    if (!d) continue;
    /* "Could you stay until X?" — the what-if is him agreeing to X, hard, in place of the old limit. */
    const extended = { ...a, estimated_end: addMinutesText(win.end, EXTEND_MINUTES, 17 * 60), end_is_hard: 1,
      end_basis: 'STATED', commit_offer_id: null, accepted_start: null, accepted_end: null,
      requested_start: win.start || a.requested_start };
    const alt = summarize(world.planWith(
      planning, yes.map((r) => (r.driver_id === a.driver_id ? extended : r))));
    const v = verdictFor('EXTEND_END', base, alt, d.display_name);
    scenarios.push({
      kind: 'EXTEND_END',
      driver_id: d.id,
      driver_name: d.display_name,
      current_answer: 'YES_UNTIL_' + String(win.end || a.estimated_end || ''),
      question: 'Could you stay until ' + hhmm(toMinutes(extended.estimated_end, 17 * 60)) + '?',
      ...v, base, alt
    });
  }

  /* THE RISK THE DAY IS ALREADY CARRYING. Not a rescue — a warning, and the
     only one of the three that is worth reading on a day that fits perfectly.

     DELIBERATELY NOT BOUNDED, unlike the ADD list. This loop is over the people
     who actually said yes to this Saturday, which is a number HSF has never
     seen exceed two — and every one of them is a risk worth naming. Cutting
     this list to fit a budget would hide the fact it exists to surface. */
  for (const d of planning) {
    const alt = summarize(world.planWith(
      planning.filter((x) => x.id !== d.id),
      yes.filter((r) => r.driver_id !== d.id)));
    const v = verdictFor('REMOVE_DRIVER', base, alt, d.display_name);
    scenarios.push({
      kind: 'REMOVE_DRIVER',
      driver_id: d.id,
      driver_name: d.display_name,
      current_answer: 'YES',
      question: null,
      ...v, base, alt
    });
  }

  scenarios.sort((x, y) => y.rank - x.rank);
  const shown = scenarios.slice(0, MAX_SCENARIOS);

  /* NO SILENT TRUNCATION. If the list was cut, the screen says so — a list that
     stops at six and looks complete is a list that lies about the sixth. */
  return {
    date,
    base,
    /* ONE DRIVER OR TWO, ON THE REAL ROADS (5.0H.78). Not a separate engine —
       the same solves, read for a different question. The comparison is only
       meaningful when both actually fit. */
    staffing_frontier: frontierFrom(base, scenarios),
    scenarios: shown,
    scenarios_total: scenarios.length,
    truncated: scenarios.length > shown.length,
    /* PEOPLE THE ENGINE NEVER SOLVED FOR. Bounded before solving rather than
       trimmed after, so this is not the same number as the display cut, and a
       screen that showed only the display cut would imply the rest were
       considered and rejected. */
    drivers_not_considered: notAskedAbout,
    /* Where the people above came from: the stored staffing answer, or (while it updates) a fallback. */
    candidates_from: stored ? 'STAFFING_ANSWER' : 'FALLBACK_RANKING',
    /* SAID, NOT SOLVED, AND KEPT OUT OF THE SCENARIO LIST (5.0H.78). These
       people may well be able to help; HSF cannot say what would happen because
       it does not know what they would drive — and a scenario reading "this
       would not change the day" would be true of the arithmetic and profoundly
       misleading about the person. Counted rather than listed in full, because
       an inactive roster is long and this is a footnote, not a task list. */
    no_truck_on_file: withoutTruck.length,
    no_truck_examples: withoutTruck.slice(0, 3).map((d) => d.display_name),
    rescues: shown.filter((s) => s.kind !== 'REMOVE_DRIVER' && s.verdict !== 'NO_CHANGE'),
    risks: shown.filter((s) => s.kind === 'REMOVE_DRIVER' && s.verdict === 'AT_RISK')
  };
}

/* ONE DRIVER VS TWO, priced. Reads the solves already done rather than doing
   more: the day as planned is one point on the curve, and every ADD/REMOVE
   scenario that stayed feasible is another. */
export function frontierFrom(base, scenarios) {
  const points = new Map();
  const add = (s) => {
    if (!s || !s.feasible || s.drivers_used == null) return;
    const k = s.drivers_used;
    const prior = points.get(k);
    if (!prior || (s.paid_minutes != null && prior.paid_minutes != null && s.paid_minutes < prior.paid_minutes)) {
      points.set(k, s);
    }
  };
  add(base);
  for (const s of scenarios) add(s.alt);
  const list = [...points.entries()].sort((a, b) => a[0] - b[0]).map(([n, s]) => ({
    drivers: n,
    served: s.served,
    deferred: s.deferred,
    finish_at: s.finish_at,
    paid_minutes: s.paid_minutes,
    labor_cents: s.labor_cents
  }));
  if (list.length < 2) {
    return { points: list, says: null, basis: 'ONE_POINT_ONLY' };
  }
  const a = list[0], b = list[list.length - 1];
  const extraCents = (a.labor_cents != null && b.labor_cents != null)
    ? b.labor_cents - a.labor_cents : null;
  return {
    points: list,
    basis: 'REAL_SOLVES',
    says: b.served > a.served
      ? b.drivers + ' drivers serve ' + (b.served - a.served) + ' more than ' + a.drivers + '.'
      : (extraCents !== null
          ? b.drivers + ' drivers finish at ' + b.finish_at + ' instead of ' + a.finish_at +
            ', and cost $' + (extraCents / 100).toFixed(2) + ' more in wages.'
          : b.drivers + ' drivers finish at ' + b.finish_at + ' instead of ' + a.finish_at + '.'),
    extra_labor_cents: extraCents
  };
}
